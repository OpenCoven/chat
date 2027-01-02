import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('native benchmark host stages', () => {
  execFileSync(process.execPath, ['--test', 'scripts/native-acceptance/native-stages.test.mjs'], {
    stdio: 'inherit',
  });
}, 15000);

test('release builds, Tauri defaults, and Cargo manifest leave desktop profiling disabled by default', () => {
  for (const path of ['.github/workflows/release.yml', 'src-tauri/tauri.conf.json']) {
    expect(readFileSync(path, 'utf8')).not.toMatch(/desktop-profile|--all-features/);
  }

  const metadata = JSON.parse(
    execFileSync(
      'cargo',
      ['metadata', '--locked', '--offline', '--no-deps', '--format-version', '1'],
      {
        cwd: 'src-tauri',
        encoding: 'utf8',
      },
    ),
  ) as { packages: Array<{ name: string; features: Record<string, string[]> }> };
  const chat = metadata.packages.find((pkg) => pkg.name === 'opencoven-chat');
  if (!chat) throw new Error('Cargo metadata is missing the opencoven-chat package');
  const features = new Map(Object.entries(chat.features));
  expect(features.get('desktop-profile')).toEqual([]);

  // A default can enable profiling through another local feature. Set iteration
  // visits newly discovered features once, even when they refer to each other.
  const enabled = new Set(features.get('default'));
  for (const feature of enabled) {
    for (const child of features.get(feature) ?? []) enabled.add(child);
  }
  expect(enabled).not.toContain('desktop-profile');

  const libRs = readFileSync('src-tauri/src/lib.rs', 'utf8');
  expect(libRs).toContain('#[cfg(feature = "desktop-profile")]\nmod desktop_profile;');
  expect(libRs).toMatch(
    /macro_rules!\s+profile_stage\s*\{[\s\S]*?#\[cfg\(feature = "desktop-profile"\)\]/,
  );
});
