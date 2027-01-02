import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pin-recovery-')));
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
      env: { HOME: root, PIN_TEST_FAULT: fault, PIN_TEST_EDIT: join(dir, targets[0]) },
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
  return { root, dir, run, killAt, original, intended, mixed, pair, snapshot };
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
  ['partial restore', 'mixed'],
  ['during recovery', 'original'],
]) {
  test(`recover after abrupt exit ${point}`, (t) => {
    const fixture = checkout(t);
    const { killAt, run, pair, snapshot, original, intended } = fixture;
    if (point === 'during recovery' || point === 'partial restore') {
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

test('a failed candidate write leaves both originals untouched', (t) => {
  const { dir, run, pair, original } = checkout(t);
  const result = run('--write', 'fail staging');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /simulated disk full/);
  assert.deepEqual(pair(), original);
  assert.deepEqual(readdirSync(dir).sort(), targets);
});

test('a failed rollback retains both backups and can be retried', (t) => {
  const { dir, run, pair, original, mixed } = checkout(t);
  const result = run('--write', 'fail rollback');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--recover/);
  assert.deepEqual(pair(), mixed);
  assert.deepEqual(backups(dir), original);
  const recovery = run('--recover');
  assert.equal(recovery.status, 0, recovery.stderr);
  assert.deepEqual(pair(), original);
  assert.deepEqual(readdirSync(dir).sort(), targets);
});

for (const flag of ['--write', '--recover']) {
  test(`concurrent refresh and recovery cannot take over a live ${flag}`, (t) => {
    const { dir, run, killAt, pair, original, intended } = checkout(t);
    if (flag === '--recover') killAt('after first replacement');
    const result = run(flag, 'contend');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Contender --write exited 1:/);
    assert.match(result.stderr, /Contender --recover exited 1:/);
    assert.deepEqual(pair(), flag === '--write' ? intended : original);
    assert.deepEqual(readdirSync(dir).sort(), targets);
  });
}

for (const [flag, fault] of [
  ['--write', 'edit before install'],
  ['--recover', 'edit before restore'],
]) {
  test(`${flag} preserves an intervening edit after staging`, (t) => {
    const { dir, killAt, run, pair, original } = checkout(t);
    if (flag === '--recover') killAt('after first replacement');
    const file = join(dir, targets[0]);
    const before = readFileSync(file, 'utf8');
    const result = run(flag, fault);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(readFileSync(file, 'utf8'), `${before}// intervening edit\n`);
    assert.equal(pair()[1], original[1]);
    const edited = pair();
    assert.equal(run('--recover').status, 1);
    assert.deepEqual(pair(), edited);
    assert.deepEqual(backups(dir), original);
  });
}

function transaction(dir) {
  const active = join(dir, '.pin-refresh');
  const owners = readdirSync(active);
  assert.equal(owners.length, 1);
  return join(active, owners[0]);
}

function backups(dir) {
  const owner = transaction(dir);
  return targets.map((target) => digest(join(owner, target)));
}

for (const file of ['manifest.json', 'coven_install.rs', 'setup.rs']) {
  test(`damaged ${file} evidence blocks recovery without discarding the other files`, (t) => {
    const { dir, killAt, run, pair, mixed } = checkout(t);
    killAt('after first replacement');
    const evidence = () => {
      const owner = transaction(dir);
      return Object.fromEntries(
        readdirSync(owner).map((name) => [name, digest(join(owner, name))]),
      );
    };
    writeFileSync(join(transaction(dir), file), 'truncated');
    const damaged = evidence();
    const result = run('--recover');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /manifest|backup|recovery file/i);
    assert.deepEqual(pair(), mixed);
    assert.deepEqual(evidence(), damaged);
  });
}

test('unexpected restore data is preserved instead of resuming over an edit', (t) => {
  const { dir, killAt, run, pair, mixed, original } = checkout(t);
  killAt('after first replacement');
  killAt('partial restore', '--recover');
  const restore = () => join(transaction(dir), 'coven_install.rs.restore');
  writeFileSync(restore(), 'unexpected edit');
  const result = run('--recover');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /restore/i);
  assert.deepEqual(pair(), mixed);
  assert.deepEqual(backups(dir), original);
  assert.equal(readFileSync(restore(), 'utf8'), 'unexpected edit');
});

for (const [point, file] of [
  ['after staging', 'setup.rs'],
  ['after staging', 'setup.rs.next'],
  ['after first replacement', 'setup.rs.next'],
  ['after staging', 'unexpected.txt'],
]) {
  test(`preserve unexpected ${file} content ${point}`, (t) => {
    const { dir, killAt, run, pair } = checkout(t);
    killAt(point);
    const before = pair();
    writeFileSync(join(transaction(dir), file), 'manual note');
    assert.equal(run('--recover').status, 1);
    assert.deepEqual(pair(), before);
    assert.equal(readFileSync(join(transaction(dir), file), 'utf8'), 'manual note');
  });
}

test('a journal from another checkout cannot authorize rollback', (t) => {
  const source = checkout(t);
  const sibling = checkout(t);
  source.killAt('after first replacement');
  cpSync(join(source.dir, '.pin-refresh'), join(sibling.dir, '.pin-refresh'), { recursive: true });
  copyFileSync(join(source.dir, targets[0]), join(sibling.dir, targets[0]));
  const before = sibling.snapshot();
  assert.equal(sibling.run('--recover').status, 1);
  assert.deepEqual(sibling.snapshot(), before);
});

test('missing rollback evidence does not authorize overwriting either installer', (t) => {
  const { dir, killAt, run, pair, mixed } = checkout(t);
  killAt('after first replacement');
  rmSync(join(transaction(dir), targets[1]));
  assert.equal(run('--recover').status, 1);
  assert.deepEqual(pair(), mixed);
  assert.ok(readFileSync(join(transaction(dir), targets[0])).length);
});

test('verification describes a mixed pair and available backups without writing', (t) => {
  const { killAt, run, snapshot } = checkout(t);
  killAt('after first replacement');
  const initial = snapshot();
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /coven_install.rs intended .*backup verified/);
  assert.match(result.stderr, /setup.rs original .*backup verified/);
  assert.deepEqual(snapshot(), initial);
});

test('a double filesystem failure gives a recovery command without private paths', (t) => {
  const { run } = checkout(t);
  const result = run('--write', 'private failure');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--recover/);
  assert.doesNotMatch(result.stderr, /PRIVATE-SENTINEL/);
});

// Limit the real writer and recovery commands to the disposable installer directory.
// The caller is a sibling checkout whose tracked inputs must remain unchanged.
function isolated(t) {
  const fixture = checkout(t);
  const sibling = checkout(t);
  const before = sibling.snapshot();
  const args = ['--import', preload.href];
  const options = {
    cwd: sibling.root,
    env: { HOME: fixture.root, SystemRoot: process.env.SystemRoot, PIN_DIR: fixture.dir },
    timeout: 15000,
    killSignal: 'SIGKILL',
  };
  const script = join(fixture.root, cli);
  function invoke(flag, expected) {
    const result = spawnSync(process.execPath, [...args, script, flag], {
      ...options,
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stderr);
    assert.deepEqual(sibling.snapshot(), before);
    return result;
  }
  return { ...fixture, args, options, script, invoke };
}

test('external termination while contending writers see a mixed pair', async (t) => {
  const { args, options, script, invoke, pair, snapshot, original, intended, mixed, dir } =
    isolated(t);
  const child = spawn(process.execPath, [...args, script, '--write'], {
    ...options,
    env: { ...options.env, PIN_TEST_FAULT: 'pause after replacement' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const closed = once(child, 'close');
  try {
    const [message] = await Promise.race([once(child, 'message'), closed]);
    assert.equal(message, 'first replacement complete');
    assert.deepEqual(pair(), mixed);
    const paused = snapshot();
    assert.match(invoke('--write', 1).stderr, /Unfinished installer refresh/);
    assert.match(invoke('--recover', 1).stderr, /still running/);
    assert.deepEqual(snapshot(), paused);
    assert.ok(child.kill('SIGKILL'));
  } finally {
    if (!child.killed) child.kill('SIGKILL');
    await closed;
  }
  const [code, signal] = await closed;
  assert.equal(signal, 'SIGKILL');
  assert.deepEqual(pair(), mixed);
  assert.deepEqual(backups(dir), original);
  invoke('--recover', 0);
  assert.deepEqual(pair(), original);
  const recovered = snapshot();
  invoke('--recover', 0);
  assert.deepEqual(snapshot(), recovered);
  invoke('--write', 0);
  assert.deepEqual(pair(), intended);
  assert.deepEqual(readdirSync(dir).sort(), targets);
  t.diagnostic(JSON.stringify({ code, signal, original, mixed, intended, recovered: original }));
});

test(
  'NTFS denial of delete sharing rolls the first replacement back',
  { skip: process.platform !== 'win32' },
  (t) => {
    const { dir, script, invoke, pair, original, intended, options } = isolated(t);
    // Keep the handle live throughout the child command. Reads must succeed so
    // that the failure is the replacement itself, not the initial inspection.
    const ps = `
    $ErrorActionPreference = 'Stop'
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:PIN_TARGET))
    if ($drive.DriveFormat -ne 'NTFS') { throw 'Expected an NTFS fixture volume' }
    $file = [IO.File]::Open($env:PIN_TARGET, 'Open', 'Read', 'ReadWrite')
    try {
      & $env:PIN_NODE --import $env:PIN_PRELOAD $env:PIN_SCRIPT --write
      $status = $LASTEXITCODE
    } finally { $file.Dispose() }
    Write-Output "NTFS FileShare.ReadWrite exit=$status"
    exit $status
  `;
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      ...options,
      encoding: 'utf8',
      env: {
        ...process.env,
        PIN_NODE: process.execPath,
        PIN_PRELOAD: preload.href,
        PIN_TEST_FAULT: 'observe sharing',
        PIN_TARGET: join(dir, targets[1]),
        PIN_DIR: dir,
        PIN_SCRIPT: script,
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /NTFS FileShare.ReadWrite exit=1/);
    assert.match(
      result.stderr,
      /installed coven_install.rs.*denied setup.rs.*restored coven_install.rs/s,
    );
    assert.match(result.stderr, /rename failed \((EPERM|EBUSY|EACCES)\)/);
    assert.deepEqual(pair(), original);
    assert.deepEqual(readdirSync(dir).sort(), targets);
    invoke('--write', 0);
    assert.deepEqual(pair(), intended);
    t.diagnostic(
      JSON.stringify({
        sharing: result.stdout.trim(),
        denial: result.stderr.trim(),
        original,
        intended,
      }),
    );
  },
);
