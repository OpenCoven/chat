import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pairedProfiles } from './paired-profiles.mjs';

const posix = { skip: process.platform === 'win32' };

function fixture(t, beforeBuild = '') {
  const dir = mkdtempSync(join(tmpdir(), 'chat-paired-'));
  // Keep all fixture Git writes inside the temporary repositories, even in a hook.
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
  ]) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const originalPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });
  const roots = ['baseline', 'candidate'].map((name) => {
    const cwd = join(dir, name);
    execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.org',
        'commit',
        '--no-gpg-sign',
        '--allow-empty',
        '-qm',
        name,
      ],
      { cwd },
    );
    return cwd;
  });
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const shim = (name, code) =>
    writeFileSync(join(bin, name), `#!/bin/sh\nset -e\n${code}\n`, { mode: 0o755 });
  for (const name of ['sw_vers', 'sysctl', 'rustc', 'pnpm']) shim(name, 'echo fixture');
  shim(
    'corepack',
    `if [ "$2" = --version ]; then echo fixture; exit 0; fi
${beforeBuild}
mkdir -p "$CARGO_TARGET_DIR/release"
basename "$PWD" > "$CARGO_TARGET_DIR/release/opencoven-chat"`,
  );
  process.env.PATH = `${bin}:${originalPath}`;
  const output = join(dir, 'results');
  const target = join(dir, 'target');
  const cli = join(dir, 'cli');
  const engine = join(dir, 'engine');
  writeFileSync(cli, 'cli');
  writeFileSync(engine, 'engine');
  const order = [];
  const run = (sample) =>
    pairedProfiles({
      roots,
      output,
      target,
      cli,
      engine,
      count: 2,
      measure(binary, rows) {
        order.push(readFileSync(binary, 'utf8').trim());
        for (const stage of ['startup', 'fresh', ...Array(8).fill('resumed'), 'reopen']) {
          rows.push({
            stage,
            ms: 1,
            processes: 1,
            ...(['fresh', 'resumed'].includes(stage) && { listed: false, readyMs: 1 }),
          });
        }
        sample?.(binary, order.length);
      },
    });
  const read = (name) => JSON.parse(readFileSync(join(output, `${name}.json`), 'utf8'));
  return { run, read, order, output, roots, target, cli, engine, shim };
}

test(
  'retains the last profile as failed when the measured application changes',
  posix,
  async (t) => {
    const { run, read, order, output } = fixture(t);
    await assert.rejects(
      run((binary, n) => {
        if (n === 4) writeFileSync(binary, 'replacement');
      }),
      /Binary changed/,
    );
    assert.deepEqual(order, ['baseline', 'candidate', 'candidate', 'baseline']);
    const profiles = read('baseline').profiles;
    assert.deepEqual(
      profiles.map((p) => p.status),
      ['passed', 'failed'],
    );
    assert.equal(profiles[1].rows.length, 11);
    assert.equal(existsSync(join(output, 'comparison.json')), false);
  },
);

test('rejects a dirty candidate before starting the baseline build', posix, async (t) => {
  const { run, roots, output, target } = fixture(t);
  writeFileSync(join(roots[1], 'pending.ts'), 'draft');
  await assert.rejects(run(), /Build checkout must be clean/);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(output), false);
});

test('detects candidate revision drift during the baseline build', posix, async (t) => {
  const { run, target } = fixture(
    t,
    `if [ "$(basename "$PWD")" = baseline ]; then
  git -C ../candidate -c user.name=Fixture -c user.email=test@example.org commit --no-gpg-sign --allow-empty -qm moved
fi`,
  );
  await assert.rejects(run(), /Build checkout revision changed/);
  assert.equal(existsSync(join(target, '1')), false);
});

test('detects untracked source hidden by Git status preferences', posix, async (t) => {
  const { run, roots, shim } = fixture(t);
  shim('git', 'PATH="${PATH#*:}" exec git -c status.showUntrackedFiles=no "$@"');
  writeFileSync(join(roots[1], 'hidden.ts'), 'draft');
  await assert.rejects(run(), /Build checkout must be clean/);
});

test('stops when Git reports partial status with a successful exit', posix, async (t) => {
  const { run, shim } = fixture(t);
  shim(
    'git',
    `if [ "$1" = status ]; then echo "warning: unreadable directory" >&2; fi
PATH="\${PATH#*:}" exec git "$@"`,
  );
  await assert.rejects(run(), /Cannot confirm build checkout status/);
});

test('records each checkout revision when launched with inherited Git paths', posix, async (t) => {
  const { run, roots, read } = fixture(t);
  const heads = roots.map((cwd) =>
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim(),
  );
  process.env.GIT_DIR = join(roots[0], '.git');
  process.env.GIT_INDEX_FILE = join(roots[0], '.git/index');
  process.env.GIT_WORK_TREE = roots[0];
  await run();
  const report = read('comparison');
  assert.equal(report.baseline.revision, heads[0]);
  assert.equal(report.candidate.revision, heads[1]);
  assert.deepEqual(report.invalid, []);
  assert.equal(report.metrics['resumed.ms'].candidate.n, 16);
});

test('an unset checkout variable cannot silently select the observer', posix, async (t) => {
  const { run, roots, output, target } = fixture(t);
  for (const i of [0, 1]) {
    const original = roots[i];
    roots[i] = '';
    await assert.rejects(run(), /Pass two clean checkouts/);
    roots[i] = original;
  }
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(output), false);
});
