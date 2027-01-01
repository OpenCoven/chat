import type { CovenHandoff, CovenHandoffStatus } from '../lib/coven-runtime';
import { projectEvents } from './events';

/** The handoff brief limit, excluding the sender line added by the host. */
export const HANDOFF_PROMPT_LIMIT_BYTES = 32 * 1024;

/** Match the host's handoff_sender without cutting a supplementary character. */
export function handoffSenderName(name: string): string {
  return [...name.replace(/\p{Cc}/gu, '')].slice(0, 80).join('');
}

/**
 * The line the receiving familiar reads before the brief. The host writes it
 * (`handoff_line` in `src-tauri/src/coven_runtime.rs`); this copy is what the
 * review shows, and both are pinned by tests to the same words.
 */
export function handoffLine(name: string, id: string): string {
  return `Handoff from ${handoffSenderName(name)} (${id}):`;
}

/** Exactly what the receiving familiar is given. */
export function handoffPrompt(name: string, id: string, brief: string): string {
  return `${handoffLine(name, id)}\n\n${brief}`;
}

/**
 * The host limits the brief (what is saved and shown) to 32 KiB; the line is
 * added on top, so only the brief counts here.
 */
export function briefBytes(brief: string): number {
  return new TextEncoder().encode(brief).length;
}

/** Plain words for a handoff's state, from the side that's looking at it. */
export function handoffStatusText(status: CovenHandoffStatus, receiver: string): string {
  switch (status) {
    case 'working':
      return `${receiver} is working on it`;
    case 'finished':
      return `${receiver} finished`;
    case 'unfinished':
      return `${receiver} used every model round before finishing`;
    case 'stopped':
      return 'Stopped before it finished';
    case 'failed':
      return `${receiver} couldn’t finish`;
    case 'interrupted':
      return 'Chat closed before it finished';
    case 'gone':
      return `${receiver}’s chat with this handoff was deleted`;
  }
}

/** The brief and the receiver's final reply, read from the saved turn. */
export function handoffTurn(handoff: CovenHandoff): { brief: string; result: string } {
  if (!handoff.events?.length) return { brief: '', result: '' };
  const { messages } = projectEvents(handoff.events);
  const briefIndex = messages.findIndex((message) => message.role === 'user');
  const brief = briefIndex >= 0 ? (messages[briefIndex]?.text ?? '') : '';
  let result = '';
  for (let index = messages.length - 1; index > briefIndex; index -= 1) {
    const message = messages[index];
    if (message?.role === 'assistant' && message.text.trim()) {
      result = message.text;
      break;
    }
  }
  return { brief, result };
}
