import { execFileSync } from 'node:child_process';
import { test } from 'vitest';

test.skipIf(process.platform === 'win32')(
  'native benchmark host stages',
  () => {
    execFileSync(process.execPath, ['--test', 'scripts/native-acceptance/native-stages.test.mjs'], {
      stdio: 'inherit',
    });
  },
  15000,
);
