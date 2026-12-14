// Called after setup for both current candidates and historical upgrade baselines.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';

const { recommended } = JSON.parse(
  readFileSync(new URL('../../runtime-compatibility.json', import.meta.url), 'utf8'),
);

export function covenCli({
  windows = process.platform === 'win32',
  home = homedir(),
  local = process.env.LOCALAPPDATA,
  exists = existsSync,
} = {}) {
  if (windows && !local) throw new Error('Missing LOCALAPPDATA for installed CLI check');
  const managed = windows
    ? join(local, 'Programs', 'OpenCoven', 'Chat', 'runtime', recommended, 'coven.exe')
    : join(home, '.local', 'share', 'opencoven-chat', 'runtime', recommended, 'coven');
  const legacy = windows
    ? join(local, 'Programs', 'OpenCoven', 'Coven', 'coven.exe')
    : join(home, '.local', 'bin', 'coven');
  return !exists(managed) && exists(legacy) ? legacy : managed;
}

// v0.0.8 predates Chat's managed folder. Expose the verified executable
// to that one historical process, preserving the upgraded app's launch PATH.
export function historicalWindowsEnv(env, cli) {
  const result = { ...env };
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'Path';
  result[key] = [win32.dirname(cli), env[key]].filter(Boolean).join(';');
  return result;
}
