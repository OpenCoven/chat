import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pairedProfiles } from './paired-profiles.mjs';

const posix = { skip: process.platform === 'win32' };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-paired-'));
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
