#!/usr/bin/env node
// Checks the release notes in docs/release-notes/ before a release is tagged.
//
// The publish job also checks download links against the staged release assets.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const NOTES_DIR = 'docs/release-notes';
export const INDEX = `${NOTES_DIR}/README.md`;
export const COMPARE_URL = 'https://github.com/OpenCoven/chat/compare';

/**
 * Published before the notes template existed. Kept exactly as published, so
 * they need only an index row; no other release compares against them.
 */
export const HISTORICAL = Object.freeze(['v0.0.1-demo.1']);

// Match the signed-tag workflow and exclude zero-padded numeric prerelease
// identifiers so two filenames cannot represent the same release.
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/;
const INVALID_TAG = 'not a release tag such as v0.1.2';
function tagParts(tag) {
  const match = TAG.exec(tag);
  if (match?.[4]?.split('.').some((part) => /^0\d+$/.test(part))) return null;
  return match;
}

// The template's own placeholders (vX.Y.Z, vA.B.C) count too.
const PLACEHOLDER = /\b(TODO|TBD|FIXME)\b|X\.Y\.Z|A\.B\.C/;
const INSTALLER_VERSION = /(?:OpenCoven\.Chat|Coven\.Chat)_([0-9][^_\s`]*)_/g;

// SemVer compares whole identifiers. Numeric ones precede text, whose
// ordering is ASCII even when it contains digits (e.g. "rc10" before "rc2").
function compareIdentifier(a, b) {
  if (a === b) return 0;
  const numericA = /^\d+$/.test(a);
  const numericB = /^\d+$/.test(b);
  if (numericA !== numericB) return numericA ? -1 : 1;
  if (numericA) return Number(BigInt(a) - BigInt(b));
  return a < b ? -1 : 1;
}

/** Orders tags by version; a prerelease sorts before its release. */
export function compareTags(a, b) {
  const pa = tagParts(a)?.slice(1);
  const pb = tagParts(b)?.slice(1);
  if (!pa || !pb) throw new Error(`${!pa ? a : b}: ${INVALID_TAG}`);
  for (let i = 0; i < 3; i++) {
    const diff = compareIdentifier(pa[i], pb[i]);
    if (diff !== 0) return diff;
  }
  if (pa[3] === pb[3]) return 0;
  if (pa[3] === undefined) return 1;
  if (pb[3] === undefined) return -1;
  const left = pa[3].split('.');
  const right = pb[3].split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const diff = compareIdentifier(left[i], right[i]);
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

function discoverNotes(root) {
  const tags = [];
  const invalid = [];
  for (const file of readdirSync(join(root, NOTES_DIR))) {
    if (!/^v\d.*\.md$/.test(file)) continue;
    const tag = file.slice(0, -3);
    if (tagParts(tag)) tags.push(tag);
    else invalid.push({ file: `${NOTES_DIR}/${file}`, problem: INVALID_TAG });
  }
  return { tags: tags.sort(compareTags), invalid };
}

/** Tags that have a notes file, oldest first. */
export function listNotes(root = process.cwd()) {
  return discoverNotes(root).tags;
}

const isPrerelease = (tag) => tagParts(tag)?.[4] !== undefined;

/**
 * The release a tag's full changelog starts from, or null for the first. A
 * final release starts from the previous final release, not from its own
 * candidates, so someone upgrading sees every change.
 */
export function previousTag(tag, tags) {
  const earlier = tags
    .filter((t) => !HISTORICAL.includes(t) && t !== tag && compareTags(t, tag) < 0)
    .filter((t) => isPrerelease(tag) || !isPrerelease(t))
    .sort(compareTags);
  return earlier.at(-1) ?? null;
}

/** The line that ends every notes file after the first public release. */
export function changelogLine(previous, tag) {
  return `**Full changelog:** [${previous}...${tag}](${COMPARE_URL}/${previous}...${tag})`;
}

const downloadPrefix = (tag) => `https://github.com/OpenCoven/chat/releases/download/${tag}/`;

// Only infer a package for the download table's recognized computer
// descriptions. Other tables and prose remain free-form.
const packages = [
  [/^Mac(?:OS)?\b.*\b(?:Apple silicon|arm64|aarch64)\b/i, '_aarch64.dmg'],
  [/^Mac(?:OS)?\b.*\b(?:Intel|x64)\b/i, '_x64.dmg'],
  [/^Windows x64, current user$/i, '_x64-setup.exe'],
  [/^Windows x64, all users$/i, '_x64_en-US.msi'],
  [/^(?:Debian|Ubuntu).*\bx64\b/i, '_amd64.deb'],
  [/^Linux x64, portable app$/i, '_amd64.AppImage'],
];

function checkDownloadTable(tag, markdown) {
  if (HISTORICAL.includes(tag)) return [];
  const problems = [];
  for (const row of markdown.split('\n')) {
    if (!row.trimStart().startsWith('|')) continue;
    const [, computer, file, instructions = ''] = row.split('|').map((cell) => cell.trim());
    const url = file?.match(/\]\(([^)\s]+)\)/)?.[1];
    if (!url?.startsWith(downloadPrefix(tag))) continue;
    const suffix = packages.find(([pattern]) => pattern.test(computer))?.[1];
    if (suffix && !url.endsWith(suffix)) {
      problems.push(`use a download ending in ${suffix} for ${computer}`);
    }
    // A copied command can reference another valid asset from this release.
    // Check each command, including the launch after chmod, against its row.
    const asset = url.slice(downloadPrefix(tag).length);
    for (const [, command] of instructions.matchAll(/`([^`]+)`/g)) {
      for (const [name] of command.matchAll(
        /(?:Open)?Coven\.Chat_[^\s'"]+?\.(?:deb|AppImage|msi|exe|dmg)\b/g,
      )) {
        if (encodeURIComponent(name) !== asset) {
          problems.push(`the ${computer} command names ${name}, use ${asset}`);
        }
      }
    }
  }
  return problems;
}

// Checking a set of URLs misses swapped destinations. A filename offered
// to the reader must link to that same file, including the checksum list.
function checkDownloads(tag, markdown) {
  const problems = checkDownloadTable(tag, markdown);
  const named =
    /\[(?:Download )?`?((?:Open)?Coven\.Chat(?:\.Demo)?_[^\]\s`]+|SHA256SUMS(?:\.txt)?)`?\]\(([^)\n]*)\)/g;
  for (const [, name, url] of markdown.matchAll(named)) {
    const expected = downloadPrefix(tag) + encodeURIComponent(name);
    if (url !== expected) problems.push(`link ${name} to ${expected}`);
  }
  return problems;
}

/**
 * Problems with one release's notes, as sentences that say what to change.
 * `previous` is the tag it follows (null for the first public release).
 */
export function checkNotes(tag, raw, { previous, index }) {
  // GitHub shows CRLF and a byte-order mark the same as plain LF.
  const markdown = raw.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const problems = [];
  const indexed = index.includes(`](${tag}.md)`);
  if (!indexed) problems.push(`add a row for ${tag} to ${INDEX}`);
  if (HISTORICAL.includes(tag)) return problems;
  if (compareTags(tag, 'v0.1.9') >= 0 && !/Authenticode-signed/i.test(markdown)) {
    problems.push('describe the Windows installers as Authenticode-signed');
  }

  const title = `# Coven Chat ${tag}`;
  if (![title, `# OpenCoven Chat ${tag}`].includes(markdown.split('\n', 1)[0])) {
    problems.push(`start the file with the line "${title}"`);
  }
  if (!/^## Before you install$/m.test(markdown)) {
    problems.push('add a "## Before you install" section (see the template in the index)');
  }
  if (!markdown.includes('SHA256SUMS')) {
    problems.push('say how to check a download against SHA256SUMS');
  }
  if (/shasum -a 256 -c SHA256SUMS/.test(markdown)) {
    problems.push('use --ignore-missing when checking only the downloaded installers');
  }
  const version = tag.slice(1);
  for (const [, named] of markdown.matchAll(INSTALLER_VERSION)) {
    if (named !== version) {
      problems.push(`an installer filename names version ${named}; this release is ${version}`);
    }
  }
  problems.push(...checkDownloads(tag, markdown));
  const placeholder = PLACEHOLDER.exec(markdown);
  if (placeholder) problems.push(`replace the placeholder "${placeholder[0]}"`);
  const comparisons = markdown.match(/\*\*Full changelog:\*\*/gi)?.length ?? 0;
  if (previous) {
    if (comparisons > 1) problems.push('keep only the final Full changelog comparison');
    const line = changelogLine(previous, tag);
    if (markdown.trimEnd().split('\n').at(-1) !== line) {
      problems.push(`end the file with the line: ${line}`);
    }
  } else if (tag === 'v0.0.2' && comparisons) {
    // The v0.0.1 tag never published, and the earlier demo was a different app.
    problems.push('remove the Full changelog comparison from the first public release');
  }
  return problems;
}

// The release list is newest first. A tag-only check concerns just its
// own links, so unrelated index maintenance does not block publication.
function checkIndex(index, tags, tag) {
  const problems = [];
  const seen = new Set();
  let previous;
  for (const [, label, linked] of index.matchAll(/(?:\[([^\]\n]*))?\]\((v[^)\s]+)\.md\)/g)) {
    if (tag !== undefined && tag !== label && tag !== linked) continue;
    if (!tags.includes(linked)) {
      problems.push(`links ${linked}.md, which does not exist`);
      continue;
    }
    if (!label) {
      problems.push(`label the link to ${linked}.md with ${linked}`);
    } else if (label !== linked) {
      problems.push(`${label} links to ${linked}.md, expected ${label}.md`);
    }
    if (seen.has(linked)) problems.push(`keep only one row for ${linked}`);
    if (tag === undefined && previous && compareTags(previous, linked) < 0) {
      problems.push(`list ${linked} before ${previous} (newest first)`);
    }
    previous = linked;
    seen.add(linked);
  }
  return problems;
}

/**
 * Checks every notes file, or only `tag`'s. Returns { file, problem } pairs;
 * an empty list means the notes are ready.
 */
export function checkReleaseNotes(root = process.cwd(), tag = undefined) {
  const index = existsSync(join(root, INDEX)) ? readFileSync(join(root, INDEX), 'utf8') : '';
  const { tags, invalid } = discoverNotes(root);
  const results = tag === undefined ? invalid : [];
  if (tag !== undefined) {
    if (!tagParts(tag)) return [{ file: tag, problem: INVALID_TAG }];
    if (!tags.includes(tag)) {
      return [
        { file: `${NOTES_DIR}/${tag}.md`, problem: `write it from the template in ${INDEX}` },
      ];
    }
  }
  for (const t of tag === undefined ? tags : [tag]) {
    const file = `${NOTES_DIR}/${t}.md`;
    const markdown = readFileSync(join(root, file), 'utf8');
    for (const problem of checkNotes(t, markdown, { previous: previousTag(t, tags), index })) {
      results.push({ file, problem });
    }
  }
  for (const problem of checkIndex(index, tags, tag)) results.push({ file: INDEX, problem });
  if (!tags.length && !results.length) {
    results.push({ file: NOTES_DIR, problem: 'no release notes found' });
  }
  return results;
}

/** Verify the destinations GitHub will serve for this release's staged files. */
export function checkAssetLinks(tag, markdown, assets) {
  const prefix = downloadPrefix(tag);
  const links = new Set(
    [
      ...markdown.matchAll(
        /\]\((https:\/\/github\.com\/OpenCoven\/chat\/releases\/download\/[^)\s]+)\)/g,
      ),
    ].map(([, url]) => url),
  );
  const published = new Set(assets.map((name) => prefix + encodeURIComponent(name)));
  const problems = checkDownloads(tag, markdown);
  for (const url of links) {
    if (!published.has(url)) problems.push(`download link does not match a staged asset: ${url}`);
  }
  for (const name of assets) {
    if (
      /\.(dmg|deb|AppImage|msi|exe|app\.zip)$|^SHA256SUMS(?:\.txt)?$/.test(name) &&
      !links.has(prefix + encodeURIComponent(name))
    ) {
      problems.push(`add a download link for ${name}`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..');
  const tag = process.argv[2];
  const results = checkReleaseNotes(root, tag);
  const assetDir = process.argv[3];
  if (assetDir && results.length === 0) {
    const file = `${NOTES_DIR}/${tag}.md`;
    for (const problem of checkAssetLinks(
      tag,
      readFileSync(join(root, file), 'utf8'),
      readdirSync(assetDir),
    )) {
      results.push({ file, problem });
    }
  }
  for (const { file, problem } of results) console.error(`${file}: ${problem}`);
  if (results.length > 0) {
    console.error(`\n${results.length} problem(s). The template is in ${INDEX}.`);
    process.exit(1);
  }
  console.log(tag ? `Release notes for ${tag} are ready.` : 'Every release has ready notes.');
}
