import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The driver reads one request per line and exits on EOF. Unlike the interactive
// helper, this probe never restarts or targets an application.
export function checkAccessibility(driver, timeout = 5000) {
  const result = spawnSync(driver, [], {
    input: '{"cmd":"trust"}\n',
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 4096,
  });
  if (result.error?.code === 'ETIMEDOUT') throw new Error('Accessibility driver timed out');
  const failure = 'Could not check Accessibility access with the compiled driver';
  assert(!result.error && result.status === 0, failure);
  let trust;
  try {
    trust = JSON.parse(result.stdout);
  } catch {
    throw new Error(failure);
  }
  assert(trust?.ok === true && typeof trust.accessibility === 'boolean', failure);
  assert(trust.accessibility, 'The performance driver needs Accessibility access on this Mac');
}
