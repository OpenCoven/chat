import { type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type CompanionRunEvent,
  type ObserveCompanionRuns,
  observeCompanionRuns,
} from '../lib/companion-runs';
import {
  type ChatLifecycle,
  type CovenApproval,
  type CovenFamiliar,
  type CovenRunEvent,
  type CovenRunResult,
  type CovenRuntime,
  type CovenSessionHead,
  type CovenSetupStep,
  createCovenRuntime,
} from '../lib/coven-runtime';
import { defaultScreenRelay, type ScreenRelay } from '../lib/screen-relay';
import { type SetWindowTitle, setWindowTitle } from '../lib/window-title';
import {
  type AttachmentSource,
  type ChatAttachment,
  MAX_ATTACHMENTS,
  readAttachments,
} from './attachments';
import { ChatLayout, type LastRun } from './chat-layout';
import { createLiveFrames, type LiveFrame, projectEvents, type ResearchAction } from './events';
import { orderEmblem } from './order-emblem';
import {
  DEFAULT_MAX_TURNS,
  isValidMaxTurns,
  isValidModel,
  type RunOptions,
  sendOptions,
} from './preferences';
import { providerInterruptions } from './provider-interruption';

const defaultRuntime = createCovenRuntime();
const STORAGE_KEY = 'opencoven.chat.navigation.v1';
/** One transcript update per frame keeps long streams smooth. */
const STREAM_FLUSH_MS = 16;
/** The host's cap on how far back one chat can be read (see `MAX_HISTORY_DEPTH`). */
const MAX_HISTORY_DEPTH = 4;
/** Matches host `HISTORY_SESSION_LIMIT` (64) and keeps margin below `OUTPUT_LIMIT` (4 MiB). */
const TAIL_SESSION_LIMIT = 64;
const TAIL_BYTE_LIMIT = 3_500_000;

function withinTailBudget(
  history: readonly CovenRunEvent[],
  turn: readonly CovenRunEvent[],
): boolean {
  const sessions = new Set<string>();
  let bytes = 0;
  for (const list of [history, turn]) {
    for (const item of list) {
      if (typeof item.session_id === 'string' && item.session_id) {
        sessions.add(item.session_id);
        if (sessions.size > TAIL_SESSION_LIMIT) return false;
      }
      bytes += JSON.stringify(item).length + 1;
      if (bytes > TAIL_BYTE_LIMIT) return false;
    }
  }
  return true;
}
/** An open request can be answered on the phone, or expire, while this window watches. */
const APPROVAL_POLL_MS = 5000;
type Navigation = { familiarId: string; sessionId: string; drafts: Record<string, string> };
type Notice = string | { history: string } | { stop: string; runId: string };
function clearHistoryError(current: Notice) {
  return typeof current !== 'string' && 'history' in current ? '' : current;
}
// A history read can report an archive after discovery. Only a refresh may
// lift that restriction. Never replace a different head or its local archive.
function markCliArchive(id: string) {
  return (heads: CovenSessionHead[]) =>
    heads.map((head) =>
      !head.unavailable && head.id === id ? { ...head, cliArchived: true } : head,
    );
}
function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
// A blank error hides the notice and its recovery action. Preserve the
// original diagnostic for copying, without stringifying arbitrary objects.
function runtimeReason(error: unknown, fallback: string) {
  const text = error instanceof Error ? error.message : error;
  return typeof text === 'string' && text.trim() ? text : fallback;
}
function readNavigation(): {
  navigation: Navigation;
  error: string;
  restored: boolean;
  writable: boolean;
} {
  const empty = { familiarId: '', sessionId: '', drafts: {} };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return { navigation: empty, error: '', restored: false, writable: true };
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== 'object' ||
      !value ||
      !('familiarId' in value) ||
      typeof value.familiarId !== 'string' ||
      !('sessionId' in value) ||
      typeof value.sessionId !== 'string'
    ) {
      throw new Error('Saved chat navigation is invalid. The saved value has not been deleted.');
    }
    const navigation = { familiarId: value.familiarId, sessionId: value.sessionId, drafts: {} };
    // Drafts are conversation content and never belong in browser storage
    // (SECURITY.md); overwrite any plaintext left behind by earlier builds.
    if ('drafts' in value) writeNavigation(navigation);
    return { navigation, error: '', restored: true, writable: true };
  } catch (error) {
    return {
      navigation: empty,
      error: `Cannot restore saved navigation: ${errorText(error)}`,
      restored: false,
      writable: false,
    };
  }
}
function writeNavigation(navigation: Navigation) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ familiarId: navigation.familiarId, sessionId: navigation.sessionId }),
  );
}
function draftKey(navigation: Pick<Navigation, 'familiarId'>) {
  return JSON.stringify([navigation.familiarId, '']);
}

function selectCanonical(
  previous: Navigation,
  familiars: readonly CovenFamiliar[],
  sessions: readonly CovenSessionHead[],
  archived: boolean,
): Navigation {
  const eligible = familiars.filter(
    (familiar) =>
      Boolean(sessions.find((session) => session.familiarId === familiar.id)?.archived) ===
      archived,
  );
  const familiarId = eligible.some((item) => item.id === previous.familiarId)
    ? previous.familiarId
    : (eligible[0]?.id ?? '');
  const head = sessions.find((session) => session.familiarId === familiarId);
  const next = { ...previous, familiarId, sessionId: head?.id ?? '' };
  const key = draftKey(next);
  const oldKey = JSON.stringify([familiarId, next.sessionId]);
  if (
    next.sessionId &&
    previous.sessionId === next.sessionId &&
    next.drafts[key] === undefined &&
    next.drafts[oldKey] !== undefined
  ) {
    next.drafts = { ...next.drafts, [key]: next.drafts[oldKey] ?? '' };
  }
  return next;
}

export function ChatApp({
  runtime = defaultRuntime,
  screen = defaultScreenRelay,
  onWindowTitle = setWindowTitle,
  observePhoneRuns = observeCompanionRuns,
}: {
  observePhoneRuns?: ObserveCompanionRuns;
  runtime?: CovenRuntime;
  screen?: ScreenRelay;
  onWindowTitle?: SetWindowTitle;
}) {
  const [saved] = useState(readNavigation);
  const [navigation, setNavigation] = useState(saved.navigation);
  const navigationRef = useRef(navigation);
  const [familiars, setFamiliars] = useState<CovenFamiliar[]>([]);
  const [sessions, renderSessions] = useState<CovenSessionHead[]>([]);
  // Lifecycle actions can settle after a phone listing, even in the same render batch.
  const sessionsRef = useRef(sessions);
  function setSessions(update: SetStateAction<CovenSessionHead[]>) {
    const next = typeof update === 'function' ? update(sessionsRef.current) : update;
    sessionsRef.current = next;
    renderSessions(next);
  }
  const selectedSession = sessions.find((session) => session.id === navigation.sessionId);
  const cliArchived = Boolean(selectedSession?.cliArchived);
  const chatUnavailable = selectedSession?.unavailable === true;
  const [events, setEvents] = useState<CovenRunEvent[]>([]);
  const eventsRef = useRef(events);
  eventsRef.current = events;
  // The host holds only the newest part of this chat's history; nothing failed.
  const [partial, setPartial] = useState(false);
  const partialRef = useRef(partial);
  partialRef.current = partial;
  // How far back the open chat has been read. Tied to the chat, so opening
  // another one starts from the usual budget again.
  const [history, setHistory] = useState<{ session: string; depth: number; parent?: string }>({
    session: '',
    depth: 1,
  });
  const depth = history.session === navigation.sessionId ? history.depth : 1;
  const depthRef = useRef(depth);
  depthRef.current = depth;
  const [reads, setReads] = useState(0);
  const [runOutputs, setRunOutputs] = useState<
    Record<
      string,
      {
        events: CovenRunEvent[];
        frame?: LiveFrame;
        error: string;
        sessionId: string;
        retryable?: boolean;
      }
    >
  >({});
  const [status, setStatus] = useState('Checking local Coven...');
  const [available, setAvailable] = useState(false);
  // For callbacks that outlive the render that made them, such as the phone's.
  const availableRef = useRef(available);
  availableRef.current = available;
  const [setup, setSetup] = useState<CovenSetupStep | undefined>();
  const [loading, setLoading] = useState(true);
  // A reader can leave and return while a reply streams. Replacing the history
  // retires its read failure, even if another alert happens to use the same text.
  const [notice, setError] = useState<Notice>(saved.error);
  const localNotice =
    typeof notice === 'string' ? notice : 'history' in notice ? notice.history : notice.stop;
  // Companion events identify the familiar, which may not be the one on screen.
  const [phoneFailures, setPhoneFailures] = useState(() => new Map<string, string>());
  const phoneError = phoneFailures.get(navigation.familiarId);
  const showingPhoneFailure = Boolean(phoneError && !localNotice);
  const error = localNotice || phoneError || '';
  const reportPhoneFailure = useCallback((id: string, reason?: string) => {
    setPhoneFailures((previous) => {
      if (previous.get(id) === reason) return previous;
      const next = new Map(previous);
      if (reason) next.set(id, reason);
      else next.delete(id);
      return next;
    });
  }, []);
  const [localBusy, setBusy] = useState(false);
  const [phoneRun, setPhoneRun] = useState<CompanionRunEvent | null>(null);
  const phoneRunRef = useRef<CompanionRunEvent | null>(null);
  const busy = localBusy || phoneRun !== null;
  // The familiar the active run addresses. Selection may move while a run is
  // live, and the layout must not credit the run to whichever familiar is shown.
  const [runFamiliarId, setRunFamiliarId] = useState('');
  const [approvals, setApprovals] = useState<CovenApproval[]>([]);
  const [answeringApproval, setAnsweringApproval] = useState(false);
  const approvalReads = useRef(0);
  /** Requests being allowed: the host may not have recorded the answer yet. */
  const allowing = useRef(new Set<string>());
  /** The requests the last read returned, and those this window declined. */
  const shownApprovals = useRef<CovenApproval[]>([]);
  const answeredHere = useRef(new Set<string>());
  const quietRead = useRef(false);
  const [runStartedAt, setRunStartedAt] = useState(0);
  // How each familiar's most recent run in this window ended, and how long it took.
  const [lastRuns, setLastRuns] = useState<Record<string, LastRun>>({});
  // Runs that ended while another familiar was shown, until that familiar is
  // opened again: the sidebar row says a reply arrived or the run failed.
  const [finished, setFinished] = useState<Record<string, 'reply' | 'error' | 'unfinished'>>({});
  // A retry belongs to one failed turn. Its eligibility follows the notice
  // through a history read and disappears with it on chat replacement.
  function setRetryable(key: string, retryable: boolean) {
    setRunOutputs((previous) => {
      const output = previous[key];
      if (!output?.error || Boolean(output.retryable) === retryable) return previous;
      return { ...previous, [key]: { ...output, retryable } };
    });
  }
  const draftVersions = useRef<Record<string, number>>({});
  const [reconciling, setReconciling] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [archived, setArchived] = useState(false);
  const archivedRef = useRef(false);
  const [changingLifecycle, setChangingLifecycle] = useState(false);
  const lifecyclePending = useRef<symbol | null>(null);
  const lifecycleRevision = useRef(0);
  const desktopRevision = useRef(0);
  const lastDesktopTurn = useRef(new Map<string, number>());
  const [attachments, setAttachments] = useState<Record<string, ChatAttachment[]>>({});
  const attachmentRef = useRef(attachments);
  // File reads can outlive navigation. The synchronous guard and the
  // rendered busy state must agree even when two reads finish together.
  const [readingFiles, setReadingFiles] = useState<ReadonlySet<string>>(() => new Set());
  const selecting = useRef(readingFiles);
  function markReading(key: string, pending: boolean) {
    const next = new Set(selecting.current);
    if (pending) next.add(key);
    else next.delete(key);
    selecting.current = next;
    setReadingFiles(next);
  }
  const [refresh, setRefresh] = useState(0);
  const lifetime = useRef(0);
  const readId = useRef(0);
  const readingSession = useRef('');
  const settledSession = useRef<{ id: string; depth: number } | null>(null);
  const activeRun = useRef<{
    id: string;
    key: string;
    cancelRequested: boolean;
    settled: boolean;
    /** What its chat showed when the reader left it, to show again on return. */
    left?: { id: string; depth: number; events: CovenRunEvent[]; partial: boolean };
    /** The chat its reply is going into, once Coven has said so. */
    session?: string;
    /** The chat it started from was asked for after that, and refused. */
    unread?: boolean;
  } | null>(null);

  // Publish the lock with the selection. Waiting for the read effect exposes
  // an editable composer for one commit before the new history is available.
  function navigateForRead(next: Navigation) {
    // While Coven is out of reach nothing is read, so nothing would clear the lock.
    if (
      availableRef.current &&
      next.sessionId &&
      next.sessionId !== navigationRef.current.sessionId
    )
      setLoading(true);
    navigate(next);
  }

  // Files stay approved while the conversation they were added to moves on to its
  // next saved chat. Any other change of chat asks again.
  function carryApproval(key: string, from: string, to: string) {
    const files = attachmentRef.current[key];
    if (from === to || !files?.some((file) => file.approvedSession === from)) return;
    attachmentRef.current = {
      ...attachmentRef.current,
      [key]: files.map((file) =>
        file.approvedSession === from ? { ...file, approvedSession: to } : file,
      ),
    };
    setAttachments(attachmentRef.current);
  }

  function navigate(next: Navigation, verifiedDepth?: number) {
    const previous = navigationRef.current;
    if (previous.familiarId !== next.familiarId || previous.sessionId !== next.sessionId) {
      if (verifiedDepth !== undefined && previous.familiarId === next.familiarId) {
        setHistory({ session: next.sessionId, depth: verifiedDepth, parent: previous.sessionId });
      } else {
        // Coven moves a familiar to its reply's chat as the run starts, and won't
        // read the earlier one again. So the run holds what that chat showed.
        const run = activeRun.current;
        if (run?.key === draftKey(previous) && eventsRef.current.length)
          run.left = {
            id: previous.sessionId,
            depth: depthRef.current,
            events: eventsRef.current,
            partial: partialRef.current,
          };
        const left =
          run?.key === draftKey(next) && run.left?.id === next.sessionId ? run.left : undefined;
        if (left) {
          settledSession.current = { id: left.id, depth: left.depth };
          setLoading(false);
        }
        // Commit the selection and withdrawal of the old transcript together.
        // A delayed or failed read must never expose another familiar's reply.
        setHistory({ session: next.sessionId, depth: left?.depth ?? 1 });
        setEvents(left?.events ?? []);
        setPartial(left?.partial ?? false);
        setError(clearHistoryError);
      }
    }
    navigationRef.current = next;
    setNavigation(next);
    if (
      !saved.writable ||
      (previous.familiarId === next.familiarId && previous.sessionId === next.sessionId)
    )
      return;
    try {
      writeNavigation(next);
    } catch (failure) {
      setError(`Navigation is only remembered until this window closes: ${errorText(failure)}`);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly restarts CLI discovery.
  useEffect(() => {
    const life = ++lifetime.current;
    activeRun.current = null;
    lifecyclePending.current = null;
    setChangingLifecycle(false);
    setBusy(false);
    setReconciling(false);
    setRunFamiliarId('');
    setRunStartedAt(0);
    // lastRuns survives a refresh: it describes this window, not this load.
    setFinished({});
    setPhoneFailures(new Map());
    setCancelling(false);
    setLoading(true);
    setAvailable(false);
    setSetup(undefined);
    setEvents([]);
    setRunOutputs({});
    async function start() {
      let reading = false;
      try {
        const health = await runtime.status({ workspace: true });
        if (lifetime.current !== life) return;
        if (!health.available) {
          setSetup(health.setup);
          setStatus(
            health.error ?? 'Install the Coven CLI, then reopen the desktop app and refresh.',
          );
          setFamiliars([]);
          setSessions([]);
          return;
        }
        const [nextFamiliars, nextSessions] = health.workspace
          ? ([health.workspace.familiars, health.workspace.sessions] as const)
          : await Promise.all([runtime.listFamiliars(), runtime.listSessions()]);
        if (lifetime.current !== life) return;
        setFamiliars(nextFamiliars);
        setSessions(nextSessions);
        setAvailable(true);
        setStatus(`Coven ${health.version ?? 'CLI'} · local sessions`);
        const next = selectCanonical(
          navigationRef.current,
          nextFamiliars,
          nextSessions,
          archivedRef.current,
        );
        navigate(next);
        // Keep the initial lock until the history effect verifies the listed head.
        reading = Boolean(next.sessionId);
      } catch (failure) {
        if (lifetime.current === life) {
          setError(errorText(failure));
          setStatus(
            'Coven could not be loaded. Check your CLI installation and configuration, then refresh.',
          );
        }
      } finally {
        if (lifetime.current === life && !reading) setLoading(false);
      }
    }
    void start();
    return () => {
      ++lifetime.current;
      ++readId.current;
      const run = activeRun.current;
      if (run && !run.settled && !run.cancelRequested) {
        run.cancelRequested = true;
        void runtime
          .cancel(run.id)
          .catch((failure: unknown) =>
            console.error('Coven cancellation on close failed:', failure),
          );
      }
    };
  }, [runtime, refresh]);

  // A listing also replaces background selections. A prior error or partial
  // reply must not follow a familiar into a different conversation. The active
  // run checks its own parent and successor separately during reconciliation.
  function publishListing(next: CovenSessionHead[]) {
    const running = activeRun.current?.key;
    setSessions(next);
    setRunOutputs((previous) => {
      if (!Object.keys(previous).length) return previous;
      const heads = new Map(
        next.map((head) => [draftKey({ familiarId: head.familiarId ?? '' }), head.id]),
      );
      return Object.fromEntries(
        Object.entries(previous).filter(
          ([key, output]) => key === running || output.sessionId === (heads.get(key) ?? ''),
        ),
      );
    });
  }

  // Phone runs use the same host guard, but belong to the phone: closing this
  // webview must not cancel them. Completion reloads the shared saved history.
  // biome-ignore lint/correctness/useExhaustiveDependencies: navigate reads refs and stable setters.
  useEffect(() => {
    let alive = true;
    phoneRunRef.current = null;
    setPhoneRun(null);
    let dispose: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let syncing = false;
    let pending: { value: CompanionRunEvent; desktop: number } | undefined;
    async function syncHistory() {
      if (!alive || syncing || !pending) return;
      syncing = true;
      const sync = pending;
      const { value, desktop } = sync;
      pending = undefined;
      const life = lifetime.current;
      const revision = lifecycleRevision.current;
      const listingRead = readId.current;
      let request = 0;
      let selected = '';
      let requestedHead = '';
      const newerTurn = (id = '') => (lastDesktopTurn.current.get(id) ?? 0) > desktop;
      function ownsSync() {
        return (
          alive &&
          lifetime.current === life &&
          lifecycleRevision.current === revision &&
          (!request ||
            (readId.current === request &&
              !newerTurn(selected) &&
              navigationRef.current.familiarId === selected &&
              navigationRef.current.sessionId === requestedHead))
        );
      }
      try {
        const listed = await runtime.listSessions();
        if (!ownsSync()) return;
        // A terminal event can arrive without a running event to lock Send.
        // Keep each later desktop turn's head, including a newly started chat,
        // without losing a phone reply for another familiar.
        const next =
          desktop === desktopRevision.current
            ? listed
            : [
                ...listed.filter((head) => !newerTurn(head.familiarId)),
                ...sessionsRef.current.filter((head) => newerTurn(head.familiarId)),
              ];
        publishListing(next);
        const current = navigationRef.current;
        if (newerTurn(current.familiarId)) return;
        const head = next.find((item) => item.familiarId === current.familiarId);
        if ((head?.id ?? '') !== current.sessionId) {
          setRetryable(draftKey(current), false);
          navigateForRead({ ...current, sessionId: head?.id ?? '' });
          return;
        }
        if (!head || head.unavailable) return;
        // This chat's own run refreshes it at the end. Taking over its read now
        // would discard the history and leave the composer locked.
        if (activeRun.current?.key === draftKey(current)) return;
        selected = current.familiarId;
        requestedHead = head.id;
        request = ++readId.current;
        const result = await runtime.readSession(head.id, depthRef.current);
        if (!ownsSync() || activeRun.current) return;
        if (result.session.cliArchived) setSessions(markCliArchive(result.session.id));
        setEvents(result.events);
        // Listing already retires output for a replaced head. A refresh
        // triggered elsewhere does not settle this chat's failed send, but the
        // saved history replaces its live reply. Keep only what went wrong.
        setRunOutputs((previous) => {
          const { [draftKey(current)]: output, ...next } = previous;
          if (output?.error && value.familiarId !== current.familiarId)
            next[draftKey(current)] = {
              sessionId: output.sessionId,
              error: output.error,
              retryable: Boolean(output.retryable),
              events: [],
            };
          return next;
        });
        setPartial(Boolean(result.hasMore));
        setError(clearHistoryError);
      } catch (failure) {
        // A list failure has no read ID. It cannot replace the desktop
        // turn's newer notice even when that turn kept the same session.
        if (!ownsSync() || (!request && newerTurn(navigationRef.current.familiarId))) return;
        // Only a read that took ownership of this chat can be retried by Reload chat.
        if (!request) {
          // A newer selection or reload owns its own recovery controls.
          if (readId.current === listingRead) setError(errorText(failure));
        } else {
          const text = failure instanceof Error ? failure.message : failure;
          setError({
            history:
              typeof text === 'string' && text.trim()
                ? text
                : 'Could not load this chat. Coven gave no reason.',
          });
        }
      } finally {
        // A same-head sync supersedes the selection read and inherits its lock.
        if (request && ownsSync()) setLoading(false);
        if (alive && value.status !== 'running' && phoneRunRef.current?.runId === value.runId) {
          phoneRunRef.current = null;
          setPhoneRun(null);
          setCancelling(false);
        }
        // A successful lifecycle change made the pending list obsolete. Ask again
        // for any other familiar's new reply, coalescing it with newer phone activity.
        if (!request && lifecycleRevision.current !== revision) pending ??= sync;
        syncing = false;
        if (alive && pending)
          timer = setTimeout(() => {
            timer = undefined;
            void syncHistory();
          }, 250);
      }
    }
    void observePhoneRuns((value) => {
      if (!alive) return;
      if (value.status !== 'running') {
        // Keep the run lock through the final read, but retire its pending
        // Stop now so a late rejection cannot replace this outcome.
        if (phoneRunRef.current?.runId === value.runId) {
          phoneRunRef.current = value;
          setPhoneRun(value);
          setCancelling(false);
          clearStopFailure(value.runId);
        }
        const outcome =
          value.outcome === 'turn_budget_exhausted'
            ? 'unfinished'
            : value.status === 'failed'
              ? 'error'
              : value.status === 'stopped'
                ? 'stopped'
                : 'reply';
        setLastRuns((previous) => ({
          ...previous,
          [value.familiarId]: { ms: null, outcome },
        }));
        reportPhoneFailure(
          value.familiarId,
          outcome === 'error' ? runtimeReason(value.error, 'The iPhone run failed.') : undefined,
        );
        if (navigationRef.current.familiarId !== value.familiarId && outcome !== 'stopped')
          setFinished((old) => ({ ...old, [value.familiarId]: outcome }));
      }
      if (value.status === 'running') {
        if (phoneRunRef.current?.runId !== value.runId) {
          reportPhoneFailure(value.familiarId);
          setRunStartedAt(Date.now());
          setCancelling(false);
        }
        phoneRunRef.current = value;
        setPhoneRun(value);
      }
      // Phone events are already captured in shared history. Re-read that source
      // instead of appending deltas, which duplicates turns on mount/completion.
      pending = { value, desktop: desktopRevision.current };
      if (!syncing && timer === undefined) {
        timer = setTimeout(
          () => {
            timer = undefined;
            void syncHistory();
          },
          value.status === 'running' ? 250 : 0,
        );
      }
    })
      .then((stop) => {
        if (alive) dispose = stop;
        else stop();
      })
      .catch(() => {
        if (alive) {
          phoneRunRef.current = null;
          setPhoneRun(null);
          setCancelling(false);
          setError('Could not observe iPhone activity. Refresh Chat before sending.');
        }
      });
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
      dispose?.();
    };
  }, [observePhoneRuns, runtime, refresh, reportPhoneFailure]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` explicitly asks for the history again.
  useEffect(() => {
    const request = ++readId.current;
    // A verified successor already brought its saved history with it.
    const settled = settledSession.current;
    settledSession.current = null;
    if (
      settled &&
      settled.id === navigation.sessionId &&
      settled.depth === depth &&
      available &&
      !chatUnavailable
    ) {
      readingSession.current = settled.id;
      return;
    }
    // A read for the phone's sake keeps the screen and the composer as they are,
    // as one during a phone run does: the person may be typing here.
    const quiet = Boolean(phoneRunRef.current) || quietRead.current;
    quietRead.current = false;
    // Reading further back keeps what is on screen until the longer history
    // arrives; a different chat starts empty.
    if (readingSession.current !== navigation.sessionId || (depth === 1 && !quiet)) {
      setEvents([]);
      setPartial(false);
    }
    readingSession.current = navigation.sessionId;
    setError(clearHistoryError);
    if (!available || !navigation.sessionId || chatUnavailable) {
      if (available) setLoading(false);
      return;
    }
    if (!quiet) setLoading(true);
    const reading =
      depth > 1
        ? runtime.readSession(navigation.sessionId, depth)
        : runtime.readSession(navigation.sessionId);
    void reading
      .then((result) => {
        if (readId.current !== request) return;
        if (result.session.cliArchived) setSessions(markCliArchive(result.session.id));
        setEvents(result.events);
        setRunOutputs((previous) =>
          Object.fromEntries(
            Object.entries(previous).map(([key, output]) => [
              key,
              output.sessionId === result.session.id
                ? {
                    sessionId: output.sessionId,
                    error: output.error,
                    retryable: Boolean(output.retryable),
                    events: [],
                  }
                : output,
            ]),
          ),
        );
        setPartial(Boolean(result.hasMore));
      })
      .catch((failure: unknown) => {
        if (readId.current !== request) return;
        // Coven won't read the chat a running reply has moved on from. The reply is
        // on screen, and its end reads the chat that holds both.
        const run = activeRun.current;
        const here = navigationRef.current;
        if (run?.key === draftKey(here) && run.session && run.session !== here.sessionId) {
          run.unread = true;
          return;
        }
        const text = runtimeReason(failure, 'Could not load this chat. Coven gave no reason.');
        setError({ history: text });
      })
      .finally(() => {
        if (readId.current === request) setLoading(false);
      });
    return () => {
      ++readId.current;
    };
  }, [runtime, available, navigation.sessionId, chatUnavailable, reads, depth]);

  /**
   * Reads the open requests. A request this chat showed that closes without this
   * window answering it was declined on the phone, replaced by a phone message,
   * or expired. Only a Decline writes a line into the chat, and an open chat
   * shows that line once it reads again, so `reread` reads it then. A read
   * locks the composer, so the reads a run sets off pass `reread: false`: a
   * request that closes around a run was replaced by that run's own message,
   * which writes nothing.
   */
  const readAttachment = useCallback(
    (source: AttachmentSource) =>
      runtime.readAttachment(navigation.familiarId, source.session, source.index),
    [runtime, navigation.familiarId],
  );

  /** Counts handoffs whose turn has started: by then the host has recorded them. */
  const [handoffsStarted, setHandoffsStarted] = useState(0);
  const listHandoffs = useCallback(
    (familiarId: string, token?: string) => runtime.listHandoffs(familiarId, token),
    [runtime],
  );
  const refreshApprovals = useCallback(
    async ({ reread = true } = {}) => {
      const request = ++approvalReads.current;
      try {
        const next = await runtime.pendingApprovals();
        if (approvalReads.current === request) {
          const open = next.filter((item) => !allowing.current.has(item.id));
          const isOpen = (id: string) => open.some((still) => still.id === id);
          const familiar = navigationRef.current.familiarId;
          const closedElsewhere = shownApprovals.current.some(
            (item) =>
              item.familiarId === familiar &&
              !answeredHere.current.has(item.id) &&
              !isOpen(item.id),
          );
          const runOver = !activeRun.current && !phoneRunRef.current;
          // Still open once a run is over: the host refused the message that
          // would have closed it, so it is the phone's to answer again.
          for (const id of answeredHere.current)
            if (!isOpen(id) || (!reread && runOver)) answeredHere.current.delete(id);
          shownApprovals.current = open;
          setApprovals(open);
          if (reread && closedElsewhere && runOver) {
            quietRead.current = true;
            setReads((value) => value + 1);
          }
        }
      } catch {
        // The last known list stays. Answering re-checks on the host regardless.
      }
    },
    [runtime],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request can only appear when a run ends, here or on the phone.
  useEffect(() => {
    if (available) void refreshApprovals({ reread: false });
    else {
      shownApprovals.current = [];
      setApprovals([]);
    }
  }, [available, busy, phoneRun, refreshApprovals]);
  const watchingApprovals = available && approvals.length > 0;
  useEffect(() => {
    if (!watchingApprovals) return;
    const timer = setInterval(() => void refreshApprovals(), APPROVAL_POLL_MS);
    return () => clearInterval(timer);
  }, [watchingApprovals, refreshApprovals]);

  async function send(options: RunOptions) {
    const current = navigationRef.current;
    const session = sessions.find((item) => item.id === current.sessionId);
    if (lifecyclePending.current) return;
    if (session?.unavailable) return;
    if (session?.cliArchived) {
      setError('This session is archived in Coven. Choose another familiar.');
      return;
    }
    if (session?.archived) {
      setError('Restore this archived chat before sending a message.');
      return;
    }
    if (!current.familiarId) {
      setError('Select a familiar before sending a message.');
      return;
    }
    if (!isValidModel(options.model)) {
      setError(
        "The model in Settings › Model isn't a model id. Correct it, or clear it to use the engine's default.",
      );
      return;
    }
    if (
      (session?.harness ?? options.harness) === 'coven-code' &&
      !isValidMaxTurns(options.maxTurns ?? DEFAULT_MAX_TURNS)
    ) {
      setError('Choose a whole number of model rounds from 1 to 4294967295 in Settings › Model.');
      return;
    }
    const key = draftKey(current);
    const prompt = current.drafts[key] ?? '';
    const selectedFiles = attachmentRef.current[key] ?? [];
    if (
      selectedFiles.some((file) => file.needsReview || file.approvedSession !== current.sessionId)
    )
      return;
    if (
      activeRun.current ||
      phoneRunRef.current ||
      selecting.current.has(draftKey(current)) ||
      !available ||
      loading ||
      (!prompt.trim() && !selectedFiles.length)
    ) {
      return;
    }
    // This message closes the familiar's open requests as it starts, and writes
    // nothing about them into the chat, so their closing needs no read.
    for (const item of shownApprovals.current)
      if (item.familiarId === current.familiarId) answeredHere.current.add(item.id);
    await runTurn({
      prompt,
      selectedFiles,
      start: (runId, onEvent) =>
        runtime.send(
          {
            runId,
            prompt,
            ...(selectedFiles.length
              ? { attachments: selectedFiles.map(({ name, bytes }) => ({ name, bytes })) }
              : {}),
            ...(current.sessionId ? { sessionId: current.sessionId } : {}),
            ...(current.familiarId ? { familiarId: current.familiarId } : {}),
            ...sendOptions(options, session?.harness),
          },
          onEvent,
        ),
    });
  }

  /**
   * Hand off (#782): run the brief as a turn in another familiar's chat, on
   * this chat's behalf. The receiver's chat opens, so its run is the one in
   * view; the host checks both chats again before anything starts. Resolves to
   * whether the turn started, so the layout can keep a brief that went nowhere.
   */
  async function handOff(
    toFamiliarId: string,
    brief: string,
    options: RunOptions,
  ): Promise<boolean> {
    const current = navigationRef.current;
    const from = current.familiarId;
    const sender = sessions.find((item) => item.id === current.sessionId);
    const receiver = familiars.find((item) => item.id === toFamiliarId);
    const target = sessions.find((item) => item.familiarId === toFamiliarId);
    if (
      lifecyclePending.current ||
      selecting.current.has(draftKey(current)) ||
      selecting.current.has(draftKey({ familiarId: toFamiliarId })) ||
      !available ||
      loading
    ) {
      setError(
        'Chat was still loading, so the handoff wasn’t sent. Choose Hand off… to try again.',
      );
      return false;
    }
    if (activeRun.current || phoneRunRef.current) {
      setError('A run is going. Wait for it to finish or stop it, then hand off again.');
      return false;
    }
    if (!from || !receiver || toFamiliarId === from || !brief.trim()) {
      setError('That familiar can’t take this handoff. Choose Hand off… and pick another.');
      return false;
    }
    const receiverName = receiver.displayName || receiver.name;
    if (sender?.cliArchived || target?.cliArchived) {
      setError('A chat in this handoff is archived in Coven. Choose another familiar.');
      return false;
    }
    if (archivedRef.current || sender?.archived) {
      setError('Restore this archived chat before handing work off from it.');
      return false;
    }
    if (target?.archived) {
      setError(`Restore ${receiverName}’s chat before handing work to it.`);
      return false;
    }
    if (target?.unavailable) {
      setError(`${receiverName}’s chat can’t be read right now. Open it to see why.`);
      return false;
    }
    if (!isValidModel(options.model)) {
      setError(
        "The model in Settings › Model isn't a model id. Correct it, or clear it to use the engine's default.",
      );
      return false;
    }
    if (
      (target?.harness ?? options.harness) === 'coven-code' &&
      !isValidMaxTurns(options.maxTurns ?? DEFAULT_MAX_TURNS)
    ) {
      setError('Choose a whole number of model rounds from 1 to 4294967295 in Settings › Model.');
      return false;
    }
    setError('');
    setFinished((previous) => {
      if (!(toFamiliarId in previous)) return previous;
      const { [toFamiliarId]: _seen, ...rest } = previous;
      return rest;
    });
    navigate(
      selectCanonical(
        { ...navigationRef.current, familiarId: toFamiliarId },
        familiars,
        sessions,
        false,
      ),
    );
    const receiving = navigationRef.current;
    if (receiving.familiarId !== toFamiliarId) return false;
    let started = false;
    await runTurn({
      keepsDraft: true,
      prompt: brief,
      selectedFiles: [],
      start: (runId, onEvent) =>
        runtime.send(
          {
            runId,
            prompt: brief,
            ...(receiving.sessionId ? { sessionId: receiving.sessionId } : {}),
            familiarId: toFamiliarId,
            handoff: {
              fromFamiliarId: from,
              ...(current.sessionId ? { fromSessionId: current.sessionId } : {}),
            },
            ...sendOptions(options, target?.harness),
          },
          (event) => {
            if (!started) setHandoffsStarted((count) => count + 1);
            started = true;
            onEvent(event);
          },
        ),
    });
    return started;
  }

  /**
   * The person's click on Allow once. The host holds the request, so all that
   * crosses from here is which one and the options a message would carry.
   */
  async function allowApproval(approval: CovenApproval, options: RunOptions) {
    const current = navigationRef.current;
    const session = sessions.find((item) => item.id === current.sessionId);
    if (
      lifecyclePending.current ||
      activeRun.current ||
      phoneRunRef.current ||
      selecting.current.has(draftKey(current)) ||
      !available ||
      loading ||
      session?.unavailable ||
      session?.cliArchived ||
      approval.familiarId !== current.familiarId
    ) {
      return;
    }
    if (!isValidModel(options.model)) {
      setError(
        "The model in Settings › Model isn't a model id. Correct it, or clear it to use the engine's default.",
      );
      return;
    }
    if (
      (session?.harness ?? options.harness) === 'coven-code' &&
      !isValidMaxTurns(options.maxTurns ?? DEFAULT_MAX_TURNS)
    ) {
      setError('Choose a whole number of model rounds from 1 to 4294967295 in Settings › Model.');
      return;
    }
    const { harness: _chatKeepsItsHarness, ...runOptions } = sendOptions(options, session?.harness);
    allowing.current.add(approval.id);
    answeredHere.current.add(approval.id);
    setApprovals((previous) => previous.filter((item) => item.id !== approval.id));
    try {
      await runTurn({
        keepsDraft: true,
        prompt: '',
        selectedFiles: [],
        start: (runId, onEvent) =>
          runtime.allow({ approvalId: approval.id, runId, ...runOptions }, onEvent),
      });
    } finally {
      // A request the host refused to spend comes back here.
      allowing.current.delete(approval.id);
      void refreshApprovals({ reread: false });
    }
  }

  async function declineApproval(approval: CovenApproval) {
    setAnsweringApproval(true);
    answeredHere.current.add(approval.id);
    try {
      await runtime.decline(approval.id);
      // The chat now carries a line saying so. One opened since then doesn't, and
      // opening this one again reads it. A run started since then reads it at its end.
      const here = navigationRef.current;
      if (here.familiarId === approval.familiarId && activeRun.current?.key !== draftKey(here))
        setReads((value) => value + 1);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setAnsweringApproval(false);
      void refreshApprovals();
    }
  }

  // Access can reopen and start a newer read before the previous panel's read settles.
  const projectAccessReads = useRef(new Map<string, symbol>());
  async function refreshProjectAccess() {
    const life = lifetime.current;
    const familiarId = navigationRef.current.familiarId;
    const read = Symbol();
    const reads = projectAccessReads.current;
    reads.set(familiarId, read);
    try {
      const refreshed = await runtime.listFamiliars();
      if (lifetime.current !== life || reads.get(familiarId) !== read) return;
      const next = refreshed.find((item) => item.id === familiarId);
      if (!next) throw new Error('Coven could not find this familiar.');
      setFamiliars((current) =>
        current.map((familiar) => {
          if (familiar.id !== familiarId) return familiar;
          const { projectAccessUnavailable: _unavailable, ...rest } = familiar;
          return {
            ...rest,
            projectAccess: next.projectAccess ?? [],
            ...(next.projectAccessUnavailable ? { projectAccessUnavailable: true } : {}),
          };
        }),
      );
    } finally {
      if (reads.get(familiarId) === read) reads.delete(familiarId);
    }
  }

  async function runTurn(turn: {
    /** The turn isn't the composer's: its draft stays, and a failure offers no resend. */
    keepsDraft?: boolean;
    prompt: string;
    selectedFiles: ChatAttachment[];
    start: (runId: string, onEvent: (event: CovenRunEvent) => void) => Promise<CovenRunResult>;
  }) {
    const current = navigationRef.current;
    // The phone may have answered it since: that adds a line to the chat this window has not read.
    const hadRequest = shownApprovals.current.some(
      (item) => item.familiarId === current.familiarId,
    );
    const key = draftKey(current);
    const { prompt, selectedFiles } = turn;
    const run: NonNullable<typeof activeRun.current> = {
      id: crypto.randomUUID(),
      key,
      cancelRequested: false,
      settled: false,
    };
    lastDesktopTurn.current.set(current.familiarId, ++desktopRevision.current);
    activeRun.current = run;
    setRetryable(key, false);
    const draftVersion = draftVersions.current[key] ?? 0;
    if (!turn.keepsDraft) {
      navigate({ ...current, drafts: { ...current.drafts, [key]: '' } });
      attachmentRef.current = { ...attachmentRef.current, [key]: [] };
      setAttachments(attachmentRef.current);
    }
    const life = lifetime.current;
    setBusy(true);
    setRunFamiliarId(current.familiarId);
    const startedAt = Date.now();
    setRunStartedAt(startedAt);
    reportPhoneFailure(current.familiarId);
    setError('');
    const previousOutput = runOutputs[key]?.events ?? [];
    let streamed: CovenRunEvent[] = [];
    const nextFrame = createLiveFrames(events, previousOutput, streamed);
    let acceptingEvents = true;
    let streamedSession = '';
    let successor = '';
    let targetLost = false;
    let sendFailure = '';
    let ownHead = current.sessionId;
    let flush: ReturnType<typeof setTimeout> | null = null;
    let completed = false;
    let providerInterrupted = false;
    let outcome: 'reply' | 'error' | 'unfinished' | '' = '';
    function publish(nextEvents: CovenRunEvent[], runError = '', frame?: LiveFrame) {
      if (flush) {
        clearTimeout(flush);
        flush = null;
      }
      if (lifetime.current !== life || activeRun.current !== run) return;
      const sessionId = streamedSession || current.sessionId;
      const output = !nextEvents.length
        ? previousOutput
        : previousOutput.length
          ? [...previousOutput, ...nextEvents]
          : nextEvents;
      setRunOutputs((previous) => ({
        ...previous,
        [key]: {
          events: output,
          ...(frame && { frame }),
          error: runError,
          sessionId,
        },
      }));
    }
    async function settleSuccessor() {
      if (!successor || run.cancelRequested || phoneRunRef.current) return false;
      const request = readId.current;
      // The stream identifies a candidate only. The host checks the current
      // head and its captured parent under the same lock as a history read.
      // The depth on screen now. The run may have started before the reader left and returned.
      const requestedDepth =
        navigationRef.current.familiarId === current.familiarId ? depthRef.current : 1;
      const isFreshRoot = !current.sessionId && eventsRef.current.length === 0;
      const isResumedTail = Boolean(current.sessionId) && eventsRef.current.length > 0;
      const canTailAppend =
        !hadRequest &&
        // What the reader came back to is a copy from when they left.
        !run.left &&
        requestedDepth === 1 &&
        !partialRef.current &&
        navigationRef.current.familiarId === current.familiarId &&
        navigationRef.current.sessionId === current.sessionId &&
        (isFreshRoot || isResumedTail) &&
        withinTailBudget(eventsRef.current, streamed);
      const saved = await (canTailAppend
        ? runtime.readSession(successor, requestedDepth, current.sessionId, { tailOnly: true })
        : runtime.readSession(successor, requestedDepth, current.sessionId)
      ).catch(() => null);
      if (
        !saved ||
        saved.session.id !== successor ||
        saved.session.familiarId !== current.familiarId ||
        saved.session.archived ||
        saved.session.cliArchived ||
        saved.session.status !== 'completed' ||
        // One turn on its own belongs only under the chat it continued.
        (saved.appendedTo !== undefined &&
          !(canTailAppend && saved.appendedTo === current.sessionId)) ||
        request !== readId.current ||
        lifetime.current !== life ||
        run.cancelRequested ||
        phoneRunRef.current
      )
        return false;
      const latest = navigationRef.current;
      if (latest.familiarId === current.familiarId) {
        if (latest.sessionId !== current.sessionId) return false;
        const nextEvents = saved.appendedTo
          ? [...eventsRef.current, ...saved.events]
          : saved.events;
        settledSession.current = { id: successor, depth: requestedDepth };
        setEvents(nextEvents);
        setPartial(Boolean(saved.hasMore));
        setError(clearHistoryError);
        setLoading(false);
        navigate({ ...latest, sessionId: successor }, requestedDepth);
      }
      carryApproval(key, current.sessionId, successor);
      setSessions((previous) =>
        current.sessionId
          ? previous.map((head) => (head.id === current.sessionId ? saved.session : head))
          : [saved.session, ...previous],
      );
      setRunOutputs((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      return true;
    }
    // The listing says which chat is current. Its own saved message must also name
    // the chat on screen as its parent before it can inherit the reader's place.
    async function readInterrupted(head: CovenSessionHead | undefined) {
      const onScreen = () =>
        navigationRef.current.familiarId === current.familiarId &&
        navigationRef.current.sessionId === current.sessionId;
      if (
        !head ||
        head.unavailable ||
        head.archived ||
        head.cliArchived ||
        head.id !== streamedSession ||
        head.id === current.sessionId ||
        phoneRunRef.current ||
        !onScreen()
      )
        return null;
      const request = readId.current;
      const requestedDepth = depthRef.current;
      const read = await runtime.readSession(head.id, requestedDepth).catch(() => null);
      if (
        !read ||
        read.session.cliArchived ||
        request !== readId.current ||
        lifetime.current !== life ||
        phoneRunRef.current ||
        !onScreen() ||
        !read.events.some(
          (event) =>
            event.source === 'chat-input' &&
            event.session_id === head.id &&
            (event.parent_session_id ?? '') === current.sessionId,
        )
      )
        return null;
      return { read, depth: requestedDepth };
    }
    publish([]);
    try {
      const result = await turn.start(run.id, (event) => {
        if (!acceptingEvents || lifetime.current !== life || activeRun.current !== run) return;
        // Publish at most once per frame. The final IPC result supersedes the live buffer.
        streamed.push(event);
        if (
          ((event.type === 'system' && event.subtype === 'init') || event.type === 'result') &&
          typeof event.session_id === 'string'
        )
          run.session = streamedSession = event.session_id;
        flush ??= setTimeout(() => {
          flush = null;
          publish([], '', nextFrame());
        }, STREAM_FLUSH_MS);
      });
      if (lifetime.current !== life) return;
      const projected = projectEvents(result.events);
      if (result.events.length) {
        streamed = result.events;
        streamedSession = projected.sessionId;
      }
      if (projected.error) throw new Error(projected.error);
      publish(streamed);
      // A settled receipt can cross Stop. A resumable budget boundary
      // stays unfinished and must not also offer the original prompt again.
      if (
        run.cancelRequested &&
        result.runId === run.id &&
        result.sessionId &&
        result.sessionId !== current.sessionId &&
        result.sessionId === projected.sessionId &&
        (projected.budget?.unfinished
          ? projected.budget.canContinue && projected.budget.sessionId === result.sessionId
          : result.events.some(
              (event) =>
                event.type === 'result' &&
                event.session_id === result.sessionId &&
                event.is_error === false,
            ))
      )
        run.cancelRequested = false;
      completed = !run.cancelRequested && !projected.budget?.unfinished;
      if (
        completed &&
        result.runId === run.id &&
        result.sessionId === projected.sessionId &&
        result.sessionId &&
        result.sessionId !== current.sessionId &&
        !turn.keepsDraft
      ) {
        successor = result.sessionId;
      }
      if (!run.cancelRequested) outcome = projected.budget?.unfinished ? 'unfinished' : 'reply';
    } catch (failure) {
      providerInterrupted = providerInterruptions(streamed).size > 0;
      const fallback = run.cancelRequested
        ? 'You stopped this run.'
        : 'The run failed. Coven gave no reason.';
      sendFailure = providerInterrupted ? '' : runtimeReason(failure, fallback);
      publish(streamed, sendFailure);
      if (!run.cancelRequested) outcome = 'error';
    } finally {
      acceptingEvents = false;
      // Keep the send and lifecycle guards until reload finishes. Stop can only target a live run.
      run.settled = true;
      const finishedAt = Date.now();
      if (lifetime.current === life) {
        clearStopFailure(run.id);
        setReconciling(true);
        // A terminal-only notification may also arrive between Send and its
        // result. Protect this result while letting an observed phone run finish.
        if (!phoneRunRef.current)
          lastDesktopTurn.current.set(current.familiarId, ++desktopRevision.current);
        if (!completed && outcome !== 'unfinished' && !turn.keepsDraft && !providerInterrupted) {
          const latest = navigationRef.current;
          const untouched = (draftVersions.current[key] ?? 0) === draftVersion;
          if (untouched && latest.drafts[key] === '')
            navigate({ ...latest, drafts: { ...latest.drafts, [key]: prompt } });
          attachmentRef.current = { ...attachmentRef.current, [key]: selectedFiles };
          setAttachments(attachmentRef.current);
          // A draft typed during the run is the reader's, not the failed input.
          setRetryable(key, untouched);
        }
        try {
          // Initialization persists the canonical sibling even if the run fails or is cancelled.
          const settled = await settleSuccessor();
          const nextSessions =
            settled || lifetime.current !== life ? null : await runtime.listSessions();
          if (nextSessions && lifetime.current === life) {
            const head = nextSessions.find((item) => item.familiarId === current.familiarId);
            // Drafts belong to the familiar. An interrupted reply and permission
            // to send the same files belong only to the original conversation.
            targetLost = head
              ? head.id !== current.sessionId && head.id !== streamedSession
              : // A first message that failed before its chat was saved leaves the
                // reader where they were, so it still says why.
                Boolean(current.sessionId);
            if (targetLost) {
              setRunOutputs((previous) => {
                const remaining = { ...previous };
                delete remaining[key];
                return remaining;
              });
            } else ownHead = head?.id ?? '';
            // Read a stopped or failed turn's saved chat before showing it, so the
            // reader keeps the passage and place they had.
            const saved = await readInterrupted(head);
            if (lifetime.current === life) publishListing(nextSessions);
            if (lifetime.current !== life) {
              // A refresh took over while the saved chat was being read.
            } else if (!saved) {
              navigateForRead(
                selectCanonical(
                  navigationRef.current,
                  familiars,
                  nextSessions,
                  archivedRef.current,
                ),
              );
              // Refused during the run, yet still the current chat: ask again.
              const { familiarId, sessionId } = navigationRef.current;
              if (
                run.unread &&
                familiarId === current.familiarId &&
                sessionId === current.sessionId
              )
                setReads((value) => value + 1);
            } else {
              const { read, depth: savedDepth } = saved;
              settledSession.current = { id: read.session.id, depth: savedDepth };
              setEvents(read.events);
              setPartial(Boolean(read.hasMore));
              setError(clearHistoryError);
              // An older read of the parent can still hold the lock; this one replaces it.
              setLoading(false);
              if (turn.keepsDraft) carryApproval(key, current.sessionId, read.session.id);
              // The saved chat now holds the partial reply. Keep only what went wrong.
              setRunOutputs((previous) => {
                const output = previous[key];
                return output
                  ? {
                      ...previous,
                      [key]: {
                        sessionId: output.sessionId,
                        error: output.error,
                        retryable: Boolean(output.retryable),
                        events: [],
                      },
                    }
                  : previous;
              });
              navigate({ ...navigationRef.current, sessionId: read.session.id }, savedDepth);
            }
          }
        } catch (failure) {
          if (lifetime.current === life) {
            targetLost = true;
            setRetryable(key, false);
            const reason = runtimeReason(failure, 'Coven gave no reason.');
            const primary = sendFailure && sendFailure !== reason ? `${sendFailure} ` : '';
            const recovery = reason.startsWith('The running Coven daemon is incompatible with Chat')
              ? reason
              : `Refresh local data in the details panel before sending again. ${reason}`;
            setError(`${primary}Could not reload chats. ${recovery}`);
            setAvailable(false);
            // Going offline drops any chat still being read, and Refresh waits for loading.
            setLoading(false);
          }
        }
      }
      if (activeRun.current === run) activeRun.current = null;
      if (lifetime.current === life) {
        // Recheck after the reload. The reader can edit the replacement
        // draft even while a failed turn is waiting for its session list.
        if (selectedFiles.length && attachmentRef.current[key] === selectedFiles) {
          // A failed run can save the next chat in this conversation before it stops. An
          // untouched retry follows it there; an edited draft or another chat asks again.
          const review = targetLost || (draftVersions.current[key] ?? 0) !== draftVersion;
          attachmentRef.current = {
            ...attachmentRef.current,
            [key]: selectedFiles.map((file) =>
              review ? { ...file, needsReview: true } : { ...file, approvedSession: ownHead },
            ),
          };
          setAttachments(attachmentRef.current);
        }
        setBusy(false);
        setReconciling(false);
        setRunFamiliarId('');
        setRunStartedAt(0);
        setCancelling(false);
        setLastRuns((previous) => ({
          ...previous,
          [current.familiarId]: { ms: finishedAt - startedAt, outcome: outcome || 'stopped' },
        }));
        if (outcome && navigationRef.current.familiarId !== current.familiarId) {
          const result = outcome;
          setFinished((previous) => ({ ...previous, [current.familiarId]: result }));
        }
      }
    }
  }

  function clearStopFailure(runId: string) {
    setError((current) =>
      typeof current !== 'string' && 'stop' in current && current.runId === runId ? '' : current,
    );
  }
  async function cancel() {
    const phone = phoneRunRef.current;
    if (phone) {
      if (phone.status !== 'running') return;
      const life = lifetime.current;
      clearStopFailure(phone.runId);
      setCancelling(true);
      try {
        await runtime.cancel(phone.runId);
      } catch (failure) {
        if (
          lifetime.current !== life ||
          phoneRunRef.current?.runId !== phone.runId ||
          phoneRunRef.current.status !== 'running'
        )
          return;
        setCancelling(false);
        setError({
          stop: runtimeReason(failure, 'Could not stop the iPhone run. Coven gave no reason.'),
          runId: phone.runId,
        });
      }
      return;
    }
    const run = activeRun.current;
    if (!run || run.settled || run.cancelRequested) return;
    clearStopFailure(run.id);
    run.cancelRequested = true;
    const life = lifetime.current;
    setCancelling(true);
    try {
      await runtime.cancel(run.id);
    } catch (failure) {
      if (lifetime.current === life && activeRun.current === run && !run.settled) {
        run.cancelRequested = false;
        setCancelling(false);
        setError({
          stop: runtimeReason(failure, 'Could not stop the run. Coven gave no reason.'),
          runId: run.id,
        });
      }
    }
  }

  async function attach(files: File[]) {
    if (files.length === 0) return;
    // A blocked attach used to return silently, leaving no chip and no banner —
    // the "I can't tell if it attached" case. Surface the reason instead.
    if (activeRun.current) {
      setError(
        reconciling
          ? 'Wait for Chat to finish checking the saved chat before attaching a file.'
          : 'Finish or stop the current reply before attaching a file.',
      );
      return;
    }
    const key = draftKey(navigationRef.current);
    if (lifecyclePending.current || selecting.current.has(key)) return;
    const approvedSession = navigationRef.current.sessionId;
    markReading(key, true);
    // Clear the old file notice now. A later success must never dismiss
    // another conversation's notice or a new history error.
    setError((previous) => (typeof previous === 'string' ? '' : previous));
    const life = lifetime.current;
    try {
      const existing = attachmentRef.current[key] ?? [];
      if (existing.length + files.length > MAX_ATTACHMENTS)
        throw new Error('Attach at most 4 files per message.');
      const added = (await readAttachments(files)).map((file) => ({ ...file, approvedSession }));
      setRetryable(key, false);
      attachmentRef.current = { ...attachmentRef.current, [key]: [...existing, ...added] };
      setAttachments(attachmentRef.current);
    } catch (failure) {
      const here = navigationRef.current;
      if (
        life === lifetime.current &&
        key === draftKey(here) &&
        approvedSession === here.sessionId
      ) {
        setError((previous) => previous || errorText(failure));
      }
    } finally {
      markReading(key, false);
    }
  }

  async function changeLifecycle(next: ChatLifecycle) {
    const current = navigationRef.current;
    if (
      !available ||
      chatUnavailable ||
      !current.sessionId ||
      lifecyclePending.current ||
      activeRun.current ||
      selecting.current.has(draftKey(current)) ||
      loading
    )
      return;
    const operation = Symbol('chat-lifecycle');
    lifecyclePending.current = operation;
    setChangingLifecycle(true);
    const life = lifetime.current;
    const request = ++readId.current;
    setError('');
    try {
      await runtime.changeChatLifecycle(current.sessionId, next);
      if (lifetime.current !== life) return;
      ++lifecycleRevision.current;
      const nextSessions =
        next === 'deleted'
          ? sessionsRef.current.filter((item) => item.id !== current.sessionId)
          : sessionsRef.current.map((item) =>
              item.id === current.sessionId ? { ...item, archived: next === 'archived' } : item,
            );
      publishListing(nextSessions);
      const latest = navigationRef.current;
      const drafts = { ...latest.drafts };
      const suffix = `,${JSON.stringify(current.sessionId)}]`;
      if (next === 'deleted') {
        reportPhoneFailure(current.familiarId);
        setLastRuns((previous) => {
          if (previous[current.familiarId]?.ms !== null) return previous;
          const { [current.familiarId]: _deleted, ...remaining } = previous;
          return remaining;
        });
        delete drafts[draftKey(current)];
        delete attachmentRef.current[draftKey(current)];
        // Canonical draft keys are [familiarId, sessionId] JSON tuples.
        for (const key of Object.keys(drafts)) {
          if (key.endsWith(suffix)) delete drafts[key];
        }
        for (const key of Object.keys(attachmentRef.current)) {
          if (key.endsWith(suffix)) delete attachmentRef.current[key];
        }
        setAttachments({ ...attachmentRef.current });
      }
      // New-chat runs begin under an empty navigation key; their output still belongs to
      // the eventual native session and must not reappear on the now-empty composer.
      setRunOutputs((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(
            ([key, output]) =>
              key !== draftKey(current) &&
              output.sessionId !== current.sessionId &&
              !key.endsWith(suffix),
          ),
        ),
      );
      // Restoring is how a chat becomes sendable again (README → Chats), and an
      // archived chat can only be restored from the archived view. Leave that
      // view, so the restored familiar is still eligible and stays selected
      // instead of the selection falling to another archived familiar or none.
      if (next === 'active' && archivedRef.current) {
        archivedRef.current = false;
        setArchived(false);
      }
      const selected = selectCanonical(
        { ...latest, drafts },
        familiars,
        nextSessions,
        archivedRef.current,
      );
      // The history effect only reloads on a session change. Keep the visible
      // transcript and attachment cards when Restore preserves the selection.
      if (selected.sessionId !== latest.sessionId) setEvents([]);
      else if (
        next === 'active' &&
        selected.sessionId === current.sessionId &&
        typeof notice !== 'string' &&
        'history' in notice
      ) {
        // Restore clears its own notice. Recover the history that never loaded.
        setLoading(true);
        setReads((n) => n + 1);
      }
      navigateForRead(selected);
    } catch (failure) {
      if (lifetime.current !== life) return;
      const action = next === 'active' ? 'restore' : next === 'archived' ? 'archive' : 'delete';
      const text = failure instanceof Error ? failure.message : failure;
      const reason =
        typeof text === 'string' && text.trim()
          ? text
          : `Could not ${action} this chat. Coven gave no reason.`;
      // A refused change leaves the same unread history in place. Do not
      // resurrect its recovery action if a newer read has taken ownership.
      if (request === readId.current && typeof notice !== 'string' && 'history' in notice) {
        setError({ history: `${reason}\nChat history is still unavailable.` });
      } else {
        // A successful phone read can supersede the history request without
        // settling the lifecycle change. Keep a newer failure if one arrived.
        setError((latest) => latest || reason);
      }
    } finally {
      if (lifecyclePending.current === operation) lifecyclePending.current = null;
      if (lifetime.current === life) setChangingLifecycle(false);
    }
  }

  const roster = useMemo(
    () =>
      familiars.map((item) => ({
        id: item.id,
        name: item.displayName || item.name,
        role: item.role,
        description: item.description,
        workspace: item.workspace,
        projectAccess: item.projectAccess,
        projectAccessUnavailable: item.projectAccessUnavailable,
        emblemUrl: orderEmblem(item.order, item.pronouns),
        avatarUrl:
          'avatarUrl' in item && typeof item.avatarUrl === 'string' ? item.avatarUrl : undefined,
      })),
    [familiars],
  );

  // Rows remind the reader of unsent text; keys are per familiar (see draftKey).
  const drafts = useMemo(() => {
    const byFamiliar: Record<string, string> = {};
    for (const [key, text] of Object.entries(navigation.drafts)) {
      if (!text?.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(key);
        if (Array.isArray(parsed) && typeof parsed[0] === 'string' && parsed[1] === '') {
          byFamiliar[parsed[0]] = text;
        }
      } catch {
        // Ignore non-canonical draft keys.
      }
    }
    return byFamiliar;
  }, [navigation.drafts]);
  const staged = attachments[draftKey(navigation)];
  // Draft text follows the familiar. Consent to send bytes belongs to one head.
  const visibleFiles = useMemo(
    () =>
      (staged ?? []).map((file) =>
        file.approvedSession === navigation.sessionId ? file : { ...file, needsReview: true },
      ),
    [staged, navigation.sessionId],
  );
  const live = runOutputs[draftKey(navigation)];
  const projection = useMemo(
    () =>
      live?.frame?.(events) ??
      projectEvents(live?.events.length ? [...events, ...live.events] : events),
    [events, live],
  );
  const messages = projection.messages;
  async function continueSavedWork(options: RunOptions, task?: ResearchAction) {
    const current = navigationRef.current;
    const budget = projection.budget;
    if (
      (!task && (!budget?.canContinue || budget.sessionId !== current.sessionId)) ||
      !current.sessionId ||
      !current.familiarId ||
      selecting.current.has(draftKey(current)) ||
      lifecyclePending.current ||
      activeRun.current ||
      phoneRunRef.current ||
      loading ||
      !available ||
      cliArchived ||
      selectedSession?.archived
    )
      return;
    if (!isValidMaxTurns(options.maxTurns ?? DEFAULT_MAX_TURNS)) {
      setError('Choose a whole number of model rounds from 1 to 4294967295 in Settings › Model.');
      return;
    }
    const prompt = task
      ? `Resume unfinished research: ${task.name}`
      : 'Continue the unfinished work from the saved tool results without repeating completed operations.';
    await runTurn({
      keepsDraft: true,
      prompt,
      selectedFiles: [],
      start: (runId, onEvent) =>
        runtime.send(
          {
            runId,
            prompt,
            sessionId: current.sessionId,
            familiarId: current.familiarId,
            ...(task ? { recoveryId: task.id } : {}),
            ...sendOptions(options, selectedSession?.harness),
          },
          onEvent,
        ),
    });
  }
  const continueSavedWorkRef = useRef(continueSavedWork);
  continueSavedWorkRef.current = continueSavedWork;
  const handleResumeResearch = useCallback((task: ResearchAction, options: RunOptions) => {
    void continueSavedWorkRef.current(options, task);
  }, []);
  const unavailableError =
    available && chatUnavailable
      ? "Coven couldn't load this chat. Refresh local data in the details panel to try again."
      : '';

  return (
    <ChatLayout
      onRefreshProjectAccess={refreshProjectAccess}
      approvals={approvals}
      answeringApproval={answeringApproval}
      onAllowApproval={(approval, options) => void allowApproval(approval, options)}
      onDeclineApproval={(approval) => void declineApproval(approval)}
      archivedFilter={archived}
      onArchivedFilter={(value) => {
        if (lifecyclePending.current) return;
        archivedRef.current = value;
        setArchived(value);
        const current = navigationRef.current;
        const next = selectCanonical(current, familiars, sessions, value);
        if (next.familiarId !== current.familiarId) setError('');
        navigateForRead(next);
      }}
      selectedArchived={Boolean(selectedSession?.archived)}
      cliArchived={cliArchived}
      readOnly={cliArchived || Boolean(selectedSession?.archived)}
      lifecycleBusy={changingLifecycle}
      lifecycleLocked={!available || chatUnavailable}
      onLifecycle={(next) => void changeLifecycle(next)}
      attachments={visibleFiles}
      onConfirmFiles={() => {
        const key = draftKey(navigation);
        if (
          key !== draftKey(navigationRef.current) ||
          navigation.sessionId !== navigationRef.current.sessionId ||
          activeRun.current ||
          selecting.current.has(key) ||
          lifecyclePending.current
        )
          return;
        const files = attachmentRef.current[key];
        if (!files || files !== attachments[key]) return;
        attachmentRef.current = {
          ...attachmentRef.current,
          [key]: files.map((file) => ({
            ...file,
            needsReview: false,
            approvedSession: navigation.sessionId,
          })),
        };
        setAttachments(attachmentRef.current);
      }}
      attaching={readingFiles.has(draftKey(navigation))}
      onAttach={(files) => void attach(files)}
      onRemoveAttachment={(id) => {
        const key = draftKey(navigationRef.current);
        if (activeRun.current || selecting.current.has(key) || lifecyclePending.current) return;
        setRetryable(key, false);
        attachmentRef.current = {
          ...attachmentRef.current,
          [key]: (attachmentRef.current[key] ?? []).filter((file) => file.id !== id),
        };
        setAttachments(attachmentRef.current);
      }}
      familiars={roster}
      sessions={sessions}
      screen={screen}
      onWindowTitle={onWindowTitle}
      messages={messages}
      {...(projection.budget ? { budget: projection.budget } : {})}
      {...(projection.unbudgeted ? { unbudgeted: true } : {})}
      {...(projection.budget?.canContinue &&
      !busy &&
      !loading &&
      available &&
      !chatUnavailable &&
      !cliArchived &&
      !selectedSession?.archived
        ? { onContinue: (options: RunOptions) => void continueSavedWork(options) }
        : {})}
      onReadAttachment={readAttachment}
      familiarId={navigation.familiarId}
      sessionId={navigation.sessionId}
      verifiedParent={history.session === navigation.sessionId ? history.parent : undefined}
      draft={navigation.drafts[draftKey(navigation)] ?? ''}
      drafts={drafts}
      status={
        saved.writable
          ? status
          : `${status}\nSaved navigation could not be restored and is preserved unchanged. Drafts are memory-only until you recover the saved navigation outside this app and reopen this window.`
      }
      connected={available}
      setup={setup}
      ready={
        available &&
        Boolean(navigation.familiarId) &&
        !changingLifecycle &&
        !chatUnavailable &&
        !cliArchived &&
        !selectedSession?.archived
      }
      busy={busy}
      runFamiliarId={phoneRun?.familiarId ?? runFamiliarId}
      partialHistory={partial}
      {...(partial && depth < MAX_HISTORY_DEPTH && !busy && !loading
        ? {
            onLoadEarlier: () =>
              setHistory({
                ...history,
                session: navigationRef.current.sessionId,
                depth: depth + 1,
              }),
          }
        : {})}
      {...(typeof notice !== 'string' && 'history' in notice && !busy
        ? {
            onReloadChat: () => {
              setError('');
              setReads((n) => n + 1);
            },
          }
        : {})}
      runStartedAt={runStartedAt}
      lastRuns={lastRuns}
      finished={finished}
      loading={loading}
      reconciling={phoneRun ? phoneRun.status !== 'running' : reconciling}
      cancelling={cancelling}
      error={error || unavailableError || runOutputs[draftKey(navigation)]?.error || ''}
      // Only the run's own report of a Stop, never another error that happens to follow one.
      stopped={
        !error &&
        !unavailableError &&
        Boolean(runOutputs[draftKey(navigation)]?.error) &&
        lastRuns[navigation.familiarId]?.outcome === 'stopped'
      }
      // A failed run restores what it was sent; the notice can send it again.
      {...(!error &&
      !unavailableError &&
      live?.error &&
      !busy &&
      !phoneError &&
      !chatUnavailable &&
      !cliArchived &&
      !visibleFiles.some((file) => file.needsReview) &&
      !readingFiles.has(draftKey(navigation)) &&
      live?.retryable
        ? { onRetry: (options: RunOptions) => void send(options) }
        : {})}
      {...(showingPhoneFailure
        ? { onDismissError: () => reportPhoneFailure(navigation.familiarId) }
        : {})}
      {...(!showingPhoneFailure && (error || !unavailableError)
        ? {
            onDismissError: () => {
              if (error) {
                setError('');
                return;
              }
              const key = draftKey(navigationRef.current);
              setRunOutputs((previous) => {
                const output = previous[key];
                return output?.error ? { ...previous, [key]: { ...output, error: '' } } : previous;
              });
            },
          }
        : {})}
      onFamiliar={(id) => {
        if (lifecyclePending.current) return;
        // A handoff can name a familiar that has since left Coven, or one whose
        // chat is in the other list. Go to the chat where it is, never to another.
        if (!familiars.some((familiar) => familiar.id === id)) {
          setError(
            'That familiar is no longer in Coven, so its chat can’t be opened. If you just added it, choose Refresh local data.',
          );
          return;
        }
        const kept = Boolean(sessions.find((head) => head.familiarId === id)?.archived);
        if (kept !== archivedRef.current) {
          archivedRef.current = kept;
          setArchived(kept);
        }
        // Selecting the open row won't start another read. Keep its recovery action.
        if (id !== navigationRef.current.familiarId) setError('');
        setFinished((previous) => {
          if (!(id in previous)) return previous;
          const { [id]: _seen, ...rest } = previous;
          return rest;
        });
        navigateForRead(
          selectCanonical(
            { ...navigationRef.current, familiarId: id },
            familiars,
            sessions,
            archivedRef.current,
          ),
        );
      }}
      onDraft={(value) => {
        if (lifecyclePending.current) return;
        const latest = navigationRef.current;
        const key = draftKey(latest);
        draftVersions.current[key] = (draftVersions.current[key] ?? 0) + 1;
        setRetryable(key, false);
        navigate({ ...latest, drafts: { ...latest.drafts, [key]: value } });
      }}
      onEditDraft={(chat, edit) => {
        const latest = navigationRef.current;
        // Text prepared in one chat never lands in another familiar's draft.
        if (
          lifecyclePending.current ||
          latest.familiarId !== chat.familiarId ||
          latest.sessionId !== chat.sessionId
        )
          return false;
        const key = draftKey(latest);
        const value = edit(latest.drafts[key] ?? '');
        if (value === null) return false;
        // An edit like any other: a failed send restores nothing over it.
        draftVersions.current[key] = (draftVersions.current[key] ?? 0) + 1;
        setRetryable(key, false);
        navigate({ ...latest, drafts: { ...latest.drafts, [key]: value } });
        return true;
      }}
      onResumeResearch={handleResumeResearch}
      onSend={(options) => void send(options)}
      onHandOff={handOff}
      listHandoffs={listHandoffs}
      handoffsStarted={handoffsStarted}
      model={projection.model}
      onCancel={() => void cancel()}
      onRefresh={() => {
        if (!activeRun.current && !lifecyclePending.current) {
          setError('');
          setRefresh((value) => value + 1);
        }
      }}
    />
  );
}
