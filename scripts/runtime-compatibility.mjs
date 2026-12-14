// Offline by default. Only --live consults GitHub. Never promote an untested release.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = (path) => readFileSync(path, 'utf8');
const targets = ['macos-aarch64', 'macos-x86_64', 'linux-x86_64', 'windows-x86_64'];
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function validate(m) {
  assert.equal(m.format, 1);
  assert.equal(m.channel, 'stable');
  assert.equal(m.chat, JSON.parse(read('package.json')).version);
  assert.deepEqual(m.daemon, ['coven.daemon.v1']);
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
  const versions = [...m.qualified, ...m.incompatible];
  assert.equal(new Set(versions).size, versions.length);
  for (const version of [...versions, m.engine.cliDefault, m.engine.chatMinimum])
    assert.match(version, stable);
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
    assert.ok(cli.size <= 64 * 1024 * 1024);
  }
}

// Generate only the pin literals. Preserve the installer's executable allowlists.
export function syncPins(m, write = false) {
  validate(m);
  for (const [kind, path, constant, version] of [
    ['cli', 'src-tauri/src/coven_install.rs', 'COVEN_VERSION', m.recommended],
    ['engine', 'src-tauri/src/setup.rs', 'ENGINE_VERSION', m.engine.chatMinimum],
  ]) {
    const source = read(path);
    const declaration = new RegExp(`const ${constant}: &str = "[^"]+";`);
    assert.match(source, declaration);
    let next = source.replace(declaration, `const ${constant}: &str = "${version}";`);
    for (const target of targets) {
      const [os, arch] = target.split('-');
      const row = m.targets[target][kind];
      const start = `("${os}", "${arch}") => `;
      const offset = next.indexOf(start);
      assert.ok(offset >= 0, target);
      const rest = next.slice(offset + start.length);
      const pattern =
        kind === 'cli'
          ? /^Some\(release\(\s*"[^"]+",\s*"[a-f0-9]{64}",\s*[\d_]+,/
          : /^\{\s*Some\("[a-f0-9]{64}"\)/;
      assert.match(rest, pattern);
      const pin =
        kind === 'cli'
          ? `Some(release(\n            "${row.asset}",\n            "${row.sha256}",\n            ${row.size.toLocaleString('en-US').replaceAll(',', '_')},`
          : `{\n            Some("${row.sha256}")`;
      next = next.slice(0, offset + start.length) + rest.replace(pattern, pin);
    }
    if (write) writeFileSync(path, next);
    else
      assert.ok(
        source === next,
        `Stale pins in ${path}. Run node scripts/runtime-compatibility.mjs --write`,
      );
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const m = JSON.parse(read('runtime-compatibility.json'));
  syncPins(m, process.argv.includes('--write'));
  if (process.argv.includes('--live')) {
    const release = (repo, ref) =>
      JSON.parse(
        execFileSync('gh', ['api', `repos/OpenCoven/${repo}/releases/${ref}`], {
          encoding: 'utf8',
        }),
      );
    const latest = release('coven', 'latest');
    if (latest.tag_name !== `v${m.recommended}`) {
      console.error(
        'Review this release before promotion. Verify the migration boundary and packaged conversations on all targets.',
      );
      console.error(
        JSON.stringify(
          {
            candidate: latest.tag_name,
            assets: latest.assets.map(({ name, size, digest }) => ({ name, size, digest })),
          },
          null,
          2,
        ),
      );
    }
    verifyRelease(m, 'cli', latest);
    verifyRelease(m, 'engine', release('coven-code', `tags/v${m.engine.chatMinimum}`));
  }
  console.log(
    `Chat ${m.chat} / Coven ${m.recommended} / engine ${m.engine.chatMinimum} pins agree.`,
  );
}
