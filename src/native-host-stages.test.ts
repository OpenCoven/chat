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

  const cargoToml = readFileSync('src-tauri/Cargo.toml', 'utf8');
  const features = cargoToml.match(/\[features\]\r?\n([\s\S]*?)(?=\r?\n\[|$)/)?.[1] ?? '';
  expect(features).toContain('desktop-profile = []');
  expect(features).not.toMatch(/^\s*default\s*=.*desktop-profile/m);

  const libRs = readFileSync('src-tauri/src/lib.rs', 'utf8');
  expect(libRs).toContain('#[cfg(feature = "desktop-profile")]\nmod desktop_profile;');
  expect(libRs).toMatch(
    /macro_rules!\s+profile_stage\s*\{[\s\S]*?#\[cfg\(feature = "desktop-profile"\)\]/,
  );
});
