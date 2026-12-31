import type { ChatMessage } from './events';

/**
 * Scroll-geometry types and pure helpers for transcript reading-position preservation.
 */

/** Distance from the end (in pixels) within which scrolling down counts as reaching it. */
export const NEAR_BOTTOM_PX = 80;

/** Live scroll measurements read from a scrollable transcript container. */
export type ScrollGeometry = Readonly<{
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}>;

/** Surviving transcript row and its vertical offset relative to the viewport top. */
export type PassageAnchor = Readonly<{
  id: string;
  offset: number;
}>;

/** Identity of the currently displayed conversation in the transcript. */
export type SessionIdentity = Readonly<{
  familiarId: string;
  sessionId: string;
}>;

/** Classification of a transition between two transcript states. */
export type SuccessorTransition = 'same-session' | 'verified-successor' | 'navigation';

/** Maximum valid `scrollTop` for the given container geometry. */
export function scrollLimit(
  geometry: Pick<ScrollGeometry, 'scrollHeight' | 'clientHeight'>,
): number {
  return Math.max(0, geometry.scrollHeight - geometry.clientHeight);
}

/** Clamps a scroll offset to the valid `[0, max]` range, treating overscroll bounce as the edge. */
export function clampScrollTop(scrollTop: number, max: number): number {
  const bound = Math.max(0, max);
  return Math.min(Math.max(scrollTop, 0), bound);
}

/** Reads the live scroll geometry of an HTML element. */
export function readScrollGeometry(
  element: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
): ScrollGeometry {
  return {
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  };
}

/** Distance in pixels between the current clamped scroll position and the end of the list. */
export function distanceFromBottom(geometry: ScrollGeometry): number {
  const max = scrollLimit(geometry);
  return max - clampScrollTop(geometry.scrollTop, max);
}

/** Whether the live scroll geometry sits within `threshold` pixels of the end. */
export function isNearBottom(geometry: ScrollGeometry, threshold = NEAR_BOTTOM_PX): boolean {
  return distanceFromBottom(geometry) <= threshold;
}

/**
 * Distinguishes an in-place update or host-verified successor from navigation
 * to another familiar or unverified conversation.
 */
export function classifySessionTransition(
  previous: SessionIdentity,
  next: SessionIdentity & Readonly<{ verifiedParent?: string | undefined }>,
): SuccessorTransition {
  if (previous.familiarId === next.familiarId && previous.sessionId === next.sessionId) {
    return 'same-session';
  }
  if (
    previous.familiarId === next.familiarId &&
    next.verifiedParent !== undefined &&
    previous.sessionId === next.verifiedParent
  ) {
    return 'verified-successor';
  }
  return 'navigation';
}

/**
 * Matches a single surviving, unambiguous text passage across a renumbered
 * successor history. Repeated or missing passages return null so the caller
 * retains the existing scroll offset without guessing.
 */
export function findUniquePassageAnchor(
  previousMessages: readonly ChatMessage[],
  nextMessages: readonly ChatMessage[],
  visibleBlockId: string | undefined,
  offset: number,
): PassageAnchor | null {
  if (!visibleBlockId) return null;
  const old = previousMessages.find((message) => message.id === visibleBlockId);
  if (!old?.text || old.tool) return null;
  const same = (message: ChatMessage) => message.role === old.role && message.text === old.text;
  const match = nextMessages.find(same);
  if (
    !match ||
    nextMessages.findLast(same) !== match ||
    previousMessages.find(same) !== old ||
    previousMessages.findLast(same) !== old
  ) {
    return null;
  }
  return { id: match.id, offset };
}

/**
 * Adjusts the unread baseline when a bounded successor drops oldest messages.
 * Also initializes the baseline when the reader scrolled up right before the
 * update committed (before `onScroll` fired).
 */
export function adjustSeenCountForEviction(
  seenCount: number | null,
  previousCount: number,
  nextCount: number,
): number {
  const removed = Math.max(0, previousCount - nextCount);
  const base = seenCount ?? previousCount;
  return Math.max(0, base - removed);
}

function sameMessageContent(a: ChatMessage, b: ChatMessage): boolean {
  return (
    a.role === b.role && a.text === b.text && a.notice === b.notice && a.tool?.name === b.tool?.name
  );
}

/**
 * Counts how many older messages were prepended ahead of `previousMessages`.
 * Matches the preserved slice by content so renumbered IDs still align and any
 * newly appended replies remain counted as unread.
 */
export function countPrependedMessages(
  previousMessages: readonly ChatMessage[],
  nextMessages: readonly ChatMessage[],
): number {
  const prevLen = previousMessages.length;
  const nextLen = nextMessages.length;
  if (nextLen <= prevLen) return 0;
  if (prevLen === 0) return nextLen;
  for (let start = nextLen - prevLen; start >= 0; start -= 1) {
    let matched = true;
    for (let index = 0; index < prevLen; index += 1) {
      const prev = previousMessages[index];
      const next = nextMessages[start + index];
      if (!prev || !next || !sameMessageContent(prev, next)) {
        matched = false;
        break;
      }
    }
    if (matched) return start;
  }
  return nextLen - prevLen;
}
