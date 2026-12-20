import { execFileSync } from 'node:child_process';
import { test } from 'vitest';

test.skipIf(process.platform === 'win32')(
  'native benchmark launch trace',
  () => {
    execFileSync(process.execPath, ['--test', 'scripts/native-acceptance/launch-trace.test.mjs'], {
      stdio: 'inherit',
    });
  },
  15000,
);
