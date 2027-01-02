import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../src-tauri/src/', import.meta.url));

function checkDirectory() {
  for (const path of [new URL('../src-tauri', import.meta.url), directory.slice(0, -1)]) {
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
  const path = directory + name;
  regular(path, name);
  const bytes = readFileSync(path);
  const source = bytes.toString('utf8');
  assert.ok(bytes.equals(Buffer.from(source)), `Invalid UTF-8 in ${name}`);
  return source;
}
