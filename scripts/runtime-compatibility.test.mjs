import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { syncPins, validate, verifyRelease } from './runtime-compatibility.mjs';

const policy = JSON.parse(readFileSync('runtime-compatibility.json', 'utf8'));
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
