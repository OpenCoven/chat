import { fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { useScrollEdges } from './scroll-edges';

function List({ count }: { count: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useScrollEdges(ref, count);
  return (
    <div ref={ref} data-testid="scroller">
      <p>{count}</p>
    </div>
  );
}

/** jsdom lays nothing out, so the sizes are the test's own. */
function size(node: HTMLElement, content: number, view: number) {
  Object.defineProperty(node, 'scrollHeight', { configurable: true, value: content });
  Object.defineProperty(node, 'clientHeight', { configurable: true, value: view });
}

describe('useScrollEdges', () => {
  it('names each end with more past it, and nothing when everything fits', () => {
    const view = render(<List count={1} />);
    const scroller = screen.getByTestId('scroller');
    expect(scroller).not.toHaveAttribute('data-more');
    size(scroller, 500, 200);
    view.rerender(<List count={9} />);
    expect(scroller).toHaveAttribute('data-more', 'below');
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);
    expect(scroller).toHaveAttribute('data-more', 'both');
    // Within a pixel of the end is the end.
    scroller.scrollTop = 299.4;
    fireEvent.scroll(scroller);
    expect(scroller).toHaveAttribute('data-more', 'above');
    size(scroller, 200, 200);
    scroller.scrollTop = 0;
    view.rerender(<List count={2} />);
    expect(scroller).not.toHaveAttribute('data-more');
  });
});
