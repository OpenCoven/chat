import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const targets = ['coven_install.rs', 'setup.rs'];
const preload = new URL('./fixtures/installer-interrupt.mjs', import.meta.url);
const cli = 'scripts/runtime-compatibility.mjs';

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), 'pin-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'src-tauri/src');
  for (const path of [
    cli,
    'scripts/installer-recovery.mjs',
    'scripts/runtime-compatibility-versions.mjs',
    'package.json',
    'runtime-compatibility.json',
    'src-tauri/Cargo.toml',
    ...targets.map((file) => `src-tauri/src/${file}`),
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(new URL(`../${path}`, import.meta.url), join(root, path));
  }
  const policy = JSON.parse(readFileSync(join(root, 'runtime-compatibility.json'), 'utf8'));
  const pair = () => targets.map((file) => digest(join(dir, file)));
  const intended = pair();
  for (const [index, version] of [policy.recommended, policy.engine.chatMinimum].entries()) {
    const path = join(dir, targets[index]);
    const source = readFileSync(path, 'utf8');
    writeFileSync(path, source.replace(`&str = "${version}"`, '&str = "0.0.0"'));
    assert.notEqual(digest(path), intended[index]);
  }
  const original = pair();
  const mixed = [intended[0], original[1]];
  function snapshot() {
    const files = readdirSync(dir, { recursive: true, withFileTypes: true });
    return Object.fromEntries(
      files.map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path, entry.isDirectory() ? null : digest(path)];
      }),
    );
  }

  function run(flag, fault) {
    const args = fault ? ['--import', preload.href, cli] : [cli];
    if (flag) args.push(flag);
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      env: { HOME: root, PIN_TEST_FAULT: fault },
      encoding: 'utf8',
      timeout: 15000,
      killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    return result;
  }
  function killAt(point, flag = '--write') {
    const result = run(flag, point);
    assert.ok(result.stderr.includes(`Interrupting at ${point}`), result.stderr);
    if (process.platform === 'win32') assert.equal(result.status, 73);
    else assert.equal(result.signal, 'SIGKILL');
  }
  return { dir, run, killAt, original, intended, mixed, pair, snapshot };
}

for (const [point, interrupted] of [
  ['before staging', 'original'],
  ['partial backup', 'original'],
  ['partial candidate', 'original'],
  ['after staging', 'original'],
  ['after first replacement', 'mixed'],
  ['before second replacement', 'mixed'],
  ['during rollback', 'mixed'],
  ['after both replacements', 'intended'],
  ['during recovery', 'original'],
]) {
  test(`recover after abrupt exit ${point}`, (t) => {
    const fixture = checkout(t);
    const { killAt, run, pair, snapshot, original, intended } = fixture;
    if (point === 'during recovery') {
      killAt('after first replacement');
      killAt(point, '--recover');
    } else killAt(point);
    assert.deepEqual(pair(), fixture[interrupted]);
    const before = snapshot();
    if (point !== 'before staging') {
      // Even a matching pair cannot hide an unfinished transaction.
      for (const flag of [undefined, '--write']) {
        const pending = run(flag);
        assert.equal(pending.status, 1, pending.stderr);
        assert.match(pending.stderr, /--recover/);
        assert.deepEqual(snapshot(), before);
      }
    }
    const restored = run('--recover');
    assert.equal(restored.status, 0, restored.stderr);
    assert.deepEqual(pair(), interrupted === 'intended' ? intended : original);
    const clean = snapshot();
    if (point === 'before staging') assert.deepEqual(clean, before);
    else assert.deepEqual(readdirSync(fixture.dir).sort(), targets);
    assert.equal(run('--recover').status, 0);
    assert.deepEqual(snapshot(), clean);
    const retried = run('--write');
    assert.equal(retried.status, 0, retried.stderr);
    assert.deepEqual(pair(), intended);
    assert.equal(run().status, 0);
  });
}
