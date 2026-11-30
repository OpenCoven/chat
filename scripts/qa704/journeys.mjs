import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { App, Native, outline, until, walk } from '../scripts/native-acceptance/driver.mjs';
import { model } from './model.mjs';

const [directory, seedCli, expectedVersion, ...cases] = process.argv.slice(2);
const out = resolve(directory), binary = '/usr/bin/opencoven-chat';
assert.equal(process.platform, 'linux');
assert.match(out, /^\/tmp\/chat704\/[a-zA-Z0-9._-]+$/);
mkdirSync(out);
const home = join(out, 'home'), cli = join(home, '.local/bin/coven');
mkdirSync(home);
const fx = await model(out);
const env = {
  HOME: home, COVEN_HOME: join(home, '.coven'), PATH: '/usr/bin:/bin',
  XDG_DATA_HOME: join(home, '.local/share'), XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
  XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, XAUTHORITY: process.env.XAUTHORITY,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS, DISPLAY: process.env.DISPLAY, LANG: 'C.UTF-8',
  ANTHROPIC_API_KEY: 'local-qa-fixture', ANTHROPIC_BASE_URL: fx.url, COVEN_CODE_API_BASE: fx.url,
  WEBKIT_DISABLE_DMABUF_RENDERER: '1', GTK_MODULES: 'gail:atk-bridge', NO_AT_BRIDGE: '0',
};
const run = (bin, args) => execFileSync(bin, args, { env, encoding: 'utf8' }).trim();
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const record = (label, data) => {
  appendFileSync(join(out, 'receipts.jsonl'), JSON.stringify({ at: new Date().toISOString(), label, data }) + '\n');
  console.log(label, JSON.stringify(data));
};
const native = new Native('/usr/bin/python3', [resolve('scripts/native-acceptance/linux/native_driver.py')]);
let child, app;
const click = async (role, name) => app.click(await app.one(role, name, { timeout: 60000 }));
const ui = async () => [...walk(await app.snapshot())].flatMap(n => [n.name, n.value, n.raw.text]).filter(Boolean).join('\n');
const capture = async key => writeFileSync(join(out, key + '-tree.txt'), (await ui()));
const idle = async () => until('run to settle', async () => (await app.count('button', 'Stop run')) === 0, 180000);
const see = phrase => until(phrase, async () => (await ui()).includes(phrase), 180000);
const marker = (who, action) => '[[qa ' + who + ' ' + action + ']]';
async function send(who, action) {
  await click('textbox', 'Message ' + who);
  const prompt = marker(who, action);
  await app.type(prompt);
  await see(prompt);
  await app.key('Return');
}
async function allowance(value) {
  await click('button', 'Open settings');
  await click('button', 'Model');
  await click('textbox', 'Model rounds');
  await app.key('a', ['ctrl']);
  await app.type(String(value));
  await app.key('Tab');
  await click('button', 'Close settings');
}
async function stop(who, action, expected) {
  await until('held provider request', () => fx.seen.some(x => x.who === who && x.action === action && x.held), 240000);
  assert.equal(fx.seen.filter(x => x.who === who && x.action === action).length, expected);
  await click('button', 'Stop run');
  await idle();
  await until('provider connection to close on Stop', () => fx.held.size === 0, 45000);
  assert.equal(await app.count('button', 'Continue saved work'), 0);
  await capture(who + '-stopped');
  record(who + ' Stop', { requests: expected, closedProvider: true });
}
async function anchor(who) {
  await send(who, 'keep');
  await until('fixture created anchor', () => fx.anchors.has(who), 90000);
  await see(fx.anchors.get(who)); await idle();
}
async function recall(who) {
  await send(who, 'recall'); await see('Recovered ' + fx.anchors.get(who)); await idle();
  record(who + ' recall', fx.anchors.get(who)); await capture(who + '-recall');
}
function ledger(who, n) {
  const lines = readFileSync(join(out, who + '.ledger'), 'utf8').trimEnd().split('\n');
  assert.deepEqual(lines, Array.from({ length: n }, (_, i) => 'proof-' + who + '-' + (i + 1)));
  return lines;
}
const failures = [];
try {
  assert.ok(!existsSync(cli));
  if (process.env.PROOF_STAGED_CLI) {
    mkdirSync(join(home, '.local/bin'), { recursive: true });
    copyFileSync(process.env.PROOF_STAGED_CLI, cli);
    chmodSync(cli, 0o755);
    record('prior installed CLI', hash(cli));
  }
  for (const name of cases) run(seedCli, ['familiars', 'create', '--json', '--', name]);
  const fd = openSync(join(out, 'app.log'), 'w');
  child = spawn(binary, [], { env, stdio: ['ignore', fd, fd] }); closeSync(fd);
  await until('new packaged window', async () => {
    assert.equal(child.exitCode, null);
    return (await native.call({ cmd: 'target', pid: child.pid })).ok && (await native.call({ cmd: 'windows' })).windows?.length;
  }, 180000);
  app = new App(native, child.pid); await app.activate();
  const pressed = new Set();
  await until('setup installs the pinned runtime', async () => {
    if (await app.count('button', cases[0])) return true;
    for (const label of ['Install Coven', 'Update Coven', 'Install the engine', 'Continue to Chat']) {
      if (pressed.has(label)) continue;
      const [button] = await app.all('button', label);
      if (button?.enabled && button.frame?.w > 0) {
        await app.click(button); pressed.add(label); record('setup button', label);
        break;
      }
    }
    return false;
  }, 600000);
  assert.ok(pressed.has(process.env.PROOF_STAGED_CLI ? 'Update Coven' : 'Install Coven'));
  assert.equal(hash(cli), 'eb65e9cb24edfc3f55b68a05ad6173c81fadf63b9ec6b92c40ddb70316cd12be');
  const engine = run(cli, ['engine', 'which']);
  const version = run(cli, ['--version']);
  assert.ok(version.includes('coven v' + expectedVersion + ' '), version);
  assert.ok(version.includes('engine coven-code 0.9.3'), version);
  assert.ok(engine.startsWith(home + '/'));
  record('installed identities', { chat: hash(binary), cli: hash(cli), engine: hash(engine), version, engineVersion: run(engine, ['--version']), package: run('/usr/bin/dpkg-query', ['-W', '-f=${Package} ${Version}', 'coven-chat']) });
  for (const who of cases) {
    try {
      await click('button', who);
      await app.one('textbox', 'Message ' + who, { timeout: 45000 });
      if (who === 'Fresh' || who === 'Saved') {
        if (who === 'Saved') await anchor(who);
        await send(who, 'wait'); await stop(who, 'wait', 1);
        if (who === 'Fresh') await anchor(who);
        await recall(who);
      } else {
        await allowance(who === 'Twelve' ? 12 : who === 'Ten' ? 10 : 20);
        await send(who, 'budget');
        const count = () => fx.seen.filter(x => x.who === who).length;
        if (who === 'Long') {
          await stop(who, 'budget', 12); ledger(who, 11); continue;
        }
        if (who === 'Ten') {
          await see('Unfinished: model-round allowance exhausted (10/10)');
          await idle();
          assert.equal(count(), 10); ledger(who, 10);
          await see('Completed work for Ten step 10.');
          await capture('Ten-exhausted');
          await app.key('F4', ['alt']);
          await until('previous window exited', () => child.exitCode !== null || child.signalCode !== null, 30000);
          const fd = openSync(join(out, 'relaunch.log'), 'w');
          child = spawn(binary, [], { env, stdio: ['ignore', fd, fd] }); closeSync(fd);
          await until('reopened packaged window', async () =>
            (await native.call({cmd:'target',pid:child.pid})).ok && (await native.call({cmd:'windows'})).windows?.length, 90000);
          app = new App(native, child.pid); await app.activate();
          if (!(await app.count('button','Continue saved work'))) await click('button',who);
          await see('Unfinished: model-round allowance exhausted (10/10)');
          assert.equal(count(),10); ledger(who,10);
          record('exhausted turn survived relaunch', { requests:count() });
          await click('button', 'Continue saved work');
        }
        await see('All ten saved operations verified for ' + who + '.'); await idle();
        assert.equal(count(), 11); const lines = ledger(who, 10);
        assert.equal(await app.count('button', 'Continue saved work'), 0);
        await capture(who + '-finished'); record(who + ' finished', { requests: count(), ledger: lines });
      }
    } catch (error) {
      failures.push(who); record(who + ' failed', error.stack); await capture(who + '-failed');
    }
  }
  assert.deepEqual(failures, []);
} finally {
  if (app) writeFileSync(join(out, 'final-tree.txt'), outline(await app.snapshot()).join('\n'));
  child?.kill(); native.close(); fx.close();
}
