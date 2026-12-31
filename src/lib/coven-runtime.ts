import { Channel, invoke } from '@tauri-apps/api/core';
import { canUseTauriCommands, type InvokeCommand } from './desktop-host';

/** The next install step when Coven is not ready: the CLI itself, or its engine. */
/** `check-again`: Coven didn't answer in time, so there is nothing to install. */
export type CovenSetupStep = 'install-cli' | 'install-engine' | 'check-again';
export type CovenStatus = {
  workspace?: { familiars: CovenFamiliar[]; sessions: CovenSessionHead[] };
  available: boolean;
  version?: string;
  error?: string;
  setup?: CovenSetupStep;
  sdkHealth?: 'ok' | 'unavailable';
  transport?: 'cli';
};
export type CovenFamiliar = {
  id: string;
  name: string;
  displayName: string;
  role?: string;
  description?: string;
  emoji?: string;
  workspace?: string;
  order?: string;
  pronouns?: string;
  avatarUrl?: string;
  projectAccess?: readonly CovenProjectAccess[];
  /** The host could not read the project registry or grants; access is unknown. */
  projectAccessUnavailable?: boolean;
};
export type CovenProjectAccess = {
  name: string;
  path: string;
  access: 'read' | 'write';
};
export type CovenSession = {
  archived?: boolean;
  cliArchived?: boolean;
  id: string;
  title: string;
  harness: string;
  status: string;
  familiarId?: string;
  conversationId?: string;
  updatedAt: string;
  projectRoot: string;
};
export type CovenSessionHead =
  | (CovenSession & { unavailable?: never })
  | {
      unavailable: true;
      id: string;
      familiarId: string;
      title: string;
      archived: boolean;
      cliArchived?: never;
      harness?: never;
    };
export type CovenRunEvent = { type: string; [key: string]: unknown };
export type CovenSessionRead = {
  session: CovenSession;
  events: CovenRunEvent[];
  hasMore?: boolean;
  /** When returned by `tailOnly: true`, the verified parent session these events append to. */
  appendedTo?: string;
};
export type CovenSendInput = {
  recoveryId?: string;
  runId: string;
  prompt: string;
  sessionId?: string;
  familiarId?: string;
  harness?: 'coven-code' | 'codex' | 'claude' | 'agy';
  /** `coven run --model`; omit to leave the harness on its own default. */
  model?: string;
  /** `coven run --think`: ask for deeper reasoning. Not for Codex. */
  think?: boolean;
  /** `coven run --speed`: a latency and reasoning hint. Not for Codex. */
  speed?: 'fast' | 'balanced' | 'thorough';
  /** Positive finite model rounds; Coven Code only. Native default is 50. */
  maxTurns?: number;
  attachments?: readonly { name: string; bytes: readonly number[] }[];
  /** Hands work from another familiar's chat (#782); the host checks both ids. */
  handoff?: { fromFamiliarId: string; fromSessionId?: string };
};
/** How a handoff stands, as the host recorded it (`chat_handoffs.rs`). */
export type CovenHandoffStatus =
  | 'working'
  | 'finished'
  | 'unfinished'
  | 'stopped'
  | 'failed'
  | 'interrupted'
  | 'gone';
export type CovenHandoff = {
  runId: string;
  fromFamiliarId: string;
  fromSessionId: string | null;
  toFamiliarId: string;
  toSessionId: string | null;
  startedMs: number;
  status: CovenHandoffStatus;
  /** The receiver's saved turn, when Chat still has it and it isn't too large. */
  events?: CovenRunEvent[];
  tooLarge?: boolean;
  unreadable?: boolean;
  missing?: boolean;
};

export class DamagedHandoffs extends Error {
  constructor(readonly token: string) {
    super('The handoff list may be damaged or from a newer version of Chat.');
  }
}
export type CovenRunResult = { runId: string; sessionId?: string; events: CovenRunEvent[] };
/** A familiar's open request for write access, as the host recorded it. */
export type CovenApproval = {
  id: string;
  familiarId: string;
  summary: string;
  reason?: string;
  requestedAt: number;
  expiresAt: number;
};
/** The chat, the permission and the words of the allowed turn are the host's. */
export type CovenAllowInput = {
  approvalId: string;
  runId: string;
  model?: string;
  think?: boolean;
  speed?: 'fast' | 'balanced' | 'thorough';
  maxTurns?: number;
};
export type PermissionLogEntry = {
  at: number;
  event: 'requested' | 'allowed' | 'declined' | 'superseded' | 'action' | 'finished';
  approvalId: string;
  familiarId: string;
  summary?: string;
  reason?: string;
  device?: 'desktop' | 'iphone';
  runId?: string;
  tool?: string;
  detail?: string;
  outcome?: string;
};
export type ChatLifecycle = 'active' | 'archived' | 'deleted';
export interface CovenRuntime {
  status(options?: { workspace: true }): Promise<CovenStatus>;
  listFamiliars(): Promise<CovenFamiliar[]>;
  listSessions(): Promise<CovenSessionHead[]>;
  /** Depth 2-4 re-reads the chat with that many times the usual history budget. */
  readSession(
    id: string,
    depth?: number,
    parent?: string,
    options?: { tailOnly?: boolean },
  ): Promise<CovenSessionRead>;
  send(input: CovenSendInput, onEvent?: (event: CovenRunEvent) => void): Promise<CovenRunResult>;
  readAttachment(familiarId: string, source: string, index: number): Promise<string>;
  cancel(runId: string): Promise<void>;
  pendingApprovals(): Promise<CovenApproval[]>;
  /** Spends the request and streams its one turn with write access. */
  allow(input: CovenAllowInput, onEvent?: (event: CovenRunEvent) => void): Promise<CovenRunResult>;
  decline(approvalId: string): Promise<void>;
  permissionLog(): Promise<PermissionLogEntry[]>;
  /** Handoffs this familiar sent or received, newest first. */
  listHandoffs(familiarId: string, resetUnreadable?: string): Promise<CovenHandoff[]>;
  changeChatLifecycle(id: string, lifecycle: ChatLifecycle): Promise<void>;
}

const UNAVAILABLE = 'Local Coven requires the desktop app. Install Coven CLI and open Coven Chat.';
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function session(value: unknown): value is CovenSession {
  return (
    record(value) &&
    value.unavailable === undefined &&
    (value.cliArchived === undefined || typeof value.cliArchived === 'boolean') &&
    (value.archived === undefined || typeof value.archived === 'boolean') &&
    ['id', 'title', 'harness', 'status', 'updatedAt', 'projectRoot'].every(
      (key) => typeof value[key] === 'string',
    )
  );
}
const HANDOFF_STATUSES: readonly string[] = [
  'working',
  'finished',
  'unfinished',
  'stopped',
  'failed',
  'interrupted',
  'gone',
];
function optionalId(value: unknown): boolean {
  return value === null || (typeof value === 'string' && value.length > 0);
}
// The host writes unsigned milliseconds. Keep them in Date's range so
// rendering a history row with toISOString() cannot throw a RangeError.
function nativeTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  );
}

function handoff(value: unknown): value is CovenHandoff {
  return (
    record(value) &&
    ['runId', 'fromFamiliarId', 'toFamiliarId'].every(
      (key) => typeof value[key] === 'string' && (value[key] as string).length > 0,
    ) &&
    optionalId(value.fromSessionId) &&
    optionalId(value.toSessionId) &&
    nativeTimestamp(value.startedMs) &&
    typeof value.status === 'string' &&
    HANDOFF_STATUSES.includes(value.status) &&
    (value.events === undefined || events(value.events)) &&
    (value.tooLarge === undefined || value.tooLarge === true) &&
    (value.missing === undefined || value.missing === true) &&
    (value.unreadable === undefined || value.unreadable === true)
  );
}
function sessionHead(value: unknown): value is CovenSessionHead {
  return (
    record(value) &&
    typeof value.familiarId === 'string' &&
    value.familiarId.length > 0 &&
    (session(value) ||
      (value.unavailable === true &&
        typeof value.id === 'string' &&
        typeof value.title === 'string' &&
        typeof value.archived === 'boolean' &&
        value.harness === undefined))
  );
}
function event(value: unknown): value is CovenRunEvent {
  return record(value) && typeof value.type === 'string';
}
/** Optional native text is either absent or a bounded string; nothing else may reach React. */
function optionalText(value: unknown, limit = 4096): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= limit);
}
function oneOf<const T extends readonly string[]>(value: unknown, allowed: T): boolean {
  return value === undefined || (typeof value === 'string' && allowed.includes(value));
}
function familiarList(v: unknown): v is CovenFamiliar[] {
  return Array.isArray(v) && v.every(familiar);
}
function sessionList(v: unknown): v is CovenSessionHead[] {
  return (
    Array.isArray(v) &&
    v.every(sessionHead) &&
    new Set(v.map((item) => item.familiarId)).size === v.length
  );
}
function status(value: unknown): value is CovenStatus {
  return (
    record(value) &&
    typeof value.available === 'boolean' &&
    (value.workspace === undefined ||
      (value.available &&
        record(value.workspace) &&
        familiarList(value.workspace.familiars) &&
        sessionList(value.workspace.sessions))) &&
    optionalText(value.version, 256) &&
    optionalText(value.error, 2048) &&
    oneOf(value.sdkHealth, ['ok', 'unavailable']) &&
    oneOf(value.transport, ['cli']) &&
    oneOf(value.setup, ['install-cli', 'install-engine', 'check-again'])
  );
}
function familiar(value: unknown): value is CovenFamiliar {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.displayName === 'string' &&
    optionalText(value.description) &&
    optionalText(value.role) &&
    optionalText(value.emoji, 32) &&
    optionalText(value.workspace) &&
    (value.projectAccess === undefined ||
      (Array.isArray(value.projectAccess) &&
        value.projectAccess.length <= 1024 &&
        value.projectAccess.every(
          (project: unknown) =>
            record(project) &&
            typeof project.name === 'string' &&
            project.name.length > 0 &&
            project.name.length <= 4096 &&
            typeof project.path === 'string' &&
            project.path.length > 0 &&
            project.path.length <= 4096 &&
            (project.access === 'read' || project.access === 'write'),
        ))) &&
    (value.projectAccessUnavailable === undefined || value.projectAccessUnavailable === true) &&
    optionalText(value.order) &&
    optionalText(value.pronouns) &&
    (value.avatarUrl === undefined ||
      (typeof value.avatarUrl === 'string' &&
        value.avatarUrl.length <= 256 * 1024 &&
        /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.avatarUrl)))
  );
}
function approval(value: unknown): value is CovenApproval {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    typeof value.familiarId === 'string' &&
    typeof value.summary === 'string' &&
    value.summary.length <= 1024 &&
    optionalText(value.reason) &&
    nativeTimestamp(value.requestedAt) &&
    nativeTimestamp(value.expiresAt) &&
    value.expiresAt > value.requestedAt
  );
}
const LOG_EVENTS = ['requested', 'allowed', 'declined', 'superseded', 'action', 'finished'];
function logEntry(value: unknown): value is PermissionLogEntry {
  return (
    record(value) &&
    nativeTimestamp(value.at) &&
    typeof value.event === 'string' &&
    LOG_EVENTS.includes(value.event) &&
    typeof value.approvalId === 'string' &&
    typeof value.familiarId === 'string' &&
    optionalText(value.summary) &&
    optionalText(value.reason) &&
    oneOf(value.device, ['desktop', 'iphone']) &&
    optionalText(value.runId, 256) &&
    optionalText(value.tool, 1024) &&
    optionalText(value.detail) &&
    optionalText(value.outcome, 64)
  );
}
function checked<T>(value: unknown, guard: (value: unknown) => value is T): T {
  if (!guard(value)) throw new Error('Coven returned an invalid native result.');
  return value;
}
function events(value: unknown): value is CovenRunEvent[] {
  return Array.isArray(value) && value.every(event);
}

export function createCovenRuntime(
  options: { available?: () => boolean; invoke?: InvokeCommand } = {},
): CovenRuntime {
  const available = options.available ?? canUseTauriCommands;
  const invokeCommand = options.invoke ?? invoke;
  async function call(command: string, args?: Record<string, unknown>): Promise<unknown> {
    if (!available()) throw new Error(UNAVAILABLE);
    try {
      return args ? await invokeCommand(command, args) : await invokeCommand(command);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      throw new Error(message.slice(0, 2048) || 'Local Coven operation failed.');
    }
  }
  async function stream(
    command: string,
    input: unknown,
    onEvent?: (event: CovenRunEvent) => void,
  ): Promise<CovenRunResult> {
    if (!available()) throw new Error(UNAVAILABLE);
    const channel = new Channel<CovenRunEvent>();
    channel.onmessage = (value) => onEvent?.(checked(value, event));
    const result = checked(
      await call(command, { input, onEvent: channel }),
      (v): v is CovenRunResult => record(v) && typeof v.runId === 'string' && events(v.events),
    );
    const initialization = result.events.find(
      (event) => event.type === 'system' && event.subtype === 'init',
    );
    const sessionId = initialization?.session_id;
    return typeof sessionId === 'string' && sessionId.length > 0
      ? { ...result, sessionId }
      : result;
  }
  return {
    async status(options) {
      if (!available()) return { available: false, error: UNAVAILABLE };
      return checked(await call('coven_runtime_status', options), status);
    },
    async listFamiliars() {
      return checked(await call('coven_runtime_familiars'), familiarList);
    },
    async listSessions() {
      return checked(await call('coven_runtime_sessions'), sessionList);
    },
    async readSession(id, depth = 1, parent, options) {
      return checked(
        await call('coven_runtime_read', {
          id,
          ...(depth > 1 ? { depth } : {}),
          ...(parent !== undefined ? { parent } : {}),
          ...(options?.tailOnly ? { tailOnly: true } : {}),
        }),
        (v): v is CovenSessionRead =>
          record(v) &&
          session(v.session) &&
          v.session.id === id &&
          events(v.events) &&
          (v.appendedTo === undefined || typeof v.appendedTo === 'string'),
      );
    },
    async readAttachment(familiarId, source, index) {
      return checked(
        await call('coven_runtime_read_attachment', { familiarId, source, index }),
        (v): v is string => typeof v === 'string' && v.length <= 64 * 1024,
      );
    },
    send(input, onEvent) {
      return stream('coven_runtime_send', input, onEvent);
    },
    allow(input, onEvent) {
      return stream('coven_runtime_allow', input, onEvent);
    },
    async cancel(runId) {
      await call('coven_runtime_cancel', { runId });
    },
    async pendingApprovals() {
      return checked(
        await call('coven_runtime_approvals'),
        (v): v is CovenApproval[] => Array.isArray(v) && v.every(approval),
      );
    },
    async decline(approvalId) {
      await call('coven_runtime_decline', { approvalId });
    },
    async permissionLog() {
      return checked(
        await call('coven_runtime_permission_log'),
        (v): v is PermissionLogEntry[] => Array.isArray(v) && v.every(logEntry),
      );
    },
    async listHandoffs(familiarId, resetUnreadable) {
      const response = await call('coven_runtime_handoffs', {
        familiarId,
        ...(resetUnreadable ? { resetUnreadable } : {}),
      });
      if (
        record(response) &&
        typeof response.resetToken === 'string' &&
        /^[a-f0-9]{64}$/.test(response.resetToken)
      ) {
        throw new DamagedHandoffs(response.resetToken);
      }
      if (resetUnreadable) {
        checked(
          response,
          (v): v is { backup: string } =>
            record(v) &&
            typeof v.backup === 'string' &&
            /^chat-handoffs-[a-f0-9-]+\.bak$/.test(v.backup),
        );
        return [];
      }
      const result = checked(
        response,
        (v): v is { handoffs: CovenHandoff[] } =>
          record(v) && Array.isArray(v.handoffs) && v.handoffs.every(handoff),
      );
      return result.handoffs;
    },
    async changeChatLifecycle(id, lifecycle) {
      const result = await call('coven_runtime_chat_lifecycle', { id, lifecycle });
      if (result !== null && result !== undefined)
        throw new Error('Coven returned an invalid native result.');
    },
  };
}
