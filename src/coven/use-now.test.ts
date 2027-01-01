import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNow } from './use-now';

describe('useNow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('ticks on the interval and restarts on a new one', () => {
    vi.setSystemTime(1_000_000);
    const { result, rerender, unmount } = renderHook(({ every }) => useNow(every), {
      initialProps: { every: 60_000 },
    });
    expect(result.current).toBe(1_000_000);
    act(() => vi.advanceTimersByTime(59_000));
    expect(result.current).toBe(1_000_000);
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(1_060_000);
    rerender({ every: 1_000 });
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(1_061_000);
    unmount();
    act(() => vi.advanceTimersByTime(5_000));
    expect(result.current).toBe(1_061_000);
  });
  it('pauses hidden clocks and catches up immediately when the window returns', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      vi.setSystemTime(1000);
      const { result, unmount } = renderHook(() => useNow(60000));
      act(() => vi.advanceTimersByTime(90000));
      expect(result.current).toBe(1000);
      hidden.mockReturnValue(false);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(result.current).toBe(91000);
      hidden.mockReturnValue(true);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(90000);
      });
      expect(result.current).toBe(91000);
      unmount();
    } finally {
      hidden.mockRestore();
    }
  });
  it('resumes a cached page once even if visibility did not change', () => {
    vi.setSystemTime(5000);
    const before = vi.getTimerCount();
    const { result, unmount } = renderHook(() => useNow(60000));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(vi.getTimerCount()).toBe(before);
    vi.setSystemTime(450000);
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(result.current).toBe(450000);
    expect(vi.getTimerCount()).toBe(before + 1);
    unmount();
    window.dispatchEvent(new Event('pageshow'));
    expect(vi.getTimerCount()).toBe(before);
  });
});
