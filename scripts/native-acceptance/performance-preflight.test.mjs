import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkAccessibility } from './performance-preflight.mjs';

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'chat-preflight-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function executable(path, script) {
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
}

test(
  'a denied driver stops before building or writing paired evidence',
  {
    skip: process.platform !== 'darwin',
  },
  (t) => {
    const root = scratch(t);
    executable(join(root, 'swiftc'), 'echo "$3" > target\ncp helper "$3"');
    executable(join(root, 'helper'), 'echo \'{"ok":true,"accessibility":false}\'');
    executable(join(root, 'corepack'), 'touch built\nexit 1');
    const script = join(import.meta.dirname, 'desktop-performance.mjs');
    for (const args of [[], ['--paired', '.', '.', 'profiles']]) {
      const result = spawnSync(process.execPath, [script, 'cli', 'engine', '2', ...args], {
        cwd: root,
        env: { PATH: `${root}:/usr/bin:/bin`, HOME: root, CFFIXED_USER_HOME: root },
        encoding: 'utf8',
        timeout: 15000,
        killSignal: 'SIGKILL',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Accessibility access/);
      assert(!existsSync(join(root, 'built')));
      assert(!existsSync(join(root, 'profiles')));
      assert(!existsSync(dirname(readFileSync(join(root, 'target'), 'utf8').trim())));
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
