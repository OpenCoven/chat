import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';
import {
  AGENT_DOCS,
  checkAgentDocPaths,
  codeSpanPath,
  extractReferences,
} from '../scripts/agent-doc-paths.mjs';

function checkout(markdown: string, files: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'chat-docs-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      env: {
        ...process.env,
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_INDEX_FILE: undefined,
        GIT_COMMON_DIR: undefined,
      },
    });
  git('init', '-q');
  for (const file of [...AGENT_DOCS, ...files]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), file === 'AGENTS.md' ? markdown : '');
  }
  git('add', '-f', '.');
  return root;
}

describe('agent doc paths', () => {
  test('every path the agent docs name exists', () => {
    // A failure lists doc:line, the missing path and why. Fix the doc, or
    // restore the file if the rename was a mistake.
    expect(checkAgentDocPaths()).toEqual([]);
  });

  test('treats repo paths and named files as paths', () => {
    expect(codeSpanPath('src/coven/chat-app.tsx')).toBe('src/coven/chat-app.tsx');
    expect(codeSpanPath('src/coven/')).toBe('src/coven/');
    expect(codeSpanPath('docs/release-notes/v0.0.2.md:17')).toBe('docs/release-notes/v0.0.2.md');
    expect(codeSpanPath('src-tauri/src/lib.rs:10-20')).toBe('src-tauri/src/lib.rs');
    expect(codeSpanPath('chat_canonical.rs')).toBe('chat_canonical.rs');
  });

  test('skips commands, symbols, placeholders and paths outside the repo', () => {
    for (const span of [
      'git commit -S',
      'REPLAY_LIMIT',
      'emptyThreadText(connected, familiarName)',
      '.worktrees/<short-name>',
      '~/.claude/settings.json',
      '../coven-code',
      '--stream-json-input',
      'OpenCoven/coven-code',
      'fix/123-example-slug',
      'https://github.com/OpenCoven/chat',
      'claurst-*',
      '.artifacts/ledger.md',
      'v0.1.2',
    ]) {
      expect(codeSpanPath(span), span).toBeNull();
    }
  });

  test('reads code spans and relative links, not fenced blocks or web links', () => {
    const markdown = [
      'See `src/ui/composer.tsx` and [the notes](docs/agent-notes.md#symptom).',
      '```',
      'src/not-checked.ts',
      '`src/also-not-checked.ts`',
      '```',
      'Ignore [the web](https://example.com) and [a heading](#where).',
    ].join('\n');
    expect(extractReferences(markdown)).toEqual([
      { kind: 'code', line: 1, path: 'src/ui/composer.tsx' },
      { kind: 'link', line: 1, path: 'docs/agent-notes.md' },
    ]);
  });

  test('ignores shorter and mismatched fences in Markdown examples', () => {
    const markdown = [
      '````md',
      '```ts',
      '`example.ts`',
      '```',
      '`````',
      '~~~md',
      '```',
      '~~~ still part of the example',
      '[example](docs/fiction.md)',
      '~~~',
      '[real](docs/guide.md)',
    ].join('\n');
    expect(extractReferences(markdown)).toEqual([
      { kind: 'link', line: 11, path: 'docs/guide.md' },
    ]);
  });

  test('flags local-only links and directories that a clean checkout would lack', () => {
    const root = checkout(
      [
        '[draft](docs/draft.md)',
        '`src/local.ts` and `src/drafts/`',
        '[tracked](docs/) and `src/`',
      ].join('\n'),
      ['src/tracked.ts'],
    );
    writeFileSync(join(root, 'docs/draft.md'), 'draft');
    writeFileSync(join(root, 'src/local.ts'), 'local');
    mkdirSync(join(root, 'src/drafts'));
    expect(checkAgentDocPaths(root)).toEqual([
      { doc: 'AGENTS.md', line: 1, path: 'docs/draft.md', reason: 'link target is untracked' },
      { doc: 'AGENTS.md', line: 2, path: 'src/local.ts', reason: 'path is untracked' },
      { doc: 'AGENTS.md', line: 2, path: 'src/drafts/', reason: 'path is untracked' },
    ]);
  });

  test('requires a bare filename to have at least one surviving tracked copy', () => {
    const root = checkout('See `moved.ts` and `shared.ts`.', [
      'src/moved.ts',
      'src/shared.ts',
      'lib/shared.ts',
    ]);
    rmSync(join(root, 'src/moved.ts'));
    rmSync(join(root, 'src/shared.ts'));
    expect(checkAgentDocPaths(root)).toEqual([
      { doc: 'AGENTS.md', line: 1, path: 'moved.ts', reason: 'tracked file is missing' },
    ]);
  });

  test('resolves encoded and bracketed relative destinations and keeps the original missing path', () => {
    const root = checkout(
      [
        '[guide](docs/on%20board.md?plain=1#install)',
        '[guide](<docs/on board.md> "install")',
        '[design](docs/layout(v2).md)',
        '[heading](docs/chapter%231.md#start)',
        '[stale](docs/lost%20guide.md#start)',
        '[malformed](docs/bad%2.md)',
      ].join('\n'),
      ['docs/on board.md', 'docs/layout(v2).md', 'docs/chapter#1.md'],
    );
    expect(checkAgentDocPaths(root)).toEqual([
      { doc: 'AGENTS.md', line: 5, path: 'docs/lost%20guide.md', reason: 'link target not found' },
      { doc: 'AGENTS.md', line: 6, path: 'docs/bad%2.md', reason: 'link target not found' },
    ]);
    expect(extractReferences('[stale](<docs/stale guide.md>)')).toEqual([
      { kind: 'link', line: 1, path: 'docs/stale guide.md' },
    ]);
  });

  test('checks code paths with matching delimiters without following links inside examples', () => {
    const markdown = [
      'Example `[guide](draft.md)` and [guide](docs/README.md).',
      'Use ``src/coven/chat-app.tsx`` or `src/ui/composer.tsx`.',
      'Literal ``[link](`file.md`)`` followed by [real](notes.md).',
    ].join('\n');
    expect(extractReferences(markdown)).toEqual([
      { kind: 'link', line: 1, path: 'docs/README.md' },
      { kind: 'code', line: 2, path: 'src/coven/chat-app.tsx' },
      { kind: 'code', line: 2, path: 'src/ui/composer.tsx' },
      { kind: 'link', line: 3, path: 'notes.md' },
    ]);
  });

  test('checks the requested checkout even when another checkout exported its Git paths', () => {
    const other = checkout('', []);
    const root = checkout('', ['docs/agents/handoff.md']);
    writeFileSync(join(root, 'docs/agents/handoff.md'), '[missing](../gone.md)');
    const gitDir = join(other, '.git');
    for (const inherited of [
      { GIT_INDEX_FILE: join(gitDir, 'index') },
      { GIT_DIR: gitDir, GIT_WORK_TREE: other },
    ]) {
      const result = spawnSync(process.execPath, [resolve('scripts/agent-doc-paths.mjs')], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ...inherited },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'docs/agents/handoff.md:1: link target not found: ../gone.md',
      );
    }
  });

  test('running the checker through a directory alias still reports broken links', () => {
    const root = checkout('[missing](docs/gone.md)', []);
    const alias = join(root, 'linked-scripts');
    symlinkSync(resolve('scripts'), alias, 'junction');
    const result = spawnSync(process.execPath, [join(alias, 'agent-doc-paths.mjs')], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('AGENTS.md:1: link target not found: docs/gone.md');
  });
});
