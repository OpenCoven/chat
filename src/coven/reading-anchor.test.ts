import { describe, expect, it } from 'vitest';
import {
  clampScrollTop,
  distanceFromBottom,
  isNearBottom,
  NEAR_BOTTOM_PX,
  readScrollGeometry,
  scrollLimit,
} from './reading-anchor';

describe('reading-anchor scroll geometry', () => {
  it('computes scroll limits without returning negative values for short lists', () => {
    expect(scrollLimit({ scrollHeight: 1000, clientHeight: 300 })).toBe(700);
    expect(scrollLimit({ scrollHeight: 300, clientHeight: 300 })).toBe(0);
    expect(scrollLimit({ scrollHeight: 180, clientHeight: 300 })).toBe(0);
  });

  it('clamps overscroll bounces at both ends of the transcript', () => {
    expect(clampScrollTop(-24, 700)).toBe(0);
    expect(clampScrollTop(240, 700)).toBe(240);
    expect(clampScrollTop(745, 700)).toBe(700);
    expect(clampScrollTop(12, -10)).toBe(0);
  });

  it('reads live geometry and measures distance from the bottom edge', () => {
    const geometry = readScrollGeometry({ scrollTop: 620, scrollHeight: 1000, clientHeight: 300 });
    expect(geometry).toEqual({ scrollTop: 620, scrollHeight: 1000, clientHeight: 300 });
    expect(distanceFromBottom(geometry)).toBe(80);
    expect(distanceFromBottom({ scrollTop: 740, scrollHeight: 1000, clientHeight: 300 })).toBe(0);
    expect(distanceFromBottom({ scrollTop: -15, scrollHeight: 1000, clientHeight: 300 })).toBe(700);
  });

  it('evaluates near-bottom boundaries at the shared threshold', () => {
    expect(
      isNearBottom({
        scrollTop: 700 - NEAR_BOTTOM_PX,
        scrollHeight: 1000,
        clientHeight: 300,
      }),
    ).toBe(true);
    expect(
      isNearBottom({
        scrollTop: 700 - NEAR_BOTTOM_PX - 0.5,
        scrollHeight: 1000,
        clientHeight: 300,
      }),
    ).toBe(false);
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 200, clientHeight: 300 })).toBe(true);
  });
});
