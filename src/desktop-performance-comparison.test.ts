import { execFileSync } from 'node:child_process';
import { test } from 'vitest';

test('desktop profile comparison', () => {
  execFileSync(
    process.execPath,
    ['--test', 'scripts/native-acceptance/compare-performance.test.mjs'],
    {
      stdio: 'inherit',
    },
  );
}, 15000);
