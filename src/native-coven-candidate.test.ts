// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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

const buildPath = '../scripts/native-acceptance/candidate-build.mjs';
const { installBuild } = await import(buildPath);
describe('Coven candidate artifacts', () => {
  const commit = 'a'.repeat(40);
  const version = '0.5.6';
  const digest = createHash('sha256').update('candidate').digest('hex');

  function artifact(exe = 'coven') {
    const directory = mkdtempSync(join(tmpdir(), 'candidate-build-'));
    roots.push(directory);
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    const put = (name: string, body: string) => writeFileSync(join(directory, name), body);
    put('build.txt', `commit ${commit}\r\nrustc\r\n`);
    put('version.txt', `coven v${version} (engine not installed, pinned 0.9.4)\r\n`);
    put('SHA256SUMS', `${digest}  ${exe}\r\n`);
    put(exe, 'candidate');
    return {
      directory,
      bin,
      put,
      install: () => installBuild(directory, bin, exe, commit, version),
    };
  }

  it.each(['coven', 'coven.exe'])('checks the digest and installs exactly %s', (exe) => {
    const { bin, install } = artifact(exe);
    expect(install()).toBe(digest);
    expect(readFileSync(join(bin, exe), 'utf8')).toBe('candidate');
    expect(install).toThrow(/EEXIST/);
  });

  it.each([
    ['build.txt', `commit ${commit}\ncommit other`],
    ['build.txt', 'commit other'],
    ['version.txt', 'coven v0.5.5'],
    ['version.txt', `coven v${version}\nextra`],
    ['SHA256SUMS', `${digest}  coven\n${digest} *coven`],
    ['SHA256SUMS', `${digest}  coven\n${digest}  coven-afs-serve`],
    ['SHA256SUMS', `${digest}  ../coven`],
    ['coven', 'changed bytes'],
  ])('refuses invalid %s before installing anything', (name, body) => {
    const { bin, put, install } = artifact();
    put(name, body);
    expect(install).toThrow();
    expect(existsSync(join(bin, 'coven'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('rejects a stale fallback before executing it', () => {
    const release = artifact();
    const fallback = artifact();
    const fail = '#!/bin/sh\nexit 1\n';
    release.put('coven', fail);
    release.put('SHA256SUMS', `${createHash('sha256').update(fail).digest('hex')}  coven`);
    fallback.put('coven', '#!/bin/sh\n: > "$HOME/ran"\nexit 1\n');
    const child = spawnSync(
      process.execPath,
      [
        join(process.cwd(), 'scripts/native-acceptance/coven-candidate.mjs'),
        '--app',
        'x',
        '--out',
        'out',
      ],
      {
        cwd: release.directory,
        env: {
          HOME: release.directory,
          CANDIDATE_COVEN: release.directory,
          CANDIDATE_COMPATIBLE: fallback.directory,
          CANDIDATE_VERSION: version,
          CANDIDATE_COMMIT: commit,
        },
        encoding: 'utf8',
        timeout: 5000,
      },
    );
    expect(child.status).toBe(1);
    expect(child.stderr).toContain('does not match SHA256SUMS');
    expect(existsSync(join(release.directory, 'ran'))).toBe(false);
  });
});

const evidencePath = '../scripts/native-acceptance/candidate-evidence.mjs';
const { installedEngine, sessionIds, sessionEvents } = await import(evidencePath);

describe('shared engine evidence', () => {
  const status = { installed: true, path: '/fixture/engine', version: '0.9.4' };
  it('compares paths and actual versions independently of the two CLI pins', () => {
    const engine = installedEngine({ ...status, pin: '0.9.3' });
    expect(installedEngine({ ...status, version: 'v0.9.4', pin: '0.9.4' })).toEqual(engine);
    expect(installedEngine({ ...status, version: '0.9.3' })).not.toEqual(engine);
    expect(installedEngine({ ...status, path: '/other/engine' })).not.toEqual(engine);
  });

  it.each([
    null,
    {},
    { installed: false },
    { path: ' ' },
    { path: null },
    { version: 'unknown' },
    { version: 1 },
  ])('rejects incomplete status %j before deciding whether to repair', (change) => {
    expect(() =>
      installedEngine(change && Object.keys(change).length ? { ...status, ...change } : change),
    ).toThrow(/engine status/);
  });
});

describe('session comparison evidence', () => {
  const event = { id: 'event', session_id: 's', kind: 'message', payload_json: '{}' };
  it('preserves explicit empty lists and checks each identity', () => {
    expect(sessionIds([])).toEqual([]);
    expect(sessionIds({ sessions: [{ id: 's' }] })).toEqual(['s']);
    expect(sessionEvents({ events: [], hasMore: false }, 's')).toEqual([]);
    const page = { events: [event], nextCursor: { afterSeq: 1 }, hasMore: false };
    expect(sessionEvents(page, 's')).toEqual([{ id: 'event', kind: 'message', payload: '{}' }]);
    expect(sessionEvents([event], 's')).toEqual(sessionEvents(page, 's'));
  });

  it('rejects missing, duplicated or partial evidence', () => {
    for (const bad of [{}, { events: [] }, [{ id: '' }], [{ id: 's' }, { id: 's' }]])
      expect(() => sessionIds(bad)).toThrow(/session/);
    for (const bad of [
      {},
      { sessions: [] },
      { events: [] },
      { events: [event], hasMore: true, nextCursor: { afterSeq: 1 } },
      [null],
      [{}],
      [{ ...event, session_id: 'wrong' }],
    ])
      expect(() => sessionEvents(bad, 's')).toThrow(/events/);
  });
});

const daemonPath = '../scripts/native-acceptance/candidate-daemon.mjs';
const { daemonSocket, daemonEvidence } = await import(daemonPath);

describe('candidate daemon evidence', () => {
  const status = {
    status: 'running',
    pid: 17,
    ok: true,
    socket: `coven-daemon-v2-${randomBytes(16).toString('hex')}.sock`,
  };
  const health = {
    ok: true,
    daemon: { pid: 17 },
    apiVersion: 'coven.daemon.v1',
    covenVersion: '0.5.6',
  };

  it('requires an active status and restricts Windows requests to local Coven pipes', () => {
    expect(daemonSocket('x', status, true)).toBe(`\\\\.\\pipe\\${status.socket}`);
    for (const change of [
      { status: 'stale' },
      { status: 'stopped' },
      { pid: null },
      { ok: false },
      { socket: 'other' },
    ])
      expect(() => daemonSocket('x', { ...status, ...change }, true)).toThrow(/daemon/);
  });

  async function observe(body: string, code = 200, interrupt?: 'abort' | 'truncate') {
    const profile = mkdtempSync(join(tmpdir(), 'qa-'));
    roots.push(profile);
    const windows = process.platform === 'win32';
    const controller = new AbortController();
    const server = createServer((request, response) => {
      if (request.url !== '/api/v1/health') return response.writeHead(404).end();
      if (interrupt === 'abort') return controller.abort();
      if (interrupt === 'truncate') {
        response.writeHead(200, { 'Content-Length': body.length + 1 });
        response.write(body);
        return response.destroy();
      }
      return response.writeHead(code).end(body);
    });
    await new Promise<void>((resolve, reject) => {
      server.on('error', reject).listen(daemonSocket(profile, status, windows), resolve);
    });
    try {
      return await daemonEvidence({
        profile,
        windows,
        status,
        version: health.covenVersion,
        protocols: [health.apiVersion],
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }

  it('requires the peer process, expected release and protocol on the same live response', async () => {
    await expect(observe(JSON.stringify(health))).resolves.toEqual({
      pid: status.pid,
      apiVersion: health.apiVersion,
      covenVersion: health.covenVersion,
    });
    for (const change of [
      { ok: false },
      { daemon: { pid: 24 } },
      { apiVersion: 'other' },
      { covenVersion: '0.5.5' },
    ])
      await expect(observe(JSON.stringify({ ...health, ...change }))).rejects.toThrow(
        /daemon health/,
      );
  });

  it('fails boundedly on interruption and invalid HTTP responses without echoing their contents', async () => {
    await expect(observe('', 200, 'abort')).rejects.toThrow(/timed out/);
    await expect(observe(JSON.stringify(health), 200, 'truncate')).rejects.toThrow(/complete JSON/);
    await expect(observe(JSON.stringify(health), 500)).rejects.toThrow(/complete JSON/);
    await expect(observe(JSON.stringify({ ...health, excess: 'x'.repeat(65536) }))).rejects.toThrow(
      /complete JSON/,
    );
    await expect(observe('private')).rejects.toThrow(
      /^Expected a complete JSON response from Coven daemon health \(HTTP 200, at most 64 KiB\)$/,
    );
  });
});
