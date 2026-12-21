import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { verifySuccessor } from './successor.mjs';

test('only committed successors of the selected familiar reconcile', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'successor-'));
  const data = join(home, 'Library', 'Application Support', 'ai.opencoven.chat.performance');
  mkdirSync(join(data, 'coven-transcripts'), { recursive: true });
  mkdirSync(join(home, '.coven'));
  const db = new DatabaseSync(join(home, '.coven/coven.sqlite3'));
  t.after(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE sessions(id, familiar_id, conversation_id, harness, archived_at, status, exit_code);
    INSERT INTO sessions VALUES('a','finch',NULL,'coven-code',NULL,'completed',0)`);
  function save(id, parent, answer = true) {
    writeFileSync(join(data, 'chat-canonical-v1.json'), JSON.stringify({ finch: id }));
    writeFileSync(
      join(data, 'coven-transcripts', `${id}.jsonl`),
      JSON.stringify({
        type: 'user',
        source: 'chat-input',
        session_id: id,
        parent_session_id: parent,
      }) +
        (answer
          ? '\n' +
            JSON.stringify({
              type: 'assistant',
              session_id: id,
              message: {
                content: [
                  { type: 'text', text: parent ? '## Recalled proof-123abc' : '## Marker saved' },
                ],
              },
            })
          : ''),
    );
  }
  const missing = { message: 'Cannot read disposable Chat record' };
  assert.throws(() => verifySuccessor(home, 'finch', []), missing);
  save('a', null, false);
  assert.throws(() => verifySuccessor(home, 'finch', []), /reply/);
  rmSync(join(data, 'coven-transcripts/a.jsonl'));
  assert.throws(() => verifySuccessor(home, 'finch', []), missing);
  save('a', null);
  assert.equal(verifySuccessor(home, 'finch', []), 'a');
  // An ordinary turn, as Coven 0.5.3 with engine 0.9.4 saves it.
  save('a', null, false);
  const stream = (session_id, ...parts) =>
    appendFileSync(
      join(data, 'coven-transcripts/a.jsonl'),
      parts.map((text) => '\n' + JSON.stringify({ type: 'text_delta', session_id, text })).join(''),
    );
  stream('a', ['## Marker saved']);
  assert.throws(() => verifySuccessor(home, 'finch', []), /Invalid saved delta/);
  save('a', null, false);
  stream('other', '## Marker saved');
  assert.throws(() => verifySuccessor(home, 'finch', []), /reply/);
  stream('a', '## Marker', ' saved');
  assert.equal(verifySuccessor(home, 'finch', []), 'a');
  const resume = () => verifySuccessor(home, 'finch', ['a']);
  assert.throws(resume, /advance/);
  save('b', 'wrong');
  db.exec("BEGIN; INSERT INTO sessions VALUES('b','finch','a','coven-code',NULL,'completed',0)");
  assert.throws(resume, /count/);
  db.exec('COMMIT');
  assert.throws(resume, /parent/);
  save('b', 'a');
  assert.equal(resume(), 'b');
  for (const change of [
    "archived_at='now'",
    'exit_code=1',
    "status='running'",
    "conversation_id='other'",
    "familiar_id='other'",
    "harness='other'",
  ]) {
    db.exec(`BEGIN; UPDATE sessions SET ${change} WHERE id='b'; COMMIT`);
    assert.throws(resume);
    db.exec(
      "DELETE FROM sessions WHERE id='b'; INSERT INTO sessions VALUES('b','finch','a','coven-code',NULL,'completed',0)",
    );
  }
  db.exec("INSERT INTO sessions VALUES('c','finch','a','coven-code',NULL,'completed',0)");
  assert.throws(resume, /count/);
});
