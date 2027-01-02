// The candidate workflow can reuse a previous run's build. Bind the bytes we
// install to that build before running even --version, including on fallback.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCoven } from '../runtime-compatibility-versions.mjs';

export function installBuild(directory, bin, exe, commit, version) {
  const read = (name) => {
    const file = join(directory, name);
    try {
      if (lstatSync(file).isFile()) return readFileSync(file);
    } catch {
      // Name the missing input without exposing a runner path.
    }
    throw new Error(`Expected a readable ${name} from the candidate workflow`);
  };
  const commits = read('build.txt')
    .toString()
    .split(/\r?\n/)
    .filter((line) => /^\s*commit\b/.test(line));
  if (!/^[0-9a-f]{40}$/.test(commit) || commits.length !== 1 || commits[0] !== `commit ${commit}`)
    throw new Error('Expected exactly the requested candidate commit in build.txt');
  if (!isCoven(read('version.txt').toString(), version))
    throw new Error('Candidate version.txt does not identify the requested CLI');

  const sums = new Map();
  for (const line of read('SHA256SUMS').toString().trimEnd().split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) [ *](coven(?:\.exe|-afs-serve)?)$/.exec(line);
    if (!match || sums.has(match[2]) || (match[2] !== exe && match[2] !== 'coven-afs-serve'))
      throw new Error('Invalid or ambiguous candidate SHA256SUMS');
    sums.set(match[2], match[1]);
  }
  if (!sums.has(exe)) throw new Error(`Missing ${exe} from candidate SHA256SUMS`);
  const files = Array.from(sums, ([name, expected]) => {
    const bytes = read(name);
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error(`Candidate ${name} does not match SHA256SUMS`);
    return { name, bytes };
  });
  for (const { name, bytes } of files)
    writeFileSync(join(bin, name), bytes, { mode: 0o755, flag: 'wx' });
  return sums.get(exe);
}
