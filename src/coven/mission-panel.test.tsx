import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MissionAnswer, MissionPreparation, Missions, MissionView } from '../lib/missions';
import { MissionPanel } from './mission-panel';
import { formatAbsoluteTime } from './relative-time';

const ROOT = `familiar:${'a'.repeat(32)}`;
const REVISION = `familiar-revision:${'a'.repeat(32)}:4`;
const DIGEST = '3'.repeat(64);
const ID = `mission-${'b'.repeat(32)}`;
const familiar = {
  id: 'sage',
  projectAccess: [{ name: 'Chat', path: '/work/chat', access: 'read' as const }],
};
const ready: MissionPreparation = {
  status: 'ready',
  familiarId: 'sage',
  rootId: ROOT,
  revisionId: REVISION,
  envelopeId: 'r0-read.2',
  envelopeDigest: DIGEST,
  claudeNeeded: '2.1.305',
  claudeFound: '2.1.305',
  claudeInstall: 'claude install 2.1.305',
};

function view(overrides: Partial<MissionView> = {}): MissionView {
  return {
    missionId: ID,
    familiarId: 'sage',
    revision: 2,
    state: 'unavailable',
    terminal: true,
    reason: 'authority_unavailable',
    rootId: ROOT,
    revisionId: REVISION,
    principalId: `principal:coven-local-owner:${'c'.repeat(32)}`,
    statement: 'Why does the build fail?',
    projectCwd: '/work/chat',
    envelopeId: 'r0-read.2',
    scopes: [{ path: 'README.md', recursive: false }],
    submittedAt: '2026-10-18T12:00:00.000Z',
    validUntil: '2026-10-18T12:10:00.000Z',
    attempts: 0,
    result: {
      outcome: 'unavailable',
      settledAt: '2026-10-18T12:00:01.000Z',
      observation: 'unknown',
      reports: 0,
      usage: null,
    },
    ...overrides,
  };
}

function queued(): MissionView {
  const mission = view({ state: 'queued', terminal: false, revision: 1 });
  delete mission.reason;
  delete mission.result;
  return mission;
}

function client(overrides: Partial<Missions> = {}): Missions {
  return {
    prepare: vi.fn().mockResolvedValue(ready),
    readable: vi.fn(async (_familiar: string, _project: string, folder: string) =>
      folder === 'src'
        ? {
            path: 'src',
            entries: [{ name: 'app', path: 'src/app', folder: true, selectable: true }],
            more: false,
          }
        : {
            path: '',
            entries: [
              { name: 'src', path: 'src', folder: true, selectable: false },
              { name: 'README.md', path: 'README.md', folder: false, selectable: true },
            ],
            more: false,
          },
    ),
    list: vi.fn().mockResolvedValue([]),
    submit: vi.fn().mockResolvedValue({ kind: 'view', mission: view() }),
    get: vi.fn().mockResolvedValue({ kind: 'view', mission: view() }),
    cancel: vi.fn().mockResolvedValue({ kind: 'settled', mission: view({ revision: 4 }) }),
    watch: vi.fn().mockResolvedValue(undefined),
    stopWatch: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

async function compose() {
  // With missions listed, the form waits behind New mission.
  const add = screen.queryByRole('button', { name: 'New mission' });
  if (add) fireEvent.click(add);
  fireEvent.change(await screen.findByLabelText('Title'), {
    target: { value: 'Why does the build fail?' },
  });
  fireEvent.change(screen.getByLabelText('What should Sage look into?'), {
    target: { value: 'Read the last CI log.' },
  });
  await choose();
  fireEvent.click(screen.getByRole('button', { name: 'Review mission' }));
}

/** Puts README.md on the list of what the mission may read. */
async function choose() {
  fireEvent.click(screen.getByRole('button', { name: 'Choose files and folders' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add README.md' }));
}

/** A mission as Coven 0.5.3 leaves one whose run it can't account for. */
function held(overrides: Partial<MissionView> = {}): MissionView {
  return {
    ...queued(),
    revision: 4,
    state: 'reconciling',
    reason: 'ambiguous_execution',
    attempts: 1,
    ...overrides,
  };
}

describe('Missions tab', () => {
  it('recovers the original mission after an ambiguous initial submission', async () => {
    const api = client({ submit: vi.fn().mockResolvedValue({ kind: 'mismatch', missionId: ID }) });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    const check = await screen.findByRole('button', { name: 'Check again' });
    expect(screen.queryByRole('button', { name: 'Send mission' })).not.toBeInTheDocument();
    fireEvent.click(check);
    expect(await screen.findByText('Couldn’t run')).toBeVisible();
    expect(api.get).toHaveBeenCalledWith(ID);
    expect(api.submit).toHaveBeenCalledTimes(1);
  });

  it('keeps every mission field out of browser storage', async () => {
    // SECURITY.md: no mission content reaches localStorage or sessionStorage.
    // This guards the whole tab: composing, reviewing, sending and showing
    // Coven's answer leave both stores exactly as they were.
    window.localStorage.clear();
    window.sessionStorage.clear();
    const api = client();
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(await screen.findByText('Couldn’t run')).toBeVisible();
    expect(api.submit).toHaveBeenCalledTimes(1);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('says why a familiar cannot take a mission and retries on request', async () => {
    const api = client({
      prepare: vi
        .fn()
        .mockResolvedValueOnce({ status: 'unavailable', reason: 'update-coven', detail: '' })
        .mockResolvedValueOnce({
          status: 'unavailable',
          reason: 'familiar-unregistered',
          detail: '',
        }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText(/Missions need a newer version of Coven/)).toBeVisible();
    expect(screen.getByRole('group', { name: 'Update Coven to use Missions' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy command' })).toBeNull();
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // The command is set as code and offered with its own Copy button.
    const notice = await screen.findByRole('group', { name: 'Sage isn’t set up for missions' });
    expect(notice).toHaveTextContent('Run this command in a terminal, then choose Try again.');
    expect(within(notice).getByText('coven familiar-ledger register sage').tagName).toBe('CODE');
    expect(within(notice).getByRole('button', { name: 'Copy command' })).toBeVisible();
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(api.submit).not.toHaveBeenCalled();
  });

  it('keeps Coven’s raw message behind Technical details when it cannot take a mission (#809)', async () => {
    const raw =
      'Error: no running Coven daemon was found (selected Coven daemon socket disappeared during discovery: No such file or directory (os error 2)); start it with `coven daemon start`';
    const api = client({
      prepare: vi
        .fn()
        .mockResolvedValue({ status: 'unavailable', reason: 'coven-not-ready', detail: raw }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(
      await screen.findByText(/Coven isn’t running, or was started before an update/),
    ).toBeVisible();
    const details = screen.getByRole('button', { name: 'Technical details' });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(raw)).not.toBeVisible();
    fireEvent.click(details);
    expect(screen.getByText(raw)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy technical details' })).toBeVisible();
  });

  it('shows no Technical details when Coven gave no raw message', async () => {
    const api = client({
      prepare: vi
        .fn()
        .mockResolvedValue({ status: 'unavailable', reason: 'update-coven', detail: '' }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText(/Missions need a newer version of Coven/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Technical details' })).not.toBeInTheDocument();
  });

  it('shows the exact familiar revision before sending, then Coven’s answer', async () => {
    const api = client();
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    const review = screen.getByRole('region', { name: 'Review mission' });
    expect(review).toHaveTextContent('Read the last CI log.');
    expect(review).toHaveTextContent('Sage, version 4');
    expect(within(review).getByText('Scoped read')).toBeVisible();
    expect(within(review).getByText(/runs under your Mac account/)).toBeVisible();
    expect(review).toHaveTextContent(REVISION);
    expect(review).toHaveTextContent('/work/chat');
    expect(review).toHaveTextContent('README.md');
    expect(review).toHaveTextContent(
      'Anthropic, through Claude Code 2.1.305 on this computer. Anthropic bills your saved API key.',
    );
    expect(review).not.toHaveTextContent(/paid cloud/);
    // The title leads; the exact revision waits under Technical details.
    expect(within(review).getByRole('heading', { name: 'Why does the build fail?' })).toBeVisible();
    expect(within(review).getByText(`Revision ${REVISION}`)).not.toBeVisible();
    fireEvent.click(within(review).getByRole('button', { name: 'Technical details' }));
    expect(within(review).getByText(`Revision ${REVISION}`)).toBeVisible();
    expect(api.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(await screen.findByText('Couldn’t run')).toBeVisible();
    expect(
      screen.getByText(
        'Nothing ran. Coven couldn’t start the mission, and didn’t say why. Check that your saved Anthropic API key is the right one, and reinstall Claude Code 2.1.305 if it came from somewhere else. Coven also won’t start one on a computer where an organization manages Claude Code.',
      ),
    ).toBeVisible();
    // It ended, so what was sent is folded under its outcome.
    expect(screen.getByText('Owner')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Mission details' }));
    expect(screen.getByText('Owner')).toBeVisible();
    // The owner in words; its identifier waits under the card's Technical details.
    expect(screen.getByText('This computer’s Coven')).toBeVisible();
    const owner = `Owner principal:coven-local-owner:${'c'.repeat(32)}`;
    expect(screen.getByText(owner)).not.toBeVisible();
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Technical details' }).at(-1) as HTMLElement,
    );
    expect(screen.getByText(owner)).toBeVisible();
    expect(screen.getByText('Coven reported no usage.')).toBeVisible();
    expect(api.submit).toHaveBeenCalledWith({
      familiarId: 'sage',
      rootId: ROOT,
      revisionId: REVISION,
      envelopeDigest: DIGEST,
      projectCwd: '/work/chat',
      scopes: [{ path: 'README.md', recursive: false }],
      statement: 'Why does the build fail?',
      prompt: 'Read the last CI log.',
      timeoutMinutes: 10,
    });
    // A settled mission is followed no further, and offers no cancel.
    expect(api.watch).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel mission' })).not.toBeInTheDocument();
  });

  it('asks for a fresh review when the familiar changed', async () => {
    const api = client({
      submit: vi.fn().mockResolvedValue({
        kind: 'refused',
        code: 'REVISION_CONFLICT',
        message: 'stale',
        currentRevisionId: `familiar-revision:${'a'.repeat(32)}:5`,
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(
      await screen.findByText(
        'Sage changed since you reviewed this mission. Review it again before sending.',
      ),
    ).toBeVisible();
    await waitFor(() => expect(api.prepare).toHaveBeenCalledTimes(2));
  });

  it('never presents an unanswered submit as nothing happened', async () => {
    const api = client({
      submit: vi.fn().mockResolvedValue({ kind: 'checking', missionId: ID }),
      get: vi.fn().mockResolvedValue({ kind: 'never-sent', missionId: ID }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(
      await screen.findByText(
        'Checking whether Coven received this mission. Chat will keep asking.',
      ),
    ).toBeVisible();
    expect(api.watch).toHaveBeenCalledWith(ID, expect.any(Function));
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(
      await screen.findByText('This mission never reached Coven, so nothing ran.'),
    ).toBeVisible();
  });

  it('requires a new choice to remove a mission that ended during cancellation', async () => {
    let push!: (answer: MissionAnswer) => void;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      watch: (_id, update) => {
        push = update;
        return new Promise<void>(() => {});
      },
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    act(() => push({ kind: 'view', mission: view() }));
    expect(screen.queryByRole('group', { name: 'Remove this mission?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove' }).closest('li')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    expect(api.cancel).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('drops a cancellation question when the watch loses contact and recovers', async () => {
    let push!: (answer: MissionAnswer) => void;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      watch: (_id, update) => {
        push = update;
        return new Promise<void>(() => {});
      },
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    const elsewhere = screen.getByRole('button', { name: 'New mission' });
    elsewhere.focus();
    act(() => push({ kind: 'unreachable', missionId: ID, message: 'Offline' }));
    expect(elsewhere).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeVisible();
    act(() => push({ kind: 'view', mission: queued() }));
    expect(screen.queryByRole('group', { name: 'Cancel this mission?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel mission' })).toBeVisible();
  });

  it('follows open missions, drops answers for another familiar, and cancels', async () => {
    let push: (answer: MissionAnswer) => void = () => {};
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      watch: vi.fn((_id: string, onAnswer: (answer: MissionAnswer) => void) => {
        push = onAnswer;
        return new Promise<void>(() => {});
      }),
    });
    const { unmount } = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Waiting to start')).toBeVisible();
    await waitFor(() => expect(api.watch).toHaveBeenCalledTimes(1));

    // M-11 b: a view for another familiar never reaches the card.
    act(() =>
      push({ kind: 'view', mission: { ...queued(), familiarId: 'astra', state: 'running' } }),
    );
    expect(screen.queryByText('Running')).not.toBeInTheDocument();
    // An older revision never replaces a newer one.
    act(() => push({ kind: 'view', mission: { ...queued(), revision: 3, state: 'running' } }));
    expect(screen.getByText('Running')).toBeVisible();
    act(() => push({ kind: 'view', mission: queued() }));
    expect(screen.getByText('Running')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    // Cancelling can leave the project held, so it asks once and says so.
    const confirm = screen.getByRole('group', { name: 'Cancel this mission?' });
    expect(confirm).toHaveTextContent(
      'If it has started, Coven may not be able to confirm that it stopped. Sage then can’t take another mission in this project until Coven settles this one.',
    );
    expect(api.cancel).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel mission' }));
    expect(
      await screen.findByText('The mission had already finished, so there was nothing to cancel.'),
    ).toBeVisible();
    expect(api.cancel).toHaveBeenCalledWith(ID);
    unmount();
    expect(api.stopWatch).toHaveBeenCalledWith(ID);
  });

  it('keeps following a mission a retry re-followed after the old watch settles', async () => {
    const watches: Array<() => void> = [];
    const api = client({
      prepare: vi.fn().mockRejectedValue(new Error('Coven is not running')),
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      watch: vi.fn(
        () =>
          new Promise<void>((done) => {
            watches.push(done);
          }),
      ),
    });
    const { unmount } = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await waitFor(() => expect(api.watch).toHaveBeenCalledTimes(1));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(retry);
    // The retry stops the first watch and follows the mission again.
    await waitFor(() => expect(api.watch).toHaveBeenCalledTimes(2));
    expect(api.stopWatch).toHaveBeenCalledTimes(1);
    // The stopped watch settles only now, after the new one started.
    await act(async () => watches[0]?.());
    unmount();
    // The newer watch is still tracked, so leaving the panel stops it too.
    expect(api.stopWatch).toHaveBeenCalledTimes(2);
    expect(api.stopWatch).toHaveBeenLastCalledWith(ID);
  });

  it('dates a mission’s Sent time the way Overview dates Last activity (#809)', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Couldn’t run')).toBeVisible();
    const sent = screen.getByText(formatAbsoluteTime('2026-10-18T12:00:00.000Z'));
    expect(sent.tagName).toBe('TIME');
    expect(sent).toHaveAttribute('dateTime', '2026-10-18T12:00:00.000Z');
    // Medium date and short time, as Overview shows it; no numeric date or seconds.
    expect(sent.textContent).toMatch(/^Oct 18, 2026\b/);
    expect(sent.textContent).not.toBe(new Date('2026-10-18T12:00:00.000Z').toLocaleString());
  });

  it.each([
    { state: 'cancelling', cancellation: 'pending' },
    { state: 'reconciling', cancellation: 'recovery_required' },
  ] as const)(
    'checks the same mission for a $cancellation cancellation receipt',
    async (receipt) => {
      const recovering = {
        ...queued(),
        ...receipt,
      };
      const api = client({
        list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
        get: vi.fn().mockResolvedValue({ kind: 'view', mission: recovering }),
      });
      render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
      expect(
        await screen.findByText(
          receipt.cancellation === 'pending'
            ? 'Coven received the stop request. The mission may still be running.'
            : /You asked Coven to stop this mission, but Coven can’t confirm that it did/,
        ),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Cancel mission' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
      expect(api.get).toHaveBeenLastCalledWith(ID);
      expect(api.cancel).not.toHaveBeenCalled();
      expect(api.submit).not.toHaveBeenCalled();
    },
  );

  it('shows cache-only usage on a recovered completed mission', async () => {
    const mission = view({
      state: 'completed',
      attempts: 1,
      result: {
        outcome: 'completed',
        settledAt: '2026-10-18T12:01:00.000Z',
        observation: 'complete',
        reports: 1,
        usage: { cacheReadTokens: 450, cacheWriteTokens: 0 },
      },
    });
    delete mission.reason;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText(/^Coven counts one report/)).toHaveTextContent(
      'Coven counts one report from this mission. Chat can’t show it.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mission details' }));
    expect(screen.getByText('450 tokens read from cache, 0 written')).toBeVisible();
    expect(api.submit).not.toHaveBeenCalled();
  });

  it('hides completed siblings and ignores late actions until fresh owner reads', async () => {
    const sibling = `mission-${'d'.repeat(32)}`;
    let publish: (answer: MissionAnswer) => void = () => {};
    let rejectCancel: (reason: Error) => void = () => {};
    let submit: (answer: MissionAnswer) => void = () => {};
    const api = client({
      list: vi.fn().mockResolvedValue([
        { missionId: ID, phase: 'committed' },
        { missionId: sibling, phase: 'terminal' },
      ]),
      get: vi.fn(async (id: string) => ({
        kind: 'view' as const,
        mission:
          id === ID
            ? queued()
            : view({
                missionId: sibling,
                statement: 'Private sibling',
                projectCwd: '/private/sibling',
              }),
      })),
      watch: vi.fn((_id: string, callback: (answer: MissionAnswer) => void) => {
        publish = callback;
        return new Promise<void>(() => {});
      }),
      cancel: vi.fn(
        () =>
          new Promise<MissionAnswer>((_, reject) => {
            rejectCancel = reject;
          }),
      ),
      submit: vi.fn(
        () =>
          new Promise<MissionAnswer>((resolve) => {
            submit = resolve;
          }),
      ),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Private sibling')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    act(() => publish({ kind: 'mismatch', missionId: ID }));
    expect(screen.queryByText('Private sibling')).not.toBeInTheDocument();
    await act(async () => {
      publish({ kind: 'view', mission: queued() });
      rejectCancel(new Error('old private error'));
      submit({ kind: 'view', mission: view({ statement: 'old private submission' }) });
    });
    expect(
      screen.queryByText(
        /old private|Private sibling|Owner|Couldn’t run|Waiting to start|private\/sibling/,
      ),
    ).not.toBeInTheDocument();
    const checks = screen.getAllByRole('button', { name: 'Check again' });
    expect(checks).toHaveLength(2);
    for (const check of checks) fireEvent.click(check);
    expect(await screen.findByText('Private sibling')).toBeVisible();
    expect(await screen.findByText('Waiting to start')).toBeVisible();
    expect(api.get).toHaveBeenCalledTimes(4);
  });

  it('drops prior watch and get replies after an owner mismatch and restores on a fresh get', async () => {
    let publish: (answer: MissionAnswer) => void = () => {};
    let finishGet: (answer: MissionAnswer) => void = () => {};
    const checked = { kind: 'view', mission: queued() } as const;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'sending' }]),
      get: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'checking', missionId: ID })
        .mockImplementationOnce(
          () =>
            new Promise<MissionAnswer>((resolve) => {
              finishGet = resolve;
            }),
        )
        .mockResolvedValueOnce(checked),
      watch: vi.fn((_id: string, onAnswer: (answer: MissionAnswer) => void) => {
        publish = onAnswer;
        return new Promise<void>(() => {});
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    const oldWatch = publish;
    act(() => oldWatch({ kind: 'mismatch', missionId: ID }));
    await act(async () => {
      finishGet(checked);
      oldWatch(checked);
    });
    expect(
      screen.getByText('Restore the original Coven setup to view this mission.'),
    ).toBeVisible();
    expect(screen.queryByText('Owner')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Waiting to start')).toBeVisible();
    act(() => oldWatch({ kind: 'mismatch', missionId: ID }));
    expect(screen.getByText('Owner')).toBeVisible();
  });

  it('shows missions kept from before a restart and removes a finished one', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Couldn’t run')).toBeVisible();
    expect(api.get).toHaveBeenCalledWith(ID);
    expect(api.watch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    // It asks once; Keep leaves the mission where it was.
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.getByText('Couldn’t run')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('group', { name: 'Remove this mission?' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove mission' }));
    await waitFor(() => expect(screen.queryByText('Couldn’t run')).not.toBeInTheDocument());
    expect(api.remove).toHaveBeenCalledWith(ID);
  });

  it.each([
    {
      vector: 'M-10, an ambiguous run',
      phase: 'committed' as const,
      mission: (() => {
        const checking = view({ state: 'reconciling', terminal: false, revision: 3 });
        checking.reason = 'ambiguous_execution';
        delete checking.result;
        return checking;
      })(),
      label: 'Outcome unknown',
      text: 'Coven can’t confirm how this mission ended. It may have finished, or stopped partway. Sage can’t take another mission in this project until Coven settles this one.',
      removable: false,
    },
    {
      vector: 'M-13, expiry before dispatch',
      phase: 'terminal' as const,
      mission: view({
        state: 'rejected',
        reason: 'expired_before_dispatch',
        result: {
          outcome: 'rejected',
          settledAt: '2026-10-18T12:10:00.000Z',
          observation: 'unknown',
          reports: 0,
          usage: null,
        },
      }),
      label: 'Not started',
      text: 'Nothing ran. Coven couldn’t start the mission in time. Send it again.',
      removable: true,
    },
    {
      vector: 'M-08, a cancel before launch',
      phase: 'terminal' as const,
      mission: (() => {
        const cancelled = view({
          state: 'cancelled',
          cancellation: 'cancelled',
          result: {
            outcome: 'cancelled',
            settledAt: '2026-10-18T12:00:02.000Z',
            observation: 'complete',
            reports: 0,
            usage: null,
          },
        });
        delete cancelled.reason;
        return cancelled;
      })(),
      label: 'Cancelled',
      text: undefined,
      removable: true,
    },
  ])('shows $vector as Coven reports it', async ({ phase, mission, label, text, removable }) => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission }),
      watch: vi.fn(() => new Promise<void>(() => {})),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText(label)).toBeVisible();
    if (text) expect(screen.getByText(text)).toBeVisible();
    // Only a running or waiting mission can be cancelled.
    expect(screen.queryByRole('button', { name: 'Cancel mission' })).not.toBeInTheDocument();
    expect(Boolean(screen.queryByRole('button', { name: 'Remove' }))).toBe(removable);
    expect(screen.queryByText(/nothing changed/i)).not.toBeInTheDocument();
  });

  it('says a mission that was not sent changed nothing', async () => {
    const api = client({
      submit: vi.fn().mockResolvedValue({ kind: 'not-sent', message: 'No running Coven daemon.' }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The mission wasn’t sent, so nothing changed. No running Coven daemon.',
    );
    // The review stays open so the person can send it again.
    expect(screen.getByRole('button', { name: 'Send mission' })).toBeEnabled();
  });
});

describe('Missions tab errors', () => {
  const PREPARE_RAW = 'Unexpected native command: mission_prepare';
  const LIST_RAW = 'Unexpected native command: mission_list';
  const HEADING_DOWN = 'Missions aren’t available right now';
  const HEADING_LIST = 'Chat couldn’t load earlier missions';
  const BODY = 'Check that Coven is running, then choose Try again.';

  /**
   * The card is a group named by its heading; only the heading and body are
   * the alert, so controls and raw details never re-announce it.
   */
  async function errorCard() {
    const alert = await screen.findByRole('alert');
    const card = alert.closest('[role="group"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(screen.getAllByRole('group').filter((group) => group === card)).toHaveLength(1);
    return { alert, card };
  }

  function expectControlsOutsideAlert(alert: HTMLElement, card: HTMLElement) {
    for (const name of ['Technical details', 'Copy technical details', /Try again|Trying again/]) {
      const control = within(card).getByRole('button', { name });
      expect(alert).not.toContainElement(control);
    }
    for (const pre of card.querySelectorAll('pre')) expect(alert).not.toContainElement(pre);
  }

  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  it('does not replace a reopened mission watch with a late submission from the previous tab', async () => {
    const submission = deferred<MissionAnswer>();
    let push!: (answer: MissionAnswer) => void;
    const api = client({
      list: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      submit: vi.fn().mockReturnValue(submission.promise),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      watch: vi.fn((_id: string, update: (answer: MissionAnswer) => void) => {
        push = update;
        return new Promise<void>(() => {});
      }),
    });
    const first = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(api.submit).toHaveBeenCalledOnce();
    first.unmount();

    const second = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await screen.findByText('Waiting to start');
    expect(api.watch).toHaveBeenCalledOnce();
    await act(async () => submission.resolve({ kind: 'checking', missionId: ID }));
    expect(api.watch).toHaveBeenCalledOnce();
    act(() => push({ kind: 'view', mission: view() }));
    expect(screen.getByText('Couldn’t run')).toBeVisible();
    second.unmount();
    expect(api.stopWatch).toHaveBeenCalledOnce();
  });

  it.each(['cancel', 'check'] as const)(
    'does not restart a watch for a late %s answer after leaving Missions',
    async (action) => {
      const pending = deferred<MissionAnswer>();
      const api = client({
        list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
        get: vi
          .fn()
          .mockResolvedValueOnce(
            action === 'cancel'
              ? { kind: 'view', mission: queued() }
              : { kind: 'checking', missionId: ID },
          )
          .mockReturnValue(pending.promise),
        cancel: vi.fn().mockReturnValue(pending.promise),
        watch: vi.fn(() => new Promise<void>(() => {})),
      });
      const panel = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
      if (action === 'cancel') {
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
        expect(api.cancel).toHaveBeenCalledOnce();
      } else {
        fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
        expect(api.get).toHaveBeenCalledTimes(2);
      }
      panel.unmount();
      expect(api.stopWatch).toHaveBeenCalledWith(ID);
      await act(async () => pending.resolve({ kind: 'checking', missionId: ID }));
      expect(api.watch).toHaveBeenCalledOnce();
    },
  );

  it('marks the last live state when updates stop and resumes after Check again', async () => {
    let push!: (answer: MissionAnswer) => void;
    const raw = 'Chat follows four running missions at a time';
    const running = { ...queued(), state: 'running', revision: 2 };
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: running }),
      watch: vi
        .fn()
        .mockRejectedValueOnce(new Error(raw))
        .mockImplementation((_id, update) => {
          push = update;
          return new Promise<void>(() => {});
        }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Can’t check')).toBeVisible();
    expect(screen.getByText(/last seen as “Running”/)).toHaveTextContent('Check again');
    expect(screen.getByText(raw)).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Running')).toBeVisible();
    expect(screen.queryByText(raw)).toBeNull();
    expect(api.watch).toHaveBeenCalledTimes(2);
    act(() => push({ kind: 'view', mission: view({ revision: 3 }) }));
    expect(screen.getByText('Couldn’t run')).toBeVisible();
  });

  it('does not promise automatic checks after a watch fails before receipt', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'sending' }]),
      get: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'checking', missionId: ID })
        .mockResolvedValueOnce({ kind: 'view', mission: view() }),
      watch: vi.fn().mockRejectedValue(new Error('Watch unavailable')),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Can’t check')).toBeVisible();
    expect(screen.getByText(/hasn’t confirmed receipt/)).toHaveTextContent('Check again');
    expect(screen.queryByText(/will keep asking/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Couldn’t run')).toBeVisible();
    expect(api.watch).toHaveBeenCalledOnce();
  });

  it('prepare fails: one alert with the heading, raw text hidden behind "Technical details"', async () => {
    const api = client({ prepare: vi.fn().mockRejectedValue(new Error(PREPARE_RAW)) });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const { alert, card } = await errorCard();
    expect(within(alert).getByText(HEADING_DOWN)).toBeVisible();
    expect(within(alert).getByText(BODY)).toBeVisible();
    expect(screen.queryByText(/Chat couldn’t check whether Coven can take missions/)).toBeNull();
    // The raw error waits behind the disclosure.
    const raw = within(card).getByText(PREPARE_RAW);
    expect(raw).not.toBeVisible();
    const details = within(card).getByRole('button', { name: 'Technical details' });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(raw).toBeVisible();
    expect(raw.tagName).toBe('PRE');
    expect(within(card).getByRole('button', { name: 'Copy technical details' })).toBeVisible();
    expect(screen.getByRole('group', { name: HEADING_DOWN })).toBe(card);
    expectControlsOutsideAlert(alert, card);
    // The alert is the heading and body alone.
    expect(alert).toHaveTextContent(`${HEADING_DOWN}${BODY}`, { normalizeWhitespace: true });
    // No form while Coven can't take missions.
    expect(screen.queryByLabelText('Title')).toBeNull();
  });

  it('prepare and list both fail: exactly one alert, both raw messages under one disclosure', async () => {
    const api = client({
      prepare: vi.fn().mockRejectedValue(new Error(PREPARE_RAW)),
      list: vi.fn().mockRejectedValue(new Error(LIST_RAW)),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const { alert, card } = await errorCard();
    await waitFor(() => expect(within(card).getByText(LIST_RAW, { exact: true })).toBeTruthy());
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(alert).getByText(HEADING_DOWN)).toBeVisible();
    expect(within(card).getAllByRole('button', { name: 'Technical details' })).toHaveLength(1);
    fireEvent.click(within(card).getByRole('button', { name: 'Technical details' }));
    const panel = within(card).getByText(PREPARE_RAW).closest('.fr-disclosure-panel');
    expect(panel).not.toBeNull();
    expect(panel).toContainElement(within(card).getByText(LIST_RAW));
    expect(within(card).getByText(PREPARE_RAW)).toBeVisible();
    expect(within(card).getByText(LIST_RAW)).toBeVisible();
    // No second raw line in another style.
    expect(document.querySelector('.coven-missions-notice')).toBeNull();
    expectControlsOutsideAlert(alert, card);
  });

  it('only list fails: heading "Chat couldn’t load earlier missions"', async () => {
    const api = client({ list: vi.fn().mockRejectedValue(new Error(LIST_RAW)) });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const { alert, card } = await errorCard();
    expect(within(alert).getByText(HEADING_LIST)).toBeVisible();
    expect(within(alert).getByText(BODY)).toBeVisible();
    expect(within(alert).queryByText(HEADING_DOWN)).toBeNull();
    expect(screen.getByRole('group', { name: HEADING_LIST })).toBe(card);
    expect(within(card).getByText(LIST_RAW)).not.toBeVisible();
    // Coven can still take a mission, so the form stays.
    expect(await screen.findByLabelText('Title')).toBeVisible();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('Try again re-runs prepare and list', async () => {
    const api = client({
      prepare: vi.fn().mockRejectedValue(new Error(PREPARE_RAW)),
      list: vi.fn().mockRejectedValue(new Error(LIST_RAW)),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const { card } = await errorCard();
    await waitFor(() => expect(within(card).getByText(LIST_RAW)).toBeTruthy());
    expect(api.prepare).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    fireEvent.click(within(card).getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    // Both still fail: the card stays, once.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Try again' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('ignores a second Try again while the first is still running', async () => {
    const pending = deferred<MissionPreparation>();
    const prepare = vi
      .fn()
      .mockRejectedValueOnce(new Error(PREPARE_RAW))
      .mockReturnValueOnce(pending.promise);
    const api = client({ prepare });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const { alert, card } = await errorCard();
    const retry = within(card).getByRole('button', { name: /Try again/ });
    fireEvent.click(retry);
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    // The card stays while the retry runs, and says so without dropping focus.
    expect(screen.getByRole('alert')).toBe(alert);
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(retry).not.toBeDisabled();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve(ready));
    expect(await screen.findByLabelText('Title')).toBeVisible();
  });

  it('removes the card after a successful retry and keeps focus in the panel', async () => {
    const api = client({
      prepare: vi.fn().mockRejectedValueOnce(new Error(PREPARE_RAW)).mockResolvedValue(ready),
      list: vi.fn().mockRejectedValueOnce(new Error(LIST_RAW)).mockResolvedValue([]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const { card } = await errorCard();
    await waitFor(() => expect(within(card).getByText(LIST_RAW)).toBeTruthy());
    const retry = within(card).getByRole('button', { name: 'Try again' });
    retry.focus();
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    expect(await screen.findByLabelText('Title')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    // Focus lands on the top of the Missions panel, not on <body>.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveTextContent(/Ask Sage to look into something/);
  });

  it('leaves focus alone when the card goes while focus is elsewhere', async () => {
    const api = client({
      prepare: vi.fn().mockRejectedValueOnce(new Error(PREPARE_RAW)).mockResolvedValue(ready),
    });
    render(
      <>
        <button type="button">Outside</button>
        <MissionPanel familiar={familiar} name="Sage" missions={api} />
      </>,
    );
    const { card } = await errorCard();
    const retry = within(card).getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    expect(await screen.findByLabelText('Title')).toBeVisible();
    expect(outside).toHaveFocus();
  });

  it('folds the form behind New mission once missions are listed, and restores it on Cancel', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const add = await screen.findByRole('button', { name: 'New mission' });
    expect(screen.queryByLabelText('Title')).toBeNull();
    fireEvent.click(add);
    const title = await screen.findByLabelText('Title');
    expect(title).toHaveFocus();
    fireEvent.change(title, { target: { value: 'Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'New mission' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'New mission' }));
    expect(await screen.findByLabelText('Title')).toHaveValue('');
  });

  it('keeps project and timeout through Edit but discards them on Cancel', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    const { rerender } = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New mission' }));
    const project = () => screen.getByLabelText('Project folder');
    const limit = () => screen.getByRole('combobox', { name: 'Time limit' });
    fireEvent.change(project(), { target: { value: '/work/temporary' } });
    fireEvent.change(limit(), { target: { value: '60' } });
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(project()).toHaveValue('/work/temporary');
    expect(limit()).toHaveValue('60');
    expect(screen.getByRole('button', { name: 'Remove README.md' })).toBeVisible();

    const updated = {
      ...familiar,
      projectAccess: [{ name: 'Docs', path: '/work/docs', access: 'read' as const }],
    };
    rerender(<MissionPanel familiar={updated} name="Sage" missions={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'New mission' }));
    expect(project()).toHaveValue('/work/docs');
    expect(limit()).toHaveValue('10');
    expect(screen.getByLabelText('What should Sage look into?')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Remove README.md' })).toBeNull();
    expect(api.submit).not.toHaveBeenCalled();
  });

  it('does not pull focus back from another control after the draft closes', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const details = screen.getByRole('button', { name: 'Mission details' });
    details.focus();
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(details).toHaveFocus();
  });

  it('clears the refusal for a discarded draft without hiding an unrelated mission warning', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
      submit: vi
        .fn()
        .mockResolvedValue({ kind: 'refused', code: 'VALIDATION_FAILED', message: 'Invalid path' }),
      remove: vi.fn().mockRejectedValue(new Error('Unable to remove the earlier mission')),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await screen.findByRole('button', { name: 'New mission' });
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid path');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to remove');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to remove');
  });

  it('says what is still missing before Review, and counts the title near its limit', async () => {
    render(<MissionPanel familiar={familiar} name="Sage" missions={client()} />);
    const title = await screen.findByLabelText('Title');
    expect(screen.queryByText(/to review the mission/)).toBeNull();
    fireEvent.change(title, { target: { value: 'x'.repeat(190) } });
    expect(
      screen.getByText(
        'Add what Sage should look into and a file or folder to read to review the mission.',
      ),
    ).toBeVisible();
    expect(screen.getByText('190 of 200')).toBeVisible();
    fireEvent.change(title, { target: { value: 'x'.repeat(205) } });
    expect(screen.getByText('5 over the 200 limit')).toBeVisible();
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Review mission' })).toBeDisabled();
  });

  it('labels a mission Coven no longer has, and asks before forgetting it', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
      get: vi.fn().mockResolvedValue({ kind: 'gone', missionId: ID }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Not found')).toBeVisible();
    expect(screen.getByText(/Coven no longer has this mission/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove mission' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ID));
  });

  it('explains a first mission in three steps, and only before there is one', async () => {
    render(<MissionPanel familiar={familiar} name="Sage" missions={client()} />);
    const steps = await screen.findByRole('list', { name: 'How a mission works' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3);
    expect(steps).toHaveTextContent('Nothing is sent before Send mission.');
    cleanup();
    render(
      <MissionPanel
        familiar={familiar}
        name="Sage"
        missions={client({
          list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
        })}
      />,
    );
    expect(await screen.findByRole('button', { name: 'New mission' })).toBeVisible();
    expect(screen.queryByRole('list', { name: 'How a mission works' })).toBeNull();
    // The list leads once there is one; the explanation goes too.
    expect(screen.queryByText(/look into something in a project/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Missions' })).toBeVisible();
  });

  it('sends the time limit that was chosen', async () => {
    const api = client();
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const limit = await screen.findByRole('combobox', { name: 'Time limit' });
    expect(limit).toHaveValue('10');
    fireEvent.change(limit, { target: { value: '30' } });
    await compose();
    expect(screen.getByRole('region', { name: 'Review mission' })).toHaveTextContent('30 minutes');
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    await waitFor(() =>
      expect(api.submit).toHaveBeenCalledWith(expect.objectContaining({ timeoutMinutes: 30 })),
    );
  });

  it('keeps the form while someone is in it, even when its text is cleared', async () => {
    render(<MissionPanel familiar={familiar} name="Sage" missions={client()} />);
    const title = await screen.findByLabelText('Title');
    title.focus();
    fireEvent.change(title, { target: { value: 'Wrong' } });
    fireEvent.change(title, { target: { value: '' } });
    expect(screen.getByLabelText('Title')).toHaveFocus();
  });

  it('offers New mission, not a first mission, while Coven answers about saved ones', async () => {
    let answer!: (value: MissionAnswer) => void;
    const get = vi.fn(
      () =>
        new Promise<MissionAnswer>((resolve) => {
          answer = resolve;
        }),
    );
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
      get,
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New mission' }));
    expect(screen.queryByRole('list', { name: 'How a mission works' })).toBeNull();
    const title = screen.getByLabelText('Title');
    fireEvent.change(title, { target: { value: 'Wrong' } });
    await act(async () => answer({ kind: 'view', mission: view() }));
    fireEvent.change(title, { target: { value: '' } });
    expect(screen.getByLabelText('Title')).toBe(title);
  });

  it('does not remove twice or offer to keep a mission while removal is pending', async () => {
    let fail!: (reason: Error) => void;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
      remove: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<void>((_, reject) => {
              fail = reject;
            }),
        )
        .mockResolvedValue(undefined),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    const remove = screen.getByRole('button', { name: 'Remove mission' });
    remove.focus();
    fireEvent.click(remove);
    fireEvent.click(remove);
    expect(api.remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveFocus();
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(remove).toBeVisible();
    await act(async () => fail(new Error('Could not remove')));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not remove');
    expect(remove).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(remove);
    await waitFor(() => expect(remove).not.toBeInTheDocument());
    expect(api.remove).toHaveBeenCalledTimes(2);
  });

  it('waits for the current cancellation before asking to cancel again', async () => {
    let finish!: (answer: MissionAnswer) => void;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      cancel: vi.fn(
        () =>
          new Promise<MissionAnswer>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const cancel = () => screen.getByRole('button', { name: 'Cancel mission' });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    fireEvent.click(cancel());
    fireEvent.click(cancel());
    fireEvent.click(cancel());
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(cancel()).toHaveAttribute('aria-disabled', 'true');
    await act(async () => finish({ kind: 'not-sent', message: 'Disconnected' }));
    fireEvent.click(cancel());
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
  });

  it('does not start or imply removal when a watch finishes ahead of a pending cancel', async () => {
    let finish!: (answer: MissionAnswer) => void;
    let push!: (answer: MissionAnswer) => void;
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      watch: (_id, update) => {
        push = update;
        return new Promise<void>(() => {});
      },
      cancel: () =>
        new Promise<MissionAnswer>((resolve) => {
          finish = resolve;
        }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    act(() => push({ kind: 'view', mission: view() }));
    const remove = screen.getByRole('button', { name: 'Remove' });
    expect(remove).not.toHaveAttribute('data-busy');
    fireEvent.click(remove);
    expect(screen.queryByRole('button', { name: 'Remove mission' })).toBeNull();
    await act(async () => finish({ kind: 'settled', mission: view() }));
    fireEvent.click(remove);
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('waits for Check again on this card and lets another card retry independently', async () => {
    const other = `mission-${'c'.repeat(32)}`;
    const api = client({
      list: vi
        .fn()
        .mockResolvedValue([ID, other].map((missionId) => ({ missionId, phase: 'sending' }))),
      get: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'checking', missionId: ID })
        .mockResolvedValueOnce({ kind: 'checking', missionId: other })
        .mockImplementation(() => new Promise<MissionAnswer>(() => {})),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const [first, second] = await screen.findAllByRole('button', { name: 'Check again' });
    if (!first || !second) throw new Error('Expected both mission cards');
    fireEvent.click(first);
    fireEvent.click(first);
    fireEvent.click(second);
    expect(api.get).toHaveBeenCalledTimes(4);
    expect(api.get).toHaveBeenLastCalledWith(other);
  });

  it('keeps keyboard focus through Remove, Keep and Remove mission', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    const { container } = render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    const confirm = screen.getByRole('button', { name: 'Remove mission' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => expect(container.querySelector('.coven-missions-intro')).toHaveFocus());
  });

  it('keeps keyboard focus in the review when a mission is removed beside it', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await screen.findByRole('button', { name: 'New mission' });
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    const confirm = screen.getByRole('button', { name: 'Remove mission' });
    confirm.focus();
    fireEvent.click(confirm);
    // The heading that usually takes focus is gone while the review is open.
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Review mission' })).toHaveFocus(),
    );
  });

  it('lets the keyboard reach long instructions in the review', async () => {
    render(<MissionPanel familiar={familiar} name="Sage" missions={client()} />);
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Build' } });
    fireEvent.change(screen.getByLabelText('What should Sage look into?'), {
      target: { value: 'Read the log' },
    });
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Review mission' }));
    const text = screen.getByRole('group', { name: 'Instructions' });
    expect(text).toHaveTextContent('Read the log');
    expect(text).toHaveAttribute('tabindex', '0');
  });
});

describe('What a mission may read', () => {
  it('asks for a file or folder before Review, and shows the exact list before sending', async () => {
    const api = client();
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Build' } });
    fireEvent.change(screen.getByLabelText('What should Sage look into?'), {
      target: { value: 'Read the log' },
    });
    expect(screen.getByRole('button', { name: 'Review mission' })).toBeDisabled();
    expect(screen.getByText('Add a file or folder to read to review the mission.')).toBeVisible();
    await choose();
    // A top-level folder can be opened but not added whole.
    expect(screen.queryByRole('button', { name: 'Add src' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open src' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add src/app' }));
    expect(api.readable).toHaveBeenLastCalledWith('sage', '/work/chat', 'src');
    fireEvent.click(screen.getByRole('button', { name: 'Review mission' }));
    const files = screen.getByRole('list', { name: 'Sage may read' });
    expect(
      within(files)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['README.md', 'src/app and everything in it']);
    expect(api.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    await waitFor(() =>
      expect(api.submit).toHaveBeenCalledWith(
        expect.objectContaining({
          scopes: [
            { path: 'README.md', recursive: false },
            { path: 'src/app', recursive: true },
          ],
        }),
      ),
    );
  });

  it('removes an item, and empties the list when the project changes', async () => {
    render(<MissionPanel familiar={familiar} name="Sage" missions={client()} />);
    await screen.findByLabelText('Title');
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Remove README.md' }));
    expect(screen.queryByRole('button', { name: 'Remove README.md' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add README.md' }));
    expect(screen.getByRole('button', { name: 'Remove README.md' })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Project folder'), { target: { value: '/work/other' } });
    expect(screen.queryByRole('button', { name: 'Remove README.md' })).toBeNull();
  });

  it('ignores a folder listing that arrives for the previous project', async () => {
    let answer!: (value: Awaited<ReturnType<Missions['readable']>>) => void;
    const readable = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<Missions['readable']>>>((resolve) => {
          answer = resolve;
        }),
    );
    render(<MissionPanel familiar={familiar} name="Sage" missions={client({ readable })} />);
    await screen.findByLabelText('Title');
    fireEvent.click(screen.getByRole('button', { name: 'Choose files and folders' }));
    const late = answer;
    fireEvent.change(screen.getByLabelText('Project folder'), { target: { value: '/work/other' } });
    // Open again for the new project, so a late answer would have somewhere to show.
    fireEvent.click(screen.getByRole('button', { name: 'Choose files and folders' }));
    expect(readable).toHaveBeenLastCalledWith('sage', '/work/other', '');
    await act(async () =>
      late({
        path: '',
        entries: [{ name: 'old.md', path: 'old.md', folder: false, selectable: true }],
        more: false,
      }),
    );
    expect(screen.queryByRole('button', { name: 'Add old.md' })).toBeNull();
  });

  it('ignores a listing for a folder the person has left', async () => {
    const answers: Array<(value: Awaited<ReturnType<Missions['readable']>>) => void> = [];
    const readable = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<Missions['readable']>>>((resolve) => {
          answers.push(resolve);
        }),
    );
    render(<MissionPanel familiar={familiar} name="Sage" missions={client({ readable })} />);
    await screen.findByLabelText('Title');
    fireEvent.click(screen.getByRole('button', { name: 'Choose files and folders' }));
    const src = { name: 'src', path: 'src', folder: true, selectable: false };
    await act(async () => answers[0]?.({ path: '', entries: [src], more: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Open src' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to the project folder' }));
    const file = { name: 'old.md', path: 'src/old.md', folder: false, selectable: true };
    await act(async () => answers[1]?.({ path: 'src', entries: [file], more: false }));
    expect(screen.queryByRole('button', { name: 'Add src/old.md' })).toBeNull();
  });

  it('takes typed paths when Chat can’t list the project', async () => {
    const message =
      'Chat can list files only in the familiar’s own projects. Type each path instead.';
    const api = client({ readable: vi.fn().mockRejectedValue(new Error(message)) });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await screen.findByLabelText('Title');
    fireEvent.click(screen.getByRole('button', { name: 'Choose files and folders' }));
    expect(await screen.findByText(message)).toBeVisible();
    const path = screen.getByLabelText('Path inside the project');
    fireEvent.change(path, { target: { value: 'docs/guide.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add file' }));
    expect(path).toHaveValue('');
    fireEvent.change(path, { target: { value: 'src/app' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
    const chosen = screen.getByRole('list', { name: 'Files and folders to read' });
    expect(within(chosen).getAllByRole('listitem')).toHaveLength(2);
    expect(chosen).toHaveTextContent('src/app and everything in it');
  });

  it('says what each earlier mission could read, in the format it was sent in', async () => {
    const older = `mission-${'d'.repeat(32)}`;
    const before = view({
      missionId: older,
      statement: 'Sent before the upgrade',
      envelopeId: 'r0-read.1',
    });
    delete before.scopes;
    const api = client({
      list: vi.fn().mockResolvedValue([
        { missionId: ID, phase: 'terminal' },
        { missionId: older, phase: 'terminal' },
      ]),
      get: vi.fn(async (id: string) => ({
        kind: 'view' as const,
        mission: id === older ? before : view(),
      })),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const card = (await screen.findByText('Sent before the upgrade')).closest('li') as HTMLElement;
    expect(card).toHaveTextContent('Sent in an older format, r0-read.1, with no list of files');
    expect(card).toHaveTextContent(
      'Nothing ran. The Coven you had then recorded missions but couldn’t run them.',
    );
    expect(card).toHaveTextContent('Format r0-read.1');
    const newer = screen.getByText('Why does the build fail?').closest('li') as HTMLElement;
    expect(newer).toHaveTextContent('README.md');
    expect(newer).toHaveTextContent('Format r0-read.2');
    expect(newer).not.toHaveTextContent('older format');
  });
});

describe('Reading saved missions', () => {
  // Each read starts Coven once, so a long list doesn't start it all at once.
  it('asks about two at a time, not every one at once', async () => {
    const ids = Array.from({ length: 12 }, (_, n) => `mission-${n.toString(16).padStart(32, '0')}`);
    let busy = 0;
    let most = 0;
    const api = client({
      list: vi.fn().mockResolvedValue(ids.map((missionId) => ({ missionId, phase: 'terminal' }))),
      get: vi.fn(async (missionId: string) => {
        busy += 1;
        most = Math.max(most, busy);
        await new Promise((done) => setTimeout(done, 1));
        busy -= 1;
        return { kind: 'view' as const, mission: view({ missionId, statement: missionId }) };
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    for (const id of ids) expect(await screen.findByText(id)).toBeVisible();
    // Newest first, as the host lists them.
    expect(screen.getAllByText(/^mission-/).map((title) => title.textContent)).toEqual(ids);
    expect(most).toBeLessThanOrEqual(2);
    expect(screen.queryByText('Chat couldn’t load earlier missions')).toBeNull();
  });

  it('shows the rest when one can’t be read', async () => {
    const other = `mission-${'d'.repeat(32)}`;
    const api = client({
      list: vi.fn().mockResolvedValue([
        { missionId: ID, phase: 'terminal' },
        { missionId: other, phase: 'terminal' },
      ]),
      get: vi.fn(async (id: string) => {
        if (id === ID) throw new Error('unreadable');
        return { kind: 'view' as const, mission: view({ missionId: other, statement: 'Other' }) };
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Other')).toBeVisible();
    expect(await screen.findByText('Chat couldn’t load earlier missions')).toBeVisible();
  });
});

describe('What stops a mission, and what to do about it', () => {
  const unavailable = (reason: string, detail = '') =>
    client({ prepare: vi.fn().mockResolvedValue({ status: 'unavailable', reason, detail }) });

  it.each([
    {
      reason: 'missing-key',
      title: 'Save an Anthropic API key to use Missions',
      text: 'A Claude subscription doesn’t cover them.',
      command: 'pbpaste | coven automations api-key set',
    },
    {
      reason: 'key-unreadable',
      title: 'Coven couldn’t read your saved API key',
      text: 'Save it again',
      command: 'pbpaste | coven automations api-key set',
    },
    {
      reason: 'familiar-inactive',
      title: 'Sage’s current version was withdrawn',
      text: 'Change Sage’s role or files, run this command in a terminal to record the new version, then choose Try again.',
      command: 'coven familiar-ledger adopt sage',
    },
    {
      reason: 'unsupported-computer',
      title: 'Missions don’t run on this computer yet',
      text: 'This version of Coven runs missions only on Macs with Apple silicon.',
      command: undefined,
    },
  ])('explains $reason', async ({ reason, title, text, command }) => {
    render(<MissionPanel familiar={familiar} name="Sage" missions={unavailable(reason)} />);
    const notice = await screen.findByRole('group', { name: title });
    expect(notice).toHaveTextContent(text);
    if (command) expect(within(notice).getByText(command).tagName).toBe('CODE');
    else expect(within(notice).queryByRole('button', { name: 'Copy command' })).toBeNull();
    expect(screen.queryByLabelText('Title')).toBeNull();
  });

  it.each([
    { claudeFound: '2.1.348', text: /Chat found 2\.1\.348/ },
    { claudeFound: undefined, text: /Chat didn’t find Claude Code/ },
  ])('warns about Claude Code $claudeFound without blocking', async ({ claudeFound, text }) => {
    const { claudeFound: _, ...rest } = ready;
    const other = claudeFound ? { ...rest, claudeFound } : rest;
    const api = client({ prepare: vi.fn().mockResolvedValue(other) });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    const notice = await screen.findByRole('group', { name: 'Missions need Claude Code 2.1.305' });
    expect(notice).toHaveTextContent(text);
    expect(within(notice).getByText(/2\.1\.305$/, { selector: 'code' })).toBeVisible();
    await compose();
    expect(screen.getByRole('button', { name: 'Send mission' })).toBeEnabled();
  });

  it.each([
    {
      code: 'REVISION_CONFLICT',
      text: 'Sage’s current version was withdrawn, so Coven won’t take a mission for Sage. The mission wasn’t started.',
    },
    {
      code: 'CONCURRENCY_LIMIT',
      text: 'Coven still holds an earlier mission for Sage in this project, so this one wasn’t started. Wait for that one to finish, or choose another project folder.',
    },
    {
      code: 'AUTHORITY_REQUIRED',
      text: 'Coven’s setup on this computer changed, so this mission wasn’t started. Choose Review mission to check it again.',
    },
  ])('says what $code means and keeps the mission to edit', async ({ code, text }) => {
    const api = client({
      submit: vi.fn().mockResolvedValue({ kind: 'refused', code, message: 'raw from Coven' }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(await screen.findByLabelText('Title')).toHaveValue('Why does the build fail?');
    expect(screen.getByRole('button', { name: 'Remove README.md' })).toBeVisible();
  });

  it('names the Claude Code mismatch when Coven couldn’t start a mission', async () => {
    const api = client({
      prepare: vi.fn().mockResolvedValue({ ...ready, claudeFound: '2.1.348' }),
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(
      await screen.findByText(
        'Nothing ran. Coven couldn’t start the mission, and didn’t say why. It needs Claude Code 2.1.305, and Chat now finds 2.1.348.',
      ),
    ).toBeVisible();
  });

  it.each([
    'authority_unavailable',
    'runtime_unavailable',
    'familiar_revision_stale',
    'expired_before_dispatch',
  ] as const)(
    'claims neither a run nor nothing once Coven opened an attempt (%s)',
    async (reason) => {
      const api = client({
        list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
        get: vi.fn().mockResolvedValue({ kind: 'view', mission: view({ reason, attempts: 1 }) }),
      });
      render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
      expect(await screen.findByText('Why does the build fail?')).toBeVisible();
      expect(screen.queryByText(/Nothing ran/)).toBeNull();
      expect(screen.queryByText(/had started/)).toBeNull();
    },
  );
});

describe('A mission whose outcome Coven can’t confirm', () => {
  it('sends once, however often Send mission is pressed', async () => {
    const submit = vi.fn(() => new Promise<MissionAnswer>(() => {}));
    render(<MissionPanel familiar={familiar} name="Sage" missions={client({ submit })} />);
    await compose();
    const send = screen.getByRole('button', { name: 'Send mission' });
    act(() => {
      send.click();
      send.click();
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('keeps a mission open through a restart, and never says it stopped or did nothing', async () => {
    let push: (answer: MissionAnswer) => void = () => {};
    const running = { ...queued(), state: 'running' as const, revision: 2, attempts: 1 };
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: running }),
      watch: vi.fn((_id: string, onAnswer: (answer: MissionAnswer) => void) => {
        push = onAnswer;
        return new Promise<void>(() => {});
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Running')).toBeVisible();
    act(() => push({ kind: 'view', mission: held({ revision: 3 }) }));
    expect(screen.getByText('Outcome unknown')).toBeVisible();
    expect(screen.getByText(/It may have finished, or stopped partway\./)).toBeVisible();
    expect(screen.queryByText(/Nothing ran|nothing changed|still running/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel mission' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it('stops claiming a state it can’t check, then shows the one Coven gives', async () => {
    let push: (answer: MissionAnswer) => void = () => {};
    const raw =
      "Chat couldn't read the mission from Coven. Error: no running Coven daemon was found";
    const running = { ...queued(), state: 'running' as const, revision: 2, attempts: 1 };
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: running }),
      watch: vi.fn((_id: string, onAnswer: (answer: MissionAnswer) => void) => {
        push = onAnswer;
        return new Promise<void>(() => {});
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText('Running')).toBeVisible();
    act(() => push({ kind: 'unreachable', missionId: ID, message: raw }));
    expect(screen.queryByText('Running')).toBeNull();
    expect(screen.getByText('Can’t check')).toBeVisible();
    expect(
      screen.getByText(
        'Chat can’t check this mission with Coven right now. It was last seen as “Running”, which may be out of date. Chat will keep asking.',
      ),
    ).toBeVisible();
    // The raw message waits under Technical details, and nothing offers to cancel.
    expect(screen.getByText(raw)).not.toBeVisible();
    expect(screen.queryByRole('button', { name: 'Cancel mission' })).toBeNull();
    act(() => push({ kind: 'view', mission: held({ revision: 3 }) }));
    expect(screen.getByText('Outcome unknown')).toBeVisible();
    expect(screen.queryByText('Can’t check')).toBeNull();
  });

  it('keeps asking about a saved mission Coven can’t be asked about yet', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'unreachable', missionId: ID, message: 'down' }),
      watch: vi.fn(() => new Promise<void>(() => {})),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(
      await screen.findByText(
        'Chat can’t check this mission with Coven right now. Chat will keep asking.',
      ),
    ).toBeVisible();
    expect(api.watch).toHaveBeenCalledWith(ID, expect.any(Function));
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('keeps showing the mission when a cancel gets no answer', async () => {
    const running = { ...queued(), state: 'running' as const, revision: 2, attempts: 1 };
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: running }),
      cancel: vi.fn().mockResolvedValue({ kind: 'checking', missionId: ID }),
      watch: vi.fn(() => new Promise<void>(() => {})),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Coven didn’t confirm the cancel, so the mission may still be running. Chat will keep asking Coven to stop it.',
    );
    expect(screen.getByText(running.statement)).toBeVisible();
    expect(screen.getByText('Running')).toBeVisible();
    expect(screen.queryByText(/Checking whether Coven received/)).toBeNull();
  });

  it('never says a mission ran when Coven couldn’t start it', async () => {
    // Coven opens the attempt before its last checks, so a refused launch can
    // count one.
    const refused = view({ attempts: 1, reason: 'authority_unavailable' });
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'terminal' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: refused }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText(/^Coven couldn’t start the mission/)).toBeVisible();
    expect(screen.queryByText(/had started/)).toBeNull();
  });

  it('says a mission that expired on the way can be sent again', async () => {
    const api = client({
      submit: vi.fn().mockResolvedValue({
        kind: 'refused',
        code: 'VALIDATION_FAILED',
        message: 'validUntil has already passed',
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    await compose();
    fireEvent.click(screen.getByRole('button', { name: 'Send mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The mission expired before Coven took it, so it wasn’t started. Review it, then send it again.',
    );
  });

  it('doesn’t claim Claude Code is missing when Chat couldn’t tell', async () => {
    const { claudeFound: _, ...rest } = ready;
    const api = client({ prepare: vi.fn().mockResolvedValue({ ...rest, claudeUnknown: true }) });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(await screen.findByText(/Chat couldn’t tell which version is here/)).toBeVisible();
    expect(screen.queryByText(/didn’t find Claude Code/)).toBeNull();
  });

  it('says a cancel that never reached Coven cancelled nothing', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({ kind: 'view', mission: queued() }),
      cancel: vi.fn().mockResolvedValue({ kind: 'not-sent', message: 'no daemon' }),
      watch: vi.fn(() => new Promise<void>(() => {})),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Chat couldn’t reach Coven, so the mission wasn’t cancelled and may still be running. Check that Coven is running, then cancel again.',
    );
  });

  it('shows a late view from a watch only while it is newer', async () => {
    const done = view({
      state: 'completed',
      revision: 6,
      attempts: 1,
      cancellation: 'lost_to_completion',
    });
    delete done.reason;
    if (done.result) done.result.outcome = 'completed';
    let push: (answer: MissionAnswer) => void = () => {};
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({
        kind: 'view',
        mission: { ...queued(), state: 'running', revision: 2, attempts: 1 },
      }),
      cancel: vi.fn().mockResolvedValue({ kind: 'view', mission: done }),
      watch: vi.fn((_id: string, onAnswer: (answer: MissionAnswer) => void) => {
        push = onAnswer;
        return new Promise<void>(() => {});
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel mission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel mission' }));
    expect(
      await screen.findByText('The mission finished before the cancel reached it.'),
    ).toBeVisible();
    act(() => push({ kind: 'view', mission: held({ revision: 5 }) }));
    expect(screen.getByText('Finished')).toBeVisible();
    expect(screen.queryByText('Outcome unknown')).toBeNull();
  });

  it('says a withdrawn familiar’s mission may have kept going', async () => {
    const api = client({
      list: vi.fn().mockResolvedValue([{ missionId: ID, phase: 'committed' }]),
      get: vi.fn().mockResolvedValue({
        kind: 'view',
        mission: held({ reason: 'familiar_revision_revoked' }),
      }),
    });
    render(<MissionPanel familiar={familiar} name="Sage" missions={api} />);
    expect(
      await screen.findByText(
        /Sage’s current version was withdrawn while the mission ran\. Coven asked it to stop, but can’t confirm that it did\./,
      ),
    ).toBeVisible();
  });
});
