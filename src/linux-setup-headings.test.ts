import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function workflow(name: string) {
  return readFileSync(`.github/workflows/${name}.yml`, 'utf8');
}

describe('Linux setup headings (#962)', () => {
  it('builds the release and both AppImage checks on the same qualified Ubuntu image', () => {
    const release = workflow('release').split('- platform: linux-x86_64')[1].split('    steps:')[0];
    const packaged = workflow('packaged-acceptance')
      .split('\n  appimage:')[1]
      .split('\n  linux:')[0];
    const native = workflow('native-acceptance')
      .split('\n  linux:')[1]
      .split('\n  attachment-upgrade:')[0];
    expect(release).toMatch(/^ +runner: ubuntu-24\.04$/m);
    expect(release).toContain('target: x86_64-unknown-linux-gnu');
    for (const job of [packaged, native]) {
      expect(job.match(/^ +runs-on: (.+)$/m)?.[1]).toBe('ubuntu-24.04');
      expect(job).toContain('--target x86_64-unknown-linux-gnu');
      expect(job).toContain('scripts/ci/check-appimage-wayland.sh');
    }
  });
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
