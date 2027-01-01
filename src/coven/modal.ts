/** Closed a moment ago, with the `close` event still on its way. */
const closing = new WeakMap<HTMLDialogElement, (event: Event) => void>();

/**
 * Opens a `<dialog>` as a modal. Hosts without `showModal` (jsdom) get the
 * plain `open` attribute so the content still renders and can be closed.
 */
export function openModal(dialog: HTMLDialogElement) {
  if (dialog.hasAttribute('open')) return;
  // A queued close from the previous opening must not dismiss this one.
  closing.delete(dialog);
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
      return;
    } catch {
      // Not connected yet, or already open non-modally: fall through.
    }
  }
  dialog.setAttribute('open', '');
}

/** Closes a dialog opened by `openModal`, firing `close` where the host does not. */
export function closeModal(dialog: HTMLDialogElement) {
  if (!dialog.hasAttribute('open')) return;
  if (typeof dialog.close === 'function') {
    // Native close events arrive in order, potentially after several reopens.
    // Consume one event per close and leave nested dialogs' events alone.
    const delivered = (event: Event) => {
      if (event.target !== dialog) return;
      dialog.removeEventListener('close', delivered, true);
      if (closing.get(dialog) === delivered) closing.delete(dialog);
      else event.stopImmediatePropagation();
    };
    closing.set(dialog, delivered);
    dialog.addEventListener('close', delivered, true);
    dialog.close();
    return;
  }
  dialog.removeAttribute('open');
  dialog.dispatchEvent(new Event('close'));
}
