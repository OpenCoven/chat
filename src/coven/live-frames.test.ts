import { describe, expect, it, vi } from 'vitest';
import interruption from '../../tests/fixtures/provider-limit.json';
import type { CovenRunEvent } from '../lib/coven-runtime';
import { createLiveFrames, projectEvents } from './events';

const history = [{ type: 'user', message: { content: 'Saved question' } }];
const delta = (text: string) => ({ type: 'text_delta', session_id: 'run', text });
const recovery = { type: 'system', source: 'chat-recovery', session_id: 'run' };
const recoveryId = 'a'.repeat(64);
const stream = [
  { type: 'system', subtype: 'init', session_id: 'run', model: 'model' },
  { type: 'user', message: { content: 'New question' }, attachments: [{ name: 'a.txt', size: 1 }] },
  delta('Before '),
  delta(''),
  delta('```coven-perm'),
  delta('ission-request\n{}'),
  delta('\n```'),
  delta(' after'),
  { type: 'tool_start', tool_name: 'Read', tool_id: 'r', input: { path: 'a' } },
  { type: 'tool_end', tool_id: 'r', result: 'done' },
  delta('Answer'),
  { ...delta('different session'), session_id: 'other' },
  delta('Back'),
  {
    type: 'result',
    session_id: 'run',
    harness_session_id: 'engine',
    run_budget_version: 1,
    num_turns: 10,
    is_error: true,
    outcome: 'turn_budget_exhausted',
    turn_budget: { max_turns: 10, consumed: 10, source: 'explicit' },
    continuation: { session_id: 'engine', resumable: true },
  },
  {
    ...recovery,
    subtype: 'progress',
    interruptionKind: 'research',
    recoverableTasks: [{ id: recoveryId, name: 'Reading order' }],
  },
  { ...recovery, subtype: 'admitted', recoveryId },
  delta('Continuing'),
  { ...recovery, subtype: 'outcome', recoveryId, state: 'stopped' },
  { type: 'result', session_id: 'run', is_error: true, error: 'Failed' },
  ...interruption,
];

describe('live event frames', () => {
  it.each([1, 2, 3, 7, 32])('matches every saved projection with batches of %i', (size) => {
    const prior = [delta('Prior response')];
    const input: CovenRunEvent[] = [];
    const frame = createLiveFrames(history, prior, input);
    const snapshots = [];
    for (let i = 0; i < stream.length; i += size) {
      input.push(...stream.slice(i, i + size));
      const snapshot = frame();
      const events = [...prior, ...input];
      expect(snapshot(history)).toEqual(projectEvents([...history, ...events]));
      snapshots.push({ snapshot, events });
    }
    // Earlier React snapshots stay immutable, even on navigation and later tool results.
    for (const { snapshot, events } of snapshots) {
      expect(snapshot(history)).toEqual(projectEvents([...history, ...events]));
      expect(snapshot([])).toEqual(projectEvents(events));
    }
  });

  it('does not search the entire plain reply again for a permission fence', () => {
    const input = [delta('word '.repeat(1024))];
    const frame = createLiveFrames(history, [], input);
    frame();
    const search = vi.spyOn(String.prototype, 'lastIndexOf');
    let scans: number;
    try {
      input.push(delta('next'));
      frame()(history);
      scans = search.mock.calls.filter(([needle]) => needle === '```').length;
    } finally {
      search.mockRestore();
    }
    expect(scans).toBe(0);
  });

  it('reads only new deltas after the first frame and rebuilds for a late interruption', () => {
    let reads = 0;
    const input: CovenRunEvent[] = [
      { type: 'system', subtype: 'init', session_id: 'run' },
      {
        ...delta(''),
        get text() {
          reads++;
          return 'Limit';
        },
      },
    ];
    const frame = createLiveFrames(history, [], input);
    frame();
    const before = reads;
    for (let i = 0; i < 100; i++) {
      input.push(delta('x'));
      frame()(history);
    }
    expect(reads).toBe(before);
    input.push({
      type: 'provider_limit',
      session_id: 'run',
      version: 1,
      limit: { provider_session_id: 'p', notice: 'Limit' },
    });
    expect(frame()(history)).toEqual(projectEvents([...history, ...input]));
  });

  it('folds tool_start, tool_end, and tool_result incrementally without re-reading prior history', () => {
    let historyReads = 0;
    const trackedHistory: CovenRunEvent[] = [
      {
        type: 'user',
        get message() {
          historyReads += 1;
          return { content: 'Saved question' };
        },
      },
    ];
    const input: CovenRunEvent[] = [];
    const frame = createLiveFrames(trackedHistory, [], input);
    frame();
    const afterInitial = historyReads;

    input.push({ type: 'tool_start', tool_name: 'Read', tool_id: 't1', input: { path: 'a.ts' } });
    const snap1 = frame()(trackedHistory);
    input.push({ type: 'tool_end', tool_id: 't1', result: 'ok' });
    const snap2 = frame()(trackedHistory);
    input.push({ type: 'tool_start', tool_name: 'Bash', tool_id: 't2', input: { command: 'ls' } });
    const snap3 = frame()(trackedHistory);
    input.push({ type: 'tool_result', tool_use_id: 't2', content: 'done', is_error: true });
    const snap4 = frame()(trackedHistory);

    expect(historyReads).toBe(afterInitial);
    expect(snap1.messages.at(-1)?.tool?.result).toBeUndefined();
    expect(snap2.messages.at(-1)?.tool?.result).toBe('ok');
    expect(snap3.messages.at(-1)?.tool?.result).toBeUndefined();
    expect(snap4.messages.at(-1)?.tool?.result).toBe('done');
    expect(snap4.messages.at(-1)?.tool?.isError).toBe(true);
    expect(snap4).toEqual(projectEvents([...trackedHistory, ...input]));
  });

  it('avoids rescanning from offset 0 after ordinary code fences arrive', () => {
    const input: CovenRunEvent[] = [delta('```ts\nconst x = 1;\n```\n')];
    const frame = createLiveFrames(history, [], input);
    frame();
    const search = vi.spyOn(String.prototype, 'lastIndexOf');
    let scans = 0;
    try {
      for (let i = 0; i < 20; i += 1) {
        input.push(delta('plain prose chunk without backticks '));
        frame()(history);
      }
      scans = search.mock.calls.filter(([needle]) => needle === '```').length;
    } finally {
      search.mockRestore();
    }
    expect(scans).toBe(0);
    expect(frame()(history)).toEqual(projectEvents([...history, ...input]));
  });
});
