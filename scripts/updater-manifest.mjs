#!/usr/bin/env node
// Write the Tauri updater feed (latest.json) for a release from the signed
// updater artifacts the build jobs staged. The publish job runs this only when
// the build reported the updater on, then the release smoke test checks the
// result against the same table (expectedUpdaterArtifacts), and the publish
// job copies it to the `updater` pointer release that installed apps read.
import { isUtf8 } from 'node:buffer';
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expectedUpdaterArtifacts } from './release-smoke.mjs';

function stagedFile(path, missing) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) throw new Error(missing);
  if (!stat.isFile()) throw new Error(`Updater input ${path} must be a regular file.`);
  return stat;
}

function isPublicationTime(value) {
  if (typeof value !== 'string') return false;
  const timestamp =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
  const date = timestamp.exec(value)?.[1];
  if (!date) return false;
  // Date.parse normalizes February 30. Check the original day before applying the offset.
  const day = new Date(date);
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(date);
}

/**
 * Every artifact must be present with a non-empty signature: a feed missing a
 * platform would leave that platform's installs on the old version without a
 * word, so a gap fails the release instead.
 */
export function buildUpdaterManifest({ releaseDir, version, tag, repo, notes, pubDate }) {
  // Match the signed-tag workflow and SemVer's numeric prerelease rules.
  const release =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/;
  const match = typeof version === 'string' && release.exec(version);
  if (!match || match[4]?.split('.').some((part) => /^0\d+$/.test(part)))
    throw new Error('Updater version must be a release version such as 1.2.3 or 1.2.3-rc.1.');
  if (tag !== `v${version}`) throw new Error(`Updater tag must be v${version}.`);
  if (typeof repo !== 'string' || !/^[A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(repo))
    throw new Error('Updater repository must be owner/name, for example OpenCoven/chat.');
  const base = `https://github.com/${repo}/releases/download/${tag}`;
  const platforms = {};
  for (const [name, keys] of expectedUpdaterArtifacts(version)) {
    const artifact = stagedFile(join(releaseDir, name), `Updater artifact ${name} is missing.`);
    if (!artifact.size) throw new Error(`Updater artifact ${name} is empty.`);
    const sigPath = join(releaseDir, `${name}.sig`);
    stagedFile(sigPath, `Updater artifact ${name} has no signature.`);
    // Reading as a string directly silently replaces corrupt bytes.
    const bytes = readFileSync(sigPath);
    if (!isUtf8(bytes)) throw new Error(`Updater signature ${name}.sig is not valid UTF-8.`);
    const signature = bytes.toString('utf8').trim();
    if (!signature) throw new Error(`Updater signature ${name}.sig is empty.`);
    for (const key of keys)
      platforms[key] = { signature, url: `${base}/${encodeURIComponent(name)}` };
  }
  if (!isPublicationTime(pubDate))
    throw new Error('Updater pub_date must be an RFC 3339 timestamp with a time zone.');
  if (typeof notes !== 'string') throw new Error('Updater notes must be a string.');
  return { version, notes, pub_date: pubDate, platforms };
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = {
      __proto__: null,
      '--dir': 'releaseDir',
      '--version': 'version',
      '--tag': 'tag',
      '--repo': 'repo',
      '--out': 'out',
    }[argv[index]];
    const value = argv[index + 1];
    if (key === undefined || !value?.trim() || value.startsWith('--')) {
      throw new Error(
        `Usage: updater-manifest.mjs --dir <release> --version <x.y.z> --tag <vX.Y.Z> --repo <owner/name> --out <latest.json> (bad argument ${argv[index]})`,
      );
    }
    if (Object.hasOwn(options, key))
      throw new Error(`Duplicate ${argv[index]}. Provide each updater option exactly once.`);
    options[key] = value;
  }
  for (const required of ['releaseDir', 'version', 'tag', 'repo', 'out'])
    if (options[required] === undefined)
      throw new Error(
        `updater-manifest.mjs requires --${required === 'releaseDir' ? 'dir' : required}.`,
      );
  return options;
}

function publishManifest({ out, releaseDir, version }, contents) {
  // Compare file identities so aliases and case-insensitive paths cannot
  // accidentally replace a staged download or its detached signature.
  const destination = lstatSync(out, { bigint: true, throwIfNoEntry: false });
  if (destination) {
    for (const name of expectedUpdaterArtifacts(version).keys()) {
      for (const input of [name, `${name}.sig`]) {
        const file = lstatSync(join(releaseDir, input), { bigint: true });
        if (destination.dev === file.dev && destination.ino === file.ino)
          throw new Error(
            `--out would overwrite updater input ${input}. Choose a separate feed path.`,
          );
      }
    }
  }

  // Stage on the destination filesystem so readers see either complete feed.
  const staging = mkdtempSync(join(dirname(out), '.updater-'));
  try {
    const temporary = join(staging, 'latest.json');
    writeFileSync(temporary, contents, { flush: true });
    renameSync(temporary, out);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const manifest = buildUpdaterManifest({
      ...options,
      notes: `Coven Chat ${options.version}: https://github.com/${options.repo}/releases/tag/${options.tag}`,
      pubDate: new Date().toISOString(),
    });
    const contents = `${JSON.stringify(manifest, null, 2)}\n`;
    publishManifest(options, contents);
    process.stdout.write(contents);
  } catch (error) {
    process.stderr.write(`::error::${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
