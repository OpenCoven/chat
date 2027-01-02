import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../src-tauri/src', import.meta.url));
const active = join(directory, '.pin-refresh');
const names = ['coven_install.rs', 'setup.rs'];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function owner(hash, token = `${process.pid}-${randomUUID()}`) {
  return `${token}-${digest(token + hash)}`;
}
const recovery =
  'Preserve src-tauri/src/.pin-refresh and run node scripts/runtime-compatibility.mjs --recover after the writer exits.';

function checkDirectory() {
  for (const path of [new URL('../src-tauri', import.meta.url), directory]) {
    assert.ok(lstatSync(path).isDirectory(), 'Expected real directories at src-tauri/src');
  }
}

function regular(path, name) {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.nlink === 1, `Expected an unshared regular file: ${name}`);
  return stat;
}

export function readInstaller(name) {
  checkDirectory();
  const path = join(directory, name);
  regular(path, name);
  const bytes = readFileSync(path);
  const source = bytes.toString('utf8');
  assert.ok(bytes.equals(Buffer.from(source)), `Invalid UTF-8 in ${name}`);
  return source;
}

function pending() {
  checkDirectory();
  assert.ok(
    !readdirSync(directory).some((name) => name.startsWith('.pin-refresh-')),
    'Legacy installer backups in src-tauri/src/.pin-refresh-*. Preserve and review them manually before continuing.',
  );
  return lstatSync(active, { throwIfNoEntry: false });
}

export function checkPending() {
  const stat = pending();
  if (!stat) return;
  let detail;
  try {
    const { previous, files } = inspect(stat);
    detail = names
      .map((name, i) => {
        const file = files[i];
        const current = digest(readInstaller(name));
        const state =
          current === file.before ? 'original' : current === file.after ? 'intended' : 'edited';
        let backup = 'unverified';
        try {
          verified(join(previous, name), file.before);
          backup = 'verified';
        } catch {
          // An interrupted staging step may have no usable backup yet.
        }
        return `${name} ${state} (backup ${backup})`;
      })
      .join(', ');
  } catch {
    detail = 'Cannot verify transaction details';
  }
  throw new Error(`Unfinished installer refresh. ${detail}. ${recovery}`);
}

function checkPair(files, expected) {
  for (const [i, file] of files.entries()) {
    const name = names[i];
    assert.ok(
      digest(readInstaller(name)) === expected[i] &&
        (regular(join(directory, name), name).mode & 0o777) === file.mode,
      `Changed installer ${name}. Review edits before retrying.`,
    );
  }
}

function checkEvidence(dir) {
  checkDirectory();
  assert.ok(
    lstatSync(active).isDirectory() &&
      lstatSync(dir).isDirectory() &&
      readdirSync(active).length === 1,
    'Unexpected installer recovery directory',
  );
  const path = join(dir, 'manifest.json');
  regular(path, 'manifest.json');
  const bytes = readFileSync(path);
  const id = basename(dir);
  assert.ok(owner(digest(bytes), id.slice(0, -65)) === id, 'Damaged installer manifest or owner');
  const allowed = new Set([
    'manifest.json',
    ...names.flatMap((name) => [name, `${name}.next`, `${name}.restore`]),
  ]);
  for (const name of readdirSync(dir)) {
    assert.ok(allowed.has(name), 'Unexpected file in installer recovery directory');
    regular(join(dir, name), name);
  }
  return bytes;
}

function stage(path, data, mode) {
  writeFileSync(path, data, { flag: 'wx', mode, flush: true });
  if (process.platform !== 'win32') chmodSync(path, mode);
}

function verified(path, hash) {
  regular(path, basename(path));
  const bytes = readFileSync(path);
  assert.ok(digest(bytes) === hash, `Damaged recovery file: ${basename(path)}`);
  return bytes;
}

// Staging may stop halfway through a file. An unexpected suffix or edit
// belongs to the operator, even inside the transaction directory.
function checkScratch(dir, files, originals) {
  checkEvidence(dir);
  for (const [i, name] of names.entries()) {
    for (const [suffix, expected] of [
      ['', originals[i]],
      ['.next', Buffer.from(files[i].next)],
      ['.restore', originals[i]],
    ]) {
      const path = join(dir, name + suffix);
      if (!lstatSync(path, { throwIfNoEntry: false })) continue;
      regular(path, basename(path));
      const partial = readFileSync(path);
      assert.ok(
        partial.equals(expected.subarray(0, partial.length)),
        `Unexpected recovery file contents: ${basename(path)}`,
      );
    }
  }
}

// A mixed pair can only be installed after staging both originals. Check the
// complete rollback set before writing anything. Never consume the backups.
function finish(dir, files, expected) {
  checkEvidence(dir);
  const current = names.map((name) => digest(readInstaller(name)));
  checkPair(files, expected ?? current);
  const original = files.map((file) => file.before);
  const complete = files.every((file, i) => current[i] === file.after);
  const untouched = files.every((file, i) => current[i] === file.before);
  const backups = files.map((file, i) => {
    assert.ok(
      current[i] === file.before || current[i] === file.after,
      `Edited installer ${names[i]}. Compare with the preserved backups before retrying.`,
    );
    if (untouched) return Buffer.from(readInstaller(names[i]));
    return verified(join(dir, names[i]), file.before);
  });
  checkScratch(dir, files, backups);
  if (!complete && !untouched) {
    for (const [i, name] of names.entries()) {
      if (current[i] === original[i]) continue;
      const restore = join(dir, `${name}.restore`);
      if (lstatSync(restore, { throwIfNoEntry: false })) {
        // A kill can leave even the rollback copy half written. Only resume
        // a byte-for-byte prefix of the verified original.
        regular(restore, basename(restore));
        const partial = readFileSync(restore);
        assert.ok(
          partial.equals(backups[i].subarray(0, partial.length)),
          'Unexpected restore contents',
        );
        if (partial.length < backups[i].length) {
          writeFileSync(restore, backups[i].subarray(partial.length), { flag: 'a', flush: true });
        }
        if (process.platform !== 'win32') chmodSync(restore, files[i].mode);
      } else stage(restore, backups[i], files[i].mode);
      verified(restore, original[i]);
      checkPair(files, current);
      renameSync(restore, join(directory, name));
      current[i] = original[i];
    }
  }
  checkScratch(dir, files, backups);
  checkPair(files, complete ? files.map((file) => file.after) : original);
  const retired = join(directory, `.pin-finished-${randomUUID()}`);
  renameSync(active, retired);
  rmSync(retired, { recursive: true });
  return complete ? 'Kept both intended installers.' : 'Confirmed both original installers.';
}

function identity() {
  return digest(JSON.stringify([hostname(), directory]));
}

export function replacePins(plan) {
  checkPending();
  if (!plan.length) return;
  assert.deepEqual(
    plan.map((row) => basename(row.path)),
    names,
  );
  const files = plan.map(({ source, next }, i) => ({
    before: digest(source),
    after: digest(next),
    // Keep the intended bytes to identify a truncated .next even if the
    // checkout policy changes before recovery.
    next,
    mode: regular(join(directory, names[i]), names[i]).mode & 0o777,
  }));
  const current = files.map((file) => file.before);
  checkPair(files, current);
  if (files.every((file) => file.before === file.after)) return;

  // Publish the complete manifest and take the writer lock in one rename.
  // An existing writer's nonempty directory cannot be replaced by another.
  const manifest = JSON.stringify({ format: 1, checkout: identity(), names, files });
  const hash = digest(manifest);
  const id = owner(hash);
  const preparing = mkdtempSync(join(directory, '.pin-preparing-'));
  try {
    mkdirSync(join(preparing, id));
    stage(join(preparing, id, 'manifest.json'), manifest, 0o600);
    checkPending();
    renameSync(preparing, active);
  } catch (error) {
    rmSync(preparing, { recursive: true, force: true });
    throw error;
  }
  const dir = join(active, id);
  try {
    checkPair(files, current);
    for (const [i, name] of names.entries()) {
      stage(join(dir, name), plan[i].source, files[i].mode);
      stage(join(dir, `${name}.next`), plan[i].next, files[i].mode);
    }
    checkEvidence(dir);
    for (const [i, name] of names.entries()) verified(join(dir, name), files[i].before);
    for (const [i, name] of names.entries()) {
      if (current[i] === files[i].after) continue;
      const candidate = join(dir, `${name}.next`);
      verified(candidate, files[i].after);
      checkPair(files, current);
      renameSync(candidate, join(directory, name));
      current[i] = files[i].after;
    }
    checkPair(files, current);
  } catch (error) {
    try {
      finish(dir, files, current);
    } catch {
      throw new Error(`Could not verify rollback. ${recovery}`);
    }
    throw error;
  }
  finish(dir, files, current);
}

function inspect(stat) {
  assert.ok(stat.isDirectory(), 'Unexpected .pin-refresh destination');
  const [id] = readdirSync(active);
  const match = /^([1-9]\d*)-[a-f0-9-]{36}-[a-f0-9]{64}$/.exec(id);
  assert.ok(match, 'Invalid installer recovery owner');
  const [, pid] = match;
  const previous = join(active, id);
  const bytes = checkEvidence(previous);
  const manifest = JSON.parse(bytes);
  assert.ok(
    manifest.format === 1 && manifest.checkout === identity(),
    'Different host, checkout or recovery format',
  );
  assert.deepEqual(manifest.names, names);
  const { files } = manifest;
  assert.ok(
    Array.isArray(files) &&
      files.length === 2 &&
      files.every(
        (file) =>
          typeof file.next === 'string' &&
          digest(file.next) === file.after &&
          Number.isInteger(file.mode) &&
          file.mode >= 0 &&
          file.mode <= 0o777 &&
          [file.before, file.after].every(
            (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
          ),
      ),
    'Invalid installer recovery identities',
  );
  return { pid, previous, bytes, files };
}

export function recoverPins() {
  const stat = pending();
  if (!stat) return 'No pending installer refresh.';
  const { pid, previous, bytes, files } = inspect(stat);
  try {
    process.kill(Number(pid), 0);
    throw new Error('Installer writer is still running. Wait for it to exit.');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  // Only one recovery can rename this exact abandoned owner's directory.
  const dir = join(active, owner(digest(bytes)));
  renameSync(previous, dir);
  return finish(dir, files);
}
