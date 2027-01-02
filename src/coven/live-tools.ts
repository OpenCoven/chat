import type { ChatMessage } from './events';
import { toolLabel } from './tool-activity';

/** Identified calls in the final batch can finish out of order. An anonymous
 * call has no durable pairing, so only trust the newest one. */
export function liveTools(messages: readonly ChatMessage[], active: boolean) {
  const pending = new Set<ChatMessage>();
  if (active) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message?.tool) break;
      if (message.tool.result === undefined && (message.tool.id || i === messages.length - 1)) {
        pending.add(message);
      }
    }
  }
  const single = pending.values().next().value?.tool;
  const status = pending.size > 1 ? `${pending.size} tools` : single && toolLabel(single.name);
  return { pending, status };
}
