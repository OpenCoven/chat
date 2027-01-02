import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  syncPins,
  validate,
  verifyDistribution,
  verifyRelease,
  verifySource,
} from './runtime-compatibility.mjs';

const policy = JSON.parse(
  readFileSync(new URL('../runtime-compatibility.json', import.meta.url), 'utf8'),
);
test('offline policy agrees with both installers', () => syncPins(policy));
test('incompatible or malformed policies cannot authorize a runtime', () => {
  for (const patch of [
    { qualified: [...policy.qualified, '0.5.2'] },
    { qualified: [...policy.qualified, '1.0.0-rc.1'] },
    { recommended: '0.5.2' },
    { targets: {} },
    { runBudget: 0 },
    { wardAudit: { ...policy.wardAudit, downgrade: true } },
    { daemon: [] },
    { reviewed_daemon_builds: ['0.5.5-8-g8181bc7f'] },
    { reviewed_daemon_builds: ['0.5.5-*'] },
  ])
    assert.throws(() => validate({ ...policy, ...patch }));
});
for (const kind of ['cli', 'engine']) {
  test(`${kind} release metadata must match all reviewed digests, sizes and versions`, () => {
    const version = kind === 'cli' ? policy.recommended : policy.engine.chatMinimum;
    const assets = Object.values(policy.targets).map((row) => ({
      name: row[kind].asset,
      size: row[kind].size,
      digest: `sha256:${row[kind].sha256}`,
    }));
    const release = { tag_name: `v${version}`, assets, draft: false, prerelease: false };
    verifyRelease(policy, kind, release);
    for (const patch of [
      { draft: true },
      { prerelease: true },
      { tag_name: 'v99.0.0' },
      { assets: assets.slice(1) },
      { assets: [...assets, assets[0]] },
      { assets: [{ ...assets[0], size: 1 }, ...assets.slice(1)] },
      { assets: [{ ...assets[0], digest: null }, ...assets.slice(1)] },
    ]) {
      assert.throws(() => verifyRelease(policy, kind, { ...release, ...patch }));
    }
  });
}

test('the packaged runner follows managed and historical setup locations', async () => {
  const { covenCli } = await import('./native-acceptance/installed-cli.mjs');
  for (const windows of [true, false]) {
    const args = { windows, home: '/user', local: '/local' };
    const first = covenCli({ ...args, exists: () => false });
    assert.ok(first.includes(policy.recommended));
    assert.equal(covenCli({ ...args, exists: () => true }), first);
    const legacy = covenCli({ ...args, exists: (p) => p !== first });
    assert.ok(!legacy.includes(policy.recommended));
    assert.ok(legacy.endsWith(windows ? 'coven.exe' : 'coven'));
  }
});

test('review the exact CLI tag, Threads revision, protocol and CLI engine assets', () => {
  const version = policy.recommended;
  const { commit, threads, engineDefault } = policy.reviewedSources[version];
  const assets = Object.values(policy.targets).map(({ engine }) => ({
    name: engine.asset,
    digest: `sha256:${'b'.repeat(64)}`,
  }));
  const fixture = {
    commit,
    cargo: `[[package]]
name = "coven-threads-core"
version = "${policy.wardAudit.readWrite}"
source = "git+https://github.com/OpenCoven/coven-threads?rev=${threads}#${threads}"`,
    models: `pub const PROTOCOL_VERSION: &str = "${policy.daemon[0]}";`,
    engine: [
      `version = "${engineDefault}"`,
      'contract = 1',
      '[sha256]',
      ...assets.map(({ name, digest }) => `"${name}" = "${digest.slice(7)}"`),
    ].join('\n'),
    engineRelease: { tag_name: `v${engineDefault}`, draft: false, prerelease: false, assets },
  };
  verifySource(policy, version, fixture);
  for (const second of [
    fixture.models,
    'pub const PROTOCOL_VERSION: &str = "coven.daemon.v2";',
    '  pub const PROTOCOL_VERSION: &str = WINDOWS_PROTOCOL;',
  ]) {
    const models = `#[cfg(unix)]\n${fixture.models}\n#[cfg(windows)]\n${second}`;
    assert.throws(() => verifySource(policy, version, { ...fixture, models }), /daemon protocol/);
  }
  for (const patch of [
    { commit: '0'.repeat(40) },
    { cargo: fixture.cargo.replace(threads, '1'.repeat(40)) },
    { cargo: fixture.cargo.replace(policy.wardAudit.readWrite, '9.9.9') },
    { models: 'pub const PROTOCOL_VERSION: &str = "coven.daemon.v99";' },
    { engine: fixture.engine.replace(engineDefault, '0.0.1') },
    { engine: fixture.engine.replace('contract = 1', 'contract = 2') },
    { engine: fixture.engine.replace('[sha256]', '[other]') },
    { engine: fixture.engine.replace('[sha256]', '[sha256]\n[other]') },
    { engine: fixture.engine.replace('[sha256]', 'contract = 2\n[sha256]') },
    { engine: fixture.engine.replace('[sha256]', 'version = "0.0.1"\n[sha256]') },
    { engine: `[other]\n${fixture.engine}` },
    { engine: fixture.engine.replace('b'.repeat(64), 'c'.repeat(64)) },
    { engineRelease: { ...fixture.engineRelease, assets: assets.slice(1) } },
  ])
    assert.throws(() => verifySource(policy, version, { ...fixture, ...patch }));
});

test('only the historical Windows app inherits the managed CLI prefix', async () => {
  const { historicalWindowsEnv } = await import('./native-acceptance/installed-cli.mjs');
  for (const key of ['Path', 'PATH']) {
    const env = { [key]: 'C:\\Windows', LOCALAPPDATA: 'D:\\Local' };
    const old = historicalWindowsEnv(env, 'D:\\Managed Runtime\\coven.exe');
    assert.deepEqual(old, { ...env, [key]: 'D:\\Managed Runtime;C:\\Windows' });
    assert.equal(env[key], 'C:\\Windows');
  }
});

test('a newer reviewed npm CLI can coexist with the managed GitHub release', () => {
  verifyDistribution(policy, 'GitHub', policy.recommended);
  verifyDistribution(policy, 'npm', '0.5.5');
  for (const channel of ['npm', 'GitHub']) {
    for (const version of ['0.5.2', '0.5.5-rc.1', '99.0.0', undefined]) {
      assert.throws(() => verifyDistribution(policy, channel, version), /unqualified/);
    }
  }
});

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), 'chat-pins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [
    'scripts/runtime-compatibility.mjs',
    'scripts/runtime-compatibility-versions.mjs',
    'scripts/installer-recovery.mjs',
    'runtime-compatibility.json',
    'package.json',
    'src-tauri/Cargo.toml',
    'src-tauri/src/coven_install.rs',
    'src-tauri/src/setup.rs',
  ]) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(new URL(`../${file}`, import.meta.url), path);
  }
  return root;
}

test('a pin refresh changes only the checkout containing the invoked script', (t) => {
  const owner = checkout(t);
  const other = checkout(t);
  const path = 'src-tauri/src/coven_install.rs';
  const original = readFileSync(join(owner, path), 'utf8');
  const stale = original.replace(
    `COVEN_VERSION: &str = "${policy.recommended}"`,
    'COVEN_VERSION: &str = "0.0.0"',
  );
  assert.notEqual(stale, original);
  for (const root of [owner, other]) writeFileSync(join(root, path), stale);
  const result = spawnSync(
    process.execPath,
    [join(owner, 'scripts/runtime-compatibility.mjs'), '--write'],
    { cwd: other, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(other, path), 'utf8'), stale);
  assert.equal(readFileSync(join(owner, path), 'utf8'), original);
});

test('a misspelled live check cannot pass offline or refresh pins', (t) => {
  const root = checkout(t);
  const target = join(root, 'src-tauri/src/coven_install.rs');
  const original = readFileSync(target, 'utf8');
  const stale = original.replace(
    `COVEN_VERSION: &str = "${policy.recommended}"`,
    'COVEN_VERSION: &str = "0.0.0"',
  );
  writeFileSync(target, stale);
  for (const flag of ['--liv', '--live=false', 'live']) {
    const result = spawnSync(
      process.execPath,
      ['scripts/runtime-compatibility.mjs', '--write', flag],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: .*--live/);
    assert.equal(result.stdout, '');
    assert.equal(readFileSync(target, 'utf8'), stale);
  }
});

test('qualification distinguishes CLI identity from version prefixes and embedded engine pins', async () => {
  const { isCoven, setupNames } = await import('./runtime-compatibility-versions.mjs');
  const expected = '0.5.5';
  for (const output of ['coven 0.5.5', 'coven v0.5.5 (engine not installed, pinned 0.9.4)']) {
    assert.ok(isCoven(output, expected));
    assert.ok(
      setupNames(`This computer has ${output}. Chat supports Coven 0.5.3.`, expected, '0.5.3'),
    );
  }
  for (const output of [
    'coven v0.5.50',
    'coven v0.5.5-rc.1',
    'coven v0.5.3 (engine coven-code 0.5.5)',
    'coven v0.5.5\nmore',
  ]) {
    assert.equal(isCoven(output, expected), false);
  }
  assert.equal(
    setupNames('This computer has coven v0.5.50. Chat supports Coven 0.5.3.', expected, '0.5.3'),
    false,
  );
  assert.equal(
    setupNames('This computer has coven v0.5.5. Chat supports Coven 0.5.30.', expected, '0.5.3'),
    false,
  );
});

test('engine qualification matches setup stable u64 triples, even when a prerelease looks newer', async () => {
  const { engineMeetsMinimum } = await import('./runtime-compatibility-versions.mjs');
  for (const version of [
    '0.9.3',
    '1.0.0-rc.1',
    '1.0.0+dev',
    '1.0.0.1',
    '1.03.1',
    '1',
    '1..0',
    '18446744073709551616.0.0',
    null,
  ]) {
    assert.equal(engineMeetsMinimum(version, '0.9.4'), false, String(version));
  }
  for (const version of ['0.9.4', ' v0.10.0 ', '1.0.0', '18446744073709551615.0.0']) {
    assert.equal(engineMeetsMinimum(version, '0.9.4'), true, version);
  }
  assert.equal(engineMeetsMinimum('9007199254740992.0.0', '9007199254740993.0.0'), false);
  const overflow = '0.9.18446744073709551616';
  assert.throws(() => validate({ ...policy, engine: { chatMinimum: overflow } }));
  const changed = structuredClone(policy);
  changed.reviewedSources[policy.recommended].engineDefault = overflow;
  assert.throws(() => validate(changed));
});

function refresh(root, ...flags) {
  return spawnSync(process.execPath, ['scripts/runtime-compatibility.mjs', '--write', ...flags], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
  });
}

test('a malformed second installer leaves the stale first installer intact', (t) => {
  const root = checkout(t);
  const cli = join(root, 'src-tauri/src/coven_install.rs');
  const engine = join(root, 'src-tauri/src/setup.rs');
  const stale = readFileSync(cli, 'utf8').replace(policy.recommended, '0.0.0');
  writeFileSync(cli, stale);
  writeFileSync(engine, readFileSync(engine, 'utf8').replaceAll('ENGINE_VERSION', 'UNKNOWN'));
  const result = refresh(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENGINE_VERSION/);
  assert.equal(readFileSync(cli, 'utf8'), stale);
});

test('comments cannot mask stale constants and duplicate target arms block writes', (t) => {
  const root = checkout(t);
  const path = join(root, 'src-tauri/src/setup.rs');
  const source = readFileSync(path, 'utf8');
  const declaration = `const ENGINE_VERSION: &str = "${policy.engine.chatMinimum}";`;
  const comment = `// ${declaration}\n`;
  const stale = source.replace(declaration, 'const ENGINE_VERSION: &str = "0.0.0";');
  writeFileSync(path, comment + stale);
  const result = refresh(root);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path, 'utf8'), comment + source);
  for (const extra of [declaration, '        ("macos", "aarch64") => None,']) {
    const ambiguous = `${stale}\n${extra}\n`;
    writeFileSync(path, ambiguous);
    assert.equal(refresh(root).status, 1);
    assert.equal(readFileSync(path, 'utf8'), ambiguous);
  }
});

test('a failed engine replacement restores the CLI and leaves both originals available', (t) => {
  const root = checkout(t);
  const files = ['coven_install.rs', 'setup.rs'].map((name) => join(root, 'src-tauri/src', name));
  const originals = files.map((file, index) => {
    const version = index ? policy.engine.chatMinimum : policy.recommended;
    const stale = readFileSync(file, 'utf8').replace(`&str = "${version}"`, '&str = "0.0.0"');
    writeFileSync(file, stale);
    return stale;
  });
  const preload = join(root, 'deny.cjs');
  writeFileSync(
    preload,
    `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(to).endsWith('setup.rs')) throw new Error('fixture replacement denied');
      rename(from, to);
    };
    require('node:module').syncBuiltinESMExports();
  `,
  );
  const result = spawnSync(
    process.execPath,
    ['--require', preload, 'scripts/runtime-compatibility.mjs', '--write'],
    { cwd: root, encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture replacement denied/);
  assert.deepEqual(
    files.map((file) => readFileSync(file, 'utf8')),
    originals,
  );
  assert.deepEqual(readdirSync(dirname(files[0])).sort(), ['coven_install.rs', 'setup.rs']);
  assert.equal(refresh(root).status, 0);
});

test('a failed live check cannot promote unverified pins', (t) => {
  const root = checkout(t);
  const path = join(root, 'src-tauri/src/coven_install.rs');
  const stale = readFileSync(path, 'utf8').replace(policy.recommended, '0.0.0');
  writeFileSync(path, stale);
  const result = spawnSync(
    process.execPath,
    ['scripts/runtime-compatibility.mjs', '--live', '--write'],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
      env: { ...process.env, PATH: root },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gh ENOENT/);
  assert.equal(readFileSync(path, 'utf8'), stale);
});

test('Windows checkouts compare cleanly and preserve CRLF when regenerating pins', (t) => {
  const root = checkout(t);
  for (const name of ['setup.rs', 'coven_install.rs']) {
    const path = join(root, 'src-tauri/src', name);
    const expected = readFileSync(path, 'utf8').replace(/\r?\n/g, '\r\n');
    writeFileSync(path, expected.replace(/"[0-9a-f]{64}"/, `"${'0'.repeat(64)}"`));
    const result = refresh(root);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(path, 'utf8'), expected);
  }
});

test(
  'a linked installer cannot redirect a refresh into another checkout',
  { skip: process.platform === 'win32' },
  (t) => {
    const root = checkout(t);
    const path = join(root, 'src-tauri/src/coven_install.rs');
    const other = join(checkout(t), 'src-tauri/src/coven_install.rs');
    const stale = readFileSync(other, 'utf8').replace(policy.recommended, '0.0.0');
    writeFileSync(other, stale);
    rmSync(path);
    symlinkSync(other, path);
    const result = refresh(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /regular file/);
    assert.equal(readFileSync(other, 'utf8'), stale);
    assert.equal(readFileSync(path, 'utf8'), stale);
  },
);

test('a linked installer directory cannot redirect writes to a sibling', (t) => {
  const root = checkout(t);
  const other = join(checkout(t), 'src-tauri/src');
  const dir = join(root, 'src-tauri/src');
  const target = join(other, 'setup.rs');
  const stale = readFileSync(target, 'utf8').replaceAll(policy.engine.chatMinimum, '0.0.0');
  writeFileSync(target, stale);
  rmSync(dir, { recursive: true });
  symlinkSync(other, dir, 'junction');
  assert.equal(refresh(root).status, 1);
  assert.equal(readFileSync(target, 'utf8'), stale);
});

test('refresh refuses shared files and lossy input', (t) => {
  for (const linked of [true, false]) {
    const root = checkout(t);
    const path = join(root, 'src-tauri/src/setup.rs');
    const stale = readFileSync(path, 'utf8').replaceAll(policy.engine.chatMinimum, '0.0.0');
    const bytes = Buffer.concat([Buffer.from(stale), Buffer.from(linked ? [] : [0xff])]);
    writeFileSync(path, bytes);
    if (linked) linkSync(path, join(root, 'alias'));
    assert.equal(refresh(root).status, 1);
    assert.deepEqual(readFileSync(path), bytes);
  }
});

test('recovery is explicit, repeatable and distinct from qualification', (t) => {
  const root = checkout(t);
  const dir = join(root, 'src-tauri/src');
  const recover = (...flags) =>
    spawnSync(process.execPath, ['scripts/runtime-compatibility.mjs', '--recover', ...flags], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
  for (const flag of ['--live', '--recover', '--write']) assert.equal(recover(flag).status, 2);
  for (let i = 0; i < 2; i++) {
    const result = recover();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No pending installer refresh/);
    assert.doesNotMatch(result.stdout, /pins agree/);
  }
  for (const name of ['.pin-refresh', '.pin-refresh-legacy']) {
    const path = join(dir, name);
    mkdirSync(path);
    assert.equal(refresh(root).status, 1);
    assert.equal(recover().status, 1);
    assert.deepEqual(readdirSync(path), []);
    rmSync(path, { recursive: true });
  }
});

function liveFixture(t, scenario) {
  const root = checkout(t);
  const path = join(root, 'src-tauri/src/setup.rs');
  const source = readFileSync(path, 'utf8');
  const stale = source.replace(
    `ENGINE_VERSION: &str = "${policy.engine.chatMinimum}"`,
    'ENGINE_VERSION: &str = "0.0.0"',
  );
  assert.notEqual(stale, source);
  writeFileSync(path, stale);
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      new URL('./fixtures/runtime-distributions.mjs', import.meta.url).href,
      'scripts/runtime-compatibility.mjs',
      '--live',
      '--write',
    ],
    {
      cwd: root,
      env: { ...process.env, DISTRIBUTION_FIXTURE: scenario },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  return { result, source, stale, actual: readFileSync(path, 'utf8') };
}

for (const scenario of ['independent', 'draft', 'missing', 'moved', 'asset', 'npm', 'policy']) {
  test(`live pin refresh checks distribution evidence: ${scenario}`, (t) => {
    const { result, source, stale, actual } = liveFixture(t, scenario);
    const success = scenario === 'independent';
    assert.equal(result.status, success ? 0 : 1, result.stderr);
    assert.equal(actual, success ? source : stale);
    if (success) assert.match(result.stdout, /Live check/);
  });
}

for (const scenario of ['truncated', 'transport', 'offline', 'timeout']) {
  test(`live dependency failures stay bounded and private: ${scenario}`, (t) => {
    const { result, stale, actual } = liveFixture(t, scenario);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /fixture-private-body|file:\/\/|chat-pins-/);
    assert.match(result.stderr, scenario === 'offline' ? /npm/ : /GitHub/);
    assert.equal(actual, stale);
  });
}

for (const [label, change] of [
  ['missing version', (s) => s.replace('const COVEN_VERSION:', 'const OTHER:')],
  ['second declaration', (s) => `${s}\nconst  COVEN_VERSION : &str = "0.0.0";\n`],
  [
    'shadowing compact arm',
    (s) =>
      s.replace('match (os, arch) {', 'match (os, arch) {\n        ("macos","aarch64") => None,'),
  ],
  [
    'shadowing wildcard',
    (s) => s.replace('match (os, arch) {', 'match (os, arch) {\n        ("macos", _) => None,'),
  ],
  ['missing target', (s) => s.replace('("macos", "aarch64") =>', '("other", "aarch64") =>')],
]) {
  test(`malformed first installer blocks verification and refresh: ${label}`, (t) => {
    const root = checkout(t);
    const cli = join(root, 'src-tauri/src/coven_install.rs');
    const engine = join(root, 'src-tauri/src/setup.rs');
    const source = readFileSync(cli, 'utf8');
    const text = change(source);
    assert.notEqual(text, source);
    writeFileSync(cli, text);
    const check = spawnSync(process.execPath, ['scripts/runtime-compatibility.mjs'], {
      cwd: root,
      timeout: 10000,
    });
    assert.equal(check.status, 1);
    const stale = readFileSync(engine, 'utf8').replaceAll(policy.engine.chatMinimum, '0.0.0');
    writeFileSync(engine, stale);
    assert.equal(refresh(root).status, 1);
    assert.equal(readFileSync(cli, 'utf8'), text);
    assert.equal(readFileSync(engine, 'utf8'), stale);
  });
}
