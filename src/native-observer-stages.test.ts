import { execFileSync } from 'node:child_process';
import { test } from 'vitest';

test('native benchmark observer milestones', () => {
  execFileSync(process.execPath, ['--test', 'scripts/native-acceptance/observer-stages.test.mjs'], {
    stdio: 'inherit',
  });
}, 15000);
