import { execFileSync } from 'node:child_process';
import { test } from 'vitest';

test.skipIf(process.platform === 'win32')(
  'native benchmark observer stages',
  () => {
    execFileSync(
      process.execPath,
      ['--test', 'scripts/native-acceptance/observer-stages.test.mjs'],
      {
        stdio: 'inherit',
      },
    );
  },
  15000,
);
