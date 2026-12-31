import type { CovenRunEvent } from '../lib/coven-runtime';
import type { AttachmentMetadata } from './attachments';
import { providerInterruptions } from './provider-interruption';

/**
 * A tool call the runtime reported as data rather than prose. `args` is the
 * one-line summary shown in the row; `raw` is the full input for the details.
 * `result` arrives later, from a `tool_result` frame matched by `id`, or from a
 * `tool_end` matched by id or name.
 */
export type ToolCall = {
  id?: string;
  name: string;
  args: string;
  raw?: string;
  result?: string;
  isError?: boolean;
};

export type ResearchAction = {
  id: string;
  name: string;
  resetAt: number | null;
  requested?: boolean;
  outcome?: 'completed' | 'stopped' | 'unconfirmed';
};

export type ChatMessage = {
  id: string;
  role: string;
  text: string;
  /** Set on `role: 'notice'`: which of Chat's own disclosures this line is. */
  notice?: 'replay' | 'diagnostic' | 'approval' | 'interruption';
  report?: string;
  progressStart?: string;
  workProgress?: readonly string[];
  researchActions?: ResearchAction[];
  attachments?: AttachmentMetadata[];
  tool?: ToolCall;
  /** Set on a message Chat sent on another familiar's behalf (#782). */
  handoff?: { fromFamiliarId: string; fromName: string };
};

/** The sender a saved handoff turn names, when it names one Chat could have written. */
function handoffSender(event: CovenRunEvent): ChatMessage['handoff'] {
  if (event.type !== 'user' || event.source !== 'chat-input') return undefined;
  const handoff = event.handoff;
  if (typeof handoff !== 'object' || handoff === null || Array.isArray(handoff)) return undefined;
  const { from_familiar_id: id, from_name: name } = handoff as Record<string, unknown>;
  if (typeof id !== 'string' || !id || id.length > 128) return undefined;
  if (typeof name !== 'string' || !name || [...name].length > 80) return undefined;
  return { fromFamiliarId: id, fromName: name };
}

const REQUEST_FENCE = '```coven-permission-request';
const CLOSING_FENCE = '\n```';

/**
 * Nothing follows the fence on its line, which is what separates a block from a
 * familiar mentioning one in a sentence. It needn't start the line: a stream can
 * run a tool's line straight into it. `find_fence` in
 * `src-tauri/src/chat_approvals.rs` is the same rule, so what becomes a request
 * is what the person doesn't see as text.
 */
function requestFence(text: string, from: number): number {
  let start = text.indexOf(REQUEST_FENCE, from);
  while (start >= 0) {
    const after = start + REQUEST_FENCE.length;
    const lineEnd = text.indexOf('\n', after);
    if (!text.slice(after, lineEnd < 0 ? undefined : lineEnd).trim()) return start;
    start = text.indexOf(REQUEST_FENCE, after);
  }
  return -1;
}

/**
 * A reply as a person reads it. A familiar asks for permission in a fenced block
 * that the host turns into a dialog, so the block isn't prose. One still arriving
 * is hidden as soon as it can be recognized. The same rule is `strip_requests` in
 * `src-tauri/src/chat_approvals.rs`.
 */
export function stripPermissionRequests(text: string): string {
  let out = text;
  for (let start = requestFence(out, 0); start >= 0; start = requestFence(out, 0)) {
    const close = out.indexOf(CLOSING_FENCE, start + REQUEST_FENCE.length);
    out = out.slice(0, start) + (close < 0 ? '' : out.slice(close + CLOSING_FENCE.length));
  }
  const tail = out.lastIndexOf('```');
  if (tail >= 0) {
    const partial = out.slice(tail);
    if (partial.length > 3 && REQUEST_FENCE.startsWith(partial)) out = out.slice(0, tail);
  }
  return out === text ? text : out.trimEnd();
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Text carried by a content field that is either a string or an array of text blocks. */
function contentText(content: unknown, separator: string): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => record(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join(separator);
}

const SUMMARY_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description'];
const SUMMARY_LIMIT = 80;
/** A Write of a whole file arrives as input; the details stay readable, not complete. */
export const RAW_LIMIT = 16 * 1024;
export const RAW_TRUNCATED = '\n… input truncated at 16 KiB; the run received all of it.';

function inputPreview(serialized: string): string {
  // Each UTF-16 code unit takes at most three UTF-8 bytes. For larger inputs
  // encodeInto stops at the last complete character that fits in the preview.
  if (serialized.length * 3 <= RAW_LIMIT) return serialized;
  const { read } = new TextEncoder().encodeInto(serialized, new Uint8Array(RAW_LIMIT));
  return read === serialized.length ? serialized : serialized.slice(0, read) + RAW_TRUNCATED;
}

function compactArguments(line: string): string {
  if (line.length <= SUMMARY_LIMIT) return line;
  let end = 0;
  let count = 0;
  for (const character of line) {
    if (count === SUMMARY_LIMIT) return line.slice(0, end) + '…';
    end += character.length;
    count++;
  }
  return line;
}

/**
 * The one-line argument summary uses the same key preference as the engine's
 * own `⚒ Name(arg)` notice, so a structured call reads like a prose one.
 */
export function summarizeToolInput(input: unknown): { args: string; raw: string } {
  const serialized = input === undefined ? '' : JSON.stringify(input, null, 2);
  const raw = inputPreview(serialized);
  if (!record(input)) {
    const line = Array.isArray(input) ? JSON.stringify(input) : raw;
    return { args: compactArguments(line), raw };
  }
  const preferred = SUMMARY_KEYS.map((key) => input[key]).find(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );
  const line =
    preferred?.trimStart().split(/[\r\n\u2028\u2029]/, 1)[0] ??
    (Object.keys(input).length ? JSON.stringify(input) : '');
  return { args: compactArguments(line), raw };
}

/**
 * Coven Code 0.9.1 and later pass each Sign in with Claude turn's permission
 * mode to Claude Code, and a Claude Code too old for `--permission-mode` fails
 * the turn. Sending again changes nothing until Claude Code is updated. The
 * same words as `run_failure_message` in `coven_runtime.rs`.
 */
const CLAUDE_CODE_TOO_OLD =
  'Claude Code is too old for this version of Coven. Run claude update in a terminal, then use Try again.';
function claudeCodeTooOld(error: string): boolean {
  return error.includes("unknown option '--permission-mode'");
}

/**
 * Antigravity-specific error translation. Keeps Workspace and Personal accounts
 * separate by pointing at `agy usage` or Settings › Model rather than
 * consumer-only billing links. The same words as `agy_failure_message` in
 * `src-tauri/src/coven_runtime.rs`.
 */
function agyFailureMessage(error: string): string | undefined {
  const lower = error.toLowerCase();
  const isAgy =
    lower.includes('agy exited with code') ||
    lower.includes('[antigravity]') ||
    lower.includes('[agy]') ||
    lower.includes('antigravity') ||
    lower.includes('gemini-4-') ||
    lower.includes('gemini-helium') ||
    lower.includes('gemini-pro-orchestrator');
  if (!isAgy) return undefined;
  if (
    [
      'not signed in',
      'please sign in',
      'agy login',
      'authentication required',
      'authentication failed',
      'unauthenticated',
    ].some((needle) => lower.includes(needle))
  ) {
    return 'Antigravity needs you to sign in. Run agy login in a terminal, then use Try again.';
  }
  if (
    [
      'quota',
      'rate limit',
      'rate_limit',
      'resource_exhausted',
      'not available on your plan',
      'plan does not include',
      'upgrade your plan',
      'entitlement',
      'credits',
    ].some((needle) => lower.includes(needle))
  ) {
    return "Antigravity couldn't run this model on your current account or quota. Run agy usage in a terminal to check your plan and remaining quota, or choose another model in Settings › Model.";
  }
  if (
    lower.includes('invalid model selection') ||
    lower.includes('conflicts with --effort') ||
    lower.includes('--effort is not supported') ||
    (lower.includes('has no "') && lower.includes('effort'))
  ) {
    return 'Antigravity rejected that model or reasoning option. Choose a supported model in Settings › Model, then use Try again.';
  }
  return undefined;
}

/**
 * The engine's HTTP client reports "error sending request" when a request to
 * the model's server got no response: no connection, a dropped one, or a
 * timeout. Sending again is the fix once the connection is back. Coven Code
 * 0.9.3 adds "for url (<url>)"; 0.9.4 leaves the URL out and names the cause,
 * so a `[codex]` report, whose provider sends only to chatgpt.com, names that
 * host instead. The same words as `unreachable_message` in `coven_runtime.rs`.
 */
function unreachableServer(error: string): string | undefined {
  const at = error.indexOf('error sending request');
  if (at < 0) return undefined;
  const url = /^error sending request for url \(([^)]*)\)/.exec(error.slice(at))?.[1];
  let host = '';
  try {
    host = url ? new URL(url).hostname : '';
  } catch {
    host = '';
  }
  if (!host && error.includes('[codex]')) host = 'chatgpt.com';
  return `Coven couldn't reach ${host || "the model's server"}, so this run stopped. Check your internet connection, then use Try again.`;
}

export type RunBudgetEvidence = Readonly<{
  limit: number;
  consumed: number;
  source: 'explicit' | 'agent' | 'configured' | 'default';
  unfinished: boolean;
  canContinue: boolean;
  sessionId: string;
}>;

function appliedBudget(event: CovenRunEvent, sessionId: string): RunBudgetEvidence | undefined {
  const budget = event.turn_budget;
  const continuation = event.continuation;
  if (
    event.run_budget_version !== 1 ||
    !sessionId ||
    event.session_id !== sessionId ||
    !budget ||
    typeof budget !== 'object' ||
    !continuation ||
    typeof continuation !== 'object'
  )
    return;
  const { max_turns: limit, consumed, source } = budget as Record<string, unknown>;
  const saved = continuation as Record<string, unknown>;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 4294967295 ||
    typeof consumed !== 'number' ||
    !Number.isInteger(consumed) ||
    consumed < 0 ||
    consumed > limit ||
    event.num_turns !== consumed ||
    !['explicit', 'agent', 'configured', 'default'].includes(String(source)) ||
    typeof saved.resumable !== 'boolean' ||
    typeof saved.session_id !== 'string' ||
    !saved.session_id ||
    saved.session_id.length > 4096 ||
    saved.session_id !== event.harness_session_id
  )
    return;
  const unfinished = event.outcome === 'turn_budget_exhausted';
  if (unfinished && (event.is_error !== true || consumed !== limit)) return;
  return {
    limit,
    consumed,
    source: source as RunBudgetEvidence['source'],
    unfinished,
    sessionId,
    canContinue:
      unfinished &&
      saved.resumable &&
      event.type === 'system' &&
      event.subtype === 'run_budget' &&
      event.source === 'chat-run-budget' &&
      event.settled === true,
  };
}

export function projectEvents(
  events: readonly CovenRunEvent[],
  onDelta?: (eventIndex: number, rowId: string) => void,
  onTail?: (row: ChatMessage, session: unknown) => void,
): {
  sessionId: string;
  error: string;
  /** The model the latest run named in `system.init` or `result`; '' if none did. */
  model: string;
  budget?: RunBudgetEvidence;
  /** The latest run's chat started before Coven could count model rounds, so it had no allowance. */
  unbudgeted?: true;
  messages: ChatMessage[];
} {
  let sessionId = '';
  let error = '';
  let model = '';
  let budget: RunBudgetEvidence | undefined;
  let budgetSessionId = '';
  let unbudgeted = false;
  const interruptions = providerInterruptions(events);
  const submitted = new Map<string, string>();
  const recoveryCards = new Map<string, ChatMessage>();
  const messages: ChatMessage[] = [];
  const pendingToolsById = new Map<string, ChatMessage[]>();
  let deltaMessage: (typeof messages)[number] | undefined;
  let deltaSession: unknown;
  const toolCall = (id: string, name: string, input: unknown, toolUseId?: string): ChatMessage => {
    const summary = summarizeToolInput(input);
    const message: ChatMessage = {
      id,
      role: 'tool',
      text: name,
      tool: {
        ...(toolUseId ? { id: toolUseId } : {}),
        name,
        args: summary.args,
        ...(summary.raw ? { raw: summary.raw } : {}),
      },
    };
    if (toolUseId) {
      const bucket = pendingToolsById.get(toolUseId);
      if (bucket) bucket.push(message);
      else pendingToolsById.set(toolUseId, [message]);
    }
    return message;
  };
  const settleById = (id: string, result: string, isError: boolean) => {
    const bucket = pendingToolsById.get(id);
    if (!bucket?.length) return;
    const message = bucket.pop();
    if (!bucket.length) pendingToolsById.delete(id);
    if (message?.tool) {
      message.tool.result = result;
      if (isError) message.tool.isError = true;
    }
  };
  const settleByName = (name: string, result: string, isError: boolean) => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const tool = messages[index]?.tool;
      if (tool && tool.result === undefined && tool.name === name) {
        tool.result = result;
        if (isError) tool.isError = true;
        if (tool.id) {
          const bucket = pendingToolsById.get(tool.id);
          if (bucket) {
            const at = bucket.lastIndexOf(messages[index] as ChatMessage);
            if (at >= 0) bucket.splice(at, 1);
            if (!bucket.length) pendingToolsById.delete(tool.id);
          }
        }
        return;
      }
    }
  };
  for (const [index, event] of events.entries()) {
    if (event.type === 'system' && event.subtype === 'init') {
      budget = undefined;
      unbudgeted = false;
      budgetSessionId = typeof event.session_id === 'string' ? event.session_id : '';
    }
    // Chat's record that Coven ran this message without an allowance (see
    // `unbudgeted` in chat_run_budget.rs).
    if (
      event.type === 'system' &&
      event.subtype === 'run_budget' &&
      event.source === 'chat-unbudgeted' &&
      budgetSessionId &&
      event.session_id === budgetSessionId
    ) {
      unbudgeted = true;
      continue;
    }
    const session = typeof event.session_id === 'string' ? event.session_id : '';
    if (
      session &&
      event.type === 'user' &&
      record(event.message) &&
      contentText(event.message.content, '\n')
    )
      submitted.set(session, String(index));
    if (
      event.type === 'system' &&
      event.source === 'chat-recovery' &&
      (event.subtype === 'admitted' || event.subtype === 'outcome')
    ) {
      const action = recoveryCards
        .get(session)
        ?.researchActions?.find((item) => item.id === event.recoveryId);
      if (action) {
        action.requested = true;
        if (
          event.subtype === 'outcome' &&
          (event.state === 'completed' ||
            event.state === 'stopped' ||
            event.state === 'unconfirmed')
        )
          action.outcome = event.state;
      }
    }
    const interruption = interruptions.get(session);
    if (
      interruption &&
      event.type === 'text_delta' &&
      typeof event.text === 'string' &&
      interruption.notices.has(event.text)
    )
      continue;
    if (interruption && index === interruption.first) {
      const card: ChatMessage = {
        id: String(index),
        role: 'notice',
        notice: 'interruption',

        text: interruption.reset
          ? `Provider limit resets at ${interruption.reset}.`
          : 'Provider limit reached. The provider has not given a reset time.',
      };
      const start = submitted.get(session);
      if (start) card.progressStart = start;
      recoveryCards.set(session, card);
      messages.push(card);
    }
    const summary =
      event.type === 'system' &&
      ((event.subtype === 'progress' && event.source === 'chat-recovery') ||
        (event.subtype === 'notice' && event.source === 'chat-diagnostic'));
    if (summary && session) {
      let card = recoveryCards.get(session);
      if (
        !card &&
        (event.interruptionKind === 'stopped' || event.interruptionKind === 'research')
      ) {
        card = {
          id: String(index),
          role: 'notice',
          notice: 'interruption',
          text:
            event.interruptionKind === 'stopped'
              ? 'The host stopped this run.'
              : 'The research run ended before all results were available.',
        };
        const start = submitted.get(session);
        if (start) card.progressStart = start;
        recoveryCards.set(session, card);
        messages.push(card);
      }
      if (card) {
        if (Array.isArray(event.recoverableTasks)) {
          card.researchActions = event.recoverableTasks.flatMap((item) =>
            record(item) &&
            typeof item.id === 'string' &&
            /^[0-9a-f]{64}$/.test(item.id) &&
            typeof item.name === 'string'
              ? [
                  {
                    id: item.id,
                    name: item.name,
                    resetAt: typeof item.resetAt === 'number' ? item.resetAt : null,
                  },
                ]
              : [],
          );
        }
        if (
          Array.isArray(event.workProgress) &&
          event.workProgress.every((line) => typeof line === 'string')
        )
          card.workProgress = event.workProgress;
      }
    }
    if (event.type === 'text_delta' && typeof event.text === 'string') {
      if (!event.text) continue;
      if (!deltaMessage || deltaSession !== event.session_id) {
        deltaMessage = { id: String(index), role: 'assistant', text: '' };
        deltaSession = event.session_id;
        messages.push(deltaMessage);
      }
      deltaMessage.text += event.text;
      // A Recall passage can start inside an existing row, for example after
      // an empty delta. Report only deltas actually consumed by this row.
      onDelta?.(index, deltaMessage.id);
      continue;
    }
    // coven-code reports a tool it runs itself as `tool_start` with the name
    // only in `--print` mode; the bridge shape adds `tool_name`, `tool_id` and
    // `input`. A tool call ends the current run of prose either way.
    if (event.type === 'tool_start') {
      const name = typeof event.tool === 'string' ? event.tool : event.tool_name;
      if (typeof name !== 'string' || !name) continue;
      deltaMessage = undefined;
      messages.push(
        toolCall(
          String(index),
          name,
          event.input,
          typeof event.tool_id === 'string' ? event.tool_id : undefined,
        ),
      );
      continue;
    }
    if (event.type === 'tool_end') {
      const name = typeof event.tool_name === 'string' ? event.tool_name : '';
      const id = typeof event.tool_id === 'string' ? event.tool_id : '';
      const result =
        typeof event.result === 'string' ? event.result : contentText(event.result, '\n');
      const isError = event.is_error === true;
      if (id) settleById(id, result, isError);
      else settleByName(name, result, isError);
      continue;
    }
    // The Coven CLI protocol's tool outcome frame, keyed by the tool_use id.
    if (event.type === 'tool_result' && typeof event.tool_use_id === 'string') {
      settleById(event.tool_use_id, contentText(event.content, '\n'), event.is_error === true);
      continue;
    }
    deltaMessage = undefined;
    if (event.type === 'output' && typeof event.text === 'string' && event.text) {
      messages.push({ id: String(index), role: 'output', text: event.text });
    }
    if ((event.type === 'system' && event.subtype === 'init') || event.type === 'result') {
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      if (typeof event.model === 'string' && event.model) model = event.model;
    }
    if (
      event.type === 'result' ||
      (event.type === 'system' &&
        event.subtype === 'run_budget' &&
        event.source === 'chat-run-budget')
    ) {
      budget = appliedBudget(event, budgetSessionId || sessionId);
    }
    if (event.type === 'result' && event.is_error === true) {
      error = budget?.unfinished
        ? ''
        : typeof event.error === 'string'
          ? claudeCodeTooOld(event.error)
            ? CLAUDE_CODE_TOO_OLD
            : (agyFailureMessage(event.error) ?? unreachableServer(event.error) ?? event.error)
          : "The run failed. Coven's report, when it gave one, is the last line of the chat. Try again resends your message.";
    }
    const importedSystem = event.type === 'system' && event.source === 'cave-import';
    // Chat's own disclosures (see `replay_notice` and `record_run_failure` in
    // the Rust backend): that a turn carried replayed history, or what is known
    // about a run that failed. Each renders as a notice line, not a reply.
    const chatNotice =
      event.type === 'system' && event.subtype === 'notice'
        ? event.source === 'chat-replay'
          ? 'replay'
          : event.source === 'chat-diagnostic'
            ? 'diagnostic'
            : event.source === 'chat-approval'
              ? 'approval'
              : undefined
        : undefined;
    if (
      (event.type !== 'user' && event.type !== 'assistant' && !importedSystem && !chatNotice) ||
      !record(event.message)
    )
      continue;
    const content = event.message.content;
    if (!Array.isArray(content)) continue;
    if (event.type === 'assistant') {
      // Text blocks join as Markdown paragraphs; a tool_use block between them
      // splits the prose so the row sits where the call happened.
      let text: string[] = [];
      let part = 0;
      // The first piece keeps the event's own id so a plain text reply is
      // addressed exactly as before; later pieces are numbered within it.
      const nextId = () => (part++ === 0 ? String(index) : `${index}-${part - 1}`);
      const flush = () => {
        if (text.length)
          messages.push({ id: nextId(), role: 'assistant', text: text.join('\n\n') });
        text = [];
      };
      for (const block of content) {
        if (!record(block)) continue;
        if (block.type === 'text' && typeof block.text === 'string') text.push(block.text);
        if (block.type === 'tool_use' && typeof block.name === 'string' && block.name) {
          flush();
          messages.push(
            toolCall(
              nextId(),
              block.name,
              block.input,
              typeof block.id === 'string' ? block.id : undefined,
            ),
          );
        }
      }
      flush();
      continue;
    }
    // A Claude Code harness returns tool outcomes as tool_result blocks inside
    // a user frame; they settle the matching row and are never shown as text.
    if (event.type === 'user') {
      for (const block of content) {
        if (
          record(block) &&
          block.type === 'tool_result' &&
          typeof block.tool_use_id === 'string'
        ) {
          settleById(block.tool_use_id, contentText(block.content, '\n'), block.is_error === true);
        }
      }
    }
    const text = contentText(content, '\n');
    const card = recoveryCards.get(session);
    if (card && chatNotice === 'diagnostic') {
      card.report = text;

      continue;
    }
    const attachments =
      event.type === 'user' && Array.isArray(event.attachments)
        ? event.attachments.slice(0, 4).flatMap((file, slot): AttachmentMetadata[] =>
            record(file) &&
            typeof file.name === 'string' &&
            file.name.length <= 180 &&
            typeof file.size === 'number' &&
            Number.isInteger(file.size) &&
            file.size >= 0 &&
            file.size <= 64 * 1024
              ? [
                  {
                    name: file.name,
                    size: file.size,
                    ...(event.source === 'chat-input' && typeof event.session_id === 'string'
                      ? { source: { session: event.session_id, index: slot } }
                      : {}),
                  },
                ]
              : [],
          )
        : [];
    const handoff = handoffSender(event);
    if (text || attachments.length)
      messages.push({
        id: String(index),
        role: chatNotice ? 'notice' : event.type,
        text,
        ...(chatNotice ? { notice: chatNotice } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(handoff ? { handoff } : {}),
      });
  }
  if (
    deltaMessage &&
    messages.at(-1) === deltaMessage &&
    !(typeof deltaSession === 'string' && interruptions.has(deltaSession))
  ) {
    onTail?.(deltaMessage, deltaSession);
  }
  return {
    sessionId,
    error,
    ...(budget ? { budget } : {}),
    ...(unbudgeted && !budget ? { unbudgeted: true as const } : {}),
    model,
    messages: messages.flatMap((message) => {
      if (message.role !== 'assistant') return [message];
      const text = stripPermissionRequests(message.text);
      if (!text) return [];
      return [text === message.text ? message : { ...message, text }];
    }),
  };
}

/**
 * Fast-path visibility check for streaming deltas: only invokes full
 * `stripPermissionRequests` when a complete permission-request fence exists or
 * a partial prefix of `REQUEST_FENCE` sits at the trailing edge of `raw`.
 */
function stripTailPermissionRequests(
  raw: string,
  prevLen: number,
  hadPermissionFence: boolean,
): { text: string; hasPermissionFence: boolean } {
  let hasPermissionFence = hadPermissionFence;
  if (!hasPermissionFence) {
    const overlapStart = Math.max(0, prevLen - REQUEST_FENCE.length);
    if (raw.indexOf(REQUEST_FENCE, overlapStart) >= 0) {
      hasPermissionFence = true;
    }
  }
  if (hasPermissionFence) {
    return { text: stripPermissionRequests(raw), hasPermissionFence: true };
  }
  // Check only the trailing window (<= REQUEST_FENCE.length chars) for an
  // incomplete ```coven-permission-request prefix, avoiding an O(L) scan on
  // messages that contain ordinary code fences.
  const windowStart = Math.max(0, raw.length - REQUEST_FENCE.length);
  const trailing = raw.slice(windowStart);
  if (trailing.includes('`')) {
    const fenceOffset = trailing.lastIndexOf('```');
    if (fenceOffset >= 0) {
      const partial = trailing.slice(fenceOffset);
      if (partial.length > 3 && REQUEST_FENCE.startsWith(partial)) {
        return {
          text: raw.slice(0, windowStart + fenceOffset).trimEnd(),
          hasPermissionFence: false,
        };
      }
    }
  }
  return { text: raw, hasPermissionFence: false };
}

function buildLiveToolCall(
  id: string,
  name: string,
  input: unknown,
  toolUseId?: string,
): ChatMessage {
  const summary = summarizeToolInput(input);
  return {
    id,
    role: 'tool',
    text: name,
    tool: {
      ...(toolUseId ? { id: toolUseId } : {}),
      name,
      args: summary.args,
      ...(summary.raw ? { raw: summary.raw } : {}),
    },
  };
}

// A frame is a read-only view of the append-only IPC buffer at a fixed length.
// A different history (for example, after returning to this chat) must use
// that history's row IDs. The terminal result always goes through projectEvents.
export type LiveFrame = (history: readonly CovenRunEvent[]) => ReturnType<typeof projectEvents>;

export function createLiveFrames(
  history: readonly CovenRunEvent[],
  prior: readonly CovenRunEvent[],
  input: readonly CovenRunEvent[],
): () => LiveFrame {
  const baseOffset = history.length + prior.length;
  let consumed = 0;
  let tail: { row: ChatMessage; session: unknown; hasPermissionFence: boolean } | undefined;
  let projected: ReturnType<typeof projectEvents> | undefined;
  let interruptedSessions = new Set<string>();
  let pendingToolsById = new Map<string, number[]>();

  const indexPendingTools = (messages: readonly ChatMessage[]) => {
    const map = new Map<string, number[]>();
    for (let index = 0; index < messages.length; index += 1) {
      const tool = messages[index]?.tool;
      if (tool && tool.result === undefined && tool.id) {
        const bucket = map.get(tool.id);
        if (bucket) bucket.push(index);
        else map.set(tool.id, [index]);
      }
    }
    return map;
  };

  const fullRebuild = (end: number) => {
    tail = undefined;
    const combined = [...history, ...prior, ...input.slice(0, end)];
    const interruptions = providerInterruptions(combined);
    interruptedSessions = new Set(interruptions.keys());
    projected = projectEvents(combined, undefined, (row, session) => {
      tail = {
        row: { ...row },
        session,
        hasPermissionFence: row.text.includes(REQUEST_FENCE),
      };
    });
    pendingToolsById = indexPendingTools(projected.messages);
    consumed = end;
  };

  return () => {
    const end = input.length;
    if (!projected) {
      fullRebuild(end);
    } else if (consumed < end) {
      // Incrementally fold text_delta, tool_start, tool_end, and tool_result
      // in O(1) per event using copy-on-write on the message list so earlier
      // snapshots remain strictly immutable. Rare structural events (system,
      // result, provider_limit, user/assistant blocks) fall back to fullRebuild.
      let messages: ChatMessage[] | undefined;
      const ensureMessages = () => {
        if (!messages) messages = (projected as ReturnType<typeof projectEvents>).messages.slice();
        return messages;
      };
      const settleIndex = (target: number, result: string, isError: boolean) => {
        const list = ensureMessages();
        const existing = list[target];
        if (!existing?.tool) return;
        list[target] = {
          ...existing,
          tool: {
            ...existing.tool,
            result,
            ...(isError ? { isError: true } : {}),
          },
        };
      };
      let needsRebuild = false;
      const startConsumed = consumed;
      while (consumed < end) {
        const event = input[consumed];
        const eventIndex = baseOffset + consumed;
        if (!event) {
          consumed += 1;
          continue;
        }
        if (event.type === 'text_delta' && typeof event.text === 'string') {
          if (typeof event.session_id === 'string' && interruptedSessions.has(event.session_id)) {
            needsRebuild = true;
            break;
          }
          if (!event.text) {
            consumed += 1;
            continue;
          }
          // Coalesce consecutive text_delta events for the same session.
          let suffix = event.text;
          consumed += 1;
          while (consumed < end) {
            const next = input[consumed];
            if (
              next?.type !== 'text_delta' ||
              next.session_id !== event.session_id ||
              typeof next.text !== 'string'
            ) {
              break;
            }
            suffix += next.text;
            consumed += 1;
          }
          const list = ensureMessages();
          if (tail && tail.session === event.session_id) {
            if (list.at(-1)?.id === tail.row.id) list.pop();
            const prevLen = tail.row.text.length;
            const raw = tail.row.text + suffix;
            const stripped = stripTailPermissionRequests(raw, prevLen, tail.hasPermissionFence);
            tail = {
              row: { ...tail.row, text: raw },
              session: tail.session,
              hasPermissionFence: stripped.hasPermissionFence,
            };
            if (stripped.text) list.push({ ...tail.row, text: stripped.text });
          } else {
            const stripped = stripTailPermissionRequests(suffix, 0, false);
            const row: ChatMessage = { id: String(eventIndex), role: 'assistant', text: suffix };
            tail = {
              row,
              session: event.session_id,
              hasPermissionFence: stripped.hasPermissionFence,
            };
            if (stripped.text) list.push({ ...row, text: stripped.text });
          }
          continue;
        }
        if (event.type === 'tool_start') {
          const name = typeof event.tool === 'string' ? event.tool : event.tool_name;
          consumed += 1;
          if (typeof name !== 'string' || !name) continue;
          tail = undefined;
          const toolUseId = typeof event.tool_id === 'string' ? event.tool_id : undefined;
          const list = ensureMessages();
          const idx = list.length;
          list.push(buildLiveToolCall(String(eventIndex), name, event.input, toolUseId));
          if (toolUseId) {
            const bucket = pendingToolsById.get(toolUseId);
            if (bucket) bucket.push(idx);
            else pendingToolsById.set(toolUseId, [idx]);
          }
          continue;
        }
        if (event.type === 'tool_end') {
          consumed += 1;
          const id = typeof event.tool_id === 'string' ? event.tool_id : '';
          const name = typeof event.tool_name === 'string' ? event.tool_name : '';
          const result =
            typeof event.result === 'string' ? event.result : contentText(event.result, '\n');
          const isError = event.is_error === true;
          if (id) {
            const bucket = pendingToolsById.get(id);
            const idx = bucket?.pop();
            if (bucket && !bucket.length) pendingToolsById.delete(id);
            if (idx !== undefined) settleIndex(idx, result, isError);
          } else {
            const list = messages ?? projected.messages;
            for (let idx = list.length - 1; idx >= 0; idx -= 1) {
              const tool = list[idx]?.tool;
              if (tool && tool.result === undefined && tool.name === name) {
                settleIndex(idx, result, isError);
                if (tool.id) {
                  const bucket = pendingToolsById.get(tool.id);
                  if (bucket) {
                    const at = bucket.lastIndexOf(idx);
                    if (at >= 0) bucket.splice(at, 1);
                    if (!bucket.length) pendingToolsById.delete(tool.id);
                  }
                }
                break;
              }
            }
          }
          continue;
        }
        if (event.type === 'tool_result' && typeof event.tool_use_id === 'string') {
          consumed += 1;
          const bucket = pendingToolsById.get(event.tool_use_id);
          const idx = bucket?.pop();
          if (bucket && !bucket.length) pendingToolsById.delete(event.tool_use_id);
          if (idx !== undefined) {
            settleIndex(idx, contentText(event.content, '\n'), event.is_error === true);
          }
          continue;
        }
        needsRebuild = true;
        break;
      }
      if (needsRebuild) {
        // Re-project cleanly whenever a non-incremental event arrived.
        consumed = startConsumed;
        fullRebuild(end);
      } else if (messages) {
        projected = { ...projected, messages };
      }
    }
    const snapshot = projected as ReturnType<typeof projectEvents>;
    return (current) =>
      current === history
        ? snapshot
        : projectEvents([...current, ...prior, ...input.slice(0, end)]);
  };
}
