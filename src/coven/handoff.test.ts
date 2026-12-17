import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CovenHandoff } from '../lib/coven-runtime';
import { projectEvents } from './events';
import { handoffLine, handoffPrompt, handoffStatusText, handoffTurn } from './handoff';

const base: CovenHandoff = {
  runId: 'run-1',
  fromFamiliarId: 'astra',
  fromSessionId: 'astra-1',
  toFamiliarId: 'cody',
  toSessionId: 'cody-1',
  startedMs: 1,
  status: 'finished',
};

describe('handoffs', () => {
  it('reviews the same line the host gives the receiving familiar', () => {
    expect(handoffLine('Astra', 'astra')).toBe('Handoff from Astra (astra):');
    expect(handoffPrompt('Astra', 'astra', 'Fix the build.')).toBe(
      'Handoff from Astra (astra):\n\nFix the build.',
    );
    // The host's template, pinned by its own test, is the same words.
    const host = readFileSync('src-tauri/src/coven_runtime.rs', 'utf8');
    expect(host).toContain('format!("Handoff from {name} ({id}):")');
  });

  it('reads the brief and the final reply from the saved turn', () => {
    const handoff: CovenHandoff = {
      ...base,
      events: [
        { type: 'system', subtype: 'init', session_id: 'cody-1' },
        {
          type: 'user',
          source: 'chat-input',
          session_id: 'cody-1',
          handoff: { from_familiar_id: 'astra', from_name: 'Astra', from_session_id: 'astra-1' },
          message: { role: 'user', content: [{ type: 'text', text: 'Fix the build.' }] },
        },
        {
          type: 'assistant',
          session_id: 'cody-1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] },
        },
        {
          type: 'assistant',
          session_id: 'cody-1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed in main.rs.' }] },
        },
      ],
    };
    expect(handoffTurn(handoff)).toEqual({ brief: 'Fix the build.', result: 'Fixed in main.rs.' });
    expect(handoffTurn({ ...base })).toEqual({ brief: '', result: '' });
  });

  it('labels a handed-off message with the sender Chat recorded, and nothing else', () => {
    const { messages } = projectEvents([
      {
        type: 'user',
        source: 'chat-input',
        session_id: 'cody-1',
        handoff: { from_familiar_id: 'astra', from_name: 'Astra' },
        message: { role: 'user', content: [{ type: 'text', text: 'Fix the build.' }] },
      },
      {
        type: 'user',
        source: 'engine',
        handoff: { from_familiar_id: 'astra', from_name: 'Astra' },
        message: { role: 'user', content: [{ type: 'text', text: 'Not from Chat.' }] },
      },
    ]);
    expect(messages[0]?.handoff).toEqual({ fromFamiliarId: 'astra', fromName: 'Astra' });
    expect(messages[1]?.handoff).toBeUndefined();
  });

  it('says what happened in plain words for every state', () => {
    expect(handoffStatusText('working', 'Cody')).toBe('Cody is working on it');
    expect(handoffStatusText('finished', 'Cody')).toBe('Cody finished');
    expect(handoffStatusText('failed', 'Cody')).toBe('Cody couldn’t finish');
    expect(handoffStatusText('interrupted', 'Cody')).toBe('Chat closed before it finished');
    expect(handoffStatusText('gone', 'Cody')).toBe('Cody’s chat with this handoff was deleted');
    expect(handoffStatusText('stopped', 'Cody')).toBe('Stopped before it finished');
    expect(handoffStatusText('unfinished', 'Cody')).toBe(
      'Cody used every model round before finishing',
    );
  });
});
