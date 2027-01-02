import {
  type CSSProperties,
  memo,
  PureComponent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { SearchField } from '../design/controls';
import {
  Disclosure,
  FamButton,
  FamIconButton,
  INSPECTOR_TABS,
  type InspectorTab,
  RowButton,
  Segmented,
  ThinkingIndicator,
  titleCase,
} from '../design/familiars-ui';
import { InspectorEmpty } from '../design/inspector';
import { Icon } from '../design/minimal-icons';
import { Skeleton } from '../design/surfaces';
import type {
  ChatLifecycle,
  CovenApproval,
  CovenHandoff,
  CovenProjectAccess,
  CovenSetupStep,
  PermissionLogEntry,
} from '../lib/coven-runtime';
import type { ScreenRelay } from '../lib/screen-relay';
import { defaultUpdateStore, onInstallUpdate } from '../lib/updater';
import { type SetWindowTitle, windowTitle } from '../lib/window-title';
import { Composer } from '../ui/composer';
import { MenuPortalContainer } from '../ui/dropdown-menu';
import { ApprovalCard } from './approval-card';
import { AttachmentCard } from './attachment-card';
import {
  ATTACHMENT_ACCEPT,
  type AttachmentSource,
  type ChatAttachment,
  formatAttachmentSize,
} from './attachments';
import { ChatLifecycleActions, ChatLifecycleControls } from './chat-lifecycle';
import { CompanionPanel } from './companion-panel';
import { ContextPicker } from './context-picker';
import { CopyButton } from './copy-button';
import type { ChatMessage, ResearchAction, RunBudgetEvidence } from './events';
import { LinkReviewContext, LinkReviewScope } from './external-link-review';
import { FamiliarAvatar } from './familiar-avatar';
import { FamiliarPortrait } from './familiar-portrait';
import { EndFollower } from './follow-end';
import { FormattedMessage, REVEAL_EVENT, ToolActivity, type ToolRow } from './formatted-message';
import { HandoffDialog } from './handoff-dialog';
import { InspectorResizer } from './inspector-resizer';
import { inspectorRoom, settleInspectorWidth } from './inspector-width';
import { latePanel } from './late-panel';
import { liveTools } from './live-tools';
import { useMentionCompletion } from './mention-completion';
import {
  canAttach,
  harnessLabel,
  type Preferences,
  PreferencesContext,
  type RunOptions,
  runOptions,
  TEXT_SCALE,
  useStoredPreferences,
} from './preferences';
import { type EditDraft, useQuoteSelection } from './quote-action';
import { appendQuote } from './quote-selection';
import {
  LEFT_RAIL_HINT,
  LEFT_RAIL_SHORTCUT,
  RIGHT_RAIL_HINT,
  RIGHT_RAIL_SHORTCUT,
  SEARCH_HINT,
  SEARCH_SHORTCUT,
  SETTINGS_HINT,
  SETTINGS_SHORTCUT,
  useFindShortcut,
  useRailShortcuts,
  useSearchShortcut,
  useSettingsShortcut,
  useStepShortcut,
  useTypeToCompose,
  useWindowEscape,
} from './rail-shortcuts';
import {
  adjustSeenCountForEviction,
  classifySessionTransition,
  countPrependedMessages,
  findUniquePassageAnchor,
  isNearBottom,
  type PassageAnchor,
  readScrollGeometry,
} from './reading-anchor';
import type { Location } from './recall';
import { dayLabel } from './recall-dates';
import {
  activityTime,
  formatAbsoluteTime,
  formatElapsed,
  formatRelativeTime,
  formatUpdatedCaption,
} from './relative-time';
import { type LoadRfb, ScreenViewer } from './screen-viewer';
import { isApplePlatform, SettingsDialog, type SettingsSection } from './settings-dialog';
import { SetupStep } from './setup-step';
import { useCurrentInView, useScrollEdges } from './sidebar/scroll-edges';
import { UpdatesPanel, useUpdateOffered } from './updates-panel';
import { useNow } from './use-now';
import { useViewportTier } from './viewport';
// The late panels' styles come with the app. One arriving later makes the
// browser drop a focus change made at that moment.
import './handoff-panel.css';
import './mission-panel.css';
import './recall.css';
import '../design/familiars-shell.css';
import './chat-app.css';
import './attachments.css';

// Loaded just after the chat starts, so the chat itself starts sooner.
const LateRecall = latePanel(() => import('./recall').then((m) => m.Recall));
const LateMissionPanel = latePanel(() => import('./mission-panel').then((m) => m.MissionPanel));
const LateHandoffPanel = latePanel(() => import('./handoff-panel').then((m) => m.HandoffPanel));
const LATE_PANELS = [LateRecall, LateMissionPanel, LateHandoffPanel];
const LATE_PANELS_DELAY_MS = 1_000;

// Companion events can start mid-run and carry no elapsed time.
export type LastRun = Readonly<{
  ms: number | null;
  outcome: 'reply' | 'error' | 'stopped' | 'unfinished';
}>;

export type ChatLayoutProps = Readonly<{
  familiars: readonly {
    id: string;
    name: string;
    role?: string | undefined;
    description?: string | undefined;
    workspace?: string | undefined;
    projectAccess?: readonly CovenProjectAccess[] | undefined;
    projectAccessUnavailable?: boolean | undefined;
    emblemUrl?: string | undefined;
    avatarUrl?: string | undefined;
  }[];
  sessions: readonly {
    id: string;
    title: string;
    familiarId?: string;
    updatedAt?: string;
    archived?: boolean;
    preview?: string;
    projectRoot?: string;
    /** The harness the chat runs on, which it keeps for good. */
    harness?: string;
    /** Coven couldn't load this recorded chat; the error says so. */
    unavailable?: boolean;
  }[];
  messages: readonly ChatMessage[];
  onReadAttachment?: ((source: AttachmentSource) => Promise<string>) | undefined;
  attachments?: readonly ChatAttachment[];
  onConfirmFiles?: () => void;
  attaching?: boolean;
  onAttach?: (files: File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  familiarId: string;
  sessionId: string;
  /** Only after a host-verified transition in the same conversation. */
  verifiedParent?: string | undefined;
  draft: string;
  /** Unsent draft text per familiar id, so a row can remind the reader of it. */
  drafts?: Readonly<Record<string, string>>;
  status: string;
  ready: boolean;
  /** Real runtime availability. `ready` also demands a live, non-archived selection. */
  connected: boolean;
  /** The install step Coven reported as missing, shown while it is not connected. */
  setup?: CovenSetupStep | undefined;
  cliArchived?: boolean;
  readOnly?: boolean;
  selectedArchived?: boolean;
  archivedFilter?: boolean;
  onArchivedFilter?: (archived: boolean) => void;
  lifecycleBusy?: boolean;
  /** Runtime unavailable: archive/restore/delete must not mutate stale state. */
  lifecycleLocked?: boolean;
  onLifecycle?: (next: ChatLifecycle) => void;
  busy: boolean;
  /**
   * The familiar whose run `busy` reports. Selection can move while a run is
   * live; absent, the run is credited to the shown familiar.
   */
  runFamiliarId?: string;
  /** Only the newest part of this chat's history is loaded; said as a notice, not an error. */
  partialHistory?: boolean;
  /** Reads further back; present while more history can be loaded. */
  onLoadEarlier?: () => void;
  /** When the active run started (epoch ms); the status shows how long it has run. */
  runStartedAt?: number;
  /** Latest outcome for each familiar, independent of unread badges. */
  lastRuns?: Readonly<Record<string, LastRun>>;
  /**
   * Familiars whose run ended while another was shown, by outcome, until they
   * are opened again. Their rows say so.
   */
  finished?: Readonly<Record<string, 'reply' | 'error' | 'unfinished'>>;
  /** Requests familiars are waiting on an answer for, across every chat. */
  approvals?: readonly CovenApproval[];
  /** A Decline is on its way to the host. */
  answeringApproval?: boolean;
  onAllowApproval?: (approval: CovenApproval, options: RunOptions) => void;
  onDeclineApproval?: (approval: CovenApproval) => void;
  /** Reads the permission log for Settings › Access. */
  onPermissionLog?: () => Promise<PermissionLogEntry[]>;
  onRefreshProjectAccess?: () => Promise<void>;
  loading: boolean;
  cancelling: boolean;
  reconciling?: boolean;
  error: string;
  /** The error is only the person's own Stop, so nothing went wrong. */
  stopped?: boolean | undefined;
  /** Clears the error notice; absent when the host cannot clear it. */
  onDismissError?: () => void;
  /** Sends the restored draft again; present only while a failed run's error shows. */
  onRetry?: (options: RunOptions) => void;
  /** Actual applied metadata from the runtime, independent of preferences. */
  budget?: RunBudgetEvidence;
  /** The latest run's chat predates model-round allowances, so Coven ran it without one. */
  unbudgeted?: boolean;
  onContinue?: (options: RunOptions) => void;
  /** Reads the chat's history again; present only while a failed read's error shows. */
  onReloadChat?: () => void;
  /** The host-side VNC relay; absent in the browser, where the pane says so. */
  screen?: ScreenRelay | undefined;
  /** Names the window after the shown familiar; absent, the title is left alone. */
  onWindowTitle?: SetWindowTitle | undefined;
  /** Test seam for the screen viewer's VNC client. */
  screenLoadRfb?: LoadRfb | undefined;
  onFamiliar: (id: string) => void;
  onDraft: (value: string) => void;
  /** Applies Quote selection to the draft as it stands now; absent, nothing can be quoted. */
  onEditDraft?: EditDraft | undefined;
  /** Sends the draft with the run options the reader set in Settings › Model. */
  onSend: (options: RunOptions) => void;
  onResumeResearch?: ((task: ResearchAction, options: RunOptions) => void) | undefined;
  /** Hands a brief from this familiar's chat to another familiar (#782). */
  onHandOff?:
    | ((toFamiliarId: string, brief: string, options: RunOptions) => Promise<boolean>)
    | undefined;
  /** Handoffs a familiar sent or received; absent, the Handoffs tab says so. */
  listHandoffs?: ((familiarId: string, token?: string) => Promise<CovenHandoff[]>) | undefined;
  /** Changes when a handoff's turn starts, so an open Handoffs tab shows it working. */
  handoffsStarted?: number;
  /** The model the conversation's latest run reported; absent or empty when none did. */
  model?: string | undefined;
  onCancel: () => void;
  onRefresh: () => void;
}>;

type Rail = 'sidebar' | 'inspector';

/**
 * Closing a rail makes it inert (or unmounts the scrim that was clicked), which
 * throws keyboard focus to the body. Hand it back to whatever opened the rail,
 * or to a surviving control that opens it when the opener itself unmounted.
 */
function useFocusReturn(
  rail: Rail,
  open: boolean,
  opener: RefObject<HTMLElement | null>,
  shell: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLElement | null>,
) {
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed) return;
    const active = document.activeElement;
    const lost = !active || active === document.body || Boolean(panel.current?.contains(active));
    if (!lost) return;
    const target = opener.current?.isConnected
      ? opener.current
      : shell.current?.querySelector<HTMLElement>(`[data-opens="${rail}"]`);
    target?.focus();
  }, [rail, open, opener, shell, panel]);
}

/** The Recall result with this key, when the panel still lists it. */
function openedResult(panel: HTMLElement | null, key: string | undefined) {
  if (!key) return undefined;
  return [...(panel?.querySelectorAll<HTMLElement>('.recall-hit') ?? [])].find(
    (hit) => hit.dataset.result === key,
  );
}

// Keep the paragraph: WebKitGTK omitted a flex-item span's text from AT-SPI
// and exposed only the Copy error button (native run 43006448055).
function ErrorText({ id, text }: Readonly<{ id: string; text: string }>) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [scrollable, setScrollable] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reason can fill the same space
  useLayoutEffect(() => {
    const node = paragraph.current;
    if (!node) return;
    node.scrollTop = 0;
    const measure = () => setScrollable(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return (
    <p ref={paragraph} className="coven-error-text" id={id} tabIndex={scrollable ? 0 : undefined}>
      {text}
    </p>
  );
}

/** WebKitGTK, Chat's webview on Linux, which names its platform `X11; … Linux`. */
function inWebKitGtk(): boolean {
  return /\(X11;[^)]*\bLinux\b/.test(navigator.userAgent);
}

/**
 * Copy for the empty transcript. The three states are distinct: a disconnected
 * runtime, a connected runtime with no familiar chosen, and a chosen familiar
 * whose thread has no messages yet.
 *
 * `connected` must be real runtime availability, NOT the layout's `ready`.
 * `ready` is `available && familiarId && !changingLifecycle && !archived`, so
 * it is false whenever no familiar is selected -- feeding it here claimed the
 * CLI was disconnected on a perfectly healthy runtime.
 */
export function emptyThreadText(connected: boolean, familiarName?: string, anyFamiliars = true) {
  if (!connected) return 'Connect to your local Coven CLI to see real conversations here.';
  if (!familiarName)
    return anyFamiliars
      ? 'Select a familiar from the sidebar to start a conversation.'
      : 'No familiars are configured in Coven yet. Reopen Chat to create one in setup, or create one in Coven and choose Check for familiars.';
  return `This is the start of your conversation with ${familiarName}. Send the first message below.`;
}

/**
 * The inspector's Overview copy while no familiar is selected, decided the same
 * way as `emptyThreadText` so the card cannot ask for a choice that can't be
 * made. Each state names the "Refresh local data" control under the card,
 * because that is what the reader presses once the obstacle is gone.
 *
 * A disconnected runtime wins over a familiar list left from before it went
 * away: nothing in that list can be chatted with until Coven answers again.
 */
export function overviewEmptyText(connected: boolean, anyFamiliars: boolean) {
  if (!connected)
    return 'Connect to your local Coven CLI, then choose Refresh local data to see your familiars.';
  return anyFamiliars
    ? 'Select a familiar to chat with your local Coven CLI. Every message is sent on its behalf.'
    : 'No familiars are configured in Coven yet. Create one, then choose Refresh local data.';
}

/**
 * The inspector's Missions copy while no familiar is selected, in the same
 * three states as `overviewEmptyText` so the two tabs never disagree about
 * what is in the way. The two states a refresh can clear name the "Refresh
 * local data" control shown under the line.
 */
export function missionsEmptyText(connected: boolean, anyFamiliars: boolean) {
  if (!connected)
    return 'Connect to your local Coven CLI, then choose Refresh local data to send a familiar a mission.';
  return anyFamiliars
    ? 'Select a familiar to send it a mission.'
    : 'No familiars are configured in Coven yet. Create one, then choose Refresh local data to send it a mission.';
}

/**
 * Composer copy, decided the same way as `emptyThreadText` so the two cannot
 * disagree: a missing CLI is not fixed by choosing a familiar, and choosing one
 * is not fixed by reconnecting.
 *
 * `connected`, never `ready` -- `ready` is false for an archived chat that
 * still has a familiar to address, which would drop the name from the field.
 */
export function composerCopy(connected: boolean, familiarName?: string, anyFamiliars = true) {
  if (!connected)
    return { label: 'Message', placeholder: 'Connect to your local Coven CLI to send a message.' };
  if (!familiarName)
    return {
      label: 'Message',
      placeholder: anyFamiliars
        ? 'Select a familiar to send a message.'
        : 'Create a familiar to send a message.',
    };
  return {
    label: `Message ${familiarName}`,
    placeholder: `Message ${familiarName} · @ familiar · # project`,
  };
}

/**
 * The composer's placeholder while a run is active and the field is free. Chat
 * does not queue a message: Stop takes Send's place and Enter does nothing
 * until the run ends, so what is typed waits in the field to be sent then.
 * Escape stops the run, in the field or anywhere a dialog, drawer or other
 * field does not claim it (`useWindowEscape`).
 */
/** The inspector's Model rounds value for a message Coven ran without an allowance. */
export const UNBUDGETED_TEXT = 'None: this chat started before Coven 0.5.1';

export const RUNNING_PLACEHOLDER = 'Replying… (send when the reply ends · esc to stop)';
/** The avatar rail's width with names revealed; chat-app.css's --coven-reveal-w. */
const REVEAL_WIDTH = 272;
/** How long a mouse rests on the folded list before its names reveal. */
export const PEEK_DELAY_MS = 120;
/** How far the pointer must move from a press before resting re-reveals the list. */
export const PEEK_MOVE_PX = 6;

const DRAFT_WAITS_NOTE = 'Your message stays here. You can send it when the reply ends.';

/**
 * What the end of the transcript says while a run is active and no prose is
 * arriving. Streaming prose is its own sign of life, so this stays off then.
 */
export function liveRowText(
  familiarName: string,
  cancelling: boolean,
  runningTool: string | undefined,
  long = false,
): string {
  if (cancelling) return 'Stopping…';
  if (runningTool) return long ? `Still running ${runningTool}…` : `Running ${runningTool}…`;
  return long ? `Still waiting for ${familiarName}…` : `Waiting for ${familiarName}…`;
}

/** The host's cap on a prompt, in UTF-8 bytes (see `validate` in coven_runtime.rs). */
export const PROMPT_LIMIT_BYTES = 32 * 1024;

/** After this long without a sign of life, the live row says it is still waiting. */
export const LONG_WAIT_MS = 30_000;

/** The tool turn's header: how many calls it holds and how many failed. */
export function toolTurnSummary(rows: readonly ToolRow[]): string {
  const failed = rows.filter((row) => row.isError).length;
  const calls = `${rows.length} ${rows.length === 1 ? 'call' : 'calls'}`;
  return failed ? `${calls} · ${failed} failed` : calls;
}

/**
 * The composer's run status. A run started from another familiar's chat keeps
 * the composer locked here too (the runtime allows one run at a time), so the
 * line names that familiar and says what frees the composer.
 */
export function runStatusText(
  name: string,
  runName: string,
  runHere: boolean,
  cancelling: boolean,
  runningTool: string | undefined,
): string {
  if (!runHere) {
    return cancelling
      ? `Stopping ${runName}'s run in another chat…`
      : `${runName} is still responding in another chat. Wait for that run to finish or stop it before messaging ${name}.`;
  }
  if (cancelling) return 'Stopping; waiting for Coven…';
  if (runningTool) return `${name} is running ${runningTool}…`;
  return `${name} is responding…`;
}

/**
 * The last three folders of a long path. Not a CSS ellipsis at the start: WebKit
 * draws that over the letters beside it.
 */
export function pathEnd(path: string): string {
  const parts = path.split(/(?=[\\/])/);
  return parts.length > 4 ? `…${parts.slice(-3).join('')}` : path;
}

/** The sidebar filter: name, identity, or purpose, case-insensitively. */
export function matchesFamiliar(
  item: Readonly<{ name: string; id: string; description?: string | undefined }>,
  query: string,
): boolean {
  const needle = query.trim().normalize().toLowerCase();
  if (!needle) return true;
  return [item.name, item.id, item.description ?? ''].some((field) =>
    field.normalize().toLowerCase().includes(needle),
  );
}

/** The inspector's one-line account of a familiar's declared project access. */
export function accessSummary(
  projects: readonly CovenProjectAccess[],
  unavailable: boolean | undefined,
): string {
  if (!projects.length) return unavailable ? 'Unknown' : 'None declared';
  const writes = projects.filter((project) => project.access === 'write').length;
  const count = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`;
  return writes ? `${count} · ${writes} writable` : `${count} · read only`;
}

/** The Activity tab's account of the most recent run: how it ended, and how long it took. */
export function lastRunText(run: LastRun) {
  if (run.ms === null) {
    return {
      reply: 'iPhone run replied',
      error: 'iPhone run failed',
      stopped: 'iPhone run stopped',
      unfinished: 'iPhone work unfinished',
    }[run.outcome];
  }
  const took = formatElapsed(run.ms);
  if (run.outcome === 'reply') return `Replied in ${took}`;
  if (run.outcome === 'error') return `Failed after ${took}`;
  if (run.outcome === 'unfinished') return `Unfinished after ${took}`;
  return `Stopped after ${took}`;
}

/** Counts for the inspector's Activity tab, from the loaded transcript alone. */
export function activityCounts(messages: readonly ChatMessage[]) {
  let sent = 0;
  let replies = 0;
  let tools = 0;
  let failed = 0;
  const byName = new Map<string, number>();
  for (const message of messages) {
    if (message.tool) {
      tools += 1;
      if (message.tool.isError) failed += 1;
      byName.set(message.tool.name, (byName.get(message.tool.name) ?? 0) + 1);
    } else if (message.role === 'user') sent += 1;
    else if (message.role === 'assistant' && message.text) replies += 1;
  }
  // Most-used first, then by name, so the hint reads the same on every render.
  const breakdown = [...byName.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name} ${count}`)
    .join(' · ');
  return { sent, replies, tools, failed, breakdown };
}

function activeControl(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

type TranscriptBlockData =
  | Readonly<{ kind: 'message'; message: ChatMessage }>
  | Readonly<{ kind: 'tools'; id: string; rows: ToolRow[] }>;

type TranscriptBlockProps = Readonly<{
  onReadAttachment?: ChatLayoutProps['onReadAttachment'];
  block: TranscriptBlockData;
  name: string;
  emblemUrl: string | undefined;
  avatarUrl: string | undefined;
  withCard: boolean;
  cardOpen: boolean;
  onShowCard: () => void;
  onDraftNextStep: (() => void) | undefined;
  onResumeResearch: ((task: ResearchAction) => void) | undefined;
  /** Opens another familiar's chat, from a handed-off message's label. */
  onOpenFamiliar?: (familiarId: string) => void;
}>;

/** Two tool rows show the same thing. */
function sameRow(a: ToolRow, b: ToolRow) {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.args === b.args &&
    a.raw === b.raw &&
    a.result === b.result &&
    a.isError === b.isError &&
    a.running === b.running
  );
}

/**
 * Two blocks render alike. Compared by content, not identity: the runtime
 * re-projects every message on each streamed chunk, so identity alone would
 * re-render the whole history for every token.
 */
const UTF8_ENCODER = new TextEncoder();
// Match the saved preview: Copy includes a leading UTF-8 byte-order mark.
const UTF8_DECODER = new TextDecoder('utf-8', { ignoreBOM: true });
const EMPTY_ACTIVITY_COUNTS = { sent: 0, replies: 0, tools: 0, failed: 0, breakdown: '' };
const EMPTY_FIND_MATCHES: ReturnType<typeof findMatches> = [];

/** Isolated 1-second timer for the live run elapsed indicator, avoiding full-shell ticks. */
const ElapsedTime = memo(function ElapsedTime({ startedAt }: Readonly<{ startedAt: number }>) {
  const now = useNow(1000);
  const elapsed = formatElapsed(now - startedAt);
  return elapsed ? <span className="coven-run-elapsed"> · {elapsed}</span> : null;
});

/** Isolated live-row indicator that switches to the long-wait copy once after LONG_WAIT_MS. */
const LiveRowIndicator = memo(function LiveRowIndicator({
  name,
  emblemUrl,
  avatarUrl,
  cancelling,
  runningTool,
  runStartedAt,
}: Readonly<{
  name: string;
  emblemUrl: string | undefined;
  avatarUrl: string | undefined;
  cancelling: boolean | undefined;
  runningTool: string | undefined;
  runStartedAt: number | undefined;
}>) {
  const [longWait, setLongWait] = useState(
    () => Boolean(runStartedAt) && Date.now() - (runStartedAt ?? 0) >= LONG_WAIT_MS,
  );
  useEffect(() => {
    if (!runStartedAt) {
      setLongWait(false);
      return;
    }
    const remaining = LONG_WAIT_MS - (Date.now() - runStartedAt);
    if (remaining <= 0) {
      setLongWait(true);
      return;
    }
    setLongWait(false);
    const timer = setTimeout(() => setLongWait(true), remaining);
    return () => clearTimeout(timer);
  }, [runStartedAt]);
  const label = liveRowText(name, Boolean(cancelling), runningTool, longWait);
  return (
    <div className="fr-thinking-row coven-live-row">
      <FamiliarAvatar name={name} emblemUrl={emblemUrl} avatarUrl={avatarUrl} size={24} />
      <ThinkingIndicator label={label} />
    </div>
  );
});

export function sameBlock(a: TranscriptBlockData, b: TranscriptBlockData): boolean {
  if (a === b) return true;
  if (a.kind === 'message' && b.kind === 'message' && a.message === b.message) return true;
  if (a.kind === 'tools' || b.kind === 'tools') {
    return (
      a.kind === 'tools' &&
      b.kind === 'tools' &&
      a.id === b.id &&
      a.rows.length === b.rows.length &&
      a.rows.every((row, index) => {
        const other = b.rows[index];
        return other !== undefined && sameRow(row, other);
      })
    );
  }
  const x = a.message;
  const y = b.message;
  const xs = x.attachments ?? [];
  const ys = y.attachments ?? [];
  return (
    x.id === y.id &&
    x.role === y.role &&
    x.text === y.text &&
    x.notice === y.notice &&
    x.report === y.report &&
    x.progressStart === y.progressStart &&
    x.researchActions?.length === y.researchActions?.length &&
    (x.researchActions ?? []).every((a, i) => {
      const b = y.researchActions?.[i];
      return (
        b &&
        a.id === b.id &&
        a.name === b.name &&
        a.resetAt === b.resetAt &&
        a.requested === b.requested &&
        a.outcome === b.outcome
      );
    }) &&
    x.workProgress?.length === y.workProgress?.length &&
    (x.workProgress ?? []).every((line, i) => line === y.workProgress?.[i]) &&
    x.handoff?.fromFamiliarId === y.handoff?.fromFamiliarId &&
    x.handoff?.fromName === y.handoff?.fromName &&
    xs.length === ys.length &&
    xs.every((file, index) => {
      const other = ys[index];
      return (
        other !== undefined &&
        other.name === file.name &&
        other.size === file.size &&
        other.source?.session === file.source?.session &&
        other.source?.index === file.source?.index
      );
    })
  );
}

function ResumeResearch({
  task,
  onResume,
}: Readonly<{ task: ResearchAction; onResume: ((task: ResearchAction) => void) | undefined }>) {
  const [now, setNow] = useState(Date.now);
  const due = (task.resetAt ?? 0) * 1000;
  useEffect(() => {
    if (due <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(due - now + 50, 2147483647));
    return () => clearTimeout(timer);
  }, [due, now]);
  if (task.outcome === 'completed')
    return <output>{task.name} finished. Its result is saved in this conversation.</output>;
  if (task.outcome === 'stopped')
    return (
      <output>
        Recovery stopped for {task.name}. Review its saved progress before continuing.
      </output>
    );
  if (task.outcome === 'unconfirmed')
    return (
      <output>
        The provider did not confirm completion of {task.name}. Review the saved work or draft a
        follow-up.
      </output>
    );
  if (task.requested)
    return (
      <output>
        The Mac recorded a recovery request for {task.name}. Refresh to check progress or review the
        saved work.
      </output>
    );
  return (
    <FamButton size="sm" disabled={!onResume || now < due} onClick={() => onResume?.(task)}>
      {`Resume ${task.name}`}
    </FamButton>
  );
}

/**
 * One transcript entry. Memoised so that typing in the composer, which
 * re-renders the layout on every keystroke, does not re-render the history.
 */
const TranscriptBlock = memo(
  function TranscriptBlock({
    block,
    onReadAttachment,
    name,
    emblemUrl,
    avatarUrl,
    withCard,
    cardOpen,
    onShowCard,
    onDraftNextStep,
    onResumeResearch,
    onOpenFamiliar,
  }: TranscriptBlockProps) {
    const handoff = block.kind === 'tools' ? undefined : block.message.handoff;
    const blockId = block.kind === 'tools' ? block.id : block.message.id;
    return block.kind === 'tools' ? (
      <div className="fr-familiar fr-msg coven-tool-turn" data-block-id={blockId}>
        <FamiliarAvatar name={name} emblemUrl={emblemUrl} avatarUrl={avatarUrl} size={24} />
        <div className="fr-familiar-body">
          <span className="fr-familiar-meta">
            <span className="fr-familiar-name">Tool activity</span>
            <span className="coven-tool-turn-count">{toolTurnSummary(block.rows)}</span>
          </span>
          <div className="coven-formatted">
            <ToolActivity rows={block.rows} />
          </div>
        </div>
      </div>
    ) : block.message.notice === 'interruption' ? (
      <section
        className="fr-card coven-interruption"
        aria-label="Interrupted run"
        data-block-id={blockId}
      >
        <h3>Run interrupted</h3>
        <p>{block.message.text}</p>
        {block.message.workProgress?.length ? (
          <ul aria-label="Recorded research progress">
            {block.message.workProgress.map((line, index) => (
              <li key={`${index}-${line}`}>{line}</li>
            ))}
          </ul>
        ) : (
          <p>
            Review the saved replies and tool activity above. The provider did not report which
            researchers finished. You can name the remaining work in a follow-up.
          </p>
        )}
        <div className="coven-interruption-actions">
          {' '}
          {block.message.progressStart && (
            <FamButton
              size="sm"
              onClick={(event) => {
                const start = event.currentTarget
                  .closest('.fr-transcript')
                  ?.querySelector<HTMLElement>(`[data-block-id="${block.message.progressStart}"]`);
                if (start) {
                  start.focus({ preventScroll: true });
                  start.scrollIntoView({ block: 'start' });
                }
              }}
            >
              Review this turn from the beginning
            </FamButton>
          )}
          {block.message.researchActions?.map((task) => (
            <ResumeResearch key={task.id} task={task} onResume={onResumeResearch} />
          ))}
          {onDraftNextStep && (
            <FamButton size="sm" onClick={onDraftNextStep}>
              Draft a follow-up
            </FamButton>
          )}
        </div>{' '}
        {block.message.report && (
          <Disclosure label="View diagnostic report">
            <pre>{block.message.report}</pre>
            <CopyButton
              className="coven-notice-copy"
              text={block.message.report}
              label="Copy report"
            />
          </Disclosure>
        )}
      </section>
    ) : block.message.role === 'output' ? (
      // Raw engine output: text the runtime printed outside the
      // protocol. Shown as it came, attributed to no one.
      <section className="coven-output" aria-label="Engine output" data-block-id={blockId}>
        <pre>{block.message.text}</pre>
      </section>
    ) : block.message.role === 'notice' && block.message.notice === 'diagnostic' ? (
      // Chat's own record of a failed run: the engine's report, kept with
      // the chat so it outlives the error notice, with its own Copy control.
      <div className="coven-notice coven-notice--diagnostic" role="note" data-block-id={blockId}>
        <p className="coven-notice-text">{block.message.text}</p>
        <CopyButton className="coven-notice-copy" text={block.message.text} label="Copy report" />
      </div>
    ) : block.message.role === 'notice' ? (
      // Chat's own disclosure (a replayed-history notice): a quiet
      // line between messages, not a reply from anyone.
      <p className="coven-notice" role="note" data-block-id={blockId}>
        {block.message.text}
      </p>
    ) : block.message.role === 'user' ? (
      <div className="fr-user fr-msg" tabIndex={-1} data-block-id={blockId}>
        <div className="fr-user-body" data-handoff={handoff ? '' : undefined}>
          {handoff ? (
            <p className="coven-handoff-from">
              <span>{`Handoff from ${handoff.fromName}`}</span>
              {onOpenFamiliar ? (
                <FamButton variant="link" onClick={() => onOpenFamiliar(handoff.fromFamiliarId)}>
                  {`Open ${handoff.fromName}’s chat`}
                </FamButton>
              ) : null}
            </p>
          ) : null}
          <div className="fr-bubble fr-bubble--user coven-message" data-quote-source={blockId}>
            {block.message.text}
          </div>
          {block.message.text ? (
            <CopyButton
              className="coven-message-copy coven-message-copy--user"
              text={block.message.text}
              label="Copy message"
            />
          ) : null}
          {block.message.attachments?.length ? (
            <ul className="coven-history-attachments" aria-label="Message attachments">
              {block.message.attachments.map(({ name, size, source }, index) => (
                <li key={JSON.stringify([source?.session, source?.index, index, name])}>
                  <AttachmentCard
                    name={name}
                    size={size}
                    onRead={source && onReadAttachment ? () => onReadAttachment(source) : undefined}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    ) : (
      <div className="fr-familiar fr-msg" data-block-id={blockId}>
        {block.message.role === 'assistant' && withCard ? (
          <RowButton
            className="coven-familiar-card-trigger"
            aria-label={`Show ${name}'s familiar card`}
            aria-controls="coven-familiar-inspector"
            aria-expanded={cardOpen}
            onClick={onShowCard}
          >
            <FamiliarAvatar name={name} emblemUrl={emblemUrl} avatarUrl={avatarUrl} size={24} />
          </RowButton>
        ) : (
          <FamiliarAvatar name={name} emblemUrl={emblemUrl} avatarUrl={avatarUrl} size={24} />
        )}
        <div className="fr-familiar-body">
          <span className="fr-familiar-meta">
            {block.message.role === 'assistant' && withCard ? (
              <RowButton
                className="fr-familiar-name coven-familiar-card-trigger"
                aria-label={`Show ${name}'s familiar card`}
                aria-controls="coven-familiar-inspector"
                aria-expanded={cardOpen}
                onClick={onShowCard}
              >
                {name}
              </RowButton>
            ) : (
              <span className="fr-familiar-name">
                {block.message.role === 'assistant' ? name : titleCase(block.message.role)}
              </span>
            )}
            {block.message.role === 'assistant' && block.message.text ? (
              <CopyButton
                className="coven-message-copy"
                text={block.message.text}
                label="Copy reply"
              />
            ) : null}
          </span>
          <div
            className="fr-bubble fr-bubble--familiar coven-message"
            data-quote-source={block.message.role === 'assistant' ? blockId : undefined}
          >
            {block.message.role === 'assistant' ? (
              <FormattedMessage text={block.message.text} />
            ) : (
              block.message.text
            )}
          </div>
        </div>
      </div>
    );
  },
  (previous, next) =>
    previous.name === next.name &&
    previous.emblemUrl === next.emblemUrl &&
    previous.avatarUrl === next.avatarUrl &&
    previous.withCard === next.withCard &&
    previous.cardOpen === next.cardOpen &&
    previous.onReadAttachment === next.onReadAttachment &&
    previous.onShowCard === next.onShowCard &&
    previous.onDraftNextStep === next.onDraftNextStep &&
    previous.onResumeResearch === next.onResumeResearch &&
    previous.onOpenFamiliar === next.onOpenFamiliar &&
    sameBlock(previous.block, next.block),
);

/** One find hit: the message or tool call, and the transcript entry holding it. */
export type FindMatch = Readonly<{ id: string; group: string }>;

/**
 * Every message and every tool call containing the query, case-insensitively,
 * oldest first. Tool calls are matched one by one even though consecutive
 * calls share an entry, so each is counted and can be stepped to.
 */
export function findMatches(
  blocks: readonly TranscriptBlockData[],
  query: string,
): readonly FindMatch[] {
  const needle = query.trim().normalize().toLowerCase();
  if (!needle) return [];
  const hits: FindMatch[] = [];
  for (const block of blocks) {
    if (block.kind === 'message') {
      if (block.message.text.normalize().toLowerCase().includes(needle))
        hits.push({ id: block.message.id, group: block.message.id });
      continue;
    }
    for (const [index, row] of block.rows.entries()) {
      const text = `${row.name} ${row.args} ${row.result ?? ''}`.normalize().toLowerCase();
      if (text.includes(needle))
        hits.push({ id: row.id ?? `${block.id}#${index}`, group: block.id });
    }
  }
  return hits;
}

/**
 * The whole history. Its props do not change while the reader types, so a
 * keystroke does not even walk the list, however long the chat is.
 */
const TranscriptBlocks = memo(function TranscriptBlocks({
  blocks,
  ...shared
}: Omit<TranscriptBlockProps, 'block'> & Readonly<{ blocks: readonly TranscriptBlockData[] }>) {
  return (
    <>
      {blocks.map((block) => (
        <TranscriptBlock
          key={block.kind === 'tools' ? block.id : block.message.id}
          block={block}
          {...shared}
        />
      ))}
    </>
  );
});

type PassageProps = Pick<
  ChatLayoutProps,
  'messages' | 'sessionId' | 'familiarId' | 'verifiedParent'
> & {
  transcript: RefObject<HTMLDivElement | null>;
  follower: EndFollower;
  reviewing: boolean;
  onDetachedBeforeCommit: (far: boolean) => void;
};
type PassageSnapshot = {
  passage: PassageAnchor | null;
  detachedFar?: boolean;
};

// The bounded history can evict a prefix and renumber every event. React's
// snapshot lifecycle lets us inspect live scroll geometry and the old DOM only
// at this transition, without a geometry read on scroll, keystrokes or streaming frames.
class ReadingPosition extends PureComponent<PassageProps> {
  getSnapshotBeforeUpdate(previous: PassageProps): PassageSnapshot | null {
    const { transcript, follower, reviewing, familiarId, sessionId, verifiedParent, messages } =
      this.props;
    const log = transcript.current;
    if (
      reviewing ||
      previous.reviewing ||
      !log ||
      classifySessionTransition(
        { familiarId: previous.familiarId, sessionId: previous.sessionId },
        { familiarId, sessionId, verifiedParent },
      ) !== 'verified-successor'
    )
      return null;
    let detachedFar: boolean | undefined;
    if (follower.following) {
      const { following, far } = follower.look(log);
      if (following) return null;
      detachedFar = far;
    }
    const bounds = log.getBoundingClientRect();
    const rows = log.querySelectorAll<HTMLElement>('[data-block-id]');
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const row = rows[mid];
      if (row && row.getBoundingClientRect().bottom <= bounds.top) low = mid + 1;
      else high = mid;
    }
    const row = rows[low];
    const top = row?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
    const passage =
      row && top < bounds.bottom
        ? findUniquePassageAnchor(
            previous.messages,
            messages,
            row.dataset.blockId,
            top - bounds.top,
          )
        : null;
    return detachedFar !== undefined ? { passage, detachedFar } : { passage };
  }

  componentDidUpdate(_previous: PassageProps, _state: unknown, snapshot?: PassageSnapshot | null) {
    const log = this.props.transcript.current;
    if (!snapshot || !log) return;
    if (snapshot.detachedFar !== undefined) {
      this.props.onDetachedBeforeCommit(snapshot.detachedFar);
    }
    if (snapshot.passage) {
      const row = Array.from(log.querySelectorAll<HTMLElement>('[data-block-id]')).find(
        (r) => r.dataset.blockId === snapshot.passage?.id,
      );
      if (row)
        log.scrollTop +=
          row.getBoundingClientRect().top -
          log.getBoundingClientRect().top -
          snapshot.passage.offset;
    }
    this.props.follower.record(log);
  }

  render() {
    return null;
  }
}

/** What every part of the shell reads from above: the menu portal root and the reader's preferences. */
function ShellProviders({
  shell,
  preferences,
  children,
}: Readonly<{
  shell: RefObject<HTMLDivElement | null>;
  preferences: Preferences;
  children: ReactNode;
}>) {
  return (
    <PreferencesContext.Provider value={preferences}>
      <MenuPortalContainer.Provider value={shell}>{children}</MenuPortalContainer.Provider>
    </PreferencesContext.Provider>
  );
}

// Draft previews change on every edit. Dates change with the clock or the head.
const FamiliarTime = memo(function FamiliarTime({
  updatedAt,
  now,
}: {
  updatedAt: string | undefined;
  now: number;
}) {
  const when = formatRelativeTime(updatedAt, now);
  return when ? (
    <time className="fr-conv-time" dateTime={updatedAt} title={formatAbsoluteTime(updatedAt)}>
      {when}
    </time>
  ) : null;
});

type RowActions = {
  chooseFamiliar: (id: string) => void;
  moveRowFocus: (event: ReactKeyboardEvent, from: number) => void;
};

// A draft or stream update should only redraw rows whose own data changed.
const FamiliarRow = memo(function FamiliarRow({
  item,
  thread,
  index,
  live,
  checking,
  cancelling,
  draft,
  done,
  asks,
  rowIdPrefix,
  selected,
  disabled,
  now,
  actions,
}: {
  item: ChatLayoutProps['familiars'][number];
  thread: ChatLayoutProps['sessions'][number] | undefined;
  index: number;
  live: boolean;
  checking: boolean;
  cancelling: boolean;
  draft: string;
  done: NonNullable<ChatLayoutProps['finished']>[string] | undefined;
  asks: boolean;
  rowIdPrefix: string;
  selected: boolean;
  disabled: boolean | undefined;
  now: number;
  actions: RefObject<RowActions>;
}) {
  const doneLabel =
    done === 'unfinished' ? 'Work unfinished' : done === 'error' ? 'Run failed' : 'New reply';
  // The name carries what the row shows beside the familiar's
  // name, so a screen reader moving down the list hears which
  // familiar is busy and where a message waits unsent (#808).
  const state = live
    ? checking
      ? 'checking saved chat'
      : cancelling
        ? 'stopping'
        : 'responding'
    : asks
      ? 'asks for permission'
      : done
        ? doneLabel.toLowerCase()
        : '';
  const states = [state, draft ? 'unsent draft' : ''].filter(Boolean);
  const previewId = `${rowIdPrefix}-${index}-preview`;
  return (
    <li>
      <RowButton
        className="fr-conv coven-agent-row"
        style={{ '--coven-row': Math.min(index, 12) } as CSSProperties}
        aria-label={states.length ? `${item.name} (${states.join(', ')})` : item.name}
        // The draft itself, or else the last message, as the row shows it.
        aria-describedby={previewId}
        // Folded, the name is out of sight, so the tooltip leads with it.
        title={item.description ? `${item.name}\n${item.description}` : item.name}
        aria-current={selected || undefined}
        disabled={disabled}
        onKeyDown={(event) => actions.current.moveRowFocus(event, index)}
        onClick={() => actions.current.chooseFamiliar(item.id)}
      >
        <span
          className="coven-agent-face"
          data-live={live || undefined}
          data-mark={asks ? 'asks' : done ? done : undefined}
        >
          <FamiliarAvatar
            name={item.name}
            emblemUrl={item.emblemUrl}
            avatarUrl={item.avatarUrl}
            size={36}
          />
          {asks || done ? <span className="coven-agent-mark" aria-hidden="true" /> : null}
        </span>
        <span className="coven-agent-copy">
          <span className="fr-conv-top">
            <span className="fr-conv-title">{item.name}</span>
            {live ? (
              <span className="fr-conv-time coven-agent-live">
                {checking ? 'Checking…' : cancelling ? 'Stopping…' : 'Responding…'}
              </span>
            ) : asks ? (
              <span className="fr-conv-time coven-agent-asks">Asks permission</span>
            ) : done ? (
              <span
                className={`fr-conv-time coven-agent-done${done === 'error' ? ' coven-agent-done--error' : ''}`}
              >
                {doneLabel}
              </span>
            ) : (
              <FamiliarTime updatedAt={thread?.updatedAt} now={now} />
            )}
          </span>
          {draft ? (
            <span className="fr-conv-preview">
              <span className="coven-agent-draft">Draft:</span>
              <span id={previewId} className="fr-conv-preview-text">
                {draft}
              </span>
            </span>
          ) : (
            <span id={previewId} className="fr-conv-preview">
              {thread?.preview ||
                (thread
                  ? 'Continue your conversation'
                  : live
                    ? 'Starting your conversation'
                    : 'Start a conversation')}
            </span>
          )}
        </span>
      </RowButton>
    </li>
  );
});

export function ChatLayout(props: ChatLayoutProps) {
  const tier = useViewportTier();
  const [preferences, setPreferences] = useStoredPreferences();
  // Two different things show the list: in a compact window a drawer, open for
  // one errand; everywhere else the pin, which the reader keeps.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebar = tier === 'compact' ? drawerOpen : preferences.sidebarPinned;
  // Off the compact tier a mouse resting on the folded list reveals its names
  // after a short pause. Touch has no hover, and a tap must never leave the
  // list open over the chat, so only a mouse pointer peeks.
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  // Where the last press landed. A choice folds the list under a pointer that
  // hasn't moved, and browsers send a pointermove at the same spot whenever
  // the layout under it changes: only a real move away re-arms the reveal.
  const pressPoint = useRef<{ x: number; y: number } | null>(null);
  // Escape folded it under a resting pointer: it stays so until the pointer leaves.
  const dismissed = useRef(false);
  function armPeek() {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => {
      peekTimer.current = undefined;
      setPeek(true);
    }, PEEK_DELAY_MS);
  }
  function endPeek() {
    clearTimeout(peekTimer.current);
    peekTimer.current = undefined;
    setPeek(false);
  }
  const [inspector, setInspector] = useState(() => tier === 'wide');
  // Narrowing folds rails away; widening never forces them back open. They fold in
  // the same render as the new tier: one render later, the open inspector would be
  // a drawer for a moment, and the covered chat would lose the writer's focus.
  const [foldedFor, setFoldedFor] = useState(tier);
  if (foldedFor !== tier) {
    setFoldedFor(tier);
    if (tier !== 'wide') setInspector(false);
    setDrawerOpen(false);
  }
  const [query, setQuery] = useState('');
  const [visits, setVisits] = useState<Location[]>([]);
  const visit = visits.at(-1);
  const reviewing = visit?.familiar === props.familiarId && Boolean(props.sessionId);
  if (visit && !reviewing) setVisits([]);
  // Read when a drawer opens, so a change of visit alone never moves focus.
  const readingResult = useRef<string | undefined>(undefined);
  readingResult.current = reviewing ? visit?.result : undefined;
  const [tab, setTab] = useState<InspectorTab>('overview');
  useEffect(() => {
    // Opening a panel tries again, and reports it, if this load fails.
    const timer = setTimeout(() => {
      for (const panel of LATE_PANELS) panel.preload().catch(() => undefined);
    }, LATE_PANELS_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  // The familiar whose Screen tab has been opened. Its viewer stays mounted,
  // hidden, while another tab shows, so the connection survives the switch.
  // Another familiar never inherits it: the viewer's teardown closes the host
  // connection and forgets the address.
  const [screenFor, setScreenFor] = useState<string | null>(null);
  const keptScreen =
    tab === 'screen' ? props.familiarId : screenFor === props.familiarId ? screenFor : null;
  if (keptScreen !== screenFor) setScreenFor(keptScreen);
  const screenOpen = keptScreen !== null;
  // The open Settings section, or null while Settings is closed.
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const settingsOpener = useRef<HTMLElement | null>(null);
  const updateOffered = useUpdateOffered();
  const installFromMenu = useEffectEvent(() => {
    if (defaultUpdateStore.state().kind !== 'available') return;
    if (!settings) settingsOpener.current = activeControl();
    setSettings('about');
    if (!props.busy) void defaultUpdateStore.install();
  });
  useEffect(() => {
    if (isApplePlatform()) return onInstallUpdate(installFromMenu);
  }, []);
  // One quiet check shortly after launch; About › Updates checks on demand (#356).
  useEffect(() => {
    const timer = setTimeout(() => {
      // An earlier manual check already owns the visible offer or failure.
      if (defaultUpdateStore.state().kind === 'idle')
        void defaultUpdateStore.check({ quiet: true });
    }, 10_000);
    return () => clearTimeout(timer);
  }, []);
  const searchRef = useRef<HTMLInputElement>(null);
  // Cmd/Ctrl+K: the sidebar must be open (and no longer inert) before the
  // search box can take focus, so the request is settled after that render.
  const [searchFocus, setSearchFocus] = useState(0);
  useEffect(() => {
    if (searchFocus && (sidebar || tier !== 'compact')) searchRef.current?.focus();
  }, [searchFocus, sidebar, tier]);
  // Choosing a familiar hands focus to the composer once it can accept it.
  // The request is filed before the host switches, so it waits while the old
  // familiar is still shown and is dropped once a third one is.
  const [composerFocus, setComposerFocus] = useState<{
    id: string;
    from: string;
    n: number;
  } | null>(null);
  const drawers = tier === 'compact';
  const inspectorOverlay = tier !== 'wide';
  const shellRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const threadRef = useRef<HTMLElement>(null);
  const sidebarOpener = useRef<HTMLElement | null>(null);
  const inspectorOpener = useRef<HTMLElement | null>(null);
  // Off the compact tier the list is always in reach, so pinning and unpinning
  // leave focus alone; only a drawer that closes sends it back.
  useFocusReturn('sidebar', drawers && drawerOpen, sidebarOpener, shellRef, sidebarRef);
  useFocusReturn('inspector', inspector, inspectorOpener, shellRef, inspectorRef);
  // Narrowing folds the list into a closed drawer. Focus inside it moves to the
  // tab that took its place, before the browser drops it from a hidden control.
  useLayoutEffect(() => {
    if (!drawers || !sidebarRef.current?.contains(document.activeElement)) return;
    shellRef.current?.querySelector<HTMLElement>('[data-opens="sidebar"]')?.focus();
  }, [drawers]);
  const scrim = (drawers && (sidebar || inspector)) || (inspectorOverlay && inspector);
  // The inspector's width while it sits in the grid: the reader's preference,
  // clamped to what the measured shell leaves after the left track and the
  // conversation's minimum. A drag previews a width before it is kept.
  const [shellWidth, setShellWidth] = useState(0);
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === 'number') setShellWidth(width);
    });
    observer.observe(shell);
    return () => observer.disconnect();
  }, []);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const resizable = inspector && !inspectorOverlay;
  // The same widths the shell's CSS variables name below.
  // Off the compact tier the familiars are always the avatar rail; names reveal over the next layer.
  const leftTrack = drawers ? 28 : sidebar ? REVEAL_WIDTH : 60;
  const room = inspectorRoom(shellWidth, leftTrack);
  const inspectorWidth = settleInspectorWidth(previewWidth ?? preferences.inspectorWidth, room);
  const getInspectorDirection = useCallback(
    () =>
      shellRef.current && getComputedStyle(shellRef.current).direction === 'rtl' ? 'ltr' : 'rtl',
    [],
  );
  useEffect(() => {
    if (!scrim) return;
    const onKey = (event: KeyboardEvent) => {
      // A dialog takes its own Escape; the rails behind it stay put.
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      if (drawers) setDrawerOpen(false);
      setInspector(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scrim, drawers]);
  // The control that opened a drawer is now covered or hidden, so focus moves into
  // the drawer. Focus already in a panel, the avatar column included, stays put.
  useEffect(() => {
    if (!scrim) return;
    const inPanel = [sidebarRef, inspectorRef].some((rail) =>
      rail.current?.contains(document.activeElement),
    );
    if (inPanel || document.querySelector('dialog[open]')) return;
    const panel = (drawers && sidebar ? sidebarRef : inspectorRef).current;
    // Reading a Recall result and back to its drawer: continue from that result.
    const target =
      openedResult(panel, readingResult.current) ??
      panel?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)');
    target?.focus();
  }, [scrim, drawers, sidebar]);
  // Results asks for the result being read, whether or not a drawer had to open.
  const [resultFocus, setResultFocus] = useState(0);
  useEffect(() => {
    if (resultFocus) openedResult(inspectorRef.current, readingResult.current)?.focus();
  }, [resultFocus]);
  function setSidebar(open: boolean) {
    if (drawers) setDrawerOpen(open);
    else setPreferences({ sidebarPinned: open });
  }
  function openSidebar() {
    if (drawers) sidebarOpener.current = activeControl();
    setSidebar(true);
    if (drawers) setInspector(false);
  }
  function openInspector() {
    inspectorOpener.current = activeControl();
    setInspector(true);
    if (drawers) setDrawerOpen(false);
  }
  function closeDrawers() {
    if (drawers) setDrawerOpen(false);
    setInspector(false);
  }
  // A stable handle for transcript entries, so the memoised history is not
  // re-rendered just because this function was re-created.
  const showCard = useRef(() => {});
  const onShowCard = useCallback(() => showCard.current(), []);
  const openFamiliarRef = useRef(props.onFamiliar);
  openFamiliarRef.current = props.onFamiliar;
  const onOpenFamiliar = useCallback((id: string) => openFamiliarRef.current(id), []);
  const [handoffOpen, setHandoffOpen] = useState(false);
  /** Briefs whose handoff never started, by sender. In memory only, like drafts. */
  const unsentBriefs = useRef(new Map<string, string>());
  function showFamiliarCard() {
    setTab('overview');
    openInspector();
  }
  // Closing the viewer ends its connection and returns the panel to Overview.
  // The Close button leaves the page, so focus moves to the Overview tab.
  function closeScreen() {
    setScreenFor(null);
    setTab('overview');
    inspectorRef.current?.querySelector<HTMLButtonElement>('.fr-tabs button')?.focus();
  }
  showCard.current = showFamiliarCard;
  useRailShortcuts(
    () => (sidebar ? setSidebar(false) : openSidebar()),
    () => (inspector ? setInspector(false) : openInspector()),
  );
  useSearchShortcut(() => {
    if (drawers && !sidebar) openSidebar();
    setSearchFocus((n) => n + 1);
  });
  function openSettings(section: SettingsSection = 'general', opener = activeControl()) {
    settingsOpener.current = opener;
    setSettings(section);
  }
  const onSettingsShortcut = useCallback(() => {
    settingsOpener.current = activeControl();
    setSettings((open) => open ?? 'general');
  }, []);
  useSettingsShortcut(onSettingsShortcut);
  /** Picking a familiar from the list answers the search that found it. */
  function chooseFamiliar(id: string) {
    setQuery('');
    showFamiliar(id);
  }
  function showFamiliar(id: string) {
    props.onFamiliar(id);
    setComposerFocus((previous) => ({
      id,
      from: props.familiarId,
      n: (previous?.n ?? 0) + 1,
    }));
    if (drawers) setDrawerOpen(false);
    // A choice is made: the revealed list folds, as an overlay drawer closes,
    // so it no longer covers the conversation the pointer heads for next.
    endPeek();
  }
  const familiar = props.familiars.find((item) => item.id === props.familiarId);
  const session = props.sessions.find((item) => item.id === props.sessionId);
  // An existing chat keeps the harness it started on. Before the harness could
  // be chosen, Chat started every chat on Coven Code.
  const chatHarness = session ? (session.harness ?? 'coven-code') : undefined;
  const run = useMemo(() => runOptions(preferences, chatHarness), [preferences, chatHarness]);
  const { onResumeResearch } = props;
  const resumeResearchRef = useRef(onResumeResearch);
  resumeResearchRef.current = onResumeResearch
    ? (task, options) => {
        showSent();
        onResumeResearch(task, options);
      }
    : undefined;
  const runRef = useRef(run);
  runRef.current = run;
  const resumeResearch = useCallback(
    (task: ResearchAction) => resumeResearchRef.current?.(task, runRef.current),
    [],
  );
  // Only Coven Code takes attached files; the host refuses them for the others.
  const onAttach = canAttach(run, chatHarness) ? props.onAttach : undefined;
  // Coven starts Antigravity without permission to run commands (#1127).
  const editsOnly = (chatHarness ?? run.harness) === 'agy';
  const name = familiar?.name ?? 'Coven';
  // A run belongs to the familiar it was sent to, not to whichever is shown.
  const runFamiliarId = props.busy ? props.runFamiliarId || props.familiarId : '';
  const checking = props.busy && Boolean(props.reconciling);
  const runHere = props.busy && runFamiliarId === props.familiarId;
  // Coven is set up and took too long to answer, so nothing needs installing.
  const slow = props.setup === 'check-again';
  // Chat hasn't heard from Coven yet, which is not the same as hearing nothing.
  const connecting = !props.connected && props.loading;
  const emptyThread =
    !reviewing && !props.messages.length && !props.loading && !runHere && !session?.unavailable;
  const runName =
    props.familiars.find((item) => item.id === runFamiliarId)?.name ?? 'Another familiar';
  // Runs that ended elsewhere and have not been looked at; the collapsed
  // familiar tab, the avatar rail's toggle and the window title count them,
  // since the rows that say so are out of sight.
  const pendingRuns = Object.keys(props.finished ?? {}).filter(
    (id) => id !== runFamiliarId && props.familiars.some((item) => item.id === id),
  ).length;
  const composer = composerCopy(props.connected, familiar?.name, props.familiars.length > 0);
  // The host refuses a prompt over 32 KiB; say so before the send, not after.
  const draftBytes = UTF8_ENCODER.encode(props.draft).length;
  const oversize = draftBytes > PROMPT_LIMIT_BYTES;
  // Draft files decoded once per change; the cards preview their text.
  const attachmentFiles = useMemo(
    () =>
      new Map(
        (props.attachments ?? []).map((file) => [
          file.id,
          {
            size: file.bytes.length,
            text: UTF8_DECODER.decode(Uint8Array.from(file.bytes)),
          },
        ]),
      ),
    [props.attachments],
  );
  // The familiar's declared access, write grants first so they stand out.
  const projectAccess = [...(familiar?.projectAccess ?? [])].sort(
    (a, b) =>
      Number(b.access === 'write') - Number(a.access === 'write') || a.name.localeCompare(b.name),
  );
  // A run's end is announced to assistive technology, since the status line
  // that reported it simply disappears. Only the busy-to-idle edge speaks.
  // Each completion remounts the text node, so two identical results still
  // mutate the live region; a bare string would be deduplicated by React.
  const lastRun = props.lastRuns?.[props.familiarId];
  const [announcement, setAnnouncement] = useState({ text: '', n: 0 });
  const previousRun = useRef({ busy: props.busy, id: runFamiliarId, name: runName });
  useEffect(() => {
    const announce = (text: string) => setAnnouncement((prev) => ({ text, n: prev.n + 1 }));
    const previous = previousRun.current;
    previousRun.current = { busy: props.busy, id: runFamiliarId, name: runName };
    if (!previous.busy || props.busy) return;
    if (previous.id === props.familiarId) {
      announce(
        lastRun ? `${previous.name}: ${lastRunText(lastRun)}` : `${previous.name}'s run ended`,
      );
      return;
    }
    // A stopped phone turn leaves an earlier unread reply on the rail.
    // Announce what ended, without consuming or repeating that badge.
    const outcome = props.lastRuns?.[previous.id]?.outcome ?? props.finished?.[previous.id];
    const message = {
      reply: ' replied',
      error: "'s run failed",
      stopped: "'s run stopped",
      unfinished: "'s work is unfinished",
    };
    announce(`${previous.name}${outcome ? message[outcome] : "'s run ended"} in another chat`);
  }, [
    props.busy,
    runFamiliarId,
    runName,
    props.familiarId,
    lastRun,
    props.lastRuns,
    props.finished,
  ]);
  const title = windowTitle(familiar?.name, pendingRuns);
  const onWindowTitle = props.onWindowTitle;
  useEffect(() => {
    onWindowTitle?.(title);
  }, [title, onWindowTitle]);
  // Captions age by the minute; the live run timer lives in an isolated leaf.
  const now = useNow(60_000);
  const updated = formatUpdatedCaption(session?.updatedAt, now);
  const workspace = session?.projectRoot || familiar?.workspace;
  const workspaceLabel = session?.projectRoot ? 'Chat project' : 'Familiar workspace';
  const reviewFiles = props.attachments?.some((file) => file.needsReview);
  // Stopping doesn't turn the field off: the next words may already be on their way.
  const composerDisabled = !props.ready || props.loading || props.attaching || props.readOnly;
  const approval = props.approvals?.find((item) => item.familiarId === props.familiarId);
  // Allow starts a run, so it waits for the same things a message would.
  const allowUnavailable = props.cliArchived
    ? 'This session is archived in Coven.'
    : props.readOnly
      ? 'Restore this archived chat to allow this.'
      : props.busy
        ? 'Allow once is available when the current run ends.'
        : !props.ready || props.loading
          ? 'Allow once is available when this chat has loaded.'
          : '';
  // The same gate as the header's refresh control.
  const refreshBlocked = Boolean(props.busy || props.loading || props.lifecycleBusy);
  const transcriptRef = useRef<HTMLDivElement>(null);
  // Message ids repeat across chats, so a link review is bound to this chat
  // explicitly; when its link is gone, focus returns to the conversation.
  const linkReview = useMemo(
    () => ({
      key: `${props.familiarId}:${props.sessionId}`,
      fallback: () => transcriptRef.current,
    }),
    [props.familiarId, props.sessionId],
  );
  const fileInput = useRef<HTMLInputElement>(null);
  // Files dragged onto the thread attach as if picked. The native host hands
  // drops to the webview (dragDropEnabled is off), so they arrive as File
  // objects and go through the same checks as the picker.
  const canRequestAttachment = Boolean(onAttach) && !props.attaching && !composerDisabled;
  const canDrop = canRequestAttachment && !props.busy;
  const [dragging, setDragging] = useState(false);
  // The element the drag entered last. A counter goes wrong when a reply
  // replaces the element under the pointer: that element's leave never bubbles.
  const dragOver = useRef<EventTarget | null>(null);
  // A drop the thread does not take must never navigate the window to the file.
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    // A drop outside the thread, a cancelled drag or loss of the window
    // can end the gesture without a matching leave for each entered node.
    const clear = () => setDragging(false);
    window.addEventListener('drop', clear, true);
    window.addEventListener('dragend', clear, true);
    window.addEventListener('blur', clear);
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('drop', clear, true);
      window.removeEventListener('dragend', clear, true);
      window.removeEventListener('blur', clear);
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);
  const hasFiles = (event: ReactDragEvent) => event.dataTransfer.types.includes('Files');
  // A modal preview lives inside the thread. Its drops must never reach the draft behind it.
  const modalOpen = () => Boolean(document.querySelector('dialog[open]'));
  const dropProps = {
    onDragEnter: (event: ReactDragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (modalOpen()) return;
      dragOver.current = event.target;
      setDragging(true);
    },
    onDragOver: (event: ReactDragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = canRequestAttachment && !modalOpen() ? 'copy' : 'none';
    },
    onDragLeave: (event: ReactDragEvent) => {
      // Entering the next element comes before leaving the last one, so only
      // leaving the newest one leaves the thread. Some webviews clear
      // DataTransfer.types before dispatching dragleave.
      if (event.target === dragOver.current) setDragging(false);
    },
    onDrop: (event: ReactDragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      if (modalOpen()) return;
      const files = Array.from(event.dataTransfer.files);
      // Let the controller report an active-run rejection instead of swallowing the drop.
      if (canRequestAttachment && files.length) onAttach?.(files);
    },
  };
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const draftNextStep = useCallback(() => {
    const field = composerRef.current;
    field?.focus();
    field?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  // The field turns off while a different saved chat is read, such as after a run,
  // and that drops focus. If the field had it, give it back when the field comes
  // on again, unless focus has already gone somewhere else. Chromium takes focus off
  // a field the moment it's disabled, so this reads focus before that commit.
  const giveFocusBack = useRef(false);
  const fieldHasFocus =
    composerRef.current !== null && document.activeElement === composerRef.current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the field turning off or on counts, not focus moving while it's on.
  useLayoutEffect(() => {
    if (composerDisabled) {
      if (fieldHasFocus) giveFocusBack.current = true;
      return;
    }
    if (!giveFocusBack.current) return;
    giveFocusBack.current = false;
    if (!document.activeElement || document.activeElement === document.body) {
      composerRef.current?.focus();
    }
  }, [composerDisabled]);
  // Start typing anywhere in the shell and the words go to the familiar. The
  // first letter is appended here rather than left to the browser, so it is
  // neither lost to a controlled field nor delivered twice.
  useTypeToCompose((key) => {
    const field = composerRef.current;
    if (composerDisabled || !field) return false;
    // A drawer covers the field, which can't take focus until the drawer closes.
    if (scrim) flushSync(closeDrawers);
    props.onDraft(props.draft + key);
    field.focus();
    // WebKit doesn't bring a focused field into view on its own, and a permission
    // card in a small window can have pushed this one out of sight.
    field.scrollIntoView?.({ block: 'nearest' });
    const end = props.draft.length + key.length;
    field.setSelectionRange(end, end);
    return true;
  });
  const composerAreaRef = useRef<HTMLDivElement>(null);
  const quote = useQuoteSelection({
    transcriptRef,
    composerRef,
    composerAreaRef,
    messages: props.messages,
    familiarId: props.familiarId,
    sessionId: props.sessionId,
    familiarName: name,
    disabled: composerDisabled || !props.onEditDraft,
    promptLimit: PROMPT_LIMIT_BYTES,
    onEditDraft: props.onEditDraft,
  });
  // A chat Coven couldn't load never turns its composer on, so focus stayed on
  // the familiar's button and Orca said only its name (#592): the alert came
  // with the new view and wasn't announced. Focus goes to the alert itself, and
  // a screen reader speaks what has focus. Not to the paragraph inside it: Orca's
  // WebKitGTK script ignores focus on paragraphs (native run 43580193931). On
  // Linux the alert is also named by its paragraph: WebKitGTK gives the alert no
  // text of its own, so Orca said only "notification." (native run 43588758663).
  // Only there: with the name, VoiceOver read the reason three times, where it
  // read it once without (native runs 43769831350 and 43588758663). Other errors
  // keep an unnamed alert, which readers announce once, by its content.
  const errorRef = useRef<HTMLDivElement>(null);
  const errorTextId = useId();
  const unavailableReason = session?.unavailable ? props.error : '';
  const nameAlertForOrca = Boolean(unavailableReason) && inWebKitGtk();
  useEffect(() => {
    if (!composerFocus) return;
    if (composerFocus.id !== props.familiarId) {
      if (composerFocus.from !== props.familiarId) setComposerFocus(null);
      return;
    }
    if (unavailableReason) {
      errorRef.current?.focus();
      setComposerFocus(null);
      return;
    }
    if (composerDisabled) return;
    composerRef.current?.focus();
    setComposerFocus(null);
  }, [composerFocus, props.familiarId, composerDisabled, unavailableReason]);
  // Deleting removes the dialog and the button that opened it, so the keyboard
  // needs somewhere to go: the composer, or the panel when it covers the composer.
  const deleting = useRef('');
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the end of the change counts.
  useEffect(() => {
    if (props.lifecycleBusy || !deleting.current) return;
    const deleted = deleting.current !== props.sessionId;
    deleting.current = '';
    if (!deleted) return;
    if (scrim) inspectorRef.current?.querySelector<HTMLButtonElement>('.fr-tabs button')?.focus();
    else setComposerFocus({ id: props.familiarId, from: props.familiarId, n: 0 });
  }, [props.lifecycleBusy]);
  const mentionCompletion = useMentionCompletion({
    familiars: props.familiars,
    familiarId: props.familiarId,
    value: props.draft,
    onValueChange: props.onDraft,
    textareaRef: composerRef,
    disabled: Boolean(composerDisabled || props.busy),
  });
  const [follower] = useState(() => new EndFollower());
  // Records when ReadingPosition detected an unreported upward scroll before DOM mutation.
  const detachedBeforeCommit = useRef<{ far: boolean } | null>(null);
  const onDetachedBeforeCommit = useCallback((far: boolean) => {
    detachedBeforeCommit.current = { far };
  }, []);
  // Distance from the bottom to hold while older turns load above the reader.
  const keepFromBottom = useRef<{
    distance: number;
    messages: readonly ChatMessage[];
    sawLoading: boolean;
  } | null>(null);
  // Freeze the baseline only when leaving the bottom. Prepending older
  // messages shifts this baseline without adding unread replies.
  const [seenCount, setSeenCount] = useState<number | null>(null);
  // Too far to see the end. Closer than that, there's nothing to jump to.
  const [endFar, setEndFar] = useState(false);
  const showLatest = seenCount !== null && endFar;
  /** Someone who can see the end wants to see what they send. */
  const showSent = () => {
    if (showLatest) return;
    const transcript = transcriptRef.current;
    if (transcript) follower.followFrom(transcript);
    else follower.restart();
    setSeenCount(null);
    setEndFar(false);
  };
  const previousSession = useRef({
    familiar: props.familiarId,
    id: props.sessionId,
    count: props.messages.length,
  });
  const lookAtEnd = (transcript: HTMLElement) => {
    const { following, far } = follower.look(transcript);
    // Messages the effect below hasn't handled yet are still new to the reader.
    const seen = previousSession.current.count;
    setSeenCount((count) => (following ? null : (count ?? seen)));
    setEndFar((shown) => !following && (shown || far));
  };
  // The browser moves the list when it, or what's in it, changes height. Look
  // then too, so that isn't taken for the reader's scrolling later.
  const lookNow = useRef(() => {});
  lookNow.current = () => {
    if (transcriptRef.current) lookAtEnd(transcriptRef.current);
  };
  useEffect(() => {
    const transcript = transcriptRef.current;
    if (!transcript || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => lookNow.current());
    observer.observe(transcript);
    for (const child of transcript.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: live content changes height; letting go of a quotation is no reason to scroll.
  useLayoutEffect(() => {
    if (reviewing) return;
    const previous = previousSession.current;
    const transition = classifySessionTransition(
      { familiarId: previous.familiar, sessionId: previous.id },
      {
        familiarId: props.familiarId,
        sessionId: props.sessionId,
        verifiedParent: props.verifiedParent,
      },
    );
    const transcript = transcriptRef.current;
    if (transition !== 'same-session') {
      keepFromBottom.current = null;
      const detached = detachedBeforeCommit.current;
      detachedBeforeCommit.current = null;
      if (transition === 'navigation') {
        follower.restart();
        setSeenCount(null);
        setEndFar(false);
      } else if (!follower.following) {
        if (detached || props.messages.length < previous.count) {
          // A bounded saved history can drop its oldest rows. Shift the
          // baseline by the same amount, without losing unread arrivals.
          setSeenCount((count) =>
            adjustSeenCountForEviction(count, previous.count, props.messages.length),
          );
        }
        if (detached) {
          const farNow = transcript ? !isNearBottom(readScrollGeometry(transcript)) : false;
          setEndFar((shown) => shown || detached.far || farNow);
        }
      }
    }
    const held = keepFromBottom.current;
    if (held) {
      if (props.loading) {
        held.sawLoading = true;
        previousSession.current = {
          familiar: props.familiarId,
          id: props.sessionId,
          count: props.messages.length,
        };
        return;
      }
      if (held.sawLoading || props.messages !== held.messages) {
        keepFromBottom.current = null;
        if (transcript) {
          follower.moveTo(transcript, transcript.scrollHeight - held.distance);
          const prepended = countPrependedMessages(held.messages, props.messages);
          if (prepended) setSeenCount((count) => (count === null ? null : count + prepended));
        }
        previousSession.current = {
          familiar: props.familiarId,
          id: props.sessionId,
          count: props.messages.length,
        };
        return;
      }
    }
    // Never move the list over scrolling that hasn't been reported yet.
    if (transcript && follower.following) lookAtEnd(transcript);
    // A saved chat replaces the messages, and Chat puts the passage back itself.
    else if (transcript && previous.id !== props.sessionId) follower.record(transcript);
    previousSession.current = {
      familiar: props.familiarId,
      id: props.sessionId,
      count: props.messages.length,
    };
    if (!transcript) return;
    if (follower.following && !quote.holding)
      // With no messages there is no end to follow; what's wrong comes first.
      follower.moveTo(transcript, props.messages.length ? transcript.scrollHeight : 0);
  }, [
    props.messages,
    props.sessionId,
    props.familiarId,
    props.verifiedParent,
    props.busy,
    props.loading,
    props.error,
    reviewing,
  ]);
  useEffect(() => {
    if (!visit) return;
    const node = transcriptRef.current?.querySelector<HTMLElement>(
      `[data-block-id="${visit.first}"]`,
    );
    if (!node) return;
    node.tabIndex = -1;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: 'center' });
    node.classList.add('recall-target');
    const timer = setTimeout(() => node.classList.remove('recall-target'), 2400);
    return () => {
      clearTimeout(timer);
      node.classList.remove('recall-target');
    };
  }, [visit]);
  const unseen = seenCount !== null ? Math.max(0, props.messages.length - seenCount) : 0;
  const lastMessage = props.messages[props.messages.length - 1];
  const counts = useMemo(
    () =>
      inspector && tab === 'activity' ? activityCounts(props.messages) : EMPTY_ACTIVITY_COUNTS,
    [inspector, tab, props.messages],
  );
  const { pending: pendingTools, status: runningTool } = useMemo(
    () => liveTools(props.messages, runHere && !checking),
    [props.messages, runHere, checking],
  );
  // Consecutive tool rows render as one activity list; the transcript is
  // otherwise one element per message. Derived per transcript, not per
  // keystroke.
  const { blocks, hasResearchActions } = useMemo(() => {
    let hasResearchActions = false;
    const built: TranscriptBlockData[] = [];
    for (const message of reviewing && visit ? visit.messages : props.messages) {
      const last = built[built.length - 1];
      if (message.tool) {
        const row: ToolRow = {
          id: message.id,
          name: message.tool.name,
          args: message.tool.args,
          raw: message.tool.raw,
          result: message.tool.result,
          isError: message.tool.isError,
          running: (!reviewing && pendingTools.has(message)) || undefined,
        };
        if (last?.kind === 'tools') last.rows.push(row);
        else built.push({ kind: 'tools', id: message.id, rows: [row] });
      } else {
        if (message.researchActions?.length) hasResearchActions = true;
        built.push({ kind: 'message', message });
      }
    }
    return { blocks: built, hasResearchActions };
  }, [props.messages, pendingTools, reviewing, visit]);
  // Find in the conversation. Matches are marked on the page element itself,
  // so stepping through them does not re-render the memoised history.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [selectedHit, setSelectedHit] = useState<string>();
  // Counts deliberate steps, so Enter brings back a lone match the reader scrolled away from.
  const [findStep, setFindStep] = useState(0);
  const findRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(
    () => (findOpen && findQuery ? findMatches(blocks, findQuery) : EMPTY_FIND_MATCHES),
    [findOpen, blocks, findQuery],
  );
  const findAt = useMemo(
    () =>
      Math.max(
        0,
        matches.findIndex((hit) => hit.id === selectedHit),
      ),
    [matches, selectedHit],
  );
  const activeMatch = matches[findAt];
  // Remember even the automatic first choice if older history arrives.
  const hitId = activeMatch?.id;
  useEffect(() => {
    if (findOpen && hitId !== selectedHit) setSelectedHit(hitId);
  }, [findOpen, hitId, selectedHit]);
  // Only an archived chat has the Restore row in its header.
  const hasLifecycle = Boolean(session && props.onLifecycle && props.selectedArchived);
  const openFind = useCallback(() => {
    // The find bar is part of the chat, so a drawer covering it closes first.
    if (drawers) setDrawerOpen(false);
    if (inspectorOverlay) setInspector(false);
    setFindOpen(true);
    requestAnimationFrame(() => {
      findRef.current?.focus();
      findRef.current?.select();
    });
  }, [drawers, inspectorOverlay]);
  useFindShortcut(openFind);
  function closeFind() {
    setFindOpen(false);
    transcriptRef.current?.focus();
  }
  // Escape closes what's open before it touches the run: a drawer takes it first,
  // then the find bar, wherever focus is. Only then does it stop a run, and only
  // this chat's: a run in another chat stays with its own Stop control.
  const revealed = !drawers && !sidebar && peek;
  useWindowEscape(findOpen && !scrim && !revealed, closeFind);
  function stopRun() {
    // The Stop control goes away with the run, so its focus goes to the field at once.
    // WebKit never focuses a clicked button: there, focus is on nothing.
    const active = document.activeElement;
    const field = composerRef.current;
    if (
      !active ||
      active === document.body ||
      field?.closest('[data-slot="composer"]')?.contains(active)
    )
      field?.focus();
    props.onCancel();
  }
  useWindowEscape(
    runHere && !checking && !props.cancelling && !scrim && !findOpen && !revealed,
    stopRun,
  );
  // A list that hover laid over the chat can be put away without moving the mouse.
  useWindowEscape(revealed && !scrim, () => {
    dismissed.current = true;
    endPeek();
  });
  function stepFind(direction: 1 | -1) {
    if (!matches.length) return;
    setFindStep((step) => step + 1);
    setSelectedHit(matches[(findAt + direction + matches.length) % matches.length]?.id);
  }
  const hitGroup = activeMatch?.group;
  /** The hit last brought into view, and the element that carried it. */
  const shownHit = useRef<{ id: string; step: number; element: HTMLElement } | null>(null);
  /** The hit's place counted from the end while earlier turns load: they renumber every row. */
  const findFromEnd = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new blocks can replace the marked row.
  useEffect(() => {
    const transcript = transcriptRef.current;
    if (findFromEnd.current) {
      if (props.loading) return;
      const kept = matches[matches.length - findFromEnd.current]?.id;
      findFromEnd.current = 0;
      if (kept !== undefined && shownHit.current) shownHit.current.id = kept;
      if (kept !== undefined && kept !== hitId) {
        setSelectedHit(kept);
        return;
      }
    }
    if (!transcript || hitId === undefined || hitGroup === undefined) {
      shownHit.current = null;
      return;
    }
    // The call's own row, or its entry when the row is folded out of view.
    const element =
      transcript.querySelector<HTMLElement>(`[data-find-id="${CSS.escape(hitId)}"]`) ??
      transcript.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(hitGroup)}"]`);
    if (!element) return;
    const shown = shownHit.current;
    const scroll = shown?.id !== hitId || shown.step !== findStep;
    const replaced = shown?.element !== element;
    shownHit.current = { id: hitId, step: findStep, element };
    element.dataset.findHit = 'true';
    let frame = 0;
    // A row inside a folded tool group unfolds first, then scrolls once shown.
    // New text alone neither unfolds a group the reader folded nor scrolls.
    if ((scroll || replaced) && element.closest('[hidden]')) {
      element.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
      if (scroll)
        frame = requestAnimationFrame(() => element.scrollIntoView?.({ block: 'center' }));
    } else if (scroll) element.scrollIntoView?.({ block: 'center' });
    return () => {
      cancelAnimationFrame(frame);
      delete element.dataset.findHit;
    };
  }, [hitId, hitGroup, findStep, blocks, props.loading]);
  // A different chat starts without a find in progress.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the session id is the trigger.
  useEffect(() => {
    setFindOpen(false);
    setFindQuery('');
    setSelectedHit(undefined);
  }, [props.sessionId, props.familiarId]);
  // Streaming prose is its own sign of life; the live row covers every other
  // moment of a run, from the send until the first token or tool.
  const showLiveRow =
    runHere && !checking && !(lastMessage?.role === 'assistant' && lastMessage.text);
  // Keep the first matching head, as for selection. Typing only changes the
  // draft preview, never the roster's order or the timestamps used to sort it.
  const { heads, listed } = useMemo(() => {
    const heads = new Map<string, ChatLayoutProps['sessions'][number]>();
    for (const head of props.sessions) {
      if (head.familiarId !== undefined && !heads.has(head.familiarId)) {
        heads.set(head.familiarId, head);
      }
    }
    const listed = props.familiars
      .filter((item) => Boolean(heads.get(item.id)?.archived) === Boolean(props.archivedFilter))
      .map((item) => ({ item, time: activityTime(heads.get(item.id)?.updatedAt) }))
      .sort((a, b) => b.time - a.time)
      .map(({ item }) => item);
    return { heads, listed };
  }, [props.sessions, props.familiars, props.archivedFilter]);
  const agents = useMemo(
    () => listed.filter((item) => matchesFamiliar(item, query)),
    [listed, query],
  );
  const listRef = useRef<HTMLUListElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollEdges(scrollRef, agents.length);
  // While a search is typed the list belongs to its first match, at the top.
  useCurrentInView(scrollRef, agents.length && !query ? props.familiarId : '');
  const rowIdPrefix = useId();
  // Cmd/Ctrl+[ and ] walk the list as it is shown: same filter, same order.
  useStepShortcut((direction) => {
    if (props.lifecycleBusy || !agents.length) return;
    const at = agents.findIndex((item) => item.id === props.familiarId);
    const next = at < 0 ? (direction > 0 ? 0 : agents.length - 1) : at + direction;
    const target = agents[next];
    if (target) showFamiliar(target.id);
  });
  function rowButtons() {
    return Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('button.coven-agent-row') ?? [],
    );
  }
  function moveRowFocus(event: ReactKeyboardEvent, from: number) {
    const rows = rowButtons();
    if (!rows.length) return;
    let next: number;
    if (event.key === 'ArrowDown') next = Math.min(from + 1, rows.length - 1);
    else if (event.key === 'ArrowUp') next = Math.max(from - 1, 0);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
    else return;
    event.preventDefault();
    rows[next]?.focus();
  }
  // Event handlers use the latest committed selection and drawer state
  // without changing the props of every row on each keystroke.
  const rowActions = useRef<RowActions>({ chooseFamiliar, moveRowFocus });
  useLayoutEffect(() => {
    rowActions.current = { chooseFamiliar, moveRowFocus };
  });
  // A turn's error follows that turn. One about loading history belongs at the top,
  // by the control that asked for it.
  const historyError = Boolean(props.onReloadChat);
  const errorCard = props.error ? (
    <div
      className="coven-error"
      data-stopped={props.stopped || undefined}
      role="alert"
      ref={errorRef}
      tabIndex={unavailableReason ? -1 : undefined}
      aria-labelledby={nameAlertForOrca ? errorTextId : undefined}
    >
      <Icon name={props.stopped ? 'stop-circle' : 'warning-circle-fill'} size={16} />
      <ErrorText id={errorTextId} text={props.error} />
      {props.onReloadChat && !props.loading ? (
        <FamButton size="sm" className="coven-error-retry" onClick={props.onReloadChat}>
          Reload chat
        </FamButton>
      ) : null}
      {props.stopped ? null : (
        <CopyButton className="coven-error-copy" text={props.error} label="Copy error" />
      )}
      {props.onRetry && !composerDisabled && (props.draft.trim() || props.attachments?.length) ? (
        <FamButton
          size="sm"
          className="coven-error-retry"
          onClick={() => {
            showSent();
            props.onRetry?.(run);
          }}
        >
          Try again
        </FamButton>
      ) : null}
      {props.onDismissError ? (
        <FamIconButton size="sm" icon="x" label="Dismiss error" onClick={props.onDismissError} />
      ) : null}
    </div>
  ) : null;
  return (
    <ShellProviders shell={shellRef} preferences={preferences}>
      <div
        ref={shellRef}
        className="fr-shell coven-chat"
        data-tier={tier}
        data-sidebar={sidebar ? 'open' : 'closed'}
        data-inspector={inspector ? 'open' : 'closed'}
        data-resizing={previewWidth === null ? undefined : 'inspector'}
        style={
          {
            '--coven-text-scale': TEXT_SCALE[preferences.textSize],
            // Pinned, the revealed names take their own track and push the panels over.
            '--coven-sidebar-w': drawers
              ? 'var(--coven-rail-tab-w)'
              : sidebar
                ? 'var(--coven-reveal-w)'
                : 'var(--coven-avatar-rail-w)',
            // Closed, or a drawer, the panel keeps no track of its own off the compact tier.
            '--coven-inspector-w': resizable
              ? `${inspectorWidth}px`
              : drawers
                ? 'var(--coven-rail-tab-w)'
                : '0px',
            '--coven-inspector-open-w': `${inspectorWidth}px`,
          } as CSSProperties
        }
      >
        {scrim ? (
          <RowButton className="coven-scrim" aria-label="Close panels" onClick={closeDrawers} />
        ) : null}
        {drawers ? (
          <RowButton
            className="coven-rail-tab coven-rail-tab--left"
            // While the scrim is up it owns the surface; a reserved tab sitting
            // over it would swallow the dismiss click.
            hidden={sidebar || scrim}
            aria-label={
              pendingRuns
                ? `Show familiars (${pendingRuns} finished ${pendingRuns === 1 ? 'run' : 'runs'})`
                : 'Show familiars'
            }
            aria-controls="coven-familiars-sidebar"
            aria-expanded={false}
            aria-keyshortcuts={LEFT_RAIL_SHORTCUT}
            title={LEFT_RAIL_HINT}
            data-opens="sidebar"
            onClick={openSidebar}
          >
            {pendingRuns ? (
              <span className="coven-rail-tab-badge" aria-hidden="true">
                {pendingRuns}
              </span>
            ) : null}
            <span className="coven-rail-tab-label">Familiars</span>
            <span className="coven-rail-tab-cue" aria-hidden="true">
              <Icon name="caret-right" size={14} />
            </span>
          </RowButton>
        ) : null}
        {/* Rendered only in compact windows, like the left tab: a merely
            hidden tab lingered in the macOS accessibility tree after the
            window widened (#828). */}
        {drawers ? (
          <RowButton
            className="coven-rail-tab coven-rail-tab--right"
            hidden={inspector || scrim}
            aria-label="Show inspector"
            aria-controls="coven-familiar-inspector"
            aria-expanded={false}
            aria-keyshortcuts={RIGHT_RAIL_SHORTCUT}
            title={RIGHT_RAIL_HINT}
            data-opens="inspector"
            onClick={openInspector}
          >
            <span className="coven-rail-tab-label">{familiar?.name || 'Details'}</span>
            <span className="coven-rail-tab-cue" aria-hidden="true">
              <Icon name="caret-left" size={14} />
            </span>
          </RowButton>
        ) : null}
        <aside
          ref={sidebarRef}
          id="coven-familiars-sidebar"
          className="fr-sidebar"
          aria-label="Familiars sidebar"
          aria-hidden={(drawers && !sidebar) || undefined}
          inert={drawers && !sidebar}
          data-peek={(!drawers && peek) || undefined}
          data-filtered={Boolean(query.trim()) || undefined}
          onPointerEnter={(event) => {
            // A held button is a drag that began elsewhere, such as selecting
            // text in the chat: the list stays out of its way.
            if (drawers || event.pointerType !== 'mouse' || event.buttons) return;
            armPeek();
          }}
          onPointerMove={(event) => {
            // After a choice folds it, resting on the avatars again reveals it.
            if (drawers || event.pointerType !== 'mouse' || peek || peekTimer.current) return;
            if (event.buttons || dismissed.current) return;
            const press = pressPoint.current;
            if (
              press &&
              Math.hypot(event.clientX - press.x, event.clientY - press.y) < PEEK_MOVE_PX
            ) {
              return;
            }
            pressPoint.current = null;
            armPeek();
          }}
          onPointerDown={(event) => {
            // A press inside the list holds it open at once. Otherwise a click
            // into a list that keyboard focus revealed would move focus off it,
            // fold it before the release, and land on the chat beneath.
            if (drawers || event.pointerType !== 'mouse') return;
            clearTimeout(peekTimer.current);
            peekTimer.current = undefined;
            pressPoint.current = { x: event.clientX, y: event.clientY };
            dismissed.current = false;
            setPeek(true);
          }}
          onPointerLeave={() => {
            pressPoint.current = null;
            dismissed.current = false;
            endPeek();
          }}
        >
          <div className="fr-sidebar-inner">
            <div className="coven-sidebar-heading">
              {drawers ? (
                <RowButton
                  className="fr-rail-toggle"
                  aria-label="Hide familiars"
                  aria-keyshortcuts={LEFT_RAIL_SHORTCUT}
                  title={LEFT_RAIL_HINT}
                  onClick={() => setSidebar(false)}
                >
                  <span className="fr-rail-toggle-label">Familiars</span>
                  <Icon name="sidebar-simple" size={15} />
                </RowButton>
              ) : (
                // Off the compact tier the list folds to its avatars and its
                // names reveal on hover or focus; this pins them open, pushing
                // the panels over instead of covering them.
                <RowButton
                  className="fr-rail-toggle coven-rail-pin"
                  aria-label={
                    (sidebar ? 'Unpin familiars' : 'Pin familiars') +
                    (pendingRuns
                      ? ` (${pendingRuns} finished ${pendingRuns === 1 ? 'run' : 'runs'})`
                      : '')
                  }
                  aria-pressed={sidebar}
                  aria-keyshortcuts={LEFT_RAIL_SHORTCUT}
                  title={LEFT_RAIL_HINT}
                  data-opens="sidebar"
                  onClick={() => setSidebar(!sidebar)}
                >
                  <span className="coven-rail-pin-icon">
                    <Icon name="sidebar-simple" size={17} />
                    {pendingRuns ? (
                      <span className="coven-rail-pin-dot" aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className="fr-rail-toggle-label">Familiars</span>
                  <span className="coven-rail-pin-state" aria-hidden="true">
                    <Icon name="push-pin" size={14} />
                  </span>
                </RowButton>
              )}
              <FamIconButton
                icon="sliders-horizontal"
                size="sm"
                label={updateOffered ? 'Settings, update available' : 'Settings'}
                title={SETTINGS_HINT}
                aria-keyshortcuts={SETTINGS_SHORTCUT}
                aria-haspopup="dialog"
                className={
                  updateOffered
                    ? 'coven-sidebar-settings coven-sidebar-settings--update'
                    : 'coven-sidebar-settings'
                }
                onClick={(event) =>
                  openSettings(updateOffered ? 'about' : 'general', event.currentTarget)
                }
              />
            </div>
            <SearchField
              className="coven-agent-search"
              ref={searchRef}
              aria-label="Search familiars"
              aria-keyshortcuts={SEARCH_SHORTCUT}
              title={SEARCH_HINT}
              placeholder="Search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  rowButtons()[0]?.focus();
                } else if (event.key === 'Enter') {
                  const first = agents[0];
                  if (!first || props.lifecycleBusy) return;
                  event.preventDefault();
                  chooseFamiliar(first.id);
                } else if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  setQuery('');
                }
              }}
              trailing={
                query ? (
                  <FamIconButton
                    icon="x"
                    size="xs"
                    label="Clear familiar search"
                    onClick={() => {
                      setQuery('');
                      searchRef.current?.focus();
                    }}
                  />
                ) : null
              }
            />
            <output
              className={query && agents.length ? 'coven-search-results' : 'coven-sr-only'}
              aria-label="Familiar search results"
              aria-live="polite"
              aria-atomic="true"
            >
              {query ? `${agents.length} ${agents.length === 1 ? 'familiar' : 'familiars'}` : ''}
            </output>
            <div className="fr-conv-scroll" ref={scrollRef}>
              {agents.length ? (
                // WebKit drops the list role from a list drawn without bullets.
                // biome-ignore lint/a11y/useSemanticElements: it is a ul already; the role is for WebKit.
                // biome-ignore lint/a11y/noRedundantRoles: only redundant outside WebKit.
                <ul role="list" className="fr-conv-list" aria-label="Familiars" ref={listRef}>
                  {agents.map((item, index) => {
                    const live = props.busy && item.id === runFamiliarId;
                    const thread = heads.get(item.id);
                    const done = live ? undefined : props.finished?.[item.id];
                    const asks =
                      !live && Boolean(props.approvals?.some((a) => a.familiarId === item.id));
                    return (
                      <FamiliarRow
                        key={item.id}
                        item={item}
                        index={index}
                        thread={thread}
                        live={live}
                        checking={live && checking}
                        cancelling={live && props.cancelling}
                        draft={props.drafts?.[item.id]?.trim() ?? ''}
                        done={done}
                        asks={asks}
                        rowIdPrefix={rowIdPrefix}
                        selected={item.id === props.familiarId}
                        disabled={props.lifecycleBusy}
                        now={!live && !asks && !done && thread?.updatedAt ? now : 0}
                        actions={rowActions}
                      />
                    );
                  })}
                </ul>
              ) : null}
              {!agents.length ? (
                <div className="fr-sidebar-empty">
                  <span className="fr-empty-glyph">
                    <Icon name="chats-circle" size={16} />
                  </span>
                  <span className="fr-empty-text">
                    {connecting
                      ? 'Looking for your familiars…'
                      : !props.connected
                        ? 'Connect to your local Coven CLI to see your familiars.'
                        : query
                          ? 'No matching familiars.'
                          : props.archivedFilter
                            ? 'No archived familiars.'
                            : 'No active familiars. Create one in Coven, then choose Check for familiars.'}
                  </span>
                  {query ? (
                    <FamButton size="sm" onClick={() => setQuery('')}>
                      Clear search
                    </FamButton>
                  ) : !props.archivedFilter && (props.connected || !props.setup) ? (
                    // The copy says to refresh; the control to do it is right here.
                    <FamButton size="sm" disabled={refreshBlocked} onClick={props.onRefresh}>
                      {props.connected ? 'Check for familiars' : 'Check again'}
                    </FamButton>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </aside>
        {/* Outside the chat, so a run is still announced while a drawer makes the chat inert. */}
        <output className="coven-sr-only" aria-live="polite" aria-label="Run announcements">
          {announcement.n ? <span key={announcement.n}>{announcement.text}</span> : null}
        </output>
        <main
          ref={threadRef}
          className="fr-thread"
          {...dropProps}
          data-dragging={dragging || undefined}
          data-has-lifecycle={hasLifecycle || undefined}
          // A drawer covers the chat: its controls leave the Tab order until it closes.
          inert={scrim}
        >
          {dragging ? (
            <div className="coven-drop-zone" aria-hidden="true">
              <span>
                {canDrop
                  ? 'Drop text or code files to attach them'
                  : 'Files can be attached once the composer is ready'}
              </span>
            </div>
          ) : null}
          <header className="fr-thread-header" data-has-lifecycle={hasLifecycle || undefined}>
            <div className="fr-thread-header-lead">
              {!drawers && !inspector ? (
                <FamIconButton
                  icon="identification-card"
                  label="Show inspector"
                  title={RIGHT_RAIL_HINT}
                  aria-keyshortcuts={RIGHT_RAIL_SHORTCUT}
                  aria-controls="coven-familiar-inspector"
                  aria-expanded={false}
                  data-opens="inspector"
                  className="coven-details-toggle"
                  onClick={openInspector}
                />
              ) : null}
              {familiar ? (
                <FamiliarAvatar
                  name={name}
                  emblemUrl={familiar.emblemUrl}
                  avatarUrl={familiar.avatarUrl}
                  size={24}
                />
              ) : null}
              <RowButton
                className="fr-thread-title coven-familiar-card-trigger"
                disabled={!familiar}
                onClick={showFamiliarCard}
                aria-label={familiar ? `Open ${name}'s familiar card` : 'No familiar selected'}
              >
                {familiar ? name : 'No familiar selected'}
              </RowButton>
              {familiar && updated ? (
                <time
                  className="fr-thread-familiar coven-thread-updated"
                  dateTime={session?.updatedAt}
                  title={formatAbsoluteTime(session?.updatedAt)}
                >
                  {updated}
                </time>
              ) : null}
            </div>
            {session && props.onLifecycle && (
              <ChatLifecycleControls
                key={session.id}
                id={session.id}
                title={session.title}
                archived={Boolean(props.selectedArchived)}
                cliArchived={Boolean(props.cliArchived)}
                disabled={
                  props.busy ||
                  props.loading ||
                  Boolean(props.attaching) ||
                  Boolean(props.lifecycleBusy) ||
                  Boolean(props.lifecycleLocked)
                }
                pending={Boolean(props.lifecycleBusy)}
                error={props.error}
                onChange={props.onLifecycle}
              />
            )}
            {/* With the list in place its own Settings control is on screen; one is enough. */}
            {!sidebar && (
              <div className="fr-thread-header-actions">
                <FamIconButton
                  icon="sliders-horizontal"
                  label="Open settings"
                  title={SETTINGS_HINT}
                  aria-keyshortcuts={SETTINGS_SHORTCUT}
                  aria-haspopup="dialog"
                  onClick={(event) => openSettings('general', event.currentTarget)}
                />
              </div>
            )}
          </header>
          {/* Optional panels share one grid row, so opening them can never push
            the transcript or the composer out of their tracks. */}
          <div className="coven-thread-panels">
            {findOpen ? (
              <search className="coven-find" aria-label="Find in conversation">
                <SearchField
                  ref={findRef}
                  aria-label="Find in conversation"
                  placeholder="Find in conversation"
                  value={findQuery}
                  onChange={(event) => {
                    setFindQuery(event.target.value);
                    setSelectedHit(undefined);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) {
                      if (event.key === 'Escape') event.stopPropagation();
                      return;
                    }
                    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey)
                      return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      stepFind(event.shiftKey ? -1 : 1);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      closeFind();
                    }
                  }}
                  trailing={
                    <>
                      <output className="coven-find-count" aria-live="polite">
                        {!findQuery.trim()
                          ? ''
                          : matches.length
                            ? `${findAt + 1} of ${matches.length}`
                            : 'No matches'}
                      </output>
                      <FamIconButton
                        icon="caret-up"
                        size="xs"
                        label="Previous match"
                        disabled={!matches.length}
                        onClick={() => stepFind(-1)}
                      />
                      <FamIconButton
                        icon="caret-down"
                        size="xs"
                        label="Next match"
                        disabled={!matches.length}
                        onClick={() => stepFind(1)}
                      />
                      <FamIconButton icon="x" size="xs" label="Close find" onClick={closeFind} />
                    </>
                  }
                />
              </search>
            ) : null}
          </div>
          <div
            className="fr-transcript"
            ref={transcriptRef}
            role="log"
            aria-label="Messages"
            aria-busy={props.loading}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: The transcript scrolls; the keyboard needs a way in.
            tabIndex={0}
            // Chat keeps the list at its end. Chromium would also move it back there
            // after a resize, and that looks like the reader scrolling.
            style={seenCount === null ? { overflowAnchor: 'none' } : undefined}
            onScroll={() => lookNow.current()}
          >
            <div className="fr-column">
              {reviewing && visit && (
                <div className="recall-nav">
                  <span>Reading {dayLabel(visit.day)}</span>
                  {visits.length > 1 && (
                    <FamButton size="sm" onClick={() => setVisits((v) => v.slice(0, -1))}>
                      Back
                    </FamButton>
                  )}
                  <FamButton
                    size="sm"
                    onClick={() => {
                      setTab('recall');
                      openInspector();
                      setResultFocus((n) => n + 1);
                    }}
                  >
                    Results
                  </FamButton>
                  <FamButton
                    size="sm"
                    onClick={() => {
                      follower.restart();
                      setVisits([]);
                      setSeenCount(null);
                      setEndFar(false);
                      transcriptRef.current?.focus();
                    }}
                  >
                    Latest
                  </FamButton>
                </div>
              )}
              {/* Only when Coven is what's missing. A connected Coven with no familiar
                chosen, or an archived chat, needs no setup. */}
              {props.status &&
              !props.ready &&
              !props.connected &&
              !props.loading &&
              // The card in an empty chat says all there is to say about a slow Coven.
              !(slow && emptyThread) ? (
                <Disclosure
                  key={props.setup ?? 'unknown'}
                  label={slow ? "Coven didn't answer" : 'Coven setup required'}
                  // The setup card below says the same in plainer words; keep the raw text folded.
                  defaultOpen={!props.setup || slow}
                  className="coven-connection"
                >
                  <div className="coven-status-row">
                    <output className="coven-status">{props.status}</output>
                    <CopyButton
                      className="coven-status-copy"
                      text={props.status}
                      label="Copy setup details"
                    />
                  </div>
                </Disclosure>
              ) : null}
              {!reviewing && props.partialHistory ? (
                <div className="coven-notice coven-history-notice" role="note">
                  {props.loading || props.busy ? (
                    <span>Only the most recent part of this chat is shown here.</span>
                  ) : props.onLoadEarlier ? (
                    <>
                      <span>Only the most recent part of this chat is shown here.</span>
                      <FamButton
                        size="sm"
                        onClick={() => {
                          // Older turns arrive above the reader; keep them where they are.
                          const transcript = transcriptRef.current;
                          if (transcript)
                            keepFromBottom.current = {
                              distance: transcript.scrollHeight - transcript.scrollTop,
                              messages: props.messages,
                              sawLoading: false,
                            };
                          if (matches.length) findFromEnd.current = matches.length - findAt;
                          props.onLoadEarlier?.();
                        }}
                      >
                        Load earlier turns
                      </FamButton>
                    </>
                  ) : (
                    <span>
                      Only the most recent part of this chat is shown here. Use the Coven CLI to
                      read the full history.
                    </span>
                  )}
                </div>
              ) : null}
              {props.loading ? (
                <div className="coven-loading">
                  <ThinkingIndicator label="Loading conversation" />
                  {props.messages.length ? null : (
                    <>
                      <Skeleton lines={1} className="coven-loading-sent" />
                      <Skeleton lines={3} />
                    </>
                  )}
                </div>
              ) : null}
              {historyError ? errorCard : null}
              <ReadingPosition
                transcript={transcriptRef}
                follower={follower}
                reviewing={reviewing}
                onDetachedBeforeCommit={onDetachedBeforeCommit}
                familiarId={props.familiarId}
                sessionId={props.sessionId}
                verifiedParent={props.verifiedParent}
                messages={props.messages}
              />
              <LinkReviewContext.Provider value={linkReview}>
                <LinkReviewScope>
                  <TranscriptBlocks
                    onReadAttachment={props.onReadAttachment}
                    blocks={blocks}
                    name={name}
                    emblemUrl={familiar?.emblemUrl}
                    avatarUrl={familiar?.avatarUrl}
                    withCard={Boolean(familiar)}
                    cardOpen={inspector && tab === 'overview'}
                    onShowCard={onShowCard}
                    onDraftNextStep={composerDisabled ? undefined : draftNextStep}
                    onResumeResearch={
                      hasResearchActions &&
                      props.ready &&
                      !props.busy &&
                      !props.loading &&
                      onResumeResearch
                        ? resumeResearch
                        : undefined
                    }
                    onOpenFamiliar={onOpenFamiliar}
                  />
                </LinkReviewScope>
              </LinkReviewContext.Provider>
              {historyError ? null : errorCard}
              {props.budget?.unfinished ? (
                <div className="coven-notice coven-history-notice" aria-live="polite">
                  <p>
                    Unfinished: model-round allowance exhausted ({props.budget.consumed}/
                    {props.budget.limit}). Partial output is retained.
                  </p>
                  {props.onContinue && !props.busy && !props.loading ? (
                    <FamButton
                      size="sm"
                      onClick={() => {
                        showSent();
                        props.onContinue?.(run);
                      }}
                    >
                      Continue saved work
                    </FamButton>
                  ) : (
                    <span>
                      {props.busy
                        ? 'Waiting for runtime settlement.'
                        : 'Saved continuation is unavailable.'}
                    </span>
                  )}
                </div>
              ) : null}
              {!reviewing && showLiveRow ? (
                <LiveRowIndicator
                  name={name}
                  emblemUrl={familiar?.emblemUrl}
                  avatarUrl={familiar?.avatarUrl}
                  cancelling={props.cancelling}
                  runningTool={runningTool}
                  runStartedAt={props.runStartedAt}
                />
              ) : null}
              {/* A chat Coven couldn't load isn't a new one: its error says what
                happened, and "the start of your conversation" would contradict it. */}
              {emptyThread ? (
                <div className="fr-thread-empty">
                  {familiar ? (
                    <FamiliarAvatar
                      name={name}
                      emblemUrl={familiar.emblemUrl}
                      avatarUrl={familiar.avatarUrl}
                      size={56}
                    />
                  ) : null}
                  <span className="fr-thread-empty-title">
                    {familiar
                      ? `Chat with ${name}`
                      : !props.connected
                        ? 'Coven isn’t connected'
                        : props.familiars.length
                          ? 'No familiar selected'
                          : 'No familiars yet'}
                  </span>
                  {familiar?.description ? (
                    <span className="coven-thread-empty-purpose" title={familiar.description}>
                      {familiar.description}
                    </span>
                  ) : null}
                  <span className="fr-empty-text">
                    {emptyThreadText(props.connected, familiar?.name, props.familiars.length > 0)}
                  </span>
                  {!props.connected && props.setup ? <SetupStep step={props.setup} /> : null}
                  {!props.connected || !props.familiars.length ? (
                    <FamButton
                      size="sm"
                      variant="primary"
                      disabled={refreshBlocked}
                      onClick={props.onRefresh}
                    >
                      {props.connected ? 'Check for familiars' : 'Check again'}
                    </FamButton>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div className="fr-composer-wrap">
            <div className="fr-composer-inner" ref={composerAreaRef}>
              {/* The mention list opens over the same spot. */}
              {!reviewing && showLatest && !mentionCompletion.suggestions && (
                <FamButton
                  size="sm"
                  className="coven-jump-latest"
                  onClick={() => {
                    const transcript = transcriptRef.current;
                    follower.restart();
                    if (transcript) {
                      follower.moveTo(transcript, transcript.scrollHeight);
                      transcript.focus({ preventScroll: true });
                    }
                    setSeenCount(null);
                    setEndFar(false);
                  }}
                >
                  Jump to latest
                  {unseen ? (
                    <span className="coven-jump-count">
                      {unseen} new {unseen === 1 ? 'message' : 'messages'}
                    </span>
                  ) : null}
                </FamButton>
              )}
              {quote.action}
              {approval ? (
                <ApprovalCard
                  approval={approval}
                  name={name}
                  answering={Boolean(props.answeringApproval)}
                  allowDisabled={allowUnavailable !== ''}
                  allowHint={allowUnavailable || undefined}
                  onAllow={() => props.onAllowApproval?.(approval, run)}
                  onDecline={() => props.onDeclineApproval?.(approval)}
                />
              ) : null}
              {props.busy && (
                <p className="coven-run-status" data-here={runHere || undefined}>
                  <output>
                    {checking
                      ? `Checking ${runName}'s saved chat…`
                      : runStatusText(name, runName, runHere, props.cancelling, runningTool)}
                  </output>
                  {/* Beside the live region, not in it: it would be read out every second. */}
                  {props.runStartedAt && !checking ? (
                    <ElapsedTime startedAt={props.runStartedAt} />
                  ) : null}
                </p>
              )}
              {/* The placeholder says this until there's a draft to cover it. Always
                  rendered during a run, so the words are announced when they appear. */}
              {runHere && (
                <p className="coven-run-note" aria-live="polite">
                  {!checking &&
                  !props.cancelling &&
                  (props.draft.trim() || props.attachments?.length)
                    ? DRAFT_WAITS_NOTE
                    : null}
                </p>
              )}
              {props.readOnly && (
                <p className="coven-composer-note">
                  {props.cliArchived
                    ? 'Coven archived this session. You can read it here or choose another familiar.'
                    : 'This familiar chat is archived. Restore it to continue the conversation.'}
                </p>
              )}
              {props.busy && !checking && composerDisabled && (
                <div className="coven-run-actions">
                  <FamButton
                    size="sm"
                    variant="danger"
                    onClick={props.onCancel}
                    disabled={props.cancelling}
                  >
                    <Icon name="stop-circle" size={14} />
                    Stop run
                  </FamButton>
                </div>
              )}
              {reviewFiles && !props.busy && (
                <div className="coven-file-review">
                  <output>Use the previous files with this draft?</output>
                  <FamButton
                    size="sm"
                    disabled={composerDisabled}
                    onClick={() => {
                      props.onConfirmFiles?.();
                      composerRef.current?.focus();
                    }}
                  >
                    Use files
                  </FamButton>
                </div>
              )}
              {/* Not a disabled fieldset: that would also turn off the details row's
                Settings › Model button, which stays usable while the message can't be
                edited. */}
              <div className="coven-composer-wrap">
                <Composer
                  disabled={composerDisabled}
                  textareaRef={composerRef}
                  textareaProps={mentionCompletion.textareaProps}
                  onKeyDown={(event) => {
                    quote.onComposerKeyDown(event);
                    if (!event.defaultPrevented) mentionCompletion.onKeyDown(event);
                    if (event.key !== 'Escape' || event.defaultPrevented) return;
                    // An open drawer takes Escape before the run does; the run keeps going.
                    if (scrim) event.preventDefault();
                    // So does the find bar, and focus stays in this field.
                    else if (
                      findOpen &&
                      !event.repeat &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      setFindOpen(false);
                    }
                  }}
                  className="coven-compact-composer"
                  minRows={1}
                  attachmentIcon="plus"
                  sendIcon
                  stopOnEscape={runHere && !checking && !props.cancelling}
                  value={props.draft}
                  onValueChange={props.onDraft}
                  label={composer.label}
                  placeholder={
                    checking && !composerDisabled
                      ? 'Draft your next message…'
                      : runHere && !composerDisabled
                        ? RUNNING_PLACEHOLDER
                        : composer.placeholder
                  }
                  onSend={() => {
                    showSent();
                    props.onSend(run);
                  }}
                  {...(oversize
                    ? {
                        warning: {
                          // Exact bytes: a rounded size could read as within the limit.
                          label: `Message is ${draftBytes.toLocaleString('en-US')} bytes; Coven accepts up to ${PROMPT_LIMIT_BYTES.toLocaleString('en-US')}. Shorten it or attach a file.`,
                        },
                      }
                    : {})}
                  running={props.busy && !checking && !composerDisabled}
                  stopping={props.cancelling}
                  sendBlocked={checking ? 'checking' : reviewFiles ? 'files' : undefined}
                  onStop={stopRun}
                  allowAttachmentOnly
                  attachments={(props.attachments ?? []).map((file) => ({
                    id: file.id,
                    name: file.name,
                    meta: formatAttachmentSize(file.bytes.length),
                  }))}
                  renderAttachment={(attachment, remove) => {
                    const file = attachmentFiles.get(attachment.id);
                    return (
                      <AttachmentCard
                        name={attachment.name}
                        size={file?.size ?? 0}
                        text={file?.text}
                        onRemove={remove}
                      />
                    );
                  }}
                  {...(onAttach ? { onAttach: () => fileInput.current?.click() } : {})}
                  attachDisabled={props.busy || Boolean(props.attaching)}
                  {...(!props.busy && props.onRemoveAttachment
                    ? { onRemoveAttachment: props.onRemoveAttachment }
                    : {})}
                  tools={
                    <>
                      <ContextPicker
                        key={`${props.familiarId}:${props.sessionId}`}
                        familiars={props.familiars}
                        familiarId={props.familiarId}
                        value={props.draft}
                        onValueChange={props.onDraft}
                        textareaRef={composerRef}
                        disabled={composerDisabled || props.busy}
                      />
                      {props.onHandOff && familiar ? (
                        <FamButton
                          variant="ghost"
                          size="sm"
                          disabled={composerDisabled || props.busy}
                          onClick={() => setHandoffOpen(true)}
                        >
                          Hand off…
                        </FamButton>
                      ) : null}
                    </>
                  }
                  metaLabel="Chat details"
                  meta={
                    <>
                      {familiar ? (
                        <span
                          className="coven-composer-meta-item coven-composer-meta-familiar"
                          title={
                            editsOnly
                              ? `${name} can change files under your user account without asking for permission, but Antigravity doesn't let it run commands.`
                              : `Messages run with full access: ${name} can change files and run commands under your user account without asking for permission.`
                          }
                        >
                          <span className="coven-composer-meta-avatar" aria-hidden="true">
                            <FamiliarAvatar
                              name={name}
                              emblemUrl={familiar.emblemUrl}
                              avatarUrl={familiar.avatarUrl}
                              size={18}
                            />
                          </span>
                          <span className="coven-composer-meta-text">{name}</span>
                          <span
                            className="coven-composer-meta-access"
                            data-access={editsOnly ? 'edits' : 'full'}
                          >
                            {editsOnly ? " · Can't run commands" : ' · Full access'}
                          </span>
                        </span>
                      ) : null}
                      <span
                        className="coven-composer-meta-item"
                        title={
                          chatHarness
                            ? `This chat runs on ${harnessLabel(chatHarness)}. A chat keeps what it started on.`
                            : `A new chat starts on ${harnessLabel(run.harness)}.`
                        }
                      >
                        <Icon name="terminal-window" size={13} />
                        <span className="coven-sr-only">Runs on </span>
                        <span className="coven-composer-meta-text">
                          {harnessLabel(chatHarness ?? run.harness)}
                        </span>
                      </span>
                      <span
                        className="coven-composer-meta-item"
                        title={
                          run.model
                            ? `Messages ask for ${run.model}.`
                            : "Messages use the engine's default model."
                        }
                      >
                        <Icon name="brain" size={13} />
                        <span className="coven-sr-only">Model: </span>
                        <span className="coven-composer-meta-text">
                          {run.model || 'Engine default'}
                        </span>
                        <FamIconButton
                          icon="caret-down"
                          size="xs"
                          label="Model settings"
                          title="Settings › Model"
                          aria-haspopup="dialog"
                          className="coven-composer-meta-settings"
                          onClick={() => openSettings('model')}
                        />
                      </span>
                      <span className="coven-composer-meta-item coven-composer-meta-workspace">
                        <Icon name="folder-open" size={13} />
                        {workspace ? (
                          <>
                            <span className="coven-sr-only">{`${workspaceLabel}: ${workspace}`}</span>
                            {/* The end of a path says which project this is; the tooltip has it all. */}
                            <span
                              className="coven-composer-context"
                              title={workspace}
                              aria-hidden="true"
                            >
                              <span className="coven-composer-context-label">{workspaceLabel}</span>
                              <bdi
                                className="coven-composer-context-path"
                                data-path={pathEnd(workspace)}
                              />
                            </span>
                          </>
                        ) : (
                          <span className="coven-composer-meta-text">No workspace reported</span>
                        )}
                      </span>
                    </>
                  }
                >
                  {mentionCompletion.suggestions}
                </Composer>
                {onAttach ? (
                  <>
                    <input
                      // A native picker may finish after the thread has changed.
                      key={JSON.stringify([props.familiarId, props.sessionId])}
                      ref={fileInput}
                      type="file"
                      multiple
                      hidden
                      aria-label="Select text attachments"
                      accept={ATTACHMENT_ACCEPT}
                      disabled={composerDisabled || props.busy}
                      onChange={(event) => {
                        onAttach?.(Array.from(event.target.files ?? []));
                        event.target.value = '';
                      }}
                    />
                    {/* The limits matter once a file is in play; until then the
                      line was permanent noise under the composer. */}
                    {props.attaching ? (
                      <p className="coven-attachment-note">Reading files…</p>
                    ) : props.attachments?.length && !reviewFiles ? (
                      <p className="coven-attachment-note">Text/code · 4 files max · 64 KiB each</p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </main>
        <aside
          ref={inspectorRef}
          id="coven-familiar-inspector"
          className="fr-inspector"
          aria-label="Familiar inspector"
          aria-hidden={!inspector || undefined}
          inert={!inspector}
        >
          {resizable ? (
            <InspectorResizer
              width={inspectorWidth}
              room={room}
              // The panel sits left of the chat now, so its edge widens the other way.
              direction={getInspectorDirection}
              onPreview={setPreviewWidth}
              onCommit={(width) => setPreferences({ inspectorWidth: width })}
            />
          ) : null}
          <div className="fr-inspector-inner">
            <RowButton
              className="fr-inspector-head"
              onClick={() => setInspector(false)}
              aria-label="Close inspector"
              aria-keyshortcuts={RIGHT_RAIL_SHORTCUT}
              title={RIGHT_RAIL_HINT}
            >
              {familiar ? (
                <FamiliarAvatar
                  name={name}
                  emblemUrl={familiar.emblemUrl}
                  avatarUrl={familiar.avatarUrl}
                  size={24}
                />
              ) : (
                // .fr-inspector-head is a 3-column grid whose first column is the
                // avatar's. Leaving the element out would shift the name into it.
                <span className="fr-inspector-mark" aria-hidden="true" />
              )}
              <span className="fr-inspector-who">
                {/* The portrait below, and the chat's own header, name the familiar. */}
                <span className="fr-inspector-name">{familiar ? 'Details' : 'Coven CLI'}</span>
                {familiar ? null : <span className="fr-inspector-kind">No familiar selected</span>}
              </span>
              <Icon name="sidebar-simple" size={15} />
            </RowButton>
            <div className="fr-tabs">
              <Segmented
                options={INSPECTOR_TABS}
                value={tab}
                onChange={setTab}
                getLabel={titleCase}
                label="Familiar details"
                variant="tabs"
              />
            </div>
            <section className="fr-inspector-panel" aria-label={titleCase(tab)}>
              {tab === 'recall' &&
                (session && familiar && !session.unavailable ? (
                  <LateRecall
                    key={`${familiar.id}:${session.id}`}
                    familiar={familiar.id}
                    head={session.id}
                    draft={props.draft}
                    archived={!!session.archived}
                    onOpen={(location) => {
                      setVisits((v) => [...v.slice(-4), location]);
                      if (inspectorOverlay) closeDrawers();
                    }}
                    onDraft={(draft) => {
                      props.onDraft(draft);
                      if (inspectorOverlay) closeDrawers();
                    }}
                  />
                ) : (
                  <InspectorEmpty icon="magnifying-glass" title="Recall">
                    Send {name} a message first. Recall searches your chats together.
                  </InspectorEmpty>
                ))}
              {tab === 'overview' ? (
                <div className="fr-stack">
                  {familiar ? (
                    <FamiliarPortrait
                      name={name}
                      emblemUrl={familiar.emblemUrl}
                      avatarUrl={familiar.avatarUrl}
                    >
                      <section
                        className="familiar-portrait-panel"
                        aria-label="Purpose"
                        // biome-ignore lint/a11y/noNoninteractiveTabindex: Focus reveals the purpose and allows keyboard scrolling for longer descriptions.
                        tabIndex={0}
                      >
                        <span
                          className="familiar-portrait-label"
                          aria-hidden={!familiar.role?.trim()}
                        >
                          {familiar.role?.trim() || 'Purpose'}
                        </span>
                        <span>
                          {familiar.description?.trim() || 'No description provided by Coven.'}
                        </span>
                      </section>
                    </FamiliarPortrait>
                  ) : (
                    <InspectorEmpty icon="chats-circle" title="Familiar details">
                      {overviewEmptyText(props.connected, props.familiars.length > 0)}
                    </InspectorEmpty>
                  )}
                  {familiar ? (
                    <div className="fr-card fr-rows">
                      <div className="fr-row">
                        <span className="fr-row-label">Identity</span>
                        <span className="coven-row-path">
                          <code className="fr-row-value coven-row-value--path" title={familiar.id}>
                            <bdi>{familiar.id}</bdi>
                          </code>
                          <CopyButton
                            className="coven-row-copy"
                            text={familiar.id}
                            label="Copy identity"
                          />
                        </span>
                      </div>
                      <div className="fr-row">
                        <span className="fr-row-label">Workspace</span>
                        {familiar.workspace ? (
                          <span className="coven-row-path">
                            <span
                              className="fr-row-value coven-row-value--path"
                              title={familiar.workspace}
                            >
                              <bdi>{familiar.workspace}</bdi>
                            </span>
                            <CopyButton
                              className="coven-row-copy"
                              text={familiar.workspace}
                              label="Copy workspace path"
                            />
                          </span>
                        ) : (
                          <span className="fr-row-value">Not reported</span>
                        )}
                      </div>
                      <div className="fr-row">
                        <span className="fr-row-label">Chat</span>
                        <span className="fr-row-value">
                          {session
                            ? props.cliArchived
                              ? 'Archived in Coven'
                              : session.archived
                                ? 'Archived'
                                : 'Active'
                            : runHere && checking
                              ? 'Checking saved chat'
                              : runHere
                                ? 'Starting'
                                : 'Not started'}
                        </span>
                      </div>
                      <div className="fr-row">
                        <span className="fr-row-label">Runs on</span>
                        <RowButton
                          className="coven-access-summary"
                          aria-haspopup="dialog"
                          title={
                            chatHarness
                              ? `This chat runs on ${harnessLabel(chatHarness)}. A chat keeps what it started on.`
                              : `${name}'s chat will start on ${harnessLabel(run.harness)}.`
                          }
                          onClick={(event) => openSettings('model', event.currentTarget)}
                        >
                          {harnessLabel(chatHarness ?? run.harness)}
                          <Icon name="caret-right" size={12} />
                        </RowButton>
                      </div>
                      <div className="fr-row">
                        <span className="fr-row-label">Last activity</span>
                        {formatAbsoluteTime(session?.updatedAt) ? (
                          <time
                            className="fr-row-value"
                            dateTime={session?.updatedAt}
                            title={formatAbsoluteTime(session?.updatedAt)}
                          >
                            {formatAbsoluteTime(session?.updatedAt)}
                          </time>
                        ) : (
                          <span className="fr-row-value">Not reported</span>
                        )}
                      </div>
                      <div className="fr-row">
                        <span className="fr-row-label">Declared access</span>
                        <RowButton
                          className="coven-access-summary"
                          aria-haspopup="dialog"
                          onClick={(event) => openSettings('access', event.currentTarget)}
                        >
                          {accessSummary(projectAccess, familiar.projectAccessUnavailable)}
                          <Icon name="caret-right" size={12} />
                        </RowButton>
                      </div>
                    </div>
                  ) : null}
                  <div className="coven-overview-actions">
                    {session && props.onLifecycle && (
                      <ChatLifecycleActions
                        key={session.id}
                        id={session.id}
                        title={session.title}
                        archived={Boolean(props.selectedArchived)}
                        disabled={
                          props.busy ||
                          props.loading ||
                          Boolean(props.attaching) ||
                          Boolean(props.lifecycleBusy) ||
                          Boolean(props.lifecycleLocked)
                        }
                        pending={Boolean(props.lifecycleBusy)}
                        error={props.error}
                        onChange={(next) => {
                          deleting.current = next === 'deleted' ? session.id : '';
                          props.onLifecycle?.(next);
                        }}
                      />
                    )}
                    <FamButton
                      size="sm"
                      variant="ghost"
                      leadingIcon="arrow-clockwise"
                      className={props.loading ? 'coven-refreshing' : undefined}
                      onClick={props.onRefresh}
                      disabled={props.busy || props.loading || props.lifecycleBusy}
                    >
                      Refresh local data
                    </FamButton>
                  </div>
                </div>
              ) : null}
              {tab === 'activity' ? (
                <div className="fr-stack">
                  <div className="fr-card fr-rows">
                    <div className="fr-row">
                      <span className="fr-row-label">Run</span>
                      <span className="fr-row-value">
                        {!props.busy
                          ? 'Idle'
                          : checking
                            ? `Checking ${runName}'s saved chat`
                            : !runHere
                              ? `${runName} is responding in another chat`
                              : props.cancelling
                                ? 'Stopping'
                                : runningTool
                                  ? `Running ${runningTool}`
                                  : `${name} is responding`}
                      </span>
                    </div>
                    {lastRun ? (
                      <div className="fr-row">
                        <span className="fr-row-label">Last run</span>
                        <span className="fr-row-value">{lastRunText(lastRun)}</span>
                      </div>
                    ) : null}
                    {props.budget ? (
                      <div className="fr-row">
                        <span className="fr-row-label">Model rounds</span>
                        <span className="fr-row-value">
                          {props.budget.consumed}/{props.budget.limit} · {props.budget.source}
                        </span>
                      </div>
                    ) : props.unbudgeted ? (
                      <div className="fr-row">
                        <span className="fr-row-label">Model rounds</span>
                        <span className="fr-row-value">{UNBUDGETED_TEXT}</span>
                      </div>
                    ) : null}
                    {props.model ? (
                      <div className="fr-row">
                        <span className="fr-row-label">Model</span>
                        <code
                          className="fr-row-value coven-row-value--path"
                          title={`Reported by the latest run: ${props.model}`}
                        >
                          <bdi>{props.model}</bdi>
                        </code>
                      </div>
                    ) : null}
                    <div className="fr-row">
                      <span className="fr-row-label">Your messages</span>
                      <span className="fr-row-value">{counts.sent}</span>
                    </div>
                    <div className="fr-row">
                      <span className="fr-row-label">Replies</span>
                      <span className="fr-row-value">{counts.replies}</span>
                    </div>
                    <div className="fr-row">
                      <span className="fr-row-copy">
                        <span className="fr-row-label">Tool calls</span>
                        {counts.breakdown ? (
                          <span className="fr-row-hint" title={counts.breakdown}>
                            {counts.breakdown}
                          </span>
                        ) : null}
                      </span>
                      <span className="fr-row-value">
                        {counts.failed ? `${counts.tools} · ${counts.failed} failed` : counts.tools}
                      </span>
                    </div>
                  </div>
                  <p className="coven-panel-note">
                    Counts cover the loaded transcript. Tool activity appears in the conversation;
                    tokens, cost and timing are not reported by this CLI integration.
                  </p>
                </div>
              ) : null}
              {tab === 'handoffs' ? (
                familiar && props.listHandoffs ? (
                  <LateHandoffPanel
                    key={familiar.id}
                    familiarId={familiar.id}
                    familiars={props.familiars}
                    listHandoffs={props.listHandoffs}
                    refreshKey={`${props.busy}:${props.handoffsStarted ?? 0}`}
                    onOpenChat={onOpenFamiliar}
                    onAddResult={(result) => {
                      const quoted = appendQuote(props.draft, result, PROMPT_LIMIT_BYTES);
                      if (quoted.kind === 'ready') {
                        props.onDraft(quoted.draft);
                        return undefined;
                      }
                      if (quoted.kind === 'too-long')
                        return 'The reply is too long to quote. Copy the part you need from the reply above.';
                      if (quoted.kind === 'draft-too-long')
                        return 'Your message would be too long with the reply added. Shorten it first.';
                      return 'There was no reply text to add.';
                    }}
                  />
                ) : (
                  <InspectorEmpty icon="arrow-up" title="Handoffs">
                    Select a familiar to see its handoffs.
                  </InspectorEmpty>
                )
              ) : null}
              {tab === 'missions' ? (
                familiar ? (
                  <LateMissionPanel key={familiar.id} familiar={familiar} name={name} />
                ) : (
                  <InspectorEmpty
                    icon="chats-circle"
                    title="Missions"
                    action={
                      props.connected && props.familiars.length > 0 ? null : (
                        <FamButton
                          size="sm"
                          onClick={props.onRefresh}
                          disabled={props.busy || props.loading}
                        >
                          Refresh local data
                        </FamButton>
                      )
                    }
                  >
                    {missionsEmptyText(props.connected, props.familiars.length > 0)}
                  </InspectorEmpty>
                )
              ) : null}
              {screenOpen ? (
                <div id="coven-screen-viewer" hidden={tab !== 'screen'}>
                  {/* Keyed by familiar: switching threads unmounts the viewer, and its
                    teardown closes the host connection and forgets the address. */}
                  <ScreenViewer
                    visible={tab === 'screen' && inspector}
                    key={props.familiarId}
                    relay={props.screen}
                    familiarName={familiar?.name}
                    onClose={closeScreen}
                    {...(props.screenLoadRfb ? { loadRfb: props.screenLoadRfb } : {})}
                  />
                </div>
              ) : null}
            </section>
          </div>
        </aside>
        {handoffOpen && familiar && props.onHandOff ? (
          <HandoffDialog
            from={{ id: familiar.id, name }}
            familiars={props.familiars}
            initialBrief={unsentBriefs.current.get(familiar.id) ?? props.draft}
            {...(props.busy
              ? {
                  blocked: checking
                    ? 'Wait for Chat to finish checking the saved conversation before sending the handoff.'
                    : 'A run is going. Chat runs one at a time, so wait for it to finish or stop it, then send the handoff.',
                }
              : {})}
            onSend={(to, brief) => {
              // Sending can switch familiars before the native close event arrives.
              // End the dialog here so it cannot reopen in the receiving chat.
              setHandoffOpen(false);
              composerRef.current?.focus();
              unsentBriefs.current.set(familiar.id, brief);
              void props.onHandOff?.(to, brief, run).then((started) => {
                if (started) unsentBriefs.current.delete(familiar.id);
              });
            }}
            onClose={() => {
              setHandoffOpen(false);
              composerRef.current?.focus();
            }}
          />
        ) : null}
        {settings ? (
          <SettingsDialog
            section={settings}
            onSection={setSettings}
            onClose={() => {
              setSettings(null);
              settingsOpener.current?.focus();
            }}
            preferences={preferences}
            onPreferences={setPreferences}
            chatHarness={chatHarness}
            archivedFilter={props.archivedFilter}
            onArchivedFilter={props.onArchivedFilter}
            archivedFilterDisabled={props.lifecycleBusy}
            familiar={
              familiar
                ? {
                    name,
                    emblemUrl: familiar.emblemUrl,
                    avatarUrl: familiar.avatarUrl,
                    projectAccess,
                    projectAccessUnavailable: familiar.projectAccessUnavailable,
                  }
                : undefined
            }
            status={props.status}
            connected={props.connected}
            onRefresh={props.onRefresh}
            refreshDisabled={Boolean(props.busy || props.loading || props.lifecycleBusy)}
            // A reload clears connected until it finishes. A phone run can outlast a failed one.
            checking={props.loading && !props.connected}
            onRefreshProjectAccess={props.onRefreshProjectAccess}
            companion={<CompanionPanel />}
            updates={<UpdatesPanel runActive={Boolean(props.busy)} />}
            onPermissionLog={props.onPermissionLog}
            familiarName={(id) => props.familiars.find((item) => item.id === id)?.name ?? id}
          />
        ) : null}
      </div>
    </ShellProviders>
  );
}
