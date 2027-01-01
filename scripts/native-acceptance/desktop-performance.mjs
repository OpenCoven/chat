// Optimized macOS measurements with a loopback provider. See docs/desktop-performance.md.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { App, Native, until, walk } from './driver.mjs';
import { startModelFixture } from './fixture.mjs';
import { instrument } from './launch-trace.mjs';
import { diagnosticBuildConfig, nativeStages } from './native-stages.mjs';
import { fixtureStages } from './observer-stages.mjs';
import { pairedProfiles } from './paired-profiles.mjs';
import { checkAccessibility } from './performance-preflight.mjs';
import { watchProfile } from './profile-interrupt.mjs';
import { Lane, runPending } from './rows.mjs';
import { verifySuccessor } from './successor.mjs';
import { idOf } from './unavailable-row.mjs';

const [cli, engine, count = '4', mode, baseline, candidate, output] = process.argv.slice(2);
assert.equal(process.platform, 'darwin');
assert(cli && engine, 'Pass paths to the Coven 0.5.3 and coven-code 0.9.4 binaries');
assert(Number.isSafeInteger(+count) && +count > 0, 'Expected a positive sample count');

const profile = process.env.CHAT_DESKTOP_STAGES === '1';
const root = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target');
const buildConfig = diagnosticBuildConfig({ profile, targetRoot: root, mode });
const target = buildConfig.targetDir;
const binary = join(target, 'release/opencoven-chat');
// Held from the start, so an interrupted build still reaches the cleanup below.
const interrupted = watchProfile(() => undefined);
const out = mkdtempSync('/tmp/chat-perf-');
const driver = join(out, 'driver');
const results = [];
const reply = 'Recalled proof-123abc';
// Opening a saved chat adds a separately qualified successor read.
const budgets = { startup: 19, reopen: 22, fresh: 14, resumed: 14 };
const run = (command, args, options) =>
  execFileSync(command, args, { stdio: 'inherit', ...options });

async function measure(home, port, binary, results, save, stages) {
  const coven = join(home, '.local/bin/coven');
  const selected = join(home, '.coven/engine/0.9.4/coven-code');
  instrument(cli, coven, 'cli');
  instrument(engine, selected, 'engine');
  writeFileSync(join(home, '.coven/engine/current'), '0.9.4\n');
  const env = {
    HOME: home,
    COVEN_HOME: join(home, '.coven'),
    COVEN_CODE_HOME: join(home, '.coven-code'),
    CFFIXED_USER_HOME: home,
    PATH: `${dirname(coven)}:/usr/bin:/bin`,
    COVEN_CODE_DISABLE_MODELS_FETCH: '1',
    ANTHROPIC_API_KEY: 'sk-ant-test-fixture',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  };
  const call = (...args) =>
    execFileSync(coven, args, { cwd: home, env, timeout: 30000, encoding: 'utf8' }).trim();
  assert.match(call('--version'), /coven v0\.5\.3\b.*coven-code 0\.9\.4\b/);
  assert.equal(call('engine', 'which'), selected);
  call('familiars', 'create', '--json', '--', 'Finch');
  const familiar = idOf(JSON.parse(call('familiars', '--json')), 'Finch');
  assert(familiar, 'Missing fixture familiar');
  const history = [];
  // The CLI initializes the session schema on the first listing.
  assert.deepEqual(JSON.parse(call('sessions', '--all', '--json')).sessions, []);
  // Exercise the large-ledger path without involving a real account.
  const db = new DatabaseSync(join(env.COVEN_HOME, 'coven.sqlite3'));
  try {
    db.exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<5000)
      INSERT INTO sessions(id,project_root,harness,title,status,created_at,updated_at,familiar_id)
      SELECT 'unrelated'||i,'/tmp/test','coven-code','Example','completed',
      '2026-09-01T00:00:00Z','2026-09-01T00:00:00Z','other'||(i%50) FROM ids`);
  } finally {
    db.close();
  }
  const trace = () => readFileSync(join(home, 'launches'), 'utf8').trim().split('\n');
  const native = new Native(driver, []);
  let child;
  const monitor = watchProfile(() => child);
  const callDriver = native.call.bind(native);
  native.call = (...args) => {
    monitor.signal.throwIfAborted();
    return callDriver(...args);
  };
  let probes;
  let launchStart;
  let drained;
  let launchRow;
  async function finishLaunch(expectedTurns) {
    await stop();
    if (!probes) return;
    let timer;
    try {
      await Promise.race([
        drained,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Native profile drain timed out')), 3000);
        }),
      ]);
      launchRow.native = probes.finish(launchStart, expectedTurns);
    } finally {
      clearTimeout(timer);
      child.stdout.destroy();
    }
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exit = once(child, 'exit');
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  }
  async function launch(stage) {
    const offset = trace().length;
    const start = performance.now();
    monitor.signal.throwIfAborted();
    launchStart = start;
    if (profile) {
      probes = nativeStages();
      Object.assign(env, buildConfig.childEnv);
    }
    child = spawn(binary, [], {
      cwd: home,
      env,
      stdio: profile ? ['ignore', 'pipe', 'ignore'] : 'ignore',
    });
    if (profile) {
      drained = new Promise((resolve) => child.stdout.once('end', resolve));
      child.stdout.on('data', probes.write);
    }
    await once(child, 'spawn');
    const app = new App(native, child.pid);
    await until(
      'own window',
      async () => {
        assert.equal(child.exitCode, null);
        assert.equal(child.signalCode, null);
        await native.must({ cmd: 'target', pid: child.pid });
        return (await native.must({ cmd: 'windows' })).windows.length;
      },
      30000,
      100,
    );
    const windowMs = performance.now() - start;
    await until(
      'Finch composer',
      async () => {
        if (await app.count('textbox', 'Message Finch')) return true;
        if (await app.count('button', 'Continue to Chat'))
          await native.must({ cmd: 'pressButton', label: 'Continue to Chat' });
        return false;
      },
      30000,
      100,
    );
    const textboxMs = performance.now() - start;
    const lane = new Lane({ app, native });
    await lane.idle();
    const composerMs = performance.now() - start;
    if (stage === 'reopen') {
      await until('saved replies', async () => (await app.count('heading', reply)) === 8);
    }
    results.push({
      stage,
      windowMs,
      textboxMs,
      composerMs,
      ms: performance.now() - start,
      processes: trace().length - offset,
    });
    launchRow = results.at(-1);
    save();
    return { app, lane };
  }
  try {
    const { app, lane } = await launch('startup');
    for (let i = 0; i <= 8; i++) {
      const text = i
        ? '[[recall]]'
        : `[[remember]] proof-123abc ${'long synthetic history. '.repeat(1300)}`;
      await native.must({ cmd: 'editDraft', label: 'Message Finch', text });
      await until(
        'send ready',
        async () =>
          (await lane.composerValue('Finch')).startsWith(text.slice(0, 100)) &&
          (await app.one('button', 'Send')).enabled,
        10000,
        50,
      );
      const offset = trace().length;
      const start = performance.now();
      stages.begin(i, start);
      await native.must({ cmd: 'pressButton', label: 'Send' });
      let visible;
      await until(
        'new reply and saved successor',
        async () => {
          const nodes = [...walk(await app.snapshot())];
          const expected = i ? reply : 'Marker saved';
          if (
            nodes.filter((n) => n.role === 'heading' && n.name === expected).length !==
            Math.max(1, i)
          )
            return false;
          visible ??= performance.now() - start;
          return (
            !nodes.some((n) => n.name === 'Stop run' || runPending(n)) &&
            nodes.some((n) => n.name === 'Message Finch' && n.enabled) &&
            trace()
              .slice(offset)
              .filter((line) => line === 'cli sessions show').length >= (i ? 2 : 1)
          );
        },
        60000,
        20,
      );
      const readyMs = performance.now() - start;
      const commands = trace().slice(offset);
      history.push(verifySuccessor(home, familiar, history));

      results.push({
        stage: i ? 'resumed' : 'fresh',
        ms: visible,
        ...stages.finish(visible),
        readyMs,
        verifiedMs: performance.now() - start,
        processes: commands.length,
        listed: commands.includes('cli sessions --all'),
      });
      save();
    }
    await finishLaunch(9);
    await launch('reopen');
    await finishLaunch(0);
    save();
    assert(
      verifySuccessor(home, familiar, history.slice(0, -1)) === history.at(-1),
      'Head changed on reopen',
    );
    assert.equal(native.restarts.length, 0, 'Accessibility driver restarted');
  } finally {
    try {
      native.close();
      await stop();
    } finally {
      monitor.close();
    }
    monitor.signal.throwIfAborted();
  }
}

try {
  run('swiftc', ['-O', '-o', driver, 'scripts/native-acceptance/mac/NativeDriver.swift']);
  checkAccessibility(driver);
  async function sample(executable, rows, save) {
    const stages = fixtureStages();
    const fixture = await startModelFixture({ onMessage: stages.request });
    try {
      interrupted.signal.throwIfAborted();
      const home = mkdtempSync(join(out, 'home-'));
      await measure(home, fixture.port, executable, rows, save, stages);
    } finally {
      await fixture.close();
    }
  }
  if (mode === '--paired') {
    await pairedProfiles({
      roots: [baseline, candidate],
      output,
      count: +count,
      cli: resolve(cli),
      engine: resolve(engine),
      target: join(out, 'targets'),
      measure: sample,
    });
  } else {
    assert.equal(mode, undefined);
    run(
      'corepack',
      [
        'pnpm',
        'app:build',
        '--no-bundle',
        ...buildConfig.buildFeatures,
        '--config',
        '{"identifier":"ai.opencoven.chat.performance"}',
      ],
      { env: { ...process.env, CARGO_TARGET_DIR: target } },
    );
    for (let i = 0; i < +count; i++) {
      console.log('Sample', i + 1, 'load', loadavg());
      await sample(binary, results, () => {});
    }
    for (const [stage, budget] of Object.entries(budgets)) {
      const rows = results.filter((r) => r.stage === stage);
      const times = rows.map((r) => r.ms).sort((a, b) => a - b);
      const n = times.length;
      const median = (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2;
      console.log({
        stage,
        n,
        median,
        p95: times[Math.ceil(n * 0.95) - 1],
        maxProcesses: Math.max(...rows.map((r) => r.processes)),
        budget,
      });
    }
    for (const r of results) {
      assert(!r.listed, 'Send listed unrelated sessions');
      assert(
        r.processes > 0 && r.processes <= budgets[r.stage],
        `${r.stage}: ${r.processes} processes, budget ${budgets[r.stage]}`,
      );
    }
  }
} finally {
  if (!mode) console.log(JSON.stringify(results));
  rmSync(out, { recursive: true, force: true });
  interrupted.close();
}
