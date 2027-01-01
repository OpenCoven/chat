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

it('ignores lost capture from another pointer and finishes the active drag once', () => {
  const { handle, onPreview, onCommit } = startDrag();
  fireEvent.pointerMove(handle, { pointerId: 4, clientX: 180 });
  fireEvent.lostPointerCapture(handle, { pointerId: 9 });
  expect(onCommit).not.toHaveBeenCalled();
  expect(onPreview).toHaveBeenLastCalledWith(460);
  fireEvent.lostPointerCapture(handle, { pointerId: 4 });
  fireEvent.pointerUp(handle, { pointerId: 4 });
  expect(onPreview).toHaveBeenLastCalledWith(null);
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(460);
});

it('clears an unfinished preview on unmount without saving it', () => {
  const { handle, onPreview, onCommit, unmount } = startDrag();
  fireEvent.pointerMove(handle, { pointerId: 4, clientX: 130 });
  expect(onPreview).toHaveBeenLastCalledWith(410);
  unmount();
  expect(onPreview).toHaveBeenLastCalledWith(null);
  expect(onCommit).not.toHaveBeenCalled();
});
