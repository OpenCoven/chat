import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CovenRunEvent,
  CovenRunResult,
  CovenRuntime,
  CovenSession,
  CovenSessionRead,
} from '../lib/coven-runtime';
import { ChatApp } from './chat-app';
import type { ChatLayoutProps } from './chat-layout';
import { DEFAULT_PREFERENCES, type RunOptions, runOptions } from './preferences';

const counters = vi.hoisted(() => ({
  layoutRenders: 0,
  observe: vi.fn<(session: string, loading: boolean) => void>(),
  roster: [] as ChatLayoutProps['familiars'],
}));
/** What the mock layout hands `onSend`, as the real one hands the reader's Settings. */
const choice: { value: RunOptions } = { value: runOptions(DEFAULT_PREFERENCES) };

// Exercise the controller contract independently of the parent's evolving visual layout.
vi.mock('./chat-layout', () => ({
  ChatLayout: (props: ChatLayoutProps) => {
    counters.layoutRenders += 1;
    counters.roster = props.familiars;
    return <MockLayout {...props} />;
  },
}));

function MockLayout(props: ChatLayoutProps) {
  const lastRun = props.lastRuns?.[props.familiarId];
  useLayoutEffect(() => {
    counters.observe(props.sessionId, Boolean(props.loading));
  });
  return (
    <div>
      {props.familiars
        .filter(
          (familiar) =>
            Boolean(
              props.sessions.find((session) => session.familiarId === familiar.id)?.archived,
            ) === Boolean(props.archivedFilter),
        )
        .map((familiar) => (
          <button type="button" key={familiar.id} onClick={() => props.onFamiliar(familiar.id)}>
            {familiar.name}
          </button>
        ))}
      {props.approvals?.map((approval) => (
        <div key={approval.id}>
          <button
            type="button"
            onClick={() => props.onAllowApproval?.(approval, choice.value)}
          >{`Allow ${approval.summary}`}</button>
          <button
            type="button"
            onClick={() => props.onDeclineApproval?.(approval)}
          >{`Decline ${approval.summary}`}</button>
        </div>
      ))}
      <label>
        <input
          type="checkbox"
          checked={Boolean(props.archivedFilter)}
          onChange={(event) => props.onArchivedFilter?.(event.target.checked)}
        />
        Show archived
      </label>
      <output data-testid="head" data-parent={props.verifiedParent}>
        {props.sessionId}
      </output>
      <output data-testid="familiar">{props.familiarId}</output>
      <output data-testid="run-familiar">{props.busy ? props.runFamiliarId : 'idle'}</output>
      <output data-testid="attaching">{String(props.attaching)}</output>
      <output data-testid="checking">{String(props.reconciling)}</output>
      <output data-testid="drafts">{JSON.stringify(props.drafts ?? {})}</output>
      <output data-testid="finished">{JSON.stringify(props.finished ?? {})}</output>
      <output data-testid="last-run">{lastRun ? lastRun.outcome : 'none'}</output>
      {props.onContinue ? (
        <button type="button" onClick={() => props.onContinue?.(choice.value)}>
          Continue saved work
        </button>
      ) : null}
      <output data-testid="partial">{String(props.partialHistory ?? false)}</output>
      {props.onLoadEarlier && (
        <button type="button" onClick={props.onLoadEarlier}>
          Load earlier turns
        </button>
      )}
      <output data-testid="last-run-ms">
        {lastRun?.ms === null ? 'unknown' : lastRun && lastRun.ms > 2_000 ? 'slow' : 'quick'}
      </output>
      <output data-testid="connected">{String(props.connected)}</output>
      <output data-testid="ready">{String(props.ready)}</output>
      <output>{props.status}</output>
      <textarea
        aria-label="Draft"
        value={props.draft}
        disabled={!props.ready || props.loading}
        onChange={(event) => props.onDraft(event.target.value)}
      />
      <button type="button" onClick={() => props.onHandOff?.('g', 'Take this on.', choice.value)}>
        Hand off to other
      </button>
      <button type="button" onClick={() => props.onFamiliar('g')}>
        Open other from a handoff
      </button>
      <output data-testid="handoffs-started">{props.handoffsStarted}</output>
      <button type="button" onClick={() => props.onFamiliar('gone')}>
        Open a removed familiar
      </button>
      <output data-testid="error">{props.error}</output>
      <button
        type="button"
        onClick={() => props.onSend(choice.value)}
        disabled={!props.ready || props.busy || props.loading}
      >
        Send
      </button>
      <output data-testid="model">{props.model ?? ''}</output>
      <QuoteControls {...props} />
      {props.busy && (
        <button type="button" onClick={props.onCancel} disabled={props.cancelling}>
          Stop
        </button>
      )}
      <button type="button" onClick={props.onRefresh} disabled={props.busy || props.lifecycleBusy}>
        Refresh
      </button>
      <button
        type="button"
        disabled={
          props.busy ||
          props.loading ||
          props.lifecycleBusy ||
          props.lifecycleLocked ||
          !props.sessionId
        }
        onClick={() => props.onLifecycle?.(props.selectedArchived ? 'active' : 'archived')}
      >
        {props.selectedArchived ? 'Restore' : 'Archive'}
      </button>
      <button
        type="button"
        disabled={
          props.busy ||
          props.loading ||
          props.lifecycleBusy ||
          props.lifecycleLocked ||
          !props.sessionId
        }
        onClick={() => props.onLifecycle?.('deleted')}
      >
        Confirmed delete
      </button>
      <input
        type="file"
        aria-label="Attach"
        onChange={(event) => props.onAttach?.(Array.from(event.target.files ?? []))}
      />
      {props.attachments?.some((file) => file.needsReview) && (
        <button type="button" onClick={props.onConfirmFiles}>
          Use files
        </button>
      )}
      {props.attachments?.map((file) => (
        <button type="button" key={file.id} onClick={() => props.onRemoveAttachment?.(file.id)}>
          {file.name}
        </button>
      ))}
      <div role="log">
        {props.messages.map((message) => (
          <p key={message.id}>{message.text}</p>
        ))}
      </div>
      {props.error && <div role="alert">{props.error}</div>}
      {props.error && props.onDismissError && (
        <button type="button" onClick={props.onDismissError}>
          Dismiss
        </button>
      )}
      {props.onRetry && (
        <button type="button" onClick={() => props.onRetry?.(choice.value)}>
          Try again
        </button>
      )}
      {props.onReloadChat && (
        <button type="button" onClick={props.onReloadChat}>
          Reload chat
        </button>
      )}
    </div>
  );
}

/** Edits the draft the way the layout's Quote selection does, with the chat it saw. */
function QuoteControls(props: ChatLayoutProps) {
  const [result, setResult] = useState('');
  const here = { familiarId: props.familiarId, sessionId: props.sessionId };
  const quote = (edit: (draft: string) => string | null) =>
    setResult(String(props.onEditDraft?.(here, edit) ?? 'absent'));
  return (
    <>
      <button type="button" onClick={() => quote((value) => `${value}[quote]`)}>
        Quote
      </button>
      <button
        type="button"
        onClick={() => {
          props.onFamiliar('g');
          quote((value) => `${value}[quote]`);
        }}
      >
        Quote after switching
      </button>
      <button type="button" onClick={() => quote(() => null)}>
        Decline quote
      </button>
      <output data-testid="quote">{result}</output>
    </>
  );
}

const STORAGE = 'opencoven.chat.navigation.v1';
const first: CovenSession = {
  id: 'one',
  title: 'First head',
  harness: 'coven-code',
  status: 'completed',
  familiarId: 'f',
  updatedAt: '2026-09-14',
  projectRoot: '/work',
};
const second: CovenSession = { ...first, id: 'two', familiarId: 'g', title: 'Other head' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function runtime(): CovenRuntime {
  return {
    status: vi.fn().mockResolvedValue({ available: true, version: 'fixture' }),
    listFamiliars: vi.fn().mockResolvedValue([
      { id: 'f', name: 'first', displayName: 'First familiar' },
      { id: 'g', name: 'other', displayName: 'Other familiar' },
    ]),
    listSessions: vi.fn().mockResolvedValue([first, second]),
    readSession: vi.fn().mockImplementation(async (id: string) => ({
      session: id === 'two' ? second : { ...first, id },
      events: [],
    })),
    send: vi.fn().mockResolvedValue({ runId: 'run', events: [] }),
    cancel: vi.fn().mockResolvedValue(undefined),
    readAttachment: vi.fn(),
    changeChatLifecycle: vi.fn().mockResolvedValue(undefined),
    pendingApprovals: vi.fn().mockResolvedValue([]),
    allow: vi.fn().mockResolvedValue({ runId: 'allowed', events: [] }),
    decline: vi.fn().mockResolvedValue(undefined),
    permissionLog: vi.fn().mockResolvedValue([]),
    listHandoffs: vi.fn().mockResolvedValue([]),
  };
}

async function ready(api: CovenRuntime) {
  let view!: ReturnType<typeof render>;
  // Flush initialization and the canonical-head read effect before observing readiness.
  await act(async () => {
    view = render(<ChatApp runtime={api} />);
  });
  await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
  return view;
}

function draft(value: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function startFileRead(name: string) {
  const read = deferred<ArrayBuffer>();
  const file = new File([], name);
  Object.defineProperty(file, 'arrayBuffer', { value: () => read.promise });
  fireEvent.change(screen.getByLabelText('Attach'), { target: { files: [file] } });
  return read;
}

async function attachNote() {
  const file = new File([], 'note.txt');
  Object.defineProperties(file, {
    size: { value: 3 },
    arrayBuffer: { value: async () => new Uint8Array([97, 98, 99]).buffer },
  });
  fireEvent.change(screen.getByLabelText('Attach'), { target: { files: [file] } });
  await screen.findByRole('button', { name: 'note.txt' });
}

describe('canonical familiar controller', () => {
  beforeEach(() => {
    localStorage.clear();
    choice.value = runOptions(DEFAULT_PREFERENCES);
  });

  it('uses one workspace read and still opens only its canonical selection', async () => {
    const api = runtime();
    vi.mocked(api.status).mockResolvedValue({
      available: true,
      workspace: {
        familiars: [{ id: 'f', name: 'first', displayName: 'First familiar' }],
        sessions: [first],
      },
    });
    await ready(api);
    expect(api.listFamiliars).not.toHaveBeenCalled();
    expect(api.listSessions).not.toHaveBeenCalled();
    expect(api.readSession).toHaveBeenCalledExactlyOnceWith('one');
  });

  it('opens only the canonical head, replacing stale navigation without reading the older thread', async () => {
    localStorage.setItem(STORAGE, JSON.stringify({ familiarId: 'f', sessionId: 'older' }));
    const api = runtime();
    await ready(api);
    expect(api.readSession).toHaveBeenCalledExactlyOnceWith('one');
    expect(screen.getByTestId('head')).toHaveTextContent('one');
    expect(screen.getByRole('textbox')).toHaveValue('');
    click('Other familiar');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith('two'));
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
  });

  it('opens the persisted head even when old navigation explicitly selected an empty chat', async () => {
    localStorage.setItem(STORAGE, JSON.stringify({ familiarId: 'f', sessionId: '' }));
    const api = runtime();
    await ready(api);
    await waitFor(() => {
      expect(api.readSession).toHaveBeenCalledWith('one');
      expect(screen.getByTestId('head')).toHaveTextContent('one');
    });
  });

  it('preserves the roster reference across draft edits', async () => {
    await ready(runtime());
    const initial = counters.roster;
    expect(initial).toHaveLength(2);
    draft('one');
    expect(counters.roster).toBe(initial);
    draft('two');
    expect(counters.roster).toBe(initial);
  });

  it('keeps unsent drafts out of browser storage', async () => {
    await ready(runtime());
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    try {
      draft('never persisted');
      expect(writes.mock.calls.filter(([key]) => key === STORAGE)).toHaveLength(0);
    } finally {
      writes.mockRestore();
    }
    const stored = localStorage.getItem(STORAGE) ?? '';
    expect(stored).not.toContain('never persisted');
    expect(JSON.parse(stored)).toEqual({ familiarId: 'f', sessionId: 'one' });
  });

  it('purges legacy plaintext drafts from browser storage without restoring them', async () => {
    localStorage.setItem(
      STORAGE,
      JSON.stringify({
        familiarId: 'f',
        sessionId: 'one',
        drafts: { '["f",""]': 'Old secret draft', '["f","one"]': 'Older secret' },
      }),
    );
    await ready(runtime());
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(localStorage.getItem(STORAGE)).not.toContain('secret');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a draft per familiar in memory while switching', async () => {
    const api = runtime();
    await ready(api);
    draft('first familiar draft');
    click('Other familiar');
    await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('g'));
    expect(screen.getByRole('textbox')).toHaveValue('');
    click('First familiar');
    await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('f'));
    expect(screen.getByRole('textbox')).toHaveValue('first familiar draft');
  });

  it("reports each familiar's unsent draft so the sidebar can remind the reader", async () => {
    const api = runtime();
    await ready(api);
    expect(screen.getByTestId('drafts')).toHaveTextContent('{}');
    draft('ask first');
    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(JSON.parse(screen.getByTestId('drafts').textContent ?? '{}')).toEqual({
      f: 'ask first',
    });
    draft('   ');
    expect(JSON.parse(screen.getByTestId('drafts').textContent ?? '{}')).toEqual({
      f: 'ask first',
    });
  });

  it('adopts the first confirmed head without scanning the ledger again', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([second]);
    await ready(api);
    expect(screen.getByTestId('head')).toBeEmptyDOMElement();
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: first.id,
      events: [{ type: 'system', subtype: 'init', session_id: first.id }],
    }));
    draft('first message');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('one'));
    expect(api.listSessions).toHaveBeenCalledTimes(1);
    expect(api.readSession).toHaveBeenCalledExactlyOnceWith('one', 1, '', { tailOnly: true });
    click('Other familiar');
    click('First familiar');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('one'));
  });

  it('allows Stop again after a cancellation rejection without details', async () => {
    const api = runtime();
    const pending = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(pending.promise);
    vi.mocked(api.cancel).mockRejectedValueOnce(undefined);
    await ready(api);
    draft('work');
    click('Send');
    click('Stop');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not stop the run. Coven gave no reason.',
    );
    click('Stop');
    expect(api.cancel).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.cancel).mock.calls[1]).toEqual(vi.mocked(api.cancel).mock.calls[0]);
    await act(async () => pending.reject(new Error('')));
    expect(screen.getByRole('alert')).toHaveTextContent('You stopped this run.');
    expect(screen.getByRole('textbox')).toHaveValue('work');
    expect(api.send).toHaveBeenCalledOnce();
  });

  it.each(['success', 'failure', 'replacement'])(
    'retires only the rejected Stop when a local run settles with %s',
    async (outcome) => {
      const api = runtime();
      const pending = deferred<CovenRunResult>();
      vi.mocked(api.send).mockReturnValueOnce(pending.promise);
      vi.mocked(api.cancel).mockRejectedValueOnce(new Error('Stop refused'));
      await ready(api);
      draft('original');
      click('Send');
      click('Stop');
      expect(await screen.findByRole('alert')).toHaveTextContent('Stop refused');
      if (outcome === 'replacement') draft('next message');
      if (outcome === 'success') {
        const input = vi.mocked(api.send).mock.calls[0]?.[0];
        if (!input) throw new Error('Expected a run');
        await act(async () =>
          pending.resolve({ runId: input.runId, events: [{ type: 'text_delta', text: 'Done' }] }),
        );
        expect(screen.queryByRole('alert')).toBeNull();
      } else {
        await act(async () => pending.reject(new Error('Final failure')));
        expect(screen.getByRole('alert')).toHaveTextContent('Final failure');
        expect(screen.getByRole('textbox')).toHaveValue(
          outcome === 'replacement' ? 'next message' : 'original',
        );
        const retry = screen.queryByRole('button', { name: 'Try again' });
        if (outcome === 'replacement') expect(retry).toBeNull();
        else expect(retry).toBeEnabled();
      }
      expect(api.send).toHaveBeenCalledOnce();
    },
  );

  it('does not offer a duplicate retry when a confirmed result beats Stop', async () => {
    const api = runtime();
    const response = deferred<CovenRunResult>();
    const cancellation = deferred<void>();
    const saved = deferred<CovenSessionRead>();
    const next = { ...first, id: 'won-race' };
    await ready(api);
    vi.mocked(api.send).mockReturnValueOnce(response.promise);
    vi.mocked(api.cancel).mockReturnValueOnce(cancellation.promise);
    vi.mocked(api.readSession).mockReturnValueOnce(saved.promise);
    draft('send once');
    click('Send');
    const runId = vi.mocked(api.send).mock.calls[0]?.[0].runId;
    if (!runId) throw new Error('Expected an active run');
    click('Stop');
    await act(async () =>
      response.resolve({
        runId,
        sessionId: next.id,
        events: [{ type: 'result', is_error: false, session_id: next.id }],
      }),
    );
    await act(async () => cancellation.reject(new Error('No active run')));
    await act(async () => saved.resolve({ session: next, events: [] }));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.queryByText('Try again')).not.toBeInTheDocument();
    expect(screen.getByTestId('head')).toHaveTextContent(next.id);
    expect(api.send).toHaveBeenCalledOnce();
  });

  it('keeps the stopped draft when only initialization crossed Stop', async () => {
    const api = runtime();
    const response = deferred<CovenRunResult>();
    await ready(api);
    vi.mocked(api.send).mockReturnValueOnce(response.promise);
    draft('unfinished');
    click('Send');
    const runId = vi.mocked(api.send).mock.calls[0]?.[0].runId;
    if (!runId) throw new Error('Expected an active run');
    click('Stop');
    await act(async () =>
      response.resolve({
        runId,
        sessionId: 'partial',
        events: [{ type: 'system', subtype: 'init', session_id: 'partial' }],
      }),
    );
    expect(screen.getByRole('textbox')).toHaveValue('unfinished');
    expect(api.cancel).toHaveBeenCalledOnce();
    expect(api.readSession).toHaveBeenCalledTimes(1);
  });

  it('does not start a fallback list after unmount during successor verification', async () => {
    const api = runtime();
    const saved = deferred<CovenSessionRead>();
    const view = await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: 'pending',
      events: [{ type: 'system', subtype: 'init', session_id: 'pending' }],
    }));
    vi.mocked(api.readSession).mockReturnValueOnce(saved.promise);
    draft('finish');
    click('Send');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith('pending', 1, first.id));
    view.unmount();
    await act(async () => saved.reject(new Error('unavailable')));
    expect(api.cancel).not.toHaveBeenCalled();
    expect(api.listSessions).toHaveBeenCalledTimes(1);
  });

  it('ignores late Stop while verifying the saved successor', async () => {
    const api = runtime();
    const saved = deferred<CovenSessionRead>();
    const next = { ...first, id: 'saved-next' };
    await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    vi.mocked(api.readSession).mockReturnValueOnce(saved.promise);
    draft('first turn');
    click('Send');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith(next.id, 1, first.id));
    draft('next draft');
    click('Stop');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await act(async () => saved.resolve({ session: next, events: [] }));
    expect.soft(api.cancel).not.toHaveBeenCalled();
    expect.soft(api.listSessions).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('head')).toHaveTextContent(next.id);
    expect(screen.getByRole('textbox')).toHaveValue('next draft');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0].sessionId).toBe(next.id);
  });

  it('keeps retry text when Stop arrives during a failed turn reload', async () => {
    const api = runtime();
    const refreshed = deferred<CovenSession[]>();
    await ready(api);
    vi.mocked(api.send).mockRejectedValueOnce(new Error('Unavailable'));
    vi.mocked(api.listSessions).mockReturnValueOnce(refreshed.promise);
    draft('restore this');
    click('Send');
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    click('Stop');
    await act(async () => refreshed.resolve([first, second]));
    expect(api.cancel).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('restore this');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('reads only the confirmed successor and immediately resumes it', async () => {
    const api = runtime();
    const next = { ...first, id: 'one-next' };
    await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    vi.mocked(api.readSession).mockResolvedValueOnce({
      session: next,
      events: [
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Saved reply' }] } },
      ],
    });
    draft('first turn');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(api.listSessions).toHaveBeenCalledTimes(1);
    expect(api.readSession).toHaveBeenCalledTimes(2);
    expect(api.readSession).toHaveBeenLastCalledWith(next.id, 1, first.id);
    expect(screen.getByText('Saved reply')).toBeVisible();
    draft('next turn');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0].sessionId).toBe(next.id);
  });

  it.each([
    ['its own parent', 'one'],
    ['another chat', 'someone-else'],
  ])('adds a finished turn under the chat on screen only when it names %s', async (_, parent) => {
    const api = runtime();
    const next = { ...first, id: 'one-next' };
    vi.mocked(api.readSession).mockImplementation(async (id, _depth, _parent, options) => {
      if (options?.tailOnly)
        return {
          session: next,
          events: [{ type: 'output', text: 'New reply', session_id: next.id }],
          hasMore: false,
          appendedTo: parent,
        };
      return {
        session: id === next.id ? next : first,
        events: [
          { type: 'output', text: 'Earlier reply', session_id: first.id },
          ...(id === next.id ? [{ type: 'output', text: 'New reply', session_id: next.id }] : []),
        ],
      };
    });
    await ready(api);
    vi.mocked(api.listSessions).mockResolvedValue([next, second]);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    draft('next turn');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(api.readSession).toHaveBeenCalledWith(next.id, 1, first.id, { tailOnly: true });
    // Either way the whole conversation is there, once.
    await waitFor(() => expect(screen.getByRole('log')).toHaveTextContent('New reply'));
    expect(screen.getByRole('log').textContent?.match(/Earlier reply/g)).toHaveLength(1);
    expect(screen.getByRole('log').textContent?.match(/New reply/g)).toHaveLength(1);
    expect(api.listSessions).toHaveBeenCalledTimes(parent === first.id ? 1 : 2);
  });

  it('settles a fresh root turn with tailOnly and adopts its events without relisting', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([second]);
    vi.mocked(api.readSession).mockImplementation(async (id, _depth, parent, options) => {
      if (options?.tailOnly && parent === '') {
        return {
          session: first,
          events: [{ type: 'output', text: 'Fresh root reply', session_id: first.id }],
          hasMore: false,
          appendedTo: '',
        };
      }
      return { session: id === second.id ? second : first, events: [] };
    });
    await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: first.id,
      events: [{ type: 'system', subtype: 'init', session_id: first.id }],
    }));
    draft('hello fresh');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(first.id));
    expect(api.readSession).toHaveBeenCalledWith(first.id, 1, '', { tailOnly: true });
    expect(screen.getByRole('log')).toHaveTextContent('Fresh root reply');
    expect(api.listSessions).toHaveBeenCalledTimes(1);
  });

  it('keeps tailOnly above 2000 small events when within byte and session budgets', async () => {
    const api = runtime();
    const next = { ...first, id: 'one-next' };
    const manyDeltas = Array.from({ length: 2100 }, (_, i) => ({
      type: 'text_delta',
      text: `${i === 0 ? 'Earlier ' : ''}x`,
      session_id: first.id,
    }));
    vi.mocked(api.readSession).mockImplementation(async (id, _depth, _parent, options) => {
      if (options?.tailOnly) {
        return {
          session: next,
          events: [{ type: 'output', text: 'Tail reply', session_id: next.id }],
          hasMore: false,
          appendedTo: first.id,
        };
      }
      return { session: id === next.id ? next : first, events: manyDeltas };
    });
    await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    draft('continue long stream');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(api.readSession).toHaveBeenCalledWith(next.id, 1, first.id, { tailOnly: true });
  });

  it('falls back to a full read when history exceeds the tail byte budget', async () => {
    const api = runtime();
    const next = { ...first, id: 'one-next' };
    const hugeChunk = 'z'.repeat(1_000_000);
    const oversized = [
      { type: 'output', text: hugeChunk, session_id: first.id },
      { type: 'output', text: hugeChunk, session_id: first.id },
      { type: 'output', text: hugeChunk, session_id: first.id },
      { type: 'output', text: hugeChunk, session_id: first.id },
    ];
    vi.mocked(api.readSession).mockImplementation(async (id) => ({
      session: id === next.id ? next : first,
      events:
        id === next.id
          ? [{ type: 'output', text: 'Full read reply', session_id: next.id }]
          : oversized,
    }));
    await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    draft('big chat turn');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(api.readSession).toHaveBeenCalledWith(next.id, 1, first.id);
    expect(api.readSession).not.toHaveBeenCalledWith(next.id, 1, first.id, { tailOnly: true });
  });

  it('reads the whole chat when a request was open as the message was sent', async () => {
    const api = runtime();
    const next = { ...first, id: 'one-next' };
    // Declined on the phone, and this window has not heard about it yet.
    let declined = false;
    vi.mocked(api.pendingApprovals).mockResolvedValue([
      { id: 'request', familiarId: first.familiarId, sessionId: first.id } as never,
    ]);
    vi.mocked(api.readSession).mockImplementation(async (id, _depth, _parent, options) => {
      const saved = [{ type: 'output', text: 'Earlier reply', session_id: first.id }];
      if (declined)
        saved.push({ type: 'output', text: 'You declined this request', session_id: first.id });
      const turn = { type: 'output', text: 'New reply', session_id: next.id };
      if (options?.tailOnly)
        return { session: next, events: [turn], hasMore: false, appendedTo: first.id };
      return id === next.id
        ? { session: next, events: [...saved, turn] }
        : { session: first, events: saved };
    });
    await ready(api);
    declined = true;
    vi.mocked(api.listSessions).mockResolvedValue([next, second]);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    draft('next turn');
    click('Send');
    await waitFor(() => expect(screen.getByRole('log')).toHaveTextContent('New reply'));
    expect(screen.getByRole('log')).toHaveTextContent('You declined this request');
  });

  it('reconciles the ledger when a candidate successor belongs to another familiar', async () => {
    const api = runtime();
    await ready(api);
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: 'candidate',
      events: [{ type: 'system', subtype: 'init', session_id: 'candidate' }],
    }));
    vi.mocked(api.readSession).mockResolvedValueOnce({
      session: { ...second, id: 'candidate' },
      events: [{ type: 'text_delta', text: 'Other conversation' }],
    });
    vi.mocked(api.listSessions).mockResolvedValueOnce([{ ...first, id: 'actual' }, second]);
    draft('turn');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('actual'));
    expect(api.listSessions).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Other conversation')).toBeNull();
  });

  it('continues the durable sibling head and preserves a newer familiar draft', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    const next = { ...first, id: 'one-next' };
    vi.mocked(api.listSessions)
      .mockResolvedValueOnce([first, second])
      .mockResolvedValue([next, second]);
    await ready(api);
    draft('submitted');
    click('Send');
    expect(screen.getByRole('textbox')).toHaveValue('');
    draft('newer unsent');
    await act(async () =>
      run.resolve({
        runId: 'run',
        events: [{ type: 'system', subtype: 'init', session_id: next.id }],
      }),
    );
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('one-next'));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByRole('textbox')).toHaveValue('newer unsent');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0]).toMatchObject({
      familiarId: 'f',
      sessionId: 'one-next',
      prompt: 'newer unsent',
    });
  });

  it.each([false, true])(
    'continues only settled unfinished work without restoring submitted text (late Stop %s)',
    async (stop) => {
      const api = runtime();
      const pending = deferred<CovenRunResult>();
      const next = { ...first, id: 'unfinished-head', status: 'failed' };
      choice.value = { ...choice.value, maxTurns: 10 };
      const exhausted = {
        type: 'result',
        session_id: next.id,
        harness_session_id: 'engine-1',
        run_budget_version: 1,
        num_turns: 10,
        is_error: true,
        outcome: 'turn_budget_exhausted',
        turn_budget: { max_turns: 10, consumed: 10, source: 'explicit' },
        continuation: { session_id: 'engine-1', resumable: true },
      };
      const events = [
        { type: 'system', subtype: 'init', session_id: next.id },
        { type: 'text_delta', session_id: next.id, text: 'Partial work retained' },
        exhausted,
        {
          ...exhausted,
          type: 'system',
          subtype: 'run_budget',
          source: 'chat-run-budget',
          settled: true,
        },
      ];
      vi.mocked(api.listSessions)
        .mockResolvedValueOnce([first, second])
        .mockResolvedValue([next, second]);
      vi.mocked(api.readSession).mockImplementation(async (id) => ({
        session: id === next.id ? next : first,
        events: id === next.id ? events : [],
      }));
      vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
        for (const event of events) onEvent?.(event);
        return pending.promise;
      });
      await ready(api);
      draft('original work');
      click('Send');
      if (stop) click('Stop');
      else draft('newer unsent work');
      expect(screen.queryByRole('button', { name: 'Continue saved work' })).toBeNull();
      const input = vi.mocked(api.send).mock.calls[0]?.[0];
      if (!input) throw new Error('No send');
      await act(async () => pending.resolve({ runId: input.runId, sessionId: next.id, events }));
      await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
      await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('unfinished'));
      expect(screen.getByRole('textbox')).toHaveValue(stop ? '' : 'newer unsent work');
      expect(api.send).toHaveBeenCalledTimes(1);
      click('Continue saved work');
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.send).mock.calls[1]?.[0]).toMatchObject({
        sessionId: next.id,
        familiarId: 'f',
        maxTurns: 10,
        prompt:
          'Continue the unfinished work from the saved tool results without repeating completed operations.',
      });
      expect(screen.getByRole('textbox')).toHaveValue(stop ? '' : 'newer unsent work');
    },
  );

  it('does not clear a newly retyped identical message when the previous send finishes', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    draft('same message');
    click('Send');
    expect(screen.getByRole('textbox')).toHaveValue('');
    draft('same message');
    await act(async () => run.resolve({ runId: 'run', events: [] }));
    await waitFor(() => expect(screen.queryByText('Stop')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox')).toHaveValue('same message');
  });

  it('does not restore a failed message over a draft the user deliberately cleared', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    draft('submitted');
    click('Send');
    draft('replacement');
    draft('');
    await act(async () => run.reject(new Error('Provider failed')));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Provider failed'));
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('creates a fresh thread for an empty familiar with no standalone or session override', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([]);
    await ready(api);
    expect(api.readSession).not.toHaveBeenCalled();
    draft('hello');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      familiarId: 'f',
      prompt: 'hello',
    });
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).not.toHaveProperty('sessionId');
  });

  it('reconciles initialized heads on failure and never duplicates captured history', async () => {
    const api = runtime();
    const next = { ...first, id: 'failed-sibling' };
    const events: CovenRunEvent[] = [
      { type: 'system', subtype: 'init', session_id: next.id },
      { type: 'text_delta', session_id: next.id, text: 'Partial response' },
    ];
    vi.mocked(api.listSessions)
      .mockResolvedValueOnce([first, second])
      .mockResolvedValue([next, second]);
    vi.mocked(api.send).mockImplementation(async (_input, onEvent) => {
      for (const event of events) onEvent?.(event);
      throw new Error('Provider failed');
    });
    vi.mocked(api.readSession).mockImplementation(async (id) => ({
      session: id === next.id ? next : first,
      events: id === next.id ? events : [],
    }));
    await ready(api);
    draft('keep this');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    await waitFor(() => expect(screen.getAllByText('Partial response')).toHaveLength(1));
    expect(screen.getByRole('textbox')).toHaveValue('keep this');
    expect(screen.getByRole('alert')).toHaveTextContent('Provider failed');
  });

  it.each(['match', 'another chat', 'another parent'])(
    'keeps stopped history only for the observed successor (%s)',
    async (saved) => {
      const match = saved === 'match';
      const api = runtime();
      const next = { ...first, id: saved === 'another chat' ? 'unrelated' : 'observed' };
      const pending = deferred<CovenRunResult>();
      const read = deferred<{ session: CovenSession; events: CovenRunEvent[] }>();
      const prefix: CovenRunEvent[] = [
        { type: 'text_delta', text: 'Older passage', session_id: first.id },
      ];
      const events: CovenRunEvent[] = [
        { type: 'system', subtype: 'init', session_id: 'observed' },
        { type: 'text_delta', session_id: 'observed', text: 'Private partial' },
      ];
      const input: CovenRunEvent = {
        type: 'user',
        source: 'chat-input',
        session_id: 'observed',
        parent_session_id: match ? first.id : 'another-parent',
      };
      vi.mocked(api.listSessions)
        .mockResolvedValueOnce([first, second])
        .mockResolvedValue([next, second]);
      vi.mocked(api.readSession)
        .mockResolvedValueOnce({ session: first, events: prefix })
        .mockReturnValue(read.promise);
      vi.mocked(api.send).mockImplementation((_input, onEvent) => {
        for (const event of events) onEvent?.(event);
        return pending.promise;
      });
      await ready(api);
      await screen.findByText('Older passage');
      draft('keep my work');
      click('Send');
      click('Stop');
      await act(async () => pending.reject(new Error('Stopped this turn')));
      await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(2));
      if (saved !== 'another chat') {
        // The old chat stays on screen until its successor is read.
        expect(screen.getByTestId('head')).toHaveTextContent(first.id);
        expect(screen.getByText('Older passage')).toBeInTheDocument();
        expect(screen.getByText('Private partial')).toBeInTheDocument();
      } else {
        expect(screen.getByTestId('head')).toHaveTextContent(next.id);
        expect(screen.queryByText('Older passage')).not.toBeInTheDocument();
        expect(screen.queryByText('Private partial')).not.toBeInTheDocument();
      }
      const rereading = deferred<CovenSessionRead>();
      if (saved === 'another parent') vi.mocked(api.readSession).mockReturnValue(rereading.promise);
      await act(async () =>
        read.resolve({
          session: next,
          events: saved === 'another chat' ? [] : [...prefix, input, ...events],
        }),
      );
      expect(screen.getByTestId('head')).toHaveTextContent(next.id);
      expect(screen.getByRole('textbox')).toHaveValue('keep my work');
      if (match) {
        expect(screen.getAllByText('Private partial')).toHaveLength(1);
        expect(screen.getByTestId('head')).toHaveAttribute('data-parent', first.id);
      } else if (saved === 'another parent') {
        // It names a different parent, so it opens like any other chat.
        expect(screen.queryByText('Older passage')).not.toBeInTheDocument();
        expect(screen.getByTestId('head')).not.toHaveAttribute('data-parent');
        await act(async () => rereading.resolve({ session: next, events: [] }));
      } else {
        expect(screen.queryByText('Private partial')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
        expect(screen.queryByText('Stopped this turn')).not.toBeInTheDocument();
      }
      expect(api.send).toHaveBeenCalledOnce();
    },
  );

  it('blocks lifecycle changes until cancelled native work and head refresh both settle', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    const refreshed = deferred<CovenSession[]>();
    vi.mocked(api.send).mockReturnValue(run.promise);
    vi.mocked(api.listSessions)
      .mockResolvedValueOnce([first, second])
      .mockReturnValue(refreshed.promise);
    await ready(api);
    draft('work');
    click('Send');
    click('Stop');
    await waitFor(() => expect(api.cancel).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Confirmed delete' })).toBeDisabled();
    await act(async () => run.reject(new Error('Cancelled')));
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled();
    await act(async () => refreshed.resolve([{ ...first, id: 'cancelled-sibling' }, second]));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Archive' })).toBeEnabled());
    expect(screen.getByTestId('head')).toHaveTextContent('cancelled-sibling');
    expect(screen.getByRole('textbox')).toHaveValue('work');
    expect(api.changeChatLifecycle).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'retires only the failed parent read on a verified return (new alert: %s)',
    async (replaced) => {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      vi.mocked(api.send).mockReturnValue(run.promise);
      await ready(api);
      draft('work');
      click('Send');
      click('Other familiar');
      await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(second.id));
      draft('other notes');
      vi.mocked(api.readSession).mockRejectedValueOnce(new Error('Parent unavailable'));
      click('First familiar');
      expect(await screen.findByRole('alert')).toHaveTextContent('Parent unavailable');
      if (replaced) click('Open a removed familiar');
      await act(async () =>
        run.resolve({
          runId: vi.mocked(api.send).mock.calls[0]?.[0].runId ?? 'missing',
          sessionId: 'one-next',
          events: [{ type: 'system', subtype: 'init', session_id: 'one-next' }],
        }),
      );
      await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('one-next'));
      if (replaced) {
        expect(screen.getByRole('alert')).toHaveTextContent('no longer in Coven');
      } else {
        expect(screen.queryByRole('alert')).toBeNull();
      }
      expect(screen.queryByRole('button', { name: 'Reload chat' })).toBeNull();
      expect(api.listSessions).toHaveBeenCalledTimes(1);
      click('Other familiar');
      expect(screen.getByDisplayValue('other notes')).toBeVisible();
    },
  );

  it('does not pull selection back when another familiar is selected during a run', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValue(run.promise);
    await ready(api);
    draft('work');
    click('Send');
    click('Other familiar');
    // The run stays attributed to the familiar it was sent to, not the one now shown.
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    expect(screen.getByTestId('run-familiar')).toHaveTextContent('f');
    await act(async () => run.resolve({ runId: 'run', events: [] }));
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    expect(screen.getByTestId('head')).toHaveTextContent('two');
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle');
  });

  it('marks a run that ended while another familiar was shown, until that familiar is opened', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValue(run.promise);
    await ready(api);
    draft('work');
    click('Send');
    click('Other familiar');
    await act(async () => run.resolve({ runId: 'run', events: [] }));
    expect(screen.getByTestId('finished')).toHaveTextContent('{"f":"reply"}');
    click('First familiar');
    await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('f'));
    expect(screen.getByTestId('finished')).toHaveTextContent('{}');
  });

  it('restores the draft and offers one explicit retry when a run fails silently', async () => {
    const api = runtime();
    vi.mocked(api.send).mockRejectedValueOnce(new Error('  '));
    await ready(api);
    draft('say hello');
    click('Send');
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('say hello'));
    expect(screen.getByRole('alert')).toHaveTextContent('The run failed. Coven gave no reason.');
    expect(api.send).toHaveBeenCalledOnce();
    click('Try again');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0].prompt).toBe('say hello');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('preserves multiline runtime diagnostics exactly when there is a reason', async () => {
    const api = runtime();
    const report = 'Could not continue.\n  More details.';
    vi.mocked(api.send).mockRejectedValueOnce(report);
    await ready(api);
    draft('say hello');
    click('Send');
    expect((await screen.findByRole('alert')).textContent).toBe(report);
  });

  it("sends the restored draft again from the failed run's notice", async () => {
    const api = runtime();
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
    await ready(api);
    draft('work');
    click('Send');
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox')).toHaveValue('work');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    click('Try again');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0]).toMatchObject({ prompt: 'work' });
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it.each(['draft', 'quote', 'file', 'failed send'])(
    'keeps a retry after another familiar’s %s',
    async (action) => {
      const api = runtime();
      vi.mocked(api.send).mockRejectedValueOnce(new Error('first engine exited'));
      await ready(api);
      draft('first request');
      click('Send');
      await screen.findByRole('button', { name: 'Try again' });
      click('Other familiar');
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      if (action === 'file') await attachNote();
      else if (action === 'quote') click('Quote');
      else {
        draft('second request');
        if (action === 'failed send') {
          vi.mocked(api.send).mockRejectedValueOnce(new Error('second engine exited'));
          click('Send');
          await screen.findByRole('button', { name: 'Try again' });
        }
      }
      click('First familiar');
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      expect(screen.getByRole('alert')).toHaveTextContent('first engine exited');
      click('Try again');
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(action === 'failed send' ? 3 : 2));
      expect(vi.mocked(api.send).mock.calls.at(-1)?.[0]).toMatchObject({
        familiarId: 'f',
        prompt: 'first request',
      });
    },
  );

  it('does not lend a failed send’s retry to a navigation error', async () => {
    const api = runtime();
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
    await ready(api);
    draft('work');
    click('Send');
    await screen.findByRole('button', { name: 'Try again' });
    click('Open a removed familiar');
    expect(screen.getByRole('alert')).toHaveTextContent('no longer in Coven');
    expect(screen.queryByText('Try again')).toBeNull();
    click('Dismiss');
    expect(screen.getByRole('alert')).toHaveTextContent('engine exited');
    click('Try again');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
  });

  it('keeps the original retry after a rejected file pick but withdraws it after a successful pick', async () => {
    const api = runtime();
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
    await ready(api);
    draft('work');
    click('Send');
    await screen.findByRole('button', { name: 'Try again' });
    const read = startFileRead('lost.txt');
    expect(screen.queryByText('Try again')).toBeNull();
    await act(async () => read.reject(new Error('moved')));
    expect(screen.getByRole('alert')).toHaveTextContent('lost.txt');
    click('Dismiss');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    await attachNote();
    expect(screen.queryByText('Try again')).toBeNull();
    expect(api.send).toHaveBeenCalledOnce();
  });

  it('does not offer Try again once the reader has typed or edited since the failed send', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    draft('work');
    click('Send');
    draft('a new idea');
    await act(async () => run.reject(new Error('engine exited')));
    await screen.findByRole('alert');
    // The new draft is the reader's; the failed input was not restored over it.
    expect(screen.getByRole('textbox')).toHaveValue('a new idea');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    // And an edit after a restore withdraws the offer too.
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited again'));
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    await screen.findByRole('button', { name: 'Try again' });
    draft('a new idea, edited');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it("records how the shown familiar's most recent run ended", async () => {
    const api = runtime();
    await ready(api);
    expect(screen.getByTestId('last-run')).toHaveTextContent('none');
    draft('work');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('reply'));
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
    draft('more');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('error'));
    // Another familiar has no run of its own yet.
    click('Other familiar');
    await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('g'));
    expect(screen.getByTestId('last-run')).toHaveTextContent('none');
    // The account describes this window, so a refresh keeps it.
    click('First familiar');
    await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('error'));
    click('Refresh');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByTestId('last-run')).toHaveTextContent('error');
  });

  it('measures a run to its own end, not to the end of the session reload that follows', async () => {
    const api = runtime();
    const reload = deferred<CovenSession[]>();
    vi.mocked(api.listSessions)
      .mockResolvedValueOnce([first, second])
      .mockReturnValueOnce(reload.promise);
    await ready(api);
    draft('work');
    click('Send');
    // The run has finished; the reload has not. Its duration is already fixed,
    // so ten seconds of reload latency must not reach the account.
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 10_000);
      await act(async () => reload.resolve([first, second]));
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('reply'));
    expect(screen.getByTestId('last-run-ms')).toHaveTextContent('quick');
  });

  it('reports a partial history as a notice, not as an error', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockImplementation(async (id: string) => ({
      session: id === 'two' ? second : { ...first, id },
      events: [],
      hasMore: id === 'one',
    }));
    await ready(api);
    expect(screen.getByTestId('partial')).toHaveTextContent('true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    click('Other familiar');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('two'));
    expect(screen.getByTestId('partial')).toHaveTextContent('false');
  });

  it.each([new Error(''), '  \n', undefined, { private: 'fixture' }])(
    'keeps a failed history read visible without a reason (%#)',
    async (reason) => {
      const api = runtime();
      vi.mocked(api.readSession).mockRejectedValueOnce(reason);
      await act(async () => {
        render(<ChatApp runtime={api} />);
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not load this chat. Coven gave no reason.',
      );
      click('Reload chat');
      await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      expect(api.send).not.toHaveBeenCalled();
    },
  );

  it('offers to read the history again after a failed read, and only then', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockRejectedValueOnce(new Error('transcript locked'));
    await act(async () => {
      render(<ChatApp runtime={api} />);
    });
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('transcript locked');
    click('Reload chat');
    await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Reload chat' })).not.toBeInTheDocument();
  });

  it('keeps Reload chat when the current row is selected again after a failed read', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockRejectedValueOnce(new Error('History unavailable'));
    await ready(api);
    await screen.findByRole('alert');
    click('First familiar');
    expect(screen.getByRole('alert')).toHaveTextContent('History unavailable');
    click('Reload chat');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(api.readSession).toHaveBeenLastCalledWith('one');
  });

  it('retries a failed history read on Restore and still offers recovery if it fails again', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([first, { ...second, archived: true }]);
    await ready(api);
    vi.mocked(api.readSession)
      .mockRejectedValueOnce(new Error('Archived history unavailable'))
      .mockRejectedValueOnce(new Error('Restored history unavailable'))
      .mockResolvedValueOnce({
        session: second,
        events: [{ type: 'text_delta', session_id: second.id, text: 'Saved reply' }],
      });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show archived' }));
    await screen.findByText('Archived history unavailable', { selector: '[role="alert"]' });
    click('Restore');
    await screen.findByText('Restored history unavailable', { selector: '[role="alert"]' });
    expect(screen.getByTestId('head')).toHaveTextContent('two');
    click('Reload chat');
    expect(await screen.findByText('Saved reply')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('withdraws Reload chat once the read error is dismissed or replaced by another error', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockRejectedValueOnce(new Error('transcript locked'));
    await act(async () => {
      render(<ChatApp runtime={api} />);
    });
    await screen.findByRole('button', { name: 'Reload chat' });
    click('Dismiss');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload chat' })).not.toBeInTheDocument();
    // An unrelated failure afterwards must not resurrect the read offer.
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
    draft('work');
    click('Send');
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('engine exited');
    expect(screen.queryByRole('button', { name: 'Reload chat' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('reads further back on request, keeping the transcript on screen until it arrives', async () => {
    const api = runtime();
    const older = deferred<CovenSessionRead>();
    const newest = { type: 'output', text: 'newest turn', session_id: 'one' } as CovenRunEvent;
    const earlier = { type: 'output', text: 'earlier turn', session_id: 'one' } as CovenRunEvent;
    vi.mocked(api.readSession).mockImplementation(async (id: string, depth?: number) => {
      if (id === 'two') return { session: second, events: [] };
      if ((depth ?? 1) === 1) return { session: { ...first, id }, events: [newest], hasMore: true };
      return older.promise;
    });
    await ready(api);
    expect(screen.getByTestId('partial')).toHaveTextContent('true');
    click('Load earlier turns');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith('one', 2));
    // Still showing what was there while the longer history loads.
    expect(screen.getByText('newest turn')).toBeInTheDocument();
    await act(async () =>
      older.resolve({ session: first, events: [earlier, newest], hasMore: false }),
    );
    expect(screen.getByText('earlier turn')).toBeInTheDocument();
    expect(screen.getByTestId('partial')).toHaveTextContent('false');
    expect(screen.queryByRole('button', { name: 'Load earlier turns' })).not.toBeInTheDocument();
    // Another chat starts from the usual budget.
    click('Other familiar');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith('two'));
  });

  it('clears another familiar’s transcript while returning to expanded history', async () => {
    const api = runtime();
    const returning = deferred<CovenSessionRead>();
    vi.mocked(api.readSession)
      .mockResolvedValueOnce({ session: first, events: [], hasMore: true })
      .mockResolvedValueOnce({
        session: first,
        events: [{ type: 'output', text: 'Older passage' }],
      })
      .mockResolvedValueOnce({
        session: second,
        events: [{ type: 'output', text: 'Private second reply' }],
      })
      .mockReturnValueOnce(returning.promise);
    await ready(api);
    click('Load earlier turns');
    await screen.findByText('Older passage');
    click('Other familiar');
    await screen.findByText('Private second reply');
    click('First familiar');
    await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(4));
    expect(screen.queryByText('Private second reply')).toBeNull();
    expect(api.readSession).toHaveBeenLastCalledWith(first.id);
    await act(async () => returning.reject(new Error('Cannot read')));
    expect(screen.queryByText('Private second reply')).toBeNull();
  });

  it.each([
    ['the earlier turns it kept', true, 2],
    ['the usual depth when it had nothing to keep', false, 1],
  ])(
    'returns to a replying chat at %s, and reads the saved turn that far back',
    async (_name, kept, onReturn) => {
      const api = runtime();
      const next = { ...first, id: 'saved' };
      const sending = deferred<void>();
      vi.mocked(api.readSession).mockImplementation(async (id, depth) => ({
        session: id === next.id ? next : id === second.id ? second : first,
        events:
          kept && depth === 2
            ? [{ type: 'output', text: 'Earlier turn', session_id: first.id }]
            : [],
        hasMore: true,
      }));
      vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => {
        await sending.promise;
        return {
          runId,
          sessionId: next.id,
          events: [{ type: 'system', subtype: 'init', session_id: next.id }],
        };
      });
      await ready(api);
      click('Load earlier turns');
      await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(first.id, 2));
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      const shown = () => screen.queryAllByText('Earlier turn').length;
      expect(shown()).toBe(kept ? 1 : 0);
      draft('keep reading');
      click('Send');
      click('Other familiar');
      expect(shown()).toBe(0);
      click('First familiar');
      expect(shown()).toBe(kept ? 1 : 0);
      await act(async () => sending.resolve());
      await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
      expect(api.readSession).toHaveBeenCalledWith(next.id, onReturn, first.id);
      expect(shown()).toBe(kept ? 1 : 0);
    },
  );

  it('keeps the requested depth on the single parent-verified successor read', async () => {
    const api = runtime();
    const next = { ...first, id: 'saved' };
    vi.mocked(api.readSession).mockImplementation(async (id, depth) => ({
      session: id === next.id ? next : first,
      events: depth === 2 ? [{ type: 'output', text: 'Earlier turn', session_id: first.id }] : [],
      hasMore: true,
    }));
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    await ready(api);
    click('Load earlier turns');
    await screen.findByText('Earlier turn');
    draft('keep reading');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(screen.getByTestId('head')).toHaveAttribute('data-parent', first.id);
    expect(api.readSession).toHaveBeenLastCalledWith(next.id, 2, first.id);
    expect(api.readSession).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Earlier turn')).toBeVisible();
  });

  it('publishes verifiedParent after a deferred successor read and clears it on familiar navigation', async () => {
    const api = runtime();
    const next = { ...first, id: 'saved' };
    const successorRead = deferred<CovenSessionRead>();
    vi.mocked(api.readSession).mockImplementation((id, depth, parent) => {
      if (id === next.id && parent === first.id) return successorRead.promise;
      return Promise.resolve({
        session: id === second.id ? second : first,
        events: depth === 2 ? [{ type: 'output', text: 'Earlier turn', session_id: first.id }] : [],
        hasMore: id === first.id,
      });
    });
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    await ready(api);
    click('Load earlier turns');
    await screen.findByText('Earlier turn');
    draft('keep reading');
    click('Send');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith(next.id, 2, first.id));
    // While the deferred successor read is in flight, the current transcript remains visible.
    expect(screen.getByTestId('head')).toHaveTextContent(first.id);
    expect(screen.getByText('Earlier turn')).toBeVisible();

    await act(async () =>
      successorRead.resolve({
        session: next,
        events: [
          { type: 'output', text: 'Earlier turn', session_id: first.id },
          { type: 'output', text: 'Saved reply', session_id: next.id },
        ],
        hasMore: true,
      }),
    );
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(screen.getByTestId('head')).toHaveAttribute('data-parent', first.id);
    expect(screen.getByText('Earlier turn')).toBeVisible();
    expect(screen.getByText('Saved reply')).toBeVisible();

    // Navigating to another familiar clears verifiedParent so the view resets to latest.
    click('Other familiar');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(second.id));
    expect(screen.getByTestId('head')).not.toHaveAttribute('data-parent');
  });

  it('ignores a deferred successor read that finishes after navigating to another familiar', async () => {
    const api = runtime();
    const next = { ...first, id: 'saved' };
    const successorRead = deferred<CovenSessionRead>();
    vi.mocked(api.readSession).mockImplementation((id, _depth, parent) => {
      if (id === next.id && parent === first.id) return successorRead.promise;
      return Promise.resolve({
        session: id === second.id ? second : first,
        events:
          id === second.id
            ? [{ type: 'output', text: 'Second familiar chat', session_id: second.id }]
            : [],
      });
    });
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: next.id,
      events: [{ type: 'system', subtype: 'init', session_id: next.id }],
    }));
    await ready(api);
    draft('in flight');
    click('Send');
    await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith(next.id, 1, first.id));
    click('Other familiar');
    await screen.findByText('Second familiar chat');

    await act(async () =>
      successorRead.resolve({
        session: next,
        events: [{ type: 'output', text: 'Late saved reply', session_id: next.id }],
      }),
    );
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    expect(screen.getByTestId('head')).toHaveTextContent(second.id);
    expect(screen.getByTestId('head')).not.toHaveAttribute('data-parent');
    expect(screen.queryByText('Late saved reply')).toBeNull();
  });

  it('stops offering earlier turns at the deepest read', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockImplementation(async (id: string) => ({
      session: id === 'two' ? second : { ...first, id },
      events: [],
      hasMore: id === 'one',
    }));
    await ready(api);
    for (const depth of [2, 3, 4]) {
      click('Load earlier turns');
      await waitFor(() => expect(api.readSession).toHaveBeenLastCalledWith('one', depth));
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    }
    expect(screen.queryByRole('button', { name: 'Load earlier turns' })).not.toBeInTheDocument();
    expect(screen.getByTestId('partial')).toHaveTextContent('true');
  });

  it('marks a failed run as failed and leaves no marker for a run the reader is watching', async () => {
    const api = runtime();
    const failing = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(failing.promise);
    await ready(api);
    draft('work');
    click('Send');
    click('Other familiar');
    await act(async () => failing.reject(new Error('engine exited')));
    expect(screen.getByTestId('finished')).toHaveTextContent('{"f":"error"}');
    // A run that ends on the familiar being shown needs no reminder.
    const watched = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(watched.promise);
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    draft('more');
    click('Send');
    await act(async () => watched.resolve({ runId: 'run-2', events: [] }));
    expect(screen.getByTestId('finished')).toHaveTextContent('{"f":"error"}');
  });

  it('keeps history recoverable when archive also fails', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockRejectedValueOnce(new Error('History offline'));
    vi.mocked(api.changeChatLifecycle).mockRejectedValueOnce(new Error('Archive refused'));
    await ready(api);
    click('Archive');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Archive refused'));
    click('Reload chat');
    await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(2));
    expect(api.readSession).toHaveBeenLastCalledWith(first.id);
  });

  it('withdraws the active chat refusal on switching to archived conversations', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([first, { ...second, archived: true }]);
    vi.mocked(api.changeChatLifecycle).mockRejectedValueOnce(new Error('Archive refused'));
    await ready(api);
    click('Archive');
    expect(await screen.findByRole('alert')).toHaveTextContent('Archive refused');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show archived' }));
    expect(screen.getByTestId('head')).toHaveTextContent(second.id);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('locks the replacement chat immediately after archive until its history arrives', async () => {
    const api = runtime();
    await ready(api);
    const saved = deferred<CovenSessionRead>();
    vi.mocked(api.readSession).mockReturnValueOnce(saved.promise);
    counters.observe.mockClear();
    click('Archive');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(second.id));
    expect(counters.observe.mock.calls.find(([id]) => id === second.id)).toEqual([second.id, true]);
    await act(async () => saved.resolve({ session: second, events: [] }));
    expect(screen.getByRole('textbox')).toBeEnabled();
  });

  it.each(['Archive', 'Restore', 'Confirmed delete'])(
    'explains a blank %s refusal and permits a fresh attempt',
    async (action) => {
      const api = runtime();
      vi.mocked(api.listSessions).mockResolvedValue([first, { ...second, archived: true }]);
      vi.mocked(api.changeChatLifecycle).mockRejectedValueOnce(new Error('  '));
      await ready(api);
      if (action === 'Restore') {
        fireEvent.click(screen.getByRole('checkbox', { name: 'Show archived' }));
        await waitFor(() => expect(screen.getByRole('button', { name: action })).toBeEnabled());
      }
      await act(async () => click(action));
      expect(screen.getByRole('alert')).toHaveTextContent(/Coven gave no reason/);
      await act(async () => click(action));
      expect(api.changeChatLifecycle).toHaveBeenCalledTimes(2);
    },
  );

  it('archives a familiar and keeps it hidden after refresh without changing its history', async () => {
    const api = runtime();
    let stored = [first, second];
    vi.mocked(api.listSessions).mockImplementation(async () => stored);
    vi.mocked(api.changeChatLifecycle).mockImplementation(async (id, state) => {
      stored = stored.map((session) =>
        session.id === id ? { ...session, archived: state === 'archived' } : session,
      );
    });
    await ready(api);
    draft('archived draft');
    click('Archive');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'First familiar' })).not.toBeInTheDocument(),
    );
    click('Refresh');
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'First familiar' })).not.toBeInTheDocument();
    expect(api.changeChatLifecycle).toHaveBeenCalledExactlyOnceWith('one', 'archived');
    expect(stored.find((session) => session.id === 'one')).toEqual({ ...first, archived: true });
  });

  it('keeps a restored familiar selected and lists it with the active chats (#806)', async () => {
    const api = runtime();
    let stored = [first, { ...second, archived: true }];
    vi.mocked(api.listSessions).mockImplementation(async () => stored);
    vi.mocked(api.changeChatLifecycle).mockImplementation(async (id, state) => {
      stored = stored.map((session) =>
        session.id === id ? { ...session, archived: state === 'archived' } : session,
      );
    });
    vi.mocked(api.readSession).mockImplementation(async (id) => ({
      session: id === second.id ? second : first,
      events: id === second.id ? [{ type: 'text_delta', session_id: id, text: 'Saved reply' }] : [],
    }));
    await ready(api);
    expect(screen.queryByRole('button', { name: 'Other familiar' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show archived' }));
    await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('g'));
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(await screen.findByText('Saved reply')).toBeInTheDocument();
    click('Restore');
    await waitFor(() =>
      expect(api.changeChatLifecycle).toHaveBeenCalledExactlyOnceWith('two', 'active'),
    );
    // The familiar just restored stays selected and can be messaged at once…
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    expect(screen.getByTestId('head')).toHaveTextContent('two');
    expect(screen.getByText('Saved reply')).toBeInTheDocument();
    expect(api.readSession).toHaveBeenCalledTimes(2);
    // …and the list is back to the active chats, where it now appears.
    expect(screen.getByRole('checkbox', { name: 'Show archived' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Other familiar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'First familiar' })).toBeInTheDocument();
  });

  it('deletes the app thread but retains the familiar and starts fresh after reload', async () => {
    const api = runtime();
    let stored = [first, second];
    vi.mocked(api.listSessions).mockImplementation(async () => stored);
    vi.mocked(api.changeChatLifecycle).mockImplementation(async (id) => {
      stored = stored.filter((session) => session.id !== id);
    });
    const view = await ready(api);
    draft('delete this draft');
    click('Confirmed delete');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(''));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Confirmed delete' })).toBeDisabled(),
    );
    expect(screen.getByRole('button', { name: 'First familiar' })).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE)).not.toContain('delete this draft');
    expect(api.cancel).not.toHaveBeenCalled();
    view.unmount();
    await ready(api);
    draft('fresh message');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).not.toHaveProperty('sessionId');
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({ familiarId: 'f' });
  });

  it('retains state on lifecycle failure and prevents duplicate or competing mutations', async () => {
    const api = runtime();
    const pending = deferred<void>();
    vi.mocked(api.changeChatLifecycle).mockReturnValue(pending.promise);
    await ready(api);
    draft('retained');
    click('Archive');
    click('Archive');
    click('Other familiar');
    expect(screen.getByTestId('familiar')).toHaveTextContent('f');
    expect(screen.getByRole('textbox')).toBeDisabled();
    await act(async () => pending.reject(new Error('Storage full')));
    expect(api.changeChatLifecycle).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox')).toHaveValue('retained');
    expect(screen.getByRole('alert')).toHaveTextContent('Storage full');
  });

  it('fails closed when canonical refresh fails instead of resuming a stale head', async () => {
    const api = runtime();
    vi.mocked(api.listSessions)
      .mockResolvedValueOnce([first, second])
      .mockRejectedValue(new Error('Missing canonical metadata'));
    await ready(api);
    draft('work');
    click('Send');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Refresh local data in the details panel before sending again',
      ),
    );
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(api.send).toHaveBeenCalledOnce();
    // The stale thread must not stay mutable while the runtime is unavailable.
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirmed delete' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await act(async () => {});
    expect(api.changeChatLifecycle).not.toHaveBeenCalled();
  });

  it('keeps other familiars usable while the recorded chat is unavailable and recovers its draft', async () => {
    const api = runtime();
    const unavailable = {
      id: first.id,
      familiarId: 'f',
      title: 'Unavailable chat',
      archived: false,
      unavailable: true as const,
    };
    vi.mocked(api.listSessions)
      .mockResolvedValueOnce([first, second])
      .mockResolvedValueOnce([unavailable, second])
      .mockResolvedValueOnce([unavailable, second]);
    vi.mocked(api.send).mockRejectedValueOnce(new Error('Coven could not open the chat'));
    await ready(api);
    draft('retained message');
    click('Send');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent("Coven couldn't load this chat"),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Refresh local data in the details panel to try again',
    );
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('textbox')).toHaveValue('retained message');
    expect(screen.getByTestId('head')).toHaveTextContent('one');

    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    draft('send to the other familiar');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0]).toMatchObject({
      familiarId: 'g',
      sessionId: 'two',
    });

    click('First familiar');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    click('Refresh');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByRole('textbox')).toHaveValue('retained message');
    expect(screen.getByTestId('head')).toHaveTextContent('one');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.send).mock.calls[2]?.[0]).toMatchObject({
      familiarId: 'f',
      sessionId: 'one',
      prompt: 'retained message',
    });
  });

  it('disables lifecycle controls when a manual refresh fails after a successful load', async () => {
    const api = runtime();
    vi.mocked(api.listFamiliars)
      .mockResolvedValueOnce([{ id: 'f', name: 'first', displayName: 'First familiar' }])
      .mockRejectedValue(new Error('Discovery failed'));
    await ready(api);
    expect(screen.getByRole('button', { name: 'Archive' })).toBeEnabled();
    click('Refresh');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Discovery failed'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirmed delete' })).toBeDisabled();
  });

  it('ignores stale reads after switching familiars', async () => {
    const api = runtime();
    const pending = deferred<CovenSessionRead>();
    vi.mocked(api.readSession)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ session: second, events: [] });
    render(<ChatApp runtime={api} />);
    await screen.findByRole('button', { name: 'Other familiar' });
    click('Other familiar');
    await act(async () =>
      pending.resolve({ session: first, events: [{ type: 'text_delta', text: 'Stale response' }] }),
    );
    expect(screen.queryByText('Stale response')).not.toBeInTheDocument();
  });

  it.each(['deleted', 'replaced'])(
    'keeps failed files pending review when the original head was %s',
    async (ending) => {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      const next = ending === 'deleted' ? [] : [{ ...first, id: 'another-writer' }];
      vi.mocked(api.listSessions)
        .mockResolvedValueOnce([first, second])
        .mockResolvedValue([...next, second]);
      vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
        onEvent?.({ type: 'system', subtype: 'init', session_id: 'interrupted' });
        onEvent?.({ type: 'text_delta', session_id: 'interrupted', text: 'Old incomplete output' });
        return run.promise;
      });
      await ready(api);
      await attachNote();
      draft('keep my note');
      click('Send');
      click('Stop');
      await act(async () => run.reject(new Error('Stopped')));
      await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
      expect(screen.getByRole('textbox')).toHaveValue('keep my note');
      expect(screen.getByRole('button', { name: 'note.txt' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Use files' })).toBeInTheDocument();
      expect(screen.queryByText('Try again')).toBeNull();
      expect(screen.queryByText('Old incomplete output')).toBeNull();
      click('Send');
      expect(api.send).toHaveBeenCalledOnce();
      click('note.txt');
      click('Send');
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.send).mock.calls[1]?.[0].attachments).toBeUndefined();
    },
  );

  it.each([false, true])(
    'keeps an untouched retry when the failed run started the next saved chat (edited %s)',
    async (edited) => {
      const api = runtime();
      await ready(api);
      const sibling = { ...first, id: 'initialized', status: 'failed' };
      const pending = deferred<CovenRunResult>();
      vi.mocked(api.listSessions).mockResolvedValueOnce([sibling, second]);
      vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
        onEvent?.({ type: 'system', subtype: 'init', session_id: sibling.id });
        return pending.promise;
      });
      await attachNote();
      draft('same input');
      click('Send');
      if (edited) draft('a different message');
      await act(async () => pending.reject(new Error('engine failed')));
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      expect(screen.getByTestId('head')).toHaveTextContent(sibling.id);
      if (edited) {
        expect(screen.queryByText('Try again')).toBeNull();
        click('Send');
        expect(api.send).toHaveBeenCalledOnce();
        click('Use files');
        click('Send');
      } else {
        expect(screen.queryByText('Use files')).toBeNull();
        click('Try again');
      }
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.send).mock.calls[1]?.[0].attachments).toHaveLength(1);
    },
  );

  it.each(['refresh', 'phone deletion', 'background deletion'])(
    'checks restored files again after %s',
    async (source) => {
      const api = runtime();
      let receive: (value: import('../lib/companion-runs').CompanionRunEvent) => void = () => {};
      await act(async () => {
        render(
          <ChatApp
            runtime={api}
            observePhoneRuns={async (callback) => {
              receive = callback;
              return () => {};
            }}
          />,
        );
      });
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      vi.mocked(api.send).mockImplementationOnce(async (_input, onEvent) => {
        onEvent?.({ type: 'text_delta', session_id: first.id, text: 'Old incomplete output' });
        throw new Error('engine failed');
      });
      await attachNote();
      draft('keep my note');
      click('Send');
      await screen.findByText('Try again');
      expect(screen.queryByText('Use files')).toBeNull();
      const replaced = source === 'refresh';
      vi.mocked(api.listSessions).mockResolvedValue(
        replaced ? [{ ...first, id: 'replacement' }, second] : [second],
      );
      if (source === 'background deletion') click('Other familiar');
      if (replaced) click('Refresh');
      else
        await act(async () => receive({ runId: 'remote', familiarId: 'f', status: 'completed' }));
      if (source === 'background deletion') {
        await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(second.id, 1));
        expect(screen.getByTestId('head')).toHaveTextContent(second.id);
        click('First familiar');
      }
      await waitFor(() => expect(screen.getByTestId('head').textContent).not.toBe(first.id));
      expect(screen.queryByText('Old incomplete output')).toBeNull();
      expect(screen.queryByText('Try again')).toBeNull();
      expect(screen.getByRole('textbox')).toHaveValue('keep my note');
      expect(screen.getByText('Use files')).toBeInTheDocument();
      click('Send');
      expect(api.send).toHaveBeenCalledOnce();
      click('Use files');
      click('Send');
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.send).mock.calls[1]?.[0].attachments).toHaveLength(1);
    },
  );

  it.each(['startup', 'refresh'])('locks the first listed head during %s', async (phase) => {
    const api = runtime();
    if (phase === 'refresh') await ready(api);
    const next = { ...first, id: 'awaiting-archive-check' };
    const reading = deferred<CovenSessionRead>();
    vi.mocked(api.listSessions).mockResolvedValueOnce([next, second]);
    vi.mocked(api.readSession).mockReturnValueOnce(reading.promise);
    counters.observe.mockClear();
    if (phase === 'refresh') click('Refresh');
    else render(<ChatApp runtime={api} />);
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
    expect(counters.observe.mock.calls.find(([id]) => id === next.id)).toEqual([next.id, true]);
    await act(async () => reading.resolve({ session: { ...next, cliArchived: true }, events: [] }));
    expect(screen.getByRole('textbox')).toBeDisabled();
  });

  it.each(['failed reply', 'familiar switch', 'phone run'])(
    'locks the changed head on its first commit after a %s',
    async (reason) => {
      const api = runtime();
      const reading = deferred<CovenSessionRead>();
      let phone!: (value: import('../lib/companion-runs').CompanionRunEvent) => void;
      render(
        <ChatApp
          runtime={api}
          observePhoneRuns={async (callback) => {
            phone = callback;
            return () => {};
          }}
        />,
      );
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      const next = reason === 'familiar switch' ? second : { ...first, id: 'changed' };
      vi.mocked(api.readSession).mockReturnValueOnce(reading.promise);
      counters.observe.mockClear();
      if (reason === 'failed reply') {
        vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
        vi.mocked(api.listSessions).mockResolvedValueOnce([next, second]);
        draft('restore after error');
        click('Send');
      } else if (reason === 'phone run') {
        vi.mocked(api.listSessions).mockResolvedValueOnce([next, second]);
        await act(async () => phone({ runId: 'remote', familiarId: 'f', status: 'completed' }));
      } else {
        click('Other familiar');
      }
      await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
      expect(counters.observe.mock.calls.find(([id]) => id === next.id)).toEqual([next.id, true]);
      await act(async () => reading.resolve({ session: next, events: [] }));
      expect(screen.getByRole('textbox')).toBeEnabled();
    },
  );

  it('keeps the draft editable after Stop until a different saved chat has to load', async () => {
    const api = runtime();
    const pending = deferred<CovenRunResult>();
    const listing = deferred<CovenSession[]>();
    const reading = deferred<CovenSessionRead>();
    const next = { ...first, id: 'stopped', status: 'failed' };
    await ready(api);
    vi.mocked(api.send).mockReturnValueOnce(pending.promise);
    vi.mocked(api.listSessions).mockReturnValueOnce(listing.promise);
    vi.mocked(api.readSession).mockReturnValueOnce(reading.promise);
    draft('restore on stop');
    click('Send');
    click('Stop');
    expect(screen.getByRole('textbox')).toBeEnabled();
    draft('typed while stopping');
    await act(async () => pending.reject(new Error('Cancelled')));
    expect(screen.getByTestId('checking')).toHaveTextContent('true');
    expect(screen.getByRole('textbox')).toBeEnabled();
    draft('typed while checking');
    const file = new File(['abc'], 'blocked.txt');
    fireEvent.change(screen.getByLabelText('Attach'), { target: { files: [file] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Wait for Chat to finish checking');
    await act(async () => listing.resolve([next, second]));
    expect(screen.getByRole('textbox')).toBeDisabled();
    await act(async () => reading.resolve({ session: next, events: [] }));
    expect(screen.getByRole('textbox')).toBeEnabled();
    expect(screen.getByRole('textbox')).toHaveValue('typed while checking');
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    'unlocks after a stopped turn settles ahead of an older read (chat saved %s)',
    async (saves) => {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      const older = deferred<CovenSessionRead>();
      const next = saves ? { ...first, id: 'saved-stop', status: 'failed' } : first;
      await ready(api);
      vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
        if (saves) onEvent?.({ type: 'system', subtype: 'init', session_id: next.id });
        return run.promise;
      });
      draft('work');
      click('Send');
      click('Other familiar');
      await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(second.id));
      vi.mocked(api.readSession).mockReturnValueOnce(older.promise);
      click('First familiar');
      vi.mocked(api.listSessions).mockResolvedValue([next, second]);
      vi.mocked(api.readSession).mockResolvedValueOnce({
        session: next,
        events: [
          {
            type: 'user',
            source: 'chat-input',
            session_id: next.id,
            parent_session_id: first.id,
          },
        ],
      });
      await act(async () => run.reject(new Error('Stopped')));
      if (!saves) await act(async () => older.resolve({ session: first, events: [] }));
      await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
      expect(screen.getByTestId('head')).toHaveTextContent(next.id);
      expect(screen.getByRole('textbox')).toBeEnabled();
      expect(counters.observe.mock.calls.at(-1)).toEqual([next.id, false]);
    },
  );

  // Coven moves the familiar to the reply's new chat as soon as the run starts,
  // and from then on refuses to read the one this window is still showing.
  it.each(['finishes', 'fails'])(
    'shows the conversation again on return to a familiar that is still replying, then %s',
    async (ending) => {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      const next = {
        ...first,
        id: 'reply-chat',
        status: ending === 'fails' ? 'failed' : 'completed',
      };
      let moved = false;
      vi.mocked(api.readSession).mockImplementation(async (id) => {
        if (id === second.id)
          return { session: second, events: [{ type: 'text_delta', text: 'Other history' }] };
        if (id === next.id)
          return {
            session: next,
            events: [
              {
                type: 'user',
                source: 'chat-input',
                session_id: next.id,
                parent_session_id: first.id,
              },
              { type: 'text_delta', text: 'Saved history' },
            ],
          };
        if (moved) throw new Error("This conversation is no longer this familiar's current chat.");
        return {
          session: first,
          events: [{ type: 'text_delta', text: 'Earlier history' }],
          hasMore: true,
        };
      });
      vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
        moved = true;
        onEvent?.({ type: 'system', subtype: 'init', session_id: 'reply-chat' });
        onEvent?.({ type: 'text_delta', session_id: 'reply-chat', text: 'Live reply' });
        return run.promise;
      });
      await ready(api);
      await screen.findByText(/Earlier history/);
      draft('work');
      click('Send');
      await screen.findByText(/Live reply/);
      for (let visit = 0; visit < 2; visit++) {
        click('Other familiar');
        expect(screen.queryByText(/Earlier history/)).not.toBeInTheDocument();
        if (visit) await screen.findByText(/Other history/);
        click('First familiar');
        expect(screen.getByText(/Earlier history/)).toBeInTheDocument();
        expect(screen.getByText(/Live reply/)).toBeInTheDocument();
        expect(screen.getByTestId('partial')).toHaveTextContent('true');
        expect(screen.queryByText(/Other history/)).not.toBeInTheDocument();
        await act(async () => undefined);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('textbox')).toBeEnabled();
      }
      vi.mocked(api.listSessions).mockResolvedValue([next, second]);
      await act(async () => {
        if (ending === 'fails') run.reject(new Error('Engine failed'));
        else
          run.resolve({
            runId: vi.mocked(api.send).mock.calls[0]?.[0].runId ?? '',
            sessionId: next.id,
            events: [
              { type: 'system', subtype: 'init', session_id: next.id },
              { type: 'result', session_id: next.id, is_error: false },
            ],
          });
      });
      await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(next.id));
      expect(screen.getAllByText(/Saved history/)).toHaveLength(1);
      expect(screen.queryByText(/Earlier history|Live reply/)).not.toBeInTheDocument();
      expect(screen.getByRole('textbox')).toBeEnabled();
    },
  );

  // Something may have been added to the saved chat since the reader left it.
  it('reads the whole chat when a reply the reader came back to is saved', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    const next = { ...first, id: 'reply-chat', status: 'completed' };
    vi.mocked(api.readSession).mockImplementation(async (id) => ({
      session: id === next.id ? next : id === second.id ? second : first,
      events: [{ type: 'text_delta', text: `History of ${id}` }],
    }));
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    await screen.findByText(`History of ${first.id}`);
    draft('work');
    click('Send');
    click('Other familiar');
    click('First familiar');
    await act(async () =>
      run.resolve({
        runId: vi.mocked(api.send).mock.calls[0]?.[0].runId ?? '',
        sessionId: next.id,
        events: [{ type: 'system', subtype: 'init', session_id: next.id }],
      }),
    );
    await screen.findByText(`History of ${next.id}`);
    expect(api.readSession).toHaveBeenCalledWith(next.id, 1, first.id);
    expect(api.readSession).not.toHaveBeenCalledWith(next.id, 1, first.id, { tailOnly: true });
  });

  describe('returning while Coven refuses to read the chat the run started from', () => {
    /** Coven moves `parent`'s familiar on as the run starts, and refuses to read it after that. */
    function moving(
      parent: CovenSession,
      history = (id: string) => [{ type: 'text_delta', text: `History of ${id}` }],
    ) {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      const state = { moved: false };
      vi.mocked(api.readSession).mockImplementation(async (id) => {
        if (id === parent.id && state.moved)
          throw new Error("This conversation is no longer this familiar's current chat.");
        return { session: id === second.id ? second : first, events: history(id) };
      });
      vi.mocked(api.send).mockImplementation((_input, onEvent) => {
        state.moved = true;
        onEvent?.({ type: 'system', subtype: 'init', session_id: 'reply-chat' });
        onEvent?.({ type: 'text_delta', session_id: 'reply-chat', text: 'Live reply' });
        return run.promise;
      });
      return { api, run, state };
    }

    it('shows the reply after a handoff left before its chat was read, then the chat if it fails', async () => {
      const { api, run, state } = moving(second);
      const read = vi.mocked(api.readSession).getMockImplementation();
      const slow = deferred<void>();
      vi.mocked(api.readSession).mockImplementation(async (id, ...rest) => {
        if (id === second.id && !state.moved) await slow.promise;
        if (!read) throw new Error('No reader');
        return read(id, ...rest);
      });
      await ready(api);
      click('Hand off to other');
      await waitFor(() => expect(api.send).toHaveBeenCalled());
      click('First familiar');
      await screen.findByText('History of one');
      click('Other familiar');
      await screen.findByText(/Live reply/);
      await act(async () => undefined);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText('History of one')).not.toBeInTheDocument();
      // Coven didn't move the familiar after all: the chat it still has is read.
      state.moved = false;
      slow.resolve();
      await act(async () => run.reject(new Error('Engine failed')));
      await screen.findByText(/History of two/);
      expect(screen.getByRole('textbox')).toBeEnabled();
    });

    it('returns to a chat with no messages without an error', async () => {
      const { api } = moving(first, () => []);
      await ready(api);
      draft('work');
      click('Send');
      click('Other familiar');
      await act(async () => undefined);
      click('First familiar');
      await screen.findByText(/Live reply/);
      await act(async () => undefined);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('textbox')).toBeEnabled();
    });

    it('keeps the conversation when a Decline is answered after the next message was sent', async () => {
      const { api } = moving(first);
      const declining = deferred<void>();
      vi.mocked(api.decline).mockReturnValue(declining.promise);
      vi.mocked(api.pendingApprovals).mockResolvedValue([
        { id: 'r', familiarId: 'f', summary: 'Create probe.txt', requestedAt: 1, expiresAt: 2 },
      ]);
      await ready(api);
      await screen.findByText('History of one');
      fireEvent.click(await screen.findByRole('button', { name: 'Decline Create probe.txt' }));
      draft('work');
      click('Send');
      await screen.findByText(/Live reply/);
      await act(async () => declining.resolve());
      await act(async () => undefined);
      expect(screen.getByText(/History of one/)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('keeps the conversation when a Decline elsewhere is answered after the return', async () => {
      const { api } = moving(first);
      const approval = {
        id: 'request-1',
        familiarId: 'f',
        summary: 'Create probe.txt',
        requestedAt: 1,
        expiresAt: 2,
      };
      const declining = deferred<void>();
      vi.mocked(api.decline).mockReturnValue(declining.promise);
      vi.mocked(api.pendingApprovals).mockResolvedValue([
        { ...approval, familiarId: second.familiarId ?? '' },
      ]);
      await ready(api);
      await screen.findByText('History of one');
      draft('work');
      click('Send');
      click('Other familiar');
      await screen.findByText('History of two');
      fireEvent.click(await screen.findByRole('button', { name: `Decline ${approval.summary}` }));
      click('First familiar');
      expect(screen.getByText(/History of one/)).toBeInTheDocument();
      await act(async () => declining.resolve());
      await act(async () => undefined);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText(/History of one/)).toBeInTheDocument();
      // Going back to the other chat reads it, with the line Decline added.
      vi.mocked(api.readSession).mockClear();
      click('Other familiar');
      await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(second.id));
    });
  });

  it('keeps a blocked draft and shows one daemon recovery instruction without resending', async () => {
    const api = runtime();
    await ready(api);
    const problem =
      'The running Coven daemon is incompatible with Chat (0.5.6 / coven.daemon.v1). Leave active sessions running.';
    vi.mocked(api.send).mockRejectedValueOnce(new Error(problem));
    vi.mocked(api.listSessions).mockRejectedValueOnce(new Error(problem));
    draft('pending');
    click('Send');
    expect((await screen.findByRole('alert')).textContent).toBe(
      `Could not reload chats. ${problem}`,
    );
    expect(screen.getByRole('textbox')).toBeDisabled();
    click('Refresh');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByRole('textbox')).toHaveValue('pending');
    expect(api.send).toHaveBeenCalledOnce();
  });

  it('leaves the window usable after the chats could not be reloaded', async () => {
    const api = runtime();
    await ready(api);
    vi.mocked(api.send).mockRejectedValueOnce(new Error('Engine failed'));
    vi.mocked(api.listSessions).mockRejectedValueOnce(new Error('listing locked'));
    draft('work');
    click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reload chats');
    expect(screen.getByRole('alert')).toHaveTextContent('Engine failed');
    click('Other familiar');
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    // Refresh waits for loading, so a read that can't start must not claim one.
    expect(counters.observe.mock.calls.at(-1)).toEqual([second.id, false]);
  });

  it('lets another chat be used when the reload fails while its history is still being read', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    draft('work');
    click('Send');
    vi.mocked(api.readSession).mockReturnValueOnce(new Promise(() => undefined));
    click('Other familiar');
    await waitFor(() => expect(counters.observe.mock.calls.at(-1)).toEqual([second.id, true]));
    vi.mocked(api.listSessions).mockRejectedValueOnce(new Error('listing locked'));
    await act(async () => run.reject(new Error('Engine failed')));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reload chats');
    // The read was dropped with the connection. Refresh waits for loading to end.
    expect(counters.observe.mock.calls.at(-1)).toEqual([second.id, false]);
  });

  it('says why a first message failed when Coven never saved its chat', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([second]);
    await ready(api);
    await attachNote();
    vi.mocked(api.send).mockImplementationOnce(async (_input, onEvent) => {
      onEvent?.({ type: 'system', subtype: 'init', session_id: 'never-saved' });
      throw new Error('Engine failed');
    });
    draft('first words');
    click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent('Engine failed');
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
    expect(screen.getByRole('alert')).toHaveTextContent('Engine failed');
    expect(screen.getByRole('textbox')).toHaveValue('first words');
    // Still the same empty conversation, so the same files can go again.
    expect(screen.queryByRole('button', { name: 'Use files' })).toBeNull();
    click('Try again');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
  });

  it.each(['success', 'failure'])(
    'keeps Reload chat after a late file %s elsewhere',
    async (outcome) => {
      const api = runtime();
      await ready(api);
      const read = startFileRead('notes.txt');
      vi.mocked(api.readSession).mockRejectedValueOnce(new Error('second transcript locked'));
      click('Other familiar');
      await screen.findByRole('button', { name: 'Reload chat' });
      await act(async () => {
        if (outcome === 'success') read.resolve(new Uint8Array([97]).buffer);
        else read.reject(new Error('file moved'));
      });
      expect(screen.getByRole('alert')).toHaveTextContent('second transcript locked');
      expect(screen.queryByText('notes.txt')).toBeNull();
      click('Reload chat');
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      click('First familiar');
      if (outcome === 'success') await screen.findByRole('button', { name: 'notes.txt' });
      else await attachNote();
    },
  );

  it('does not report a late file error in another familiar’s empty composer', async () => {
    await ready(runtime());
    const read = startFileRead('personal.txt');
    click('Other familiar');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('two'));
    await act(async () => read.reject(new Error('unavailable')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('error')).toBeEmptyDOMElement();
  });

  it('retains a newer notice when a pending file opens in the same chat', async () => {
    await ready(runtime());
    const read = startFileRead('notes.txt');
    click('Open a removed familiar');
    expect(screen.getByRole('alert')).toHaveTextContent('no longer in Coven');
    await act(async () => read.resolve(new Uint8Array([97]).buffer));
    expect(screen.getByRole('alert')).toHaveTextContent('no longer in Coven');
    expect(screen.getByRole('button', { name: 'notes.txt' })).toBeEnabled();
  });

  it('tracks pending files separately and never sends another draft’s bytes', async () => {
    const api = runtime();
    await ready(api);
    draft('First draft');
    const firstRead = startFileRead('first.txt');
    expect(screen.getByTestId('attaching')).toHaveTextContent('true');
    click('Send');
    expect(api.send).not.toHaveBeenCalled();
    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByTestId('attaching')).toHaveTextContent('false');
    const otherRead = startFileRead('other.txt');
    expect(screen.getByTestId('attaching')).toHaveTextContent('true');
    await act(async () => otherRead.resolve(new Uint8Array([98]).buffer));
    expect(screen.getByTestId('attaching')).toHaveTextContent('false');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      familiarId: 'g',
      attachments: [{ name: 'other.txt', bytes: [98] }],
    });
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
    click('First familiar');
    await waitFor(() => expect(screen.getByTestId('attaching')).toHaveTextContent('true'));
    await act(async () => firstRead.resolve(new Uint8Array([97]).buffer));
    expect(screen.getByTestId('attaching')).toHaveTextContent('false');
    expect(screen.getByRole('textbox')).toHaveValue('First draft');
    expect(screen.getByRole('button', { name: 'first.txt' })).toBeEnabled();
    expect(screen.queryByText('other.txt')).toBeNull();
  });

  it('does not let an earlier read unlock another draft while its file is pending', async () => {
    const api = runtime();
    await ready(api);
    const firstRead = startFileRead('first.txt');
    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    draft('Other draft');
    const otherRead = startFileRead('other.txt');
    await act(async () => firstRead.resolve(new Uint8Array([97]).buffer));
    expect(screen.getByTestId('attaching')).toHaveTextContent('true');
    click('Send');
    click('Confirmed delete');
    expect(api.send).not.toHaveBeenCalled();
    expect(api.changeChatLifecycle).not.toHaveBeenCalled();
    await act(async () => otherRead.reject(new Error('moved')));
    expect(screen.getByRole('alert')).toHaveTextContent('other.txt');
    expect(screen.getByTestId('attaching')).toHaveTextContent('false');
    expect(screen.getByRole('textbox')).toHaveValue('Other draft');
    await attachNote();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('requires confirmation when a background file finishes after its chat was replaced', async () => {
    const api = runtime();
    await ready(api);
    const read = startFileRead('old.txt');
    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    vi.mocked(api.listSessions).mockResolvedValue([{ ...first, id: 'replacement' }, second]);
    click('Refresh');
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    await act(async () => read.resolve(new Uint8Array([97]).buffer));
    click('First familiar');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('replacement'));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    click('Send');
    expect(api.send).not.toHaveBeenCalled();
    click('Use files');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      sessionId: 'replacement',
      attachments: [{ name: 'old.txt', bytes: [97] }],
    });
  });

  it('explains blocked attachment attempts during a reply without reading the file', async () => {
    const api = runtime();
    const pending = deferred<Awaited<ReturnType<CovenRuntime['send']>>>();
    vi.mocked(api.send).mockReturnValue(pending.promise);
    await ready(api);
    draft('Hello');
    click('Send');
    await screen.findByRole('button', { name: 'Stop' });
    const read = vi.fn();
    const file = new File(['abc'], 'blocked.txt');
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    fireEvent.change(screen.getByLabelText('Attach'), { target: { files: [file] } });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Finish or stop the current reply before attaching a file.',
    );
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'blocked.txt' })).not.toBeInTheDocument();
    await act(async () => pending.resolve({ runId: 'run', events: [] }));
  });

  it.each(['failure', 'stop', 'slow reload'])(
    'holds old files apart from the next draft after %s',
    async (ending) => {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      vi.mocked(api.send).mockReturnValueOnce(run.promise);
      await ready(api);
      await attachNote();
      draft('original request');
      click('Send');
      const listing = deferred<CovenSession[]>();
      if (ending === 'slow reload')
        vi.mocked(api.listSessions).mockReturnValueOnce(listing.promise);
      else draft('different request');
      if (ending === 'stop') click('Stop');
      await act(async () => run.reject(new Error(ending === 'stop' ? 'Cancelled' : 'Failed')));
      if (ending === 'slow reload') {
        expect(screen.getByRole('textbox')).toHaveValue('original request');
        draft('different request');
        await act(async () => listing.resolve([first, second]));
      }
      await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
      expect(screen.getByRole('textbox')).toHaveValue('different request');
      click('Send');
      expect(api.send).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Try again')).toBeNull();
      click('Other familiar');
      await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('two'));
      expect(screen.queryByText('note.txt')).toBeNull();
      expect(screen.queryByText('Use files')).toBeNull();
      click('First familiar');
      await screen.findByRole('button', { name: 'Use files' });
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      click(ending === 'stop' ? 'note.txt' : 'Use files');
      expect(screen.queryByText('Use files')).toBeNull();
      expect(api.send).toHaveBeenCalledTimes(1);
      click('Send');
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
      const followup = vi.mocked(api.send).mock.calls[1]?.[0];
      expect(followup?.prompt).toBe('different request');
      expect(followup?.attachments).toEqual(
        ending === 'stop' ? undefined : [{ name: 'note.txt', bytes: [97, 98, 99] }],
      );
    },
  );

  it('retains file bytes after a failed send and clears them only after success', async () => {
    const api = runtime();
    vi.mocked(api.send)
      .mockRejectedValueOnce(new Error('Failed'))
      .mockResolvedValue({ runId: 'run', events: [] });
    await ready(api);
    await attachNote();
    click('Send');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Failed'));
    expect(screen.getByRole('button', { name: 'note.txt' })).toBeInTheDocument();
    expect(vi.mocked(api.send).mock.calls[0]?.[0].attachments).toEqual([
      { name: 'note.txt', bytes: [97, 98, 99] },
    ]);
    click('Send');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'note.txt' })).not.toBeInTheDocument(),
    );
  });

  it('reports a live runtime as connected even while nothing is selected', async () => {
    // `ready` folds selection and lifecycle into runtime health, so the empty
    // transcript cannot use it to decide whether the CLI is reachable: with a
    // healthy CLI and no familiar chosen it would claim the CLI was down.
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([]);
    vi.mocked(api.listFamiliars).mockResolvedValue([]);
    render(<ChatApp runtime={api} />);
    await waitFor(() => expect(screen.getByTestId('connected')).toHaveTextContent('true'));
    expect(screen.getByTestId('familiar')).toBeEmptyDOMElement();
    expect(screen.getByTestId('ready')).toHaveTextContent('false');
  });

  it('reports a missing runtime as not connected', async () => {
    const api = runtime();
    vi.mocked(api.status).mockResolvedValue({ available: false, error: 'Open desktop app' });
    render(<ChatApp runtime={api} />);
    await screen.findByText('Open desktop app');
    expect(screen.getByTestId('connected')).toHaveTextContent('false');
  });

  it('disables sending without a familiar and never requests CLI history in browser mode', async () => {
    const api = runtime();
    vi.mocked(api.status).mockResolvedValue({ available: false, error: 'Open desktop app' });
    render(<ChatApp runtime={api} />);
    await screen.findByText('Open desktop app');
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(api.listSessions).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('preserves corrupt saved state rather than overwriting it', async () => {
    localStorage.setItem(STORAGE, '{broken');
    await ready(runtime());
    draft('memory draft');
    expect(localStorage.getItem(STORAGE)).toBe('{broken');
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot restore saved navigation');
  });

  it('keeps the authoritative result when a delayed IPC event arrives during reconciliation', async () => {
    const api = runtime();
    await ready(api);
    const listing = deferred<CovenSession[]>();
    vi.mocked(api.listSessions).mockReturnValueOnce(listing.promise);
    let deliver: ((event: CovenRunEvent) => void) | undefined;
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }, onEvent) => {
      deliver = onEvent;
      onEvent?.({ type: 'text_delta', text: 'provisional' });
      return { runId, events: [{ type: 'text_delta', text: 'authoritative' }] };
    });
    draft('stream');
    click('Send');
    await screen.findByText('authoritative');
    await act(async () => {
      deliver?.({ type: 'text_delta', text: 'late' });
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(screen.getByRole('log').textContent).toBe('authoritative');
    await act(async () => listing.resolve([first, second]));
  });

  it('coalesces streamed events arriving on separate ticks into bounded renders without dropping any', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    let deliver: ((event: CovenRunEvent) => void) | undefined;
    vi.mocked(api.send).mockImplementation((_input, onEvent) => {
      deliver = onEvent;
      return run.promise;
    });
    await ready(api);
    draft('stream');
    click('Send');
    await waitFor(() => expect(deliver).toBeDefined());
    const before = counters.layoutRenders;
    // Native IPC hands over one event per task; render work must not scale with count.
    for (let index = 0; index < 200; index += 1) {
      deliver?.({ type: 'text_delta', text: `chunk-${index} ` });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await waitFor(() => expect(screen.getByRole('log')).toHaveTextContent('chunk-199'));
    expect(screen.getByRole('log').textContent).toContain('chunk-0 chunk-1 chunk-2 ');
    expect(counters.layoutRenders - before).toBeLessThan(60);
    await act(async () => run.resolve({ runId: 'run', events: [] }));
    expect(screen.getByRole('log')).toHaveTextContent('chunk-199');
  });

  it('cancels once on unmount and ignores the old run completion', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValue(run.promise);
    const view = await ready(api);
    draft('work');
    click('Send');
    view.unmount();
    await waitFor(() => expect(api.cancel).toHaveBeenCalledOnce());
    await act(async () => run.resolve({ runId: 'run', events: [] }));
    expect(api.listSessions).toHaveBeenCalledOnce();
  });
});

describe('handing off to another familiar', () => {
  beforeEach(() => {
    localStorage.clear();
    choice.value = runOptions(DEFAULT_PREFERENCES);
  });

  it("opens the receiver's chat and runs the brief there, naming the chat it came from", async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    draft('my own draft');
    click('Hand off to other');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      familiarId: 'g',
      sessionId: 'two',
      prompt: 'Take this on.',
      handoff: { fromFamiliarId: 'f', fromSessionId: 'one' },
    });
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    expect(screen.getByTestId('run-familiar')).toHaveTextContent('g');
    await act(async () => run.resolve({ runId: 'run', events: [] }));
    click('First familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('my own draft'));
  });

  it('refuses while a run is going and says what frees it', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    vi.mocked(api.send).mockReturnValueOnce(run.promise);
    await ready(api);
    draft('busy');
    click('Send');
    click('Hand off to other');
    expect(screen.getByTestId('error')).toHaveTextContent(
      'A run is going. Wait for it to finish or stop it, then hand off again.',
    );
    expect(api.send).toHaveBeenCalledTimes(1);
    await act(async () => run.resolve({ runId: 'run', events: [] }));
  });

  it('says a handoff has started only once its turn sends something back', async () => {
    const api = runtime();
    const run = deferred<CovenRunResult>();
    let stream: ((event: CovenRunEvent) => void) | undefined;
    vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
      stream = onEvent;
      return run.promise;
    });
    await ready(api);
    click('Hand off to other');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    // The host records a handoff just before its turn, so an earlier read would miss it.
    expect(screen.getByTestId('handoffs-started')).toHaveTextContent('0');
    const init = { type: 'system', subtype: 'init', session_id: 'three' };
    act(() => {
      stream?.(init);
      stream?.({ type: 'text_delta', text: 'On it.' });
    });
    expect(screen.getByTestId('handoffs-started')).toHaveTextContent('1');
    await act(async () => run.resolve({ runId: 'run', events: [init] }));
  });

  it('opens the other chat from a handoff wherever it is, and never a different one', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([first, { ...second, archived: true }]);
    await ready(api);
    expect(screen.getByTestId('familiar')).toHaveTextContent('f');
    expect(screen.getByRole('checkbox', { name: /archived/i })).not.toBeChecked();
    click('Open other from a handoff');
    await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('g'));
    expect(screen.getByRole('checkbox', { name: /archived/i })).toBeChecked();
    click('Open a removed familiar');
    expect(screen.getByTestId('familiar')).toHaveTextContent('g');
    expect(screen.getByTestId('error')).toHaveTextContent(
      'That familiar is no longer in Coven, so its chat can’t be opened.',
    );
  });

  it('keeps the editor locked when the selected read newly reports a CLI archive', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockResolvedValueOnce({
      session: { ...first, cliArchived: true },
      events: [{ type: 'text_delta', text: 'Preserved history' }],
    });
    await act(async () => {
      render(<ChatApp runtime={api} />);
    });
    await screen.findByText('Preserved history');
    expect(screen.getByRole('textbox')).toBeDisabled();
  });

  it('keeps CLI-archived history readable without offering a send or local restore', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([{ ...first, cliArchived: true }, second]);
    await act(async () => {
      render(<ChatApp runtime={api} />);
    });
    await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(first.id));
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByTestId('head')).toHaveTextContent(first.id);
    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(api.send).not.toHaveBeenCalled();
  });

  it('keeps the draft and offers no retry when Coven archived the chat during a failed turn', async () => {
    const api = runtime();
    await ready(api);
    const archived = { ...first, cliArchived: true };
    vi.mocked(api.listSessions).mockResolvedValue([archived, second]);
    vi.mocked(api.send).mockRejectedValueOnce(new Error('Coven archived this session.'));
    draft('keep my words');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
    expect(screen.getByRole('textbox')).toHaveValue('keep my words');
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Coven archived this session.');
    expect(screen.queryByText('Try again')).toBeNull();
    click('Send');
    expect(api.send).toHaveBeenCalledOnce();
    // The words are still there after a look at another familiar.
    click('Other familiar');
    click('First familiar');
    expect(screen.getByRole('textbox')).toHaveValue('keep my words');
  });

  it.each([true, false])(
    'keeps files approved when Allow once saves the next chat here (same parent %s)',
    async (verified) => {
      const api = runtime();
      const next = { ...first, id: 'allowed-next' };
      vi.mocked(api.pendingApprovals).mockResolvedValue([
        {
          id: 'request',
          familiarId: 'f',
          summary: 'write notes',
          reason: '',
          requestedAt: 1,
          expiresAt: 2,
        },
      ]);
      await ready(api);
      await attachNote();
      draft('send this with the file');
      vi.mocked(api.allow).mockImplementationOnce(async () => ({
        runId: 'allowed',
        sessionId: next.id,
        events: [
          { type: 'system', subtype: 'init', session_id: next.id },
          { type: 'result', session_id: next.id, is_error: false },
        ],
      }));
      vi.mocked(api.listSessions).mockResolvedValue([
        verified ? next : { ...first, id: 'replaced' },
        second,
      ]);
      vi.mocked(api.readSession).mockImplementation(async (id, _depth, parent) => {
        if (parent !== undefined && !verified) throw new Error('not its successor');
        const input: CovenRunEvent = {
          type: 'user',
          source: 'chat-input',
          session_id: id,
          parent_session_id: verified ? first.id : 'another-parent',
        };
        return { session: { ...next, id }, events: [input] };
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Allow write notes' }));
      await waitFor(() =>
        expect(screen.getByTestId('head')).toHaveTextContent(verified ? next.id : 'replaced'),
      );
      await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
      expect(screen.getByRole('button', { name: 'note.txt' })).toBeInTheDocument();
      expect(screen.queryAllByRole('button', { name: 'Use files' })).toHaveLength(verified ? 0 : 1);
      click('Send');
      expect(api.send).toHaveBeenCalledTimes(verified ? 1 : 0);
    },
  );

  it('rejects a handoff to a CLI-archived receiver', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([first, { ...second, cliArchived: true }]);
    await ready(api);
    click('Hand off to other');
    expect(screen.getByTestId('error')).toHaveTextContent('archived in Coven');
    expect(api.send).not.toHaveBeenCalled();
  });

  it('refuses to hand work to an archived chat', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([first, { ...second, archived: true }]);
    await ready(api);
    click('Hand off to other');
    expect(screen.getByTestId('error')).toHaveTextContent(
      'Restore Other familiar’s chat before handing work to it.',
    );
    expect(api.send).not.toHaveBeenCalled();
  });
});

describe('phone run synchronization', () => {
  it('keeps a background phone failure with its own familiar until dismissed', async () => {
    localStorage.clear();
    const api = runtime();
    let receive!: (event: import('../lib/companion-runs').CompanionRunEvent) => void;
    const observe = vi.fn(async (callback: typeof receive) => {
      receive = callback;
      return () => {};
    });
    await act(async () => {
      render(<ChatApp runtime={api} observePhoneRuns={observe} />);
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    draft('Keep working here');
    const run = { runId: 'remote', familiarId: 'g' };
    await act(async () => receive({ ...run, status: 'running' }));
    await act(async () => receive({ ...run, status: 'failed', error: 'Background report failed' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('Keep working here');
    click('Other familiar');
    expect(await screen.findByRole('alert')).toHaveTextContent('Background report failed');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    click('Dismiss');
    expect(screen.queryByRole('alert')).toBeNull();
    click('First familiar');
    click('Other familiar');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.send).not.toHaveBeenCalled();
  });

  it('retires a phone failure only after deletion of its conversation succeeds', async () => {
    localStorage.clear();
    const api = runtime();
    let receive!: (event: import('../lib/companion-runs').CompanionRunEvent) => void;
    const observe = vi.fn(async (callback: typeof receive) => {
      receive = callback;
      return () => {};
    });
    await act(async () => {
      render(<ChatApp runtime={api} observePhoneRuns={observe} />);
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    const run = { runId: 'failed-phone', familiarId: 'f' };
    await act(async () => receive({ ...run, status: 'running' }));
    await act(async () => receive({ ...run, status: 'failed', error: 'Interrupted on phone' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent('Interrupted on phone');
    vi.mocked(api.changeChatLifecycle).mockRejectedValueOnce(new Error('Busy storage'));
    click('Confirmed delete');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Busy storage'));
    click('Dismiss');
    expect(screen.getByRole('alert')).toHaveTextContent('Interrupted on phone');
    click('Confirmed delete');
    await waitFor(() => expect(screen.getByTestId('head')).toBeEmptyDOMElement());
    expect(screen.getByTestId('familiar')).toHaveTextContent('f');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('last-run')).toHaveTextContent('none');
  });

  it('preserves a desktop retry when a different phone conversation refreshes the same head', async () => {
    localStorage.clear();
    const api = runtime();
    let receive!: (event: import('../lib/companion-runs').CompanionRunEvent) => void;
    const observe = vi.fn(async (callback: typeof receive) => {
      receive = callback;
      return () => {};
    });
    await act(async () => {
      render(<ChatApp runtime={api} observePhoneRuns={observe} />);
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    vi.mocked(api.send).mockRejectedValueOnce(new Error('Desktop rejected'));
    draft('Try when connected');
    click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent('Desktop rejected');
    const run = { runId: 'other', familiarId: 'g' };
    await act(async () => receive({ ...run, status: 'running' }));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await act(async () => receive({ ...run, status: 'completed' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(screen.getByRole('alert')).toHaveTextContent('Desktop rejected');
    expect(screen.getByRole('textbox')).toHaveValue('Try when connected');
    expect(api.send).toHaveBeenCalledTimes(1);
    click('Try again');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.send).mock.calls[1]?.[0]).toMatchObject({
      prompt: 'Try when connected',
      familiarId: 'f',
    });
  });

  it('shows a stopped background reply once when another phone run reads its saved chat', async () => {
    const api = runtime();
    const finish = await readyForSync(api, 'f');
    const send = deferred<CovenRunResult>();
    const saved = { ...second, id: 'two-next' };
    const partial: CovenRunEvent[] = [
      { type: 'system', subtype: 'init', session_id: saved.id },
      { type: 'text_delta', session_id: saved.id, text: 'Partial background reply' },
    ];
    vi.mocked(api.send).mockImplementationOnce((_input, onEvent) => {
      for (const event of partial) onEvent?.(event);
      return send.promise;
    });
    await act(async () => click('Other familiar'));
    draft('background request');
    click('Send');
    await screen.findByText('Partial background reply');
    await act(async () => click('First familiar'));
    vi.mocked(api.listSessions).mockResolvedValue([first, saved]);
    await act(async () => send.reject(new Error('Background run interrupted')));
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));

    // The phone's refresh takes over the selection's own read of the same chat.
    vi.mocked(api.readSession).mockClear().mockResolvedValue({ session: saved, events: partial });
    vi.mocked(api.readSession).mockReturnValueOnce(deferred<CovenSessionRead>().promise);
    click('Other familiar');
    await finish();
    await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getAllByText('Partial background reply')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Background run interrupted');
    expect(screen.getByRole('textbox')).toHaveValue('background request');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('marks exhausted phone work unfinished without announcing a reply or provider failure', async () => {
    localStorage.clear();
    const api = runtime();
    let receive: (value: import('../lib/companion-runs').CompanionRunEvent) => void = () => {};
    await act(async () => {
      render(
        <ChatApp
          runtime={api}
          observePhoneRuns={async (callback) => {
            receive = callback;
            return () => {};
          }}
        />,
      );
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    await act(async () =>
      receive({
        runId: 'phone-budget',
        familiarId: 'g',
        status: 'failed',
        outcome: 'turn_budget_exhausted',
        error: 'Work is unfinished.',
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('finished')).toHaveTextContent('"g":"unfinished"'),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  async function readyForSync(api: CovenRuntime, familiarId = 'g') {
    localStorage.clear();
    let receive: (value: import('../lib/companion-runs').CompanionRunEvent) => void = () => {};
    await act(async () => {
      render(
        <ChatApp
          runtime={api}
          observePhoneRuns={async (callback) => {
            receive = callback;
            return () => {};
          }}
        />,
      );
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    return (runId = 'remote') =>
      act(async () => receive({ runId, familiarId, status: 'completed' }));
  }

  it('keeps a deleted head out of the composer when an older phone listing returns', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const stale = deferred<CovenSession[]>();
    vi.mocked(api.listSessions).mockReturnValueOnce(stale.promise).mockResolvedValue([second]);
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    click('Confirmed delete');
    await waitFor(() => expect(screen.getByTestId('head')).toBeEmptyDOMElement());
    draft('fresh replacement');
    await act(async () => stale.resolve([first, second]));
    expect(screen.getByTestId('head')).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Confirmed delete' })).toBeDisabled();
    expect(api.readSession).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox')).toHaveValue('fresh replacement');
  });

  it('keeps archive and restore results when an older phone listing returns', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const active = [first, second];
    const archived = [{ ...first, archived: true }, second];
    const stale = deferred<CovenSession[]>();
    vi.mocked(api.listSessions).mockReturnValueOnce(stale.promise).mockResolvedValue(archived);
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    click('Archive');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent(second.id));
    await act(async () => stale.resolve(active));
    expect(screen.queryByRole('button', { name: 'First familiar' })).toBeNull();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show archived' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Restore' })).toBeEnabled());
    const earlier = deferred<CovenSession[]>();
    vi.mocked(api.listSessions).mockReturnValueOnce(earlier.promise).mockResolvedValue(active);
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(4));
    click('Restore');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    await act(async () => earlier.resolve(archived));
    expect(screen.getByRole('textbox')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'First familiar' })).toBeInTheDocument();
  });

  it('keeps a newer background chat and rechecks its draft files when archive settles', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    click('Other familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    draft('original draft');
    await attachNote();
    draft('edited draft');
    click('First familiar');
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());

    const archive = deferred<void>();
    const successor = { ...second, id: 'new-head' };
    vi.mocked(api.changeChatLifecycle).mockReturnValueOnce(archive.promise);
    vi.mocked(api.listSessions).mockResolvedValue([first, successor]);
    vi.mocked(api.readSession)
      .mockClear()
      .mockImplementation(async (id) => {
        if (id === second.id) throw new Error('No longer canonical');
        return { session: id === first.id ? first : successor, events: [] };
      });
    click('Archive');
    await finish();
    await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(first.id, 1));
    await act(async () => archive.resolve());

    expect(api.readSession).toHaveBeenLastCalledWith(successor.id);
    expect(api.readSession).not.toHaveBeenCalledWith(second.id);
    expect(screen.getByTestId('head')).toHaveTextContent(successor.id);
    expect(screen.getByRole('textbox')).toHaveValue('edited draft');
    expect(screen.getByRole('button', { name: 'Use files' })).toBeInTheDocument();
  });

  it('keeps a verified desktop successor and another familiar’s new phone session from a delayed list', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const stale = deferred<CovenSession[]>();
    vi.mocked(api.listSessions).mockReturnValueOnce(stale.promise);
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));

    const saved = { ...first, id: 'desktop-next' };
    const phone = { ...second, id: 'phone-next' };
    vi.mocked(api.send).mockImplementationOnce(async ({ runId }) => ({
      runId,
      sessionId: saved.id,
      events: [{ type: 'system', subtype: 'init', session_id: saved.id }],
    }));
    vi.mocked(api.readSession).mockImplementation(async (id) => {
      if (id === first.id) throw new Error('No longer canonical');
      return {
        session: id === saved.id ? saved : phone,
        events: [
          {
            type: 'text_delta',
            session_id: id,
            text: id === saved.id ? 'Desktop reply' : 'Phone reply',
          },
        ],
      };
    });
    draft('desktop request');
    click('Send');
    await screen.findByText('Desktop reply');
    expect(api.readSession).toHaveBeenLastCalledWith(saved.id, 1, first.id);
    draft('replacement draft');
    await act(async () => stale.resolve([first, phone]));

    expect(screen.getByTestId('head')).toHaveTextContent(saved.id);
    expect(screen.getByRole('log')).toHaveTextContent('Desktop reply');
    expect(screen.getByRole('textbox')).toHaveValue('replacement draft');
    click('Other familiar');
    await screen.findByText('Phone reply');
    expect(screen.getByTestId('head')).toHaveTextContent(phone.id);
    click('First familiar');
    await screen.findByText('Desktop reply');
    expect(screen.getByRole('textbox')).toHaveValue('replacement draft');
  });

  it.each(['history', 'history error', 'listing error'])(
    'preserves a newer desktop retry when an older phone %s arrives',
    async (response) => {
      const api = runtime();
      const finish = await readyForSync(api, 'f');
      const listing = deferred<CovenSession[]>();
      const read = deferred<CovenSessionRead>();
      if (response === 'listing error')
        vi.mocked(api.listSessions).mockReturnValueOnce(listing.promise);
      else vi.mocked(api.readSession).mockReturnValueOnce(read.promise);
      await finish();
      if (response === 'listing error')
        await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
      else await waitFor(() => expect(api.readSession).toHaveBeenCalledWith(first.id, 1));

      vi.mocked(api.send).mockRejectedValueOnce(new Error('Desktop refused'));
      draft('retry this message');
      click('Send');
      await screen.findByRole('button', { name: 'Try again' });
      await act(async () => {
        if (response === 'listing error') listing.reject(new Error('Earlier list failed'));
        else if (response === 'history error') read.reject(new Error('Earlier read failed'));
        else read.resolve({ session: first, events: [] });
      });

      expect(screen.getByTestId('error')).toHaveTextContent('Desktop refused');
      expect(screen.getByRole('textbox')).toHaveValue('retry this message');
      click('Try again');
      await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
      expect(vi.mocked(api.send).mock.calls[1]?.[0]).toMatchObject({
        prompt: 'retry this message',
        sessionId: first.id,
      });
    },
  );

  it('keeps the desktop result when the phone notification arrives during Send', async () => {
    const api = runtime();
    const finish = await readyForSync(api, 'f');
    const send = deferred<CovenRunResult>();
    const stale = deferred<CovenSession[]>();
    vi.mocked(api.send).mockReturnValueOnce(send.promise);
    vi.mocked(api.listSessions).mockReturnValueOnce(stale.promise);
    draft('pending desktop request');
    click('Send');
    await screen.findByRole('button', { name: 'Stop' });
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    await act(async () => send.reject(new Error('Desktop refused')));
    await screen.findByRole('button', { name: 'Try again' });
    await act(async () => stale.resolve([first, second]));
    expect(screen.getByTestId('error')).toHaveTextContent('Desktop refused');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();

    // A later phone reply really has moved this chat on. Keep the draft, not the old retry.
    const newer = { ...first, id: 'phone-next' };
    vi.mocked(api.listSessions).mockResolvedValueOnce([newer, second]);
    vi.mocked(api.readSession).mockResolvedValueOnce({
      session: newer,
      events: [{ type: 'text_delta', session_id: newer.id, text: 'Later phone reply' }],
    });
    await finish('later');
    await screen.findByText('Later phone reply');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('pending desktop request');
  });

  it('unlocks a chat reopened during its run when a phone notification arrives meanwhile', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const send = deferred<CovenRunResult>();
    const reopened = deferred<CovenSessionRead>();
    vi.mocked(api.send).mockReturnValueOnce(send.promise);
    draft('pending desktop request');
    click('Send');
    await act(async () => click('Other familiar'));
    vi.mocked(api.readSession).mockReturnValueOnce(reopened.promise);
    click('First familiar');
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    await act(async () => send.reject(new Error('Desktop refused')));
    await act(async () =>
      reopened.resolve({
        session: first,
        events: [{ type: 'text_delta', session_id: first.id, text: 'Earlier history' }],
      }),
    );
    expect(await screen.findByText('Earlier history')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByRole('textbox')).toHaveValue('pending desktop request');
  });

  it('keeps a newer history failure when an older phone listing fails', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const stale = deferred<CovenSession[]>();
    vi.mocked(api.listSessions).mockReturnValueOnce(stale.promise);
    await finish();
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
    vi.mocked(api.readSession).mockRejectedValueOnce(new Error('Other history offline'));
    click('Other familiar');
    expect(await screen.findByRole('alert')).toHaveTextContent('Other history offline');
    await act(async () => stale.reject(new Error('Old listing failed')));
    expect(screen.getByRole('alert')).toHaveTextContent('Other history offline');
    click('Reload chat');
    expect(api.readSession).toHaveBeenLastCalledWith(second.id);
  });

  it('reports an archive refusal after a successful same-chat phone refresh', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const archive = deferred<void>();
    vi.mocked(api.changeChatLifecycle).mockReturnValueOnce(archive.promise);
    vi.mocked(api.readSession).mockResolvedValueOnce({
      session: first,
      events: [{ type: 'text_delta', session_id: first.id, text: 'Refreshed history' }],
    });
    click('Archive');
    await finish();
    await screen.findByText('Refreshed history');
    await act(async () => archive.reject(new Error('Archive refused')));
    expect(screen.getByRole('alert')).toHaveTextContent('Archive refused');
    expect(screen.queryByRole('button', { name: 'Reload chat' })).toBeNull();
    expect(screen.getByText('Refreshed history')).toBeVisible();
  });

  it('reports an archive refusal after a phone reply moved the chat on', async () => {
    const api = runtime();
    const finish = await readyForSync(api, 'f');
    const archive = deferred<void>();
    vi.mocked(api.changeChatLifecycle).mockReturnValueOnce(archive.promise);
    vi.mocked(api.listSessions).mockResolvedValueOnce([{ ...first, id: 'phone-next' }, second]);
    click('Archive');
    await finish();
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('phone-next'));
    await act(async () => archive.reject(new Error('Archive refused')));
    expect(screen.getByRole('alert')).toHaveTextContent('Archive refused');
  });

  it('keeps Reload chat off a phone listing failure', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    vi.mocked(api.listSessions).mockRejectedValueOnce(new Error('Listing unavailable'));
    await finish();
    expect(await screen.findByRole('alert')).toHaveTextContent('Listing unavailable');
    expect(screen.queryByRole('button', { name: 'Reload chat' })).toBeNull();
  });

  it('offers Reload chat even when a phone history read fails without a reason', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    vi.mocked(api.readSession).mockRejectedValueOnce(new Error(' '));
    await finish();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this chat');
    click('Reload chat');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(api.readSession).toHaveBeenLastCalledWith(first.id);
  });

  it('releases a pending selection when terminal phone synchronization takes over and fails', async () => {
    const api = runtime();
    const finish = await readyForSync(api);
    const pending = deferred<CovenSessionRead>();
    vi.mocked(api.readSession)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('Saved history unavailable'));
    click('Other familiar');
    expect(screen.getByRole('textbox')).toBeDisabled();
    await finish();
    expect(await screen.findByRole('alert')).toHaveTextContent('Saved history unavailable');
    await act(async () => pending.resolve({ session: second, events: [] }));
    expect(screen.getByRole('textbox')).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Saved history unavailable');
    click('Reload chat');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(api.readSession).toHaveBeenLastCalledWith(second.id);
  });

  it('coalesces phone events while an authoritative history read is slow', async () => {
    localStorage.clear();
    const api = runtime();
    let receive: (value: import('../lib/companion-runs').CompanionRunEvent) => void = () => {};
    await act(async () => {
      render(
        <ChatApp
          runtime={api}
          observePhoneRuns={async (callback) => {
            receive = callback;
            return () => {};
          }}
        />,
      );
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    let resolveRead!: (value: CovenSessionRead) => void;
    vi.mocked(api.readSession)
      .mockClear()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      );
    const event = {
      runId: 'slow-phone',
      familiarId: 'f',
      status: 'running' as const,
      event: { type: 'text_delta', text: 'saved' },
    };
    await act(async () => receive(event));
    await waitFor(() => expect(api.readSession).toHaveBeenCalledTimes(1));
    await act(async () => {
      receive(event);
      await new Promise((resolve) => setTimeout(resolve, 300));
      receive(event);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(api.readSession).toHaveBeenCalledTimes(1);
    await act(async () =>
      resolveRead({ session: first, events: [{ type: 'text_delta', text: 'Saved once' }] }),
    );
    expect(await screen.findByText('Saved once')).toBeInTheDocument();
  });

  it('allows Refresh to recover a phone observer that failed after a running event', async () => {
    localStorage.clear();
    const api = runtime();
    const observe = vi
      .fn()
      .mockImplementationOnce(async (receive) => {
        receive({ runId: 'lost', familiarId: 'f', status: 'running' });
        throw new Error('hydration failed');
      })
      .mockResolvedValue(() => {});
    await act(async () => {
      render(<ChatApp runtime={api} observePhoneRuns={observe} />);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(observe).toHaveBeenCalledTimes(2));
  });

  it.each(['during', 'after'])(
    'keeps a newer phone result when Stop rejects %s the final history read',
    async (when) => {
      localStorage.clear();
      const api = runtime();
      let receive!: (value: import('../lib/companion-runs').CompanionRunEvent) => void;
      const cancellation = deferred<void>();
      vi.mocked(api.cancel).mockReturnValueOnce(cancellation.promise);
      const observe = vi.fn(async (callback: typeof receive) => {
        receive = callback;
        return () => {};
      });
      await act(async () => {
        render(<ChatApp runtime={api} observePhoneRuns={observe} />);
      });
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      await act(async () => receive({ runId: 'one', familiarId: 'f', status: 'running' }));
      click('Stop');
      await act(async () =>
        receive({ runId: 'one', familiarId: 'f', status: 'failed', error: 'Result from phone' }),
      );
      if (when === 'after')
        await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
      await act(async () => cancellation.reject(new Error('No active run')));
      expect(screen.getByRole('alert')).toHaveTextContent('Result from phone');
    },
  );

  it('shows Checking instead of a second Stop while a finished phone run reloads', async () => {
    localStorage.clear();
    const api = runtime();
    let receive!: (value: import('../lib/companion-runs').CompanionRunEvent) => void;
    const observe = vi.fn(async (callback: typeof receive) => {
      receive = callback;
      return () => {};
    });
    await act(async () => {
      render(<ChatApp runtime={api} observePhoneRuns={observe} />);
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    const saved = deferred<CovenSessionRead>();
    vi.mocked(api.readSession).mockReturnValueOnce(saved.promise);
    const run = { runId: 'active-phone', familiarId: 'f' };
    await act(async () => receive({ ...run, status: 'running' }));
    expect(screen.getByTestId('checking')).toHaveTextContent('false');
    await act(async () => receive({ ...run, status: 'completed' }));
    expect(screen.getByTestId('checking')).toHaveTextContent('true');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await act(async () => saved.resolve({ session: first, events: [] }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(screen.getByTestId('checking')).toHaveTextContent('false');
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it.each([
    ['completed', undefined, 'reply'],
    ['failed', undefined, 'error'],
    ['failed', 'turn_budget_exhausted', 'unfinished'],
    ['stopped', undefined, 'stopped'],
  ] as const)(
    'replaces desktop timing with the phone result %s / %s',
    async (status, outcome, expected) => {
      localStorage.clear();
      const api = runtime();
      let receive!: (event: import('../lib/companion-runs').CompanionRunEvent) => void;
      const observe = vi.fn(async (callback: typeof receive) => {
        receive = callback;
        return () => {};
      });
      await act(async () => {
        render(<ChatApp runtime={api} observePhoneRuns={observe} />);
      });
      await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
      draft('first');
      click('Send');
      await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('reply'));
      const run = { runId: 'phone', familiarId: 'f' };
      await act(async () => receive({ ...run, status: 'running' }));
      await act(async () => receive({ ...run, status, ...(outcome ? { outcome } : {}) }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
      expect(screen.getByTestId('last-run')).toHaveTextContent(expected);
      expect(screen.getByTestId('last-run-ms')).toHaveTextContent('unknown');
      draft('next');
      click('Send');
      await waitFor(() => expect(screen.getByTestId('last-run')).toHaveTextContent('reply'));
      expect(screen.getByTestId('last-run-ms')).toHaveTextContent(/quick|slow/);
    },
  );

  it('shows phone output, stops the shared run, and reloads saved history on completion', async () => {
    localStorage.clear();
    const api = runtime();
    let receive: (value: import('../lib/companion-runs').CompanionRunEvent) => void = () => {};
    const observe = vi.fn(async (callback: typeof receive) => {
      receive = callback;
      return () => {};
    });
    await act(async () => {
      render(<ChatApp runtime={api} observePhoneRuns={observe} />);
    });
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    vi.mocked(api.readSession).mockResolvedValue({
      session: first,
      events: [{ type: 'text_delta', text: 'From the phone' }],
    });
    await act(async () =>
      receive({
        runId: 'phone-one',
        familiarId: 'f',
        status: 'running',
        event: { type: 'text_delta', text: 'From the phone' },
      }),
    );
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await screen.findByText('From the phone');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith('phone-one'));
    await act(async () => receive({ runId: 'phone-one', familiarId: 'f', status: 'completed' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(api.listSessions).toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByText('From the phone')).toHaveLength(1));
  });
});

describe('editing the draft from a quote', () => {
  beforeEach(() => localStorage.clear());

  it('appends to the draft as it stands now, never sends, and keeps attachments', async () => {
    const api = runtime();
    await ready(api);
    draft('Thanks');
    await attachNote();
    click('Quote');
    expect(screen.getByTestId('quote')).toHaveTextContent('true');
    expect(screen.getByRole('textbox')).toHaveValue('Thanks[quote]');
    expect(screen.getByRole('button', { name: 'note.txt' })).toBeInTheDocument();
    expect(api.send).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE)).not.toContain('quote');
    expect(localStorage.getItem(STORAGE)).not.toContain('Thanks');
  });

  it.each([
    ['their own chats', [first, second]],
    // Neither has a chat yet, so both show the same empty session id.
    ['no chat yet', []],
  ])(
    "puts nothing in either familiar's draft when the familiar changed first (%s)",
    async (_case, heads) => {
      const api = runtime();
      vi.mocked(api.listSessions).mockResolvedValue(heads);
      await ready(api);
      draft('mine');
      click('Quote after switching');
      expect(screen.getByTestId('quote')).toHaveTextContent('false');
      await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('g'));
      expect(screen.getByRole('textbox')).toHaveValue('');
      click('First familiar');
      await waitFor(() => expect(screen.getByTestId('familiar')).toHaveTextContent('f'));
      expect(screen.getByRole('textbox')).toHaveValue('mine');
      expect(screen.getByTestId('drafts')).toHaveTextContent(JSON.stringify({ f: 'mine' }));
    },
  );

  it.each(['fails', 'is cancelled'])(
    'keeps a quote added while the send %s, and sends nothing again',
    async (ending) => {
      const api = runtime();
      const run = deferred<CovenRunResult>();
      vi.mocked(api.send).mockReturnValueOnce(run.promise);
      await ready(api);
      draft('submitted');
      click('Send');
      expect(screen.getByRole('textbox')).toHaveValue('');
      click('Quote');
      expect(screen.getByRole('textbox')).toHaveValue('[quote]');
      if (ending === 'is cancelled') {
        click('Stop');
        await waitFor(() => expect(api.cancel).toHaveBeenCalledOnce());
      }
      await act(async () =>
        run.reject(new Error(ending === 'fails' ? 'Provider failed' : 'Cancelled')),
      );
      await waitFor(() => expect(screen.queryByText('Stop')).not.toBeInTheDocument());
      expect(screen.getByRole('textbox')).toHaveValue('[quote]');
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
      expect(api.send).toHaveBeenCalledTimes(1);
    },
  );

  it('withdraws Try again once a quote edits the restored draft', async () => {
    const api = runtime();
    vi.mocked(api.send).mockRejectedValueOnce(new Error('engine exited'));
    await ready(api);
    draft('work');
    click('Send');
    await screen.findByRole('button', { name: 'Try again' });
    click('Quote');
    expect(screen.getByRole('textbox')).toHaveValue('work[quote]');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the edit declines or a lifecycle change is under way', async () => {
    const api = runtime();
    const change = deferred<undefined>();
    vi.mocked(api.changeChatLifecycle).mockReturnValueOnce(change.promise);
    await ready(api);
    draft('kept');
    click('Decline quote');
    expect(screen.getByTestId('quote')).toHaveTextContent('false');
    click('Archive');
    click('Quote');
    expect(screen.getByTestId('quote')).toHaveTextContent('false');
    expect(screen.getByRole('textbox')).toHaveValue('kept');
    await act(async () => change.resolve(undefined));
  });
});

describe('run options from Settings', () => {
  beforeEach(() => {
    localStorage.clear();
    choice.value = runOptions(DEFAULT_PREFERENCES);
  });

  it('leaves a fresh default chat to the host and sends the Coven Code round limit', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([]);
    await ready(api);
    draft('first turn');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    const input = vi.mocked(api.send).mock.calls[0]?.[0];
    expect(input).toMatchObject({ familiarId: 'f', prompt: 'first turn', maxTurns: 50 });
    expect(input).not.toHaveProperty('sessionId');
    expect(input).not.toHaveProperty('harness');
  });

  it('resumes a Claude chat without applying the Coven Code default or budget', async () => {
    const api = runtime();
    const claude = { ...first, harness: 'claude' };
    vi.mocked(api.listSessions).mockResolvedValue([claude]);
    vi.mocked(api.readSession).mockResolvedValue({ session: claude, events: [] });
    await ready(api);
    choice.value = { ...runOptions(DEFAULT_PREFERENCES), model: 'claude-opus-5-5', maxTurns: 7 };
    draft('continue');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    const input = vi.mocked(api.send).mock.calls[0]?.[0];
    expect(input).toMatchObject({ familiarId: 'f', sessionId: 'one', prompt: 'continue' });
    for (const key of ['harness', 'model', 'maxTurns']) expect(input).not.toHaveProperty(key);
  });

  it('starts a new chat on the chosen harness with the chosen model and reasoning', async () => {
    const api = runtime();
    vi.mocked(api.listSessions).mockResolvedValue([]);
    await ready(api);
    choice.value = {
      harness: 'claude',
      model: 'anthropic/claude-sonnet-5-5',
      think: true,
      speed: 'thorough',
    };
    draft('hello');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.send).mock.calls[0]?.[0]).toMatchObject({
      familiarId: 'f',
      prompt: 'hello',
      harness: 'claude',
      model: 'anthropic/claude-sonnet-5-5',
      think: true,
      speed: 'thorough',
    });
  });

  it('keeps an existing chat on its harness, and never sends Codex what it would ignore', async () => {
    const api = runtime();
    await ready(api);
    choice.value = { harness: 'codex', model: 'openai/gpt-5.5', think: true, speed: 'fast' };
    draft('first');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    const toCovenCode = vi.mocked(api.send).mock.calls[0]?.[0];
    expect(toCovenCode).toMatchObject({ sessionId: 'one', think: true });
    expect(toCovenCode).not.toHaveProperty('model');
    expect(toCovenCode).not.toHaveProperty('harness');
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));

    const codex = { ...second, harness: 'codex' };
    vi.mocked(api.listSessions).mockResolvedValue([first, codex]);
    vi.mocked(api.readSession).mockImplementation(async (id: string) => ({
      session: id === 'two' ? codex : { ...first, id },
      events: [],
    }));
    click('Refresh');
    click('Other familiar');
    await waitFor(() => expect(screen.getByTestId('head')).toHaveTextContent('two'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    choice.value = { harness: 'claude', model: 'openai/gpt-5.5', think: true, speed: 'fast' };
    draft('second');
    click('Send');
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    const toCodex = vi.mocked(api.send).mock.calls[1]?.[0];
    expect(toCodex).toMatchObject({ sessionId: 'two' });
    for (const key of ['harness', 'model', 'think', 'speed'])
      expect(toCodex).not.toHaveProperty(key);
  });

  it('refuses a model id that is not one before anything is sent, and keeps the draft', async () => {
    const api = runtime();
    await ready(api);
    choice.value = { ...runOptions(DEFAULT_PREFERENCES), model: '--model=x' };
    draft('keep me');
    click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "The model in Settings › Model isn't a model id",
    );
    expect(api.send).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('keep me');
  });

  it('passes on the model the conversation reported', async () => {
    const api = runtime();
    vi.mocked(api.readSession).mockResolvedValue({
      session: first,
      events: [{ type: 'system', subtype: 'init', session_id: 'one', model: 'openai/gpt-5.5' }],
    });
    await ready(api);
    await waitFor(() => expect(screen.getByTestId('model')).toHaveTextContent('openai/gpt-5.5'));
  });
});

describe('answering a familiar that asks for permission', () => {
  const approval = {
    id: 'request-1',
    familiarId: 'f',
    summary: 'Create probe.txt',
    requestedAt: 1,
    expiresAt: 2,
  };
  beforeEach(() => {
    localStorage.clear();
    choice.value = runOptions(DEFAULT_PREFERENCES);
  });
  function asking() {
    const api = runtime();
    vi.mocked(api.pendingApprovals).mockResolvedValue([approval]);
    return api;
  }

  it('keeps another engine’s model out of an approved Codex turn', async () => {
    const api = asking();
    const codex = { ...first, harness: 'codex' };
    vi.mocked(api.listSessions).mockResolvedValue([codex]);
    vi.mocked(api.readSession).mockResolvedValue({ session: codex, events: [] });
    await ready(api);
    choice.value = { harness: 'coven-code', model: 'claude-opus-5-5', think: true, speed: 'fast' };
    fireEvent.click(await screen.findByRole('button', { name: 'Allow Create probe.txt' }));
    await waitFor(() => expect(api.allow).toHaveBeenCalledOnce());
    expect(vi.mocked(api.allow).mock.calls[0]?.[0]).toEqual({
      approvalId: 'request-1',
      runId: expect.any(String),
    });
  });

  it('offers what the host says is open, and shows nothing it does not', async () => {
    const view = await ready(runtime());
    expect(screen.queryByRole('button', { name: /^Allow / })).not.toBeInTheDocument();
    view.unmount();
    await ready(asking());
    expect(
      await screen.findByRole('button', { name: 'Allow Create probe.txt' }),
    ).toBeInTheDocument();
  });

  it('names only the request when allowing, and leaves the draft alone', async () => {
    const api = asking();
    await ready(api);
    draft('still typing');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow Create probe.txt' }));
    await waitFor(() => expect(api.allow).toHaveBeenCalledOnce());
    const input = vi.mocked(api.allow).mock.calls[0]?.[0];
    expect(input).toEqual({ approvalId: 'request-1', runId: expect.any(String), maxTurns: 50 });
    expect(api.send).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
    expect(screen.getByRole('textbox')).toHaveValue('still typing');
  });

  it('keeps an allowed request away while the host may not have recorded the answer', async () => {
    const api = asking();
    const running = deferred<{ runId: string; events: never[] }>();
    vi.mocked(api.allow).mockReturnValue(running.promise);
    await ready(api);
    const allow = await screen.findByRole('button', { name: 'Allow Create probe.txt' });
    const reads = vi.mocked(api.pendingApprovals).mock.calls.length;
    fireEvent.click(allow);
    // A read the run's start set off still lists it, as the host hasn't caught up.
    await waitFor(() =>
      expect(vi.mocked(api.pendingApprovals).mock.calls.length).toBeGreaterThan(reads),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('button', { name: 'Allow Create probe.txt' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline Create probe.txt' })).toBeNull();
    vi.mocked(api.pendingApprovals).mockResolvedValue([]);
    await act(async () => {
      running.resolve({ runId: 'run', events: [] });
      await running.promise;
    });
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
  });

  it('asks the host again after a refused Allow, and offers no resend of an empty draft', async () => {
    const api = asking();
    vi.mocked(api.allow).mockRejectedValue(
      new Error('This request expired. Ask the familiar again.'),
    );
    await ready(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow Create probe.txt' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('This request expired.'),
    );
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
    expect(api.pendingApprovals).toHaveBeenCalledTimes(4);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it("won't allow while another run holds the runtime", async () => {
    const api = asking();
    const running = deferred<{ runId: string; events: never[] }>();
    vi.mocked(api.send).mockReturnValue(running.promise);
    await ready(api);
    draft('first');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('f'));
    fireEvent.click(await screen.findByRole('button', { name: 'Allow Create probe.txt' }));
    expect(api.allow).not.toHaveBeenCalled();
    await act(async () => running.resolve({ runId: 'run', events: [] }));
  });

  it('declines through the host, then reads the chat and the requests again', async () => {
    const api = asking();
    await ready(api);
    vi.mocked(api.pendingApprovals).mockResolvedValue([]);
    const reads = vi.mocked(api.readSession).mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name: 'Decline Create probe.txt' }));
    await waitFor(() => expect(api.decline).toHaveBeenCalledExactlyOnceWith('request-1'));
    await waitFor(() =>
      expect(vi.mocked(api.readSession).mock.calls.length).toBeGreaterThan(reads),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Decline Create probe.txt' }),
      ).not.toBeInTheDocument(),
    );
    expect(api.allow).not.toHaveBeenCalled();
  });

  // Only the poll's interval is faked: Testing Library waits on real timeouts.
  function polling() {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  }
  async function poll() {
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
  }

  it('reads the chat again when the phone answers a request this chat shows', async () => {
    polling();
    try {
      const api = asking();
      await ready(api);
      await screen.findByRole('button', { name: 'Decline Create probe.txt' });
      draft('typing here');
      const reads = vi.mocked(api.readSession).mock.calls.length;
      const reading = deferred<Awaited<ReturnType<typeof api.readSession>>>();
      vi.mocked(api.readSession).mockReturnValueOnce(reading.promise);
      // Declined on the phone: the host closed it and wrote its line into the chat.
      vi.mocked(api.pendingApprovals).mockResolvedValue([]);
      await poll();
      await waitFor(() =>
        expect(vi.mocked(api.readSession).mock.calls.length).toBeGreaterThan(reads),
      );
      // The read leaves the person typing here alone.
      expect(screen.getByRole('textbox')).toBeEnabled();
      expect(screen.getByRole('textbox')).toHaveValue('typing here');
      const sessionId = vi.mocked(api.readSession).mock.calls.at(-1)?.[0] ?? '';
      await act(async () => {
        reading.resolve(
          await (vi.mocked(api.readSession).getMockImplementation()?.(sessionId) as ReturnType<
            typeof api.readSession
          >),
        );
      });
      expect(screen.getByRole('textbox')).toHaveValue('typing here');
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Decline Create probe.txt' }),
        ).not.toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(vi.mocked(api.readSession).mock.calls.length).toBeGreaterThan(reads),
      );
      expect(api.decline).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't read this chat again for another familiar's request", async () => {
    polling();
    try {
      const api = runtime();
      vi.mocked(api.pendingApprovals).mockResolvedValue([{ ...approval, familiarId: 'other' }]);
      await ready(api);
      await waitFor(() => expect(api.pendingApprovals).toHaveBeenCalled());
      await act(async () => {
        await Promise.resolve();
      });
      const reads = vi.mocked(api.readSession).mock.calls.length;
      vi.mocked(api.pendingApprovals).mockResolvedValue([]);
      const asked = vi.mocked(api.pendingApprovals).mock.calls.length;
      await poll();
      await waitFor(() =>
        expect(vi.mocked(api.pendingApprovals).mock.calls.length).toBeGreaterThan(asked),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(vi.mocked(api.readSession).mock.calls.length).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  // A read locks the composer, so one right after a run would take the field's focus.
  it("doesn't read the chat again when this window's message closes the request", async () => {
    const api = asking();
    const running = deferred<{ runId: string; events: never[] }>();
    vi.mocked(api.send).mockReturnValue(running.promise);
    await ready(api);
    await screen.findByRole('button', { name: 'Decline Create probe.txt' });
    draft('never mind');
    click('Send');
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('f'));
    // The read the run's start set off may still list it; the host closes it as the message starts.
    await act(async () => {
      await Promise.resolve();
    });
    vi.mocked(api.pendingApprovals).mockResolvedValue([]);
    const reads = vi.mocked(api.readSession).mock.calls.length;
    await act(async () => {
      running.resolve({ runId: 'run', events: [] });
      await running.promise;
    });
    await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Decline Create probe.txt' }),
      ).not.toBeInTheDocument(),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(vi.mocked(api.readSession).mock.calls.length).toBe(reads);
  });

  it('reads the chat after a phone Decline of a request a refused message left open', async () => {
    polling();
    try {
      const api = asking();
      vi.mocked(api.send).mockRejectedValue(new Error('Coven is not running.'));
      await ready(api);
      await screen.findByRole('button', { name: 'Decline Create probe.txt' });
      draft('never mind');
      click('Send');
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('not running'));
      await waitFor(() => expect(screen.getByTestId('run-familiar')).toHaveTextContent('idle'));
      await act(async () => {
        await new Promise((done) => setTimeout(done, 20));
      });
      const reads = vi.mocked(api.readSession).mock.calls.length;
      vi.mocked(api.pendingApprovals).mockResolvedValue([]);
      await poll();
      await waitFor(() =>
        expect(vi.mocked(api.readSession).mock.calls.length).toBeGreaterThan(reads),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the chat once after declining here', async () => {
    const api = asking();
    await ready(api);
    const decline = await screen.findByRole('button', { name: 'Decline Create probe.txt' });
    vi.mocked(api.pendingApprovals).mockResolvedValue([]);
    const reads = vi.mocked(api.readSession).mock.calls.length;
    const asked = vi.mocked(api.pendingApprovals).mock.calls.length;
    fireEvent.click(decline);
    await waitFor(() =>
      expect(vi.mocked(api.pendingApprovals).mock.calls.length).toBeGreaterThan(asked),
    );
    await waitFor(() =>
      expect(vi.mocked(api.readSession).mock.calls.length).toBeGreaterThan(reads),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(vi.mocked(api.readSession).mock.calls.length).toBe(reads + 1);
  });
});
