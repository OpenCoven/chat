#!/usr/bin/env node
// Drives an installed, published OpenCoven Chat beside an unpublished Coven CLI
// (#1046). The lane scripts install Chat and start this file in place of run.mjs
// when LANE_DRIVER names it. The question is what happens to someone who keeps
// this Chat release after the new Coven comes out: Chat has to go on using its
// own qualified copy, refuse the newer daemon without losing anything, and open
// a database the newer Coven has already changed.
//
//   CANDIDATE_COVEN=<folder with the coven executable> \
//   CANDIDATE_VERSION=<such as 0.5.4> CANDIDATE_COMMIT=<commit it was built from> \
//   node scripts/native-acceptance/coven-candidate.mjs --app <installed binary> --out <dir>
//     --lane <name> [--helper <macOS helper>] [--facts <json>]
//
// It changes the profile of the user who runs it. Use a disposable runner.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir, release, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  App,
  Native,
  outline,
  PLATFORM,
  readClipboard,
  screenshot,
  sleep,
  until,
  walk,
} from './driver.mjs';
import { startModelFixture } from './fixture.mjs';
import { covenCli } from './installed-cli.mjs';
import { closeSettings, Lane, Row, showFamiliars } from './rows.mjs';
import { compareStores, countRows, readStore } from './store-compare.mjs';
import { chatDataDir, idOf, textOfAlert } from './unavailable-row.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { recommended, engine: enginePolicy } = JSON.parse(
  readFileSync(new URL('../../runtime-compatibility.json', import.meta.url), 'utf8'),
);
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
const { CANDIDATE_COVEN, CANDIDATE_COMPATIBLE, CANDIDATE_VERSION, CANDIDATE_COMMIT } = process.env;
if (!options.app || !options.out || !CANDIDATE_COVEN || !CANDIDATE_VERSION || !CANDIDATE_COMMIT) {
  console.error(
    'Usage: CANDIDATE_COVEN=<dir> CANDIDATE_VERSION=<x.y.z> CANDIDATE_COMMIT=<sha> coven-candidate.mjs --app <installed binary> --out <dir>',
  );
  process.exit(2);
}
const out = resolve(options.out);
mkdirSync(out, { recursive: true });

/** What the qualification record asks about, and the rows that answer it. */
const PROVES = {
  onboarding: ['starts', 'setup-offline', 'setup'],
  migration: ['migrate', 'alternate', 'new-store'],
  daemon: ['daemon', 'open-chat'],
  engine: ['engine', 'offline'],
  continuity: ['continuity', 'alternate', 'offline'],
};
const FAMILIARS = ['Astra', 'Sage'];
const TERMINAL = 'Finch';
const NEW_STORE = 'Lark';
const FRAME = { x: 40, y: 80, w: 1400, h: 820 };
const REFUSED = /running Coven daemon is incompatible with Chat/i;
const candidateVersion = new RegExp(CANDIDATE_VERSION.replaceAll('.', '\\.'));
const EXE = PLATFORM === 'windows' ? 'coven.exe' : 'coven';
const marker = () => `proof-${randomBytes(12).toString('hex')}`;
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

// ---- The candidate, installed the way a terminal user has it: first on PATH

const terminalBin = join(homedir(), '.local', 'bin');
const candidate = join(terminalBin, EXE);
mkdirSync(terminalBin, { recursive: true });
if (existsSync(candidate)) throw new Error(`${candidate} already exists; use a disposable runner`);
function installCandidate(directory) {
  for (const name of readdirSync(resolve(directory))) {
    if (!/^coven(?:-afs-serve)?(?:\.exe)?$/.test(name)) continue;
    copyFileSync(join(resolve(directory), name), join(terminalBin, name));
    chmodSync(join(terminalBin, name), 0o755);
  }
  const { status, error, stdout, stderr } = spawnSync(candidate, ['--version'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  return status === 0
    ? { ok: true, said: stdout.trim() }
    : { ok: false, said: (stderr || error?.message || `ended with ${status}`).trim() };
}
const started = installCandidate(CANDIDATE_COVEN);
// The build Coven would release may not start on this system. That is a result in
// itself; the other rows then use the same commit built for older systems.
if (!started.ok && CANDIDATE_COMPATIBLE) {
  const compatible = installCandidate(CANDIDATE_COMPATIBLE);
  if (!compatible.ok) throw new Error(`Neither candidate build starts: ${compatible.said}`);
}
const candidateSha = sha256(candidate);

// ---- The model stand-in, and a proxy that refuses everything

const modelLog = join(out, 'model-requests.jsonl');
writeFileSync(modelLog, '');
const fixture = await startModelFixture({ log: modelLog });
const logged = () =>
  readFileSync(modelLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.path === '/v1/messages');
const tokens = (name) => logged().filter((entry) => entry.token === name).length;

const refusedHosts = [];
const proxy = createServer((req, res) => {
  refusedHosts.push(String(req.url));
  res.writeHead(403).end();
});
proxy.on('connect', (req, socket) => {
  refusedHosts.push(String(req.url));
  socket.on('error', () => undefined);
  socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
});
await new Promise((done) => proxy.listen(0, '127.0.0.1', done));

const pathKey = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
const online = {
  ...process.env,
  [pathKey]: [terminalBin, process.env[pathKey]].filter(Boolean).join(delimiter),
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${fixture.port}`,
  ANTHROPIC_API_KEY: 'sk-ant-native-acceptance-fixture',
};
/** Every request that leaves the computer goes to a proxy that answers 403. */
const offline = {
  ...online,
  ...Object.fromEntries(
    (PLATFORM === 'windows'
      ? ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']
      : ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy']
    ).map((key) => [key, `http://127.0.0.1:${proxy.address().port}`]),
  ),
  NO_PROXY: '127.0.0.1,localhost',
  ...(PLATFORM === 'windows' ? {} : { no_proxy: '127.0.0.1,localhost' }),
};

// ---- Coven from a terminal

/**
 * Runs a CLI with its output in files. A daemon it starts inherits those files,
 * so waiting on pipes would wait for the daemon.
 */
function coven(cli, args, { env = online, timeout = 180_000, cwd } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'coven-candidate-'));
  const files = ['out', 'err'].map((name) => join(dir, name));
  const fds = files.map((path) => openSync(path, 'w'));
  const result = spawnSync(cli, args, { env, cwd, timeout, stdio: ['ignore', ...fds] });
  for (const fd of fds) closeSync(fd);
  const [stdout, stderr] = files.map((path) => readFileSync(path, 'utf8'));
  return {
    ok: result.status === 0,
    status: result.status ?? result.signal ?? result.error?.message,
    stdout,
    stderr,
  };
}

function must(cli, args, settings) {
  const result = coven(cli, args, settings);
  if (!result.ok)
    throw new Error(
      `${cli === candidate ? 'candidate' : 'managed'} coven ${args.slice(0, 3).join(' ')} ended with ${result.status}: ${result.stderr.trim().slice(0, 600)}`,
    );
  return result.stdout;
}
const json = (cli, args, settings) => JSON.parse(must(cli, [...args, '--json'], settings));
// Chat's own copy, whether or not it is there yet.
const managed = () => covenCli({ exists: () => false });
const profileOf = (env) => env.COVEN_HOME || join(homedir(), '.coven');
const database = (env = online) => join(profileOf(env), 'coven.sqlite3');
const list = (value) => (Array.isArray(value) ? value : (value.sessions ?? value.events ?? []));

/** What the running daemon calls itself, where a Unix socket makes it easy to ask. */
async function daemonHealth(env = online) {
  if (PLATFORM === 'windows') return null;
  return new Promise((done) => {
    const ask = request(
      { socketPath: join(profileOf(env), 'coven.sock'), path: '/api/v1/health', timeout: 5_000 },
      (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          try {
            done(JSON.parse(body));
          } catch {
            done({ unreadable: body.slice(0, 200) });
          }
        });
      },
    );
    ask.on('error', (error) => done({ error: error.code }));
    ask.on('timeout', () => ask.destroy());
    ask.end();
  });
}

/** Every session one CLI can read, with its events and log. */
function readSessions(cli, env = online) {
  const sessions = {};
  for (const { id } of list(json(cli, ['sessions', '--all'], { env }))) {
    const shown = json(cli, ['sessions', 'show', id], { env });
    const events = list(json(cli, ['sessions', 'events', id], { env }));
    const log = must(cli, ['sessions', 'log', id], { env });
    sessions[id] = {
      conversation: shown.conversation_id ?? null,
      familiar: shown.familiar_id ?? null,
      harness: shown.harness,
      title: shown.title,
      events: events.map((event) => ({
        id: event.id ?? event.seq,
        kind: event.kind,
        payload: event.payload ?? event.payload_json ?? null,
      })),
      log,
    };
  }
  return sessions;
}

/** Sessions `after` reads differently from `before`, or no longer lists. */
function sessionDifferences(before, after) {
  return Object.entries(before)
    .filter(([id, session]) => JSON.stringify(session) !== JSON.stringify(after[id]))
    .map(([id]) => (after[id] ? `${id} reads differently` : `${id} is missing`));
}

/**
 * One turn from a terminal, as `coven run` with the arguments Chat passes. The model
 * stand-in answers from this process, so this waits without blocking it.
 */
async function terminalTurn(cli, familiar, prompt, { from, env = online } = {}) {
  const cwd = join(profileOf(env), 'workspaces', 'familiars', familiar);
  const ids = () => list(json(cli, ['sessions', '--all'], { env })).map((session) => session.id);
  const known = new Set(ids());
  const args = [
    'run',
    'coven-code',
    '--stream-json',
    '--permission',
    'full',
    '--cwd',
    cwd,
    '--max-turns',
    '50',
    ...(from ? ['--continue', from] : []),
    '--familiar',
    familiar,
    '--title=Terminal check',
    '--',
    prompt,
  ];
  const child = spawn(cli, args, { env, cwd, timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  const status = await new Promise((done) => {
    child.on('error', (error) => done(error.message));
    // A process the run leaves behind may keep the pipes open, so don't wait for those.
    child.on('exit', (code, signal) => setTimeout(() => done(code ?? signal), 500));
  });
  if (status !== 0)
    throw new Error(
      `${cli === candidate ? 'candidate' : 'managed'} coven run ended with ${status}: ${stderr.trim().slice(0, 600)}`,
    );
  return { stdout, id: ids().find((id) => !known.has(id)) ?? from };
}

// ---- The window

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

let shots = 0;
const shot = (name) => {
  shots += 1;
  screenshot(join(out, `${String(shots).padStart(2, '0')}-${name}.png`));
};
const lane = new Lane({
  native,
  tokens,
  shot,
  frames: { wide: FRAME },
  requests: () => logged().length,
  save: (name, text) => writeFileSync(join(out, name), text),
});
let child;
let launches = 0;
let screen;

async function open(env = online) {
  // A row that failed can leave its window up; two copies would share one profile.
  await quit();
  launches += 1;
  const fd = openSync(join(out, `app-${launches}.log`), 'w');
  child = spawn(options.app, [], {
    env,
    detached: PLATFORM !== 'windows',
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  const started = child;
  await until(
    'the app window',
    async () =>
      (await native.call({ cmd: 'target', pid: started.pid })).ok &&
      (await native.call({ cmd: 'windows' })).windows?.length,
    90_000,
    1_000,
  );
  lane.app = new App(native, started.pid);
  lane.app.screen = screen;
  await lane.app.activate();
  await lane.app.setFrame(FRAME).catch(() => undefined);
  await sleep(2_000);
}

async function quit() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  const closing = child;
  await lane.front().catch(() => undefined);
  if (PLATFORM === 'mac') await lane.app.key('q', ['cmd']);
  else await lane.app.key(PLATFORM === 'linux' ? 'F4' : 'f4', ['alt']);
  const exited = await until(
    'the app to quit',
    async () => closing.exitCode !== null || closing.signalCode !== null,
    30_000,
    500,
  )
    .then(() => true)
    .catch(() => false);
  if (!exited) closing.kill();
  await sleep(2_000);
  return exited;
}

/** All the words in the window, as the platform's tree gives them. */
async function words() {
  const parts = [];
  for (const node of walk(await lane.app.snapshot()))
    for (const part of [node.name, node.value, node.raw?.text])
      if (typeof part === 'string' && part.trim() && parts.at(-1) !== part) parts.push(part);
  return parts.join(' ').replace(/\s+/g, ' ');
}
const alerts = async () => (await lane.app.all('alert')).map(textOfAlert);
const composers = async () => (await lane.app.all('textbox', /^Message /)).length;

async function setupScreen(pattern, what) {
  return until(
    what,
    async () => {
      if (!(await lane.app.count('heading', 'Set up Coven Chat'))) return null;
      const text = await words();
      return pattern.test(text) ? text : null;
    },
    90_000,
    1_000,
  );
}

async function chatScreen(timeout = 120_000) {
  await until('the chat', async () => (await composers()) > 0, timeout, 1_000);
}

/** **Check Coven version**, then the details its copy button puts on the clipboard. */
async function versionDetails() {
  await lane.app.click(await lane.app.one('button', 'Check Coven version', { timeout: 30_000 }));
  const copy = await lane.app.one('button', 'Copy Coven version details', { timeout: 60_000 });
  const text = await words();
  await lane.app.click(copy);
  const details = await until(
    'the copied version details',
    () => {
      try {
        const value = JSON.parse(readClipboard());
        return value.recommended ? value : null;
      } catch {
        return null;
      }
    },
    15_000,
  );
  return { text, details };
}

/** The same details, from Settings › About. */
async function aboutDetails() {
  const { app } = lane;
  await app.click(await app.one('button', 'Open settings'));
  await app.one('dialog', 'Settings');
  const within = ['dialog', 'Settings'];
  const [button] = await app.all('button', 'About', { within });
  await app.click(button ?? (await app.one('tab', 'About', { within })));
  await sleep(400);
  const found = await versionDetails();
  await closeSettings(app);
  return found;
}

async function select(name) {
  await showFamiliars(lane);
  await lane.app.chooseFamiliar(name, { timeout: 45_000 });
  await lane.composer(name);
  await lane.idle();
}

/** Sends through the composer and waits for this turn's own model request and reply. */
async function turn(name, token, text, heading) {
  const before = tokens(token);
  await lane.idle();
  await lane.app.click(await lane.composer(name));
  await lane.app.type(text);
  await until('the typed message', async () => (await lane.composerValue(name)) === text, 10_000);
  await lane.app.click(await lane.app.one('button', 'Send'));
  await until(
    `the model request for ${token}`,
    async () => {
      const failed = (await alerts()).find((alert) =>
        /fail|error|couldn|incompatible/i.test(alert),
      );
      if (failed) throw new Error(`The run failed: ${failed}`);
      return tokens(token) > before;
    },
    150_000,
    500,
  );
  await lane.idle();
  await until(`the reply "${heading}"`, () => lane.app.count('heading', heading), 60_000, 500);
}
const remember = (name, value) => turn(name, 'remember', `[[remember]] ${value}`, 'Marker saved');
const recall = (name, value) =>
  turn(name, 'recall', '[[recall]] Recall the saved marker.', `Recalled ${value}`);

/** The conversation Chat has recorded for a familiar, as Coven's ledger tells it. */
function conversation(name, { cli = managed(), env = online } = {}) {
  const familiar = idOf(json(cli, ['familiars'], { env }), name);
  const heads = JSON.parse(readFileSync(join(chatDataDir(), 'chat-canonical-v1.json'), 'utf8'));
  const id = heads[familiar];
  if (!id) throw new Error(`Chat recorded no conversation for ${name}`);
  const session = json(cli, ['sessions', 'show', id], { env });
  return { id, group: session.conversation_id || id };
}

function checkStore(row, label, before, env = online) {
  const after = readStore(database(env));
  row.expect(`${label}: integrity check`, after.integrity, ['ok']);
  row.expect(`${label}: broken references`, after.foreignKeys, 0);
  if (before) {
    const { lost, updated, added } = compareStores(before, after);
    row.expect(`${label}: conversations, messages or columns lost`, lost, []);
    row.note(`${label}: other rows updated`, updated);
    row.note(`${label}: added`, added);
  }
  row.note(`${label}: rows`, countRows(after));
  return after;
}

// ---- The rows

const facts = {
  lane: options.lane,
  evidence: 'native OS-level automation on a fresh CI runner (not hand-run)',
  os: `${process.platform} ${release()} ${process.arch}`,
  node: process.version,
  ...(options.facts ? JSON.parse(readFileSync(options.facts, 'utf8').replace(/^\uFEFF/, '')) : {}),
  candidate: {
    version: must(candidate, ['--version']).trim(),
    commit: CANDIDATE_COMMIT,
    sha256: candidateSha,
    source: started.ok
      ? 'built from the public source on a hosted runner; unsigned and unpublished'
      : 'the same commit built on an older system, because the release build did not start here',
  },
};
const rows = [];
const saved = Object.fromEntries(FAMILIARS.map((name) => [name, { marker: marker() }]));
const terminal = { marker: marker() };
let populated;
let populatedSessions;

async function run(id, title, work) {
  const row = new Row(id, title);
  console.log(`\n== ${id}: ${title}`);
  if (lane.app) await lane.attempt(row, () => work(row));
  else
    await work(row).catch((error) => {
      row.error = error.message;
      row.note('error', error.message);
      shot(`${id}-failure`);
    });
  row.expect('the terminal copy of Coven is unchanged', sha256(candidate), candidateSha);
  console.log(`${row.status}${row.error ? `: ${row.error}` : ''}`);
  for (const { label, value, ok } of row.observations)
    if (ok === false) console.log(`  FAILED ${label}: ${JSON.stringify(value).slice(0, 1200)}`);
  rows.push(row);
  return row;
}

async function starts(row) {
  row.check('the build Coven would release starts on this system', started.ok, started.said);
}

async function setupOffline(row) {
  row.check('the terminal finds the candidate', candidateVersion.test(facts.candidate.version));
  row.expect('Chat has no Coven of its own yet', existsSync(managed()), false);
  await open(offline);
  const text = await setupScreen(/Chat supports Coven/, 'the unsupported version message');
  lane.save('setup-offline-tree.txt', outline(await lane.app.snapshot()).join('\n'));
  shot('setup-offline');
  row.check(`setup names Coven ${CANDIDATE_VERSION}`, candidateVersion.test(text), text);
  row.check(`setup asks for ${recommended}`, text.includes(`Chat supports Coven ${recommended}`));
  row.check(
    'setup says the terminal copy stays',
    /Your terminal installation and conversation history stay in place/.test(text),
  );
  row.expect('Continue to Chat', await lane.app.count('button', 'Continue to Chat'), 0);
  row.expect('message boxes', await composers(), 0);
  const { details } = await versionDetails();
  row.note('copied version details', details);
  row.expect('state', details.state, 'unverified');
  row.check('details name the candidate', candidateVersion.test(details.cli ?? ''), details.cli);
  row.expect('recommended', details.recommended, recommended);
  await lane.app.click(await lane.app.one('button', 'Update Coven'));
  const failure = await until(
    'the download failure',
    async () => (await alerts()).find((alert) => /could not be downloaded/i.test(alert)),
    120_000,
    1_000,
  );
  row.check(
    'the message says to check the connection',
    /Check your internet connection, then try again/.test(failure),
    failure,
  );
  row.check('a retry is offered', (await lane.app.count('button', 'Try again')) === 1);
  row.check(
    'the download was refused by the proxy',
    refusedHosts.some((h) => /github/.test(h)),
    [...new Set(refusedHosts)],
  );
  row.expect('nothing was half installed', existsSync(managed()), false);
  shot('setup-offline-failure');
  row.check('Chat quit normally', await quit());
}

async function setup(row) {
  await open();
  await setupScreen(/Chat supports Coven/, 'the unsupported version message');
  await lane.app.click(await lane.app.one('button', 'Update Coven'));
  await until(
    'Coven, then its engine',
    async () => {
      const failed = (await alerts()).find((alert) => /fail|couldn|could not|error/i.test(alert));
      if (failed) throw new Error(`Setup reported: ${failed}`);
      return lane.app.count('heading', 'Coven engine (done)');
    },
    20 * 60_000,
    2_000,
  );
  const name = await lane.app.one('textbox', 'Familiar name');
  await lane.app.click(name);
  await lane.app.type(FAMILIARS[0]);
  await lane.app.click(await lane.app.one('button', 'Create familiar'));
  await lane.app.one('textbox', `Message ${FAMILIARS[0]}`, { timeout: 120_000 });
  shot('setup-done');
  facts.managed = {
    version: must(managed(), ['--version']).trim(),
    sha256: sha256(managed()),
  };
  row.note('managed Coven', facts.managed);
  row.check('Chat installed its own qualified copy', facts.managed.version.includes(recommended));
  const { text, details } = await aboutDetails();
  row.note('copied version details', details);
  row.expect('state', details.state, 'qualified');
  row.expect('source', details.source, 'managed');
  row.expect('daemon check', details.daemonCheck, 'clear');
  row.expect('matches the launch PATH', details.matchesLaunchPath, false);
  row.check(
    'About says the terminal may use another version',
    /Chat found a different copy on its launch PATH/.test(text),
  );
}

async function populate(row) {
  for (const name of [...FAMILIARS.slice(1), TERMINAL])
    must(managed(), ['familiars', 'create', '--json', '--', name]);
  row.check('Chat quit normally', await quit());
  await open();
  await chatScreen();
  for (const name of FAMILIARS) {
    await select(name);
    await remember(name, saved[name].marker);
    Object.assign(saved[name], conversation(name));
  }
  terminal.familiar = idOf(json(managed(), ['familiars']), TERMINAL);
  const first = await terminalTurn(managed(), terminal.familiar, `[[remember]] ${terminal.marker}`);
  terminal.id = first.id;
  row.check('the terminal turn finished', first.stdout.includes('Marker saved'));
  shot('populated');
  row.check('Chat quit normally', await quit());
  must(managed(), ['daemon', 'restart']);
  row.note('daemon', await daemonHealth());
  populated = checkStore(row, `after ${recommended}`);
  populatedSessions = readSessions(managed());
  row.expect('conversations', Object.keys(populatedSessions).length, 3);
  row.note('saved chats', saved);
}

async function migrate(row) {
  row.expect(
    'the candidate lists the same familiars',
    json(candidate, ['familiars']).map((each) => each.id),
    json(managed(), ['familiars']).map((each) => each.id),
  );
  row.expect(
    'conversations the candidate reads differently',
    sessionDifferences(populatedSessions, readSessions(candidate)),
    [],
  );
  checkStore(row, 'after the candidate CLI', populated);
  must(candidate, ['daemon', 'restart']);
  row.note('daemon status', json(candidate, ['daemon', 'status']));
  row.note('daemon', await daemonHealth());
  checkStore(row, 'after the candidate daemon', populated);
}

async function daemon(row) {
  await open();
  const refusal = async () =>
    until(
      'the daemon refusal',
      async () => (await alerts()).find((alert) => REFUSED.test(alert)),
      90_000,
      1_000,
    );
  const message = await refusal();
  lane.save('daemon-refused-tree.txt', outline(await lane.app.snapshot()).join('\n'));
  shot('daemon-refused');
  row.note('message', message);
  row.check('it names the version to use', message.includes(`Coven ${recommended}`));
  row.check('it says to finish active sessions', /Finish active sessions/.test(message));
  row.check('it says to keep existing data', /Keep your existing data/.test(message));
  row.expect('Continue to Chat', await lane.app.count('button', 'Continue to Chat'), 0);
  row.expect('Install or update buttons', await lane.app.count('button', /^(Install|Update) /), 0);
  row.expect('message boxes', await composers(), 0);
  const { text, details } = await versionDetails();
  row.note('copied version details', details);
  row.expect('daemon check', details.daemonCheck, 'blocked');
  row.expect('Chat still selects its own copy', details.source, 'managed');
  row.check(
    'it points at the daemon',
    /Check the running Coven daemon before continuing/.test(text),
  );
  await lane.app.click(await lane.app.one('button', 'Check again'));
  await sleep(3_000);
  await refusal();
  row.expect('message boxes after checking again', await composers(), 0);
  checkStore(row, 'while refused', populated);

  // What the message asks for: the same daemon, restarted by the version Chat supports.
  row.note('restart', must(managed(), ['daemon', 'restart']).trim());
  row.note('daemon', await daemonHealth());
  checkStore(row, `after the ${recommended} daemon returned`, populated);
  await lane.app.click(await lane.app.one('button', 'Check again'));
  await chatScreen();
  shot('daemon-recovered');
}

async function continuity(row) {
  for (const name of FAMILIARS) {
    await select(name);
    await until(`${name}'s earlier reply`, () => lane.app.count('heading', 'Marker saved'), 30_000);
    await recall(name, saved[name].marker);
    const now = conversation(name);
    row.expect(`${name} continues the same conversation`, now.group, saved[name].group);
    row.check(`${name}'s new turn has its own entry`, now.id !== saved[name].id);
  }
  row.check('Chat quit normally', await quit());
  await open();
  await chatScreen();
  for (const name of FAMILIARS) {
    await select(name);
    await until(
      `${name}'s reply from before the restart`,
      () => lane.app.count('heading', `Recalled ${saved[name].marker}`),
      30_000,
    );
    const next = marker();
    await remember(name, next);
    await recall(name, next);
    row.expect(`${name} after a restart`, conversation(name).group, saved[name].group);
  }
  const { details } = await aboutDetails();
  row.note('copied version details', details);
  row.expect('state', details.state, 'qualified');
  row.expect('daemon check', details.daemonCheck, 'clear');
  shot('continuity');
}

async function openChat(row) {
  const [name] = FAMILIARS;
  await select(name);
  must(candidate, ['daemon', 'restart']);
  row.note('daemon', await daemonHealth());
  const before = logged().length;
  const next = marker();
  const text = `[[remember]] ${next}`;
  await lane.app.click(await lane.composer(name));
  await lane.app.type(text);
  await lane.app.click(await lane.app.one('button', 'Send'));
  const message = await until(
    'the refusal in the open chat',
    async () => (await alerts()).find((alert) => REFUSED.test(alert)),
    60_000,
    500,
  );
  shot('open-chat-refused');
  row.note('message', message);
  row.expect('model requests while refused', logged().length - before, 0);
  const retry = await lane.app.one('button', 'Check again', { timeout: 30_000 });
  // Without a usable Coven the message box is named "Message", with no familiar.
  const locked = await lane.app.one('textbox', 'Message', { timeout: 30_000 });
  row.expect('the unsent message while refused', String(locked.value ?? ''), text);
  must(managed(), ['daemon', 'restart']);
  row.note('daemon', await daemonHealth());
  // What the message asks for. The message that wasn't sent must still be there to send.
  await lane.app.click(retry);
  await lane.idle();
  row.expect('the unsent message after checking again', await lane.composerValue(name), text);
  const count = tokens('remember');
  await lane.app.click(await lane.app.one('button', 'Send'));
  await until('the resent message', () => tokens('remember') > count, 90_000, 500);
  await lane.idle();
  await recall(name, next);
  row.expect('the same conversation', conversation(name).group, saved[name].group);
  shot('open-chat-recovered');
}

async function alternate(row) {
  row.check('Chat quit normally', await quit());
  const before = readStore(database());
  const sessions = readSessions(managed());
  const second = await terminalTurn(candidate, terminal.familiar, '[[recall]] Recall it.', {
    from: terminal.id,
  });
  row.check(
    `Coven ${CANDIDATE_VERSION} continues a ${recommended} conversation`,
    second.stdout.includes(`Recalled ${terminal.marker}`),
  );
  must(candidate, ['daemon', 'restart']);
  row.note('daemon', await daemonHealth());
  row.expect(
    'conversations the candidate reads differently',
    sessionDifferences(sessions, readSessions(candidate)),
    [],
  );
  const between = checkStore(row, 'after the candidate wrote', before);
  must(managed(), ['daemon', 'restart']);
  row.note('daemon', await daemonHealth());
  const third = await terminalTurn(managed(), terminal.familiar, '[[recall]] Recall it again.', {
    from: second.id,
  });
  row.check(
    `Coven ${recommended} continues what ${CANDIDATE_VERSION} wrote`,
    third.stdout.includes(`Recalled ${terminal.marker}`),
  );
  row.expect(
    `conversations ${recommended} reads differently`,
    sessionDifferences(sessions, readSessions(managed())),
    [],
  );
  checkStore(row, `after ${recommended} wrote again`, between);
}

async function withoutNetwork(row) {
  const [, name] = FAMILIARS;
  const refused = refusedHosts.length;
  await open(offline);
  await chatScreen();
  const { details } = await aboutDetails();
  row.note('copied version details', details);
  row.expect('source', details.source, 'managed');
  row.expect('state', details.state, 'qualified');
  await select(name);
  const next = marker();
  await remember(name, next);
  await recall(name, next);
  row.expect('the same conversation', conversation(name).group, saved[name].group);
  row.note('requests the proxy refused', [...new Set(refusedHosts.slice(refused))]);
  shot('offline');
  row.check('Chat quit normally', await quit());
}

const newer = (version, minimum) => {
  const [a, b] = [version, minimum].map((each) => each.split('.').map(Number));
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index];
  return true;
};

async function engine(row) {
  const status = (cli) => json(cli, ['engine', 'status']);
  const [mine, theirs] = [status(managed()), status(candidate)];
  row.note('engine through the managed copy', mine);
  row.note('engine through the candidate', theirs);
  row.expect('both start the same engine', theirs.path, mine.path);
  row.check(
    `the engine is ${enginePolicy.chatMinimum} or newer`,
    newer(mine.version ?? '0.0.0', enginePolicy.chatMinimum),
    mine.version,
  );
  // A terminal user may run the plain install, which takes that Coven's own pin.
  row.note('candidate `coven engine install`', must(candidate, ['engine', 'install']).trim());
  const after = status(managed());
  row.note('engine afterwards', { version: after.version, path: after.path });
  await open();
  if (newer(after.version ?? '0.0.0', enginePolicy.chatMinimum)) await chatScreen();
  else {
    await setupScreen(/Chat needs .* or newer/, 'the older engine message');
    shot('engine-older');
    row.expect('Continue to Chat', await lane.app.count('button', 'Continue to Chat'), 0);
    await lane.app.click(await lane.app.one('button', 'Update the engine'));
    await chatScreen(10 * 60_000);
    const repaired = status(managed());
    row.check(
      'Chat put a supported engine back',
      newer(repaired.version ?? '0.0.0', enginePolicy.chatMinimum),
      repaired.version,
    );
  }
  const [name] = FAMILIARS;
  await select(name);
  const next = marker();
  await remember(name, next);
  await recall(name, next);
  row.expect('the same conversation', conversation(name).group, saved[name].group);
  shot('engine');
  row.check('Chat quit normally', await quit());
}

async function newStore(row) {
  const env = { ...online, COVEN_HOME: join(process.env.RUNNER_TEMP ?? tmpdir(), 'c54') };
  if (existsSync(env.COVEN_HOME)) throw new Error(`${env.COVEN_HOME} already exists`);
  must(candidate, ['familiars', 'create', '--json', '--', NEW_STORE], { env });
  const familiar = idOf(json(candidate, ['familiars'], { env }), NEW_STORE);
  const value = marker();
  const first = await terminalTurn(candidate, familiar, `[[remember]] ${value}`, { env });
  must(candidate, ['daemon', 'start'], { env });
  row.note('daemon', await daemonHealth(env));
  must(candidate, ['daemon', 'stop'], { env });
  const before = checkStore(row, `created by ${CANDIDATE_VERSION}`, null, env);
  const sessions = readSessions(candidate, env);
  try {
    must(managed(), ['daemon', 'start'], { env });
    row.note('daemon', await daemonHealth(env));
    row.expect(
      `conversations ${recommended} reads differently`,
      sessionDifferences(sessions, readSessions(managed(), env)),
      [],
    );
    const second = await terminalTurn(managed(), familiar, '[[recall]] Recall it.', {
      env,
      from: first.id,
    });
    row.check(
      `Coven ${recommended} continues a ${CANDIDATE_VERSION} conversation`,
      second.stdout.includes(`Recalled ${value}`),
    );
    await open(env);
    await chatScreen();
    await select(NEW_STORE);
    const next = marker();
    await remember(NEW_STORE, next);
    await recall(NEW_STORE, next);
    shot('new-store');
    row.check('Chat quit normally', await quit());
    checkStore(row, `after Chat on ${recommended}`, before, env);
  } finally {
    coven(managed(), ['daemon', 'stop'], { env });
  }
}

async function drive() {
  if (PLATFORM === 'mac') {
    const trust = await native.call({ cmd: 'trust' });
    if (!trust.accessibility)
      throw new Error('The helper is not trusted for accessibility on this runner.');
  }
  screen = (await native.call({ cmd: 'screens' })).screens?.[0] ?? { w: 1920, h: 1080 };
  FRAME.w = Math.min(1400, screen.w - 80);
  FRAME.h = Math.min(820, screen.h - 120);
  facts.screen = screen;

  await run('starts', 'The candidate starts on this system', starts);
  await run('setup-offline', 'First run beside the newer Coven, without a network', setupOffline);
  await quit();
  const ready = await run('setup', 'Chat installs and selects its own Coven', setup);
  if (ready.status !== 'observed') throw new Error('Setup did not finish; the other rows need it.');
  const filled = await run('populate', `Chats saved with Coven ${recommended}`, populate);
  if (filled.status !== 'observed') throw new Error('No saved chats; the other rows need them.');
  await run('migrate', 'The newer Coven opens those chats', migrate);
  await run('daemon', 'Chat refuses the newer daemon, then recovers', daemon);
  await run('continuity', 'Chats continue, and again after a restart', continuity);
  await run('open-chat', 'The daemon changes while Chat is open', openChat);
  await run('alternate', 'Both versions write to the same database', alternate);
  await run('offline', 'Chat keeps working on its own copy without a network', withoutNetwork);
  await run('engine', 'Both versions share one supported engine', engine);
  await run('new-store', 'Chat opens a database the newer Coven created', newStore);
}

const fatal = new Row('harness', 'The run itself');
try {
  await drive();
} catch (error) {
  fatal.error = error.message;
  rows.push(fatal);
  shot('harness-failure');
} finally {
  await quit().catch(() => undefined);
  if (existsSync(managed())) coven(managed(), ['daemon', 'stop']);
  coven(candidate, ['daemon', 'stop']);
  native.close();
  writeFileSync(join(out, 'helper-stderr.txt'), native.stderr.join(''));
  await fixture.close();
  proxy.closeAllConnections();
  proxy.close();
}

const status = Object.fromEntries(rows.map((row) => [row.id, row.status]));
/** True only when every row behind an answer ran and held. */
const passed = Object.fromEntries(
  Object.entries(PROVES).map(([key, ids]) => [key, ids.every((id) => status[id] === 'observed')]),
);
const report = {
  facts: { ...facts, modelRequests: logged().length, helperRestarts: native.restarts },
  passed,
  rows: rows.map(({ id, title, status: result, error, observations }) => ({
    id,
    title,
    status: result,
    error,
    observations,
  })),
};
writeFileSync(join(out, 'results.json'), `${JSON.stringify(report, null, 2)}\n`);
const lines = [
  `# Chat beside Coven ${CANDIDATE_VERSION}: ${options.lane}`,
  '',
  'Hosted automation on a fresh runner. No one ran these steps by hand.',
  '',
  '| Row | Status |',
  '| --- | --- |',
  ...report.rows.map((row) => `| ${row.id}: ${row.title} | ${row.status} |`),
  '',
  '| Question | Every row held |',
  '| --- | --- |',
  ...Object.entries(passed).map(([key, held]) => `| ${key} | ${held ? 'yes' : 'no'} |`),
  '',
  '## Facts',
  '',
  '```json',
  JSON.stringify(report.facts, null, 2),
  '```',
  '',
];
for (const row of report.rows) {
  lines.push(`## ${row.id}: ${row.title} (${row.status})`, '');
  if (row.error) lines.push(`Error: ${row.error}`, '');
  for (const { label, value, expected, ok } of row.observations) {
    const shown = String(typeof value === 'string' ? value : JSON.stringify(value));
    lines.push(
      `- [${ok === undefined ? 'note' : ok ? 'ok' : 'FAILED'}] ${label}: \`${shown.slice(0, 700).replaceAll('`', "'")}\`${expected === undefined ? '' : ` (expected \`${JSON.stringify(expected)}\`)`}`,
    );
  }
  lines.push('');
}
writeFileSync(join(out, 'results.md'), lines.join('\n'));
process.exit(Object.values(passed).every(Boolean) && !fatal.error ? 0 : 1);
