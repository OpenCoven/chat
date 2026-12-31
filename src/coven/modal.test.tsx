import { act, render } from '@testing-library/react';
import { StrictMode, useEffect, useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeModal, openModal } from './modal';

/** Browsers send `close` a task after the dialog closes; jsdom has no dialogs at all. */
function browserDialogs() {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  proto.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  return () => {
    delete proto.showModal;
    delete proto.close;
  };
}

function Sheet({ onClose }: Readonly<{ onClose: () => void }>) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    openModal(node);
    return () => closeModal(node);
  }, []);
  return <dialog ref={ref} onClose={onClose} />;
}

describe('openModal and closeModal', () => {
  let restore = () => {};
  afterEach(() => restore());

  it('ignores earlier closes after a microtask reopen and reports the final dismissal once', async () => {
    restore = browserDialogs();
    const node = document.createElement('dialog');
    const dismissed = vi.fn();
    node.addEventListener('close', dismissed);
    const flush = () => new Promise<void>((done) => setTimeout(done));
    openModal(node);
    closeModal(node);
    await Promise.resolve();
    openModal(node);
    await flush();
    expect(dismissed).not.toHaveBeenCalled();

    closeModal(node);
    await Promise.resolve();
    openModal(node);
    closeModal(node);
    await flush();
    expect(dismissed).toHaveBeenCalledTimes(1);
  });

  it('keeps a nested close separate from the parent’s queued close', async () => {
    restore = browserDialogs();
    const parent = document.createElement('dialog');
    const child = parent.appendChild(document.createElement('dialog'));
    const childClosed = vi.fn();
    const parentClosed = vi.fn();
    child.addEventListener('close', childClosed);
    parent.addEventListener('close', parentClosed);
    openModal(parent);
    openModal(child);
    closeModal(child);
    closeModal(parent);
    openModal(parent);
    await new Promise<void>((done) => setTimeout(done));
    expect(childClosed).toHaveBeenCalledTimes(1);
    expect(parentClosed).not.toHaveBeenCalled();
  });

  it('reports each synchronous or fallback dismissal once across reopens', () => {
    const dialog = document.createElement('dialog');
    const dismissed = vi.fn();
    dialog.addEventListener('close', dismissed);
    Object.defineProperties(dialog, {
      showModal: { value: undefined },
      close: { value: undefined, writable: true },
    });
    openModal(dialog);
    closeModal(dialog);
    expect(dismissed).toHaveBeenCalledTimes(1);
    dialog.close = () => {
      dialog.removeAttribute('open');
      dialog.dispatchEvent(new Event('close'));
    };
    openModal(dialog);
    closeModal(dialog);
    openModal(dialog);
    closeModal(dialog);
    expect(dismissed).toHaveBeenCalledTimes(3);
  });

  it('keep a dialog open when a development build opens it twice, and still report a real close', async () => {
    restore = browserDialogs();
    const onClose = vi.fn();
    const { container, unmount } = render(
      <StrictMode>
        <Sheet onClose={onClose} />
      </StrictMode>,
    );
    const tick = () => act(() => new Promise((done) => setTimeout(done, 5)));
    await tick();
    const dialog = container.querySelector('dialog');
    expect(dialog).toHaveAttribute('open');
    expect(onClose).not.toHaveBeenCalled();

    if (dialog) closeModal(dialog);
    await tick();
    expect(onClose).toHaveBeenCalledTimes(1);
    // While the stand-in dialog methods are still here.
    unmount();
  });
});
