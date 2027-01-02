import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  changelogLine,
  checkAssetLinks,
  checkNotes,
  checkReleaseNotes,
  compareTags,
  INDEX,
  listNotes,
  previousTag,
} from '../scripts/release-notes.mjs';

const ready = (tag: string, previous: string | null) =>
  [
    `# Coven Chat ${tag}`,
    '',
    'What changes for you.',
    '',
    '## Before you install',
    '',
    `Check \`Coven.Chat_${tag.slice(1)}_aarch64.dmg\` against \`SHA256SUMS\`.`,
    ...(previous ? ['', changelogLine(previous, tag)] : []),
    '',
  ].join('\n');

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'release-notes-'));
  roots.push(root);
  mkdirSync(join(root, 'docs/release-notes'), { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return root;
}

describe('release notes', () => {
  test('requires the Windows signing notice before tagging v0.1.9 and later', () => {
    for (const tag of ['v0.1.9', 'v0.1.10', 'v0.1.11', 'v0.1.12', 'v0.1.13', 'v0.1.14']) {
      const index = `[${tag}](${tag}.md)`;
      const body = ready(tag, null);
      expect(checkNotes(tag, body, { previous: null, index })).toContain(
        'describe the Windows installers as Authenticode-signed',
      );
      expect(checkNotes(tag, body + 'Authenticode-signed', { previous: null, index })).toEqual([]);
    }
  });

  test('matches manual download links to the staged files for this exact tag', () => {
    const root = 'https://github.com/OpenCoven/chat/releases/download';
    const tag = 'v0.1.5';
    const assets = ['Chat.deb', 'SHA256SUMS', 'latest.json', 'Chat.deb.sig'];
    const notes = `[Debian](${root}/${tag}/Chat.deb) [Checksums](${root}/${tag}/SHA256SUMS)`;
    expect(checkAssetLinks(tag, notes, assets)).toEqual([]);
    expect(checkAssetLinks(tag, notes.replace(tag, 'v0.1.4'), assets)).toEqual([
      `download link does not match a staged asset: ${root}/v0.1.4/Chat.deb`,
      'add a download link for Chat.deb',
    ]);
    expect(checkAssetLinks(tag, notes, [...assets, 'Chat.dmg'])).toEqual([
      'add a download link for Chat.dmg',
    ]);
  });

  test('keeps historical product titles valid after the desktop rename', () => {
    const historical = ready('v0.1.1', null)
      .replaceAll('Coven Chat', 'OpenCoven Chat')
      .replaceAll('Coven.Chat_', 'OpenCoven.Chat_');
    expect(checkNotes('v0.1.1', historical, { previous: null, index: '](v0.1.1.md)' })).toEqual([]);
  });

  test('checks installer versions under the new desktop product name', () => {
    const wrongVersion = ready('v0.1.2', null).replace('Coven.Chat_0.1.2_', 'Coven.Chat_0.1.1_');
    expect(checkNotes('v0.1.2', wrongVersion, { previous: null, index: '](v0.1.2.md)' })).toContain(
      'an installer filename names version 0.1.1; this release is 0.1.2',
    );
  });
  test('every published release has ready notes and an index row', () => {
    // A failure names the file and what to change. The template is in
    // docs/release-notes/README.md.
    expect(checkReleaseNotes()).toEqual([]);
  });

  test('the index lists every notes file', () => {
    const index = readFileSync(INDEX, 'utf8');
    for (const tag of listNotes()) expect(index).toContain(`](${tag}.md)`);
  });

  test('orders tags by version, prereleases before their release', () => {
    expect(
      ['v0.1.0', 'v0.0.10', 'v0.0.9', 'v0.1.0-rc.2', 'v0.1.0-rc.10'].sort(compareTags),
    ).toEqual(['v0.0.9', 'v0.0.10', 'v0.1.0-rc.2', 'v0.1.0-rc.10', 'v0.1.0']);
  });

  test('compares with the previous release, skipping the historical demo', () => {
    const tags = ['v0.0.1-demo.1', 'v0.0.2', 'v0.0.3', 'v0.1.1'];
    expect(previousTag('v0.0.2', tags)).toBeNull();
    expect(previousTag('v0.0.3', tags)).toBe('v0.0.2');
    expect(previousTag('v0.1.2', tags)).toBe('v0.1.1');
  });

  test('a release compares with the previous release, not its own candidates', () => {
    // Someone coming from v0.1.1 wants every change, not only rc.2 → final.
    const tags = ['v0.1.1', 'v0.1.2-rc.1', 'v0.1.2-rc.2', 'v0.1.2'];
    expect(previousTag('v0.1.2', tags)).toBe('v0.1.1');
    expect(previousTag('v0.1.2-rc.2', tags)).toBe('v0.1.2-rc.1');
    expect(previousTag('v0.1.2-rc.1', tags)).toBe('v0.1.1');
  });

  test('reads notes saved with Windows line endings or a byte-order mark', () => {
    const crlf = `﻿${ready('v0.1.2', 'v0.1.1').replaceAll('\n', '\r\n')}`;
    expect(checkNotes('v0.1.2', crlf, { previous: 'v0.1.1', index: '](v0.1.2.md)' })).toEqual([]);
  });

  test('accepts notes that follow the template', () => {
    expect(
      checkNotes('v0.1.2', ready('v0.1.2', 'v0.1.1'), {
        previous: 'v0.1.1',
        index: '](v0.1.2.md)',
      }),
    ).toEqual([]);
  });

  test('names each missing part', () => {
    const problems = checkNotes('v0.1.2', 'Some notes about OpenCoven.Chat_0.1.1_x64.dmg. TODO\n', {
      previous: 'v0.1.1',
      index: '',
    });
    expect(problems).toEqual([
      `add a row for v0.1.2 to ${INDEX}`,
      'start the file with the line "# Coven Chat v0.1.2"',
      'add a "## Before you install" section (see the template in the index)',
      'say how to check a download against SHA256SUMS',
      'an installer filename names version 0.1.1; this release is 0.1.2',
      'replace the placeholder "TODO"',
      `end the file with the line: ${changelogLine('v0.1.1', 'v0.1.2')}`,
    ]);
  });

  test("rejects the template's own placeholders", () => {
    const copied = `${ready('v0.1.2', 'v0.1.1')}\nCheck OpenCoven.Chat_X.Y.Z_aarch64.dmg.\n`;
    expect(checkNotes('v0.1.2', copied, { previous: null, index: '](v0.1.2.md)' })).toEqual([
      'replace the placeholder "X.Y.Z"',
    ]);
  });

  test('a release being prepared fails until its notes exist', () => {
    const index = '[v0.1.1](v0.1.1.md)\n';
    const root = repo({
      'docs/release-notes/README.md': index,
      'docs/release-notes/v0.1.1.md': ready('v0.1.1', null),
    });
    expect(checkReleaseNotes(root, 'v0.1.2')).toEqual([
      { file: 'docs/release-notes/v0.1.2.md', problem: `write it from the template in ${INDEX}` },
    ]);
    writeFileSync(join(root, 'docs/release-notes/v0.1.2.md'), ready('v0.1.2', 'v0.1.1'));
    writeFileSync(join(root, INDEX), `${index}[v0.1.2](v0.1.2.md)\n`);
    expect(checkReleaseNotes(root, 'v0.1.2')).toEqual([]);
  });

  test('the index may not link notes that do not exist', () => {
    const root = repo({ 'docs/release-notes/README.md': '[v0.1.2](v0.1.2.md)\n' });
    expect(checkReleaseNotes(root)).toEqual([
      { file: INDEX, problem: 'links v0.1.2.md, which does not exist' },
    ]);
  });
});

test('selects the previous prerelease by identifier precedence, independent of locale', () => {
  const tags = ['22', '1a', 'A', 'a', 'a.2', 'a.10', 'a.10.b', 'a.11', 'a10', 'a2'].map(
    (suffix) => `v1.2.3-${suffix}`,
  );
  expect([...tags].reverse().sort(compareTags)).toEqual(tags);
  expect(previousTag('v1.2.3-a', tags)).toBe('v1.2.3-A');
  expect(compareTags('v1.2.3-9007199254740992', 'v1.2.3-9007199254740993')).toBeLessThan(0);
});

describe('release index consistency', () => {
  const first = '[v0.0.2](v0.0.2.md)';
  const second = '[v0.0.3](v0.0.3.md)';
  function indexed(...rows: string[]) {
    return repo({
      [INDEX]: rows.join('\n'),
      'docs/release-notes/v0.0.2.md': ready('v0.0.2', null),
      'docs/release-notes/v0.0.3.md': ready('v0.0.3', 'v0.0.2'),
    });
  }

  test('catches duplicate and mislabelled rows even when every file is linked', () => {
    expect(checkReleaseNotes(indexed(second, second, first), 'v0.0.3')).toEqual([
      { file: INDEX, problem: 'keep only one row for v0.0.3' },
    ]);
    const swapped = indexed('[v0.0.3](v0.0.2.md)', '[v0.0.2](v0.0.3.md)');
    expect(checkReleaseNotes(swapped, 'v0.0.3')).toContainEqual({
      file: INDEX,
      problem: 'v0.0.3 links to v0.0.2.md, expected v0.0.3.md',
    });
  });

  test('reports a broken link whose destination alone looked like an index row', () => {
    expect(checkReleaseNotes(indexed('](v0.0.3.md)', first))).toEqual([
      { file: INDEX, problem: 'label the link to v0.0.3.md with v0.0.3' },
    ]);
  });

  test('keeps the newest release first in the full index', () => {
    expect(checkReleaseNotes(indexed(second, first))).toEqual([]);
    expect(checkReleaseNotes(indexed(first, second))).toEqual([
      { file: INDEX, problem: 'list v0.0.3 before v0.0.2 (newest first)' },
    ]);
  });
});

test('requires a single, standalone comparison to the actual predecessor', () => {
  const tag = 'v0.0.3';
  const previous = 'v0.0.2';
  const context = { previous, index: '[v0.0.3](v0.0.3.md)' };
  const expected = changelogLine(previous, tag);
  const stale = changelogLine('v0.0.1-demo.1', tag);
  const notes = ready(tag, previous);
  expect(checkNotes(tag, notes.replace(expected, `${stale}\n\n${expected}`), context)).toEqual([
    'keep only the final Full changelog comparison',
  ]);
  expect(checkNotes(tag, notes.replace(expected, `Removed: ${expected}`), context)).toEqual([
    `end the file with the line: ${expected}`,
  ]);
  expect(
    checkNotes(previous, ready(previous, 'v0.0.1-demo.1'), {
      previous: null,
      index: '[v0.0.2](v0.0.2.md)',
    }),
  ).toEqual(['remove the Full changelog comparison from the first public release']);
});

describe('download destinations', () => {
  const tag = 'v0.1.5';
  const prefix = `https://github.com/OpenCoven/chat/releases/download/${tag}/`;
  const arm = 'Coven.Chat_0.1.5_aarch64.dmg';
  const intel = 'Coven.Chat_0.1.5_x64.dmg';

  test('reports crossed links even when every staged asset is linked exactly once', () => {
    const crossed = `[${arm}](${prefix}${intel}) [\`${intel}\`](${prefix}${arm})`;
    expect(checkAssetLinks(tag, crossed, [arm, intel])).toEqual([
      `link ${arm} to ${prefix}${arm}`,
      `link ${intel} to ${prefix}${intel}`,
    ]);
    expect(
      checkNotes(tag, ready(tag, null) + crossed, { previous: null, index: `[${tag}](${tag}.md)` }),
    ).toContain(`link ${arm} to ${prefix}${arm}`);
  });

  test('flags a stale checksum link before staging', () => {
    const stale = `[Download SHA256SUMS](${prefix.replace(tag, 'v0.1.4')}SHA256SUMS)`;
    expect(
      checkNotes(tag, ready(tag, null) + stale, { previous: null, index: `[${tag}](${tag}.md)` }),
    ).toEqual([`link SHA256SUMS to ${prefix}SHA256SUMS`]);
  });
});

describe('download table', () => {
  const tag = 'v0.1.15';
  const notes = readFileSync(`docs/release-notes/${tag}.md`, 'utf8');
  const context = { previous: 'v0.1.14', index: `[${tag}](${tag}.md)` };

  test.each([
    ['Mac with Apple silicon', 'Mac with Intel processor', '_x64.dmg'],
    ['Windows x64, all users', 'Windows x64, current user', '_x64-setup.exe'],
    ['Linux x64, portable app', 'Debian or Ubuntu, x64', '_amd64.deb'],
    ['Debian or Ubuntu, x64', 'Mac with Apple silicon', '_aarch64.dmg'],
  ])(
    'checks the package for %s even with correct filenames and destinations',
    (from, to, suffix) => {
      const wrong = notes.replace(`| ${from} |`, `| ${to} |`);
      expect(checkNotes(tag, wrong, context)).toEqual([
        `use a download ending in ${suffix} for ${to}`,
      ]);
    },
  );
});

test('checks every installation command against the package on its own row', () => {
  const tag = 'v0.1.15';
  const notes = readFileSync(`docs/release-notes/${tag}.md`, 'utf8');
  const deb = 'Coven.Chat_0.1.15_amd64.deb';
  const image = 'Coven.Chat_0.1.15_amd64.AppImage';
  const wrong = notes
    .replace(`apt install ./${deb}`, `apt install ./${image}`)
    .replace(`then \`./${image}`, `then \`./${deb}`);
  expect(
    checkNotes(tag, wrong, {
      previous: 'v0.1.14',
      index: `[${tag}](${tag}.md)`,
    }),
  ).toEqual([
    `the Debian or Ubuntu, x64 command names ${image}, use ${deb}`,
    `the Linux x64, portable app command names ${deb}, use ${image}`,
  ]);
});

describe('malformed release tags', () => {
  test.each(['v01.2.3', 'v1.2.03', 'v1.2.3-rc..1', 'v1.2.3-rc.01', 'v1.2.3-'])(
    'reports %s instead of counting it as a predecessor or silently skipping it',
    (tag) => {
      const file = `docs/release-notes/${tag}.md`;
      const root = repo({
        [INDEX]: '[v0.0.2](v0.0.2.md)',
        'docs/release-notes/v0.0.2.md': ready('v0.0.2', null),
        [file]: ready(tag, null),
      });
      expect(checkReleaseNotes(root)).toEqual([
        { file, problem: 'not a release tag such as v0.1.2' },
      ]);
      expect(checkReleaseNotes(root, tag)).toEqual([
        { file: tag, problem: 'not a release tag such as v0.1.2' },
      ]);
      expect(listNotes(root)).toEqual(['v0.0.2']);
    },
  );
  test('retains prerelease hyphens and nonnumeric identifiers with leading zeros', () => {
    expect(listNotes(repo({ 'docs/release-notes/v1.2.3-alpha-beta.01foo.md': '' }))).toEqual([
      'v1.2.3-alpha-beta.01foo',
    ]);
  });
});

test('an empty inventory cannot establish release readiness', () => {
  expect(checkReleaseNotes(repo({}))).toEqual([
    { file: 'docs/release-notes', problem: 'no release notes found' },
  ]);
});

test('the CLI reads its own notes and resolves staged assets from the caller', () => {
  const tag = 'v0.0.1-demo.1';
  const owner = repo({ [INDEX]: `[${tag}](${tag}.md)`, [`docs/release-notes/${tag}.md`]: '' });
  const caller = repo({});
  const script = join(owner, 'scripts/release-notes.mjs');
  mkdirSync(join(owner, 'scripts'));
  copyFileSync(join(import.meta.dirname, '../scripts/release-notes.mjs'), script);
  mkdirSync(join(caller, 'assets'));
  const run = () =>
    spawnSync(process.execPath, [script, tag, 'assets'], {
      cwd: caller,
      encoding: 'utf8',
      timeout: 10000,
    });
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  writeFileSync(join(caller, 'assets/unlisted.dmg'), '');
  const missing = run();
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain('add a download link for unlisted.dmg');
});
