/**
 * Puts text on the clipboard and reports whether it got there. The async
 * clipboard API is the normal path; the legacy `execCommand` path covers a
 * webview that withholds it. A `false` is shown to the reader as a failure,
 * never as "Copied".
 */
export async function copyText(
  text: string,
  stillCurrent: () => boolean = () => true,
): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }
  // A delayed denial must not replace a newer copy via the fallback.
  if (!stillCurrent()) return false;
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const host = document.createElement('textarea');
  host.value = text;
  host.setAttribute('readonly', '');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'fixed';
  host.style.top = '0';
  host.style.left = '0';
  host.style.opacity = '0';
  const active = document.activeElement;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange())
    : [];
  // An open modal leaves the rest of the page inert, so the copy target joins
  // the dialog the reader is in. The command copies whatever is selected, so
  // unless the target holds focus and all of its text, nothing true was copied.
  (active?.closest('dialog[open]') ?? document.body).appendChild(host);
  try {
    host.focus({ preventScroll: true });
    host.select();
    if (
      document.activeElement !== host ||
      host.selectionStart !== 0 ||
      host.selectionEnd !== host.value.length
    )
      return false;
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    host.remove();
    if (active instanceof HTMLElement && active.isConnected) active.focus({ preventScroll: true });
    if (
      selection &&
      ranges.length &&
      !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
    ) {
      selection.removeAllRanges();
      for (const range of ranges) {
        if (range.commonAncestorContainer.isConnected) selection.addRange(range);
      }
    }
  }
}
