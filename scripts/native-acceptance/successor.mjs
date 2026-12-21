import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function readRecord(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw new Error('Cannot read disposable Chat record');
  }
}

function parse(record) {
  try {
    return JSON.parse(record);
  } catch {
    throw new Error('Invalid disposable Chat record');
  }
}

// Observe committed data through a separate connection. Never call the CLI
// here: observer launches would contaminate the next operation's trace.
export function verifySuccessor(home, familiar, previous) {
  const data = join(home, 'Library', 'Application Support', 'ai.opencoven.chat.performance');
  const heads = parse(readRecord(join(data, 'chat-canonical-v1.json')));
  const id = heads?.[familiar];
  assert(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id), 'Missing or invalid head');
  assert(!previous.includes(id), 'Canonical head did not advance');
  const db = new DatabaseSync(join(home, '.coven', 'coven.sqlite3'), { readOnly: true });
  try {
    const rows = db
      .prepare(`SELECT id, conversation_id, harness, archived_at, status, exit_code FROM sessions
      WHERE familiar_id = ? LIMIT ?`)
      .all(familiar, previous.length + 2);
    const expected = new Set([...previous, id]);
    assert(rows.length === expected.size, 'Unexpected turn count');
    for (const row of rows) {
      assert(expected.delete(row.id), 'Unexpected ledger identity');
      assert(
        row.harness === 'coven-code' &&
          row.archived_at === null &&
          row.status === 'completed' &&
          row.exit_code === 0,
        'Turn is not active and complete',
      );
      assert((row.conversation_id ?? row.id) === (previous[0] ?? id), 'Conversation changed');
    }
  } finally {
    db.close();
  }
  const events = readRecord(join(data, 'coven-transcripts', `${id}.jsonl`))
    .trimEnd()
    .split('\n')
    .map(parse);
  const inputs = events.filter((event) => event?.source === 'chat-input');
  assert(
    inputs.length === 1 &&
      inputs[0].type === 'user' &&
      inputs[0].session_id === id &&
      inputs[0].parent_session_id === (previous.at(-1) ?? null),
    'Invalid captured parent',
  );
  const expectedReply = previous.length ? '## Recalled proof-123abc' : '## Marker saved';
  const later = events.slice(events.indexOf(inputs[0]) + 1);
  // The engine saves an ordinary reply as text deltas. It writes a whole assistant
  // message only when the turn streams its input, as attachments and recovery do.
  const streamed = later
    .filter((event) => event?.type === 'text_delta' && event.session_id === id)
    .map((event) => {
      assert(typeof event.text === 'string', 'Invalid saved delta');
      return event.text;
    })
    .join('');
  const answered = later.some((event) => {
    if (event?.type !== 'assistant' || (event.session_id && event.session_id !== id)) return false;
    const content = event.message?.content;
    const text = Array.isArray(content)
      ? content
          .filter((part) => part?.type === 'text')
          .map((part) => part.text)
          .join('')
      : content;
    return typeof text === 'string' && text.trim() === expectedReply;
  });
  assert(answered || streamed.trim() === expectedReply, 'Missing saved fixture reply');
  return id;
}
