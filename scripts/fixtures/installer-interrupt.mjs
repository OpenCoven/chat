// Loaded with --import in a disposable CLI child only. Intercept the real filesystem
// calls synchronously, so tests don't race a polling loop or need production hooks.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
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

const { writeFileSync, renameSync } = fs;
fs.writeFileSync = (path, data, options) => {
  const file = name(path);
  if (file === 'manifest.json') interrupt('before staging');
  if (
    (file === 'coven_install.rs' && fault === 'partial backup') ||
    (file === 'coven_install.rs.next' && fault === 'partial candidate')
  ) {
    writeFileSync(path, data.slice(0, 10), options);
    interrupt(fault);
  }
  writeFileSync(path, data, options);
  if (file === 'setup.rs.next') interrupt('after staging');
};

fs.renameSync = (from, to) => {
  const file = name(from);
  if (file === 'setup.rs.next') {
    interrupt('before second replacement');
    if (fault === 'during rollback') throw new Error('simulated replacement failure');
  }
  if (file === 'coven_install.rs.restore') interrupt('during rollback');
  renameSync(from, to);
  if (file === 'coven_install.rs.next') interrupt('after first replacement');
  if (file === 'setup.rs.next') interrupt('after both replacements');
  if (file === 'coven_install.rs.restore') interrupt('during recovery');
};
syncBuiltinESMExports();
