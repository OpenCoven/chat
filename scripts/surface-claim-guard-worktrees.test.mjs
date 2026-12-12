// Cases from the review of #781: worktrees anywhere, simultaneous edits, per-file warnings.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const GUARD = fileURLToPath(new URL('./surface-claim-guard.mjs', import.meta.url));
const git = (cwd, ...a) =>
  spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a],
    { cwd },
  );
function repo() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'guard-')));
  git(root, 'init', '-q');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'x');
  for (const wt of ['.worktrees/a', '.worktrees/b', '.claude/worktrees/c'])
    git(root, 'worktree', 'add', '-q', '--detach', wt);
  mkdirSync(path.join(root, '.claude'), { recursive: true });
  return root;
}
const payload = (id, file) =>
  JSON.stringify({ ...(id ? { session_id: id } : {}), tool_input: { file_path: file } });
const run = (project, id, file) => {
  const r = spawnSync('node', [GUARD], {
    input: payload(id, file),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: project },
  });
  assert.equal(r.status, 0);
  return r.stdout;
};
const runAsync = (project, id, file) =>
  new Promise((done) => {
    const c = spawn('node', [GUARD], { env: { ...process.env, CLAUDE_PROJECT_DIR: project } });
    c.on('close', done);
    c.stdin.end(payload(id, file));
  });
const ledger = (root) =>
  existsSync(path.join(root, '.claude/claims.json'))
    ? JSON.parse(readFileSync(path.join(root, '.claude/claims.json'), 'utf8'))
    : null;

test('1 a worktree session editing the primary checkout is recorded', () => {
  const r = repo();
  run(path.join(r, '.worktrees/a'), 'A', path.join(r, 'src/x.ts'));
  assert.ok(ledger(r)?.A?.surfaces.includes('src/x.ts'));
});
test('2a a primary session editing .claude/worktrees/c is recorded', () => {
  const r = repo();
  run(r, 'A', path.join(r, '.claude/worktrees/c/src/x.ts'));
  assert.ok(ledger(r)?.A?.surfaces.includes('src/x.ts'));
});
test('2b a session rooted in .claude/worktrees/c uses the shared ledger', () => {
  const r = repo();
  const c = path.join(r, '.claude/worktrees/c');
  run(c, 'A', path.join(c, 'src/x.ts'));
  assert.equal(ledger(c), null, 'private ledger written in the worktree');
  assert.ok(ledger(r)?.A);
});
test('3 twelve simultaneous sessions all keep their claims', async () => {
  const r = repo();
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      runAsync(path.join(r, '.worktrees/a'), `S${i}`, path.join(r, `.worktrees/a/src/${i}.ts`)),
    ),
  );
  const kept = Object.keys(ledger(r)).filter((k) => !k.startsWith('_')).length;
  assert.equal(kept, 12);
});
test('4 the warning describes the file, not the session', () => {
  const r = repo();
  const old = new Date(Date.now() - 90 * 60000).toISOString();
  run(path.join(r, '.worktrees/a'), 'A', path.join(r, '.worktrees/a/src/x.ts'));
  const l = ledger(r);
  l.A.started = old;
  writeFileSync(path.join(r, '.claude/claims.json'), JSON.stringify(l));
  run(r, 'A', path.join(r, 'src/other.ts'));
  const out = run(path.join(r, '.worktrees/b'), 'B', path.join(r, '.worktrees/b/src/x.ts'));
  assert.match(out, /in worktree a/);
});
test('6 an array ledger recovers', () => {
  const r = repo();
  writeFileSync(path.join(r, '.claude/claims.json'), '[]');
  run(r, 'A', path.join(r, 'src/x.ts'));
  assert.ok(ledger(r).A);
});
test('basic: two worktrees, same file, warns', () => {
  const r = repo();
  run(path.join(r, '.worktrees/a'), 'A', path.join(r, '.worktrees/a/src/x.ts'));
  assert.match(
    run(path.join(r, '.worktrees/b'), 'B', path.join(r, '.worktrees/b/src/x.ts')),
    /collision on `src\/x.ts`/,
  );
});

test('configured PreToolUse stays advisory even on bad input and lock failure', () => {
  const r = repo();
  const wt = path.join(r, '.worktrees/a');
  mkdirSync(path.join(wt, 'scripts'));
  copyFileSync(GUARD, path.join(wt, 'scripts/surface-claim-guard.mjs'));
  const { command } = JSON.parse(
    readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8'),
  ).hooks.PreToolUse[0].hooks[0];
  assert.equal(command, 'node "$CLAUDE_PROJECT_DIR/scripts/surface-claim-guard.mjs"');
  const invoke = (input) => {
    const result = spawnSync('sh', ['-c', command], {
      cwd: wt,
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: wt },
    });
    assert.equal(result.status, 0);
    return result.stdout;
  };
  assert.equal(invoke('{'), '');
  const lock = path.join(r, '.claude/.claims.lock');
  mkdirSync(lock);
  const edit = payload('A', path.join(r, 'src/x.ts'));
  assert.equal(invoke(edit), '');
  assert.equal(ledger(r), null);
  utimesSync(lock, 1, 1);
  assert.equal(invoke(edit), '');
  assert.deepEqual(ledger(r).A.surfaces, ['src/x.ts']);
  const warning = JSON.parse(invoke(payload('B', 'src/../src/x.ts')));
  assert.match(warning.systemMessage, /Multi-session collision/);
  assert.equal(warning.hookSpecificOutput.permissionDecision, undefined);
});

test('a repository inside another worktree owns its own ledger', () => {
  const outer = repo();
  const inner = path.join(outer, '.worktrees/a/inner');
  mkdirSync(inner);
  git(inner, 'init', '-q');
  git(inner, 'commit', '-q', '--allow-empty', '-m', 'nested');
  const regular = path.join(inner, '.worktrees/regular');
  const nested = path.join(inner, '.claude/worktrees/nested');
  for (const dir of [regular, nested]) {
    assert.equal(git(inner, 'worktree', 'add', '-q', '--detach', dir).status, 0);
  }
  assert.equal(run(inner, 'A', 'src/x.ts'), '');
  for (const [id, dir] of [
    ['B', regular],
    ['C', nested],
  ]) {
    assert.match(run(dir, id, 'src/x.ts'), /Multi-session collision/);
    assert.deepEqual(ledger(inner)[id].surfaces, ['src/x.ts']);
    assert.equal(ledger(dir), null);
  }
  assert.equal(ledger(outer), null);
});

test('a separate project editing a Chat worktree still reaches Chat', () => {
  const outside = repo();
  const chat = repo();
  run(outside, 'A', path.join(chat, '.worktrees/a/src/x.ts'));
  assert.equal(ledger(outside), null);
  assert.deepEqual(ledger(chat).A.surfaces, ['src/x.ts']);
  assert.match(run(chat, 'B', 'src/x.ts'), /Multi-session collision/);
});
