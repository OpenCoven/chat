import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFERENCES_KEY, readPreferences, useStoredPreferences } from './preferences';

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
});
