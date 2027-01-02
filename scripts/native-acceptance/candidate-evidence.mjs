// Evidence checks for the candidate workflow. Keep the supported releases and
// minimum engine version in runtime-compatibility.json.
import { stableTriple } from '../runtime-compatibility-versions.mjs';

export function installedEngine(status) {
  if (status?.installed !== true || typeof status.path !== 'string' || !status.path.trim())
    throw new Error('Expected engine status to identify an installed engine path');
  const version = typeof status.version === 'string' && status.version.trim().replace(/^v/, '');
  if (!stableTriple(version)) throw new Error('Expected engine status to report a stable version');
  return { path: status.path, version };
}

export function sessionIds(reply) {
  const sessions = Array.isArray(reply) ? reply : reply?.sessions;
  if (!Array.isArray(sessions)) throw new Error('Expected a sessions list from Coven');
  const ids = new Set();
  for (const session of sessions) {
    const id = session?.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id))
      throw new Error('Expected a distinct ID for each listed session');
    ids.add(id);
  }
  return [...ids];
}

// The driver asks for all events without a limit. Never compare two matching
// prefixes as though they were complete session histories.
export function sessionEvents(reply, session) {
  const events = Array.isArray(reply) ? reply : reply?.events;
  if (!Array.isArray(events) || (!Array.isArray(reply) && reply.hasMore !== false))
    throw new Error('Expected a complete events list from Coven (hasMore must be false)');
  return events.map((event) => {
    const id = event?.id ?? event?.seq;
    const payload = event?.payload ?? event?.payload_json;
    if (
      (!(typeof id === 'string' && id.trim()) && !Number.isSafeInteger(id)) ||
      typeof event.kind !== 'string' ||
      !event.kind ||
      payload == null ||
      (event.session_id !== undefined && event.session_id !== session)
    )
      throw new Error('Expected identified events belonging to the requested session');
    return { id, kind: event.kind, payload };
  });
}
