import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultUpdateStore } from '../../lib/updater';
import { ChatLayout, type ChatLayoutProps } from '../chat-layout';
import { PREFERENCES_KEY, readPreferences } from '../preferences';
import { PEEK_DELAY_MS } from './use-reveal';

/** The familiar sidebar as the window mounts it: inside the real layout (#1238). */

const FAMILIARS = [
  { id: 'a', name: 'Astra', description: 'Reviews pull requests.' },
  { id: 'b', name: 'Bram' },
  { id: 'c', name: 'Cass' },
];

function props(patch: Partial<ChatLayoutProps> = {}): ChatLayoutProps {
  return {
    familiars: FAMILIARS,
    sessions: [],
    messages: [],
    familiarId: 'a',
    sessionId: '',
    draft: '',
    status: '',
    ready: true,
    connected: true,
    busy: false,
    loading: false,
    cancelling: false,
    error: '',
    onFamiliar: vi.fn(),
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onRefresh: vi.fn(),
    ...patch,
  };
}

/** A window whose width the test sets, answering the layout's media queries. */
function resizable(start: number) {
  let width = start;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? -1);
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: number) =>
    act(() => {
      width = next;
      for (const listener of [...listeners]) listener();
    });
}

const shell = () => document.querySelector('.coven-chat');
const sidebar = () => screen.getByRole('complementary', { name: 'Familiars sidebar' });
const search = () => screen.getByRole('searchbox', { name: 'Search familiars' });
const rows = () =>
  [...document.querySelectorAll('button.coven-agent-row')].map((row) =>
    row.getAttribute('aria-label'),
  );

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the pin', () => {
  const pin = () => within(sidebar()).getByRole('button', { name: /^(Pin|Unpin) familiars/ });

  it('is still pinned the next time Chat opens', () => {
    render(<ChatLayout {...props()} />);
    expect(shell()).toHaveAttribute('data-sidebar', 'closed');
    fireEvent.click(pin());
    cleanup();
    render(<ChatLayout {...props()} />);
    expect(shell()).toHaveAttribute('data-sidebar', 'open');
    fireEvent.click(pin());
    cleanup();
    render(<ChatLayout {...props()} />);
    expect(shell()).toHaveAttribute('data-sidebar', 'closed');
  });

  it('survives a trip through a narrow window, whose drawer is a separate thing', () => {
    const resize = resizable(1440);
    render(<ChatLayout {...props()} />);
    fireEvent.click(pin());
    resize(480);
    expect(shell()).toHaveAttribute('data-tier', 'compact');
    expect(shell()).toHaveAttribute('data-sidebar', 'closed');
    // Opening and closing the drawer says nothing about the pin.
    fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
    expect(shell()).toHaveAttribute('data-sidebar', 'open');
    fireEvent.click(screen.getByRole('button', { name: 'Hide familiars' }));
    expect(readPreferences().sidebarPinned).toBe(true);
    resize(1440);
    expect(shell()).toHaveAttribute('data-sidebar', 'open');
    expect(pin()).toHaveAccessibleName('Unpin familiars');
  });

  it('is never set by a drawer left open while the window widens', () => {
    const resize = resizable(480);
    render(<ChatLayout {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
    resize(1440);
    expect(shell()).toHaveAttribute('data-sidebar', 'closed');
    resize(480);
    expect(shell()).toHaveAttribute('data-sidebar', 'closed');
  });

  it('moves no focus when Cmd/Ctrl+\\ sets and clears it', () => {
    const toggle = () => fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true });
    render(<ChatLayout {...props()} />);
    screen.getByRole('textbox', { name: 'Message Astra' }).focus();
    toggle();
    expect(screen.getByRole('textbox', { name: 'Message Astra' })).toHaveFocus();
    const row = screen.getByRole('button', { name: 'Bram' });
    row.focus();
    toggle();
    expect(shell()).toHaveAttribute('data-sidebar', 'closed');
    expect(row).toHaveFocus();
  });

  it('leaves focus in the message box after Cmd/Ctrl+K was used once', () => {
    const resize = resizable(1440);
    render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true });
    expect(search()).toHaveFocus();
    const message = screen.getByRole('textbox', { name: 'Message Astra' });
    message.focus();
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true });
    expect(message).toHaveFocus();
    resize(1000);
    expect(message).toHaveFocus();
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true });
    expect(search()).toHaveFocus();
  });

  it('writes nothing until the reader pins', () => {
    render(<ChatLayout {...props()} />);
    expect(localStorage.getItem(PREFERENCES_KEY)).toBeNull();
    fireEvent.click(pin());
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}').sidebarPinned).toBe(true);
  });
});

describe('a window that narrows', () => {
  it('moves focus from the list to the tab that replaces it', () => {
    const resize = resizable(1440);
    render(<ChatLayout {...props()} />);
    screen.getByRole('button', { name: 'Bram' }).focus();
    resize(480);
    expect(screen.getByRole('button', { name: 'Show familiars' })).toHaveFocus();
  });

  it('moves no focus when nothing had it', () => {
    const resize = resizable(1440);
    render(<ChatLayout {...props()} />);
    // The details are open here, and close as the window narrows.
    if (!screen.queryByRole('complementary', { name: 'Familiar inspector' })) {
      fireEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
    }
    (document.activeElement as HTMLElement).blur();
    resize(1000);
    expect(document.body).toHaveFocus();
    resize(600);
    expect(document.body).toHaveFocus();
  });

  it('leaves focus in the message box', () => {
    const resize = resizable(1440);
    render(<ChatLayout {...props()} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    field.focus();
    resize(480);
    expect(field).toHaveFocus();
  });
});

describe('a window that widens', () => {
  it('leaves focus in the search, which is still on screen', () => {
    const resize = resizable(600);
    render(<ChatLayout {...props()} />);
    screen.getByRole('textbox', { name: 'Message Astra' }).focus();
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true });
    fireEvent.change(search(), { target: { value: 'br' } });
    resize(1440);
    expect(search()).toHaveFocus();
    expect(search()).toHaveValue('br');
  });
});

describe('a search', () => {
  const type = (value: string) => fireEvent.change(search(), { target: { value } });

  it('ends once a familiar is chosen, so the folded column shows everyone again', () => {
    const p = props();
    render(<ChatLayout {...p} />);
    type('bra');
    expect(rows()).toEqual(['Bram']);
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    expect(p.onFamiliar).toHaveBeenCalledWith('b');
    expect(search()).toHaveValue('');
    expect(rows()).toEqual(['Astra', 'Bram', 'Cass']);
  });

  it('goes on in the field after Clear search, whose button goes away', () => {
    render(<ChatLayout {...props()} />);
    type('zzz');
    const clear = screen.getByRole('button', { name: 'Clear search' });
    clear.focus();
    fireEvent.click(clear);
    expect(search()).toHaveValue('');
    expect(search()).toHaveFocus();
  });

  it('ends when Enter opens the first match', () => {
    render(<ChatLayout {...props()} />);
    type('cas');
    fireEvent.keyDown(search(), { key: 'Enter' });
    expect(search()).toHaveValue('');
    expect(rows()).toHaveLength(3);
  });

  it('no longer hides familiars from Cmd/Ctrl+[ and ] after a choice', () => {
    const p = props();
    const view = render(<ChatLayout {...p} />);
    type('bra');
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    view.rerender(<ChatLayout {...p} familiarId="b" />);
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
    expect(p.onFamiliar).toHaveBeenLastCalledWith('c');
  });

  it('keeps its matches while Cmd/Ctrl+] steps through them', () => {
    const p = props();
    render(<ChatLayout {...p} />);
    // Astra is chosen, and Bram, who comes next, doesn't match.
    type('cass');
    expect(rows()).toEqual(['Cass']);
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
    expect(p.onFamiliar).toHaveBeenLastCalledWith('c');
    expect(search()).toHaveValue('cass');
  });

  it('is not in play until there is more than spaces in it', () => {
    render(<ChatLayout {...props({ familiars: [], sessions: [] })} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search familiars' }), {
      target: { value: '  ' },
    });
    expect(screen.getByRole('status', { name: 'Familiar search results' })).toBeEmptyDOMElement();
    expect(screen.queryByText('No matching familiars.')).not.toBeInTheDocument();
    expect(screen.getByText(/^No active familiars\./)).toBeInTheDocument();
    // The spaces can still be cleared.
    expect(screen.getByRole('button', { name: 'Clear familiar search' })).toBeInTheDocument();
  });

  it('still in play is marked on the folded column', () => {
    render(<ChatLayout {...props()} />);
    expect(sidebar()).not.toHaveAttribute('data-filtered');
    type('bra');
    expect(sidebar()).toHaveAttribute('data-filtered', 'true');
    type('   ');
    expect(sidebar()).not.toHaveAttribute('data-filtered');
  });
});

describe('a familiar row', () => {
  it('is named by its tooltip, with the purpose after it when there is one', () => {
    render(<ChatLayout {...props()} />);
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveAttribute(
      'title',
      'Astra\nReviews pull requests.',
    );
    expect(screen.getByRole('button', { name: 'Bram' })).toHaveAttribute('title', 'Bram');
  });

  it('sits in a list, so a screen reader says how many there are and where it is', () => {
    render(<ChatLayout {...props()} />);
    const list = within(sidebar()).getByRole('list', { name: 'Familiars' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    for (const item of items) expect(within(item).getAllByRole('button')).toHaveLength(1);
  });

  it('moves focus with a plain arrow key, and leaves one held with another key alone', () => {
    render(<ChatLayout {...props()} />);
    const [first, second] = within(screen.getByRole('list', { name: 'Familiars' })).getAllByRole(
      'button',
    ) as [HTMLElement, HTMLElement];
    first.focus();
    for (const held of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey']) {
      fireEvent.keyDown(first, { key: 'ArrowDown', [held]: true });
      expect(first).toHaveFocus();
    }
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(second).toHaveFocus();
  });

  it('is not promised by a list when there is none to show', () => {
    render(<ChatLayout {...props({ familiars: [], familiarId: '' })} />);
    expect(within(sidebar()).queryByRole('list')).not.toBeInTheDocument();
  });
});

describe('the empty list', () => {
  const empty = (patch: Partial<ChatLayoutProps>) =>
    render(<ChatLayout {...props({ familiars: [], familiarId: '', ...patch })} />);

  it('says it is looking while Chat is still connecting, with Check again held in place', () => {
    empty({ connected: false, ready: false, loading: true, status: 'Checking local Coven...' });
    expect(within(sidebar()).getByText('Looking for your familiars…')).toBeInTheDocument();
    expect(sidebar()).not.toHaveTextContent('Connect to your local Coven CLI');
    // The button just pressed must not vanish from under the reader.
    expect(within(sidebar()).getByRole('button', { name: 'Check again' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('hands focus from Check for familiars to the first one it finds', () => {
    const view = empty({});
    const check = within(sidebar()).getByRole('button', { name: 'Check for familiars' });
    act(() => check.focus());
    view.rerender(<ChatLayout {...props()} />);
    expect(within(sidebar()).getByRole('button', { name: 'Astra' })).toHaveFocus();
  });

  it('leaves focus alone when familiars arrive and it was elsewhere', () => {
    const view = empty({});
    act(() => search().focus());
    view.rerender(<ChatLayout {...props()} />);
    expect(search()).toHaveFocus();
  });

  it('says to connect only once Coven has not answered', () => {
    empty({ connected: false, ready: false });
    expect(sidebar()).toHaveTextContent('Connect to your local Coven CLI to see your familiars.');
    expect(within(sidebar()).getByRole('button', { name: 'Check again' })).not.toHaveAttribute(
      'aria-disabled',
    );
  });
});

describe('revealing the folded list', () => {
  const rest = () => act(() => vi.advanceTimersByTime(PEEK_DELAY_MS));
  const mouse = { pointerType: 'mouse', clientX: 30, clientY: 200 };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits while a drag from the chat passes over it, and comes once the button is up', () => {
    render(<ChatLayout {...props()} />);
    fireEvent.pointerEnter(sidebar(), { ...mouse, buttons: 1 });
    fireEvent.pointerMove(sidebar(), { ...mouse, buttons: 1 });
    rest();
    expect(sidebar()).not.toHaveAttribute('data-peek');
    fireEvent.pointerMove(sidebar(), { ...mouse, buttons: 0 });
    rest();
    expect(sidebar()).toHaveAttribute('data-peek', 'true');
  });

  it('takes the pointer on the avatars, not one the keyboard opened the list over', () => {
    render(<ChatLayout {...props()} />);
    fireEvent.pointerEnter(sidebar(), { ...mouse, clientX: 150 });
    fireEvent.pointerMove(sidebar(), { ...mouse, clientX: 160 });
    rest();
    expect(sidebar()).not.toHaveAttribute('data-peek');
    fireEvent.pointerMove(sidebar(), { ...mouse, clientX: 30 });
    rest();
    expect(sidebar()).toHaveAttribute('data-peek', 'true');
    // Once it is out, the pointer is free to cross it.
    fireEvent.pointerMove(sidebar(), { ...mouse, clientX: 200 });
    rest();
    expect(sidebar()).toHaveAttribute('data-peek', 'true');
  });

  it('is put away by Escape, before Escape stops a run, until the pointer comes back', () => {
    const p = props({ busy: true, runFamiliarId: 'a' });
    render(<ChatLayout {...p} />);
    const pressEscape = () => fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerEnter(sidebar(), mouse);
    rest();
    expect(sidebar()).toHaveAttribute('data-peek', 'true');
    pressEscape();
    expect(sidebar()).not.toHaveAttribute('data-peek');
    expect(p.onCancel).not.toHaveBeenCalled();
    fireEvent.pointerMove(sidebar(), { ...mouse, clientY: 260 });
    rest();
    expect(sidebar()).not.toHaveAttribute('data-peek');
    pressEscape();
    expect(p.onCancel).toHaveBeenCalledOnce();
    fireEvent.pointerLeave(sidebar(), mouse);
    fireEvent.pointerEnter(sidebar(), mouse);
    rest();
    expect(sidebar()).toHaveAttribute('data-peek', 'true');
  });

  it('is put away by Escape from the message box too, and the run goes on', () => {
    const p = props({ busy: true, runFamiliarId: 'a' });
    render(<ChatLayout {...p} />);
    const message = screen.getByRole('textbox', { name: 'Message Astra' });
    message.focus();
    fireEvent.pointerEnter(sidebar(), mouse);
    rest();
    expect(sidebar()).toHaveAttribute('data-peek', 'true');
    fireEvent.keyDown(message, { key: 'Escape' });
    expect(sidebar()).not.toHaveAttribute('data-peek');
    expect(message).toHaveFocus();
    expect(p.onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(message, { key: 'Escape' });
    expect(p.onCancel).toHaveBeenCalledOnce();
  });

  it('hands focus back to the message box on Escape when the keyboard opened it', () => {
    const p = props({ busy: true, runFamiliarId: 'a' });
    render(<ChatLayout {...p} />);
    const row = screen.getAllByRole('button', { name: /^Astra/ })[0] as HTMLElement;
    row.focus();
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(screen.getByRole('textbox', { name: 'Message Astra' })).toHaveFocus();
    expect(p.onCancel).not.toHaveBeenCalled();
    // From the message box, Escape is the run's again.
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Astra' }), { key: 'Escape' });
    expect(p.onCancel).toHaveBeenCalledOnce();
  });

  it('clears a search with the first Escape and leaves with the second', () => {
    render(<ChatLayout {...props()} />);
    const search = screen.getByRole('searchbox', { name: 'Search familiars' });
    search.focus();
    fireEvent.change(search, { target: { value: 'b' } });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    // Still held down, it is the same press.
    fireEvent.keyDown(search, { key: 'Escape', repeat: true });
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.getByRole('textbox', { name: 'Message Astra' })).toHaveFocus();
  });

  it('stays when Escape only cancels what an input method is composing', () => {
    const p = props({ busy: true, runFamiliarId: 'a' });
    render(<ChatLayout {...p} />);
    const search = screen.getByRole('searchbox', { name: 'Search familiars' });
    search.focus();
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      fireEvent.keyDown(search, { key: 'Escape', ...composing });
      expect(search).toHaveFocus();
    }
    expect(p.onCancel).not.toHaveBeenCalled();
  });

  it('leaves Escape to the run when it is pinned beside the chat', () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sidebarPinned: true }));
    const p = props({ busy: true, runFamiliarId: 'a' });
    render(<ChatLayout {...p} />);
    const row = screen.getAllByRole('button', { name: /^Astra/ })[0] as HTMLElement;
    row.focus();
    fireEvent.keyDown(row, { key: 'Escape' });
    expect(row).toHaveFocus();
    expect(p.onCancel).toHaveBeenCalledOnce();
  });
});

describe('an update that is ready', () => {
  const offered = () =>
    vi.spyOn(defaultUpdateStore, 'state').mockReturnValue({
      kind: 'available',
      version: '9.9.9',
      currentVersion: '0.1.0',
    } as ReturnType<typeof defaultUpdateStore.state>);

  it('shows on the settings button in the chat while the list is folded', () => {
    offered();
    render(<ChatLayout {...props()} />);
    // Folded, the list's own button is out of sight, so the chat's carries it.
    const main = within(screen.getByRole('main'));
    fireEvent.click(main.getByRole('button', { name: 'Open settings, update available' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveTextContent('9.9.9');
  });

  it('shows in the list while that is pinned, and opens the same page', () => {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ sidebarPinned: true }));
    offered();
    render(<ChatLayout {...props()} />);
    expect(screen.queryByRole('button', { name: /^Open settings/ })).not.toBeInTheDocument();
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Settings, update available' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveTextContent('9.9.9');
  });
});

describe('the compact drawer', () => {
  it('clears its search with one Escape and closes with the next', () => {
    resizable(390);
    render(<ChatLayout {...props()} />);
    const tab = screen.getByRole('button', { name: 'Show familiars' });
    fireEvent.click(tab);
    search().focus();
    fireEvent.change(search(), { target: { value: 'ced' } });
    fireEvent.keyDown(search(), { key: 'Escape' });
    expect(search()).toHaveValue('');
    for (const other of [
      { repeat: true },
      { isComposing: true },
      { keyCode: 229 },
      { ctrlKey: true },
    ]) {
      fireEvent.keyDown(search(), { key: 'Escape', ...other });
      expect(search()).toHaveFocus();
    }
    fireEvent.keyDown(search(), { key: 'Escape' });
    expect(tab).toHaveFocus();
  });

  it('gives focus to its tab when it closes, even if the click that opened it never had it', () => {
    resizable(480);
    render(<ChatLayout {...props()} />);
    // WebKit, the Mac window's engine, doesn't focus a button that is clicked.
    fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
    expect(screen.getByRole('button', { name: 'Hide familiars' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Close panels' }));
    expect(screen.getByRole('button', { name: 'Show familiars' })).toHaveFocus();
  });
});
