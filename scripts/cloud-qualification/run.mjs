// Usage and acceptance limits in docs/remote-screens.md. macOS local test only.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { prepareMacosKeychainSession } from '../phase1-macos-keychain.mjs';
import { desktop } from './desktop.mjs';
import { build, certificates, profile } from './native.mjs';

process.umask(0o077);
const seconds = Number(process.argv[3] ?? 14400);
if (
  process.platform !== 'darwin' ||
  !process.argv[2] ||
  !Number.isSafeInteger(seconds) ||
  seconds < 3 ||
  seconds > 21600
)
  throw Error('On macOS supply an Agents checkout and optionally 3 to 21600 seconds');
const competing = process.argv[4] === '--competing-typecheck';
if (process.argv.length > 5 || (process.argv[4] && (!competing || seconds !== 180)))
  throw Error('The competing typecheck is only for a 180-second diagnostic');
const agents = resolve(process.argv[2]);
const dir = mkdtempSync('/tmp/chat-qa-');
const id = randomBytes(10).toString('hex');
const service = `ai.opencoven.chat.qa.x${id}`;
const output = `.artifacts/cloud/${id}`;
mkdirSync(output, { recursive: true });
const cleanup = [() => rmSync(dir, { recursive: true, force: true })];
const file = (name) => join(dir, name);
const read = (name) => readFileSync(file(name), 'utf8');
const stats = () => JSON.parse(read('stats.json'));
const report = { seconds, competing, phases: [], samples: [], passed: false };
function save() {
  const target = join(output, 'report.json');
  writeFileSync(`${target}.tmp`, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(`${target}.tmp`, target);
}
function step(label) {
  console.log(new Date().toISOString(), label);
  report.phases.push({ label, at: Date.now() });
  save();
}
async function until(test, limit = 15000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    if (test()) return;
    await wait(50);
  }
  throw Error('timeout');
}
async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  child.kill();
  await until(() => child.exitCode !== null || child.signalCode, 15000).catch(() =>
    child.kill('SIGKILL'),
  );
}
// An OS snapshot can time out during competing disk activity. Retry the
// complete snapshot once, never reuse old values or reset the gap deadline.
function snapshot(collect) {
  try {
    return collect();
  } catch {
    report.snapshotRetries = (report.snapshotRetries ?? 0) + 1;
    return collect();
  }
}
let gatewayPid;
function sample(main, renderer) {
  report.samples.push(snapshot(() => collectSample(main, renderer)));
  if (report.samples.length % 15 === 0) save();
}
function collectSample(main, renderer) {
  const rows = execFileSync(
    '/bin/ps',
    ['-p', `${main},${renderer},${gatewayPid}`, '-o', 'pid=,rss=,%cpu=,time='],
    { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] },
  )
    .trim()
    .split('\n');
  // Request only numeric descriptors for these processes, never socket names.
  const descriptors = execFileSync(
    '/usr/sbin/lsof',
    ['-bnP', '-a', '-p', `${main},${renderer},${gatewayPid}`, '-Fpf'],
    { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] },
  ).split(/^p/m);
  function data(pid) {
    const fds = descriptors
      .find((section) => section.startsWith(`${pid}\n`))
      ?.match(/^f\d+/gm)?.length;
    if (!fds) throw Error('Descriptor observation unavailable');
    const row = rows.map((line) => line.trim().split(/\s+/)).find(([id]) => Number(id) === pid);
    if (!row) throw Error('process lost');
    return { fds, rssKiB: Number(row[1]), cpuPercent: Number(row[2]), cpuTime: row[3] };
  }
  return {
    at: Date.now(),
    app: data(main),
    webview: data(renderer),
    service: data(gatewayPid),
    gateway: stats(),
  };
}

// Check only the metadata of this build's unique service, always naming
// the disposable Keychain. No password output or default search list.
function checkSession(home, keychainPath, expected) {
  if (!keychainPath || dirname(resolve(keychainPath)) !== join(home, 'Library', 'Keychains')) {
    throw Error('Missing isolated Keychain');
  }
  const result = spawnSync(
    '/usr/bin/security',
    ['find-generic-password', '-s', service, keychainPath],
    {
      env: { HOME: home, CFFIXED_USER_HOME: home },
      stdio: 'ignore',
      timeout: 10000,
    },
  );
  if (result.error || result.status !== (expected ? 0 : 44))
    throw Error('Session metadata mismatch');
}

// macOS can pause a monotonic clock during sleep. Check both elapsed
// clocks on each controller sample, including the trailing interval.
function sampleGap(previous, current) {
  const gap = Math.max(current.tick - previous.tick, current.wall - previous.wall);
  if (!Number.isFinite(gap) || gap >= 8000) throw Error('Controller sample gap');
  return gap;
}

async function browserLogin(origin) {
  const spki = new X509Certificate(read('cert.pem')).publicKey.export({
    type: 'spki',
    format: 'der',
  });
  const digest = createHash('sha256').update(spki).digest('base64');
  const browser = await chromium.launch({
    args: [`--ignore-certificate-errors-spki-list=${digest}`],
  });
  cleanup.push(() => browser.close());
  return async (address, role) => {
    const url = new URL(address);
    if (
      url.origin !== origin ||
      !['/user_management/authorize', '/user_management/sessions/logout'].includes(url.pathname)
    )
      throw Error('Unexpected handoff');
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.route(`${origin}/user_management/authorize**`, (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        return route.continue({
          headers: { ...route.request().headers(), 'x-qualification': read('browser.key').trim() },
        });
      });
      const response = await page.goto(address);
      if (!response.ok()) throw Error('browser refused');
      if (url.pathname.endsWith('authorize')) {
        if (role === 'Interrupt') return;
        await page.getByRole('button', { name: role, exact: true }).click();
        await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/callback\?/);
      }
    } finally {
      await context.close();
    }
  };
}

// The local fixture renews on a scale of minutes. Check progress throughout
// the measured interval, without counting sign-in or post-soak activity.
function renewalProgress(samples) {
  const summary = {};
  for (const key of ['renewals', 'refreshes']) {
    const first = samples[0];
    let last = first.at;
    let count = first.gateway[key];
    let maxGapMs = 0;
    for (const { at, gateway } of samples) {
      if (!Number.isSafeInteger(gateway[key]) || gateway[key] < count || at < last)
        throw Error('Invalid renewal counter');
      maxGapMs = Math.max(maxGapMs, at - last);
      if (gateway[key] > count) last = at;
      count = gateway[key];
    }
    const delta = count - first.gateway[key];
    if (!delta || maxGapMs >= 900000) throw Error('Renewal stalled');
    summary[key] = { delta, maxGapMs };
  }
  return summary;
}

async function run() {
  console.log('Local evidence', output);
  step('preflight');
  const config = profile(dir);
  certificates(dir);
  step('offline-desktop');
  const studioPeers = await desktop(dir, `chat-${id}`, cleanup);
  const labPeers = await desktop(dir, `lab-${id}`, cleanup, true);
  const connections = () => studioPeers() + labPeers();
  const idle = () => {
    const gateway = stats();
    return (
      gateway.activeDownstreams === 0 &&
      gateway.activeUpstreams === 0 &&
      gateway.activeControllers === 0 &&
      gateway.activeStreams === 0 &&
      gateway.pendingStreams === 0 &&
      connections() === 0
    );
  };
  step('gateway');
  const gateway = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--conditions=react-server',
      'scripts/fixtures/cloud-qualification.ts',
      '--local-qualification',
      dir,
      '--database',
    ],
    {
      cwd: agents,
      env: {
        HOME: dir,
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        DOCKER_CONFIG: process.env.DOCKER_CONFIG || join(process.env.HOME, '.docker'),
        DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
      },
      stdio: 'ignore',
    },
  );
  cleanup.push(async () => {
    await stop(gateway);
    if (gateway.exitCode !== 0) throw Error('Gateway teardown failed');
  });
  await until(() => existsSync(file('ready.json')) || gateway.exitCode !== null, 180000);
  if (!stats().migrations) throw Error('Postgres required');
  gatewayPid = gateway.pid;
  const origin = `https://127.0.0.1:${JSON.parse(read('ready.json')).port}`;
  step('debug-build');
  const executable = await build({ dir, service, origin, seconds });
  step('isolated-keychain');
  const session = prepareMacosKeychainSession({ home: config.cwd });
  cleanup.push(() => session.close());
  checkSession(config.cwd, session.keychainPath, false);
  step('keychain-empty');
  const login = await browserLogin(origin);
  const awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], {
    stdio: 'ignore',
  });
  cleanup.push(() => stop(awake));
  let app,
    renderer,
    role,
    timer,
    restarted = false;
  let interruptedLogin = false;
  let lastSample, soakStart;
  function sampleSoak() {
    sample(app.pid, renderer);
    const current = { tick: performance.now(), wall: Date.now() };
    if (lastSample) {
      report.maxSampleGapMs = Math.max(report.maxSampleGapMs ?? 0, sampleGap(lastSample, current));
    }
    lastSample = current;
  }
  const done = Promise.withResolvers();
  const fail = (source) => {
    if (disposing || report.failure) return;
    // Fixed categories only. Process errors can include paths or arguments.
    report.failure = { source, at: Date.now() };
    done.reject(Error('local verification failed'));
  };
  cleanup.push(async () => {
    clearInterval(timer);
    await stop(app);
  });
  const exited = () => fail('app exit');
  const launch = () => {
    if (disposing) return;
    app = spawn(executable, [], config);
    app.on('error', () => fail('app error'));
    app.once('exit', exited);
  };
  const command = async (action) => {
    writeFileSync(file('next'), JSON.stringify({ action }));
    renameSync(file('next'), file('command.json'));
    await until(() => !existsSync(file('command.json')));
  };
  async function event({ kind, value, pid, remaining, replaced, controls, ticks, elapsedMs }) {
    switch (kind) {
      case 'renderer':
        renderer = pid;
        sample(app.pid, renderer);
        return restarted ? 'restored' : 'new';
      case 'browserClosed':
        await until(() => interruptedLogin);
        break;
      case 'resize':
        break;
      case 'role':
        role = value;
        break;
      case 'phase':
        step(value);
        break;
      case 'metric':
        report.phases.push({ ...value, at: Date.now() });
        save();
        break;
      case 'inputState':
        studioPeers.checkInput(value);
        step(`input-${value}`);
        break;
      case 'command':
        await command(value);
        break;
      case 'screenshot':
        writeFileSync(
          join(output, role === 'Second' ? 'lab.png' : 'studio.png'),
          Buffer.from(value, 'base64'),
        );
        break;
      case 'observation': {
        sample(app.pid, renderer);
        const record = report.samples.pop();
        const expected = value === 'connected' ? 1 : 0;
        if (
          expected
            ? record.gateway.activeStreams !== 1 ||
              record.gateway.activeDownstreams !== 1 ||
              record.gateway.activeUpstreams !== 1 ||
              connections() !== 1
            : !idle()
        )
          throw Error('stream count');
        report.observations ??= [];
        report.observations.push({ ...record, phase: value, remaining, replaced, controls, ticks });
        save();
        break;
      }
      case 'idle':
        await until(() => idle());
        break;
      case 'restart':
        if (restarted) throw Error('repeat');
        checkSession(config.cwd, session.keychainPath, true);
        step('keychain-session-present');
        restarted = true;
        setImmediate(() => {
          if (disposing) return;
          app.off('exit', exited);
          stop(app)
            .then(launch)
            .catch(() => fail('app restart'));
        });
        break;
      case 'start':
        soakStart = report.samples.length;
        sampleSoak();
        if (competing) {
          const startWork = setTimeout(() => {
            step('typecheck-start');
            const child = spawn(
              process.execPath,
              ['node_modules/typescript/bin/tsc', '--noEmit', '--project', 'tsconfig.json'],
              {
                stdio: 'ignore',
                timeout: 120000,
                env: { PATH: process.env.PATH, HOME: dir },
              },
            );
            cleanup.push(() => stop(child));
            child.once('error', () => fail('typecheck launch'));
            child.once('exit', (code) => {
              if (code !== 0) fail('typecheck exit');
              else {
                report.workloadCompleted = true;
                step('typecheck-finish');
              }
            });
          }, 30000);
          cleanup.push(() => clearTimeout(startWork));
        }
        timer = setInterval(() => {
          try {
            sampleSoak();
          } catch (error) {
            fail(error.message === 'Controller sample gap' ? 'controller gap' : 'snapshot');
          }
        }, 4000);
        break;
      case 'finish':
        clearInterval(timer);
        if (
          (competing && !report.workloadCompleted) ||
          !lastSample ||
          !Number.isFinite(value.elapsedMs) ||
          !Number.isFinite(value.excludedMs) ||
          value.excludedMs < 0 ||
          value.elapsedMs - value.excludedMs < seconds * 1000 ||
          !Number.isFinite(value.gap) ||
          value.gap >= 8000
        )
          throw Error('Invalid frame observations');
        sampleSoak();
        report.frames = value;
        if (seconds >= 3600) report.progress = renewalProgress(report.samples.slice(soakStart));
        save();
        break;
      case 'recovery': {
        sample(app.pid, renderer);
        const record = report.samples.pop();
        if (!idle()) throw Error('stream leak');
        report.recovery ??= [];
        report.recovery.push({
          ...record,
          secondsAfterLogout: value,
          elapsedMs,
          replaced,
          remaining,
          controls,
        });
        if (value === 15) report.afterLogout = record;
        save();
        break;
      }
      case 'done':
        await until(() => stats().logouts >= 5 && idle());
        if (!restarted || !report.frames) throw Error('Incomplete rehearsal');
        checkSession(config.cwd, session.keychainPath, false);
        step('keychain-session-cleared');
        report.gateway = stats();
        if (seconds >= 3600 && (!report.gateway.renewals || !report.gateway.refreshes))
          throw Error('renewal');
        done.resolve();
        break;
      default:
        throw Error('unknown event');
    }
    return 'ok';
  }
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => socket.destroy());
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (s) => {
      data += s;
      if (data.length > 2000000) socket.destroy();
    });
    socket.on('end', async () => {
      try {
        const message = JSON.parse(data);
        if (message.browser) {
          // The native listener processes the browser request after handoff returns.
          socket.end('ok');
          step('browser');
          const choice = role;
          await login(message.browser, choice);
          if (choice === 'Interrupt') interruptedLogin = true;
          step('returned');
        } else {
          socket.end(await event(message.event));
        }
      } catch {
        socket.destroy();
        fail('rehearsal event');
      }
    });
  });
  server.listen(file('ipc'));
  await once(server, 'listening');
  cleanup.push(() => server.close());
  const watchdog = setTimeout(() => fail('watchdog'), (seconds + 650) * 1000);
  cleanup.push(() => clearTimeout(watchdog));
  step('native');
  gateway.on('exit', () => fail('gateway exit'));
  launch();
  await done.promise;
  step('verified');
}
let interrupted = false;
let disposing = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    interrupted = true;
    process.exitCode = 1;
    report.failure ??= { source: signal, at: Date.now() };
    try {
      save();
    } catch {
      // A full disk must not prevent cleanup.
      console.error('Could not save the interruption record');
    }
    finish().finally(() => process.exit(1));
  });
// A signal can stop a child while the main promise is still awaiting it.
// Join that cleanup rather than racing two teardown passes.
let teardown;
function finish() {
  disposing = true;
  teardown ??= dispose();
  return teardown;
}
async function dispose() {
  while (cleanup.length) {
    try {
      await cleanup.pop()();
    } catch {
      process.exitCode = 1;
      console.error('Check local teardown for', id);
    }
  }
}
try {
  await run();
} catch {
  process.exitCode = 1;
  console.error('Stopped during', report.phases.at(-1)?.label);
  if (report.phases.at(-1)?.label === 'debug-build')
    console.error('Check the locked Cargo and Vite builds, QA adapter anchors and toolchains.');
} finally {
  await finish();
  report.passed = !interrupted && !process.exitCode;
  save();
  console.log('Passed', report.passed, 'Evidence', output);
}
