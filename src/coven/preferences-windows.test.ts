import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_TURNS,
  modelsByHarness,
  PREFERENCES_KEY,
  readPreferences,
  runOptions,
  sendOptions,
  useStoredPreferences,
} from './preferences';

describe('saving preferences across windows', () => {
  beforeEach(() => localStorage.removeItem(PREFERENCES_KEY));

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(PREFERENCES_KEY);
  });

  it('keeps unrelated edits without changing the current run in another window', () => {
    const older = renderHook(useStoredPreferences);
    const newer = renderHook(useStoredPreferences);
    expect(localStorage.getItem(PREFERENCES_KEY)).toBeNull();

    act(() => newer.result.current[1]({ think: true, speed: 'fast' }));
    act(() => older.result.current[1]({ textSize: 'larger' }));
    expect(readPreferences()).toMatchObject({ textSize: 'larger', think: true, speed: 'fast' });
    expect(older.result.current[0]).toMatchObject({ think: false, speed: 'default' });
    expect(newer.result.current[0].textSize).toBe('default');

    act(() => newer.result.current[1]({ think: false }));
    expect(readPreferences()).toMatchObject({ textSize: 'larger', think: false, speed: 'fast' });
  });

  it.each(['getItem', 'setItem'] as const)('retries pending edits after a failed %s', (method) => {
    const older = renderHook(useStoredPreferences);
    const newer = renderHook(useStoredPreferences);
    act(() => newer.result.current[1]({ speed: 'fast' }));
    vi.spyOn(Storage.prototype, method).mockImplementationOnce(() => {
      throw new Error('Storage unavailable');
    });
    act(() => older.result.current[1]({ textSize: 'compact' }));
    expect(older.result.current[0].textSize).toBe('compact');
    expect(readPreferences()).toMatchObject({ textSize: 'default', speed: 'fast' });

    act(() => newer.result.current[1]({ think: true }));
    act(() => older.result.current[1]({ groupTools: false }));
    expect(readPreferences()).toMatchObject({
      textSize: 'compact',
      speed: 'fast',
      think: true,
      groupTools: false,
    });
  });

  it.each([Number.NaN, 0, MAX_TURNS + 1])(
    'keeps %s rounds local and unsendable until corrected',
    (maxTurns) => {
      const editor = renderHook(useStoredPreferences);
      act(() => editor.result.current[1]({ maxTurns: 34 }));
      act(() => editor.result.current[1]({ maxTurns }));
      act(() => editor.result.current[1]({ think: true }));

      expect(editor.result.current[0].maxTurns).toBe(maxTurns);
      expect(() => sendOptions(runOptions(editor.result.current[0]))).toThrow('model rounds');
      expect(readPreferences()).toMatchObject({ maxTurns: 34, think: true });

      act(() => editor.result.current[1]({ maxTurns: 35 }));
      expect(readPreferences().maxTurns).toBe(35);
      expect(sendOptions(runOptions(editor.result.current[0])).maxTurns).toBe(35);
    },
  );

  it('merges only edited engines, including an explicit reset to the harness default', () => {
    const first = renderHook(useStoredPreferences);
    const second = renderHook(useStoredPreferences);
    act(() => first.result.current[1]({ model: 'a', models: { codex: 'a' } }));
    act(() => second.result.current[1]({ model: 'b', models: { claude: 'b' } }));
    expect(readPreferences().models).toEqual({ codex: 'a', claude: 'b' });

    act(() => first.result.current[1]({ model: '', models: { codex: '' } }));
    expect(readPreferences().models).toEqual({ codex: '', claude: 'b' });
    expect(runOptions(first.result.current[0], 'claude').model).toBe('');
  });

  it('keeps newer per-engine choices when an older window migrates a legacy model on switch', () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ harness: 'claude', model: 'gpt-5' }));
    const older = renderHook(useStoredPreferences);
    const newer = renderHook(useStoredPreferences);
    const legacy = modelsByHarness(older.result.current[0]);
    expect(legacy).toEqual({ codex: 'gpt-5' });
    act(() => newer.result.current[1]({ model: 'gpt-6', models: { codex: 'gpt-6' } }));
    act(() => older.result.current[1]({ harness: 'agy', models: legacy }));
    expect(readPreferences()).toMatchObject({
      harness: 'agy',
      model: 'gpt-6',
      models: { codex: 'gpt-6' },
    });

    act(() => older.result.current[1]({ model: 'gemini', models: { ...legacy, agy: 'gemini' } }));
    expect(readPreferences().models).toEqual({ codex: 'gpt-6', agy: 'gemini' });
  });
});
