// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';

const path = '../scripts/native-acceptance/store-compare.mjs';
const { compareStores, countRows, readStore } = await import(path);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A small database shaped like Coven's: two histories, a key made of two columns, an index. */
function store(change = '') {
  const root = mkdtempSync(join(tmpdir(), 'chat-coven-candidate-'));
  roots.push(root);
  const path = join(root, 'coven.sqlite3');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, status TEXT, conversation_id TEXT);
    CREATE TABLE events (id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id), kind TEXT, payload_json TEXT);
    CREATE TABLE leases (a TEXT, b INTEGER, proof BLOB, PRIMARY KEY (a, b));
    CREATE VIRTUAL TABLE events_fts USING fts5(payload_json);
    INSERT INTO sessions VALUES ('s1', 'First', 'running', 'c1'), ('s2', 'Second', 'completed', 'c2');
    INSERT INTO events VALUES ('e1', 's1', 'message', '{"text":"Hello"}');
    INSERT INTO events_fts VALUES ('Hello');
    INSERT INTO leases VALUES ('x', 9007199254740993, x'0102');
    ${change}
  `);
  db.close();
  return readStore(path);
}

describe('comparing what two Coven versions keep', () => {
  it('reads health, whole numbers and bytes, and leaves the search index out', () => {
    const read = store();
    expect(read.integrity).toEqual(['ok']);
    expect(read.foreignKeys).toBe(0);
    expect(countRows(read)).toEqual({ sessions: 2, events: 1, leases: 1 });
    expect(read.tables.leases?.key).toEqual(['a', 'b']);
    expect(read.tables.leases?.rows[0]).toMatchObject({
      b: '9007199254740993',
      proof: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
    });
  });

  it('finds nothing lost when the newer version only adds', () => {
    const after = store(`
      ALTER TABLE sessions ADD COLUMN pinned INTEGER;
      CREATE TABLE extra (id TEXT PRIMARY KEY);
      INSERT INTO sessions (id, title, status, conversation_id) VALUES ('s3', 'Third', 'running', 'c1');
      CREATE TRIGGER keep AFTER INSERT ON extra BEGIN SELECT 1; END;
    `);
    expect(compareStores(store(), after)).toEqual({
      lost: [],
      updated: [],
      added: {
        tables: ['extra'],
        columns: ['sessions.pinned'],
        triggers: ['keep'],
        rows: { sessions: 1 },
      },
    });
  });

  it('separates a finished run from a changed message', () => {
    const finished = store("UPDATE sessions SET status = 'completed' WHERE id = 's1';");
    expect(compareStores(store(), finished)).toMatchObject({
      lost: [],
      updated: ['sessions ["s1"]: status'],
    });
    const altered = store(`UPDATE events SET payload_json = '{}';`);
    expect(compareStores(store(), altered).lost).toEqual(['events ["e1"] changed payload_json']);
    const moved = store("UPDATE sessions SET conversation_id = 'c9' WHERE id = 's2';");
    expect(compareStores(store(), moved).lost).toEqual(['sessions ["s2"] changed conversation_id']);
  });

  it('reports missing rows, columns and tables, and a broken reference', () => {
    const gone = store("PRAGMA foreign_keys = OFF; DELETE FROM sessions WHERE id = 's1';");
    expect(compareStores(store(), gone).lost).toEqual(['row sessions ["s1"]']);
    expect(gone.foreignKeys).toBe(1);
    const narrower = store('DROP TABLE leases; ALTER TABLE sessions DROP COLUMN status;');
    expect(compareStores(store(), narrower).lost).toEqual([
      'table leases (1 rows)',
      'column sessions.status',
    ]);
  });
});

describe('the candidate driver', () => {
  it('refuses to start without a named candidate', () => {
    const { CANDIDATE_COVEN: _dir, CANDIDATE_COMMIT: _commit, ...env } = process.env;
    const result = spawnSync(
      process.execPath,
      ['scripts/native-acceptance/coven-candidate.mjs', '--app', 'x', '--out', 'y'],
      { env, encoding: 'utf8' },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('CANDIDATE_COVEN=<dir>');
  });

  it('replaces run.mjs in every lane only when it is named', () => {
    const lane = (name: string) => readFileSync(`scripts/native-acceptance/${name}`, 'utf8');
    for (const name of ['lane-mac.sh', 'lane-linux.sh'])
      expect(lane(name)).toMatch(/node "\$here\/\$\{LANE_DRIVER:-run\.mjs\}"/);
    expect(lane('lane-windows.ps1')).toContain(
      "$driver = if ($env:LANE_DRIVER) { $env:LANE_DRIVER } else { 'run.mjs' }",
    );
  });
});
