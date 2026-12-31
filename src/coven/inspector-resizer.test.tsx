import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { InspectorResizer } from './inspector-resizer';

function startDrag() {
  const onCommit = vi.fn();
  const onPreview = vi.fn();
  const { unmount } = render(
    <InspectorResizer
      width={480}
      room={480}
      direction="rtl"
      onPreview={onPreview}
      onCommit={onCommit}
    />,
  );
  const handle = screen.getByRole('separator');
  fireEvent.pointerDown(handle, { pointerId: 4, button: 0, clientX: 200 });
  expect(onPreview).toHaveBeenCalledWith(480);
  return { handle, onPreview, onCommit, unmount };
}

it('keeps a wider preference on a click or a drag back to the start', () => {
  for (const movement of [[], [180, 200]]) {
    const { handle, onCommit, onPreview, unmount } = startDrag();
    for (const clientX of movement) fireEvent.pointerMove(handle, { pointerId: 4, clientX });
    fireEvent.pointerUp(handle, { pointerId: 4, clientX: 200 });
    expect(onPreview).toHaveBeenLastCalledWith(null);
    expect(onCommit).not.toHaveBeenCalled();
    unmount();
  }
});
