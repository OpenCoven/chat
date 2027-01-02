import { type RefObject, useLayoutEffect } from 'react';

/**
 * Names the ends of a scroller that have more past them, as `data-more`
 * (`above`, `below` or `both`), so its stylesheet can fade those ends. The
 * attribute is written straight to the element: scrolling renders nothing.
 *
 * `count` is how many items it holds. A change re-measures at once, since
 * neither box has to change size when the list inside one does.
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, count: number) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: count re-measures, see above.
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const measure = () => {
      // A pixel of slack: zoomed windows report fractional scroll positions.
      const above = scroller.scrollTop > 1;
      const below = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1;
      const more = above && below ? 'both' : above ? 'above' : below ? 'below' : '';
      if (more) scroller.dataset.more = more;
      else delete scroller.dataset.more;
    };
    measure();
    scroller.addEventListener('scroll', measure, { passive: true });
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(scroller);
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [ref, count]);
}

/** Clear of the fade `useScrollEdges` puts on an end, as `scroll-padding-block` is in CSS. */
const CLEAR_OF_FADE = 32;

/** Scrolls the list, and only as far as it takes, until its current row is clear of the fades. */
function showCurrent(scroller: HTMLElement) {
  const row = scroller.querySelector('[aria-current="true"]');
  if (!row) return;
  const view = scroller.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  const above = view.top + CLEAR_OF_FADE - box.top;
  const below = box.bottom - (view.bottom - CLEAR_OF_FADE);
  if (box.top < view.top) scroller.scrollTop -= above;
  else if (box.bottom > view.bottom) scroller.scrollTop += below;
}

/** Whether the current row was wholly in view while the list was `height` tall. */
function fitted(scroller: HTMLElement, height: number): boolean {
  const row = scroller.querySelector('[aria-current="true"]');
  if (!row) return false;
  const top = scroller.getBoundingClientRect().top;
  const box = row.getBoundingClientRect();
  return box.top >= top && box.bottom <= top + height;
}

/**
 * Brings the current row into view when the choice changes, however it was
 * made: a step from the keyboard, or the chat Chat reopened with. A list the
 * reader is scrolling, or one that merely reorders, stays where it is.
 *
 * A row in view also stays in view as the list changes height. That is a window
 * made shorter, or a launch whose stylesheet lands after the first render: until
 * then the list is as tall as its rows, and has nothing to scroll.
 *
 * `current` names the choice and is empty while nothing should move.
 */
export function useCurrentInView(ref: RefObject<HTMLElement | null>, current: string) {
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!scroller || !current) return;
    showCurrent(scroller);
    if (typeof ResizeObserver === 'undefined') return;
    let height = scroller.clientHeight;
    const observer = new ResizeObserver(() => {
      if (scroller.clientHeight === height) return;
      if (fitted(scroller, height)) showCurrent(scroller);
      height = scroller.clientHeight;
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [ref, current]);
}

/**
 * A drawer opens afresh: at the top, where the latest activity is, or as far
 * down as the current row needs. Where it was left last time means nothing now.
 */
export function useFreshStart(ref: RefObject<HTMLElement | null>, opened: boolean) {
  useLayoutEffect(() => {
    if (!ref.current || !opened) return;
    ref.current.scrollTop = 0;
    showCurrent(ref.current);
  }, [ref, opened]);
}
