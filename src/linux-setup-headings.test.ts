import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function section(name: string, start: string, end: string) {
  const text = readFileSync(`.github/workflows/${name}.yml`, 'utf8');
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  expect(from, start).toBeGreaterThanOrEqual(0);
  expect(to, end).toBeGreaterThan(from);
  return text.slice(from, to);
}

describe('Linux setup headings (#962)', () => {
  it('builds the release and both AppImage checks on the same qualified Ubuntu image', () => {
    const release = section('release', '- platform: linux-x86_64', '    steps:');
    const packaged = section('packaged-acceptance', '\n  appimage:', '\n  linux:');
    const native = section('native-acceptance', '\n  linux:', '\n  attachment-upgrade:');
    expect(release).toMatch(/^ +runner: ubuntu-24\.04$/m);
    expect(release).toContain('target: x86_64-unknown-linux-gnu');
    for (const job of [packaged, native]) {
      expect(job.match(/^ +runs-on: (.+)$/m)?.[1]).toBe('ubuntu-24.04');
      expect(job).toContain('--target x86_64-unknown-linux-gnu');
      expect(job).toContain('scripts/ci/check-appimage-wayland.sh');
    }
  });
});

it('builds every release-style AppImage with IBus input and checks the result (#1150)', () => {
  const release = readFileSync('.github/workflows/release.yml', 'utf8');
  const packaged = section('packaged-acceptance', '\n  appimage:', '\n  linux:');
  const native = section('native-acceptance', '\n  linux:', '\n  attachment-upgrade:');
  for (const job of [release, packaged, native]) {
    expect(job).toMatch(/patchelf libfuse2t64 file ibus-gtk3$/m);
    expect(job).toContain('scripts/ci/check-appimage-ibus.sh');
  }
});

const headingsPath = '../scripts/native-acceptance/linux/setup-headings.mjs';

it('requires the setup title and all four named step headings at their native levels', async () => {
  const { checkSetupHeadings } = await import(headingsPath);
  const headings = [
    { name: 'Set up Coven Chat', level: '1' },
    ...['Coven', 'Coven engine', 'Model sign-in', 'A familiar'].map((step) => ({
      name: `${step} (needed)`,
      level: '2',
    })),
  ];
  checkSetupHeadings(headings);
  // When WebKit reports document frames the heading query returns no matches.
  expect(() => checkSetupHeadings([])).toThrow();
  expect(() => checkSetupHeadings(headings.slice(0, -1))).toThrow();
  expect(() => checkSetupHeadings(headings.map((h) => ({ ...h, level: '1' })))).toThrow();
  expect(() => checkSetupHeadings([...headings].reverse())).toThrow();
});
