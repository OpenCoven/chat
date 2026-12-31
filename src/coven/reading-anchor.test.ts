import { describe, expect, it } from 'vitest';
import type { ChatMessage } from './events';
import {
  adjustSeenCountForEviction,
  clampScrollTop,
  classifySessionTransition,
  countPrependedMessages,
  distanceFromBottom,
  findUniquePassageAnchor,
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

describe('classifySessionTransition', () => {
  it('distinguishes same-session updates, verified successors, and navigation', () => {
    expect(
      classifySessionTransition(
        { familiarId: 'f1', sessionId: 's1' },
        { familiarId: 'f1', sessionId: 's1' },
      ),
    ).toBe('same-session');

    expect(
      classifySessionTransition(
        { familiarId: 'f1', sessionId: 's1' },
        { familiarId: 'f1', sessionId: 's2', verifiedParent: 's1' },
      ),
    ).toBe('verified-successor');

    // First saved message in a new conversation has an empty previous session id.
    expect(
      classifySessionTransition(
        { familiarId: 'f1', sessionId: '' },
        { familiarId: 'f1', sessionId: 's1', verifiedParent: '' },
      ),
    ).toBe('verified-successor');

    // Without a matching verifiedParent, or when switching familiars, treat as navigation.
    expect(
      classifySessionTransition(
        { familiarId: 'f1', sessionId: '' },
        { familiarId: 'f1', sessionId: 's1' },
      ),
    ).toBe('navigation');
    expect(
      classifySessionTransition(
        { familiarId: 'f1', sessionId: 's1' },
        { familiarId: 'f1', sessionId: 's2', verifiedParent: 'other' },
      ),
    ).toBe('navigation');
    expect(
      classifySessionTransition(
        { familiarId: 'f1', sessionId: 's1' },
        { familiarId: 'f2', sessionId: 's2', verifiedParent: 's1' },
      ),
    ).toBe('navigation');
  });
});

describe('findUniquePassageAnchor', () => {
  const msg = (id: string, role: string, text: string): ChatMessage => ({ id, role, text });

  it('matches a surviving unique text passage even when successor IDs renumber', () => {
    const previous = [msg('1', 'user', 'Old'), msg('2', 'assistant', 'Unique passage')];
    const next = [msg('1', 'assistant', 'Unique passage'), msg('2', 'user', 'Follow-up')];
    expect(findUniquePassageAnchor(previous, next, '2', -14)).toEqual({ id: '1', offset: -14 });
  });

  it('returns null for repeated, tool, empty, or evicted passages', () => {
    const repeated = [msg('1', 'user', 'ok'), msg('2', 'user', 'ok')];
    expect(findUniquePassageAnchor(repeated, [msg('1', 'user', 'ok')], '2', 10)).toBeNull();
    expect(findUniquePassageAnchor([msg('1', 'user', 'ok')], repeated, '1', 10)).toBeNull();
    expect(
      findUniquePassageAnchor(
        [{ id: '1', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'ls' } }],
        [{ id: '1', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'ls' } }],
        '1',
        0,
      ),
    ).toBeNull();
    expect(
      findUniquePassageAnchor(
        [msg('1', 'assistant', 'Gone')],
        [msg('1', 'assistant', 'Other')],
        '1',
        5,
      ),
    ).toBeNull();
    expect(
      findUniquePassageAnchor([msg('1', 'assistant', '')], [msg('1', 'assistant', '')], '1', 0),
    ).toBeNull();
  });
});

describe('unread baseline adjustments', () => {
  const msg = (id: string, role: string, text: string): ChatMessage => ({ id, role, text });

  it('shifts seenCount across bounded history eviction, including uninitialized scroll-up baselines', () => {
    expect(adjustSeenCountForEviction(1, 3, 2)).toBe(0);
    expect(adjustSeenCountForEviction(null, 10, 8)).toBe(8);
    expect(adjustSeenCountForEviction(null, 10, 11)).toBe(10);
    expect(adjustSeenCountForEviction(2, 5, 1)).toBe(0);
  });

  it('counts prepended older turns without swallowing concurrent newer arrivals', () => {
    const current = [msg('1', 'user', 'Q1'), msg('2', 'assistant', 'A1')];
    const prepended = [
      msg('1', 'user', 'Earlier Q'),
      msg('2', 'assistant', 'Earlier A'),
      msg('3', 'user', 'Q1'),
      msg('4', 'assistant', 'A1'),
    ];
    expect(countPrependedMessages(current, prepended)).toBe(2);
    expect(countPrependedMessages(current, [...prepended, msg('5', 'assistant', 'New')])).toBe(2);
    expect(countPrependedMessages(current, current)).toBe(0);
    expect(countPrependedMessages([], prepended)).toBe(4);
  });
});
