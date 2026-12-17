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
});
