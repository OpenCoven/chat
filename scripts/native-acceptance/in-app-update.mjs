#!/usr/bin/env node
// Updates an installed, published Coven Chat from inside its own window: Chat
// finds the published release, a person chooses Restart to update, and the new
// version opens with the same chats. The lane scripts install the earlier
// release and start this file in place of run.mjs when LANE_DRIVER names it.
//
//   UPDATE_TO=<x.y.z the feed serves> node scripts/native-acceptance/in-app-update.mjs
//     --app <installed binary> --out <dir> --lane <name> [--helper <macOS helper>] [--facts <json>]
//
// It changes the profile and the installed app of the user who runs it. Use a
// disposable runner. The model is a local stand-in; everything else is real.

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  App,
  familiarRow,
  Native,
  outline,
  PLATFORM,
  screenshot,
  sleep,
  until,
  walk,
} from './driver.mjs';
import { startModelFixture } from './fixture.mjs';
import { covenCli } from './installed-cli.mjs';
import { closeSettings, Lane, Row, refreshLocalData, showFamiliars } from './rows.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// The lanes also pass run.mjs's screen reader and input method options.
const { values: options } = parseArgs({
  strict: false,
  options: {
    app: { type: 'string' },
    out: { type: 'string' },
    lane: { type: 'string', default: PLATFORM },
    helper: { type: 'string' },
    facts: { type: 'string' },
  },
});
const target = process.env.UPDATE_TO ?? '';
if (!options.app || !options.out || !/^\d+\.\d+\.\d+$/.test(target)) {
  console.error('Usage: UPDATE_TO=<x.y.z> in-app-update.mjs --app <installed binary> --out <dir>');
  process.exit(2);
}
const out = resolve(options.out);
mkdirSync(out, { recursive: true });
const facts = {
  lane: options.lane,
  evidence: 'native OS-level automation on a fresh CI runner (not hand-run)',
  ...(options.facts ? JSON.parse(readFileSync(options.facts, 'utf8').replace(/^\uFEFF/, '')) : {}),
  updateTo: target,
};
const from = String(facts.release ?? '').replace(/^v/, '');
const FAMILIARS = ['Astra', 'Sage'];
const DRAFT = 'An unsent draft before the update';
const FRAME = { x: 40, y: 80, w: 1400, h: 820 };
const proofs = FAMILIARS.map(() => `proof-${randomBytes(12).toString('hex')}`);

let shots = 0;
const shot = (name) => {
  shots += 1;
  screenshot(join(out, `${String(shots).padStart(2, '0')}-${name}.png`));
};
const run = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const powershell = (script) =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
const digest = () => createHash('sha256').update(readFileSync(options.app)).digest('hex');

/** The version the installed copy declares to the system, not what its window says. */
function installedVersion() {
  if (PLATFORM === 'mac')
    return run('defaults', [
      'read',
      join(dirname(dirname(options.app)), 'Info'),
      'CFBundleShortVersionString',
    ]);
  if (PLATFORM === 'windows')
    return powershell(`(Get-Item -LiteralPath '${options.app}').VersionInfo.ProductVersion`);
  // An AppImage keeps its file name through an update, so only its bytes tell.
  if (options.app.endsWith('.AppImage')) return null;
  const name = run('dpkg', ['-S', options.app]).split(':')[0];
  return run('dpkg-query', ['-W', name]).split(/\s+/)[1];
}

/** The published release's own digest for this installer, for the AppImage. */
async function publishedDigest(suffix) {
  const url = `https://github.com/OpenCoven/chat/releases/download/v${target}/SHA256SUMS`;
  const sums = await (await fetch(url)).text();
  return sums
    .split('\n')
    .find((line) => line.endsWith(suffix))
    ?.split(/\s+/)[0];
}

/** Every running copy of Chat, by process id. */
function running() {
  try {
    if (PLATFORM === 'windows')
      return powershell(
        'Get-CimInstance Win32_Process -Filter "Name=\'opencoven-chat.exe\'" | ForEach-Object { $_.ProcessId }',
      )
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);
    return run('ps', ['-axo', 'pid=,comm='])
      .split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(.*)$/))
      .filter((found) => found && /^opencoven-chat/.test(basename(found[2])))
      .map((found) => Number(found[1]));
  } catch {
    return [];
  }
}

const fixture = await startModelFixture({ log: join(out, 'model-requests.jsonl') });
const env = {
  ...process.env,
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${fixture.port}`,
  ANTHROPIC_API_KEY: 'sk-ant-native-acceptance-fixture',
};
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

const rows = [];
let lane;
let child;
let current;

function launch(logName) {
  const started = spawn(options.app, [], {
    env,
    detached: PLATFORM !== 'windows',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  for (const stream of [started.stdout, started.stderr])
    stream.on('data', (chunk) => log.push(String(chunk)));
  // The updated copy inherits these pipes, so the log is written as it stands.
  started.saveLog = () => writeFileSync(join(out, logName), log.join(''));
  return started;
}

async function attach(pid) {
  await until(
    'the app window',
    async () =>
      (await native.call({ cmd: 'target', pid })).ok &&
      (await native.call({ cmd: 'windows' })).windows?.length,
    120_000,
    1_000,
  );
  current = pid;
  const app = new App(native, pid);
  app.screen = (await native.call({ cmd: 'screens' })).screens?.[0] ?? { w: 1920, h: 1080 };
  await app.activate();
  await app.setFrame(FRAME).catch(() => undefined);
  await sleep(2_000);
  return app;
}

const words = (root) =>
  [...walk(root)]
    .map((node) => [node.name, node.value, node.raw.text].filter(Boolean).join(' '))
    .join('\n');
const windowText = async () => words(await lane.app.snapshot());

async function row(id, title, work) {
  const result = new Row(id, title);
  rows.push(result);
  try {
    await work(result);
  } catch (error) {
    result.error = error.message;
    shot(`${id}-failure`);
    writeFileSync(
      join(out, `${id}-tree.txt`),
      outline(await lane?.app.snapshot().catch(() => null)).join('\n'),
    );
  }
  if (result.status !== 'observed') throw new Error(`${id}: ${result.error ?? result.status}`);
}

async function openAbout() {
  await lane.app.click(await lane.app.one('button', /^Open settings/));
  await lane.app.click(await lane.app.one('button', 'About', { timeout: 15_000 }));
}

async function choose(name) {
  await showFamiliars(lane);
  await lane.app.chooseFamiliar(name, { timeout: 45_000 });
  await lane.composer(name);
}

async function drive() {
  child = launch('app.log');
  const app = await attach(child.pid);
  const frames = { origin: { x: 40, y: 80 }, wide: FRAME };
  lane = new Lane({ app, native, shot, cli: covenCli(), frames, save: () => undefined });

  await row('update-1', 'The earlier release is set up with two chats', async (seen) => {
    seen.note('installed version', installedVersion());
    seen.note('installed file sha256', digest());
    await app.click(await app.one('button', 'Install Coven', { timeout: 120_000 }));
    await until(
      'Coven and its engine',
      () => app.count('heading', 'Coven engine (done)'),
      20 * 60_000,
      2_000,
    );
    await app.click(await app.one('textbox', 'Familiar name'));
    await app.type(FAMILIARS[0]);
    await app.click(await app.one('button', 'Create familiar'));
    await app.one('textbox', `Message ${FAMILIARS[0]}`, { timeout: 120_000 });
    lane.cli = covenCli();
    run(lane.cli, ['familiars', 'create', '--json', '--', FAMILIARS[1]]);
    await refreshLocalData(app);
    await showFamiliars(lane);
    await app.one('button', familiarRow(FAMILIARS[1]), { timeout: 45_000 });
    for (const [index, name] of FAMILIARS.entries()) {
      await choose(name);
      await lane.send(name, `[[remember]] ${proofs[index]}`, 'heading', 'Marker saved');
      seen.check(
        `${name}'s message is in the window`,
        (await windowText()).includes(proofs[index]),
      );
    }
    await app.click(await lane.composer(FAMILIARS[1]));
    await app.type(DRAFT);
    seen.expect('unsent draft', await lane.composerValue(FAMILIARS[1]), DRAFT);
    shot('before-update');
  });

  const before = { pids: running(), digest: digest() };
  await row('update-2', 'Chat finds the published update by itself', async (seen) => {
    seen.note('running copies of Chat', before.pids);
    await openAbout();
    // Chat looks by itself a few seconds after it opens. Nothing here asks it to.
    await until(
      `version ${target} to be offered`,
      async () => (await windowText()).includes(`Version ${target} is available`),
      30_000,
    );
    if (from)
      seen.check(
        'it names the installed version',
        (await windowText()).includes(`You have ${from}.`),
      );
    shot('update-offered');
  });

  await row('update-3', 'Restart to update installs it and opens the new version', async (seen) => {
    const pressed = Date.now();
    await app.click(await app.one('button', 'Restart to update'));
    await until(
      'the earlier copy to close',
      () => {
        const busy = running();
        return before.pids.every((pid) => !busy.includes(pid));
      },
      15 * 60_000,
      1_000,
    );
    seen.note('seconds until the earlier copy closed', Math.round((Date.now() - pressed) / 1000));
    const [next] = await until(
      'the new copy to start by itself',
      () => {
        const found = running().filter((pid) => !before.pids.includes(pid));
        return found.length ? found : null;
      },
      5 * 60_000,
      1_000,
    );
    seen.note('seconds until the new copy started', Math.round((Date.now() - pressed) / 1000));
    lane.app = await attach(next);
    await lane.app.one('textbox', /^Message /, { timeout: 180_000 });
    shot('after-update');
    seen.check('the installed file changed', digest() !== before.digest, digest());
    if (options.app.endsWith('.AppImage'))
      seen.expect(
        'it is the published AppImage',
        digest(),
        await publishedDigest('_amd64.AppImage'),
      );
    else seen.expect('installed version', installedVersion(), target);
    seen.check('running copies of Chat', running().length === 1, running());
    if (PLATFORM === 'mac') {
      const bundle = dirname(dirname(dirname(options.app)));
      run('codesign', ['--verify', '--deep', '--strict', bundle]);
      seen.note('codesign --verify', 'valid');
    }
    if (PLATFORM === 'windows') {
      const entries = JSON.parse(
        powershell(
          "ConvertTo-Json -Compress @(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Coven Chat' } | Select-Object DisplayName,DisplayVersion)",
        ),
      );
      seen.expect(
        'Windows lists one Coven Chat',
        entries.map((entry) => entry.DisplayVersion),
        [target],
      );
    }
  });

  await row('update-4', 'The new version keeps both chats and clears the draft', async (seen) => {
    for (const [index, name] of FAMILIARS.entries()) {
      await choose(name);
      await until(
        `${name}'s saved chat`,
        async () => (await windowText()).includes(proofs[index]),
        60_000,
      );
      const text = await windowText();
      seen.check(`${name}'s reply is still there`, text.includes('Marker saved'));
      seen.check(`${name} shows only its own chat`, !text.includes(proofs[1 - index]));
      // README, Drafts: kept in memory only, so closing Chat clears them.
      seen.expect(`${name}'s composer`, (await lane.composerValue(name)).trim(), '');
      seen.check('the draft was not sent', !text.includes(DRAFT));
    }
    await openAbout();
    await until(
      'the newest version',
      async () => (await windowText()).includes(`You have the newest version, ${target}.`),
      45_000,
    );
    seen.note('About', `You have the newest version, ${target}.`);
    shot('about-after-update');
    await closeSettings(lane.app);
  });

  await row('update-5', 'Both chats go on after the update', async (seen) => {
    if (PLATFORM === 'windows') {
      // The installer starts Chat without this lane's model address, so the
      // lane opens the updated copy itself before it sends.
      await lane.app.activate();
      await lane.app.key('f4', ['alt']);
      await until('the updated copy to close', () => !running().length, 45_000, 1_000);
      child = launch('app-relaunched.log');
      lane.app = await attach(child.pid);
      seen.note('relaunch', 'closed and opened again with the model address');
    }
    for (const [index, name] of FAMILIARS.entries()) {
      await choose(name);
      await lane.send(name, '[[recall]]', 'heading', `Recalled ${proofs[index]}`);
      seen.note(`${name} remembered its own first message`, proofs[index]);
    }
    shot('sent-after-update');
  });
}

let failure;
try {
  await drive();
} catch (error) {
  failure = error;
  shot('failure');
} finally {
  child?.saveLog();
  for (const pid of new Set([current, ...running()])) {
    try {
      if (pid) process.kill(pid);
    } catch {
      // Already closed.
    }
  }
  writeFileSync(join(out, 'helper-stderr.txt'), native.stderr.join(''));
  native.close();
  await fixture.close();
}
const planned = 5;
const lines = [
  `# In-app update: ${options.lane}, to ${target}`,
  '',
  '| Row | Status |',
  '| --- | --- |',
];
for (const each of rows) lines.push(`| ${each.id} ${each.title} | ${each.status} |`);
for (let index = rows.length + 1; index <= planned; index += 1)
  lines.push(`| update-${index} | not run |`);
lines.push('', '```json', JSON.stringify(facts, null, 2), '```', '');
for (const each of rows) {
  lines.push(`## ${each.id}: ${each.title} (${each.status})`, '');
  if (each.error) lines.push(`Error: ${each.error}`, '');
  for (const { label, value, ok } of each.observations)
    lines.push(
      `- [${ok === undefined ? 'note' : ok ? 'ok' : 'FAILED'}] ${label}: ${JSON.stringify(value)}`,
    );
  lines.push('');
}
if (failure) lines.push(`Stopped: ${failure.message}`, '');
writeFileSync(join(out, 'results.md'), lines.join('\n'));
console.log(lines.join('\n'));
if (!existsSync(options.app)) console.log('The installed app is gone.');
process.exit(!failure && rows.length === planned ? 0 : 1);
