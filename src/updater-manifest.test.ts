// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { expectedUpdaterArtifacts } from '../scripts/release-smoke.mjs';
import { buildUpdaterManifest } from '../scripts/updater-manifest.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stage(version = '1.2.3') {
  const releaseDir = mkdtempSync(join(tmpdir(), 'updater-feed-'));
  directories.push(releaseDir);
  for (const name of expectedUpdaterArtifacts(version).keys()) {
    writeFileSync(join(releaseDir, name), name);
    writeFileSync(join(releaseDir, `${name}.sig`), `signed ${name}\n`);
  }
  return {
    releaseDir,
    version,
    tag: `v${version}`,
    repo: 'OpenCoven/chat',
    notes: 'Release notes',
    pubDate: '2026-12-01T12:00:00Z',
  };
}

it('keeps prerelease downloads on the exact release tag', () => {
  const options = stage('1.2.3-rc.1');
  expect(buildUpdaterManifest(options).platforms['linux-x86_64']?.url).toBe(
    'https://github.com/OpenCoven/chat/releases/download/v1.2.3-rc.1/Coven.Chat_1.2.3-rc.1_amd64.AppImage',
  );
  expect(() => buildUpdaterManifest({ ...options, tag: 'v1.2.3' })).toThrow(/tag.*v1\.2\.3-rc\.1/i);
});

it.each(['01.2.3', '1.2', '1.2.3-01', '1.2.3+build'])(
  'rejects an unusable release version %s',
  (version) => {
    expect(() => buildUpdaterManifest(stage(version))).toThrow(/version/i);
  },
);

it.each([
  'chat',
  'owner/../chat',
  'https://github.com/OpenCoven/chat',
  'owner/chat#readme',
  'owner/chat?tab=code',
  'owner/..',
])('refuses a repository that breaks download paths (%s)', (repo) => {
  expect(() => buildUpdaterManifest({ ...stage(), repo })).toThrow(/owner\/name/);
});

it('supports forks with punctuation in the project name', () => {
  const { platforms } = buildUpdaterManifest({ ...stage(), repo: 'my-team/chat_desktop.test' });
  for (const { url } of Object.values(platforms))
    expect(url).toMatch(
      /^https:\/\/github\.com\/my-team\/chat_desktop\.test\/releases\/download\/v1\.2\.3\//,
    );
});

const installer = 'Coven.Chat_1.2.3_amd64.deb';

it('rejects interrupted downloads even with a leftover signature', () => {
  const options = stage();
  writeFileSync(join(options.releaseDir, installer), '');
  expect(() => buildUpdaterManifest(options)).toThrow(`${installer} is empty`);
});

it.each([installer, `${installer}.sig`])('requires a regular file for %s', (name) => {
  const options = stage();
  const path = join(options.releaseDir, name);
  rmSync(path);
  mkdirSync(path);
  expect(() => buildUpdaterManifest(options)).toThrow(`${name} must be a regular file`);
});

it('does not copy replacement characters from a damaged signature into the feed', () => {
  const options = stage();
  writeFileSync(join(options.releaseDir, `${installer}.sig`), Buffer.from([0xff]));
  expect(() => buildUpdaterManifest(options)).toThrow(`${installer}.sig is not valid UTF-8`);
});

it.each([
  'now',
  '2025-02-29T00:00:00Z',
  '2024-04-31T23:00:00+02:00',
  '2026-01-01T24:00:00Z',
  '2026-12-01T12:00:00',
  '2026-12-01T00:00:00+24:01',
])('rejects ambiguous or invalid publication time %s', (pubDate) => {
  expect(() => buildUpdaterManifest({ ...stage(), pubDate })).toThrow(/pub_date.*RFC 3339/);
});

it('retains a valid leap day with fractional seconds and an offset', () => {
  const pubDate = '2024-02-29T23:59:59.123456-05:00';
  expect(buildUpdaterManifest({ ...stage(), pubDate }).pub_date).toBe(pubDate);
});

it('requires notes to serialize as text', () => {
  expect(() => buildUpdaterManifest({ ...stage(), notes: [] as unknown as string })).toThrow(
    /notes.*string/,
  );
});

function command(
  options: ReturnType<typeof stage>,
  extra: string[] = [],
  nodeArgs: string[] = [],
  output = 'latest.json',
) {
  const { releaseDir, version, tag, repo } = options;
  return spawnSync(
    process.execPath,
    [
      ...nodeArgs,
      join(import.meta.dirname, '../scripts/updater-manifest.mjs'),
      '--dir',
      releaseDir,
      '--version',
      version,
      '--tag',
      tag,
      '--repo',
      repo,
      '--out',
      join(releaseDir, output),
      ...extra,
    ],
    { encoding: 'utf8', cwd: releaseDir, timeout: 10000 },
  );
}

it.each([
  ['--out', 'other.json'],
  ['--repo', 'other/team'],
  ['constructor', 'value'],
  ['--dir', '  '],
])('rejects ambiguous argument %s before writing', (flag, value) => {
  const options = stage();
  const path = join(options.releaseDir, 'latest.json');
  writeFileSync(path, 'previous');
  const result = command(options, [flag, value]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(flag);
  expect(result.stdout).toBe('');
  expect(readFileSync(path, 'utf8')).toBe('previous');
});

it('publishes a complete replacement identical to stdout', () => {
  const options = stage();
  const path = join(options.releaseDir, 'latest.json');
  writeFileSync(path, 'previous');
  const files = readdirSync(options.releaseDir);
  const result = command(options);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).version).toBe(options.version);
  expect(readFileSync(path, 'utf8')).toBe(result.stdout);
  expect(readdirSync(options.releaseDir)).toEqual(files);
});

it('keeps the last feed and cleans staging after a short write', () => {
  const options = stage();
  const path = join(options.releaseDir, 'latest.json');
  writeFileSync(path, 'previous');
  const files = readdirSync(options.releaseDir);
  // Inject a disk failure in this subprocess alone, after the first byte.
  const fault = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = (path, data, options) => {
      write(path, data.slice(0, 1), options);
      throw new Error('disk full');
    };
    syncBuiltinESMExports();
  `;
  const result = command(
    options,
    [],
    ['--import', `data:text/javascript,${encodeURIComponent(fault)}`],
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('disk full');
  expect(result.stdout).toBe('');
  expect(readFileSync(path, 'utf8')).toBe('previous');
  expect(readdirSync(options.releaseDir)).toEqual(files);
});

it.each([installer, `${installer}.sig`])('never replaces the input %s with JSON', (name) => {
  const options = stage();
  const path = join(options.releaseDir, name);
  const bytes = readFileSync(path);
  const result = command(options, [], [], name);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('--out');
  expect(result.stderr).toContain(name);
  expect(readFileSync(path)).toEqual(bytes);
});
