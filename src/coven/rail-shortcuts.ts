import { useEffect, useRef } from 'react';

export const LEFT_RAIL_SHORTCUT = 'Meta+\\ Control+\\';
export const RIGHT_RAIL_SHORTCUT = 'Meta+Shift+\\ Control+Shift+\\';
export const LEFT_RAIL_HINT = 'Toggle familiars (Cmd/Ctrl+\\)';
export const RIGHT_RAIL_HINT = 'Toggle inspector (Cmd/Ctrl+Shift+\\)';
export const SEARCH_SHORTCUT = 'Meta+K Control+K';
export const STEP_SHORTCUT = 'Meta+[ Meta+] Control+[ Control+]';
export const SEARCH_HINT = 'Search familiars (Cmd/Ctrl+K)';

// WebKit can clear isComposing before dispatching the final IME key.
function composing(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229;
}

/**
 * A fresh press of a key on its own. Held down, used with another key, or sent
 * while text is composed, it belongs to the field, the system or a screen reader.
 */
export function plainKey(event: KeyboardEvent): boolean {
  return !(
    event.defaultPrevented ||
    composing(event) ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  );
}

/**
 * A modifier chord the shell owns, ignored while composing text or while a
 * dialog, menu or listbox is open: those own the keyboard until they close.
 */
function shellChord(event: KeyboardEvent, code: string, key: string): boolean {
  return !(
    event.defaultPrevented ||
    composing(event) ||
    event.repeat ||
    event.altKey ||
    !(event.metaKey || event.ctrlKey) ||
    (event.code !== code && event.key.toLowerCase() !== key) ||
    document.querySelector(
      'dialog[open], [role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]',
    )
  );
}

export function useRailShortcuts(toggleLeft: () => void, toggleRight: () => void) {
  const toggleLeftRef = useRef(toggleLeft);
  const toggleRightRef = useRef(toggleRight);
  toggleLeftRef.current = toggleLeft;
  toggleRightRef.current = toggleRight;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shellChord(event, 'Backslash', '\\')) return;
      event.preventDefault();
      if (event.shiftKey) toggleRightRef.current();
      else toggleLeftRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

/**
 * Typing while nothing editable has focus starts a message: the handler gets
 * the character, puts it in the draft and focuses the composer, and the
 * keystroke's default is suppressed so the letter is not delivered twice.
 * Chords, function keys, and anything inside a dialog or menu are left alone.
 */
export function useTypeToCompose(compose: (key: string) => boolean) {
  const composeRef = useRef(compose);
  composeRef.current = compose;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        composing(event) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        !/^[^\p{C}\p{Z}]$/u.test(event.key)
      )
        return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) ||
          active.closest('dialog[open], [role="dialog"], [role="menu"], [role="listbox"]'))
      )
        return;
      if (composeRef.current(event.key)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

/**
 * Escape from anywhere in the window: it closes the find bar, or stops this
 * chat's run, as the composer's "esc · stop" control says. The host decides which
 * by what it enables, and enables neither while a drawer is open, since Escape
 * closes the drawer first. The key is left alone when something else has claimed
 * it, while a dialog is open, and while another text field, a menu or a listbox
 * has focus: those own Escape. The composer's own field handles the key itself
 * and claims it.
 */
export function useWindowEscape(enabled: boolean, act: () => void) {
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        composing(event) ||
        // A held key that closed something else isn't a second request.
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
      )
        return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) ||
          active.closest('[role="dialog"], [role="menu"], [role="listbox"]'))
      )
        return;
      event.preventDefault();
      actRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}

/** Cmd/Ctrl+[ and Cmd/Ctrl+] step to the previous or next familiar in the list. */
export function useStepShortcut(step: (direction: -1 | 1) => void) {
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey) return;
      const direction = shellChord(event, 'BracketLeft', '[')
        ? -1
        : shellChord(event, 'BracketRight', ']')
          ? 1
          : 0;
      if (!direction) return;
      event.preventDefault();
      stepRef.current(direction);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

/** Cmd/Ctrl+F opens the find bar over the conversation. */
export function useFindShortcut(open: () => void) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || !shellChord(event, 'KeyF', 'f')) return;
      event.preventDefault();
      openRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

/** Cmd/Ctrl+K reaches the familiar search from anywhere in the shell. */
export function useSearchShortcut(focusSearch: () => void) {
  const focusRef = useRef(focusSearch);
  focusRef.current = focusSearch;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || !shellChord(event, 'KeyK', 'k')) return;
      event.preventDefault();
      focusRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}

export const SETTINGS_SHORTCUT = 'Meta+, Control+,';
export const SETTINGS_HINT = 'Settings (Cmd/Ctrl+,)';

/** Cmd/Ctrl+, opens Settings, as in every Mac app. */
export function useSettingsShortcut(open: () => void) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || !shellChord(event, 'Comma', ',')) return;
      event.preventDefault();
      openRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
