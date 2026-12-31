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
