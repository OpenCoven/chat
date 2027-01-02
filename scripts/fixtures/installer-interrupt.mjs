// Loaded with --import in a disposable CLI child only. Intercept the real filesystem
// calls synchronously, so tests don't race a polling loop or need production hooks.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const fault = process.env.PIN_TEST_FAULT;
const name = (path) => basename(path instanceof URL ? fileURLToPath(path) : path);
function interrupt(point) {
  if (point !== fault) return;
  fs.writeSync(2, `Interrupting at ${point}\n`);
  // Windows has no POSIX signals. Still exit without returning to the writer.
  if (process.platform === 'win32') process.exit(73);
  process.kill(process.pid, 'SIGKILL');
}

// Check the writer's mutation paths while leaving the actual operations
// (including fsync and NTFS sharing checks) to the host filesystem.
if (process.env.PIN_DIR) {
  const check = (path) => {
    const part = relative(process.env.PIN_DIR, path instanceof URL ? fileURLToPath(path) : path);
    if (!part || isAbsolute(part) || part.split(sep)[0] === '..') {
      throw new Error('Write outside disposable installer directory');
    }
  };
  for (const key of [
    'mkdirSync',
    'mkdtempSync',
    'writeFileSync',
    'chmodSync',
    'rmSync',
    'renameSync',
  ]) {
    const original = fs[key];
    fs[key] = (...args) => {
      check(args[0]);
      if (key === 'renameSync') check(args[1]);
      return original(...args);
    };
  }
}

const { writeFileSync, renameSync } = fs;
fs.writeFileSync = (path, data, options) => {
  const file = name(path);
  if (file === 'manifest.json') interrupt('before staging');
  if (
    (file === 'coven_install.rs' && fault === 'partial backup') ||
    (file === 'coven_install.rs.restore' && fault === 'partial restore') ||
    (file === 'coven_install.rs.next' && fault === 'partial candidate')
  ) {
    writeFileSync(path, data.slice(0, 10), options);
    interrupt(fault);
  }
  if (file === 'setup.rs.next' && fault === 'fail staging') throw new Error('simulated disk full');
  writeFileSync(path, data, options);
  if (file === 'setup.rs.next') interrupt('after staging');
  if (
    (file === 'setup.rs.next' && fault === 'edit before install') ||
    (file === 'coven_install.rs.restore' && fault === 'edit before restore')
  ) {
    fs.appendFileSync(process.env.PIN_TEST_EDIT, '// intervening edit\n');
  }
};

fs.renameSync = (from, to) => {
  const file = name(from);
  if (fault === 'private failure' && ['setup.rs.next', 'coven_install.rs.restore'].includes(file)) {
    throw Object.assign(new Error('rename /private/PRIVATE-SENTINEL'), {
      syscall: 'rename',
      code: 'EACCES',
    });
  }
  if (file === 'setup.rs.next') {
    interrupt('before second replacement');
    if (fault === 'during rollback' || fault === 'fail rollback')
      throw new Error('simulated replacement failure');
  }
  if (file === 'coven_install.rs.restore') interrupt('during rollback');
  if (file === 'coven_install.rs.restore' && fault === 'fail rollback') {
    throw new Error('simulated restore denial');
  }
  if (fault === 'observe sharing' && name(to).endsWith('.rs')) {
    try {
      renameSync(from, to);
    } catch (error) {
      fs.writeSync(2, `denied ${name(to)}\n`);
      throw error;
    }
    fs.writeSync(2, `${file.endsWith('.restore') ? 'restored' : 'installed'} ${name(to)}\n`);
    return;
  }
  renameSync(from, to);
  if (fault === 'pause after replacement' && file === 'coven_install.rs.next') {
    process.send('first replacement complete');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
    throw new Error('Parent did not terminate the paused fixture');
  }
  if (
    fault === 'contend' &&
    (file === 'coven_install.rs.next' || file === 'coven_install.rs.restore')
  ) {
    // The owner is still alive and cannot finish until both contenders have returned.
    for (const flag of ['--write', '--recover']) {
      const result = spawnSync(process.execPath, [process.argv[1], flag], {
        encoding: 'utf8',
        timeout: 4000,
        killSignal: 'SIGKILL',
      });
      fs.writeSync(2, `Contender ${flag} exited ${result.status}: ${result.stderr}\n`);
    }
  }
  if (file === 'coven_install.rs.next') interrupt('after first replacement');
  if (file === 'setup.rs.next') interrupt('after both replacements');
  if (file === 'coven_install.rs.restore') interrupt('during recovery');
};
syncBuiltinESMExports();
