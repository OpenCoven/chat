import { type PointerEvent, useEffect, useRef, useState } from 'react';

/** The list's width with its names out: `--coven-reveal-w`. */
export const REVEAL_WIDTH = 272;
/** Its width folded to the avatars: `--coven-avatar-rail-w`. */
export const FOLDED_WIDTH = 60;
/** How long a mouse rests on the folded list before its names reveal. */
export const PEEK_DELAY_MS = 120;
/** How far the pointer must move from a press before resting re-reveals the list. */
export const PEEK_MOVE_PX = 6;

/**
 * Reveals the folded list while a mouse rests on it. Touch has no hover, and a
 * tap must never leave the list open over the chat, so only a mouse counts.
 * Keyboard focus reveals it too, but that is the stylesheet's `:focus-visible`.
 *
 * `enabled` is off in a compact window, where the list is a drawer.
 */
export function useReveal(enabled: boolean) {
  const [peek, setPeek] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Where the last press landed. A choice folds the list under a pointer that
  // hasn't moved, and browsers send a pointermove at the same spot whenever
  // the layout under it changes: only a real move away re-arms the reveal.
  const press = useRef<{ x: number; y: number } | null>(null);
  // Escape folded it under a resting pointer: it stays so until the pointer leaves.
  const dismissed = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  function cancel() {
    clearTimeout(timer.current);
    timer.current = undefined;
  }
  function arm() {
    cancel();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setPeek(true);
    }, PEEK_DELAY_MS);
  }
  function fold() {
    cancel();
    setPeek(false);
  }
  /** A held button is a drag that began elsewhere, such as selecting text in the chat. */
  const resting = (event: PointerEvent) =>
    enabled && event.pointerType === 'mouse' && !event.buttons;

  /**
   * On the avatars, which is all a folded list shows. Further in, the keyboard
   * opened the list over a pointer that was resting on the chat.
   */
  const onAvatars = (event: PointerEvent) => {
    const list = event.currentTarget;
    const { left, right } = list.getBoundingClientRect();
    const rtl = getComputedStyle(list).direction === 'rtl';
    return (rtl ? right - event.clientX : event.clientX - left) <= FOLDED_WIDTH;
  };

  return {
    revealed: enabled && peek,
    /** A choice was made: get out of the way of the conversation it opened. */
    fold,
    /** The reader sent it away; it waits for the pointer to come back. */
    dismiss() {
      dismissed.current = true;
      fold();
    },
    handlers: {
      onPointerEnter(event: PointerEvent) {
        if (resting(event) && onAvatars(event)) arm();
      },
      onPointerMove(event: PointerEvent) {
        // After a choice folds it, resting on the avatars again reveals it.
        if (!resting(event) || peek || timer.current || dismissed.current) return;
        const from = press.current;
        if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) < PEEK_MOVE_PX) {
          return;
        }
        if (!onAvatars(event)) return;
        press.current = null;
        arm();
      },
      onPointerDown(event: PointerEvent) {
        // A press inside the list holds it open at once. Otherwise a click
        // into a list that keyboard focus revealed would move focus off it,
        // fold it before the release, and land on the chat beneath.
        if (!enabled || event.pointerType !== 'mouse') return;
        cancel();
        press.current = { x: event.clientX, y: event.clientY };
        dismissed.current = false;
        setPeek(true);
      },
      onPointerLeave() {
        press.current = null;
        dismissed.current = false;
        fold();
      },
    },
  };
}
