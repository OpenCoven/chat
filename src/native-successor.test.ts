import { execFileSync } from 'node:child_process';
import { test } from 'vitest';

test('native benchmark committed successor checks', () => {
  execFileSync(process.execPath, ['--test', 'scripts/native-acceptance/successor.test.mjs'], {
    stdio: 'inherit',
  });
}, 15000);
