// Historical release regression. These pins must stay fixed as Chat moves forward.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const digests = {
  'linux-x64': [
    '9639342c6714d72cb84fc141069305dfe2c46f95a963bc380e22fd65769dab97',
    'cb2b7ee1abb4cd66c2af9bea9898f8e5d4a707e52122c045106f0177f080e88e',
  ],
  'macos-aarch64': [
    'c73e5e1076ea2865e5bcd27ed91f7dbf86ad368ca801e34b0529abcdf36273d6',
    '6cebbdd6cf25f615b4deddfb8a0ce34a3c6cdc63bf1699bf41774646b2d189b8',
  ],
};
const target =
  process.platform === 'darwin' && process.arch === 'arm64'
    ? 'macos-aarch64'
    : `${process.platform}-${process.arch}`;
assert.ok(Object.hasOwn(digests, target), 'Unsupported historical release target');
const scratch = mkdtempSync(join(tmpdir(), 'ward-boundary-'));
try {
  for (const [index, version] of ['0.5.2', '0.5.3'].entries()) {
    const dir = join(scratch, version);
    mkdirSync(dir);
    const asset = `coven-v${version}-${target}.tar.gz`;
    const file = join(dir, asset);
    execFileSync('curl', [
      '-fsSL',
      '--retry',
      '3',
      '--max-time',
      '120',
      '-o',
      file,
      `https://github.com/OpenCoven/coven/releases/download/v${version}/${asset}`,
    ]);
    assert.equal(
      createHash('sha256').update(readFileSync(file)).digest('hex'),
      digests[target][index],
    );
    execFileSync('tar', ['-xzf', file, '-C', dir, 'coven']);
  }
  execFileSync(
    'python3',
    [
      fileURLToPath(new URL('./ci/ward-populated.py', import.meta.url)),
      join(scratch, '0.5.2', 'coven'),
      join(scratch, '0.5.3', 'coven'),
    ],
    { stdio: 'inherit', timeout: 180000 },
  );
  for (const sequence of ['22323', '3323']) {
    const home = join(scratch, sequence);
    mkdirSync(home);
    const env = { HOME: home, COVEN_HOME: join(home, '.coven'), PATH: '/usr/bin:/bin' };
    let upgraded = false;
    const dump = () =>
      execFileSync(
        'python3',
        [
          '-c',
          `import sqlite3,sys
db=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
assert db.execute("pragma integrity_check").fetchone()==("ok",)
print("\\n".join(db.iterdump()))`,
          join(env.COVEN_HOME, 'coven.sqlite3'),
        ],
        { encoding: 'utf8' },
      );
    for (const patch of sequence) {
      const reject = upgraded && patch === '2';
      const before = reject ? dump() : null;
      const run = spawnSync(join(scratch, `0.5.${patch}`, 'coven'), ['status'], {
        env,
        cwd: home,
        encoding: 'utf8',
        timeout: 30000,
      });
      assert.equal(run.status, reject ? 1 : 0, run.error?.message ?? run.stderr);
      if (reject) {
        assert.match(run.stderr, /unsupported ward_audit schema fingerprint/);
        assert.ok(before === dump(), 'Rejected downgrade changed the logical store');
      }
      upgraded ||= patch === '3';
      assert.equal(dump().includes('ward_audit_require_owner_attested_close_insert'), upgraded);
      console.log(target, sequence, `0.5.${patch}`, run.status);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
