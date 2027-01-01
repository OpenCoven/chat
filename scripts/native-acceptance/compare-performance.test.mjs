import assert from 'node:assert/strict';
import test from 'node:test';
import { compare, stats } from './compare-performance.mjs';

function run(side) {
  const hash = 'a'.repeat(64);
  return {
    version: 1,
    campaign: 'synthetic',
    revision: String(side).repeat(40),
    binary: String(side).repeat(64),
    cli: hash,
    engine: hash,
    observer: hash,
    planned: 2,
    environment: { os: 'fixture' },
    profiles: [0, 1].map((i) => ({
      order: (side + i) % 2,
      status: 'passed',
      rows: ['startup', 'fresh', ...Array(8).fill('resumed'), 'reopen'].map((stage, j) => ({
        stage,
        ms: 10 + j - side,
        processes: 10 - side,
        ...(j > 0 && j < 10 && { listed: false, readyMs: 20 + j, verifiedMs: 30 + j }),
      })),
    })),
  };
}
test('nearest ranks retain slow tails and pair resumes by ordinal', () => {
  assert.deepEqual(stats(Array.from({ length: 20 }, (_, i) => 20 - i)), {
    n: 20,
    min: 1,
    median: 10.5,
    p90: 18,
    p95: 19,
    max: 20,
  });
  const candidate = run(1);
  candidate.profiles[1].rows[8].ms = 10000;
  candidate.profiles[1].rows[8].readyMs = 10001;
  candidate.profiles[1].rows[8].verifiedMs = 10002;
  const report = compare(run(0), candidate);
  const ms = report.metrics['resumed.ms'];
  assert.equal(ms.candidate.n, 16);
  assert.equal(ms.delta.max, 9982);
  assert.equal(ms.improvedPercent, 93.75);
  assert.equal(report.metrics['resumed.processes'].relativePercent, -10);
  assert.equal(report.metrics['resumed.processes'].totalChange, -16);
});
test('missing, interrupted, invalid and failed pairs remain visible', () => {
  for (const [key, value, expected] of [
    ['rows', [], 'incomplete'],
    ['status', 'failed', 'failed'],
    ['status', 'interrupted', 'interrupted'],
    ['order', 0, 'wrong order'],
  ]) {
    const b = run(1);
    b.profiles[0][key] = value;
    b.profiles.pop();
    const report = compare(run(0), b);
    assert.deepEqual(
      report.invalid.map((item) => item.candidate),
      [expected, 'missing'],
    );
    assert.deepEqual(report.metrics, {});
  }
  for (const [key, value] of [
    ['listed', null],
    ['ms', -1],
    ['processes', 0],
    ['readyMs', 0],
  ]) {
    const b = run(1);
    b.profiles[1].rows[1][key] = value;
    assert.equal(compare(run(0), b).invalid.length, 1);
  }
});
test('reject mismatched provenance', () => {
  for (const key of [
    'campaign',
    'cli',
    'engine',
    'observer',
    'environment',
    'revision',
    'binary',
  ]) {
    const b = run(1);
    b[key] = 'wrong';
    assert.throws(() => compare(run(0), b));
  }
});
test('budget failures retain slow observations and work counts', () => {
  const b = run(1);
  Object.assign(b.profiles[1].rows[1], {
    ms: 9000,
    readyMs: 9001,
    verifiedMs: 9002,
    processes: 15,
    listed: true,
  });
  const report = compare(run(0), b);
  assert.equal(report.violations.length, 1);
  assert.equal(report.metrics['fresh.ms'].candidate.max, 9000);
  assert.equal(report.metrics['fresh.processes'].candidate.max, 15);
});

test(
  'interrupt terminates only the owned app and releases listeners',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { spawn } = await import('node:child_process');
    const { EventEmitter, once } = await import('node:events');
    const { watchProfile } = await import('./profile-interrupt.mjs');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    t.after(() => child.kill());
    await once(child, 'spawn');
    const exit = once(child, 'exit');
    const signals = new EventEmitter();
    const monitor = watchProfile(() => child, signals);
    signals.emit('SIGINT');
    assert.throws(() => monitor.signal.throwIfAborted(), /interrupted/);
    await exit;
    monitor.close();
    assert.deepEqual(signals.eventNames(), []);
  },
);

test(
  'interrupting a build removes its folder',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { spawn } = await import('node:child_process');
    const { once } = await import('node:events');
    const { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
      await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { dirname, join } = await import('node:path');
    const bin = mkdtempSync(join(tmpdir(), 'chat-interrupt-'));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    // Stands in for the first build step, and says where it was told to write.
    writeFileSync(join(bin, 'swiftc'), `#!/bin/sh\necho "$3" > "${bin}/target"\nexec sleep 30\n`);
    chmodSync(join(bin, 'swiftc'), 0o700);
    const run = spawn(
      process.execPath,
      [join(import.meta.dirname, 'desktop-performance.mjs'), 'coven', 'engine', '2'],
      // Its own group, so the signal reaches it and the build as Ctrl-C does.
      {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      },
    );
    const exit = once(run, 'exit');
    t.after(() => run.exitCode ?? run.signalCode ?? process.kill(-run.pid, 'SIGKILL'));
    const written = () =>
      existsSync(join(bin, 'target')) && readFileSync(join(bin, 'target'), 'utf8');
    while (!written()) await new Promise((done) => setTimeout(done, 20));
    const folder = dirname(written().trim());
    assert.match(folder, /chat-perf-/);
    assert(existsSync(folder));
    process.kill(-run.pid, 'SIGINT');
    await exit;
    const left = existsSync(folder);
    rmSync(folder, { recursive: true, force: true });
    assert.equal(left, false);
  },
);
test('excludes diagnostic launches and send-only metrics on launch rows', () => {
  for (const key of ['native', 'readyMs', 'verifiedMs', 'listed', 'turn', 'fixtureMs']) {
    const b = run(1);
    b.profiles[0].rows[10][key] = key === 'native' ? { spans: [] } : 0;
    const report = compare(run(0), b);
    assert.equal(report.invalid.length, 1);
    assert.equal(report.metrics['startup.ms'].baseline.n, 1);
  }
});
function measured(side) {
  const record = run(side);
  for (const profile of record.profiles) {
    for (const [turn, row] of profile.rows.slice(1, 10).entries())
      Object.assign(row, {
        turn,
        sendToFixtureMs: 1,
        fixtureMs: 2,
        emissionToVisibleMs: row.ms - 3,
      });
  }
  return record;
}
test('checks fixture phase sums and turn identity before pairing resumes', () => {
  for (const change of [
    { turn: 0 },
    { fixtureMs: -1 },
    { fixtureMs: Infinity },
    { emissionToVisibleMs: undefined },
    { sendToFixtureMs: 2 },
  ]) {
    const b = measured(1);
    Object.assign(b.profiles[0].rows[2], change);
    const report = compare(measured(0), b);
    assert.equal(report.invalid.length, 1);
    assert.equal(report.metrics['resumed.ms'].baseline.n, 8);
  }
});
test('retains complete pairs when verification or fixture coverage differs', () => {
  for (const key of ['verification', 'fixture']) {
    const a = measured(0),
      b = measured(1);
    if (key === 'fixture') b.profiles[0] = run(1).profiles[0];
    else delete a.profiles[0].rows[6].verifiedMs;
    const report = compare(a, b);
    assert.equal(report.invalid[0].pair, 1);
    assert.equal(report.metrics['resumed.verifiedMs'].baseline.n, 8);
    assert.equal(report.metrics['startup.ms'].candidate.n, 1);
  }
});
test('summarizes comparable fixture phases separately from overall latency', () => {
  const report = compare(measured(0), measured(1));
  assert.equal(report.metrics['fresh.fixtureMs'].candidate.median, 2);
  assert.equal(report.metrics['resumed.sendToFixtureMs'].baseline.n, 16);
  assert.equal(report.metrics['resumed.emissionToVisibleMs'].delta.median, -1);
  assert.equal(compare(run(0), run(1)).metrics['resumed.fixtureMs'], undefined);
});
test('reports matching launch milestones in observer order and rejects invalid sequences', () => {
  const a = run(0),
    b = run(1);
  for (const run of [a, b])
    for (const profile of run.profiles)
      for (const row of [profile.rows[0], profile.rows[10]])
        Object.assign(row, { windowMs: 1, textboxMs: 2, composerMs: 3 });
  assert.equal(compare(a, b).metrics['reopen.composerMs'].baseline.n, 2);
  assert.equal(compare(a, run(1)).invalid.length, 2);
  b.profiles[0].rows[0].windowMs = 4;
  b.profiles[1].rows[10].composerMs = 90;
  assert.equal(compare(a, b).invalid.length, 2);
});
test('CLI prints a usable partial comparison and fails the campaign for invalid coverage', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'chat-compare-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const args = [
    fileURLToPath(new URL('./compare-performance.mjs', import.meta.url)),
    join(dir, 'left.json'),
    join(dir, 'right.json'),
  ];
  const b = measured(1);
  writeFileSync(args[1], JSON.stringify(measured(0)));
  writeFileSync(args[2], JSON.stringify(b));
  const compareFiles = () =>
    execFileSync(process.execPath, args, { encoding: 'utf8', stdio: 'pipe' });
  assert.equal(JSON.parse(compareFiles()).metrics['fresh.fixtureMs'].baseline.n, 2);
  delete b.profiles[0].rows[9].verifiedMs;
  writeFileSync(args[2], JSON.stringify(b));
  assert.throws(compareFiles, (error) => {
    assert.equal(error.status, 1);
    const partial = JSON.parse(error.stdout);
    assert.equal(partial.invalid.length, 1);
    assert.equal(partial.metrics['fresh.fixtureMs'].baseline.n, 1);
    return true;
  });
});
