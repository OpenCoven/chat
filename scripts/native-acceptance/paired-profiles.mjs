import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { arch, loadavg, release } from 'node:os';
import { join, resolve } from 'node:path';
import { compare } from './compare-performance.mjs';

const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const query = (cwd, command, ...args) =>
  execFileSync(command, args, { cwd, encoding: 'utf8' }).trim();

function observerDigest() {
  const hash = createHash('sha256');
  const files = readdirSync(import.meta.dirname)
    .filter((file) => file.endsWith('.mjs'))
    .sort();
  for (const file of [...files, 'mac/NativeDriver.swift'])
    hash.update(file).update(digest(join(import.meta.dirname, file)));
  return hash.digest('hex');
}

function cleanRevision(cwd, env) {
  // Git can omit unreadable directories with only a warning and a zero exit.
  const result = spawnSync(
    'git',
    ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none'],
    { cwd, encoding: 'utf8', env: { ...env, GIT_OPTIONAL_LOCKS: '0' } },
  );
  assert(
    !result.error && result.status === 0 && !result.stderr,
    'Cannot confirm build checkout status',
  );
  assert(!result.stdout, 'Build checkout must be clean');
  return execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd,
    env,
    encoding: 'utf8',
  }).trim();
}

export async function pairedProfiles({ roots, output, count, cli, engine, target, measure }) {
  assert(count >= 2 && count <= 1000 && count % 2 === 0, 'Pass an even count from 2 to 1000');
  // A quoted, unset shell variable is an empty argument. resolve('') would build the observer.
  assert(
    roots.length === 2 &&
      roots.every((root) => typeof root === 'string' && root.length > 0) &&
      output,
    'Pass two clean checkouts and a new output directory',
  );
  // A parent Git process can export paths that override both build directories.
  const env = {
    ...process.env,
    GIT_DIR: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_WORK_TREE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_PREFIX: undefined,
    GIT_IMPLICIT_WORK_TREE: undefined,
  };
  // Pin both revisions before an expensive build can outlive a checkout change.
  const checkouts = roots.map((root) => {
    const cwd = resolve(root);
    return { cwd, revision: cleanRevision(cwd, env) };
  });
  mkdirSync(output, { mode: 0o700 });
  const common = {
    version: 1,
    campaign: randomUUID(),
    planned: count,
    cli: digest(cli),
    engine: digest(engine),
    observer: observerDigest(),
    environment: {
      arch: arch(),
      os: release(),
      node: process.version,
      macOS: query('.', 'sw_vers', '-productVersion'),
      model: query('.', 'sysctl', '-n', 'hw.model'),
      rust: query('.', 'rustc', '--version'),
      pnpm: query('.', 'pnpm', '--version'),
    },
  };
  const builds = checkouts.map(({ cwd, revision }, i) => {
    const verifyCheckout = () =>
      assert.equal(cleanRevision(cwd, env), revision, 'Build checkout revision changed');
    verifyCheckout();
    const dir = join(target, String(i));
    execFileSync(
      'corepack',
      [
        'pnpm',
        'app:build',
        '--no-bundle',
        '--config',
        '{"identifier":"ai.opencoven.chat.performance"}',
      ],
      { cwd, env: { ...env, CARGO_TARGET_DIR: dir }, stdio: 'inherit' },
    );
    verifyCheckout();
    const binary = join(dir, 'release/opencoven-chat');
    const toolchain = {
      node: query(cwd, 'node', '--version'),
      rust: query(cwd, 'rustc', '--version'),
      pnpm: query(cwd, 'corepack', 'pnpm', '--version'),
    };
    const record = { ...common, toolchain, revision, binary: digest(binary), profiles: [] };
    const file = join(output, i ? 'candidate.json' : 'baseline.json');
    const save = () => {
      writeFileSync(file + '.tmp', JSON.stringify(record), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    };
    save();
    const verifyInputs = () =>
      assert(
        digest(binary) === record.binary &&
          digest(cli) === common.cli &&
          digest(engine) === common.engine,
        'Binary changed',
      );
    return { record, save, binary, verifyInputs };
  });
  for (let pair = 0; pair < count; pair++) {
    for (let order = 0; order < 2; order++) {
      const { record, save, binary, verifyInputs } = builds[(pair + order) % 2];
      const profile = { order, status: 'interrupted', rows: [], load: loadavg() };
      record.profiles.push(profile);
      save();
      try {
        verifyInputs();
        await measure(binary, profile.rows, save);
        verifyInputs();
        profile.status = 'passed';
      } catch (error) {
        profile.status = 'failed';
        throw error;
      } finally {
        save();
      }
    }
  }
  const report = compare(builds[0].record, builds[1].record);
  writeFileSync(join(output, 'comparison.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  assert(!report.invalid.length && !report.violations.length, 'Invalid paired samples');
}
