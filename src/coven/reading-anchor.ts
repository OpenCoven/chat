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
