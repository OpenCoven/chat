import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkAccessibility, prepareRuntime } from './performance-preflight.mjs';

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'chat-preflight-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function executable(path, script) {
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
}

function observe(root, access, args = []) {
  executable(join(root, 'swiftc'), 'echo "$3" > target\ncp helper "$3"');
  executable(join(root, 'helper'), `echo '{"ok":true,"accessibility":${access}}'`);
  executable(join(root, 'corepack'), 'touch built\nexit 1');
  const script = join(import.meta.dirname, 'desktop-performance.mjs');
  const result = spawnSync(process.execPath, [script, 'cli', 'engine', '2', ...args], {
    cwd: root,
    env: { PATH: `${root}:/usr/bin:/bin`, HOME: root, CFFIXED_USER_HOME: root },
    encoding: 'utf8',
    timeout: 15000,
    killSignal: 'SIGKILL',
  });
  assert.equal(result.status, 1);
  assert(!existsSync(join(root, 'built')));
  assert(!existsSync(join(root, 'profiles')));
  assert(!existsSync(dirname(readFileSync(join(root, 'target'), 'utf8').trim())));
  return result.stderr;
}

test(
  'a denied driver stops before building or writing paired evidence',
  {
    skip: process.platform !== 'darwin',
  },
  (t) => {
    const root = scratch(t);
    for (const args of [[], ['--paired', '.', '.', 'profiles']]) {
      assert.match(observe(root, false, args), /Accessibility access/);
    }
  },
);

test(
  'the driver only needs Accessibility and receives no input commands',
  { skip: process.platform === 'win32' },
  (t) => {
    const driver = join(scratch(t), 'driver');
    executable(
      driver,
      `[ "$(cat)" = '{"cmd":"trust"}' ] || exit 1
echo '{"ok":true,"accessibility":true,"postEvent":false,"screen":false}'`,
    );
    checkAccessibility(driver);
  },
);

test(
  'a malformed or unresponsive helper cannot pass the check',
  { skip: process.platform === 'win32' },
  (t) => {
    const driver = join(scratch(t), 'driver');
    for (const reply of [
      'invalid',
      '{"ok":true,"accessibility":"false"}',
      '{"ok":false,"accessibility":true}',
    ]) {
      executable(driver, `echo '${reply}'`);
      assert.throws(() => checkAccessibility(driver), /Could not check Accessibility/);
    }
    executable(driver, 'exec sleep 30');
    assert.throws(() => checkAccessibility(driver, 100), /driver timed out/);
  },
);

test(
  'a compatible driver still stops before the build for a different CLI',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const root = scratch(t);
    executable(join(root, 'cli'), "echo 'coven v0.5.5 (engine coven-code 0.9.4, pinned 0.9.4)'");
    executable(join(root, 'engine'), 'echo coven-code 0.9.4');
    assert.match(observe(root, true), /Coven 0\.5\.3/);
  },
);

test(
  'the active and copied engine matter independently of the older CLI pin',
  {
    skip: process.platform === 'win32',
  },
  (t) => {
    const root = scratch(t);
    const cli = join(root, 'cli');
    const engine = join(root, 'engine');
    function setup(active, version, which = '$COVEN_HOME/engine/0.9.4/coven-code') {
      executable(
        cli,
        `[ "$HOME" = "$CFFIXED_USER_HOME" ] && [ "$COVEN_HOME" = "$HOME/.coven" ] || exit 1
[ "$COVEN_CODE_HOME" = "$HOME/.coven-code" ] && [ "$(cat "$COVEN_HOME/engine/current")" = 0.9.4 ] || exit 1
case "$*" in
  --version) echo 'coven v0.5.3 (engine coven-code ${active}, pinned 0.9.3)' ;;
  'engine which') echo "${which}" ;;
  *) exit 1 ;;
esac`,
      );
      executable(engine, `[ "$*" = --version ] && echo 'coven-code ${version}'`);
      return prepareRuntime(scratch(t), cli, engine, { probeEngine: true });
    }
    setup('0.9.4', '0.9.4');
    assert.throws(() => setup('0.9.4-rc1', '0.9.4'), /active engine/);
    assert.throws(() => setup('0.9.4', '0.9.3'), /0\.9\.4 executable/);
    assert.throws(() => setup('0.9.4', '0.9.4', '/other'), /disposable engine/);
  },
);
