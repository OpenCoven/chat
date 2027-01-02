import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenChannel, ScreenRelay } from '../lib/screen-relay';
import {
  activityCounts,
  ChatLayout,
  type ChatLayoutProps,
  composerCopy,
  emptyThreadText,
  findMatches,
  LONG_WAIT_MS,
  lastRunText,
  liveRowText,
  matchesFamiliar,
  missionsEmptyText,
  overviewEmptyText,
  PEEK_DELAY_MS,
  PEEK_MOVE_PX,
  PROMPT_LIMIT_BYTES,
  pathEnd,
  RUNNING_PLACEHOLDER,
  runStatusText,
  sameBlock,
  toolTurnSummary,
  UNBUDGETED_TEXT,
} from './chat-layout';
import type { ChatMessage } from './events';
import * as recency from './relative-time';
import type { RfbClass } from './screen-viewer';

/** Opens Settings from the thread header and moves to a section. */
function openSettingsAt(section: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  const dialog = screen.getByRole('dialog', { name: 'Settings' });
  fireEvent.click(within(dialog).getByRole('button', { name: section }));
  return within(dialog).getByRole('region', { name: section });
}

function layoutProps(): ChatLayoutProps {
  return {
    familiars: [],
    sessions: [],
    messages: [],
    familiarId: '',
    sessionId: '',
    draft: '',
    status: 'Open the desktop app to use the Coven CLI.',
    ready: false,
    connected: false,
    busy: false,
    loading: false,
    cancelling: false,
    error: '',
    onFamiliar: vi.fn(),
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onRefresh: vi.fn(),
  };
}

describe('empty transcript copy', () => {
  it('names the three states without contradicting the heading', () => {
    expect(emptyThreadText(false)).toContain('Connect to your local Coven CLI');
    expect(emptyThreadText(false, 'Astra')).toContain('Connect to your local Coven CLI');
    expect(emptyThreadText(true)).toContain('Select a familiar');
    expect(emptyThreadText(true, 'Astra')).toContain('conversation with Astra');
    expect(emptyThreadText(true, 'Astra')).not.toContain('Select a familiar');
  });

  it('does not tell the reader to select the familiar they already selected', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        connected
        ready
      />,
    );
    expect(screen.getByText('Chat with Astra')).toBeInTheDocument();
    expect(screen.getByText(/start of your conversation with Astra/)).toBeInTheDocument();
    expect(screen.queryByText(/Select a familiar/)).not.toBeInTheDocument();
  });

  it("doesn't call a chat Coven couldn't load the start of a conversation", () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Wren' }]}
        sessions={[{ id: 's', title: 'Wren', familiarId: 'f', unavailable: true }]}
        familiarId="f"
        sessionId="s"
        connected
        ready={false}
        error="Coven couldn't load this chat. Refresh local data in the details panel to try again."
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent("Coven couldn't load this chat");
    expect(screen.queryByText(/start of your conversation/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Send the first message/)).not.toBeInTheDocument();
  });

  it('keeps the reading position until the diagnostic changes', () => {
    const props = {
      ...layoutProps(),
      familiars: [{ id: 'f', name: 'Wren' }],
      familiarId: 'f',
      connected: true,
    };
    const reason = 'First diagnostic.\n'.repeat(30);
    const { rerender } = render(<ChatLayout {...props} error={reason} />);
    const paragraph = screen.getByText(/First diagnostic/);
    paragraph.scrollTop = 95;
    rerender(<ChatLayout {...props} error={reason} draft="more detail" />);
    expect(paragraph.scrollTop).toBe(95);
    rerender(<ChatLayout {...props} error={'Replacement.\n'.repeat(30)} />);
    expect(screen.getByText(/Replacement/).scrollTop).toBe(0);
  });

  it('puts an error in a paragraph, which AT-SPI exposes with its text', () => {
    // On Linux, WebKitGTK exposed a span laid out as a flex item with no text,
    // so the alert held only its Copy error button (native run 43006448055).
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Wren' }]}
        familiarId="f"
        connected
        error="Coven couldn't load this chat. Refresh local data in the details panel to try again."
      />,
    );
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/Coven couldn't load this chat/).tagName).toBe('P');
    // Only the alert for a chat that couldn't be loaded takes focus and a name.
    // Others are announced by their content, once.
    expect(alert).not.toHaveAttribute('tabindex');
    expect(alert).not.toHaveAttribute('aria-labelledby');
  });

  it.each([
    ['install-cli', 'Install the Coven CLI', 'npm install -g @opencoven/cli'],
    ['install-engine', 'Install the Coven engine', 'coven engine install'],
  ] as const)('shows the %s command while Coven is not connected', (setup, title, command) => {
    render(<ChatLayout {...layoutProps()} setup={setup} />);
    const step = screen.getByRole('region', { name: title });
    expect(within(step).getByText(command)).toBeInTheDocument();
    expect(within(step).getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    expect(within(step).getByText(/choose Check again/)).toBeInTheDocument();
    // The control the step names is on screen next to it.
    expect(screen.getAllByRole('button', { name: 'Check again' }).length).toBeGreaterThan(0);
  });

  it('asks for another check when Coven was slow, and never to install it (#1141)', () => {
    const slow =
      "Coven didn't answer in time. This computer may be busy. Wait a moment, then try again.";
    render(<ChatLayout {...layoutProps()} ready={false} status={slow} setup="check-again" />);
    const step = screen.getByRole('region', { name: "Coven didn't answer in time" });
    expect(within(step).getByText(/choose Check again/)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Check again' }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/npm install|setup required/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
  });

  it('says why a refresh failed when the chat on screen hides the card (#1141)', () => {
    const slow =
      "Coven didn't answer in time. This computer may be busy. Wait a moment, then try again.";
    render(
      <ChatLayout
        {...layoutProps()}
        messages={[{ id: 'm', role: 'assistant', text: 'An earlier reply' }]}
        ready={false}
        status={slow}
        setup="check-again"
      />,
    );
    expect(screen.queryByRole('region', { name: "Coven didn't answer in time" })).toBeNull();
    expect(screen.getByText(slow)).toBeVisible();
    expect(screen.queryByText(/setup required/)).toBeNull();
  });

  it('drops the setup step once Coven is connected', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        connected
        setup="install-cli"
      />,
    );
    expect(screen.queryByText('npm install -g @opencoven/cli')).not.toBeInTheDocument();
  });

  it('does not claim the CLI is down when it is up but nothing is selected', () => {
    // `ready` is false here in the real app (it demands a selection), so this
    // is precisely the state that used to read "Connect to your local Coven CLI".
    render(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} connected />);
    expect(screen.getByText(/Select a familiar from the sidebar/)).toBeInTheDocument();
    expect(screen.queryByText(/Connect to your local Coven CLI/)).not.toBeInTheDocument();
  });

  it('yields the transcript to the run indicator while a run is active', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        ready
        busy
      />,
    );
    expect(screen.queryByText('Chat with Astra')).not.toBeInTheDocument();
    // Run status now sits beside the composer and names the addressee, rather
    // than filling the transcript. The empty state must still yield to it.
    expect(screen.getByText(/Astra is responding/)).toBeInTheDocument();
  });
});

describe('structured tool activity', () => {
  const tool = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    role: 'tool',
    text: name,
    tool: { name, args: 'ls -la', ...extra },
  });

  it('groups consecutive tool rows into one activity list inside the familiar turn', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        connected
        ready
        messages={[
          { id: '1', role: 'assistant', text: 'Looking.' },
          tool('2', 'Bash'),
          tool('3', 'Read', { args: 'src/app.ts', result: 'file body' }),
          { id: '4', role: 'assistant', text: 'Found it.' },
          tool('5', 'Grep', { isError: true, result: 'exit 1' }),
        ]}
      />,
    );
    // Two calls in a row fold to one line; the lone failed call stays a row.
    expect(screen.getAllByRole('list', { name: 'Tool activity' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Ran 1 command and read 1 file/ }));
    const lists = screen.getAllByRole('list', { name: 'Tool activity' });
    expect(lists).toHaveLength(2);
    expect(lists.flatMap((list) => within(list).getAllByRole('listitem'))).toHaveLength(3);
    expect(screen.getAllByText('Tool activity')).toHaveLength(2);
    expect(screen.getByLabelText('Read result')).toHaveTextContent('file body');
    expect(screen.queryByLabelText('Bash result')).toBeNull();
    expect(screen.getByLabelText('Grep result')).toHaveTextContent('exit 1');
    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(screen.queryByText('Tool')).not.toBeInTheDocument();
  });

  it('names the tool a run is executing and returns to responding once it settles', () => {
    const props = {
      ...layoutProps(),
      familiars: [{ id: 'f', name: 'Astra' }],
      familiarId: 'f',
      connected: true,
      ready: true,
      busy: true,
    };
    const view = render(<ChatLayout {...props} messages={[tool('1', 'Bash')]} />);
    expect(screen.getByText('Astra is running Bash…')).toBeVisible();
    view.rerender(<ChatLayout {...props} messages={[tool('1', 'Bash', { result: 'ok' })]} />);
    expect(screen.getByText('Astra is responding…')).toBeVisible();
    view.rerender(
      <ChatLayout
        {...props}
        messages={[tool('1', 'Bash'), { id: '2', role: 'assistant', text: 'Done.' }]}
      />,
    );
    expect(screen.getByText('Astra is responding…')).toBeVisible();
    view.rerender(<ChatLayout {...props} cancelling messages={[tool('1', 'Bash')]} />);
    expect(screen.getByText('Stopping; waiting for Coven…')).toBeVisible();
  });
});

describe('top bar identity', () => {
  it('shows no familiar identity when none is selected', () => {
    render(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} ready />);
    expect(screen.queryByText('Coven')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No familiar selected' })).toBeDisabled();
  });

  it('names the selected familiar and opens its card', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        ready
      />,
    );
    expect(screen.getByRole('button', { name: "Open Astra's familiar card" })).toBeEnabled();
  });
});

describe('typed text and browser autofill', () => {
  it('marks every text field in the window autocomplete off', () => {
    // WebView2 kept composer text in its profile's Web Data (#546). The host
    // turns its general autofill off; the fields say so as well.
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const fields = [
      ...container.querySelectorAll<HTMLElement>(
        'textarea, input:not([type="file"]):not([type="checkbox"]):not([type="radio"])',
      ),
    ];
    const names = fields.map((field) => field.getAttribute('aria-label'));
    expect(names).toEqual(
      expect.arrayContaining(['Search familiars', 'Find in conversation', 'Message']),
    );
    for (const field of fields) expect(field).toHaveAttribute('autocomplete', 'off');
  });
});

describe('composer copy', () => {
  it('names the addressee only when there is one', () => {
    expect(composerCopy(true, 'Astra')).toEqual({
      label: 'Message Astra',
      // The placeholder also advertises the reference affordances, which only
      // exist once there is a connected CLI and a familiar to address.
      placeholder: 'Message Astra · @ familiar · # project',
    });
    expect(composerCopy(true).placeholder).toBe('Select a familiar to send a message.');
    expect(composerCopy(true).label).toBe('Message');
    // A missing CLI is not fixed by choosing a familiar.
    expect(composerCopy(false).placeholder).toBe(
      'Connect to your local Coven CLI to send a message.',
    );
    expect(composerCopy(false, 'Astra').placeholder).toBe(
      'Connect to your local Coven CLI to send a message.',
    );
    // An archived chat still addresses its familiar, and `ready` is false
    // there, so selection -- not `ready` -- decides the addressee.
    expect(composerCopy(true, 'Lifecycle familiar').label).toBe('Message Lifecycle familiar');
  });

  it('does not offer to message the fallback name when nothing is selected', () => {
    render(
      <ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} connected ready />,
    );
    expect(screen.queryByPlaceholderText('Message Coven')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Select a familiar to send a message.')).toBeInTheDocument();
  });

  it('names the missing runtime rather than a selection when the CLI is down', () => {
    render(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} />);
    expect(
      screen.getByPlaceholderText('Connect to your local Coven CLI to send a message.'),
    ).toBeInTheDocument();
  });

  it('agrees with the transcript in every empty state', () => {
    // The two helpers decide on the same inputs, so the field and the
    // transcript can no longer name different obstacles.
    for (const connected of [true, false]) {
      for (const name of [undefined, 'Astra']) {
        const transcript = emptyThreadText(connected, name);
        const field = composerCopy(connected, name).placeholder;
        const blamesRuntime = (text: string) => text.includes('Coven CLI');
        const blamesSelection = (text: string) => text.includes('Select a familiar');
        expect(blamesRuntime(field)).toBe(blamesRuntime(transcript));
        expect(blamesSelection(field)).toBe(blamesSelection(transcript));
      }
    }
  });

  it('addresses the selected familiar', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        connected
        ready
      />,
    );
    expect(
      screen.getByPlaceholderText('Message Astra · @ familiar · # project'),
    ).toBeInTheDocument();
  });
});

describe('production Familiars layout', () => {
  it('folds the familiar list to its avatars on the wide tier without hiding it, and pins it open', () => {
    const props = {
      ...layoutProps(),
      familiarId: 'nova',
      familiars: [{ id: 'nova', name: 'Nova' }],
    };
    const { container } = render(<ChatLayout {...props} />);
    const shell = container.querySelector<HTMLElement>('.coven-chat');
    const list = screen.getByRole('complementary', { name: 'Familiars sidebar' });
    // Unpinned, only the avatar column shows, but the list stays one control:
    // never inert, never hidden from a reader, no separate tab to reach it.
    expect(shell).toHaveAttribute('data-sidebar', 'closed');
    expect(list).not.toHaveAttribute('inert');
    expect(list).not.toHaveAttribute('aria-hidden');
    expect(within(list).getByRole('button', { name: 'Nova' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(shell?.style.getPropertyValue('--coven-sidebar-w')).toBe('var(--coven-avatar-rail-w)');
    expect(container.querySelector('.coven-rail-tab--left')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show familiars' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Familiars' })).not.toBeInTheDocument();

    const pin = within(list).getByRole('button', { name: 'Pin familiars' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pin);
    expect(shell).toHaveAttribute('data-sidebar', 'open');
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    expect(pin).toHaveAccessibleName('Unpin familiars');
    // Pinned, the list takes its own track, so the panels move over.
    expect(shell?.style.getPropertyValue('--coven-sidebar-w')).toBe('var(--coven-reveal-w)');
    fireEvent.click(pin);
    expect(shell).toHaveAttribute('data-sidebar', 'closed');

    // The details panel opens from the conversation's header, not an edge tab.
    expect(screen.queryByRole('button', { name: 'Show inspector' })).not.toBeInTheDocument();
    // Outside compact windows neither edge tab is rendered at all: a merely
    // hidden one stayed in the macOS accessibility tree after a compact window
    // widened, so VoiceOver found two Show inspector buttons (#828).
    expect(document.querySelector('.coven-rail-tab')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    const right = screen.getByRole('button', { name: 'Show inspector' });
    expect(right.closest('.fr-thread-header')).not.toBeNull();
    expect(right).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(right.getAttribute('aria-controls') ?? '')).toHaveAttribute(
      'inert',
    );
    expect(shell?.style.getPropertyValue('--coven-inspector-w')).toBe('0px');
    expect(container.querySelector('.fr-thread .fr-rail-handle')).not.toBeInTheDocument();
    fireEvent.click(right);
    expect(shell).toHaveAttribute('data-inspector', 'open');
  });

  it('reveals the folded list for a resting mouse or a press, never for touch', () => {
    vi.useFakeTimers();
    try {
      const props = { ...layoutProps(), ready: true, familiars: [{ id: 'a', name: 'Astra' }] };
      render(<ChatLayout {...props} />);
      const list = screen.getByRole('complementary', { name: 'Familiars sidebar' });
      // A pointer passing over the avatars doesn't open it; one resting there does.
      fireEvent.pointerEnter(list, { pointerType: 'mouse' });
      act(() => vi.advanceTimersByTime(PEEK_DELAY_MS - 1));
      expect(list).not.toHaveAttribute('data-peek');
      act(() => vi.advanceTimersByTime(1));
      expect(list).toHaveAttribute('data-peek', 'true');
      fireEvent.pointerLeave(list, { pointerType: 'mouse' });
      expect(list).not.toHaveAttribute('data-peek');
      // Passing through and out again leaves nothing pending.
      fireEvent.pointerEnter(list, { pointerType: 'mouse' });
      fireEvent.pointerLeave(list, { pointerType: 'mouse' });
      act(() => vi.advanceTimersByTime(PEEK_DELAY_MS * 2));
      expect(list).not.toHaveAttribute('data-peek');
      // A press holds it open at once, so a click can't fold it mid-press.
      fireEvent.pointerDown(list, { pointerType: 'mouse', clientX: 30, clientY: 200 });
      expect(list).toHaveAttribute('data-peek', 'true');
      // Choosing a familiar folds it, as a drawer closes on a choice ...
      fireEvent.click(within(list).getByRole('button', { name: 'Astra' }));
      expect(props.onFamiliar).toHaveBeenCalledWith('a');
      expect(list).not.toHaveAttribute('data-peek');
      // ... a pointermove where the press was (the browser sends one when the
      // layout under a still pointer changes) leaves it folded ...
      fireEvent.pointerMove(list, { pointerType: 'mouse', clientX: 31, clientY: 202 });
      act(() => vi.advanceTimersByTime(PEEK_DELAY_MS * 2));
      expect(list).not.toHaveAttribute('data-peek');
      // ... and moving on, then resting on the avatars, reveals it again.
      fireEvent.pointerMove(list, {
        pointerType: 'mouse',
        clientX: 30,
        clientY: 200 + PEEK_MOVE_PX * 3,
      });
      act(() => vi.advanceTimersByTime(PEEK_DELAY_MS));
      expect(list).toHaveAttribute('data-peek', 'true');
      fireEvent.pointerLeave(list, { pointerType: 'mouse' });
      // Touch has no hover: a tap chooses, and never leaves the names over the chat.
      fireEvent.pointerEnter(list, { pointerType: 'touch' });
      fireEvent.pointerDown(list, { pointerType: 'touch' });
      act(() => vi.advanceTimersByTime(PEEK_DELAY_MS * 2));
      expect(list).not.toHaveAttribute('data-peek');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the observed workspace and renders no connection disclosure when ready', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        ready
        familiarId="nova"
        sessionId="chat"
        familiars={[{ id: 'nova', name: 'Nova', workspace: '/familiars/nova' }]}
        sessions={[{ id: 'chat', title: 'Chat', projectRoot: '/projects/chat' }]}
        status="Coven runtime version details"
        busy
      />,
    );
    expect(screen.getByText('Chat project: /projects/chat')).toBeVisible();
    expect(screen.queryByText('Coven runtime version details')).toBeNull();
    expect(screen.queryByRole('button', { name: /Connection details/ })).toBeNull();
    expect(screen.getByText('Nova is responding…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stop run' })).toBeEnabled();
  });

  it('puts Archive and Delete in the details panel, only once a chat exists', () => {
    const base = {
      ...layoutProps(),
      ready: true,
      familiarId: 'nova',
      familiars: [{ id: 'nova', name: 'Nova' }],
      onLifecycle: () => {},
    };
    const { rerender } = render(
      <ChatLayout
        {...base}
        sessionId="chat"
        sessions={[{ id: 'chat', title: 'Chat', projectRoot: '/p' }]}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Chat actions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Archive chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete chat' })).toBeInTheDocument();
    rerender(<ChatLayout {...base} sessionId="" sessions={[]} />);
    expect(screen.queryByRole('button', { name: 'Archive chat' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete chat' })).toBeNull();
  });

  it('opens the setup disclosure with the status when Coven is not ready', () => {
    render(<ChatLayout {...layoutProps()} ready={false} status="Coven is not installed" />);
    const trigger = screen.getByRole('button', { name: 'Coven setup required' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Coven is not installed')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy setup details' })).toBeVisible();
  });

  it('says Coven is missing once: the card, with the raw text folded and one Check again (#799)', () => {
    const missing = 'Coven CLI is not installed. Install Coven CLI, then retry.';
    const p = { ...layoutProps(), ready: false, status: missing };
    const { rerender } = render(<ChatLayout {...p} />);
    expect(screen.getByText(missing)).toBeVisible();
    // Coven names the step after the status: the open text folds then too.
    rerender(<ChatLayout {...p} setup="install-cli" />);
    expect(screen.getByRole('region', { name: 'Install the Coven CLI' })).toBeVisible();
    expect(screen.getByText(missing)).not.toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Coven setup required' }));
    expect(screen.getByText(missing)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy setup details' })).toBeVisible();
  });

  it('toggles both rails with keyboard shortcuts without changing the draft', () => {
    const props = { ...layoutProps(), ready: true, draft: 'Keep this draft' };
    const { container } = render(<ChatLayout {...props} />);
    const shell = container.querySelector('.coven-chat');
    const field = screen.getByRole('textbox');
    act(() => field.focus());
    fireEvent.keyDown(field, { key: '\\', code: 'Backslash', metaKey: true });
    expect(shell).toHaveAttribute('data-sidebar', 'open');
    fireEvent.keyDown(field, { key: '\\', code: 'Backslash', ctrlKey: true });
    expect(shell).toHaveAttribute('data-sidebar', 'closed');
    fireEvent.keyDown(field, { key: '|', code: 'Backslash', metaKey: true, shiftKey: true });
    expect(shell).toHaveAttribute('data-inspector', 'closed');
    fireEvent.keyDown(field, { key: '\\', code: 'Backslash', ctrlKey: true, shiftKey: true });
    expect(shell).toHaveAttribute('data-inspector', 'open');
    expect(field).toHaveValue('Keep this draft');
    expect(props.onDraft).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('ignores plain typing, composition, repeats, and modal dialogs for rail shortcuts', () => {
    const { container } = render(<ChatLayout {...layoutProps()} />);
    const shell = container.querySelector('.coven-chat');
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash' });
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true, isComposing: true });
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', ctrlKey: true, repeat: true });
    const dialog = document.createElement('dialog');
    dialog.open = true;
    document.body.append(dialog);
    fireEvent.keyDown(window, { key: '\\', code: 'Backslash', metaKey: true });
    dialog.remove();
    expect(shell).toHaveAttribute('data-sidebar', 'closed');
  });

  it('keeps archived familiar rows out of the agent list', () => {
    const props = {
      ...layoutProps(),
      familiars: [
        { id: 'a', name: 'Active familiar' },
        { id: 'b', name: 'Archived familiar' },
      ],
      sessions: [{ id: 'old', title: 'Old', familiarId: 'b', archived: true }],
    };
    render(<ChatLayout {...props} />);
    expect(screen.getByRole('button', { name: 'Active familiar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archived familiar' })).not.toBeInTheDocument();
  });

  it('offers the archived-chat view only when the host can change it', () => {
    const { unmount } = render(<ChatLayout {...layoutProps()} />);
    expect(screen.queryByText('User settings')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Show archived chats' })).not.toBeInTheDocument();
    unmount();

    const onArchivedFilter = vi.fn();
    render(<ChatLayout {...layoutProps()} onArchivedFilter={onArchivedFilter} />);
    const chats = openSettingsAt('Chats');
    const toggle = within(chats).getByRole('checkbox', { name: 'Show archived chats' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(onArchivedFilter).toHaveBeenCalledWith(true);
  });

  it('reaches archived chats so they can be restored', () => {
    const props = {
      ...layoutProps(),
      familiars: [
        { id: 'live', name: 'Active familiar' },
        { id: 'gone', name: 'Archived familiar' },
      ],
      sessions: [
        { id: 's1', familiarId: 'live', title: 'Active familiar' },
        { id: 's2', familiarId: 'gone', title: 'Archived familiar', archived: true },
      ],
    };
    const { unmount } = render(<ChatLayout {...props} />);
    expect(screen.queryByRole('button', { name: 'Archived familiar' })).not.toBeInTheDocument();
    unmount();

    // Archiving must not strand a chat: the archived view is the route back.
    render(<ChatLayout {...props} archivedFilter onArchivedFilter={() => {}} />);
    expect(screen.getByRole('button', { name: 'Archived familiar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Active familiar' })).not.toBeInTheDocument();
  });

  it('shows one row per familiar rather than one row per ledger session', () => {
    const props = layoutProps();
    render(
      <ChatLayout
        {...props}
        familiars={[
          { id: 'f', name: 'Echo' },
          { id: 'g', name: 'Salem' },
        ]}
        familiarId="f"
        sessions={[
          { id: 'head', familiarId: 'f', title: 'Current ledger', preview: 'Latest reply' },
          { id: 'old', familiarId: 'f', title: 'Previous ledger' },
        ]}
      />,
    );
    expect(screen.getAllByRole('button', { name: 'Echo' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Echo' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: 'Echo' })).toHaveTextContent('Latest reply');
    expect(screen.getByRole('button', { name: 'Salem' })).toHaveTextContent('Start a conversation');
    expect(screen.queryByRole('button', { name: 'Previous ledger' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Salem' }));
    expect(props.onFamiliar).toHaveBeenCalledWith('g');
  });

  it('requires a file choice before Enter and restores focus after confirmation', () => {
    const props = layoutProps();
    const confirm = vi.fn();
    render(
      <ChatLayout
        {...props}
        ready
        draft="replacement"
        onConfirmFiles={confirm}
        attachments={[{ id: 'file', name: 'notes.md', bytes: [65], needsReview: true }]}
      />,
    );
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Use files' }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(input).toHaveFocus();
  });

  it('uses file cards and a compact plus attachment affordance', () => {
    const onAttach = vi.fn();
    const { container } = render(
      <ChatLayout
        {...layoutProps()}
        ready
        onAttach={onAttach}
        attachments={[{ id: 'file', name: 'notes.md', bytes: [65] }]}
        messages={[
          { id: 'u', role: 'user', text: '', attachments: [{ name: 'sent.md', size: 12 }] },
        ]}
      />,
    );
    expect(container.querySelector('.coven-compact-composer')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveAttribute('rows', '1');
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Preview sent.md' }));
    const unavailable = screen.getByRole('dialog', { name: 'sent.md' });
    expect(within(unavailable).getByRole('status')).toHaveTextContent(
      'attach the original file again',
    );
    fireEvent.click(within(unavailable).getByRole('button', { name: 'Close preview' }));
    // A draft's card previews its text and opens it whole.
    const draft = screen.getByRole('button', { name: 'Preview notes.md' });
    expect(draft).toHaveTextContent('1 byte · 1 line');
    fireEvent.click(draft);
    const peek = screen.getByRole('dialog', { name: 'notes.md' });
    expect(within(peek).getByRole('listitem')).toHaveTextContent('A');
    fireEvent.click(within(peek).getByRole('button', { name: 'Close preview' }));
    expect(screen.queryByRole('dialog', { name: 'notes.md' })).toBeNull();
  });

  it('opens each saved card using its original turn and attachment position, and reads again after closing', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce('first contents')
      .mockResolvedValueOnce('second contents')
      .mockRejectedValueOnce(new Error('missing'));
    render(
      <ChatLayout
        {...layoutProps()}
        readOnly
        onReadAttachment={read}
        messages={['first', 'second'].map((session) => ({
          id: session,
          role: 'user',
          text: session,
          attachments: [{ name: 'notes.txt', size: 12, source: { session, index: 1 } }],
        }))}
      />,
    );
    const cards = screen.getAllByRole('button', { name: 'Preview notes.txt' });
    expect(cards).toHaveLength(2);
    for (const [index, card] of cards.entries()) {
      const contents = index === 0 ? 'first contents' : 'second contents';
      fireEvent.click(card);
      const dialog = screen.getByRole('dialog', { name: 'notes.txt' });
      expect(await within(dialog).findByText(contents)).toBeInTheDocument();
      expect(read).toHaveBeenLastCalledWith({
        session: index === 0 ? 'first' : 'second',
        index: 1,
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close preview' }));
    }
    const first = cards[0];
    if (!first) throw new Error('The first attachment is missing');
    fireEvent.click(first);
    expect(await screen.findByText(/attach the original file again/)).toBeInTheDocument();
    expect(screen.queryByText('first contents')).toBeNull();
  });

  it('distinguishes a CLI archive from a local chat that can be restored', () => {
    render(<ChatLayout {...layoutProps()} readOnly cliArchived ready={false} />);
    expect(screen.getByText(/Coven archived this session/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Restore chat' })).toBeNull();
    expect(screen.getByRole('textbox', { name: /Message/ })).toBeDisabled();
  });

  it('explains the scope of local Restore when the CLI session is also archived', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        readOnly
        cliArchived
        selectedArchived
        onLifecycle={vi.fn()}
        familiarId="f"
        sessionId="s"
        familiars={[{ id: 'f', name: 'Finch' }]}
        sessions={[{ id: 's', familiarId: 'f', title: 'Notes', archived: true }]}
      />,
    );
    expect(screen.getByText('Restore to sidebar · stays read-only')).toBeVisible();
    expect(screen.queryByText(/restore to send/i)).toBeNull();
    expect(screen.getByText('Archived in Coven')).toBeVisible();
  });

  it('keeps cancellation available while viewing an archived chat during a run', () => {
    const props = { ...layoutProps(), ready: true, readOnly: true, busy: true };
    render(<ChatLayout {...props} />);
    expect(screen.getByRole('textbox')).toBeDisabled();
    const stop = screen.getByRole('button', { name: 'Stop run' });
    expect(stop).toBeEnabled();
    fireEvent.click(stop);
    expect(props.onCancel).toHaveBeenCalledOnce();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('opens the familiar overview card from a reply avatar or name without navigating', () => {
    const props = {
      ...layoutProps(),
      familiarId: 'f',
      familiars: [{ id: 'f', name: 'Local familiar', description: 'Configured purpose' }],
      messages: [{ id: 'a', role: 'assistant' as const, text: 'A real reply' }],
    };
    render(<ChatLayout {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    const links = screen.getAllByRole('button', { name: "Show Local familiar's familiar card" });
    expect(links).toHaveLength(2);
    for (const link of links) {
      fireEvent.click(link);
      expect(screen.getByRole('complementary', { name: 'Familiar inspector' })).toBeVisible();
      const overview = screen.getByRole('region', { name: 'Overview' });
      expect(
        within(overview).getByRole('img', { name: 'Local familiar avatar (initial)' }),
      ).toBeInTheDocument();
      expect(within(overview).getByRole('region', { name: 'Purpose' })).toHaveTextContent(
        'Configured purpose',
      );
      expect(within(overview).getByRole('button', { name: 'Copy identity' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    }
    expect(props.onFamiliar).not.toHaveBeenCalled();
  });

  it('formats assistant Markdown while preserving user and system text literally', () => {
    const { container } = render(
      <ChatLayout
        {...layoutProps()}
        messages={[
          { id: 'u', role: 'user', text: '**literal user**' },
          { id: 'a', role: 'assistant', text: '## Answer\n\n**Formatted answer**' },
          { id: 's', role: 'system', text: '**literal system**' },
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Answer', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('Formatted answer').tagName).toBe('STRONG');
    expect(screen.getByText('**literal user**')).toBeInTheDocument();
    expect(screen.getByText('**literal system**')).toBeInTheDocument();
    expect(container.querySelectorAll('.coven-formatted')).toHaveLength(1);
  });

  it('keeps three design columns and honest browser setup without seeded content', () => {
    const { container } = render(<ChatLayout {...layoutProps()} />);
    expect(container.querySelector('.fr-shell')).toBeInTheDocument();
    expect(container.querySelector('.fr-sidebar')).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Familiars sidebar' })).toBeInTheDocument();
    expect(container.querySelector('.fr-thread')).toBeInTheDocument();
    expect(container.querySelector('.fr-inspector')).toBeInTheDocument();
    expect(screen.getByText('Open the desktop app to use the Coven CLI.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByText(/Astra|Cave connected|held|pricing/i)).not.toBeInTheDocument();
  });

  it('tells a ready user without a familiar that one must be selected, matching the disabled composer', () => {
    // `connected` is what makes this the healthy/no-selection state. Rendering
    // `ready` alone left the assertion below satisfied by the inspector's
    // unrelated prose while the composer named the runtime instead.
    render(
      <ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Other' }]} connected ready />,
    );
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByText(/optional/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/select a familiar/i).length).toBeGreaterThan(0);
    // The name promises the composer specifically, so assert it directly.
    expect(screen.getByPlaceholderText('Select a familiar to send a message.')).toBeInTheDocument();
  });

  it('shows real messages, filters conversations and renders honest access', () => {
    const props = layoutProps();
    render(
      <ChatLayout
        {...props}
        ready
        familiars={[
          { id: 'f', name: 'Actual agent' },
          { id: 'g', name: 'Other agent' },
        ]}
        familiarId="f"
        sessions={[
          { id: 's', title: 'Actual session', familiarId: 'f' },
          { id: 't', title: 'Other session', familiarId: 'g' },
        ]}
        sessionId="s"
        messages={[{ id: 'm', role: 'assistant', text: 'Real output' }]}
      />,
    );
    expect(screen.getByText('Real output')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Other' } });
    expect(screen.queryByRole('button', { name: 'Actual agent' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Other agent' }));
    expect(props.onFamiliar).toHaveBeenCalledWith('g');
    expect(screen.queryByRole('button', { name: 'Switch familiar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Import from Cave' })).not.toBeInTheDocument();
    expect(openSettingsAt('Access')).toHaveTextContent(
      'Familiar chats run with full access as your user account.',
    );
  });

  it('keeps the attach control in place, greyed out, while files can’t be added', () => {
    const props = { ...layoutProps(), familiarId: 'f', ready: true, onAttach: vi.fn() };
    const { rerender } = render(<ChatLayout {...props} />);
    const attach = screen.getByRole('button', { name: 'Attach file' });
    expect(attach).toBeEnabled();
    rerender(<ChatLayout {...props} busy runFamiliarId="f" />);
    expect(screen.getByRole('button', { name: 'Attach file' })).toBe(attach);
    expect(attach).toBeDisabled();
    rerender(<ChatLayout {...props} attaching />);
    expect(attach).toBeInTheDocument();
    expect(attach).toBeDisabled();
    rerender(<ChatLayout {...props} />);
    expect(attach).toBeEnabled();
  });

  it('collapses rails and forwards sends without attachment or command affordances', () => {
    const props = { ...layoutProps(), ready: true, draft: 'hello' };
    render(<ChatLayout {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pin familiars' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unpin familiars' }));
    expect(screen.getByRole('button', { name: 'Pin familiars' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSend).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Commands' })).not.toBeInTheDocument();
  });

  it('uses the inspector cards for actual familiar metadata', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiarId="f"
        familiars={[
          {
            id: 'f',
            name: 'Local familiar',
            role: 'Design steward',
            description: 'My configured purpose',
            workspace: '/actual/workspace',
          },
        ]}
      />,
    );
    const overview = screen.getByRole('region', { name: 'Overview' });
    const purpose = within(overview).getByRole('region', { name: 'Purpose' });
    expect(purpose).toHaveTextContent('Design steward');
    expect(purpose).toHaveTextContent('My configured purpose');
    expect(screen.getByText('/actual/workspace')).toBeInTheDocument();
    expect(screen.queryByText('SOUL.md')).not.toBeInTheDocument();
  });

  it('follows live messages only while the reader remains near the bottom', () => {
    const props = layoutProps();
    const view = render(<ChatLayout {...props} />);
    const transcript = screen.getByRole('log');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
    });
    transcript.scrollTop = 100;
    fireEvent.scroll(transcript);
    view.rerender(
      <ChatLayout
        {...props}
        messages={[{ id: '1', role: 'assistant', text: 'First live message' }]}
      />,
    );
    expect(transcript.scrollTop).toBe(100);
    transcript.scrollTop = 690;
    fireEvent.scroll(transcript);
    view.rerender(
      <ChatLayout
        {...props}
        messages={[
          { id: '1', role: 'assistant', text: 'First live message' },
          { id: '2', role: 'assistant', text: 'Second live message' },
        ]}
      />,
    );
    expect(transcript.scrollTop).toBe(1000);
  });

  it('uses the real avatar in the sidebar, empty thread, messages and inspector', () => {
    const avatarUrl = 'data:image/png;base64,YWJj';
    const props = {
      ...layoutProps(),
      familiarId: 'f',
      familiars: [{ id: 'f', name: 'Local familiar', avatarUrl }],
    };
    const view = render(<ChatLayout {...props} />);
    expect(
      within(screen.getByRole('region', { name: 'Overview' })).getByRole('img', {
        name: 'Local familiar avatar',
      }),
    ).toHaveAttribute('src', avatarUrl);
    view.rerender(
      <ChatLayout {...props} messages={[{ id: 'm', role: 'assistant', text: 'Real reply' }]} />,
    );
    const image = document.querySelector('.fr-familiar img');
    expect(image).toHaveAttribute('src', avatarUrl);
    expect(screen.getAllByRole('img', { name: 'Local familiar avatar' })).toHaveLength(5);
  });
});

describe('compact viewports', () => {
  function mockViewport(maxWidth: number) {
    const listeners = new Set<() => void>();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => {
        const limit = Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Number.NaN);
        return {
          matches: Number.isFinite(limit) && maxWidth <= limit,
          media: query,
          addEventListener: (_: string, listener: () => void) => listeners.add(listener),
          removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
        } as unknown as MediaQueryList;
      },
    });
    return () => {
      Reflect.deleteProperty(window, 'matchMedia');
    };
  }

  it.each([300, 360])('rail tabs yield to the scrim at width %i', (width) => {
    const restore = mockViewport(width);
    try {
      const { container } = render(<ChatLayout {...layoutProps()} ready />);
      const shell = container.querySelector('.coven-chat');
      expect(screen.getByRole('button', { name: 'Show familiars' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Show inspector' })).toBeVisible();

      // With a drawer open the scrim owns the surface. A reserved tab left on
      // top of it would swallow the click that dismisses the drawer.
      fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
      expect(shell).toHaveAttribute('data-sidebar', 'open');
      expect(screen.queryByRole('button', { name: 'Show inspector' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Close panels' }));
      expect(shell).toHaveAttribute('data-sidebar', 'closed');
      const right = screen.getByRole('button', { name: 'Show inspector' });
      expect(right).toBeVisible();

      right.focus();
      fireEvent.click(right);
      expect(shell).toHaveAttribute('data-sidebar', 'closed');
      expect(shell).toHaveAttribute('data-inspector', 'open');
      screen.getByRole('button', { name: 'Close inspector' }).focus();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.getByRole('button', { name: 'Show inspector' })).toHaveFocus();
    } finally {
      restore();
    }
  });

  it('turns both rails into closed drawers that open one at a time and dismiss from the scrim or Escape', () => {
    const restore = mockViewport(390);
    try {
      const { container } = render(<ChatLayout {...layoutProps()} ready />);
      const shell = container.querySelector('.coven-chat');
      expect(shell).toHaveAttribute('data-tier', 'compact');
      const sidebar = container.querySelector('.fr-sidebar') as HTMLElement;
      const inspector = container.querySelector('.fr-inspector') as HTMLElement;
      expect(sidebar).toHaveAttribute('aria-hidden', 'true');
      expect(inspector).toHaveAttribute('aria-hidden', 'true');
      expect(screen.queryByRole('button', { name: 'Close panels' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
      expect(sidebar).not.toHaveAttribute('aria-hidden');
      expect(shell).toHaveAttribute('data-sidebar', 'open');
      fireEvent.click(screen.getByRole('button', { name: 'Close panels' }));
      expect(sidebar).toHaveAttribute('aria-hidden', 'true');

      // Switching rails goes through the scrim rather than tab-to-tab, so the
      // dismiss target is never covered.
      fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
      fireEvent.click(screen.getByRole('button', { name: 'Close panels' }));
      fireEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
      expect(sidebar).toHaveAttribute('aria-hidden', 'true');
      expect(inspector).not.toHaveAttribute('aria-hidden');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(inspector).toHaveAttribute('aria-hidden', 'true');
      expect(screen.queryByRole('button', { name: 'Close panels' })).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('returns keyboard focus to the opener when a drawer closes', () => {
    const restore = mockViewport(390);
    try {
      render(<ChatLayout {...layoutProps()} ready />);
      const openFamiliars = screen.getByRole('button', { name: 'Show familiars' });
      openFamiliars.focus();
      fireEvent.click(openFamiliars);
      const hide = screen.getByRole('button', { name: 'Hide familiars' });
      hide.focus();
      fireEvent.click(hide);
      // The full-height tab survives independently of the inert panel.
      expect(screen.getByRole('button', { name: 'Show familiars' })).toHaveFocus();

      const openInspector = screen.getByRole('button', { name: 'Show inspector' });
      openInspector.focus();
      fireEvent.click(openInspector);
      const scrim = screen.getByRole('button', { name: 'Close panels' });
      scrim.focus();
      fireEvent.click(scrim);
      expect(screen.getByRole('button', { name: 'Show inspector' })).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
      screen.getByRole('button', { name: 'Close inspector' }).focus();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.getByRole('button', { name: 'Show inspector' })).toHaveFocus();
    } finally {
      restore();
    }
  });

  it('keeps the conversation rail but folds the inspector away on medium screens', () => {
    const restore = mockViewport(900);
    try {
      const { container } = render(<ChatLayout {...layoutProps()} ready />);
      expect(container.querySelector('.coven-chat')).toHaveAttribute('data-tier', 'medium');
      expect(screen.getByRole('complementary', { name: 'Familiars sidebar' })).not.toHaveAttribute(
        'aria-hidden',
      );
      expect(container.querySelector('.fr-inspector')).toHaveAttribute('aria-hidden', 'true');
    } finally {
      restore();
    }
  });

  it('keeps every avatar in reach on the wide and medium tiers; the compact tier keeps its labelled tabs', () => {
    const props = {
      ...layoutProps(),
      ready: true,
      connected: true,
      familiars: [
        { id: 'a', name: 'Astra' },
        { id: 'b', name: 'Bram' },
      ],
      familiarId: 'a',
      finished: { b: 'reply' as const },
    };
    const wide = render(<ChatLayout {...props} />);
    let shell = wide.container.querySelector<HTMLElement>('.coven-chat');
    expect(shell).toHaveAttribute('data-tier', 'wide');
    let list = screen.getByRole('complementary', { name: 'Familiars sidebar' });
    const bram = within(list).getByRole('button', { name: 'Bram (new reply)' });
    expect(bram.querySelector('.coven-agent-face')).toHaveAttribute('data-mark', 'reply');
    expect(bram.querySelector('.coven-agent-mark')).toBeInTheDocument();
    // A folded avatar chooses its familiar, and the list stays folded.
    fireEvent.click(bram);
    expect(props.onFamiliar).toHaveBeenCalledWith('b');
    expect(shell).toHaveAttribute('data-sidebar', 'closed');
    wide.rerender(<ChatLayout {...props} familiarId="b" finished={{}} />);
    expect(screen.getByRole('textbox', { name: 'Message Bram' })).toHaveFocus();
    expect(within(list).getByRole('button', { name: 'Bram' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(list.querySelector('.coven-agent-mark')).not.toBeInTheDocument();
    wide.unmount();

    // Medium: the same column; the details drawer opens beside it, so the
    // avatars stay usable while it is open.
    let restore = mockViewport(900);
    try {
      const medium = render(<ChatLayout {...props} />);
      shell = medium.container.querySelector<HTMLElement>('.coven-chat');
      expect(shell).toHaveAttribute('data-tier', 'medium');
      list = screen.getByRole('complementary', { name: 'Familiars sidebar' });
      expect(shell?.style.getPropertyValue('--coven-sidebar-w')).toBe('var(--coven-avatar-rail-w)');
      expect(shell?.style.getPropertyValue('--coven-inspector-w')).toBe('0px');
      expect(medium.container.querySelector('.coven-rail-tab--right')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
      expect(shell).toHaveAttribute('data-inspector', 'open');
      expect(screen.getByRole('button', { name: 'Close panels' })).toBeInTheDocument();
      expect(list).not.toHaveAttribute('inert');
      fireEvent.click(screen.getByRole('button', { name: 'Close panels' }));
      expect(shell).toHaveAttribute('data-inspector', 'closed');
      medium.unmount();
    } finally {
      restore();
    }

    // Compact: the labelled tabs and their drawers, as before.
    restore = mockViewport(390);
    try {
      const compact = render(<ChatLayout {...props} />);
      shell = compact.container.querySelector<HTMLElement>('.coven-chat');
      expect(shell).toHaveAttribute('data-tier', 'compact');
      expect(screen.queryByRole('button', { name: /^Pin familiars/ })).not.toBeInTheDocument();
      const tab = screen.getByRole('button', { name: 'Show familiars (1 finished run)' });
      expect(tab).toHaveClass('coven-rail-tab--left');
      expect(tab).toHaveTextContent('Familiars');
      const right = screen.getByRole('button', { name: 'Show inspector' });
      expect(right).toHaveTextContent('Astra');
      compact.rerender(
        <ChatLayout {...props} familiars={[{ id: 'a', name: 'Renamed familiar' }]} />,
      );
      expect(right).toHaveTextContent('Renamed familiar');
      compact.rerender(<ChatLayout {...props} familiars={[]} />);
      expect(right).toHaveTextContent('Details');
      expect(shell?.style.getPropertyValue('--coven-sidebar-w')).toBe('var(--coven-rail-tab-w)');
      fireEvent.click(tab);
      expect(shell).toHaveAttribute('data-sidebar', 'open');
      expect(screen.getByRole('button', { name: 'Hide familiars' })).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  it('opens every rail on wide screens and without matchMedia support', () => {
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    expect(container.querySelector('.coven-chat')).toHaveAttribute('data-tier', 'wide');
    expect(screen.getByRole('complementary', { name: 'Familiar inspector' })).not.toHaveAttribute(
      'aria-hidden',
    );
  });
});

describe('inspector metadata rows', () => {
  it('keeps a long workspace path recoverable through its tooltip instead of colliding with the label', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiarId="f"
        familiars={[
          {
            id: 'f',
            name: 'Astra',
            workspace: '/Users/someone/.coven/workspaces/familiars/astra/very/deep/path',
          },
        ]}
      />,
    );
    const text = screen.getByText(
      '/Users/someone/.coven/workspaces/familiars/astra/very/deep/path',
    );
    // Isolated left to right, so the box can truncate the start of the path.
    expect(text.tagName).toBe('BDI');
    const value = text.parentElement;
    expect(value).toHaveAttribute(
      'title',
      '/Users/someone/.coven/workspaces/familiars/astra/very/deep/path',
    );
    expect(value).toHaveClass('coven-row-value--path');
  });
});

describe('sidebar recency', () => {
  const now = Date.parse('2026-09-20T12:00:00Z');

  it('does not reread ordinary replies when a draft changes the research callback', () => {
    const read = vi.fn(() => 'Earlier answer');
    const props = {
      ...layoutProps(),
      ready: true,
      messages: [
        {
          id: 'old',
          role: 'assistant' as const,
          get text() {
            return read();
          },
        },
        { id: 'new', role: 'user' as const, text: 'Next' },
      ],
    };
    const view = render(<ChatLayout {...props} onResumeResearch={vi.fn()} />);
    expect(read).toHaveBeenCalled();
    read.mockClear();
    view.rerender(<ChatLayout {...props} draft="typing" onResumeResearch={vi.fn()} />);
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the first head and reuses the order while typing', () => {
    const props = {
      ...layoutProps(),
      connected: true,
      familiars: [
        { id: 'a', name: 'Alder' },
        { id: 'b', name: 'Birch' },
      ],
      sessions: [
        { id: 'old', familiarId: 'a', title: 'a', updatedAt: '2026-09-01' },
        { id: 'other', familiarId: 'a', title: 'other', updatedAt: '2026-09-20' },
        { id: 'new', familiarId: 'b', title: 'b', updatedAt: '2026-09-10' },
      ],
    };
    const captions = vi.spyOn(recency, 'formatRelativeTime');
    const activity = vi.spyOn(recency, 'activityTime');
    try {
      const view = render(<ChatLayout {...props} />);
      expect(view.container.querySelector('.coven-agent-row')).toHaveTextContent('Birch');
      expect(captions).toHaveBeenCalled();
      captions.mockClear();
      activity.mockClear();
      view.rerender(<ChatLayout {...props} draft="typing" />);
      expect(activity).not.toHaveBeenCalled();
      expect(captions).not.toHaveBeenCalled();
      view.rerender(<ChatLayout {...props} sessions={props.sessions.slice(1)} />);
      expect(view.container.querySelector('.coven-agent-row')).toHaveTextContent('Alder');
    } finally {
      captions.mockRestore();
      activity.mockRestore();
    }
  });

  it('orders familiars by latest activity, captions each with its age, and keeps undated ones last', () => {
    vi.useFakeTimers({ now });
    try {
      render(
        <ChatLayout
          {...layoutProps()}
          connected
          familiars={[
            { id: 'a', name: 'Alder' },
            { id: 'b', name: 'Birch' },
            { id: 'c', name: 'Cedar' },
            { id: 'd', name: 'Dove' },
          ]}
          sessions={[
            { id: 's-a', familiarId: 'a', title: 'a', updatedAt: '2026-09-18T12:00:00Z' },
            { id: 's-b', familiarId: 'b', title: 'b', updatedAt: '2026-09-20T11:30:00Z' },
            { id: 's-c', familiarId: 'c', title: 'c', updatedAt: 'today' },
          ]}
        />,
      );
      const names = screen
        .getAllByRole('button', { name: /^(Alder|Birch|Cedar|Dove)$/ })
        .map((row) => row.getAttribute('aria-label'));
      expect(names).toEqual(['Birch', 'Alder', 'Cedar', 'Dove']);
      expect(screen.getByRole('button', { name: 'Birch' })).toHaveTextContent('30m');
      expect(screen.getByRole('button', { name: 'Alder' })).toHaveTextContent('2d');
      expect(screen.getByRole('button', { name: 'Alder' }).querySelector('time')).toHaveAttribute(
        'datetime',
        '2026-09-18T12:00:00Z',
      );
      // An unparseable CLI timestamp gets no caption rather than a wrong one.
      expect(screen.getByRole('button', { name: 'Cedar' }).querySelector('time')).toBeNull();
      expect(screen.getByRole('button', { name: 'Dove' }).querySelector('time')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('familiar list keyboard navigation', () => {
  function renderList() {
    const props = layoutProps();
    render(
      <ChatLayout
        {...props}
        connected
        familiars={[
          { id: 'a', name: 'Alder' },
          { id: 'b', name: 'Birch' },
          { id: 'c', name: 'Cedar' },
        ]}
      />,
    );
    return props;
  }

  it('moves from the search box into the rows and between them with the arrow keys', () => {
    renderList();
    const search = screen.getByRole('searchbox', { name: 'Search familiars' });
    search.focus();
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(screen.getByRole('button', { name: 'Alder' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    expect(screen.getByRole('button', { name: 'Birch' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
    expect(screen.getByRole('button', { name: 'Cedar' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
    expect(screen.getByRole('button', { name: 'Cedar' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    expect(screen.getByRole('button', { name: 'Birch' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' });
    expect(screen.getByRole('button', { name: 'Alder' })).toHaveFocus();
  });

  it('selects the first match with Enter and clears the filter with Escape', () => {
    const props = renderList();
    const search = screen.getByRole('searchbox', { name: 'Search familiars' });
    fireEvent.change(search, { target: { value: 'ced' } });
    // WebKit sends the Enter that accepts a composed word with only its legacy code.
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 });
    expect(props.onFamiliar).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(props.onFamiliar).toHaveBeenCalledWith('c');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(screen.getAllByRole('button', { name: /^(Alder|Birch|Cedar)$/ })).toHaveLength(3);
    fireEvent.change(search, { target: { value: 'zzz' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(props.onFamiliar).toHaveBeenCalledTimes(1);
  });
});

describe('after a chat is deleted', () => {
  // jsdom has no modal dialogs.
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  beforeEach(() => {
    proto.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    proto.close = function close(this: HTMLDialogElement) {
      this.open = false;
    };
  });
  afterEach(() => {
    delete proto.showModal;
    delete proto.close;
  });
  const chat = () => ({
    ...layoutProps(),
    ready: true,
    connected: true,
    familiarId: 'nova',
    familiars: [{ id: 'nova', name: 'Nova' }],
    sessionId: 'chat',
    sessions: [{ id: 'chat', title: 'Chat', projectRoot: '/p' }],
    onLifecycle: vi.fn(),
  });

  it('moves the keyboard to the composer, not out of the window', () => {
    const all = chat();
    const view = render(<ChatLayout {...all} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete from Chat' }));
    expect(all.onLifecycle).toHaveBeenCalledWith('deleted');
    view.rerender(<ChatLayout {...all} lifecycleBusy />);
    view.rerender(<ChatLayout {...all} sessions={[]} sessionId="" messages={[]} />);
    expect(screen.getByRole('textbox', { name: /^Message / })).toHaveFocus();
  });

  it('leaves the keyboard in the dialog when Coven refuses', () => {
    const all = chat();
    const view = render(<ChatLayout {...all} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete from Chat' }));
    view.rerender(<ChatLayout {...all} lifecycleBusy />);
    view.rerender(<ChatLayout {...all} error="Coven is busy." />);
    expect(screen.getByRole('button', { name: 'Keep chat' })).toHaveFocus();
  });
});

describe('error notices', () => {
  it('offers a dismiss control only when the host can clear the error', () => {
    const onDismissError = vi.fn();
    const view = render(<ChatLayout {...layoutProps()} error="The run failed." />);
    expect(screen.getByRole('alert')).toHaveTextContent('The run failed.');
    expect(screen.queryByRole('button', { name: 'Dismiss error' })).not.toBeInTheDocument();
    view.rerender(
      <ChatLayout {...layoutProps()} error="The run failed." onDismissError={onDismissError} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
    expect(onDismissError).toHaveBeenCalledOnce();
  });
});

describe('live run row', () => {
  const props = () => ({
    ...layoutProps(),
    familiars: [{ id: 'f', name: 'Astra' }],
    familiarId: 'f',
    connected: true,
    ready: true,
    busy: true,
  });
  const tool = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    role: 'tool',
    text: name,
    tool: { name, args: 'ls', ...extra },
  });

  it('waits at the end of the thread until prose streams, then yields to it', () => {
    const view = render(
      <ChatLayout {...props()} messages={[{ id: '1', role: 'user', text: 'Hi' }]} />,
    );
    expect(screen.getByText('Waiting for Astra…')).toBeVisible();
    view.rerender(
      <ChatLayout
        {...props()}
        messages={[
          { id: '1', role: 'user', text: 'Hi' },
          { id: '2', role: 'assistant', text: 'Hel' },
        ]}
      />,
    );
    expect(screen.queryByText('Waiting for Astra…')).not.toBeInTheDocument();
    view.rerender(<ChatLayout {...props()} busy={false} messages={[]} />);
    expect(screen.queryByText(/Waiting for/)).not.toBeInTheDocument();
    expect(screen.getByText('Chat with Astra')).toBeInTheDocument();
  });

  it('uses the row fallback for an unnamed live tool and trims the reported name', () => {
    const view = render(<ChatLayout {...props()} messages={[tool('1', '  ')]} />);
    expect(screen.getByText('Running Tool…')).toBeVisible();
    view.rerender(<ChatLayout {...props()} messages={[tool('1', '  Read  ')]} />);
    expect(screen.getByText('Running Read…', { normalizer: (text) => text })).toBeVisible();
  });

  it('keeps identified calls running when the newest result arrives first', () => {
    const read = tool('1', 'Read', { id: 'a' });
    const command = tool('2', 'Bash', { id: 'b' });
    const done = tool('2', 'Bash', { id: 'b', result: '' });
    const view = render(<ChatLayout {...props()} messages={[read, command]} />);
    const running = () => view.container.querySelectorAll('li[data-running=true]');
    expect(running()).toHaveLength(2);
    expect(screen.getByText('Running 2 tools…')).toBeVisible();
    view.rerender(<ChatLayout {...props()} messages={[read, done]} />);
    expect(running()).toHaveLength(1);
    expect(screen.getByText('Running Read…')).toBeVisible();
    expect(screen.getByText('Reading 1 file; ran 1 command')).toBeVisible();
    view.rerender(
      <ChatLayout {...props()} messages={[tool('1', 'Read', { id: 'a', result: 'ok' }), done]} />,
    );
    expect(running()).toHaveLength(0);
    expect(screen.getByText('Waiting for Astra…')).toBeVisible();
  });

  it('does not revive a previous batch, anonymous rows or calls outside the live conversation', () => {
    const current = tool('4', 'Bash', { id: 'b' });
    const messages = [
      tool('1', 'Edit', { id: 'old' }),
      { id: '2', role: 'assistant', text: 'Next' },
      tool('3', 'Read'),
      current,
    ];
    const view = render(<ChatLayout {...props()} messages={messages} />);
    const running = () => view.container.querySelectorAll('li[data-running=true]');
    expect(running()).toHaveLength(1);
    expect(screen.getByText('Running Bash…')).toBeVisible();
    view.rerender(<ChatLayout {...props()} messages={messages} cancelling />);
    expect(within(screen.getByRole('log')).getByText('Stopping…')).toBeVisible();
    view.rerender(<ChatLayout {...props()} messages={messages} runFamiliarId="other" />);
    expect(running()).toHaveLength(0);
    view.rerender(<ChatLayout {...props()} messages={messages} busy={false} />);
    expect(running()).toHaveLength(0);
    view.rerender(<ChatLayout {...props()} messages={messages} reconciling />);
    expect(running()).toHaveLength(0);
  });

  it('names the executing tool, marks its row as running, and reports stopping', () => {
    const view = render(<ChatLayout {...props()} messages={[tool('1', 'Bash')]} />);
    expect(screen.getByText('Running Bash…')).toBeVisible();
    expect(screen.getByText('running')).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('listitem')).toHaveAttribute(
      'data-running',
      'true',
    );
    view.rerender(<ChatLayout {...props()} messages={[tool('1', 'Bash', { result: 'ok' })]} />);
    expect(screen.queryByText('running')).not.toBeInTheDocument();
    expect(screen.getByText('Waiting for Astra…')).toBeVisible();
    view.rerender(<ChatLayout {...props()} cancelling messages={[tool('1', 'Bash')]} />);
    // The sidebar row marks the run as stopping too; this asserts the live row.
    expect(within(screen.getByRole('log')).getByText('Stopping…')).toBeVisible();
    view.rerender(<ChatLayout {...props()} reconciling messages={[tool('1', 'Bash')]} />);
    expect(screen.queryByText('running')).toBeNull();
  });
});

describe('jump to latest', () => {
  function readingBack() {
    const props = {
      ...layoutProps(),
      sessionId: 'old',
      messages: [{ id: '1', role: 'assistant', text: 'One' }],
      partialHistory: true,
      onLoadEarlier: vi.fn(),
    };
    const view = render(<ChatLayout {...props} />);
    const transcript = screen.getByRole('log');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
    });
    transcript.scrollTop = 100;
    fireEvent.scroll(transcript);
    return { props, view, transcript };
  }

  it('holds the reading position through a verified successor but resets on navigation', () => {
    const { props, view, transcript } = readingBack();
    view.rerender(<ChatLayout {...props} sessionId="saved" verifiedParent="old" />);
    expect(transcript.scrollTop).toBe(100);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeVisible();
    view.rerender(
      <ChatLayout {...props} familiarId="different" sessionId="other" verifiedParent="saved" />,
    );
    expect(transcript.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });

  it('anchors a surviving passage when a bounded successor drops the oldest turn', () => {
    const { props, view, transcript } = readingBack();
    const passage = { id: '2', role: 'user', text: 'The passage being read' };
    view.rerender(<ChatLayout {...props} messages={[...props.messages, passage]} />);
    const geometry = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const top = this.dataset.blockId === '2' ? -10 : -70;
        if (this === transcript) return { top: 0, bottom: 300 } as DOMRect;
        return { top, bottom: top + 60 } as DOMRect;
      });
    try {
      view.rerender(
        <ChatLayout
          {...props}
          sessionId="saved"
          verifiedParent="old"
          messages={[{ ...passage, id: '1' }]}
        />,
      );
      expect(transcript.scrollTop).toBe(40);
    } finally {
      geometry.mockRestore();
    }
  });

  it('anchors a surviving passage when the reader scrolls up right as a bounded successor saves without onScroll', () => {
    const passage = { id: '2', role: 'user', text: 'The passage being read' };
    const props = {
      ...layoutProps(),
      sessionId: 'old',
      messages: [{ id: '1', role: 'assistant', text: 'Oldest' }, passage],
    };
    const view = render(<ChatLayout {...props} />);
    const transcript = screen.getByRole('log');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
    });
    transcript.scrollTop = 700;
    fireEvent.scroll(transcript);

    // Reader scrolls up without firing onScroll right before a bounded successor drops the oldest turn.
    transcript.scrollTop = 100;
    const geometry = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const top = this.dataset.blockId === '2' ? -10 : -70;
        if (this === transcript) return { top: 0, bottom: 300 } as DOMRect;
        return { top, bottom: top + 60 } as DOMRect;
      });
    try {
      view.rerender(
        <ChatLayout
          {...props}
          sessionId="saved"
          verifiedParent="old"
          messages={[{ ...passage, id: '1' }]}
        />,
      );
      expect(transcript.scrollTop).toBe(40);
      expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
        /^Jump to latest$/,
      );
    } finally {
      geometry.mockRestore();
    }
  });

  it('resets to the end when sessionId changes without a matching verifiedParent', () => {
    const { props, view, transcript } = readingBack();
    view.rerender(<ChatLayout {...props} sessionId="unrelated" verifiedParent={undefined} />);
    expect(transcript.scrollTop).toBe(1000);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });

  it('keeps new messages counted when the saved history evicts the oldest passage', () => {
    const { props, view } = readingBack();
    const arriving = [
      { id: '2', role: 'user', text: 'Question' },
      { id: '3', role: 'assistant', text: 'Answer' },
    ];
    view.rerender(<ChatLayout {...props} messages={[...props.messages, ...arriving]} />);
    const jump = screen.getByRole('button', { name: /Jump to latest/ });
    expect(jump).toHaveTextContent('2 new messages');
    view.rerender(
      <ChatLayout {...props} sessionId="saved" verifiedParent="old" messages={arriving} />,
    );
    expect(jump).toHaveTextContent('2 new messages');
  });

  it('excludes older turns from the unread count when restoring the viewport', () => {
    const { props, view, transcript } = readingBack();
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier turns' }));
    view.rerender(<ChatLayout {...props} loading />);
    Object.defineProperty(transcript, 'scrollHeight', { value: 1200 });
    const messages = [{ id: '0', role: 'assistant', text: 'Earlier' }, ...props.messages];
    view.rerender(<ChatLayout {...props} messages={messages} />);
    expect(transcript.scrollTop).toBe(300);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      /^Jump to latest$/,
    );
    view.rerender(
      <ChatLayout
        {...props}
        messages={[...messages, { id: '2', role: 'assistant', text: 'Next' }]}
      />,
    );
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      '1 new message',
    );
  });

  it('retains viewport anchoring across an intermediate render before loading starts and counts concurrent arrivals separately from prepended turns', () => {
    const { props, view, transcript } = readingBack();
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier turns' }));
    // An unrelated re-render before loading becomes true must not discard the anchor.
    view.rerender(<ChatLayout {...props} error="" />);
    view.rerender(<ChatLayout {...props} loading />);
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1350 });
    const messages = [
      { id: '1', role: 'user', text: 'Earlier question' },
      { id: '2', role: 'assistant', text: 'Earlier answer' },
      { id: '3', role: 'assistant', text: 'One' },
      { id: '4', role: 'assistant', text: 'Arrived while loading' },
    ];
    view.rerender(<ChatLayout {...props} messages={messages} />);
    expect(transcript.scrollTop).toBe(450);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      '1 new message',
    );
  });

  /** At the end of a chat with one message, then nudged up a little. */
  function nudged(extra: Partial<Parameters<typeof ChatLayout>[0]> = {}) {
    const message = (id: string) => ({ id, role: 'assistant' as const, text: `Message ${id}` });
    const props = {
      ...layoutProps(),
      connected: true,
      ready: true,
      draft: 'Next',
      messages: [message('1')],
      ...extra,
    };
    const view = render(<ChatLayout {...props} />);
    const transcript = screen.getByRole('log');
    const height = (value: number) =>
      Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value });
    Object.defineProperty(transcript, 'clientHeight', { configurable: true, value: 300 });
    height(1000);
    transcript.scrollTop = 700;
    fireEvent.scroll(transcript);
    transcript.scrollTop = 690;
    fireEvent.scroll(transcript);
    const show = (count: number, scrollHeight: number) => {
      height(scrollHeight);
      const messages = Array.from({ length: count }, (_, at) => message(String(at + 1)));
      view.rerender(<ChatLayout {...props} messages={messages} />);
    };
    return { transcript, show };
  }

  it('counts every message since the reader left, not since the end went out of sight', () => {
    const { transcript, show } = nudged();
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
    show(2, 1040);
    fireEvent.scroll(transcript);
    show(3, 1300);
    fireEvent.scroll(transcript);
    expect(transcript.scrollTop).toBe(690);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      '2 new messages',
    );
  });

  it.each(['Try again', 'Continue saved work'])(
    'shows what %s sends when the reader had only nudged the list',
    (name) => {
      const { transcript, show } = nudged({
        error: 'The reply stopped.',
        onRetry: vi.fn(),
        onContinue: vi.fn(),
        budget: {
          consumed: 8,
          limit: 8,
          source: 'explicit',
          unfinished: true,
          canContinue: true,
          sessionId: 's',
        },
      });
      fireEvent.click(screen.getByRole('button', { name }));
      show(2, 1140);
      expect(transcript.scrollTop).toBe(1140);
    },
  );

  it('shows what the reader sends when they had only nudged the list', () => {
    const { transcript, show } = nudged();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    show(2, 1140);
    expect(transcript.scrollTop).toBe(1140);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });

  it('does not jump back to the bottom when the reader scrolls up immediately after Send without a scroll event', () => {
    const { transcript, show } = nudged();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    // Reader scrolls up right after Send before any scroll event or streamed reply arrives.
    transcript.scrollTop = 180;
    show(2, 1240);
    expect(transcript.scrollTop).toBe(180);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      '1 new message',
    );
  });

  it('checks live scroll geometry before auto-scrolling when a streamed update arrives ahead of onScroll', () => {
    const props = {
      ...layoutProps(),
      sessionId: 'old',
      messages: [{ id: '1', role: 'assistant', text: 'One' }],
    };
    const view = render(<ChatLayout {...props} />);
    const transcript = screen.getByRole('log');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
    });
    transcript.scrollTop = 700;
    fireEvent.scroll(transcript);

    // Move scrollTop upward without dispatching onScroll, then deliver a new message.
    transcript.scrollTop = 120;
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1320 });
    view.rerender(
      <ChatLayout
        {...props}
        messages={[...props.messages, { id: '2', role: 'assistant', text: 'Arrived' }]}
      />,
    );
    expect(transcript.scrollTop).toBe(120);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      '1 new message',
    );
  });

  it('counts the messages that arrived while the reader was scrolled back', () => {
    const props = { ...layoutProps(), messages: [{ id: '1', role: 'assistant', text: 'One' }] };
    const view = render(<ChatLayout {...props} />);
    const transcript = screen.getByRole('log');
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
    });
    transcript.scrollTop = 100;
    fireEvent.scroll(transcript);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      /^Jump to latest$/,
    );
    view.rerender(
      <ChatLayout
        {...props}
        messages={[
          { id: '1', role: 'assistant', text: 'One' },
          { id: '2', role: 'user', text: 'Two' },
          { id: '3', role: 'assistant', text: 'Three' },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toHaveTextContent(
      '2 new messages',
    );
    fireEvent.click(screen.getByRole('button', { name: /Jump to latest/ }));
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).not.toBeInTheDocument();
    expect(transcript.scrollTop).toBe(1000);
    expect(transcript).toHaveFocus();
  });

  it('keeps following subsequent updates after Jump to latest and clears stale endFar across jumps and navigation', () => {
    const { props, view, transcript } = readingBack();
    expect(transcript).toHaveAttribute('tabindex', '0');
    fireEvent.click(screen.getByRole('button', { name: /Jump to latest/ }));
    expect(transcript).toHaveFocus();
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();

    // Subsequent streaming arrival and verified successor save keep the reader at the end.
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1200 });
    const nextMessages = [...props.messages, { id: '2', role: 'assistant', text: 'Next reply' }];
    view.rerender(<ChatLayout {...props} messages={nextMessages} />);
    expect(transcript.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();

    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1280 });
    view.rerender(
      <ChatLayout {...props} sessionId="saved" verifiedParent="old" messages={nextMessages} />,
    );
    expect(transcript.scrollTop).toBe(1280);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();

    // A small upward nudge within the near-bottom window must not spuriously re-show Jump to latest.
    transcript.scrollTop = 975;
    fireEvent.scroll(transcript);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();

    // Scrolling far up, then navigating to another familiar, also clears endFar.
    transcript.scrollTop = 100;
    fireEvent.scroll(transcript);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeVisible();
    view.rerender(
      <ChatLayout {...props} familiarId="different" sessionId="other" verifiedParent={undefined} />,
    );
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 1000 });
    transcript.scrollTop = 700;
    fireEvent.scroll(transcript);
    transcript.scrollTop = 695;
    fireEvent.scroll(transcript);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });
});

describe('copying a reply', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('copies the reply source and reports the outcome honestly', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        messages={[
          { id: '1', role: 'user', text: 'Question' },
          { id: '2', role: 'assistant', text: '**Answer**' },
        ]}
      />,
    );
    const button = screen.getByRole('button', { name: 'Copy reply' });
    expect(screen.getAllByRole('button', { name: 'Copy reply' })).toHaveLength(1);
    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledWith('**Answer**');
    await screen.findByText('Copied');
    expect(button).toHaveAttribute('data-state', 'copied');

    writeText.mockRejectedValue(new Error('denied'));
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn().mockReturnValue(false),
    });
    fireEvent.click(button);
    await screen.findByText('Copy failed');
    expect(button).toHaveAttribute('data-state', 'failed');
  });
});

describe('run attribution', () => {
  const two = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
    ],
    sessions: [
      { id: 's-a', familiarId: 'a', title: 'a' },
      { id: 's-b', familiarId: 'b', title: 'b' },
    ],
  });

  it('isolates 1s run elapsed ticks from sidebar rows and refreshes timestamps on the minute clock', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 8, 20) });
    try {
      const read = vi.fn();
      const props = two();
      render(
        <ChatLayout
          {...props}
          busy
          runStartedAt={Date.now()}
          familiarId="a"
          sessionId="s-a"
          runFamiliarId="a"
          familiars={[
            ...props.familiars,
            {
              id: 'c',
              name: 'Cy',
              get avatarUrl() {
                read();
                return undefined;
              },
            },
          ]}
          sessions={props.sessions.map((s) => ({
            ...s,
            updatedAt: new Date(Date.now() - 59500).toISOString(),
          }))}
        />,
      );
      const bram = screen.getByRole('button', { name: 'Bram' });
      expect(bram).toHaveTextContent('now');
      read.mockClear();
      // 1-second busy ticks update only the isolated ElapsedTime leaf, not sidebar rows.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByText(/· 1s/)).toBeInTheDocument();
      expect(read).not.toHaveBeenCalled();
      // The 60-second minute clock updates visible relative timestamps without revisiting undated rows.
      act(() => {
        vi.advanceTimersByTime(59_000);
      });
      expect(bram).toHaveTextContent('1m');
      expect(read).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips unchanged familiar rows across draft edits and output updates', () => {
    const rowReads = vi.fn();
    const props = {
      ...two(),
      familiarId: 'a',
      sessionId: 's-a',
      busy: true,
      runFamiliarId: 'a',
      familiars: [
        { id: 'a', name: 'Astra' },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `other-${i}`,
          name: `Other ${i}`,
          get avatarUrl() {
            rowReads();
            return undefined;
          },
        })),
      ],
    };
    const view = render(<ChatLayout {...props} />);
    expect(rowReads.mock.calls.length).toBeGreaterThanOrEqual(20);
    rowReads.mockClear();
    const edited = { ...props, draft: 'draft', drafts: { a: 'draft' } };
    view.rerender(<ChatLayout {...edited} />);
    expect.soft(rowReads).not.toHaveBeenCalled();
    rowReads.mockClear();
    const onFamiliar = vi.fn();
    view.rerender(
      <ChatLayout
        {...edited}
        onFamiliar={onFamiliar}
        messages={[{ id: 'active', role: 'assistant', text: 'Incoming text' }]}
      />,
    );
    expect(rowReads).not.toHaveBeenCalled();
    const other = screen.getByRole('button', { name: 'Other 7' });
    fireEvent.keyDown(other, { key: 'ArrowDown' });
    expect(screen.getByRole('button', { name: 'Other 8' })).toHaveFocus();
    fireEvent.click(other);
    expect(onFamiliar).toHaveBeenCalledWith('other-7');
    expect(
      screen.getByRole('button', { name: 'Astra (responding, unsent draft)' }),
    ).toHaveTextContent('Draft:');
  });

  it('keeps the draft editable without Stop or Send while checking a saved chat', () => {
    const props = {
      ...two(),
      familiarId: 'a',
      sessionId: 's-a',
      runFamiliarId: 'a',
      draft: 'next',
    };
    const view = render(<ChatLayout {...props} busy reconciling />);
    const box = screen.getByRole('textbox', { name: 'Message Astra' });
    box.focus();
    fireEvent.keyDown(box, { key: 'Escape' });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Stop run' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Send unavailable while checking saved chat' }),
    ).toBeDisabled();
    expect(box).toBeEnabled();
    expect(screen.getByText("Checking Astra's saved chat…")).toBeVisible();
    expect(screen.queryByText(/Waiting for Astra/)).toBeNull();
    view.rerender(<ChatLayout {...props} />);
    expect(box).toHaveFocus();
    expect(box).toHaveValue('next');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('attributes a saved chat check to the original familiar after switching', () => {
    render(
      <ChatLayout {...two()} familiarId="b" sessionId="s-b" busy reconciling runFamiliarId="a" />,
    );
    expect(screen.getByRole('button', { name: 'Astra (checking saved chat)' })).toHaveTextContent(
      'Checking…',
    );
    expect(screen.getByText("Checking Astra's saved chat…")).toBeVisible();
    expect(screen.queryByText(/still responding/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent(
      "Checking Astra's saved chat",
    );
  });

  it("names the run states without crediting another familiar's run to this one", () => {
    expect(runStatusText('Bram', 'Astra', true, false, undefined)).toBe('Bram is responding…');
    expect(runStatusText('Bram', 'Astra', true, false, 'Bash')).toBe('Bram is running Bash…');
    expect(runStatusText('Bram', 'Astra', true, true, 'Bash')).toBe('Stopping; waiting for Coven…');
    expect(runStatusText('Bram', 'Astra', false, false, undefined)).toBe(
      'Astra is still responding in another chat. Wait for that run to finish or stop it before messaging Bram.',
    );
    expect(runStatusText('Bram', 'Astra', false, true, undefined)).toBe(
      "Stopping Astra's run in another chat…",
    );
  });

  it('keeps the run with the familiar it was sent to after switching away', () => {
    render(
      <ChatLayout {...two()} familiarId="b" sessionId="s-b" busy runFamiliarId="a" messages={[]} />,
    );
    // Bram's empty thread stays an empty thread: no live row, no claimed run.
    expect(screen.getByText('Chat with Bram')).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bram is responding/)).not.toBeInTheDocument();
    expect(screen.getByText(/Astra is still responding in another chat/)).toBeInTheDocument();
    // Stop still reaches the one active run.
    expect(screen.getByRole('button', { name: 'Stop run' })).toBeEnabled();
    const astra = screen.getByRole('button', { name: 'Astra (responding)' });
    const bram = screen.getByRole('button', { name: 'Bram' });
    expect(astra).toHaveTextContent('Responding…');
    expect(bram).not.toHaveTextContent('Responding…');
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent(
      'Astra is responding in another chat',
    );
  });

  it("marks the shown familiar's own run in the sidebar and says when it is stopping", () => {
    const { rerender } = render(
      <ChatLayout {...two()} familiarId="a" sessionId="s-a" busy runFamiliarId="a" />,
    );
    expect(screen.getByRole('button', { name: 'Astra (responding)' })).toHaveTextContent(
      'Responding…',
    );
    expect(screen.getByText('Waiting for Astra…')).toBeInTheDocument();
    expect(screen.getByText('Astra is responding…')).toBeInTheDocument();
    rerender(
      <ChatLayout {...two()} familiarId="a" sessionId="s-a" busy runFamiliarId="a" cancelling />,
    );
    expect(screen.getByRole('button', { name: 'Astra (stopping)' })).toHaveTextContent('Stopping…');
    rerender(<ChatLayout {...two()} familiarId="a" sessionId="s-a" />);
    expect(screen.getByRole('button', { name: 'Astra' })).not.toHaveTextContent(
      /Responding|Stopping/,
    );
  });

  it('credits the run to the shown familiar when the host does not say whose it is', () => {
    render(<ChatLayout {...two()} familiarId="a" sessionId="s-a" busy />);
    expect(screen.getByText('Astra is responding…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Astra (responding)' })).toHaveTextContent(
      'Responding…',
    );
  });
});

describe('inspector detail rows', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
    ],
    sessions: [
      { id: 's-a', familiarId: 'a', title: 'a', updatedAt: '2026-09-20T11:30:00Z' },
      { id: 's-b', familiarId: 'b', title: 'b', archived: true },
    ],
  });

  it('reports the chat state and last activity instead of a count of every session', () => {
    const { rerender } = render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    const overview = () => screen.getByRole('region', { name: 'Overview' });
    expect(overview()).not.toHaveTextContent('Conversations');
    expect(overview()).toHaveTextContent('ChatActive');
    expect(overview().querySelector('time')?.getAttribute('datetime')).toBe('2026-09-20T11:30:00Z');
    rerender(<ChatLayout {...props()} familiarId="b" sessionId="s-b" />);
    expect(overview()).toHaveTextContent('ChatArchived');
    expect(overview()).toHaveTextContent('Last activityNot reported');
    rerender(<ChatLayout {...props()} familiars={[{ id: 'c', name: 'Cass' }]} familiarId="c" />);
    expect(overview()).toHaveTextContent('ChatNot started');
  });

  it('says the chat is starting while a familiar with no chat yet answers its first message', () => {
    // Chat learns about a new chat when it reloads the list after the run,
    // so during the first reply there is a run but no chat to show.
    const first = {
      ...props(),
      familiars: [
        { id: 'c', name: 'Cass' },
        { id: 'd', name: 'Dorn' },
      ],
      sessions: [],
      familiarId: 'c',
    };
    const { rerender } = render(<ChatLayout {...first} busy runFamiliarId="c" />);
    const overview = () => screen.getByRole('region', { name: 'Overview' });
    expect(overview()).toHaveTextContent('ChatStarting');
    expect(screen.getByRole('button', { name: 'Cass (responding)' })).toHaveTextContent(
      'Starting your conversation',
    );
    expect(screen.getByRole('button', { name: 'Cass (responding)' })).not.toHaveTextContent(
      'Start a conversation',
    );
    // A familiar that isn't answering is unchanged.
    expect(screen.getByRole('button', { name: 'Dorn' })).toHaveTextContent('Start a conversation');
    // Viewing another familiar while Cass answers: Dorn's chat hasn't started.
    rerender(<ChatLayout {...first} familiarId="d" busy runFamiliarId="c" />);
    expect(overview()).toHaveTextContent('ChatNot started');
    expect(screen.getByRole('button', { name: 'Cass (responding)' })).toHaveTextContent(
      'Starting your conversation',
    );
    // Once the run ends without a chat (it failed before Coven made one), both read as before.
    rerender(<ChatLayout {...first} busy={false} />);
    expect(overview()).toHaveTextContent('ChatNot started');
    expect(screen.getByRole('button', { name: 'Cass' })).toHaveTextContent('Start a conversation');
  });

  it('counts sent messages, replies and tool calls from the transcript', () => {
    const messages = [
      { id: 'u1', role: 'user', text: 'hi' },
      { id: 'a1', role: 'assistant', text: 'hello' },
      { id: 't1', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'ls', result: 'ok' } },
      {
        id: 't2',
        role: 'tool',
        text: 'Read',
        tool: { name: 'Read', args: 'x', result: 'missing', isError: true },
      },
      { id: 'u2', role: 'user', text: 'thanks' },
      { id: 'a2', role: 'assistant', text: '' },
    ];
    expect(activityCounts(messages)).toMatchObject({ sent: 2, replies: 1, tools: 2, failed: 1 });
    render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" messages={messages} />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    const activity = screen.getByRole('region', { name: 'Activity' });
    expect(activity).toHaveTextContent('RunIdle');
    expect(activity).toHaveTextContent('Your messages2');
    expect(activity).toHaveTextContent('Replies1');
    expect(activity).toHaveTextContent('Tool callsBash 1 · Read 12 · 1 failed');
    expect(activity).not.toHaveTextContent('messages loaded');
  });

  it('names the executing tool in the Activity run row', () => {
    render(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessionId="s-a"
        busy
        runFamiliarId="a"
        messages={[{ id: 't', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'ls' } }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent('RunRunning Bash');
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent('Tool callsBash 11');
  });

  it('tells the reader the screen viewer exists instead of calling it unavailable', () => {
    render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    const devices = openSettingsAt('Devices');
    expect(devices).toHaveTextContent(
      "The Screen tab in a familiar's details panel opens a remote desktop over VNC. It starts view only.",
    );
    expect(devices).not.toHaveTextContent('Show screen');
    expect(devices).not.toHaveTextContent('Screen sharing');
  });
});

describe('sidebar search', () => {
  it('clears a populated search, announces its results, and returns focus without changing chats', () => {
    const props = layoutProps();
    render(
      <ChatLayout
        {...props}
        connected
        familiarId="a"
        familiars={[
          { id: 'a', name: 'Alder' },
          { id: 'b', name: 'Birch' },
        ]}
      />,
    );
    const search = screen.getByRole('searchbox', { name: 'Search familiars' });
    fireEvent.change(search, { target: { value: 'Bir' } });
    expect(screen.getByRole('status', { name: 'Familiar search results' })).toHaveTextContent(
      '1 familiar',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear familiar search' }));
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Alder' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Birch' })).toBeVisible();
    expect(props.onFamiliar).not.toHaveBeenCalled();
  });

  it('offers to clear a search that matches nothing', () => {
    render(<ChatLayout {...layoutProps()} connected familiars={[{ id: 'a', name: 'Astra' }]} />);
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('No matching familiars.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Astra' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
  });
});

describe('screen viewer pane', () => {
  it('closes the host connection and forgets the address when the familiar changes', async () => {
    const closes: ReturnType<typeof vi.fn>[] = [];
    const relay: ScreenRelay = {
      available: true,
      open: (url) => {
        const close = vi.fn();
        closes.push(close);
        return {
          url,
          binaryType: 'arraybuffer',
          protocol: '',
          readyState: 0,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          lastError: '',
          send: vi.fn(),
          close,
        } as unknown as ScreenChannel;
      },
    };
    class FakeRfb extends EventTarget {
      viewOnly = false;
      scaleViewport = false;
      background = '';
      disconnect = vi.fn();
    }
    const props = {
      ...layoutProps(),
      connected: true,
      ready: true,
      familiars: [
        { id: 'a', name: 'Alder' },
        { id: 'b', name: 'Birch' },
      ],
      screen: relay,
      screenLoadRfb: async () => FakeRfb as unknown as RfbClass,
    };
    const view = render(<ChatLayout {...props} familiarId="a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Screen' }));
    fireEvent.change(screen.getByLabelText('Screen address'), {
      target: { value: 'wss://sandbox/websockify' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    });
    expect(closes).toHaveLength(1);
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
    view.rerender(<ChatLayout {...props} familiarId="b" />);
    expect(closes[0]).toHaveBeenCalledOnce();
    expect(screen.getByText('Not connected.')).toBeInTheDocument();
    expect(screen.getByLabelText('Screen address')).toHaveValue('');
  });
});

describe('choosing a familiar', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra', description: 'Reviews pull requests.' },
      { id: 'b', name: 'Bram' },
    ],
    sessions: [{ id: 's-a', familiarId: 'a', title: 'a', updatedAt: '2026-09-20T11:30:00Z' }],
  });

  it('hands focus to the composer after a row is chosen', () => {
    const view = render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    // The host switches the selection; the composer takes focus once it is shown.
    view.rerender(<ChatLayout {...props()} familiarId="b" sessionId="" />);
    expect(screen.getByRole('textbox', { name: 'Message Bram' })).toHaveFocus();
  });

  it("hands focus to the reason when Coven couldn't load the chosen chat", () => {
    // Its composer never turns on, so focus stayed on the familiar's button and
    // Orca said only "Wren push button." (#592). The alert says why, and takes
    // focus itself: Orca says nothing when a paragraph is focused.
    const unreadable =
      "Coven couldn't load this chat. Refresh local data in the details panel to try again.";
    const sessions = [
      ...props().sessions,
      { id: 's-b', familiarId: 'b', title: 'b', unavailable: true },
    ];
    const view = render(
      <ChatLayout {...props()} sessions={sessions} familiarId="a" sessionId="s-a" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    view.rerender(
      <ChatLayout
        {...props()}
        sessions={sessions}
        familiarId="b"
        sessionId="s-b"
        ready={false}
        error={unreadable}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveFocus();
    expect(alert).toHaveTextContent(unreadable);
    // Unnamed outside WebKitGTK: with a name, VoiceOver read the reason three times.
    expect(alert).not.toHaveAttribute('aria-labelledby');
    // Choosing a familiar whose chat loads still hands focus to its composer.
    fireEvent.click(screen.getByRole('button', { name: 'Astra' }));
    view.rerender(<ChatLayout {...props()} sessions={sessions} familiarId="a" sessionId="s-a" />);
    expect(screen.getByRole('textbox', { name: 'Message Astra' })).toHaveFocus();
  });

  it('names that alert by its reason in WebKitGTK, which gives Orca no text of its own', () => {
    const agent = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)');
    try {
      const unreadable =
        "Coven couldn't load this chat. Refresh local data in the details panel to try again.";
      const sessions = [
        ...props().sessions,
        { id: 's-b', familiarId: 'b', title: 'b', unavailable: true },
      ];
      const view = render(
        <ChatLayout {...props()} sessions={sessions} familiarId="a" sessionId="s-a" />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
      view.rerender(
        <ChatLayout
          {...props()}
          sessions={sessions}
          familiarId="b"
          sessionId="s-b"
          ready={false}
          error={unreadable}
        />,
      );
      expect(screen.getByRole('alert', { name: unreadable })).toHaveFocus();
    } finally {
      agent.mockRestore();
    }
  });

  it('waits for the thread to load before focusing, and drops a stale request', () => {
    const view = render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    view.rerender(<ChatLayout {...props()} familiarId="b" sessionId="" loading />);
    expect(screen.getByRole('textbox', { name: 'Message Bram' })).not.toHaveFocus();
    view.rerender(<ChatLayout {...props()} familiarId="b" sessionId="" />);
    expect(screen.getByRole('textbox', { name: 'Message Bram' })).toHaveFocus();
    // A request for Bram never fires on Astra's composer: the host moved on.
    fireEvent.click(screen.getByRole('button', { name: 'Bram' }));
    screen.getByRole('searchbox').focus();
    view.rerender(<ChatLayout {...props()} familiarId="a" sessionId="s-a" loading />);
    view.rerender(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('focuses the composer after Enter in the search box opens the first match', () => {
    const view = render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    const search = screen.getByRole('searchbox');
    search.focus();
    fireEvent.change(search, { target: { value: 'Br' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    view.rerender(<ChatLayout {...props()} familiarId="b" sessionId="" />);
    expect(screen.getByRole('textbox', { name: 'Message Bram' })).toHaveFocus();
  });

  it('reaches the familiar search with Cmd/Ctrl+K; the folded list reveals for it without pinning', () => {
    const { container } = render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    const shell = container.querySelector('.coven-chat');
    expect(shell).toHaveAttribute('data-sidebar', 'closed');
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true });
    expect(screen.getByRole('searchbox')).toHaveFocus();
    // Keyboard focus is what reveals the folded list; the pin is untouched.
    expect(shell).toHaveAttribute('data-sidebar', 'closed');
    screen.getByRole('textbox', { name: 'Message Astra' }).focus();
    fireEvent.keyDown(window, { key: 'K', code: 'KeyK', ctrlKey: true });
    expect(screen.getByRole('searchbox')).toHaveFocus();
    // Shift+K, a bare K, and an Alt chord are not the shortcut.
    screen.getByRole('textbox', { name: 'Message Astra' }).focus();
    fireEvent.keyDown(window, { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK' });
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true, altKey: true });
    expect(screen.getByRole('searchbox')).not.toHaveFocus();
    expect(screen.getByRole('searchbox')).toHaveAttribute('aria-keyshortcuts', 'Meta+K Control+K');
  });

  it("shows the familiar's purpose under the empty thread heading", () => {
    render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    const empty = screen.getByText('Chat with Astra').parentElement;
    expect(empty).toHaveTextContent('Reviews pull requests.');
    expect(empty).toHaveTextContent('start of your conversation with Astra');
  });

  it("captions the header with the chat's last activity when it is a date", () => {
    const view = render(<ChatLayout {...props()} familiarId="a" sessionId="s-a" />);
    const caption = screen.getByRole('banner').querySelector('time');
    expect(caption?.textContent).toMatch(/^Updated /);
    expect(caption).toHaveAttribute('datetime', '2026-09-20T11:30:00Z');
    view.rerender(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessionId="s-a"
        sessions={[{ id: 's-a', familiarId: 'a', title: 'a', updatedAt: 'today' }]}
      />,
    );
    expect(screen.getByRole('banner').querySelector('time')).toBeNull();
  });
});

describe('draft reminders', () => {
  it("leads a row's preview with the unsent draft instead of the last message", () => {
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[
          { id: 'a', name: 'Astra' },
          { id: 'b', name: 'Bram' },
        ]}
        sessions={[
          { id: 's-a', familiarId: 'a', title: 'a', preview: 'Reviewing the branch' },
          { id: 's-b', familiarId: 'b', title: 'b', preview: 'CI is green' },
        ]}
        familiarId="a"
        sessionId="s-a"
        drafts={{ b: 'ask about the flaky job', a: '   ' }}
      />,
    );
    const bram = screen.getByRole('button', { name: 'Bram (unsent draft)' });
    expect(bram).toHaveTextContent('Draft:ask about the flaky job');
    expect(bram).not.toHaveTextContent('CI is green');
    // Whitespace is not a draft.
    const astra = screen.getByRole('button', { name: 'Astra' });
    expect(astra).not.toHaveTextContent('Draft:');
    expect(astra).toHaveTextContent('Reviewing the branch');
  });
});

describe('finished runs', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
      { id: 'c', name: 'Cass' },
    ],
    sessions: [
      { id: 's-a', familiarId: 'a', title: 'a', updatedAt: '2026-09-20T11:30:00Z' },
      { id: 's-b', familiarId: 'b', title: 'b', updatedAt: '2026-09-20T11:30:00Z' },
    ],
    familiarId: 'c',
  });

  it('marks the rows whose runs ended elsewhere, by outcome, in place of their age', () => {
    render(<ChatLayout {...props()} finished={{ a: 'reply', b: 'error' }} />);
    const astra = screen.getByRole('button', { name: 'Astra (new reply)' });
    expect(astra).toHaveTextContent('New reply');
    expect(astra.querySelector('time')).toBeNull();
    const bram = screen.getByRole('button', { name: 'Bram (run failed)' });
    expect(bram).toHaveTextContent('Run failed');
    expect(screen.getByRole('button', { name: 'Cass' })).not.toHaveTextContent(/New reply|failed/);
  });

  it('lets a live run outrank a stale marker on the same row', () => {
    render(<ChatLayout {...props()} finished={{ a: 'reply' }} busy runFamiliarId="a" />);
    const astra = screen.getByRole('button', { name: 'Astra (responding)' });
    expect(astra).toHaveTextContent('Responding…');
    expect(astra).not.toHaveTextContent('New reply');
  });
});

describe('familiar rows for screen readers (#808)', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
      { id: 'c', name: 'Cass' },
    ],
    sessions: [
      { id: 's-a', familiarId: 'a', title: 'a', preview: 'Reviewing the branch' },
      { id: 's-b', familiarId: 'b', title: 'b', preview: 'CI is green' },
    ],
    familiarId: 'c',
  });

  it('names a responding familiar, and one stopping, as the row shows it', () => {
    const { rerender } = render(<ChatLayout {...props()} busy runFamiliarId="a" />);
    expect(screen.getByRole('button', { name: 'Astra (responding)' })).toHaveTextContent(
      'Responding…',
    );
    expect(screen.getByRole('button', { name: 'Bram' })).toBeInTheDocument();
    rerender(<ChatLayout {...props()} busy cancelling runFamiliarId="a" />);
    expect(screen.getByRole('button', { name: 'Astra (stopping)' })).toHaveTextContent('Stopping…');
  });

  it('names an unsent draft and reads the draft as the description', () => {
    render(<ChatLayout {...props()} drafts={{ b: 'ask about the flaky job' }} />);
    const bram = screen.getByRole('button', { name: 'Bram (unsent draft)' });
    expect(bram).toHaveAccessibleDescription('ask about the flaky job');
    // A row without a draft is described by its last message.
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveAccessibleDescription(
      'Reviewing the branch',
    );
  });

  it('combines a run or a marker with a draft in one name', () => {
    const { rerender } = render(
      <ChatLayout {...props()} busy runFamiliarId="a" drafts={{ a: 'and the docs' }} />,
    );
    expect(
      screen.getByRole('button', { name: 'Astra (responding, unsent draft)' }),
    ).toHaveAccessibleDescription('and the docs');
    rerender(
      <ChatLayout {...props()} finished={{ b: 'reply' }} drafts={{ b: 'thanks, one more' }} />,
    );
    expect(screen.getByRole('button', { name: 'Bram (new reply, unsent draft)' })).toBeVisible();
  });
});

describe('sidebar filter', () => {
  it('matches name, identity, or purpose without regard to case', () => {
    const item = { id: 'fam-astra-01', name: 'Astra', description: 'Reviews pull requests.' };
    expect(matchesFamiliar(item, '')).toBe(true);
    expect(matchesFamiliar(item, '  ')).toBe(true);
    expect(matchesFamiliar(item, 'AST')).toBe(true);
    expect(matchesFamiliar(item, 'astra-01')).toBe(true);
    expect(matchesFamiliar(item, 'pull req')).toBe(true);
    expect(matchesFamiliar(item, 'release')).toBe(false);
    expect(matchesFamiliar({ id: 'x', name: 'Bram' }, 'pull')).toBe(false);
  });

  it('finds a familiar by purpose from the search box', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        familiars={[
          { id: 'a', name: 'Astra', description: 'Reviews pull requests.' },
          { id: 'b', name: 'Bram', description: 'Keeps CI honest.' },
        ]}
      />,
    );
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ci honest' } });
    expect(screen.getByRole('button', { name: 'Bram' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Astra' })).not.toBeInTheDocument();
  });

  it('tells a disconnected reader to connect, not to configure a familiar', () => {
    const { rerender } = render(<ChatLayout {...layoutProps()} />);
    expect(
      screen.getByText(/Connect to your local Coven CLI to see your familiars/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Create one in Coven/)).not.toBeInTheDocument();
    rerender(<ChatLayout {...layoutProps()} connected />);
    expect(screen.getByText(/Create one in Coven/)).toBeInTheDocument();
  });
});

describe('inspector copy controls and row tooltips', () => {
  it('offers to copy the identity and the workspace path', () => {
    const { rerender } = render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[
          { id: 'fam-astra-01', name: 'Astra', workspace: '/w/astra', description: 'Reviews PRs.' },
        ]}
        familiarId="fam-astra-01"
      />,
    );
    expect(screen.getByRole('button', { name: 'Copy identity' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy workspace path' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveAttribute(
      'title',
      'Astra\nReviews PRs.',
    );
    rerender(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'fam-astra-01', name: 'Astra' }]}
        familiarId="fam-astra-01"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Copy workspace path' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveAttribute('title', 'Astra');
  });
});

describe('retrying a failed run', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
    error: 'Coven reported a failed run.',
    onRetry: vi.fn(),
  });

  it('offers to send the restored draft again from the error notice', () => {
    const p = { ...props(), draft: 'the restored text' };
    render(<ChatLayout {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(p.onRetry).toHaveBeenCalledOnce();
  });

  it('offers it for restored attachments alone, and not once nothing is left to send', () => {
    const { rerender } = render(
      <ChatLayout {...props()} attachments={[{ id: 'x', name: 'note.txt', bytes: [97] }]} />,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    rerender(<ChatLayout {...props()} draft="   " />);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('does not offer it while the composer cannot send, or for an error that is not a run', () => {
    const { rerender } = render(<ChatLayout {...props()} draft="text" loading />);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    const { onRetry: _none, ...noRetry } = props();
    rerender(<ChatLayout {...noRetry} draft="text" />);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

describe('notices, sizes and the shortcut reference', () => {
  it('renders a replay notice as a quiet line, not as a reply from anyone', () => {
    const { container } = render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'a', name: 'Astra' }]}
        familiarId="a"
        messages={[
          { id: 'n', role: 'notice', text: 'Replayed the 3 most recent turns.' },
          { id: 'a1', role: 'assistant', text: 'Hello again.' },
        ]}
      />,
    );
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Replayed the 3 most recent turns.');
    expect(note.closest('.fr-familiar')).toBeNull();
    expect(screen.queryByText('Notice')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.fr-familiar')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Copy report' })).not.toBeInTheDocument();
  });
  it("renders a failed run's kept report as a notice with its own Copy control", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const text = "This run failed. Coven's error output:\nexit 1";
    try {
      render(
        <ChatLayout
          {...layoutProps()}
          connected
          ready
          familiars={[{ id: 'a', name: 'Astra' }]}
          familiarId="a"
          messages={[
            { id: 'a1', role: 'assistant', text: 'Partial reply.' },
            { id: 'd', role: 'notice', notice: 'diagnostic', text },
          ]}
        />,
      );
      const note = screen.getByRole('note');
      expect(note).toHaveClass('coven-notice--diagnostic');
      expect(note.querySelector('.coven-notice-text')).toHaveTextContent('exit 1');
      expect(note.closest('.fr-familiar')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Copy report' }));
      expect(writeText).toHaveBeenCalledWith(text);
      await screen.findByText('Copied');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows attachment sizes in KiB above a kibibyte', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'a', name: 'Astra' }]}
        familiarId="a"
        messages={[
          {
            id: 'u',
            role: 'user',
            text: 'see file',
            attachments: [{ name: 'big.txt', size: 40_000 }],
          },
        ]}
        attachments={[{ id: 'x', name: 'small.txt', bytes: [97, 98, 99] }]}
      />,
    );
    expect(screen.getByText('39 KiB')).toBeInTheDocument();
    expect(screen.getByText('3 bytes · 1 line')).toBeInTheDocument();
  });

  it('keeps the bottom-left rail free of settings and shortcut reference sections', () => {
    render(<ChatLayout {...layoutProps()} />);
    expect(screen.queryByText('Keyboard shortcuts')).not.toBeInTheDocument();
    expect(screen.queryByText('User settings')).not.toBeInTheDocument();
    expect(document.querySelector('.fr-sidebar-foot')).toBeNull();
  });
});

describe('tool breakdown and the attachment hint', () => {
  const base = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
    onAttach: vi.fn(),
  });

  it('lists the tools by use under the Activity count', () => {
    const tool = (id: string, name: string) => ({
      id,
      role: 'tool',
      text: name,
      tool: { name, args: '' },
    });
    const messages = [tool('1', 'Read'), tool('2', 'Bash'), tool('3', 'Read'), tool('4', 'Grep')];
    expect(activityCounts(messages).breakdown).toBe('Read 2 · Bash 1 · Grep 1');
    expect(activityCounts([]).breakdown).toBe('');
    render(<ChatLayout {...base()} messages={messages} />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent(
      'Tool callsRead 2 · Bash 1 · Grep 14',
    );
  });

  it('shows the attachment limits only once a file is in play', () => {
    const { rerender } = render(<ChatLayout {...base()} />);
    expect(screen.queryByText(/4 files max/)).not.toBeInTheDocument();
    rerender(<ChatLayout {...base()} attaching />);
    expect(screen.getByText('Reading files…')).toBeInTheDocument();
    rerender(<ChatLayout {...base()} attachments={[{ id: 'x', name: 'a.txt', bytes: [97] }]} />);
    expect(screen.getByText('Text/code · 4 files max · 64 KiB each')).toBeInTheDocument();
  });
});

describe('the clock', () => {
  afterEach(() => vi.useRealTimers());

  it('shows how long the run has been going and keeps counting', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-09-20T12:00:00Z'));
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'a', name: 'Astra' }]}
        familiarId="a"
        busy
        runFamiliarId="a"
        runStartedAt={Date.now() - 75_000}
      />,
    );
    const line = screen.getByText(/Astra is responding/).parentElement;
    expect(line).toHaveTextContent('· 1m 15s');
    act(() => vi.advanceTimersByTime(5_000));
    expect(line).toHaveTextContent('· 1m 20s');
  });

  it('ages the sidebar caption while the window sits open', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-09-20T12:00:00Z'));
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        familiars={[{ id: 'a', name: 'Astra' }]}
        sessions={[{ id: 's-a', familiarId: 'a', title: 'a', updatedAt: '2026-09-20T11:59:50Z' }]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveTextContent('now');
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getByRole('button', { name: 'Astra' })).toHaveTextContent('2m');
  });
});

describe('last run, engine output and the refresh control', () => {
  const base = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
  });

  it.each([
    ['reply', 'iPhone run replied'],
    ['error', 'iPhone run failed'],
    ['stopped', 'iPhone run stopped'],
    ['unfinished', 'iPhone work unfinished'],
  ] as const)(
    'announces the phone outcome %s without the previous desktop time',
    (outcome, text) => {
      const { rerender } = render(
        <ChatLayout {...base()} busy lastRuns={{ a: { ms: 75000, outcome: 'reply' } }} />,
      );
      rerender(<ChatLayout {...base()} lastRuns={{ a: { ms: null, outcome } }} />);
      expect(screen.getByLabelText('Run announcements')).toHaveTextContent(`Astra: ${text}`);
      fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
      const activity = screen.getByRole('region', { name: 'Activity' });
      expect(activity).toHaveTextContent(`Last run${text}`);
      expect(activity).not.toHaveTextContent('1m 15s');
    },
  );

  it('accounts for the most recent run by outcome and duration', () => {
    expect(lastRunText({ ms: 75_000, outcome: 'reply' })).toBe('Replied in 1m 15s');
    expect(lastRunText({ ms: 12_000, outcome: 'error' })).toBe('Failed after 12s');
    expect(lastRunText({ ms: 3_000, outcome: 'stopped' })).toBe('Stopped after 3s');
    const { rerender } = render(<ChatLayout {...base()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).not.toHaveTextContent('Last run');
    rerender(<ChatLayout {...base()} lastRuns={{ a: { ms: 75_000, outcome: 'reply' } }} />);
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent(
      'Last runReplied in 1m 15s',
    );
  });

  it('says when the latest run had no model-round allowance, and why', () => {
    const { rerender } = render(<ChatLayout {...base()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    const activity = () => screen.getByRole('region', { name: 'Activity' });
    expect(activity()).not.toHaveTextContent('Model rounds');
    rerender(<ChatLayout {...base()} unbudgeted />);
    expect(activity()).toHaveTextContent(`Model rounds${UNBUDGETED_TEXT}`);
    // Applied evidence wins: a run with a receipt shows what was applied.
    rerender(
      <ChatLayout
        {...base()}
        unbudgeted
        budget={{
          limit: 50,
          consumed: 2,
          source: 'explicit',
          unfinished: false,
          canContinue: false,
          sessionId: 's',
        }}
      />,
    );
    expect(activity()).toHaveTextContent('Model rounds2/50 · explicit');
    expect(activity()).not.toHaveTextContent(UNBUDGETED_TEXT);
  });

  it('shows raw engine output as a quiet block, attributed to no one', () => {
    const { container } = render(
      <ChatLayout
        {...base()}
        messages={[{ id: 'o', role: 'output', text: 'warning: model provider not configured' }]}
      />,
    );
    const output = screen.getByRole('region', { name: 'Engine output' });
    expect(output.querySelector('pre')).toHaveTextContent('warning: model provider not configured');
    expect(screen.queryByText('Output')).not.toBeInTheDocument();
    expect(container.querySelector('.fr-familiar')).toBeNull();
  });

  it('turns the refresh control while loading', () => {
    const refresh = () =>
      within(screen.getByRole('complementary', { name: 'Familiar inspector' })).getByRole(
        'button',
        { name: 'Refresh local data' },
      );
    const { rerender } = render(<ChatLayout {...base()} />);
    expect(refresh()).not.toHaveClass('coven-refreshing');
    rerender(<ChatLayout {...base()} loading />);
    expect(refresh()).toHaveClass('coven-refreshing');
    expect(refresh()).toBeDisabled();
  });

  it('holds the refresh while a chat is being archived or deleted', () => {
    render(<ChatLayout {...base()} lifecycleBusy />);
    expect(
      within(screen.getByRole('complementary', { name: 'Familiar inspector' })).getByRole(
        'button',
        { name: 'Refresh local data' },
      ),
    ).toBeDisabled();
  });
});

describe('declared access and error copying', () => {
  it("lists the familiar's declared project access, write grants first", () => {
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[
          {
            id: 'a',
            name: 'Astra',
            projectAccess: [
              { name: 'docs', path: '/work/docs', access: 'read' },
              { name: 'chat', path: '/work/chat', access: 'write' },
              { name: 'api', path: '/work/api', access: 'read' },
            ],
          },
          { id: 'b', name: 'Bram' },
        ]}
        familiarId="a"
      />,
    );
    // The inspector sums it up and links to the full list in Settings.
    fireEvent.click(screen.getByRole('button', { name: /3 projects · 1 writable/ }));
    const access = screen.getByRole('region', { name: 'Access' });
    expect(within(access).getByRole('region', { name: 'Project access list' })).toHaveAttribute(
      'tabindex',
      '0',
    );
    const items = within(
      within(access).getByRole('list', { name: "Astra's declared project access" }),
    ).getAllByRole('listitem');
    expect(items.map((item) => item.querySelector('.coven-access-name')?.textContent)).toEqual([
      'chat',
      'api',
      'docs',
    ]);
    expect(items[0]).toHaveTextContent('chatRead and write/work/chat');
    expect(items[1]).toHaveTextContent('apiRead only/work/api');
    expect(access).toHaveTextContent(
      'Familiar chats can change files and run commands beyond these projects without asking for permission.',
    );
  });

  it('refreshes declared grants in Settings without refreshing the conversation', async () => {
    const props = { ...layoutProps(), connected: true, familiarId: 'a' };
    const refresh = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatLayout
        {...props}
        familiars={[{ id: 'a', name: 'Astra' }]}
        onRefreshProjectAccess={refresh}
      />,
    );
    const access = openSettingsAt('Access');
    fireEvent.click(within(access).getByRole('button', { name: 'Refresh project access' }));
    await within(access).findByRole('button', { name: 'Refresh project access' });
    expect(refresh).toHaveBeenCalledOnce();
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('tells "none declared" apart from "could not read"', () => {
    const { rerender } = render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'b', name: 'Bram' }]}
        familiarId="b"
      />,
    );
    openSettingsAt('Access');
    const access = () => screen.getByRole('region', { name: 'Access' });
    expect(access()).toHaveTextContent('No project access is declared for Bram');
    expect(access()).not.toHaveTextContent('could not read');
    rerender(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'b', name: 'Bram', projectAccessUnavailable: true }]}
        familiarId="b"
      />,
    );
    expect(access()).toHaveTextContent(
      "Chat could not read Coven's project registry or grants, so Bram's declared access is unknown.",
    );
    expect(access()).not.toHaveTextContent('No project access is declared');
  });

  it('offers actionable Windows metadata recovery and clears stale errors after refresh', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'Win32' });
    try {
      const props = {
        ...layoutProps(),
        onRefreshProjectAccess: vi.fn().mockResolvedValue(undefined),
      };
      const { rerender } = render(
        <ChatLayout
          {...props}
          connected
          ready
          familiars={[{ id: 'b', name: 'Bram', projectAccessUnavailable: true }]}
          familiarId="b"
        />,
      );
      openSettingsAt('Access');
      const access = () => screen.getByRole('region', { name: 'Access' });
      expect(access()).toHaveTextContent(
        "Chat could not read Coven's project registry or grants, so Bram's declared access is unknown. Check them in Coven, then refresh.",
      );
      expect(access()).toHaveTextContent('then refresh project access here');
      expect(access()).not.toHaveTextContent('No project access is declared');
      expect(access()).toHaveTextContent(
        'Familiar chats can change files and run commands beyond these projects without asking for permission.',
      );
      await act(async () => {
        fireEvent.click(within(access()).getByRole('button', { name: 'Refresh project access' }));
      });
      expect(props.onRefreshProjectAccess).toHaveBeenCalledOnce();
      rerender(
        <ChatLayout
          {...props}
          connected
          ready
          familiars={[
            {
              id: 'b',
              name: 'Bram',
              projectAccess: [
                { name: 'Recovered project', path: 'C:/work/project', access: 'read' },
              ],
            },
          ]}
          familiarId="b"
        />,
      );
      expect(access()).toHaveTextContent('Recovered project');
      expect(access()).not.toHaveTextContent('declared access is unknown');
      expect(access()).not.toHaveTextContent('could not read');
    } finally {
      Reflect.deleteProperty(navigator, 'platform');
    }
  });

  it('offers to copy an error notice', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      render(<ChatLayout {...layoutProps()} error={'engine exited: code 2\nstderr follows'} />);
      fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
      expect(writeText).toHaveBeenCalledWith('engine exited: code 2\nstderr follows');
      await screen.findByText('Copied');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

describe('collapsed list badge and transcript focus', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
      { id: 'c', name: 'Cass' },
    ],
    familiarId: 'c',
  });

  it('counts finished runs on the collapsed familiar tab, ignoring a live one', () => {
    // The compact tier keeps the tab and its count badge.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) =>
        ({
          matches: 390 <= Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Number.NaN),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    });
    try {
      const { container, rerender } = render(
        <ChatLayout {...props()} finished={{ a: 'reply', b: 'error' }} />,
      );
      expect(container.querySelector('.coven-chat')).toHaveAttribute('data-tier', 'compact');
      const tab = screen.getByRole('button', { name: 'Show familiars (2 finished runs)' });
      expect(tab).toHaveTextContent('2');
      rerender(
        <ChatLayout {...props()} finished={{ a: 'reply', b: 'error' }} busy runFamiliarId="a" />,
      );
      expect(
        screen.getByRole('button', { name: 'Show familiars (1 finished run)' }),
      ).toBeInTheDocument();
      rerender(<ChatLayout {...props()} />);
      expect(screen.getByRole('button', { name: 'Show familiars' })).not.toHaveTextContent(/\d/);
    } finally {
      Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  it('counts every unseen finish on the pin, as the window title does, while archived chats are listed', () => {
    const onWindowTitle = vi.fn();
    render(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessions={[{ id: 's-a', familiarId: 'a', title: 'Old', archived: true }]}
        archivedFilter
        onArchivedFilter={() => {}}
        finished={{ b: 'reply' }}
        onWindowTitle={onWindowTitle}
      />,
    );
    const list = screen.getByRole('complementary', { name: 'Familiars sidebar' });
    // The list shows only the archived familiar.
    expect(list.querySelectorAll('button.coven-agent-row')).toHaveLength(1);
    expect(within(list).getByRole('button', { name: 'Astra' })).toBeInTheDocument();
    // Bram's finish is out of the list, but the pin still says so.
    const pin = within(list).getByRole('button', { name: 'Pin familiars (1 finished run)' });
    expect(pin.querySelector('.coven-rail-pin-dot')).toBeInTheDocument();
    expect(onWindowTitle).toHaveBeenLastCalledWith(expect.stringMatching(/^\(1\) /));
  });

  it('marks finished runs on the folded avatars, ignoring a live one', () => {
    const { container, rerender } = render(
      <ChatLayout {...props()} finished={{ a: 'reply', b: 'error' }} />,
    );
    const list = screen.getByRole('complementary', { name: 'Familiars sidebar' });
    const marks = () => list.querySelectorAll('.coven-agent-mark');
    expect(
      within(list).getByRole('button', { name: 'Pin familiars (2 finished runs)' }),
    ).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Astra (new reply)' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Bram (run failed)' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Cass' })).toBeInTheDocument();
    expect(marks()).toHaveLength(2);
    expect(container.querySelector('[data-mark="error"]')).toBeInTheDocument();
    rerender(
      <ChatLayout {...props()} finished={{ a: 'reply', b: 'error' }} busy runFamiliarId="a" />,
    );
    expect(
      within(list).getByRole('button', { name: 'Pin familiars (1 finished run)' }),
    ).toBeInTheDocument();
    // The familiar answering now breathes instead of carrying a mark.
    const astra = within(list).getByRole('button', { name: /^Astra/ });
    expect(astra.querySelector('.coven-agent-face')).toHaveAttribute('data-live', 'true');
    expect(marks()).toHaveLength(1);
    rerender(<ChatLayout {...props()} />);
    expect(within(list).getByRole('button', { name: 'Pin familiars' })).toBeInTheDocument();
    expect(marks()).toHaveLength(0);
  });

  it('lets the keyboard into the transcript', () => {
    render(<ChatLayout {...props()} />);
    expect(screen.getByRole('log', { name: 'Messages' })).toHaveAttribute('tabindex', '0');
  });
});

describe('run-end announcements', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'c', name: 'Cass' },
    ],
  });
  const region = () => screen.getByRole('status', { name: 'Run announcements' });

  it("announces the outcome and duration when the shown familiar's run ends", () => {
    const { rerender } = render(
      <ChatLayout {...props()} familiarId="a" busy runFamiliarId="a" runStartedAt={Date.now()} />,
    );
    expect(region()).toHaveTextContent('');
    rerender(
      <ChatLayout {...props()} familiarId="a" lastRuns={{ a: { ms: 12_000, outcome: 'reply' } }} />,
    );
    expect(region()).toHaveTextContent('Astra: Replied in 12s');
    // Idle renders after that say nothing new.
    rerender(
      <ChatLayout {...props()} familiarId="c" lastRuns={{ c: { ms: 12_000, outcome: 'reply' } }} />,
    );
    expect(region()).toHaveTextContent('Astra: Replied in 12s');
  });

  it('speaks again when a later run ends with the very same words', () => {
    const idle = () => (
      <ChatLayout {...props()} familiarId="a" lastRuns={{ a: { ms: 12_000, outcome: 'reply' } }} />
    );
    const busy = () => (
      <ChatLayout
        {...props()}
        familiarId="a"
        busy
        runFamiliarId="a"
        lastRuns={{ a: { ms: 12_000, outcome: 'reply' } }}
      />
    );
    const { rerender } = render(busy());
    rerender(idle());
    const first = region().firstElementChild;
    expect(first).toHaveTextContent('Astra: Replied in 12s');
    rerender(busy());
    expect(region().firstElementChild).toBe(first);
    rerender(idle());
    const second = region().firstElementChild;
    expect(second).toHaveTextContent('Astra: Replied in 12s');
    // A fresh node, so the live region saw a mutation for the second run.
    expect(second).not.toBe(first);
  });

  it.each([
    ['stopped', "Astra's run stopped in another chat"],
    ['unfinished', "Astra's work is unfinished in another chat"],
  ] as const)('announces a background %s independently of the unread reply', (outcome, message) => {
    const unread = { a: 'reply' } as const;
    const { rerender } = render(
      <ChatLayout {...props()} familiarId="c" busy runFamiliarId="a" finished={unread} />,
    );
    rerender(
      <ChatLayout
        {...props()}
        familiarId="c"
        finished={unread}
        lastRuns={{ a: { ms: null, outcome }, c: { ms: 8500, outcome: 'error' } }}
      />,
    );
    expect(region()).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: 'Astra (new reply)' })).toBeVisible();
  });

  it('says which familiar replied or failed in another chat', () => {
    const { rerender } = render(<ChatLayout {...props()} familiarId="c" busy runFamiliarId="a" />);
    rerender(<ChatLayout {...props()} familiarId="c" finished={{ a: 'error' }} />);
    expect(region()).toHaveTextContent("Astra's run failed in another chat");
    rerender(
      <ChatLayout {...props()} familiarId="c" finished={{ a: 'error' }} busy runFamiliarId="a" />,
    );
    rerender(<ChatLayout {...props()} familiarId="c" finished={{ a: 'reply' }} />);
    expect(region()).toHaveTextContent('Astra replied in another chat');
  });
});

describe('long waits and tool turn headers', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
  });

  it('says it is still waiting once a run has gone quiet for a while', () => {
    expect(liveRowText('Astra', false, undefined, true)).toBe('Still waiting for Astra…');
    expect(liveRowText('Astra', false, 'Bash', true)).toBe('Still running Bash…');
    expect(liveRowText('Astra', true, 'Bash', true)).toBe('Stopping…');
    const { rerender } = render(
      <ChatLayout {...props()} busy runFamiliarId="a" runStartedAt={Date.now() - 5_000} />,
    );
    expect(screen.getByText('Waiting for Astra…')).toBeInTheDocument();
    rerender(
      <ChatLayout
        {...props()}
        busy
        runFamiliarId="a"
        runStartedAt={Date.now() - LONG_WAIT_MS - 1_000}
      />,
    );
    expect(screen.getByText('Still waiting for Astra…')).toBeInTheDocument();
  });

  it("counts a tool turn's calls and failures in its header", () => {
    expect(toolTurnSummary([{ name: 'Bash', args: '' }])).toBe('1 call');
    expect(
      toolTurnSummary([
        { name: 'Bash', args: '' },
        { name: 'Read', args: '', isError: true },
        { name: 'Grep', args: '' },
      ]),
    ).toBe('3 calls · 1 failed');
    const tool = (id: string, name: string, isError = false) => ({
      id,
      role: 'tool',
      text: name,
      tool: { name, args: '', ...(isError ? { isError } : {}) },
    });
    render(
      <ChatLayout
        {...props()}
        messages={[tool('1', 'Bash'), tool('2', 'Read', true), tool('3', 'Grep')]}
      />,
    );
    expect(screen.getByText('Tool activity').parentElement).toHaveTextContent(
      'Tool activity3 calls · 1 failed',
    );
  });
});

describe('type to compose and message copy', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
  });

  it('moves a plain keystroke to the composer, and the letter with it', () => {
    const p = { ...props(), draft: 'hi ', onDraft: vi.fn() };
    render(<ChatLayout {...p} />);
    const composer = screen.getByRole('textbox', { name: 'Message Astra' });
    screen.getByRole('log', { name: 'Messages' }).focus();
    const first = new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true });
    window.dispatchEvent(first);
    expect(composer).toHaveFocus();
    expect(p.onDraft).toHaveBeenCalledWith('hi t');
    // The browser must not deliver the letter a second time.
    expect(first.defaultPrevented).toBe(true);
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: 'H', shiftKey: true });
    expect(composer).toHaveFocus();
    expect(p.onDraft).toHaveBeenLastCalledWith('hi H');
  });

  it('leaves chords, editable fields, menus and a disabled composer alone', () => {
    const { rerender } = render(<ChatLayout {...props()} />);
    const composer = screen.getByRole('textbox', { name: 'Message Astra' });
    const search = screen.getByRole('searchbox');
    search.focus();
    fireEvent.keyDown(window, { key: 'h' });
    expect(search).toHaveFocus();
    search.blur();
    fireEvent.keyDown(window, { key: 'h', metaKey: true });
    fireEvent.keyDown(window, { key: 'h', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'h', altKey: true });
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: ' ' });
    expect(composer).not.toHaveFocus();
    rerender(<ChatLayout {...props()} loading />);
    fireEvent.keyDown(window, { key: 'h' });
    expect(composer).not.toHaveFocus();
  });

  it('offers to copy your own messages', () => {
    render(
      <ChatLayout
        {...props()}
        messages={[
          { id: 'u', role: 'user', text: 'what I said' },
          { id: 'a1', role: 'assistant', text: 'a reply' },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy reply' })).toBeInTheDocument();
  });
});

describe('no familiars yet, and oversize drafts', () => {
  it('does not ask to select from an empty list', () => {
    expect(emptyThreadText(true, undefined, false)).toContain('No familiars are configured');
    expect(composerCopy(true, undefined, false).placeholder).toContain('Create a familiar');
    render(<ChatLayout {...layoutProps()} connected />);
    // The exact transcript sentence: the inspector's Overview opens the same way.
    expect(
      screen.getByText(
        'No familiars are configured in Coven yet. Reopen Chat to create one in setup, or create one in Coven and choose Check for familiars.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Select a familiar from the sidebar/)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Create a familiar to send a message.')).toBeInTheDocument();
  });

  it('warns before sending a message the host would refuse', () => {
    const base = {
      ...layoutProps(),
      connected: true,
      ready: true,
      familiars: [{ id: 'a', name: 'Astra' }],
      familiarId: 'a',
    };
    const { rerender } = render(<ChatLayout {...base} draft={'x'.repeat(PROMPT_LIMIT_BYTES)} />);
    expect(screen.queryByText(/Coven accepts up to 32,768/)).not.toBeInTheDocument();
    rerender(<ChatLayout {...base} draft={'x'.repeat(PROMPT_LIMIT_BYTES + 1)} />);
    // The first byte over reads as over, not as a rounded 32 KiB.
    expect(
      screen.getByText(/Message is 32,769 bytes; Coven accepts up to 32,768/),
    ).toBeInTheDocument();
    // Bytes, not characters: a two-byte letter counts twice.
    rerender(<ChatLayout {...base} draft={'é'.repeat(PROMPT_LIMIT_BYTES / 2 + 1)} />);
    expect(
      screen.getByText(/Message is 32,770 bytes; Coven accepts up to 32,768/),
    ).toBeInTheDocument();
  });
});

describe('inspector overview with no familiar', () => {
  const overviewCard = () =>
    within(screen.getByRole('complementary', { name: 'Familiar inspector' })).getByRole('region', {
      name: 'Overview',
    });

  it('says to connect while Coven is disconnected, whether or not familiars are listed', () => {
    expect(overviewEmptyText(false, false)).toBe(
      'Connect to your local Coven CLI, then choose Refresh local data to see your familiars.',
    );
    expect(overviewEmptyText(false, true)).toBe(overviewEmptyText(false, false));
    const { rerender } = render(<ChatLayout {...layoutProps()} />);
    expect(overviewCard()).toHaveTextContent(overviewEmptyText(false, false));
    expect(within(overviewCard()).queryByText(/Select a familiar/)).not.toBeInTheDocument();
    // A list left over from before Coven went away still can't be chosen from.
    rerender(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} />);
    expect(overviewCard()).toHaveTextContent(overviewEmptyText(false, true));
    expect(within(overviewCard()).queryByText(/Select a familiar/)).not.toBeInTheDocument();
    expect(
      within(overviewCard()).getByRole('button', { name: 'Refresh local data' }),
    ).toBeEnabled();
  });

  it('says to configure a familiar and refresh when Coven is connected with none', () => {
    expect(overviewEmptyText(true, false)).toBe(
      'No familiars are configured in Coven yet. Create one, then choose Refresh local data.',
    );
    render(<ChatLayout {...layoutProps()} connected />);
    expect(overviewCard()).toHaveTextContent(overviewEmptyText(true, false));
    expect(within(overviewCard()).queryByText(/Select a familiar/)).not.toBeInTheDocument();
    expect(
      within(overviewCard()).queryByText(/Connect to your local Coven CLI/),
    ).not.toBeInTheDocument();
    expect(
      within(overviewCard()).getByRole('button', { name: 'Refresh local data' }),
    ).toBeEnabled();
  });

  it('asks for a selection only when there is a familiar to select', () => {
    expect(overviewEmptyText(true, true)).toBe(
      'Select a familiar to chat with your local Coven CLI. Every message is sent on its behalf.',
    );
    render(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} connected />);
    expect(overviewCard()).toHaveTextContent(overviewEmptyText(true, true));
    expect(
      within(overviewCard()).queryByText(/No familiars are configured/),
    ).not.toBeInTheDocument();
  });

  it('names the same obstacle as the transcript in each state', () => {
    for (const connected of [true, false]) {
      for (const anyFamiliars of [true, false]) {
        const transcript = emptyThreadText(connected, undefined, anyFamiliars);
        const overview = overviewEmptyText(connected, anyFamiliars);
        for (const obstacle of [
          'Connect to your local Coven CLI',
          'Select a familiar',
          'No familiars are configured',
        ]) {
          expect(overview.includes(obstacle)).toBe(transcript.includes(obstacle));
        }
      }
    }
  });
});

describe('inspector missions with no familiar', () => {
  const missions = () => {
    const inspector = within(screen.getByRole('complementary', { name: 'Familiar inspector' }));
    fireEvent.click(inspector.getByRole('button', { name: 'Missions' }));
    return within(inspector.getByRole('region', { name: 'Missions' }));
  };

  it('says to connect while Coven is disconnected, whether or not familiars are listed', () => {
    expect(missionsEmptyText(false, false)).toBe(
      'Connect to your local Coven CLI, then choose Refresh local data to send a familiar a mission.',
    );
    expect(missionsEmptyText(false, true)).toBe(missionsEmptyText(false, false));
    const { unmount } = render(<ChatLayout {...layoutProps()} />);
    let panel = missions();
    expect(panel.getByText(missionsEmptyText(false, false))).toBeInTheDocument();
    expect(panel.queryByText(/Select a familiar/)).not.toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Refresh local data' })).toBeEnabled();
    unmount();
    render(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} />);
    panel = missions();
    expect(panel.getByText(missionsEmptyText(false, true))).toBeInTheDocument();
    expect(panel.queryByText(/Select a familiar/)).not.toBeInTheDocument();
  });

  it('says to configure a familiar and refresh when Coven is connected with none', () => {
    expect(missionsEmptyText(true, false)).toBe(
      'No familiars are configured in Coven yet. Create one, then choose Refresh local data to send it a mission.',
    );
    const props = { ...layoutProps(), connected: true };
    render(<ChatLayout {...props} />);
    const panel = missions();
    expect(panel.getByText(missionsEmptyText(true, false))).toBeInTheDocument();
    expect(panel.queryByText(/Select a familiar/)).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: 'Refresh local data' }));
    expect(props.onRefresh).toHaveBeenCalled();
  });

  it('asks for a selection only when there is a familiar to select', () => {
    expect(missionsEmptyText(true, true)).toBe('Select a familiar to send it a mission.');
    render(<ChatLayout {...layoutProps()} familiars={[{ id: 'f', name: 'Astra' }]} connected />);
    const panel = missions();
    expect(panel.getByText(missionsEmptyText(true, true))).toBeInTheDocument();
    // The familiar list is the control here, so there is nothing to refresh.
    expect(panel.queryByRole('button', { name: 'Refresh local data' })).not.toBeInTheDocument();
  });

  it('names the same obstacle as the Overview card in each state', () => {
    for (const connected of [true, false]) {
      for (const anyFamiliars of [true, false]) {
        const overview = overviewEmptyText(connected, anyFamiliars);
        const text = missionsEmptyText(connected, anyFamiliars);
        for (const obstacle of [
          'Connect to your local Coven CLI',
          'Select a familiar',
          'No familiars are configured',
        ]) {
          expect(text.includes(obstacle)).toBe(overview.includes(obstacle));
        }
      }
    }
  });
});

describe('actionable empty states', () => {
  it('offers to check for familiars where the copy says to refresh', () => {
    const p = { ...layoutProps(), connected: true, onRefresh: vi.fn() };
    render(<ChatLayout {...p} />);
    const buttons = screen.getAllByRole('button', { name: 'Check for familiars' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) fireEvent.click(button);
    expect(p.onRefresh).toHaveBeenCalledTimes(2);
  });

  it('offers to check again while disconnected, and holds still while loading', () => {
    const p = { ...layoutProps(), onRefresh: vi.fn() };
    const { rerender } = render(<ChatLayout {...p} />);
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(2);
    rerender(<ChatLayout {...p} loading />);
    for (const button of screen.getAllByRole('button', { name: 'Check again' })) {
      expect(button).toBeDisabled();
    }
  });

  it('offers nothing extra once familiars exist or a search is in play', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'a', name: 'Astra' }]}
        familiarId="a"
      />,
    );
    expect(screen.queryByRole('button', { name: /Check for familiars|Check again/ })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check for familiars' })).toBeNull();
  });
});

describe('partial history', () => {
  it('says so in a quiet line at the top, not in an alert', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        connected
        ready
        familiars={[{ id: 'a', name: 'Astra' }]}
        familiarId="a"
        partialHistory
        messages={[{ id: 'a1', role: 'assistant', text: 'the newest reply' }]}
      />,
    );
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Only the most recent part of this chat is shown here');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(note.compareDocumentPosition(screen.getByText('the newest reply'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
});

describe('reload after a failed read, and copying connection details', () => {
  it('offers Reload chat only when the host can read again, and not while loading', () => {
    const onReloadChat = vi.fn();
    const { rerender } = render(
      <ChatLayout {...layoutProps()} error="transcript locked" onReloadChat={onReloadChat} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload chat' }));
    expect(onReloadChat).toHaveBeenCalledOnce();
    rerender(
      <ChatLayout
        {...layoutProps()}
        error="transcript locked"
        onReloadChat={onReloadChat}
        loading
      />,
    );
    expect(screen.queryByRole('button', { name: 'Reload chat' })).toBeNull();
    rerender(<ChatLayout {...layoutProps()} error="something else" />);
    expect(screen.queryByRole('button', { name: 'Reload chat' })).toBeNull();
  });

  it('lets the setup details be copied', () => {
    render(<ChatLayout {...layoutProps()} status="Coven 0.7.0 · local sessions" />);
    expect(screen.getByRole('button', { name: 'Copy setup details' })).toBeInTheDocument();
  });
});

describe('stepping between familiars', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
      { id: 'c', name: 'Cass' },
    ],
    sessions: [
      { id: 's-a', familiarId: 'a', title: 'a', updatedAt: '2026-09-18T12:00:00Z' },
      { id: 's-b', familiarId: 'b', title: 'b', updatedAt: '2026-09-20T12:00:00Z' },
      { id: 's-c', familiarId: 'c', title: 'c', updatedAt: '2026-09-19T12:00:00Z' },
    ],
    onFamiliar: vi.fn(),
  });

  it('walks the list in its shown order and stops at the ends', () => {
    // Shown order by recency: Bram, Cass, Astra.
    const p = { ...props(), familiarId: 'c' };
    render(<ChatLayout {...p} />);
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
    expect(p.onFamiliar).toHaveBeenLastCalledWith('a');
    fireEvent.keyDown(window, { key: '[', code: 'BracketLeft', ctrlKey: true });
    expect(p.onFamiliar).toHaveBeenLastCalledWith('b');
    p.onFamiliar.mockClear();
    const first = { ...props(), familiarId: 'b' };
    render(<ChatLayout {...first} />);
    fireEvent.keyDown(window, { key: '[', code: 'BracketLeft', metaKey: true });
    expect(first.onFamiliar).not.toHaveBeenCalled();
  });

  it('respects the filter, needs a modifier, and stays quiet during lifecycle work', () => {
    const p = { ...props(), familiarId: 'b' };
    const { rerender } = render(<ChatLayout {...p} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'a' } });
    // Matches: Cass and Astra (both contain "a"); Bram is out, so the step starts from the top.
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
    expect(p.onFamiliar).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight' });
    fireEvent.keyDown(window, { key: '}', code: 'BracketRight', metaKey: true, shiftKey: true });
    expect(p.onFamiliar).toHaveBeenCalledTimes(1);
    rerender(<ChatLayout {...p} lifecycleBusy />);
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
    expect(p.onFamiliar).toHaveBeenCalledTimes(1);
  });

  it('stays quiet while a menu owns the keyboard', () => {
    const p = { ...props(), familiarId: 'b' };
    render(<ChatLayout {...p} />);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);
    try {
      fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
      fireEvent.keyDown(window, { key: 'k', code: 'KeyK', metaKey: true });
      expect(p.onFamiliar).not.toHaveBeenCalled();
      expect(screen.getByRole('searchbox')).not.toHaveFocus();
    } finally {
      menu.remove();
    }
    fireEvent.keyDown(window, { key: ']', code: 'BracketRight', metaKey: true });
    expect(p.onFamiliar).toHaveBeenCalledWith('c');
  });
});

describe('window title', () => {
  it('names the window after the shown familiar and counts finished runs', () => {
    const onWindowTitle = vi.fn();
    const base = {
      ...layoutProps(),
      connected: true,
      ready: true,
      familiars: [
        { id: 'a', name: 'Astra' },
        { id: 'b', name: 'Bram' },
      ],
      onWindowTitle,
    };
    const { rerender } = render(<ChatLayout {...base} />);
    expect(onWindowTitle).toHaveBeenLastCalledWith('Coven Chat');
    rerender(<ChatLayout {...base} familiarId="a" />);
    expect(onWindowTitle).toHaveBeenLastCalledWith('Astra — Coven Chat');
    rerender(<ChatLayout {...base} familiarId="a" finished={{ b: 'reply' }} />);
    expect(onWindowTitle).toHaveBeenLastCalledWith('(1) Astra — Coven Chat');
    const calls = onWindowTitle.mock.calls.length;
    rerender(<ChatLayout {...base} familiarId="a" finished={{ b: 'reply' }} draft="typing" />);
    expect(onWindowTitle).toHaveBeenCalledTimes(calls);
  });
});

describe('dropping files onto the thread', () => {
  const file = new File(['abc'], 'notes.md', { type: 'text/markdown' });
  const transfer = (files: File[]) => ({ files, types: ['Files'], dropEffect: 'none' });
  const base = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
    onAttach: vi.fn(),
  });

  it('attaches dropped files and says what a drop will do while dragging', () => {
    const p = base();
    const { container } = render(<ChatLayout {...p} />);
    const thread = container.querySelector('main.fr-thread') as HTMLElement;
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    expect(screen.getByText('Drop text or code files to attach them')).toBeInTheDocument();
    fireEvent.drop(thread, { dataTransfer: transfer([file]) });
    expect(p.onAttach).toHaveBeenCalledWith([file]);
    expect(screen.queryByText('Drop text or code files to attach them')).toBeNull();
  });

  it('forwards a drop during a reply so the controller can explain why it is blocked', () => {
    const p = base();
    const { container } = render(<ChatLayout {...p} busy />);
    const thread = container.querySelector('main.fr-thread') as HTMLElement;
    const dataTransfer = transfer([file]);
    fireEvent.dragOver(thread, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe('copy');
    fireEvent.drop(thread, { dataTransfer });
    expect(p.onAttach).toHaveBeenCalledWith([file]);
  });

  it('refuses a drop while the composer cannot take files, and ignores drags without files', () => {
    const p = base();
    const { container, rerender } = render(<ChatLayout {...p} loading />);
    const thread = container.querySelector('main.fr-thread') as HTMLElement;
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    expect(
      screen.getByText('Files can be attached once the composer is ready'),
    ).toBeInTheDocument();
    const dataTransfer = transfer([file]);
    fireEvent.dragOver(thread, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe('none');
    fireEvent.drop(thread, { dataTransfer });
    expect(p.onAttach).not.toHaveBeenCalled();
    rerender(<ChatLayout {...p} />);
    fireEvent.dragEnter(thread, { dataTransfer: { files: [], types: ['text/plain'] } });
    expect(screen.queryByText(/Drop text or code files/)).toBeNull();
  });

  it.each(['drop', 'dragend', 'blur'])('clears pending drag depth on window %s', (type) => {
    const p = base();
    const { container } = render(<ChatLayout {...p} />);
    const thread = container.querySelector('main.fr-thread') as HTMLElement;
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    fireEvent(window, new Event(type));
    expect(thread).not.toHaveAttribute('data-dragging');
    expect(p.onAttach).not.toHaveBeenCalled();
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    fireEvent.drop(thread, { dataTransfer: transfer([file]) });
    expect(p.onAttach).toHaveBeenCalledExactlyOnceWith([file]);
  });

  it('keeps the prompt between nested elements when the drag no longer reports types', () => {
    const { container } = render(<ChatLayout {...base()} />);
    const thread = container.querySelector('main.fr-thread') as HTMLElement;
    const child = thread.querySelector('header') as HTMLElement;
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    fireEvent.dragEnter(child, { dataTransfer: transfer([file]) });
    fireEvent.dragLeave(thread, { dataTransfer: { types: [] } });
    expect(thread).toHaveAttribute('data-dragging', 'true');
    fireEvent.dragLeave(child, { dataTransfer: { types: [] } });
    expect(thread).not.toHaveAttribute('data-dragging');
  });

  it('clears the prompt when the element under the drag was removed before it left', () => {
    const { container } = render(<ChatLayout {...base()} />);
    const thread = container.querySelector('main.fr-thread') as HTMLElement;
    const gone = thread.appendChild(document.createElement('div'));
    fireEvent.dragEnter(gone, { dataTransfer: transfer([file]) });
    gone.remove();
    fireEvent.dragEnter(thread, { dataTransfer: transfer([file]) });
    fireEvent.dragLeave(thread, { dataTransfer: transfer([file]) });
    expect(thread).not.toHaveAttribute('data-dragging');
  });

  it('keeps a stray file drop from navigating the window', () => {
    render(<ChatLayout {...base()} />);
    const stray = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(stray, 'dataTransfer', { value: { types: ['Files'] } });
    window.dispatchEvent(stray);
    expect(stray.defaultPrevented).toBe(true);
  });
});

describe('transcript memoisation', () => {
  const message = (extra: Record<string, unknown> = {}) => ({
    kind: 'message' as const,
    message: { id: 'm', role: 'assistant', text: 'hello', ...extra },
  });
  const tools = (rows: Record<string, unknown>[]) => ({
    kind: 'tools' as const,
    id: 't',
    rows: rows.map((row) => ({ name: 'Bash', args: 'ls', ...row })),
  });

  it('treats a re-projected but identical block as unchanged', () => {
    expect(sameBlock(message(), message())).toBe(true);
    expect(sameBlock(tools([{ result: 'ok' }]), tools([{ result: 'ok' }]))).toBe(true);
    expect(
      sameBlock(
        message({ role: 'user', attachments: [{ name: 'a.txt', size: 3 }] }),
        message({ role: 'user', attachments: [{ name: 'a.txt', size: 3 }] }),
      ),
    ).toBe(true);
  });

  it('sees every change a block renders, so nothing goes stale', () => {
    expect(sameBlock(message(), message({ text: 'hello there' }))).toBe(false);
    expect(sameBlock(message(), message({ role: 'user' }))).toBe(false);
    expect(sameBlock(message(), message({ id: 'n' }))).toBe(false);
    expect(sameBlock(message(), message({ attachments: [{ name: 'a.txt', size: 3 }] }))).toBe(
      false,
    );
    expect(
      sameBlock(
        message({ attachments: [{ name: 'a.txt', size: 3 }] }),
        message({ attachments: [{ name: 'a.txt', size: 4 }] }),
      ),
    ).toBe(false);
    for (const change of [
      { name: 'Read' },
      { args: 'pwd' },
      { raw: '{}' },
      { result: 'ok' },
      { isError: true },
      { running: true },
    ]) {
      expect(sameBlock(tools([{}]), tools([change]))).toBe(false);
    }
    expect(sameBlock(tools([{}]), tools([{}, {}]))).toBe(false);
    expect(sameBlock(tools([{}]), message())).toBe(false);
  });

  it('still shows a streamed reply growing and a tool finishing', () => {
    const base = {
      ...layoutProps(),
      connected: true,
      ready: true,
      familiars: [{ id: 'a', name: 'Astra' }],
      familiarId: 'a',
    };
    const { rerender } = render(
      <ChatLayout
        {...base}
        busy
        runFamiliarId="a"
        messages={[
          { id: 't', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'ls' } },
          { id: 'a1', role: 'assistant', text: 'Hel' },
        ]}
      />,
    );
    expect(screen.getByText('Hel')).toBeInTheDocument();
    rerender(
      <ChatLayout
        {...base}
        messages={[
          {
            id: 't',
            role: 'tool',
            text: 'Bash',
            tool: { name: 'Bash', args: 'ls', result: 'ok', isError: true },
          },
          { id: 'a1', role: 'assistant', text: 'Hello there' },
        ]}
      />,
    );
    expect(screen.getByText('Hello there')).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('listitem')).toHaveAttribute(
      'data-error',
      'true',
    );
  });
});

describe('find in the conversation', () => {
  const messages = [
    { id: 'u1', role: 'user', text: 'Why does the Lint job fail?' },
    {
      id: 't1',
      role: 'tool',
      text: 'Bash',
      tool: { name: 'Bash', args: 'pnpm lint', result: 'error: 3 problems' },
    },
    { id: 'a1', role: 'assistant', text: 'The lint step fails because biome.json moved.' },
    { id: 'u2', role: 'user', text: 'Thanks.' },
  ];
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
    sessionId: 's',
    messages,
  });

  it('does not scroll back to the same message when the reply grows', async () => {
    const view = render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    const row = view.container.querySelector<HTMLElement>('[data-block-id="u1"]');
    if (!row) throw new Error('Missing transcript row');
    row.scrollIntoView = vi.fn();
    view.rerender(
      <ChatLayout
        {...props()}
        messages={[...messages, { id: 'a2', role: 'assistant', text: 'More lint output' }]}
      />,
    );
    expect(row).toHaveAttribute('data-find-hit', 'true');
    expect(row.scrollIntoView).not.toHaveBeenCalled();
  });

  it('tracks a stepped result when earlier matches arrive', async () => {
    const view = render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    fireEvent.keyDown(find, { key: 'Enter' });
    view.rerender(
      <ChatLayout
        {...props()}
        messages={[{ id: 'older', role: 'user', text: 'lint' }, ...messages]}
      />,
    );
    expect(view.container.querySelector('[data-find-id="t1"]')).toHaveAttribute(
      'data-find-hit',
      'true',
    );
    expect(view.container.querySelector('.coven-find-count')).toHaveTextContent('3 of 4');
  });

  it('matches equivalent Unicode forms in the transcript, tool output and familiar filter', () => {
    const blocks = [
      { kind: 'message' as const, message: { id: 'x', role: 'user' as const, text: 'café' } },
      { kind: 'tools' as const, id: 'y', rows: [{ name: 'List', args: '', result: 'CAFÉ' }] },
    ];
    expect(findMatches(blocks, 'café').map((hit) => hit.id)).toEqual(['x', 'y#0']);
    expect(findMatches(blocks, 'café').map((hit) => hit.id)).toEqual(['x', 'y#0']);
    expect(matchesFamiliar({ id: 'a', name: 'José' }, 'José')).toBe(true);
  });

  it('keeps the find bar when Escape only cancels a composition in the composer', async () => {
    render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    const composer = screen.getByRole('textbox', { name: /^Message / });
    act(() => composer.focus());
    // WebKit ends the composition first, then sends the key with only its legacy code.
    fireEvent.keyDown(composer, { key: 'Escape', keyCode: 229 });
    expect(find).toBeInTheDocument();
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(find).not.toBeInTheDocument();
  });

  it('leaves composition and modified Enter with the find field', async () => {
    const view = render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    for (const signal of [
      { isComposing: true },
      { keyCode: 229 },
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
    ]) {
      fireEvent.keyDown(find, { key: 'Enter', ...signal });
      expect(view.container.querySelector('.coven-find-count')).toHaveTextContent('1 of 3');
      fireEvent.keyDown(find, { key: 'Escape', ...signal });
      expect(find).toBeInTheDocument();
    }
  });

  it('keeps a call marked and in view when the next call folds them into one group', async () => {
    const call = (id: string, args: string) => ({
      id,
      role: 'tool',
      text: 'Bash',
      tool: { name: 'Bash', args },
    });
    const one = [call('1', 'pnpm lint')];
    const view = render(<ChatLayout {...props()} messages={one} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    view.rerender(<ChatLayout {...props()} messages={[...one, call('2', 'ls')]} />);
    const row = view.container.querySelector('[data-find-id="1"]');
    expect(row).toHaveAttribute('data-find-hit', 'true');
    expect(row?.closest('[hidden]')).toBeNull();
  });

  it('keeps the selected message when earlier turns renumber every row', async () => {
    // Row ids are positions in the event list (events.ts), so earlier turns shift them all.
    const rows = (...texts: string[]) =>
      texts.map((text, id) => ({ id: String(id), role: 'user', text }));
    const all = { ...props(), partialHistory: true, onLoadEarlier: vi.fn() };
    const near = rows('lint one', 'lint two');
    const far = rows('lint older', 'lint oldish', 'lint one', 'lint two');
    const view = render(<ChatLayout {...all} messages={near} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    fireEvent.keyDown(find, { key: 'Enter' });
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Load earlier turns' }));
      view.rerender(<ChatLayout {...all} messages={near} loading />);
      view.rerender(<ChatLayout {...all} messages={far} loading />);
      view.rerender(<ChatLayout {...all} messages={far} />);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
    expect(view.container.querySelectorAll('[data-find-hit]')).toHaveLength(1);
    expect(view.container.querySelector('[data-find-hit]')).toHaveTextContent('lint two');
    expect(view.container.querySelector('.coven-find-count')).toHaveTextContent('4 of 4');
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('brings a lone match back into view when the reader asks for it again', async () => {
    const view = render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'thanks' } });
    const row = view.container.querySelector<HTMLElement>('[data-block-id="u2"]');
    if (!row) throw new Error('Missing transcript row');
    row.scrollIntoView = vi.fn();
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(row.scrollIntoView).toHaveBeenCalledOnce();
  });

  it('matches message text and tool calls, case-insensitively, oldest first', () => {
    const blocks = [
      { kind: 'message' as const, message: messages[0] as (typeof messages)[0] },
      {
        kind: 'tools' as const,
        id: 't1',
        rows: [{ name: 'Bash', args: 'pnpm lint', result: 'error: 3 problems' }],
      },
      { kind: 'message' as const, message: messages[2] as (typeof messages)[0] },
    ];
    const ids = (query: string) => findMatches(blocks, query).map((hit) => hit.id);
    expect(ids('LINT')).toEqual(['u1', 't1#0', 'a1']);
    expect(ids('problems')).toEqual(['t1#0']);
    expect(ids('  ')).toEqual([]);
    // Two calls grouped into one entry are two hits, each addressable.
    const grouped = [
      {
        kind: 'tools' as const,
        id: 't1',
        rows: [
          { id: 't1', name: 'Bash', args: 'pnpm lint' },
          { id: 't2', name: 'Bash', args: 'pnpm lint --fix' },
        ],
      },
    ];
    expect(findMatches(grouped, 'lint')).toEqual([
      { id: 't1', group: 't1' },
      { id: 't2', group: 't1' },
    ]);
  });

  it('opens with Cmd/Ctrl+F, counts matches, steps through them and closes with Escape', async () => {
    const { container } = render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    const count = container.querySelector('.coven-find-count');
    expect(count).toHaveTextContent('1 of 3');
    expect(container.querySelector('[data-block-id="u1"]')).toHaveAttribute(
      'data-find-hit',
      'true',
    );
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(count).toHaveTextContent('2 of 3');
    expect(container.querySelector('[data-block-id="u1"]')).not.toHaveAttribute('data-find-hit');
    expect(container.querySelector('[data-find-id="t1"]')).toHaveAttribute('data-find-hit', 'true');
    fireEvent.keyDown(find, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(find, { key: 'Enter', shiftKey: true });
    expect(count).toHaveTextContent('3 of 3');
    fireEvent.change(find, { target: { value: 'nothing like this' } });
    expect(count).toHaveTextContent('No matches');
    expect(screen.getByRole('button', { name: 'Next match' })).toBeDisabled();
    fireEvent.keyDown(find, { key: 'Escape' });
    expect(screen.queryByRole('searchbox', { name: 'Find in conversation' })).toBeNull();
    expect(container.querySelector('[data-find-hit]')).toBeNull();
    expect(screen.getByRole('log', { name: 'Messages' })).toHaveFocus();
  });

  it('steps to each of two matching calls grouped in one entry', async () => {
    const { container } = render(
      <ChatLayout
        {...props()}
        messages={[
          { id: 'c1', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'pnpm lint' } },
          { id: 'c2', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'pnpm lint --fix' } },
        ]}
      />,
    );
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', metaKey: true });
    const find = await screen.findByRole('searchbox', { name: 'Find in conversation' });
    fireEvent.change(find, { target: { value: 'lint' } });
    expect(container.querySelector('.coven-find-count')).toHaveTextContent('1 of 2');
    expect(container.querySelector('[data-find-id="c1"]')).toHaveAttribute('data-find-hit', 'true');
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(container.querySelector('.coven-find-count')).toHaveTextContent('2 of 2');
    expect(container.querySelector('[data-find-id="c2"]')).toHaveAttribute('data-find-hit', 'true');
    expect(container.querySelector('[data-find-id="c1"]')).not.toHaveAttribute('data-find-hit');
  });

  it('closes when the chat changes', async () => {
    const { rerender } = render(<ChatLayout {...props()} />);
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF', ctrlKey: true });
    await screen.findByRole('searchbox', { name: 'Find in conversation' });
    rerender(<ChatLayout {...props()} sessionId="other" />);
    expect(screen.queryByRole('searchbox', { name: 'Find in conversation' })).toBeNull();
  });
});

describe('loading earlier turns', () => {
  const base = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [{ id: 'a', name: 'Astra' }],
    familiarId: 'a',
    partialHistory: true,
    messages: [{ id: 'a1', role: 'assistant', text: 'the newest reply' }],
  });

  it('does not send readers to the CLI while earlier turns are temporarily unavailable', () => {
    const view = render(<ChatLayout {...base()} loading />);
    expect(screen.getByRole('note')).not.toHaveTextContent('Coven CLI');
    view.rerender(<ChatLayout {...base()} busy />);
    expect(screen.getByRole('note')).not.toHaveTextContent('Coven CLI');
  });

  it('offers to load earlier turns, and names the CLI once none can be loaded', () => {
    const onLoadEarlier = vi.fn();
    const { rerender } = render(<ChatLayout {...base()} onLoadEarlier={onLoadEarlier} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier turns' }));
    expect(onLoadEarlier).toHaveBeenCalledOnce();
    expect(screen.getByRole('note')).not.toHaveTextContent('Coven CLI');
    rerender(<ChatLayout {...base()} />);
    expect(screen.queryByRole('button', { name: 'Load earlier turns' })).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Use the Coven CLI to read the full history.',
    );
  });
});

describe('the Screen tab', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Birch' },
    ],
  });
  const tabs = () => within(screen.getByRole('group', { name: 'Familiar details' }));

  it('leaves the header with settings only', () => {
    const { container } = render(<ChatLayout {...props()} familiarId="a" />);
    const header = container.querySelector('.fr-thread-header') as HTMLElement;
    for (const name of ['Refresh Coven', 'Show screen', 'Hide screen'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(
      within(header)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(["Open Astra's familiar card", 'Open settings']);
  });

  it('comes after Overview, Recall, Activity, Handoffs and Missions and shows the viewer', () => {
    render(<ChatLayout {...props()} familiarId="a" />);
    expect(
      tabs()
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Overview', 'Recall', 'Activity', 'Handoffs', 'Missions', 'Screen']);
    expect(document.getElementById('coven-screen-viewer')).toBeNull();
    fireEvent.click(tabs().getByRole('button', { name: 'Screen' }));
    expect(tabs().getByRole('button', { name: 'Screen' })).toHaveAttribute('aria-pressed', 'true');
    const panel = screen.getByRole('region', { name: 'Screen' });
    const viewer = document.getElementById('coven-screen-viewer');
    expect(viewer).not.toBeNull();
    expect(panel).toContainElement(viewer);
    expect(viewer).toBeVisible();
    expect(within(panel).getByRole('region', { name: 'Screen viewer' })).toBeVisible();
  });

  it('keeps the same viewer while another tab shows, so the connection is kept', () => {
    render(<ChatLayout {...props()} familiarId="a" />);
    fireEvent.click(tabs().getByRole('button', { name: 'Screen' }));
    const viewer = document.getElementById('coven-screen-viewer');
    fireEvent.click(tabs().getByRole('button', { name: 'Overview' }));
    expect(document.getElementById('coven-screen-viewer')).toBe(viewer);
    expect(viewer).not.toBeVisible();
    expect(screen.queryByRole('region', { name: 'Screen viewer' })).toBeNull();
    fireEvent.click(tabs().getByRole('button', { name: 'Activity' }));
    expect(document.getElementById('coven-screen-viewer')).toBe(viewer);
    fireEvent.click(tabs().getByRole('button', { name: 'Screen' }));
    expect(document.getElementById('coven-screen-viewer')).toBe(viewer);
    expect(viewer).toBeVisible();
  });

  it('unmounts the viewer when the familiar changes', () => {
    const view = render(<ChatLayout {...props()} familiarId="a" />);
    fireEvent.click(tabs().getByRole('button', { name: 'Screen' }));
    const shown = document.getElementById('coven-screen-viewer')?.firstElementChild;
    view.rerender(<ChatLayout {...props()} familiarId="b" />);
    expect(shown?.isConnected).toBe(false);
    // Still on the Screen tab: Birch gets a fresh viewer of its own.
    expect(document.getElementById('coven-screen-viewer')).toBeVisible();

    fireEvent.click(tabs().getByRole('button', { name: 'Overview' }));
    const hidden = document.getElementById('coven-screen-viewer');
    expect(hidden).not.toBeNull();
    view.rerender(<ChatLayout {...props()} familiarId="a" />);
    expect(hidden?.isConnected).toBe(false);
    expect(document.getElementById('coven-screen-viewer')).toBeNull();
  });

  it('returns to Overview when the viewer is closed', () => {
    render(<ChatLayout {...props()} familiarId="a" />);
    fireEvent.click(tabs().getByRole('button', { name: 'Screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close screen' }));
    expect(document.getElementById('coven-screen-viewer')).toBeNull();
    expect(tabs().getByRole('button', { name: 'Overview' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(tabs().getByRole('button', { name: 'Overview' })).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Overview' })).toBeVisible();
  });
});

describe('settings entry points', () => {
  it('draw the sliders icon, not a cog', () => {
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    const open = screen.getByRole('button', { name: 'Open settings' });
    expect(open.querySelector('[data-icon="sliders-horizontal"]')).not.toBeNull();
    expect(container.querySelector('[data-icon="gear-six"]')).toBeNull();
  });
});

describe('settings', () => {
  afterEach(() => localStorage.clear());

  it('edits finite model rounds and preserves the chosen allowance for the next window', () => {
    const view = render(<ChatLayout {...layoutProps()} />);
    const model = openSettingsAt('Model');
    const rounds = within(model).getByRole('textbox', { name: 'Model rounds' });
    expect(rounds).toHaveValue('50');
    fireEvent.change(rounds, { target: { value: '0' } });
    expect(rounds).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(rounds, { target: { value: '12' } });
    expect(rounds).not.toHaveAttribute('aria-invalid');
    view.unmount();
    render(<ChatLayout {...layoutProps()} />);
    expect(
      within(openSettingsAt('Model')).getByRole('textbox', { name: 'Model rounds' }),
    ).toHaveValue('12');
  });

  it('opens with Cmd/Ctrl+, and lists the rail shortcuts', () => {
    render(<ChatLayout {...layoutProps()} />);
    fireEvent.keyDown(window, { key: ',', code: 'Comma', metaKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Shortcuts' }));
    const shortcuts = within(dialog).getByRole('region', { name: 'Shortcuts' });
    expect(shortcuts).toHaveTextContent('Show or hide the familiars sidebar');
    expect(shortcuts).toHaveTextContent('Show or hide the details panel');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  });

  it('applies a text size at once and keeps it for the next window', () => {
    const { container, unmount } = render(<ChatLayout {...layoutProps()} />);
    const general = openSettingsAt('General');
    fireEvent.click(within(general).getByRole('radio', { name: /Larger/ }));
    const shell = container.querySelector<HTMLElement>('.coven-chat');
    expect(shell?.style.getPropertyValue('--coven-text-scale')).toBe('1.22');
    unmount();
    const next = render(<ChatLayout {...layoutProps()} />);
    expect(
      next.container
        .querySelector<HTMLElement>('.coven-chat')
        ?.style.getPropertyValue('--coven-text-scale'),
    ).toBe('1.22');
  });

  it('turns tool grouping off so every call is its own row', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra' }]}
        familiarId="f"
        messages={[
          { id: '1', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: 'ls' } },
          { id: '2', role: 'tool', text: 'Read', tool: { name: 'Read', args: 'a.ts' } },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: /Ran 1 command and read 1 file/ })).toBeVisible();
    const general = openSettingsAt('General');
    fireEvent.click(within(general).getByRole('checkbox', { name: 'Group tool calls' }));
    expect(screen.queryByRole('button', { name: /Ran 1 command/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Read tool arguments: Read' })).toBeVisible();
  });

  it('leaves storage untouched until a preference changes', () => {
    render(<ChatLayout {...layoutProps()} />);
    expect(localStorage.getItem('opencoven.chat.preferences.v1')).toBeNull();
  });
});

it('places saved continuation after the partial reply so it remains at the end of the thread', () => {
  render(
    <ChatLayout
      {...layoutProps()}
      ready
      connected
      messages={[{ id: 'partial', role: 'assistant', text: 'Last partial output' }]}
      budget={{
        limit: 10,
        consumed: 10,
        source: 'explicit',
        unfinished: true,
        canContinue: true,
        sessionId: 's',
      }}
      onContinue={vi.fn()}
    />,
  );
  const partial = screen.getByText('Last partial output');
  const button = screen.getByRole('button', { name: 'Continue saved work' });
  expect(partial.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

describe('external link review in the transcript', () => {
  const props = () => ({
    ...layoutProps(),
    connected: true,
    ready: true,
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
    ],
  });
  // Message ids are event positions, so two chats both have a message "1".
  const reply = (text: string): ChatMessage[] => [{ id: '1', role: 'assistant', text }];
  const review = () => screen.queryByRole('dialog', { name: 'Open this link?' });

  it('closes when another familiar is shown, even where message ids repeat', () => {
    const { rerender } = render(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessionId="s-a"
        messages={reply('[docs](https://a.example/)')}
      />,
    );
    fireEvent.click(screen.getByRole('link', { name: 'docs' }));
    expect(review()).toHaveTextContent('a.example');
    rerender(
      <ChatLayout
        {...props()}
        familiarId="b"
        sessionId="s-b"
        messages={reply('[docs](https://b.example/)')}
      />,
    );
    expect(review()).toBeNull();
    expect(screen.getByRole('log', { name: 'Messages' })).toHaveFocus();
  });

  it('closes when the chat changes for the same familiar', () => {
    const { rerender } = render(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessionId="s-1"
        messages={reply('[docs](https://a.example/)')}
      />,
    );
    fireEvent.click(screen.getByRole('link', { name: 'docs' }));
    rerender(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessionId="s-2"
        messages={reply('[docs](https://a.example/)')}
      />,
    );
    expect(review()).toBeNull();
  });

  it('closes when its message leaves the transcript and keeps focus in the conversation', () => {
    const { rerender } = render(
      <ChatLayout
        {...props()}
        familiarId="a"
        sessionId="s-a"
        messages={reply('[docs](https://a.example/)')}
      />,
    );
    fireEvent.click(screen.getByRole('link', { name: 'docs' }));
    rerender(<ChatLayout {...props()} familiarId="a" sessionId="s-a" messages={[]} />);
    expect(review()).toBeNull();
    expect(screen.getByRole('log', { name: 'Messages' })).toHaveFocus();
  });
});

describe('inspector resizing', () => {
  const KEY = 'opencoven.chat.preferences.v1';
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  function inspectorWidth(container: HTMLElement) {
    return container
      .querySelector<HTMLElement>('.coven-chat')
      ?.style.getPropertyValue('--coven-inspector-w');
  }

  function handle() {
    return screen.getByRole('separator', { name: 'Resize inspector' });
  }

  function stored() {
    const raw = localStorage.getItem(KEY);
    return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>);
  }

  /** jsdom has no pointer capture; the handle must still ask for it. */
  function capturable(element: HTMLElement) {
    const capture = { set: vi.fn(), release: vi.fn() };
    Object.assign(element, {
      setPointerCapture: capture.set,
      releasePointerCapture: capture.release,
      hasPointerCapture: () => true,
    });
    return capture;
  }

  function mockViewport(maxWidth: number) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => {
        const limit = Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Number.NaN);
        return {
          matches: Number.isFinite(limit) && maxWidth <= limit,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        } as unknown as MediaQueryList;
      },
    });
    return () => Reflect.deleteProperty(window, 'matchMedia');
  }

  /** A measurable shell: the test reports the width the observer would. */
  function measurable() {
    let report: ((width: number) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: (entries: { contentRect: { width: number } }[]) => void) {}
        observe(target: Element) {
          // The message list has a watcher of its own.
          if (target.closest('[role="log"]')) return;
          report = (width: number) => this.callback([{ contentRect: { width } }]);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    return (width: number) => {
      if (!report) throw new Error('The shell is not being measured.');
      act(() => report?.(width));
    };
  }

  it('offers a separator with its value state only while the inspector is inline', () => {
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    const separator = handle();
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    expect(separator).toHaveAttribute('aria-controls', 'coven-familiar-inspector');
    expect(separator).toHaveAttribute('aria-valuenow', '360');
    expect(separator).toHaveAttribute('aria-valuemin', '280');
    expect(separator).toHaveAttribute('aria-valuemax', '600');
    // VoiceOver reads a focused splitter's name and role but not its number,
    // and on a change says a percentage of the range (#545). The value text
    // gives the width in the unit Settings shows.
    expect(separator).toHaveAttribute('aria-valuetext', '360 pixels');
    // Orca speaks a focused splitter's role and name but not its value or value
    // text; it does speak a description (#545).
    expect(separator).toHaveAccessibleDescription(
      '360 pixels wide. Arrow keys resize it, Home and End reach the limits.',
    );
    expect(separator).toHaveAttribute('tabindex', '0');
    expect(inspectorWidth(container)).toBe('360px');
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
    expect(screen.queryByRole('separator', { name: 'Resize inspector' })).toBeNull();
    // Closed on the wide tier, the panel keeps no track; the header opens it.
    expect(inspectorWidth(container)).toBe('0px');
    fireEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
    expect(handle()).toHaveAttribute('aria-valuenow', '360');
  });

  it('gives the width once, in the value text or the description the reader speaks (#579)', () => {
    // On v0.0.9 VoiceOver read "vertical splitter 360 pixels Resize inspector
    // 360 pixels wide…": it speaks the value text and the description. NVDA
    // does too. Orca speaks the name and the description only (#545).
    const keys = 'Arrow keys resize it, Home and End reach the limits.';
    const lanes = [
      { platform: 'MacIntel', reader: 'VoiceOver', speaksValue: true },
      { platform: 'Win32', reader: 'NVDA', speaksValue: true },
      { platform: 'Linux x86_64', reader: 'Orca', speaksValue: false },
    ];
    for (const { platform, reader, speaksValue } of lanes) {
      Object.defineProperty(navigator, 'platform', { configurable: true, get: () => platform });
      try {
        const { unmount } = render(<ChatLayout {...layoutProps()} ready />);
        const separator = handle();
        if (!speaksValue) {
          const target = document.getElementById(separator.getAttribute('aria-describedby') ?? '');
          expect(target).not.toHaveAttribute('hidden');
          expect(target).toHaveClass('coven-sr-only');
        }
        const heard = () => {
          const id = separator.getAttribute('aria-describedby') ?? '';
          const description = document.getElementById(id)?.textContent ?? '';
          const value = speaksValue ? (separator.getAttribute('aria-valuetext') ?? '') : '';
          return `${value} Resize inspector ${description}`;
        };
        for (const width of [360, 376]) {
          if (width === 376) fireEvent.keyDown(separator, { key: 'ArrowRight' });
          expect({
            reader,
            times: heard().match(new RegExp(`\\b${width}\\b`, 'g'))?.length,
          }).toEqual({ reader, times: 1 });
          expect(separator).toHaveAttribute('aria-valuetext', `${width} pixels`);
          expect(separator).toHaveAccessibleDescription(
            speaksValue ? keys : `${width} pixels wide. ${keys}`,
          );
        }
        unmount();
      } finally {
        Reflect.deleteProperty(navigator, 'platform');
        localStorage.clear();
      }
    }
  });

  it('offers no separator in the medium and compact drawers', () => {
    for (const width of [900, 390]) {
      const restore = mockViewport(width);
      try {
        const { container, unmount } = render(<ChatLayout {...layoutProps()} ready />);
        fireEvent.click(screen.getByRole('button', { name: 'Show inspector' }));
        expect(container.querySelector('.coven-chat')).toHaveAttribute('data-inspector', 'open');
        expect(screen.queryByRole('separator', { name: 'Resize inspector' })).toBeNull();
        // A drawer keeps no track; only the compact tier reserves its tab.
        expect(inspectorWidth(container)).toBe(width === 390 ? 'var(--coven-rail-tab-w)' : '0px');
        unmount();
      } finally {
        restore();
      }
    }
  });

  it('steps 16px by arrow, jumps with Home and End, saves the number, and keeps it for the next window', () => {
    const { container, unmount } = render(<ChatLayout {...layoutProps()} ready />);
    const separator = handle();
    separator.focus();
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(inspectorWidth(container)).toBe('376px');
    expect(separator).toHaveAttribute('aria-valuenow', '376');
    expect(separator).toHaveAttribute('aria-valuetext', '376 pixels');
    expect(separator).toHaveAccessibleDescription(/^376 pixels wide\./);
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expect(inspectorWidth(container)).toBe('344px');
    fireEvent.keyDown(separator, { key: 'End' });
    expect(inspectorWidth(container)).toBe('600px');
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(inspectorWidth(container)).toBe('600px');
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(inspectorWidth(container)).toBe('280px');
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    expect(inspectorWidth(container)).toBe('280px');
    expect(separator).toHaveFocus();
    expect(stored()).toEqual({
      maxTurns: 50,
      textSize: 'default',
      groupTools: true,
      inspectorWidth: 280,
      sidebarPinned: false,
      harness: 'coven-code',
      model: '',
      think: false,
      speed: 'default',
    });
    unmount();
    const next = render(<ChatLayout {...layoutProps()} ready />);
    expect(inspectorWidth(next.container)).toBe('280px');
  });

  it('drags under pointer capture and settles on release, cancel or lost capture', () => {
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    const shell = container.querySelector('.coven-chat');
    const separator = handle();
    const capture = capturable(separator);
    fireEvent.pointerDown(separator, { pointerId: 7, button: 0, clientX: 1000 });
    expect(capture.set).toHaveBeenCalledWith(7);
    expect(shell).toHaveAttribute('data-resizing', 'inspector');
    // The panel sits left of the conversation, so its edge is on the right:
    // right is wider, left is narrower, and the edge follows the pointer.
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 1100 });
    expect(inspectorWidth(container)).toBe('460px');
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 800 });
    expect(inspectorWidth(container)).toBe('280px');
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 1050 });
    expect(inspectorWidth(container)).toBe('410px');
    // Another pointer never steers the drag.
    fireEvent.pointerMove(separator, { pointerId: 8, clientX: 1900 });
    expect(inspectorWidth(container)).toBe('410px');
    fireEvent.pointerUp(separator, { pointerId: 7, clientX: 1050 });
    expect(shell).not.toHaveAttribute('data-resizing');
    expect(stored()?.inspectorWidth).toBe(410);
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 1500 });
    expect(inspectorWidth(container)).toBe('410px');

    fireEvent.pointerDown(separator, { pointerId: 9, button: 0, clientX: 1000 });
    fireEvent.pointerMove(separator, { pointerId: 9, clientX: 1010 });
    expect(inspectorWidth(container)).toBe('420px');
    fireEvent.pointerCancel(separator, { pointerId: 9 });
    expect(shell).not.toHaveAttribute('data-resizing');
    fireEvent.pointerMove(separator, { pointerId: 9, clientX: 1400 });
    expect(inspectorWidth(container)).toBe('420px');

    fireEvent.pointerDown(separator, { pointerId: 10, button: 0, clientX: 1000 });
    expect(shell).toHaveAttribute('data-resizing', 'inspector');
    fireEvent(separator, new Event('lostpointercapture', { bubbles: true }));
    expect(shell).not.toHaveAttribute('data-resizing');
    // A secondary button never starts a drag.
    fireEvent.pointerDown(separator, { pointerId: 11, button: 2, clientX: 1000 });
    expect(shell).not.toHaveAttribute('data-resizing');
    expect(stored()?.inspectorWidth).toBe(420);
  });

  it('keeps the preferred width while the window clamps it, and gives it back with room', () => {
    const measure = measurable();
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    const separator = handle();
    fireEvent.keyDown(separator, { key: 'End' });
    expect(inspectorWidth(container)).toBe('600px');
    // 1200 wide with the folded 60px avatar column: room for the full preference.
    measure(1200);
    expect(inspectorWidth(container)).toBe('600px');
    // Pinning the list open takes 272px: 440px for the conversation leaves 488.
    fireEvent.click(screen.getByRole('button', { name: 'Pin familiars' }));
    expect(inspectorWidth(container)).toBe('488px');
    expect(separator).toHaveAttribute('aria-valuenow', '488');
    expect(separator).toHaveAttribute('aria-valuemax', '488');
    expect(stored()?.inspectorWidth).toBe(600);
    // A key that cannot move the edge changes nothing, the preference included.
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(inspectorWidth(container)).toBe('488px');
    expect(stored()?.inspectorWidth).toBe(600);
    // Unpinning gives the width back.
    fireEvent.click(screen.getByRole('button', { name: 'Unpin familiars' }));
    expect(inspectorWidth(container)).toBe('600px');
    fireEvent.click(screen.getByRole('button', { name: 'Pin familiars' }));
    measure(1800);
    expect(inspectorWidth(container)).toBe('600px');
    measure(1101);
    expect(inspectorWidth(container)).toBe('389px');
    expect(stored()?.inspectorWidth).toBe(600);
  });

  it('reads a malformed stored width as the default and clamps one out of range', () => {
    localStorage.setItem(KEY, JSON.stringify({ inspectorWidth: 'wide' }));
    const first = render(<ChatLayout {...layoutProps()} ready />);
    expect(inspectorWidth(first.container)).toBe('360px');
    first.unmount();
    localStorage.setItem(KEY, JSON.stringify({ inspectorWidth: 5000 }));
    const second = render(<ChatLayout {...layoutProps()} ready />);
    expect(inspectorWidth(second.container)).toBe('600px');
    second.unmount();
    localStorage.setItem(KEY, JSON.stringify({ inspectorWidth: Number.NaN }));
    const third = render(<ChatLayout {...layoutProps()} ready />);
    expect(inspectorWidth(third.container)).toBe('360px');
  });

  it('shows the width in Settings and resets it to the default', () => {
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    fireEvent.keyDown(handle(), { key: 'End' });
    const general = openSettingsAt('General');
    expect(general).toHaveTextContent('600px');
    // WebKitGTK gave AT-SPI none of this row's text while it was drawn in
    // spans, so Orca had no width to read (#548). The label, hint and width
    // are paragraphs, as the Text size hint is, and the width describes Reset.
    expect(within(general).getByText('600px').tagName).toBe('P');
    expect(within(general).getByText('Inspector width').tagName).toBe('P');
    expect(
      within(general).getByText(/^Drag the edge between the details panel and the conversation/)
        .tagName,
    ).toBe('P');
    const reset = within(general).getByRole('button', { name: 'Reset inspector width' });
    expect(reset).toHaveAccessibleDescription('600px');
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    expect(inspectorWidth(container)).toBe('360px');
    expect(general).toHaveTextContent('360px');
    expect(reset).toHaveAccessibleDescription('360px');
    expect(reset).toBeDisabled();
    expect(stored()?.inspectorWidth).toBe(360);
  });

  it('still resizes when storage refuses, and ignores keys from behind a dialog', () => {
    const { container } = render(<ChatLayout {...layoutProps()} ready />);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(inspectorWidth(container)).toBe('376px');
    expect(setItem).toHaveBeenCalled();
    setItem.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(inspectorWidth(container)).toBe('376px');
  });
});

describe('model settings', () => {
  const KEY = 'opencoven.chat.preferences.v1';
  const astra = [{ id: 'f', name: 'Astra' }];
  afterEach(() => localStorage.clear());

  function stored() {
    const raw = localStorage.getItem(KEY);
    return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>);
  }

  function overviewRunsOn() {
    return screen.getByRole('button', { name: /^(Coven Code|Codex|Claude Code)/ });
  }

  it('remembers separate model choices when changing engines and reopening Settings', () => {
    const props = {
      ...layoutProps(),
      familiars: astra,
      familiarId: 'f',
      ready: true,
      connected: true,
      draft: 'hello',
    };
    const first = render(<ChatLayout {...props} />);
    let model = openSettingsAt('Model');
    fireEvent.change(within(model).getByRole('combobox', { name: 'Model' }), {
      target: { value: 'claude-opus-5-5' },
    });
    fireEvent.click(within(model).getByRole('button', { name: 'Codex' }));
    expect(within(model).getByRole('combobox', { name: 'Model' })).toHaveValue('');
    fireEvent.change(within(model).getByRole('combobox', { name: 'Model' }), {
      target: { value: 'gpt-6.1-sol' },
    });
    first.unmount();
    render(<ChatLayout {...props} />);
    model = openSettingsAt('Model');
    expect(within(model).getByRole('combobox', { name: 'Model' })).toHaveValue('gpt-6.1-sol');
    fireEvent.click(within(model).getByRole('button', { name: 'Coven Code' }));
    expect(within(model).getByRole('combobox', { name: 'Model' })).toHaveValue('claude-opus-5-5');
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSend).toHaveBeenCalledExactlyOnceWith({
      maxTurns: 50,
      harness: 'coven-code',
      model: 'claude-opus-5-5',
      think: false,
      speed: 'default',
    });
  });

  it('shows and sends the model belonging to an existing Codex chat', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        harness: 'coven-code',
        model: 'claude-opus-5-5',
        models: { 'coven-code': 'claude-opus-5-5', codex: 'gpt-6.1-sol' },
      }),
    );
    const props = {
      ...layoutProps(),
      familiars: astra,
      familiarId: 'f',
      sessionId: 'existing',
      sessions: [{ id: 'existing', title: 'Astra', harness: 'codex', familiarId: 'f' }],
      ready: true,
      connected: true,
      draft: 'hello',
    };
    render(<ChatLayout {...props} />);
    const model = openSettingsAt('Model');
    expect(within(model).getByRole('combobox', { name: 'Model' })).toHaveValue('gpt-6.1-sol');
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSend).toHaveBeenCalledExactlyOnceWith({
      harness: 'codex',
      model: 'gpt-6.1-sol',
      think: false,
      speed: 'default',
    });
  });

  it('keeps the harness, model, reasoning and speed chosen in Settings and sends with them', () => {
    const props = {
      ...layoutProps(),
      familiars: astra,
      familiarId: 'f',
      ready: true,
      connected: true,
      draft: 'hello',
    };
    render(<ChatLayout {...props} />);
    const model = openSettingsAt('Model');
    const runsOn = within(model).getByRole('group', { name: 'Runs on' });
    expect(within(runsOn).getByRole('button', { name: 'Coven Code' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(runsOn).getByRole('button', { name: 'Claude Code' }));
    expect(within(runsOn).getByRole('button', { name: 'Claude Code' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.change(within(model).getByRole('combobox', { name: 'Model' }), {
      target: { value: 'claude-sonnet-5-5' },
    });
    fireEvent.click(within(model).getByRole('checkbox', { name: 'Think longer' }));
    const speed = within(model).getByRole('group', { name: 'Speed' });
    fireEvent.click(within(speed).getByRole('button', { name: 'Thorough' }));
    expect(model).toHaveTextContent('Codex ignores it');
    expect(model).toHaveTextContent('Messages sent from your iPhone use the engine');
    expect(stored()).toMatchObject({
      harness: 'claude',
      model: 'claude-sonnet-5-5',
      think: true,
      speed: 'thorough',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSend).toHaveBeenCalledExactlyOnceWith({
      harness: 'claude',
      model: 'claude-sonnet-5-5',
      think: true,
      speed: 'thorough',
    });
  });

  it("offers Coven Code's presets as IDs the engine sends to each provider as they are", () => {
    render(<ChatLayout {...layoutProps()} ready />);
    const model = openSettingsAt('Model');
    const picker = within(model).getByRole('combobox', { name: 'Model' });
    // The engine strips a provider prefix only for non-Anthropic providers;
    // an "anthropic/" ID would reach Anthropic's API as written (#584).
    expect(within(picker).getByRole('option', { name: 'Claude Sonnet 5.5' })).toHaveValue(
      'claude-sonnet-5-5',
    );
    expect(within(picker).getByRole('option', { name: 'Claude Opus 5.5' })).toHaveValue(
      'claude-opus-5-5',
    );
    expect(within(picker).getByRole('option', { name: 'GPT-6.1 Sol' })).toHaveValue(
      'codex/gpt-6.1-sol',
    );
    expect(within(picker).getByRole('option', { name: 'Claude Fable 5.2' })).toHaveValue(
      'claude-fable-5-2',
    );
    fireEvent.change(picker, { target: { value: 'claude-sonnet-5-5' } });
    expect(stored()).toMatchObject({ harness: 'coven-code', model: 'claude-sonnet-5-5' });
  });

  const currentModels = [
    ['coven-code', 'GPT-6 Astra', 'codex/gpt-6-astra'],
    ['coven-code', 'GPT-6.1 Sol', 'codex/gpt-6.1-sol'],
    ['coven-code', 'GPT-6.1 Terra', 'codex/gpt-6.1-terra'],
    ['coven-code', 'GPT-6 Luna', 'codex/gpt-6-luna'],
    ['coven-code', 'Claude Fable 5.2', 'claude-fable-5-2'],
    ['coven-code', 'Claude Opus 5.5', 'claude-opus-5-5'],
    ['coven-code', 'Claude Sonnet 5.5', 'claude-sonnet-5-5'],
    ['coven-code', 'Claude Haiku 5.5', 'claude-haiku-5-5'],
    ['codex', 'GPT-6 Astra', 'gpt-6-astra'],
    ['codex', 'GPT-6.1 Sol', 'gpt-6.1-sol'],
    ['codex', 'GPT-6.1 Terra', 'gpt-6.1-terra'],
    ['codex', 'GPT-6 Luna', 'gpt-6-luna'],
    ['claude', 'Claude Fable 5.2', 'claude-fable-5-2'],
    ['claude', 'Claude Opus 5.5', 'claude-opus-5-5'],
    ['claude', 'Claude Sonnet 5.5', 'claude-sonnet-5-5'],
    ['claude', 'Claude Haiku 5.5', 'claude-haiku-5-5'],
  ] as const;

  it.each(currentModels)('selects and dispatches %s preset %s as %s', (harness, label, id) => {
    localStorage.setItem(KEY, JSON.stringify({ harness }));
    const props = {
      ...layoutProps(),
      familiars: astra,
      familiarId: 'f',
      ready: true,
      connected: true,
      draft: 'hello',
    };
    render(<ChatLayout {...props} />);
    const model = openSettingsAt('Model');
    const picker = within(model).getByRole('combobox', { name: 'Model' });
    const option = within(picker).getByRole('option', { name: label }) as HTMLOptionElement;
    fireEvent.change(picker, { target: { value: option.value } });
    expect(stored()).toMatchObject({ harness, model: id });
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSend).toHaveBeenCalledExactlyOnceWith({
      ...(harness === 'coven-code' ? { maxTurns: 50 } : {}),
      harness,
      model: id,
      think: false,
      speed: 'default',
    });
  });

  it.each(['openai/gpt-5.5', 'gpt-5.4', 'provider/my-custom-model'])(
    'keeps saved model %s as editable Custom and dispatches it unchanged after reopening',
    (id) => {
      localStorage.setItem(KEY, JSON.stringify({ model: id }));
      const props = {
        ...layoutProps(),
        familiars: astra,
        familiarId: 'f',
        ready: true,
        connected: true,
        draft: 'hello',
      };
      const first = render(<ChatLayout {...props} />);
      const model = openSettingsAt('Model');
      expect(within(model).getByRole('combobox', { name: 'Model' })).toHaveValue(':custom');
      expect(within(model).getByRole('textbox', { name: 'Custom model ID' })).toHaveValue(id);
      first.unmount();
      render(<ChatLayout {...props} />);
      openSettingsAt('Model');
      expect(screen.getByRole('textbox', { name: 'Custom model ID' })).toHaveValue(id);
      fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(props.onSend).toHaveBeenCalledExactlyOnceWith({
        maxTurns: 50,
        harness: 'coven-code',
        model: id,
        think: false,
        speed: 'default',
      });
      expect(stored()?.model).toBe(id);
    },
  );

  it('returns to Engine default without dispatching the formerly selected model', () => {
    localStorage.setItem(KEY, JSON.stringify({ model: 'codex/gpt-6.1-sol' }));
    const props = {
      ...layoutProps(),
      familiars: astra,
      familiarId: 'f',
      ready: true,
      connected: true,
      draft: 'hello',
    };
    render(<ChatLayout {...props} />);
    const model = openSettingsAt('Model');
    fireEvent.change(within(model).getByRole('combobox', { name: 'Model' }), {
      target: { value: '' },
    });
    expect(stored()?.model).toBe('');
    expect(within(model).queryByRole('textbox', { name: 'Custom model ID' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(props.onSend).toHaveBeenCalledExactlyOnceWith({
      maxTurns: 50,
      harness: 'coven-code',
      model: '',
      think: false,
      speed: 'default',
    });
  });

  it('says plainly when a model id could not be sent, until it is corrected or cleared', () => {
    render(<ChatLayout {...layoutProps()} ready />);
    const model = openSettingsAt('Model');
    const picker = within(model).getByRole('combobox', { name: 'Model' });
    fireEvent.change(picker, { target: { value: ':custom' } });
    const field = within(model).getByRole('textbox', { name: 'Custom model ID' });
    fireEvent.change(field, { target: { value: '--model=x' } });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(
      /Messages won't send until you correct it or clear it/,
    );
    // The error sits in the field's label, and must not become part of its name.
    expect(field).toHaveAccessibleName('Custom model ID');
    fireEvent.change(field, { target: { value: '' } });
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(model).toHaveTextContent("use the engine's default");
    fireEvent.change(field, { target: { value: ' other/custom-model ' } });
    expect(stored()).toMatchObject({ model: 'other/custom-model' });
    fireEvent.change(picker, { target: { value: '' } });
    expect(stored()).toMatchObject({ model: '' });
  });

  it('shows what a chat runs on, which opens Settings, and the model its latest run reported', () => {
    const { rerender } = render(
      <ChatLayout {...layoutProps()} familiars={astra} familiarId="f" ready connected />,
    );
    expect(overviewRunsOn()).toHaveTextContent('Coven Code');
    expect(overviewRunsOn()).toHaveAttribute('title', "Astra's chat will start on Coven Code.");
    fireEvent.click(overviewRunsOn());
    expect(screen.getByRole('region', { name: 'Model' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    rerender(
      <ChatLayout
        {...layoutProps()}
        familiars={astra}
        familiarId="f"
        sessions={[{ id: 's', title: 'Astra', familiarId: 'f', harness: 'codex' }]}
        sessionId="s"
        model="openai/gpt-5.5"
        ready
        connected
      />,
    );
    expect(overviewRunsOn()).toHaveTextContent('Codex');
    expect(overviewRunsOn()).toHaveAttribute(
      'title',
      'This chat runs on Codex. A chat keeps what it started on.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent(
      'Modelopenai/gpt-5.5',
    );
  });

  it('leaves the model row out when no run reported one', () => {
    render(<ChatLayout {...layoutProps()} familiars={astra} familiarId="f" ready connected />);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).not.toHaveTextContent('Model');
  });

  it('offers attaching only where Coven Code will run the message', () => {
    const base = {
      ...layoutProps(),
      familiars: astra,
      familiarId: 'f',
      ready: true,
      connected: true,
      onAttach: vi.fn(),
    };
    const { rerender } = render(<ChatLayout {...base} />);
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeEnabled();
    const model = openSettingsAt('Model');
    fireEvent.click(within(model).getByRole('button', { name: 'Codex' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument();
    // An existing Coven Code chat still takes files, whatever new chats start on.
    rerender(
      <ChatLayout
        {...base}
        sessions={[{ id: 's', title: 'Astra', familiarId: 'f', harness: 'coven-code' }]}
        sessionId="s"
      />,
    );
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeEnabled();
    rerender(
      <ChatLayout
        {...base}
        sessions={[{ id: 's', title: 'Astra', familiarId: 'f', harness: 'claude' }]}
        sessionId="s"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument();
  });
});

describe('composer stop key, running copy and details row', () => {
  afterEach(() => localStorage.clear());

  function running(overrides: Partial<ChatLayoutProps> = {}): ChatLayoutProps {
    return {
      ...layoutProps(),
      familiars: [{ id: 'f', name: 'Astra', workspace: '/familiars/astra' }],
      familiarId: 'f',
      connected: true,
      ready: true,
      busy: true,
      draft: 'Next question',
      ...overrides,
    };
  }

  it('stops the run on Escape from the composer', () => {
    const props = running();
    render(<ChatLayout {...props} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledOnce();
    // The draft is kept, and the visible control names the key.
    expect(props.onDraft).not.toHaveBeenCalled();
    const stop = screen.getByRole('button', { name: 'Stop run' });
    expect(stop).toHaveAttribute('aria-keyshortcuts', 'Escape');
    expect(stop).toHaveTextContent('esc · stop');
  });

  it('moves focus to the field when Escape stops the run from the Stop button', () => {
    const props = running();
    render(<ChatLayout {...props} />);
    const stop = screen.getByRole('button', { name: 'Stop run' });
    act(() => stop.focus());
    fireEvent.keyDown(stop, { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox', { name: 'Message Astra' })).toHaveFocus();
  });

  it('stops the run on Escape while nothing editable has focus', () => {
    const props = running();
    render(<ChatLayout {...props} />);
    const log = screen.getByRole('log', { name: 'Messages' });
    act(() => log.focus());
    fireEvent.keyDown(log, { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledOnce();
  });

  it('does not stop on Escape without a run, while stopping, or with a modifier', () => {
    const idle = running({ busy: false });
    const { unmount } = render(<ChatLayout {...idle} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Astra' }), { key: 'Escape' });
    expect(idle.onCancel).not.toHaveBeenCalled();
    unmount();

    const stopping = running({ cancelling: true });
    const second = render(<ChatLayout {...stopping} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(stopping.onCancel).not.toHaveBeenCalled();
    second.unmount();

    const chord = running();
    render(<ChatLayout {...chord} />);
    fireEvent.keyDown(document.body, { key: 'Escape', metaKey: true });
    expect(chord.onCancel).not.toHaveBeenCalled();
  });

  it('leaves Escape to an open dialog and to another text field', () => {
    const props = running();
    render(<ChatLayout {...props} />);
    const search = screen.getByRole('searchbox');
    act(() => search.focus());
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(props.onCancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    expect(dialog).toHaveAttribute('open');
    fireEvent.keyDown(within(dialog).getAllByRole('button')[0] as HTMLElement, { key: 'Escape' });
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('leaves Escape to an open drawer', () => {
    const listeners = new Set<() => void>();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => {
        const limit = Number(/max-width:\s*(\d+)px/.exec(query)?.[1] ?? Number.NaN);
        return {
          matches: Number.isFinite(limit) && 390 <= limit,
          media: query,
          addEventListener: (_: string, listener: () => void) => listeners.add(listener),
          removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
        } as unknown as MediaQueryList;
      },
    });
    try {
      const props = running();
      const { container } = render(<ChatLayout {...props} />);
      const shell = container.querySelector('.coven-chat');
      fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
      expect(shell).toHaveAttribute('data-sidebar', 'open');
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(shell).toHaveAttribute('data-sidebar', 'closed');
      expect(props.onCancel).not.toHaveBeenCalled();
      // With the drawer gone, the same key stops the run.
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(props.onCancel).toHaveBeenCalledOnce();
      // From the composer too, the drawer takes Escape before the run does.
      fireEvent.click(screen.getByRole('button', { name: 'Show familiars' }));
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Astra' }), {
        key: 'Escape',
      });
      expect(shell).toHaveAttribute('data-sidebar', 'closed');
      expect(props.onCancel).toHaveBeenCalledOnce();
    } finally {
      Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  it('says what happens to a message typed during a run', () => {
    const { rerender } = render(<ChatLayout {...running()} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    // The draft is not queued: Send comes back when the reply ends.
    expect(field).toHaveAttribute('placeholder', RUNNING_PLACEHOLDER);
    expect(RUNNING_PLACEHOLDER).toMatch(/send when the reply ends/);
    expect(RUNNING_PLACEHOLDER).toMatch(/esc to stop/);
    expect(RUNNING_PLACEHOLDER).not.toMatch(/queue/i);
    rerender(<ChatLayout {...running({ busy: false })} />);
    expect(field).toHaveAttribute('placeholder', 'Message Astra · @ familiar · # project');
  });

  it('keeps Settings › Model usable under the composer while the message cannot be edited', () => {
    for (const state of [{ readOnly: true }, { attaching: true }, { loading: true }]) {
      cleanup();
      render(<ChatLayout {...running({ busy: false, ...state })} />);
      expect(screen.getByRole('textbox', { name: 'Message Astra' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
      const details = within(screen.getByRole('group', { name: 'Chat details' }));
      const settings = details.getByRole('button', { name: 'Model settings' });
      expect(settings).toBeEnabled();
      fireEvent.click(settings);
      expect(
        within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('region', {
          name: 'Model',
        }),
      ).toBeInTheDocument();
    }
  });

  it('keeps the end of a long project path, whichever way its slashes lean', () => {
    expect(pathEnd('/Users/sage/code/chat/.worktrees/release')).toBe('…/chat/.worktrees/release');
    expect(pathEnd('C:\\Users\\sage\\code\\chat')).toBe('…\\sage\\code\\chat');
    expect(pathEnd('/projects/chat')).toBe('/projects/chat');
    render(
      <ChatLayout
        {...running({ busy: false })}
        familiars={[{ id: 'f', name: 'Astra', workspace: '/a/b/c/d/e' }]}
      />,
    );
    // Whole in the page for screen readers, and in the tooltip.
    const details = within(screen.getByRole('group', { name: 'Chat details' }));
    expect(details.getByText('Familiar workspace: /a/b/c/d/e')).toBeInTheDocument();
    expect(details.getByTitle('/a/b/c/d/e')).toHaveTextContent('Familiar workspace');
  });

  it('does not claim full access for an Antigravity chat', () => {
    const chat = (harness: string) => (
      <ChatLayout
        {...running({ busy: false })}
        sessionId="existing"
        sessions={[{ id: 'existing', title: 'Astra', harness, familiarId: 'f' }]}
      />
    );
    const { rerender } = render(chat('agy'));
    const details = screen.getByRole('group', { name: 'Chat details' });
    expect(details).toHaveTextContent("Astra · Can't run commands");
    expect(details).not.toHaveTextContent('Full access');
    expect(
      within(details).getByTitle(/can change files .* Antigravity doesn't let it run commands/),
    ).toBeInTheDocument();
    rerender(chat('claude'));
    expect(details).toHaveTextContent('Astra · Full access');
  });

  it('shows the real familiar, access, harness, model and workspace under the composer', () => {
    const { rerender } = render(<ChatLayout {...running({ busy: false })} />);
    let details = within(screen.getByRole('group', { name: 'Chat details' }));
    expect(details.getByText('· Full access')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Chat details' })).toHaveTextContent(
      'Astra · Full access',
    );
    // A new chat starts on the Settings harness, and no model means the engine's own.
    expect(details.getByText('Coven Code')).toBeInTheDocument();
    expect(details.getByText('Engine default')).toBeInTheDocument();
    expect(details.getByText('Familiar workspace: /familiars/astra')).toBeInTheDocument();

    localStorage.setItem(
      'opencoven.chat.preferences.v1',
      JSON.stringify({ model: 'openai/gpt-5.5' }),
    );
    rerender(
      <ChatLayout
        {...running({ busy: false })}
        key="with-chat"
        sessions={[
          {
            id: 's',
            title: 'Astra',
            familiarId: 'f',
            harness: 'claude',
            projectRoot: '/projects/x',
          },
        ]}
        sessionId="s"
      />,
    );
    details = within(screen.getByRole('group', { name: 'Chat details' }));
    // An existing chat keeps the harness it started on.
    expect(details.getByText('Claude Code')).toBeInTheDocument();
    expect(details.getByText('Engine default')).toBeInTheDocument();
    expect(details.getByText('Chat project: /projects/x')).toBeInTheDocument();
    // Cave's task and access controls stay out; the access is stated, not chosen.
    expect(details.queryByText(/Create task/)).not.toBeInTheDocument();
    expect(details.queryByRole('button', { name: /Full/ })).not.toBeInTheDocument();

    fireEvent.click(details.getByRole('button', { name: 'Model settings' }));
    expect(
      within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('region', {
        name: 'Model',
      }),
    ).toBeInTheDocument();
  });

  it('leaves another chat alone: Escape here does not stop a run over there', () => {
    const props = running({ runFamiliarId: 'other' });
    render(<ChatLayout {...props} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.keyDown(screen.getByRole('log', { name: 'Messages' }), { key: 'Escape' });
    expect(props.onCancel).not.toHaveBeenCalled();
    // This field isn't replying, and the control doesn't promise the key.
    expect(field).not.toHaveAttribute('placeholder', RUNNING_PLACEHOLDER);
    const stop = screen.getByRole('button', { name: 'Stop run' });
    expect(stop).not.toHaveAttribute('aria-keyshortcuts');
    expect(stop).not.toHaveTextContent('esc');
  });

  it('does not stop on a held key that started on something else', () => {
    const props = running();
    render(<ChatLayout {...props} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    fireEvent.keyDown(screen.getByRole('log', { name: 'Messages' }), {
      key: 'Escape',
      repeat: true,
    });
    fireEvent.keyDown(field, { key: 'Escape', repeat: true });
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('gives the find bar Escape first, wherever focus is', () => {
    const props = running();
    render(<ChatLayout {...props} />);
    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    const find = screen.getByRole('searchbox', { name: /find/i });
    const next = screen.getByRole('button', { name: 'Close find' });
    act(() => next.focus());
    fireEvent.keyDown(next, { key: 'Escape' });
    expect(find).not.toBeInTheDocument();
    expect(props.onCancel).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    const again = screen.getByRole('searchbox', { name: /find/i });
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(again).not.toBeInTheDocument();
    expect(props.onCancel).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'f', metaKey: true });
    const third = screen.getByRole('searchbox', { name: /find/i });
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(third).not.toBeInTheDocument();
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it.each([
    // A click in the macOS window leaves focus on nothing; elsewhere the button takes it.
    'nothing',
    'the button',
  ])('keeps the field ready while the run stops, after a click that focuses %s', (focused) => {
    const props = running({ draft: 'next words' });
    const { rerender } = render(<ChatLayout {...props} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    // The control goes away with the run, so its focus moves to the field at once.
    const stop = screen.getByRole('button', { name: 'Stop run' });
    act(() => stop.focus());
    if (focused === 'nothing') act(() => stop.blur());
    fireEvent.click(stop);
    expect(props.onCancel).toHaveBeenCalledOnce();
    expect(field).toHaveFocus();
    rerender(<ChatLayout {...props} cancelling />);
    expect(field).toBeEnabled();
    fireEvent.change(field, { target: { value: 'next words, more' } });
    expect(props.onDraft).toHaveBeenCalledWith('next words, more');
    // One Stop is enough, and nothing sends until the reply has settled.
    expect(screen.getByRole('button', { name: 'Stop run' })).toBeDisabled();
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(props.onCancel).toHaveBeenCalledOnce();
    expect(props.onSend).not.toHaveBeenCalled();
    rerender(<ChatLayout {...props} cancelling reconciling />);
    expect(field).toBeEnabled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(props.onSend).not.toHaveBeenCalled();
    rerender(<ChatLayout {...props} busy={false} />);
    expect(field).toHaveFocus();
  });

  it('puts a history problem above the conversation and a turn’s problem below it', () => {
    const props = running({
      busy: false,
      error: 'Something went wrong',
      messages: [{ id: 'm', role: 'assistant' as const, text: 'The reply so far' }],
    });
    const { rerender } = render(<ChatLayout {...props} />);
    const follows = () =>
      Boolean(
        screen.getByText('The reply so far').compareDocumentPosition(screen.getByRole('alert')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
    expect(follows()).toBe(true);
    rerender(<ChatLayout {...props} onReloadChat={vi.fn()} />);
    expect(follows()).toBe(false);
  });

  it('puts focus back in the field after the stopped chat is read again', () => {
    const props = running();
    const { rerender } = render(<ChatLayout {...props} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(props.onCancel).toHaveBeenCalledOnce();
    rerender(<ChatLayout {...props} cancelling reconciling loading />);
    expect(field).toBeDisabled();
    // A browser drops focus from a field that turns off. jsdom doesn't, and it
    // ignores blur() there, so a control that goes away takes the focus with it.
    const passing = document.body.appendChild(document.createElement('button'));
    passing.focus();
    passing.remove();
    expect(document.body).toHaveFocus();
    rerender(<ChatLayout {...props} busy={false} cancelling={false} />);
    expect(field).toBeEnabled();
    expect(field).toHaveFocus();
  });

  it('does not take focus back if it moved on while the run was stopping', () => {
    const props = running();
    const { rerender } = render(<ChatLayout {...props} />);
    const field = screen.getByRole('textbox', { name: 'Message Astra' });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Escape' });
    rerender(<ChatLayout {...props} cancelling />);
    const elsewhere = screen.getByRole('log', { name: 'Messages' });
    act(() => elsewhere.focus());
    rerender(<ChatLayout {...props} busy={false} cancelling={false} />);
    expect(elsewhere).toHaveFocus();
  });

  it('keeps the ticking clock out of the status a screen reader announces', () => {
    render(<ChatLayout {...running({ runStartedAt: Date.now() - 5_000 })} />);
    const clock = screen.getByText(/· \d+s/);
    expect(clock.closest('output, [role="status"], [aria-live]')).toBeNull();
    expect(screen.getByText('Astra is responding…').closest('output')).not.toBeNull();
  });

  it('says what happens to a draft while the reply runs, where it can be read', () => {
    const { rerender } = render(<ChatLayout {...running()} />);
    expect(screen.getByText(/You can send it when the reply ends/)).toBeInTheDocument();
    rerender(<ChatLayout {...running({ draft: '' })} />);
    expect(screen.queryByText(/You can send it when the reply ends/)).not.toBeInTheDocument();
    rerender(<ChatLayout {...running({ cancelling: true })} />);
    expect(screen.queryByText(/You can send it when the reply ends/)).not.toBeInTheDocument();
    rerender(<ChatLayout {...running({ runFamiliarId: 'other' })} />);
    expect(screen.queryByText(/You can send it when the reply ends/)).not.toBeInTheDocument();
  });

  it('says every message runs with full access, during a run and between runs', () => {
    // Chats run with full access (#576): the details row must not say read only.
    const { rerender } = render(<ChatLayout {...running({ busy: false })} />);
    const details = within(screen.getByRole('group', { name: 'Chat details' }));
    const item = () => details.getByText('· Full access');
    expect(item()).toHaveAttribute('data-access', 'full');
    expect(item().closest('[title]')?.getAttribute('title')).toBe(
      'Messages run with full access: Astra can change files and run commands under your user account without asking for permission.',
    );
    rerender(<ChatLayout {...running()} />);
    expect(item()).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Chat details' })).not.toHaveTextContent(
      /Read only|ask you to allow/,
    );
  });

  it('reports no workspace, and names no familiar when none is selected', () => {
    render(<ChatLayout {...layoutProps()} connected ready />);
    const details = within(screen.getByRole('group', { name: 'Chat details' }));
    expect(details.getByText('No workspace reported')).toBeInTheDocument();
    expect(details.queryByText(/Read only/)).not.toBeInTheDocument();
  });
});

describe('a familiar asking for permission', () => {
  const approval = {
    id: 'request-1',
    familiarId: 'f',
    summary: '<b>Create</b> probe.txt',
    reason: 'It needs a new file',
    requestedAt: 1,
    expiresAt: 2,
  };
  function asking(extra: Partial<ChatLayoutProps> = {}): ChatLayoutProps {
    const props = layoutProps();
    return {
      ...props,
      ready: true,
      connected: true,
      familiars: [
        { id: 'f', name: 'Astra' },
        { id: 'g', name: 'Sage' },
      ],
      familiarId: 'f',
      approvals: [approval],
      onAllowApproval: vi.fn(),
      onDeclineApproval: vi.fn(),
      ...extra,
    };
  }

  it("shows the familiar's words as plain text, and says what Allow really does", () => {
    render(<ChatLayout {...asking()} />);
    const card = screen.getByRole('region', { name: /asks for permission/ });
    expect(card).toHaveTextContent('<b>Create</b> probe.txt');
    expect(card.querySelector('b')).toBeNull();
    expect(card).toHaveTextContent('It needs a new file');
    expect(card).toHaveTextContent(
      'change files and run commands on this computer as you, for one turn',
    );
    expect(card).toHaveTextContent("isn't limited to what's described here");
  });

  it('answers with the request it shows', () => {
    const props = asking();
    render(<ChatLayout {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(props.onAllowApproval).toHaveBeenCalledWith(approval, expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(props.onDeclineApproval).toHaveBeenCalledWith(approval);
  });

  it('keeps Allow off while a run is going, and says so, but Decline stays', () => {
    render(<ChatLayout {...asking({ busy: true, runFamiliarId: 'g' })} />);
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Allow once' })).toHaveAccessibleDescription(
      'Allow once is available when the current run ends.',
    );
    expect(screen.getByRole('button', { name: 'Decline' })).toBeEnabled();
  });

  it("shows no card in another familiar's chat, and marks the asking familiar in the sidebar", () => {
    render(<ChatLayout {...asking({ familiarId: 'g' })} />);
    expect(screen.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /asks for permission/ })).toHaveTextContent(
      'Asks permission',
    );
  });

  it('reads the log in Settings, in plain words', async () => {
    const onPermissionLog = vi.fn().mockResolvedValue([
      { at: 3, event: 'finished', approvalId: 'a', familiarId: 'f', outcome: 'completed' },
      { at: 2, event: 'action', approvalId: 'a', familiarId: 'f', tool: 'Write', detail: '/p.txt' },
      { at: 1, event: 'allowed', approvalId: 'a', familiarId: 'f', device: 'iphone', summary: 'S' },
    ]);
    render(<ChatLayout {...asking({ onPermissionLog })} />);
    const access = openSettingsAt('Access');
    const log = await within(access).findByRole('list', { name: /Permission log/ });
    // jsdom infers the role from the <ol>; WebKit, without markers, doesn't (#573).
    expect(log).toHaveAttribute('role', 'list');
    const lines = within(log)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(lines[0]).toContain('allowed turn finished.');
    expect(lines[1]).toContain('used Write: /p.txt');
    expect(lines[2]).toContain('Allowed on iPhone');
    // The class carries each row's layout; without it the time runs into the text.
    for (const item of within(log).getAllByRole('listitem'))
      expect(item).toHaveClass('coven-permission-log-entry');
  });

  it('says when the log is empty or unreadable rather than showing nothing', async () => {
    const { unmount } = render(
      <ChatLayout {...asking({ onPermissionLog: vi.fn().mockResolvedValue([]) })} />,
    );
    expect(await within(openSettingsAt('Access')).findByText(/Nothing yet/)).toBeInTheDocument();
    unmount();
    render(
      <ChatLayout
        {...asking({ onPermissionLog: vi.fn().mockRejectedValue(new Error('Disk is gone.')) })}
      />,
    );
    expect(await within(openSettingsAt('Access')).findByText('Disk is gone.')).toBeInTheDocument();
  });

  it('leaves the log out of Settings when nothing can read it', () => {
    render(<ChatLayout {...asking({})} />);
    const access = openSettingsAt('Access');
    expect(within(access).queryByText('Permission log')).not.toBeInTheDocument();
    expect(within(access).queryByText(/Nothing yet/)).not.toBeInTheDocument();
  });
});

describe('handing off (#782)', () => {
  const familiars = [
    { id: 'f', name: 'Astra' },
    { id: 'g', name: 'Cody' },
  ];

  it('labels a handed-off message and opens the sender’s chat from it', () => {
    const onFamiliar = vi.fn();
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={familiars}
        familiarId="g"
        connected
        ready
        onFamiliar={onFamiliar}
        messages={[
          {
            id: '1',
            role: 'user',
            text: 'Fix the build.',
            handoff: { fromFamiliarId: 'f', fromName: 'Astra' },
          },
        ]}
      />,
    );
    expect(screen.getByText('Handoff from Astra')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Astra’s chat' }));
    expect(onFamiliar).toHaveBeenCalledWith('f');
  });

  it('opens Hand off… from the composer with the draft as the brief, and sends with the run options', () => {
    const onHandOff = vi.fn().mockResolvedValue(true);
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={familiars}
        familiarId="f"
        connected
        ready
        draft="Please fix the build."
        onHandOff={onHandOff}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hand off…' }));
    const dialog = screen.getByRole('dialog', { name: 'Hand off from Astra' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Cody/ }));
    expect(within(dialog).getByLabelText('Brief')).toHaveValue('Please fix the build.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Review handoff' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send handoff' }));
    expect(onHandOff).toHaveBeenCalledWith(
      'g',
      'Please fix the build.',
      expect.objectContaining({ harness: expect.any(String) }),
    );
  });

  it('offers no Hand off… while a run is going', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={familiars}
        familiarId="f"
        connected
        ready
        busy
        runFamiliarId="f"
        onHandOff={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Hand off…' })).toBeDisabled();
  });

  it('shows Antigravity in composer and inspector, hides attach, and reports init model in Activity', () => {
    render(
      <ChatLayout
        {...layoutProps()}
        familiars={[{ id: 'f', name: 'Astra', workspace: '/work/astra' }]}
        sessions={[
          {
            id: 's-agy',
            title: 'Antigravity chat',
            familiarId: 'f',
            harness: 'agy',
            projectRoot: '/work/astra',
          },
        ]}
        familiarId="f"
        sessionId="s-agy"
        model="gemini-4-neon-high"
        connected
        ready
        onAttach={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Attach text files' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Antigravity').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent(
      'Modelgemini-4-neon-high',
    );
  });
});
