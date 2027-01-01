import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { instrument } from './launch-trace.mjs';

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

// Keep the version probes out of the user's home and the measured intervals.
// A directory named for the right version can still contain the wrong engine.
export function prepareRuntime(home, cli, engine, { probeEngine = false } = {}) {
  const coven = join(home, '.local/bin/coven');
  const selected = join(home, '.coven/engine/0.9.4/coven-code');
  instrument(cli, coven, 'cli');
  instrument(engine, selected, 'engine');
  writeFileSync(join(home, '.coven/engine/current'), '0.9.4\n');
  const environment = {
    HOME: home,
    COVEN_HOME: join(home, '.coven'),
    COVEN_CODE_HOME: join(home, '.coven-code'),
    CFFIXED_USER_HOME: home,
    PATH: `${dirname(coven)}:/usr/bin:/bin`,
    COVEN_CODE_DISABLE_MODELS_FETCH: '1',
  };
  const probe = (file, ...args) => {
    const result = spawnSync(file, args, {
      cwd: home,
      env: environment,
      encoding: 'utf8',
      timeout: 30000,
      killSignal: 'SIGKILL',
      maxBuffer: 16384,
    });
    const name = file === coven ? 'Coven 0.5.3' : 'coven-code 0.9.4';
    if (result.error?.code === 'ETIMEDOUT') throw new Error(`${name} ${args.join(' ')} timed out`);
    assert(
      !result.error && result.status === 0,
      `Could not run ${name} ${args.join(' ')}. Supply a native executable for this Mac.`,
    );
    return result.stdout.trim();
  };
  assert(
    /^coven v0\.5\.3 \(engine coven-code 0\.9\.4(?:[,)]|$)/.test(probe(coven, '--version')),
    'Desktop measurements require Coven 0.5.3 with active engine coven-code 0.9.4',
  );
  assert(
    probe(coven, 'engine', 'which') === selected,
    'Coven did not select the disposable engine',
  );
  if (probeEngine) {
    assert(
      probe(selected, '--version') === 'coven-code 0.9.4',
      'Supply the coven-code 0.9.4 executable for desktop measurements',
    );
  }
  return { coven, environment };
}
