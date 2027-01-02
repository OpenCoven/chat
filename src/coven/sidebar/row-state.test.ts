import { describe, expect, it } from 'vitest';
import { finishedRuns, isLive, rowName, rowState } from './row-state';

const idle = { live: false, checking: false, cancelling: false, asks: false, done: undefined };

describe('what a row says about its familiar', () => {
  it('says nothing for a familiar at rest', () => {
    expect(rowState(idle)).toBeUndefined();
    expect(isLive(undefined)).toBe(false);
  });

  it('puts the run going on now before anything older', () => {
    const waiting = { ...idle, asks: true, done: 'error' } as const;
    expect(rowState({ ...waiting, live: true })).toBe('responding');
    expect(rowState({ ...waiting, live: true, cancelling: true })).toBe('stopping');
    expect(rowState({ ...waiting, live: true, cancelling: true, checking: true })).toBe('checking');
    expect(rowState(waiting)).toBe('asks');
    expect(rowState({ ...waiting, asks: false })).toBe('error');
  });

  it('counts only a run of its own as live', () => {
    for (const state of ['checking', 'stopping', 'responding'] as const)
      expect(isLive(state)).toBe(true);
    for (const state of ['asks', 'reply', 'unfinished', 'error'] as const)
      expect(isLive(state)).toBe(false);
  });

  it('speaks the state and the draft after the name', () => {
    expect(rowName('Astra', undefined, false)).toBe('Astra');
    expect(rowName('Astra', 'asks', false)).toBe('Astra (asks for permission)');
    expect(rowName('Astra', 'responding', true)).toBe('Astra (responding, unsent draft)');
    expect(rowName('Astra', undefined, true)).toBe('Astra (unsent draft)');
  });

  it('counts finished runs in words', () => {
    expect(finishedRuns(0)).toBe('');
    expect(finishedRuns(1)).toBe(' (1 finished run)');
    expect(finishedRuns(3)).toBe(' (3 finished runs)');
  });
});
