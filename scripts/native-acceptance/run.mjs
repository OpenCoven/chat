#!/usr/bin/env node
// Drives an installed, published OpenCoven Chat with native input and reads it
// back through the platform accessibility tree and screen reader (#504, #515).
// No WebDriver is attached and nothing runs in the page, so the bytes driven
// are exactly the ones published. The model is the one stand-in (fixture.mjs).
//
//   node scripts/native-acceptance/run.mjs --app <installed binary> --out <dir>
//     --lane <name> [--helper <macOS helper>] [--nvda <nvda.exe>] [--japanese <id> --latin <id>]
//     [--upgrade-from <v0.0.8 MSI> --upgrade-to <this build's MSI> | --upgrade-blocked <why>]

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { accessRow } from './access-row.mjs';
import { ASKING_SOURCE, approvalRows, askingOffRow, askingRowsFor } from './approval.mjs';
import { defaultBrowser, quitBrowsers } from './browser.mjs';
import { App, Native, outline, PLATFORM, screenshot, sleep, until } from './driver.mjs';
import { engineHomeRow } from './engine-home-row.mjs';
import { startModelFixture } from './fixture.mjs';
import { modelRow } from './model-row.mjs';
import { portraitBaseline, portraitRow, reduceMotion } from './portraits.mjs';
import {
  cancelledRunRow,
  fullAccessRow,
  inspectorRow,
  Lane,
  linkCompletionRow,
  linkRows,
  quoteRow,
  Row,
  showFamiliars,
  stopKeyRow,
  switchRow,
  tableRow,
} from './rows.mjs';
import { screenReader } from './speech.mjs';
import { stopRecoveryRow } from './stop-recovery.mjs';
import { storageRow } from './storage.mjs';
import { unavailableRow } from './unavailable-row.mjs';
import { autofillUpgradeRow } from './upgrade.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const { values: options } = parseArgs({
  options: {
    app: { type: 'string' },
    out: { type: 'string' },
    lane: { type: 'string', default: PLATFORM },
    helper: { type: 'string' },
    nvda: { type: 'string' },
    japanese: { type: 'string' },
    latin: { type: 'string' },
    'ime-on': { type: 'string' },
    'ime-off': { type: 'string' },
    facts: { type: 'string' },
    'upgrade-from': { type: 'string' },
    'upgrade-to': { type: 'string' },
    'upgrade-blocked': { type: 'string' },
  },
});
if (!options.app || !options.out) {
  console.error('Usage: run.mjs --app <installed binary> --out <dir> [--lane <name>]');
  process.exit(2);
}
const out = resolve(options.out);
mkdirSync(out, { recursive: true });
const FIRST = 'Astra';
const SECOND = 'Sage';
// Window frames, fitted to the runner's screen once it is known (see below).
const FRAMES = { origin: { x: 40, y: 80 }, wide: { x: 40, y: 80, w: 1400, h: 820 } };

function tryRun(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    return `unavailable (${String(error.stderr || error.message).split('\n')[0]})`;
  }
}

const covenCli = () =>
  PLATFORM === 'windows'
    ? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'OpenCoven', 'Coven', 'coven.exe')
    : join(homedir(), '.local', 'bin', 'coven');

let shots = 0;
const shot = (name) => {
  shots += 1;
  screenshot(join(out, `${String(shots).padStart(2, '0')}-${name}.png`));
};

const modelLog = join(out, 'model-requests.jsonl');
writeFileSync(modelLog, '');
const fixture = await startModelFixture({ log: modelLog });
const logged = () =>
  readFileSync(modelLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.path === '/v1/messages');
const requests = () => logged().length;
const tokens = (name) => logged().filter((entry) => entry.token === name).length;
const models = () => logged().map((entry) => entry.model ?? null);
const steps = (kind) => logged().filter((entry) => entry.step === kind).length;

/**
 * Reads the build's `ASKING_ENABLED` (#573): this checkout for a candidate, which
 * the workflow switched on first when the run asked for `switched-on`, or the
 * published release's tag. `askingRowsFor` decides which rows that means.
 */
function askingInBuild() {
  const mode = process.env.NATIVE_ASKING || 'as-built';
  const tag = process.env.RELEASE || '';
  try {
    let source;
    if (tag) {
      const ref = `refs/tags/${tag}`;
      execFileSync('git', ['fetch', '--quiet', '--depth', '1', 'origin', `${ref}:${ref}`], {
        cwd: repo,
        stdio: 'ignore',
        timeout: 120_000,
      });
      source = execFileSync('git', ['show', `${ref}:${ASKING_SOURCE}`], {
        cwd: repo,
        encoding: 'utf8',
      });
    } else {
      source = readFileSync(join(repo, ASKING_SOURCE), 'utf8');
    }
    return askingRowsFor({ mode, tag, source });
  } catch (error) {
    return askingRowsFor({ mode, tag, error: String(error.message).split('\n')[0] });
  }
}
const asking = askingInBuild();

const native =
  PLATFORM === 'mac'
    ? new Native(options.helper ?? join(here, 'native-mac'), [])
    : PLATFORM === 'windows'
      ? new Native('powershell.exe', [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(here, 'windows', 'serve.ps1'),
        ])
      : new Native('python3', [join(here, 'linux', 'native_driver.py')]);

const env = {
  ...process.env,
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${fixture.port}`,
  ANTHROPIC_API_KEY: 'sk-ant-native-acceptance-fixture',
};
const facts = {
  lane: options.lane,
  evidence: 'native OS-level automation on a fresh CI runner (not hand-run)',
  os: `${process.platform} ${release()}`,
  node: process.version,
  ...(options.facts ? JSON.parse(readFileSync(options.facts, 'utf8').replace(/^\uFEFF/, '')) : {}),
  asking,
};
const rows = [];
const setup = new Row('setup', 'First-run setup through the window');
rows.push(setup);
let child;
let reader;

function spawnApp(logName, app = options.app) {
  const started = spawn(app, [], {
    env,
    detached: PLATFORM !== 'windows',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const appLog = [];
  started.stdout.on('data', (chunk) => appLog.push(String(chunk)));
  started.stderr.on('data', (chunk) => appLog.push(String(chunk)));
  started.on('exit', () => writeFileSync(join(out, logName), appLog.join('')));
  return started;
}

async function attach(started, screen) {
  await until(
    'the app window',
    async () =>
      (await native.call({ cmd: 'target', pid: started.pid })).ok &&
      (await native.call({ cmd: 'windows' })).windows?.length,
    90_000,
    1_000,
  );
  const app = new App(native, started.pid);
  app.screen = screen;
  return app;
}

/** Quits as a person would, so the web view writes its storage out. */
async function quit(app, started, front) {
  await front();
  if (PLATFORM === 'mac') await app.key('q', ['cmd']);
  // X11 keysyms are case sensitive. The Linux helper reports delivery even for an unknown keysym.
  else await app.key(PLATFORM === 'linux' ? 'F4' : 'f4', ['alt']);
  const exited = await until(
    'the app to quit',
    async () => started.exitCode !== null || started.signalCode !== null,
    30_000,
    500,
  )
    .then(() => true)
    .catch(() => false);
  if (!exited) started.kill();
  await sleep(2_000);
  return exited;
}

async function setUp(app) {
  const phase = await until(
    'the setup screen or the chat',
    async () => {
      if (await app.count('heading', 'Set up Coven Chat')) return 'setup';
      if ((await app.all('textbox', /^Message /)).length) return 'chat';
      return null;
    },
    90_000,
    1_000,
  );
  setup.note('first screen', phase);
  if (phase === 'chat')
    throw new Error('The profile already had Coven set up; it is not a fresh profile.');
  await app.click(await app.one('button', 'Install Coven'));
  await until(
    'Install Coven, then its engine',
    async () => {
      const alerts = await app.all('alert');
      const words = alerts
        .map((alert) => [alert.name, ...alert.children.map((c) => c.value ?? c.name)].join(' '))
        .join(' ')
        .trim();
      if (alerts.length && /fail|couldn|error|try again/i.test(words))
        throw new Error(`Setup reported: ${words}`);
      return app.count('heading', 'Coven engine (done)');
    },
    20 * 60_000,
    2_000,
  );
  setup.note('Install Coven', 'Coven and then its engine installed');
  const name = await app.one('textbox', 'Familiar name');
  await app.click(name);
  await app.type(FIRST);
  await app.click(await app.one('button', 'Create familiar'));
  await app.one('textbox', `Message ${FIRST}`, { timeout: 120_000 });
  setup.note('Create familiar', `${FIRST}; the chat opened`);
}

async function drive() {
  const portraits = process.env.NATIVE_PORTRAITS === 'true';
  if (portraits) {
    facts.chatCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    facts.reducedMotion = reduceMotion();
  }
  if (PLATFORM === 'mac') {
    const trust = await native.call({ cmd: 'trust' });
    facts.helperTrust = trust;
    if (!trust.accessibility)
      throw new Error('The helper is not trusted for accessibility on this runner.');
  }
  facts.screens = (await native.call({ cmd: 'screens' })).screens;
  const screen = facts.screens?.[0] ?? { w: 1920, h: 1080 };
  // Room above the window for the inspector drag to leave it, and below for the Dock.
  FRAMES.wide.w = Math.min(1400, screen.w - 80);
  FRAMES.wide.h = Math.min(820, screen.h - 120);
  facts.windowFrame = FRAMES.wide;
  const browser = await defaultBrowser(native);
  facts.defaultBrowser = browser;
  quitBrowsers();

  child = spawnApp('app.log');
  facts.appPid = child.pid;
  let app = await attach(child, screen);
  await app.activate();
  await app.setFrame(FRAMES.wide).catch((error) => setup.note('setFrame', error.message));
  await sleep(2_000);
  writeFileSync(join(out, 'first-tree.txt'), outline(await app.snapshot()).join('\n'));
  shot('first-screen');

  // Started only around the announcement checks (rows.mjs, listen).
  reader = screenReader({ out, nvda: options.nvda });
  facts.screenReader = reader ? reader.name : 'none available';
  await app.activate();

  const save = (name, text) => writeFileSync(join(out, name), text);
  const lane = new Lane({
    app,
    native,
    requests,
    tokens,
    steps,
    reader,
    shot,
    save,
    cli: covenCli(),
    frames: FRAMES,
  });
  const stage = process.env.PORTRAIT_STAGE;
  if (stage) {
    facts.harnessCommit = facts.chatCommit;
    facts.installedExeSha256 = createHash('sha256').update(readFileSync(options.app)).digest('hex');
    if (stage === 'before') {
      if (facts.release !== 'v0.1.5') throw new Error('Expected the published baseline');
      facts.chatCommit = 'c2660d455592a88ec730394bc0dac0b177d3b8f3';
    } else {
      const before = JSON.parse(readFileSync(join(out, 'before', 'results.json'), 'utf8'));
      if (
        !facts.release?.startsWith('candidate ') ||
        before.rows.find((r) => r.id === 'portrait-baseline')?.status !== 'observed' ||
        before.facts.installedExeSha256 === facts.installedExeSha256 ||
        before.facts.installerSha256 === facts.installerSha256
      )
        throw new Error(
          'The upgrade requires an observed published baseline and a distinct installed candidate',
        );
      facts.beforeInstallerSha256 = before.facts.installerSha256;
      facts.profile = 'Retained v0.1.5 runner profile';
    }
  }
  if (stage === 'after') {
    // A published profile can need a newer engine before Chat will open its saved replies.
    const update = await until(
      'the retained chat or its engine update',
      async () => {
        const [button] = await app.all('button', 'Update the engine');
        if (button?.enabled) return { button };
        return (await app.all('textbox', /^Message /)).length ? { button: null } : null;
      },
      90_000,
    );
    if (update.button) {
      await app.click(update.button);
      setup.note('Update the engine', 'Requested through the retained profile setup window');
      await app.one('textbox', /^Message /, { timeout: 20 * 60_000 });
    }
  } else await setUp(app);
  // This observer runs after packaging. Read the version from the installed About panel.
  await app.click(await app.one('button', 'Open settings'));
  await app.one('dialog', 'Settings');
  const about =
    (await app.all('button', 'About', { within: ['dialog', 'Settings'] }))[0] ??
    (await app.one('tab', 'About', { within: ['dialog', 'Settings'] }));
  await app.click(about);
  await app.one('heading', 'About', { within: ['dialog', 'Settings'], first: true });
  const dialog = await app.one('dialog', 'Settings');
  const lines = outline(dialog, 0, [], 9000);
  writeFileSync(join(out, 'about-tree.txt'), lines.join('\n'));
  shot('about-version');
  // WebKit and UI Automation can split "Version " and the number across text nodes.
  // Keep the original tree and screenshot so the independent audit can check either.
  const text = [];
  function collect(node) {
    if (node.name) text.push(node.name);
    if (typeof node.value === 'string' && node.value !== node.name) text.push(node.value);
    for (const child of node.children) collect(child);
  }
  collect(dialog);
  const version = text.join(' ').match(/\bVersion\s+(\d+\.\d+\.\d+)\b/);
  facts.installedAboutVersion = version?.[1] ?? null;
  facts.aboutObserverCommit = process.env.GITHUB_SHA;
  await app.click(await app.one('button', 'Close settings'));
  await app.gone('dialog', 'Settings');
  if (process.env.ABOUT_ONLY === '1') {
    if (!(await quit(app, child, () => lane.front()))) throw new Error('Installed Chat did not quit');
    return;
  }
  shot('chat-open');
  if (portraits) {
    facts.covenVersion = execFileSync(covenCli(), ['--version'], { encoding: 'utf8' }).trim();
    if (stage === 'before') {
      rows.push(await portraitBaseline(lane, out));
      if (!(await quit(app, child, () => lane.front())))
        throw new Error('Published Chat did not quit');
      return;
    }
    rows.push(
      await portraitRow(
        lane,
        out,
        async () => {
          if (!(await quit(lane.app, child, () => lane.front())))
            throw new Error('Graceful quit failed');
          child = spawnApp('portrait-relaunch.log');
          lane.app = await attach(child, screen);
          await lane.app.activate();
          await lane.app.setFrame(FRAMES.wide);
        },
        stage === 'after',
      ),
    );
    return;
  }
  rows.push(...(await linkRows(lane, FIRST, browser)));
  rows.push(await linkCompletionRow(lane, FIRST, fixture.finishReview));
  rows.push(await tableRow(lane, FIRST, FRAMES));
  const ime = options.japanese
    ? {
        japanese: options.japanese,
        latin: options.latin,
        on: options['ime-on'],
        off: options['ime-off'],
      }
    : null;
  rows.push(await quoteRow(lane, FIRST, ime));
  rows.push(await inspectorRow(lane, FIRST, FRAMES));

  // A second familiar for row 4. If it never reaches the rail, row 4 is not
  // run and says why; rows 7 and 8 still run.
  let second = false;
  try {
    setup.note(
      `${SECOND} created with the installed CLI`,
      tryRun(covenCli(), ['familiars', 'create', '--json', '--', SECOND]),
    );
    await lane.front();
    await lane.reset();
    await showFamiliars(lane, setup);
    await app.click(await app.one('button', 'Refresh Coven'));
    await app.one('button', SECOND, { timeout: 30_000 });
    second = true;
  } catch (error) {
    setup.note(`${SECOND} did not reach the rail`, error.message);
    shot('second-familiar-failure');
  }
  if (second) rows.push(await switchRow(lane, FIRST, SECOND));
  else {
    const skipped = new Row('504-4', 'Chat-switch isolation');
    skipped.error = `not run: ${SECOND} did not reach the familiars rail`;
    rows.push(skipped);
  }
  await lane.front();
  await lane.reset();
  rows.push(await cancelledRunRow(lane, FIRST));
  // Published releases before v0.1.2 don't have these changes.
  if (!/^v0\.(?:0\.[0-9]+|1\.[01])(?:[-+]|$)/.test(facts.release ?? process.env.RELEASE ?? '')) {
    await lane.front();
    await lane.reset();
    rows.push(await engineHomeRow(lane, FIRST, models));
    await lane.front();
    await lane.reset();
    rows.push(await unavailableRow(lane, FIRST));
    await lane.front();
    await lane.reset();
    rows.push(await accessRow(lane, FIRST));
    await lane.front();
    await lane.reset();
    rows.push(await modelRow(lane, FIRST, models));
    await lane.front();
    await lane.reset();
    rows.push(await stopKeyRow(lane, FIRST));
  }

  // Asking for permission (#542, #573), last of the rows that send: its turns
  // write real files and leave requests in the thread. From v0.0.10 on, chats
  // run with full access (#576), so the full-access row takes its place.
  await lane.front();
  await lane.reset();
  if (!/^v0\.0\.[0-9](?:[-+]|$)/.test(facts.release ?? process.env.RELEASE ?? '')) {
    if (asking.mode !== 'as-built')
      setup.note('asking mode', `${asking.mode} ignored: this build runs chats with full access`);
    rows.push(await fullAccessRow(lane, second ? SECOND : FIRST));
  } else if (asking.rows === 'asking') rows.push(...(await approvalRows(lane, FIRST)));
  else if (asking.rows === 'asking-off') rows.push(await askingOffRow(lane, FIRST));
  else {
    const unknown = new Row('asking', 'Asking for permission, as built');
    unknown.error = `not run: could not tell whether this build asks (${asking.reason})`;
    rows.push(unknown);
  }
  // Budgeted engine histories shipped with the v0.1.4 candidate.
  if (!/^v0\.(?:0\.\d+|1\.[0-3])(?:[-+]|$)/.test(process.env.RELEASE || '')) {
    facts.stopRuntime = tryRun(lane.cli, ['--version']);
    const relaunch = async () => {
      if (!(await quit(app, child, () => lane.front())))
        throw new Error('Chat did not quit normally');
      child = spawnApp('stop-recovery-relaunch.log');
      app = await attach(child, screen);
      lane.app = app;
      await app.activate();
      await app.setFrame(FRAMES.wide);
    };
    for (const first of [false, true]) {
      await lane.reset();
      rows.push(await stopRecoveryRow(lane, { first, relaunch, log: logged }));
    }
  }
  shot('before-quit');

  setup.note('app quit by its own shortcut', await quit(app, child, () => lane.front()));
  rows.push(await storageRow());

  // Row 578 (Windows): last, because it installs v0.0.8 over this build.
  if (options['upgrade-blocked']) {
    const blocked = new Row('578', 'Autofill an earlier version saved is cleared on upgrade');
    blocked.block('staging', options['upgrade-blocked']);
    rows.push(blocked);
  } else if (PLATFORM === 'windows' && options['upgrade-from'] && options['upgrade-to']) {
    // Row 578 starts v0.0.8 from its own folder, which differs once the product name changed.
    const launch = async (logName, app = options.app) => {
      const started = spawnApp(logName, app);
      const shown = await attach(started, screen);
      await shown.activate();
      await shown.setFrame(FRAMES.wide).catch(() => undefined);
      await sleep(2_000);
      return { app: shown, child: started };
    };
    // v0.0.8 cannot reliably resume a session left by the newer runtime.
    const upgradeFamiliar = 'Lark';
    execFileSync(covenCli(), ['familiars', 'create', '--json', '--', upgradeFamiliar]);
    rows.push(
      await autofillUpgradeRow({
        from: { path: options['upgrade-from'], label: 'published msi v0.0.8' },
        to: { path: options['upgrade-to'], label: options.lane },
        exe: options.app,
        installedSha: facts.installedExeSha256,
        launch,
        quit: (shown, started) => quit(shown, started, () => shown.activate()),
        native,
        shot,
        out,
        slowRequests: () => tokens('slow'),
        familiars: [upgradeFamiliar, FIRST],
      }),
    );
  }
}

try {
  await drive();
} catch (error) {
  setup.error = error.message;
  setup.note('error', error.message);
  shot('setup-failure');
} finally {
  await reader?.stop?.();
  if (child && child.exitCode === null) child.kill();
  native.close();
  writeFileSync(join(out, 'helper-stderr.txt'), native.stderr.join(''));
  await fixture.close();
}

facts.modelRequests = requests();
facts.helperRestarts = native.restarts;
const report = {
  facts,
  rows: rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: row.status,
    error: row.error,
    observations: row.observations,
  })),
};
writeFileSync(join(out, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);

const lines = [`# Native acceptance: ${options.lane}`, '', '| Row | Status |', '| --- | --- |'];
for (const row of report.rows) lines.push(`| ${row.id} ${row.title} | ${row.status} |`);
lines.push('', '## Facts', '', '```json', JSON.stringify(facts, null, 2), '```', '');
for (const row of report.rows) {
  lines.push(`## ${row.id}: ${row.title} (${row.status})`, '');
  if (row.error) lines.push(`Error: ${row.error}`, '');
  for (const { label, value, expected, ok, blocked } of row.observations) {
    const shown = typeof value === 'string' ? value : JSON.stringify(value);
    const mark = blocked ? 'blocked' : ok === undefined ? 'note' : ok ? 'ok' : 'FAILED';
    lines.push(
      `- [${mark}] ${label}: \`${String(shown).slice(0, 600).replaceAll('`', "'")}\`${expected === undefined ? '' : ` (expected \`${JSON.stringify(expected)}\`)`}`,
    );
  }
  lines.push('');
}
writeFileSync(join(out, 'results.md'), lines.join('\n'));
console.log(lines.join('\n'));
process.exit(
  report.rows.every((row) => row.status === 'observed' || row.status.startsWith('partly blocked'))
    ? 0
    : 1,
);
