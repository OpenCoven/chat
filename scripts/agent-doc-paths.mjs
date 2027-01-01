#!/usr/bin/env node
// Checks that every repo path the agent docs name still exists.
//
// AGENTS.md, CLAUDE.md and the orientation skill are the first thing a new
// agent reads. When a file they name is renamed or deleted, the agent goes
// looking for it, fails, and starts grepping the wrong places. This check runs
// in the normal unit suite (src/agent-doc-paths.test.ts) so a rename that
// leaves the map behind fails CI, and on the command line before a docs push:
//
//   node scripts/agent-doc-paths.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Docs checked besides every Markdown file under docs/agents/. */
export const AGENT_DOCS = Object.freeze([
  'AGENTS.md',
  'CLAUDE.md',
  '.claude/skills/chat-app-orientation/SKILL.md',
  'docs/agent-notes.md',
  'docs/README.md',
]);

// Gitignored or machine-local locations that docs may name but CI never has.
const LOCAL_PREFIXES = [
  '.claude/claims.json',
  '.worktrees/',
  '.artifacts/',
  'artifacts/',
  'node_modules',
  'src-tauri/target',
];

// Code spans that contain a slash but name something other than a repo path:
// GitHub repos, and branch prefixes no top-level directory uses. (`docs/` is
// both a branch prefix and a directory, so docs branches stay out of backticks.)
const NON_PATH_PREFIXES = ['OpenCoven/', 'feat/', 'fix/', 'chore/', 'ci/', 'refactor/', 'test/'];

const PATH_EXTENSIONS = new Set([
  'css',
  'html',
  'js',
  'json',
  'md',
  'mjs',
  'mts',
  'ps1',
  'rs',
  'sh',
  'swift',
  'toml',
  'ts',
  'tsx',
  'yml',
  'yaml',
]);

/**
 * Returns the repo path a Markdown code span names, or null when the span is a
 * command, symbol, placeholder, home-directory path or sibling checkout.
 * A trailing `:line` or `:start-end` is dropped.
 */
export function codeSpanPath(span) {
  const text = span.trim().replace(/:\d+(?:-\d+)?$/, '');
  if (text === '' || /[\s<>*{}$|=?()'"`,;]/.test(text)) return null;
  if (/^(?:~|\/|-|\.\.\/|@|https?:)/.test(text)) return null;
  if (NON_PATH_PREFIXES.some((prefix) => text.startsWith(prefix))) return null;
  if (LOCAL_PREFIXES.some((prefix) => text.startsWith(prefix))) return null;
  const extension = /\.([A-Za-z0-9]+)$/.exec(text)?.[1]?.toLowerCase();
  if (text.includes('/')) return text;
  return extension && PATH_EXTENSIONS.has(extension) ? text : null;
}

/** Inline code spans and relative link targets outside fenced code blocks. */
export function extractReferences(markdown) {
  const references = [];
  let fence = '';
  markdown.split('\n').forEach((line, index) => {
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      // A closing fence must use the same character, be at least as long,
      // and have no trailing info string.
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = '';
      return;
    }
    if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
      fence = marker[1];
      return;
    }
    // Code spans may illustrate link syntax. Match equal-length delimiters
    // and inspect only the surrounding prose for link destinations.
    const prose = line.replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_, _ticks, span) => {
      const path = codeSpanPath(span);
      if (path) references.push({ kind: 'code', line: index + 1, path });
      return ' ';
    });
    // Accept an angle-bracket destination with spaces, or a bare destination
    // with one level of balanced parentheses and an optional quoted title.
    const links = /\]\((?:<([^<>]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+"[^"]*")?\)/g;
    for (const match of prose.matchAll(links)) {
      const target = (match[1] ?? match[2]).split(/[?#]/)[0];
      if (target === '' || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      references.push({ kind: 'link', line: index + 1, path: target });
    }
  });
  return references;
}

function linkPath(target) {
  try {
    return decodeURIComponent(target);
  } catch {
    // Keep malformed escapes visible to the missing-path diagnostic.
    return target;
  }
}

function trackedFiles(root) {
  // A parent Git command can export its own index and worktree, overriding cwd.
  const env = {
    ...process.env,
    GIT_DIR: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_PREFIX: undefined,
    GIT_IMPLICIT_WORK_TREE: undefined,
  };
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', env })
    .split('\0')
    .filter(Boolean);
}

/**
 * Lists every reference in the agent docs that does not resolve. Code spans
 * resolve from the repo root; a bare file name passes when some tracked file
 * has that name. Links resolve from the linking document's directory.
 */
export function checkAgentDocPaths(root = process.cwd()) {
  const tracked = trackedFiles(root);
  // Git tracks files, so a directory only survives a fresh checkout if it
  // contains a tracked entry.
  const paths = new Set(['.']);
  for (const file of tracked) {
    for (let path = file; !paths.has(path); path = posix.dirname(path)) paths.add(path);
  }
  const basenames = Map.groupBy(tracked, (file) => posix.basename(file));
  const docs = [
    ...AGENT_DOCS,
    ...tracked.filter((file) => file.startsWith('docs/agents/') && file.endsWith('.md')),
  ];
  const problems = [];
  for (const doc of docs) {
    const at = (path) => posix.join(root, path);
    if (!existsSync(at(doc))) {
      problems.push({ doc, line: 0, path: doc, reason: 'agent doc is missing' });
      continue;
    }
    for (const ref of extractReferences(readFileSync(at(doc), 'utf8'))) {
      if (ref.kind === 'link' || ref.path.includes('/')) {
        const link = ref.kind === 'link';
        const resolved = link
          ? posix.join(posix.dirname(doc), linkPath(ref.path))
          : posix.normalize(ref.path);
        const label = link ? 'link target' : 'path';
        if (!existsSync(at(resolved))) {
          problems.push({ doc, line: ref.line, path: ref.path, reason: `${label} not found` });
        } else if (!paths.has(resolved.replace(/\/$/, ''))) {
          problems.push({ doc, line: ref.line, path: ref.path, reason: `${label} is untracked` });
        }
      } else {
        // The index still lists a file after an unstaged deletion.
        const matches = basenames.get(ref.path);
        if (matches?.some((file) => existsSync(at(file)))) continue;
        problems.push({
          doc,
          line: ref.line,
          path: ref.path,
          reason: matches ? 'tracked file is missing' : 'no tracked file has this name',
        });
      }
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = checkAgentDocPaths();
  for (const { doc, line, path, reason } of problems) {
    console.error(`${doc}:${line}: ${reason}: ${path}`);
  }
  if (problems.length > 0) {
    console.error(`\n${problems.length} stale reference(s). Fix the doc or restore the file.`);
    process.exit(1);
  }
  console.log('Agent docs: every named path exists.');
}
