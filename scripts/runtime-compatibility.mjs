// Offline by default. Only --live consults GitHub. Never promote an untested release.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stableTriple } from './runtime-compatibility-versions.mjs';

// Use the policy and both installers beside this script, even from a sibling worktree.
const local = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(local(path), 'utf8');
const targets = ['macos-aarch64', 'macos-x86_64', 'linux-x86_64', 'windows-x86_64'];
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function validate(m) {
  assert.equal(m.format, 1);
  assert.equal(m.channel, 'stable');
  assert.equal(m.chat, JSON.parse(read('package.json')).version);
  assert.deepEqual(m.daemon, ['coven.daemon.v1']);
  // Daemon only. OpenCoven/coven 8181bc7e223c572a60a53401fc50fb5959f5754c.
  // 0.5.6: people can be running this daemon before Chat installs that release (#1375).
  assert.deepEqual(m.reviewed_daemon_builds, ['0.5.5-8-g8181bc7e', '0.5.6']);
  assert.equal(m.runBudget, 1);
  assert.deepEqual(m.wardAudit, {
    migrateFrom: ['0.1.3', '0.2.0'],
    readWrite: '0.3.0',
    downgrade: false,
  });
  assert.ok(m.qualified.includes(m.recommended));
  assert.ok(m.incompatible.includes('0.5.2'));
  assert.equal(
    m.minimum,
    [...m.qualified].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0],
  );
  assert.deepEqual(Object.keys(m.reviewedSources).sort(), [...m.qualified].sort());
  for (const source of Object.values(m.reviewedSources)) {
    assert.match(source.commit, /^[0-9a-f]{40}$/);
    assert.match(source.threads, /^[0-9a-f]{40}$/);
    assert.ok(stableTriple(source.engineDefault), 'Invalid reviewed engine version');
  }
  const threads = read('src-tauri/Cargo.toml').match(
    /^coven-threads-core = .*rev = "([0-9a-f]{40})"/m,
  )?.[1];
  assert.equal(
    threads,
    m.reviewedSources[m.recommended].threads,
    'Chat must use the reviewed Threads classifier',
  );
  const versions = [...m.qualified, ...m.incompatible];
  assert.equal(new Set(versions).size, versions.length);
  for (const version of versions) assert.match(version, stable);
  assert.ok(stableTriple(m.engine.chatMinimum), 'Invalid minimum engine version');
  assert.deepEqual(Object.keys(m.targets).sort(), [...targets].sort());
  for (const target of targets) {
    const { cli, engine } = m.targets[target];
    const ext = target.startsWith('windows') ? 'zip' : 'tar.gz';
    assert.equal(cli.asset, `coven-v${m.recommended}-${target.replace('x86_64', 'x64')}.${ext}`);
    assert.equal(engine.asset, `coven-code-${target}.${ext}`);
    for (const row of [cli, engine]) {
      assert.match(row.sha256, /^[a-f0-9]{64}$/);
      assert.ok(Number.isSafeInteger(row.size) && row.size > 0);
    }
    assert.ok(cli.size <= 128 * 1024 * 1024);
  }
}

// Generate only the pin literals. Preserve the installer's executable allowlists.
function planPins(m, write) {
  validate(m);
  const changes = [];
  for (const [kind, path, constant, version] of [
    ['cli', 'src-tauri/src/coven_install.rs', 'COVEN_VERSION', m.recommended],
    ['engine', 'src-tauri/src/setup.rs', 'ENGINE_VERSION', m.engine.chatMinimum],
  ]) {
    if (write) assert.ok(lstatSync(local(path)).isFile(), `Expected a regular file: ${path}`);
    const source = read(path);
    const declaration = new RegExp(
      `^(pub\\(crate\\) )?const ${constant}: &str = "[^"\\r\\n]+";`,
      'gm',
    );
    assert.equal(
      [...source.matchAll(declaration)].length,
      1,
      `Expected one ${constant} in ${path}`,
    );
    let next = source.replace(declaration, `$1const ${constant}: &str = "${version}";`);
    for (const target of targets) {
      const [os, arch] = target.split('-');
      const row = m.targets[target][kind];
      const start = `("${os}", "${arch}") => `;
      const arms = [...next.matchAll(new RegExp(`^[ \\t]*${RegExp.escape(start)}`, 'gm'))];
      assert.equal(arms.length, 1, `Expected one ${target} pin in ${path}`);
      const offset = arms[0].index + arms[0][0].length;
      const rest = next.slice(offset);
      const pattern =
        kind === 'cli'
          ? /^Some\(release\(\s*"[^"]+",\s*"[a-f0-9]{64}",\s*[\d_]+,/
          : /^\{\s*Some\("[a-f0-9]{64}"\)/;
      assert.match(rest, pattern);
      const pin =
        kind === 'cli'
          ? `Some(release(\n            "${row.asset}",\n            "${row.sha256}",\n            ${row.size.toLocaleString('en-US').replaceAll(',', '_')},`
          : `{\n            Some("${row.sha256}")`;
      next =
        next.slice(0, offset) +
        rest.replace(pattern, pin.replaceAll('\n', source.includes('\r\n') ? '\r\n' : '\n'));
    }
    if (write) {
      changes.push({ path, next, source });
    } else
      assert.ok(
        source === next,
        `Stale pins in ${path}. Run node scripts/runtime-compatibility.mjs --write`,
      );
  }
  return changes;
}

export function syncPins(m, write = false) {
  replacePins(planPins(m, write));
}

// Both installers share a directory, so each rename stays on one filesystem.
// This recovers ordinary I/O errors. A process kill between renames can still
// leave a mixed pair, with the originals in the staging directory.
function replacePins(plan) {
  const changes = plan.filter(({ source, next }) => source !== next);
  for (const { path, source } of plan) {
    assert.ok(read(path) === source, `Changed during refresh: ${path}`);
  }
  if (!changes.length) return;
  const directory = mkdtempSync(local('src-tauri/src/.pin-refresh-'));
  const installed = [];
  let retain = false;
  try {
    const staged = changes.map(({ path, source, next }) => {
      const destination = local(path);
      const stat = lstatSync(destination);
      assert.ok(stat.isFile(), `Expected a regular file: ${path}`);
      const mode = stat.mode & 0o777;
      const backup = join(directory, basename(path));
      const candidate = `${backup}.next`;
      writeFileSync(backup, source, { mode });
      writeFileSync(candidate, next, { mode });
      return { destination, candidate, backup, source, next };
    });
    for (const row of staged) {
      assert.equal(
        readFileSync(row.destination, 'utf8'),
        row.source,
        `Changed during refresh: ${row.destination}`,
      );
      renameSync(row.candidate, row.destination);
      installed.push(row);
    }
  } catch (error) {
    try {
      for (const row of installed.reverse()) {
        assert.ok(
          readFileSync(row.destination, 'utf8') === row.next,
          `Edited during rollback: ${row.destination}`,
        );
        renameSync(row.backup, row.destination);
      }
    } catch (rollback) {
      retain = true;
      throw new AggregateError([error, rollback], `Restore installer backups from ${directory}`);
    }
    throw error;
  } finally {
    if (!retain) rmSync(directory, { recursive: true, force: true });
  }
}

export function verifyRelease(m, kind, release) {
  const version = kind === 'cli' ? m.recommended : m.engine.chatMinimum;
  assert.equal(release.tag_name, `v${version}`);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  for (const target of targets) {
    const { asset, size, sha256 } = m.targets[target][kind];
    const rows = release.assets.filter((a) => a.name === asset);
    assert.equal(rows.length, 1, asset);
    assert.equal(rows[0].size, size, asset);
    assert.equal(rows[0].digest, `sha256:${sha256}`, asset);
  }
}

// Lock the source behind each accepted release as well as its download bytes.
// A newer Threads revision requires fresh migration review even at the same version.
export function verifySource(m, version, { commit, cargo, models, engine, engineRelease }) {
  const source = m.reviewedSources[version];
  assert.equal(commit, source.commit, 'CLI tag moved since qualification');
  const packages = cargo
    .split(/^\[\[package\]\]$/m)
    .filter((block) => /^name = "coven-threads-core"$/m.test(block));
  assert.equal(packages.length, 1, 'Expected one Threads core dependency');
  assert.equal(packages[0].match(/^version = "([^"]+)"$/m)?.[1], m.wardAudit.readWrite);
  assert.equal(
    packages[0].match(/^source = "([^"]+)"$/m)?.[1],
    `git+https://github.com/OpenCoven/coven-threads?rev=${source.threads}#${source.threads}`,
  );
  // A second definition behind #[cfg] could give another platform a different protocol.
  const definitions = models
    .split(/\r?\n/)
    .filter(
      (line) => /\bconst\s+PROTOCOL_VERSION\b/.test(line) && !line.trimStart().startsWith('//'),
    );
  assert.equal(definitions.length, 1, 'Expected one reviewed daemon protocol definition');
  const protocol = definitions[0].match(/^pub const PROTOCOL_VERSION: &str = "([^"]+)";$/m)?.[1];
  assert.ok(m.daemon.includes(protocol), 'Unreviewed daemon protocol');
  // Match the generated engine.lock format. A digest in another TOML table
  // does not pin an engine download, even if the asset name is correct.
  const lines = engine
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(
    lines.slice(0, 3),
    [`version = "${source.engineDefault}"`, 'contract = 1', '[sha256]'],
    'Expected the reviewed engine version, contract and checksum table',
  );
  const digests = new Map();
  for (const line of lines.slice(3)) {
    const match = /^"([^"]+)" = "([0-9a-f]{64})"$/.exec(line);
    assert.ok(match, 'Unexpected entry in engine.lock checksum table');
    assert.ok(!digests.has(match[1]), `Duplicate engine digest for ${match[1]}`);
    digests.set(match[1], match[2]);
  }
  assert.equal(engineRelease.tag_name, `v${source.engineDefault}`);
  assert.equal(engineRelease.draft, false);
  assert.equal(engineRelease.prerelease, false);
  for (const {
    engine: { asset },
  } of Object.values(m.targets)) {
    const rows = engineRelease.assets.filter((row) => row.name === asset);
    assert.equal(rows.length, 1, asset);
    assert.match(rows[0].digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(digests.get(asset), rows[0].digest.slice(7), asset);
  }
}

// npm and GitHub publish independently. Selection must cover both channels,
// while setup must still verify the exact archive it will download.
export function verifyDistribution(m, channel, version) {
  assert.ok(
    m.qualified.includes(version) && !m.incompatible.includes(version),
    `${channel} distributes unqualified Coven ${version}. Check setup and active conversations with its daemon before releasing Chat.`,
  );
}

if (import.meta.main) {
  const flags = process.argv.slice(2);
  if (flags.some((arg) => arg !== '--live' && arg !== '--write')) {
    console.error('Usage: node scripts/runtime-compatibility.mjs [--write] [--live]');
    process.exit(2);
  }
  const m = JSON.parse(read('runtime-compatibility.json'));
  const changes = planPins(m, flags.includes('--write'));
  if (flags.includes('--live')) {
    const release = (repo, ref) =>
      JSON.parse(
        execFileSync('gh', ['api', `repos/OpenCoven/${repo}/releases/${ref}`], {
          encoding: 'utf8',
        }),
      );
    const latest = release('coven', 'latest');
    assert.match(latest.tag_name, /^v/);
    verifyDistribution(m, 'GitHub', latest.tag_name.slice(1));
    const npm = await fetch('https://registry.npmjs.org/@opencoven%2fcli/latest', {
      signal: AbortSignal.timeout(30_000),
    });
    assert.ok(npm.ok, `npm registry returned ${npm.status}`);
    const published = await npm.json();
    assert.equal(published.name, '@opencoven/cli');
    verifyDistribution(m, 'npm', published.version);
    const pinned =
      latest.tag_name === `v${m.recommended}` ? latest : release('coven', `tags/v${m.recommended}`);
    verifyRelease(m, 'cli', pinned);
    verifyRelease(m, 'engine', release('coven-code', `tags/v${m.engine.chatMinimum}`));
    for (const version of m.qualified) {
      const source = m.reviewedSources[version];
      const api = (...args) =>
        execFileSync('gh', ['api', ...args], { encoding: 'utf8', timeout: 60000 });
      const readSource = (path) =>
        api(
          '-H',
          'Accept: application/vnd.github.raw+json',
          `repos/OpenCoven/coven/contents/${path}?ref=${source.commit}`,
        );
      verifySource(m, version, {
        commit: api(`repos/OpenCoven/coven/commits/v${version}`, '--jq', '.sha').trim(),
        cargo: readSource('Cargo.lock'),
        models: readSource('crates/coven-client/src/models.rs'),
        engine: readSource('crates/coven-cli/engine.lock'),
        engineRelease: release('coven-code', `tags/v${source.engineDefault}`),
      });
    }
  }
  replacePins(changes);
  console.log(
    `${flags.includes('--live') ? 'Live' : 'Offline'} check: Chat ${m.chat} / Coven ${m.recommended} / engine ${m.engine.chatMinimum} pins agree.`,
  );
}
