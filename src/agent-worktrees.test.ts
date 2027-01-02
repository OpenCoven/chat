import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';
import {
  classifyWorktree,
  coordinationNames,
  parseCwdList,
  parseWorktreeList,
  type WorktreeFacts,
} from '../scripts/agent-worktrees.mjs';

const landedAndIdle: WorktreeFacts = {
  primary: false,
  missing: false,
  headReferenced: true,
  locked: false,
  inUse: false,
  dirty: 0,
  unpushed: 0,
  merged: true,
  prState: 'merged',
  idleDays: 10,
  retained: false,
};

describe('worktree audit', () => {
  test('parses git worktree list --porcelain', () => {
    const porcelain = [
      'worktree /repo',
      'HEAD aaa',
      'branch refs/heads/main',
      '',
      'worktree /repo/.worktrees/one',
      'HEAD bbb',
      'detached',
      'locked held by a release',
      '',
      'worktree /gone',
      'HEAD ccc',
      'branch refs/heads/fix/1-gone',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n');
    expect(parseWorktreeList(porcelain)).toEqual([
      { path: '/repo', head: 'aaa', branch: 'main', locked: false, prunable: false },
      { path: '/repo/.worktrees/one', head: 'bbb', branch: null, locked: true, prunable: false },
      { path: '/gone', head: 'ccc', branch: 'fix/1-gone', locked: false, prunable: true },
    ]);
  });

  test('reads working directories from lsof field output', () => {
    expect(parseCwdList('p12\nfcwd\nn/repo/.worktrees/one\np13\nfcwd\nn/tmp\n')).toEqual([
      '/repo/.worktrees/one',
      '/tmp',
    ]);
  });

  test('calls a landed, clean, idle worktree removable', () => {
    expect(classifyWorktree(landedAndIdle)).toEqual({
      verdict: 'removable',
      reasons: [
        'landed (head is in origin/main)',
        'clean and idle; verify ownership and consumers',
      ],
    });
    expect(classifyWorktree({ ...landedAndIdle, merged: false, prState: 'closed' }).verdict).toBe(
      'keep',
    );
  });

  test('requires live checks and keeps active or protected branches regardless of ancestry', () => {
    for (const change of [
      { prState: 'unknown' as const },
      { retained: null },
      { artifacts: true },
      { artifacts: null },
      { merged: null },
      { idleDays: null },
      { protected: null },
      { dependents: null },
    ]) {
      expect(classifyWorktree({ ...landedAndIdle, ...change }).verdict).toBe('check');
    }
    for (const change of [
      { prState: 'open' as const },
      { protected: true },
      { dependents: [12] },
      { missing: true, locked: true },
      { missing: true, retained: null },
      { missing: true, inUse: null },
      { missing: true, inUse: true },
      { missing: null },
    ]) {
      expect(classifyWorktree({ ...landedAndIdle, ...change }).verdict).toBe('keep');
    }
    expect(classifyWorktree({ ...landedAndIdle, idleDays: 2 }, { idleDays: 0 }).verdict).toBe(
      'check',
    );
  });

  test('never offers the primary checkout', () => {
    expect(classifyWorktree({ ...landedAndIdle, primary: true }).verdict).toBe('primary');
  });

  test('keeps anything that could lose work or is in use', () => {
    for (const change of [
      { dirty: 2 },
      { unpushed: 1 },
      { locked: true },
      { inUse: true },
      { merged: false, prState: 'open' as const },
      { merged: false, prState: 'none' as const },
    ]) {
      expect(
        classifyWorktree({ ...landedAndIdle, ...change }).verdict,
        JSON.stringify(change),
      ).toBe('keep');
    }
  });

  test('asks for a human check when landed work is recent or retained by the coordination index', () => {
    const recent = classifyWorktree({ ...landedAndIdle, idleDays: 1 });
    expect(recent.verdict).toBe('check');
    expect(recent.reasons.join()).toContain('active 1.0 day(s) ago');
    const retained = classifyWorktree({ ...landedAndIdle, retained: true });
    expect(retained.verdict).toBe('check');
    expect(retained.reasons).toEqual([
      'landed (head is in origin/main)',
      'named in docs/project-coordination.md',
    ]);
    expect(classifyWorktree({ ...landedAndIdle, idleDays: 5 }, { idleDays: 7 }).verdict).toBe(
      'check',
    );
  });

  test('names worktrees the way the coordination index does, never by a bare folder name', () => {
    expect(coordinationNames('/repo/.worktrees/533-rendered-pass', '/repo', '/home/me')).toEqual([
      '.worktrees/533-rendered-pass',
      '`533-rendered-pass`',
    ]);
    expect(coordinationNames('/home/me/.codex/worktrees/67d4/chat', '/repo', '/home/me')).toEqual([
      '~/.codex/worktrees/67d4/chat',
      '/home/me/.codex/worktrees/67d4/chat',
    ]);
    expect(coordinationNames('/elsewhere/chat', '/repo', '/home/me')).toEqual(['/elsewhere/chat']);
  });

  test('reports a vanished directory as prunable', () => {
    expect(classifyWorktree({ ...landedAndIdle, missing: true }).verdict).toBe('prunable');
  });
});

describe('retirement inventory', () => {
  test.skipIf(process.platform === 'win32')(
    'preserves trailing whitespace in the primary path instead of scanning a sibling',
    () => {
      const base = mkdtempSync(join(tmpdir(), 'chat-spaces-'));
      onTestFinished(() => rmSync(base, { recursive: true, force: true }));
      const root = join(base, 'source \n');
      execFileSync('git', ['init', '-q', '-b', 'main', root]);
      const primary = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: root,
        encoding: 'utf8',
      }).slice(0, -1);
      const local = join(primary, '.worktrees', 'local');
      mkdirSync(join(local, '.git'), { recursive: true });
      mkdirSync(join(base, 'source', '.worktrees', 'other', '.git'), { recursive: true });
      const inventory = JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(process.cwd(), 'scripts/agent-worktrees.mjs'),
            '--offline',
            '--json',
            '--inventory',
          ],
          { cwd: root, encoding: 'utf8' },
        ),
      );
      expect(inventory.worktrees[0]).toMatchObject({ path: primary, verdict: 'primary' });
      expect(inventory.unregistered).toEqual([local]);
    },
    30000,
  );

  test('protects a primary checkout with a separate Git directory and limits the inventory to its own tree', () => {
    const base = mkdtempSync(join(tmpdir(), 'chat-separated-'));
    onTestFinished(() => rmSync(base, { recursive: true, force: true }));
    const root = join(base, 'source');
    const metadata = join(base, 'admin.git');
    const linked = join(base, 'linked');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Audit', '-c', 'user.email=audit@example.org', ...args],
        {
          cwd: base,
          encoding: 'utf8',
        },
      ).trim();
    git('init', '-q', '-b', 'main', '--separate-git-dir', metadata, root);
    git('-C', root, 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'base');
    git('-C', root, 'worktree', 'add', '-q', '-b', 'linked', linked);
    const primary = git('-C', root, 'rev-parse', '--show-toplevel');
    const local = join(primary, '.worktrees', 'local');
    mkdirSync(join(local, '.git'), { recursive: true });
    mkdirSync(join(base, '.worktrees', 'other', '.git'), { recursive: true });
    const run = (cwd: string) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(process.cwd(), 'scripts/agent-worktrees.mjs'),
            '--offline',
            '--json',
            '--inventory',
          ],
          { cwd, encoding: 'utf8' },
        ),
      );
    const direct = run(root);
    expect(direct.worktrees[0]).toMatchObject({ path: primary, verdict: 'primary' });
    expect(direct.unregistered).toEqual([local]);
    const indirect = run(linked);
    expect(indirect.worktrees[0].verdict).toBe('primary');
    expect(indirect.unregistered).toBeNull();
  }, 30000);

  test('finds disconnected paths and unoccupied merged branches from a linked checkout', () => {
    const root = mkdtempSync(join(tmpdir(), 'chat-audit-'));
    const script = join(process.cwd(), 'scripts/agent-worktrees.mjs');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Audit', '-c', 'user.email=audit@example.org', ...args],
        {
          cwd: root,
          encoding: 'utf8',
        },
      ).trim();
    try {
      git('init', '-q', '-b', 'main');
      git('commit', '--no-gpg-sign', '--allow-empty', '-qm', 'base');
      const head = git('rev-parse', 'HEAD');
      git('branch', 'done/topic');
      const parent = join(git('rev-parse', '--show-toplevel'), '.worktrees');
      const checkout = join(parent, 'active task');
      git('worktree', 'add', '-q', '-b', 'active', checkout);
      git('commit', '--no-gpg-sign', '--allow-empty', '-qm', 'new');
      git('branch', 'pending');
      for (const name of ['evidence', 'lost task', 'copy']) mkdirSync(join(parent, name));
      writeFileSync(join(parent, 'lost task', '.git'), 'gitdir: /missing\n');
      mkdirSync(join(parent, 'copy', '.git'));
      symlinkSync(checkout, join(parent, 'alias'), 'junction');
      const run = (...args: string[]) =>
        execFileSync(process.execPath, [script, '--offline', ...args], {
          cwd: checkout,
          encoding: 'utf8',
        });
      expect(Array.isArray(JSON.parse(run('--json')))).toBe(true);
      const before = JSON.parse(run('--inventory', '--json'));
      expect(before.base).toBeNull();
      expect(before.mergedBranches).toEqual([]);
      expect(before.unregistered).toEqual([join(parent, 'copy'), join(parent, 'lost task')]);
      git('update-ref', 'refs/remotes/origin/main', head);
      const refs = git('show-ref');
      const result = JSON.parse(run('--inventory', '--json'));
      expect(result.base).toBe(head);
      expect(result.worktrees).toHaveLength(2);
      expect(result.mergedBranches).toEqual([{ branch: 'done/topic', head }]);
      expect(run('--inventory')).toContain('done/topic');
      expect(git('show-ref')).toBe(refs);
      expect(readFileSync(join(parent, 'lost task', '.git'), 'utf8')).toBe('gitdir: /missing\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});

describe.skipIf(process.platform === 'win32')(
  'real Git audit with POSIX process and REST fixtures',
  () => {
    function setupAudit() {
      const root = mkdtempSync(join(tmpdir(), 'chat-audit-live-'));
      const script = join(process.cwd(), 'scripts/agent-worktrees.mjs');
      const env = {
        ...process.env,
        GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
      };
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Audit', '-c', 'user.email=audit@example.org', ...args],
          { cwd: root, env, encoding: 'utf8' },
        ).trim();
      const bin = join(root, 'bin');
      const shim = (name: string, code: string) =>
        writeFileSync(join(bin, name), `#!/bin/sh\n${code}\n`, { mode: 0o755 });
      onTestFinished(() => rmSync(root, { recursive: true, force: true }));
      git('init', '-q', '-b', 'main');
      git('remote', 'add', 'origin', 'https://github.com/example/chat.git');
      mkdirSync(join(root, 'docs'));
      writeFileSync(join(root, 'docs/project-coordination.md'), 'fixture');
      writeFileSync(join(root, '.gitignore'), '.artifacts/\n');
      git('add', '.');
      git('commit', '--no-gpg-sign', '-qm', 'base');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      git('branch', 'stack');
      const dir = join(git('rev-parse', '--show-toplevel'), 'linked task');
      git('worktree', 'add', '-qb', 'topic', dir);
      mkdirSync(bin);
      shim(
        'git',
        `if [ "$1" = log ] && [ -n "$BAD_HEAD" ]; then
  for arg in "$@"; do
    [ "$arg" != "$BAD_HEAD" ] || exit 128
  done
fi
case "$2:$FAIL" in --contains=*:contains) exit 128;; esac
[ -z "$AUDIT_TRACE" ] || echo "$@" >> "$AUDIT_TRACE"
[ "$1" != "$FAIL" ] || exit 128
[ "$1" != "$WARN" ] || echo "warning: inaccessible directory" >&2
PATH="$ORIGINAL_PATH" exec git "$@"`,
      );
      shim(
        'lsof',
        `[ "$FAIL" != lsof ] || exit 1
[ "$WARN" != lsof ] || echo "warning: output may be incomplete" >&2
echo n/tmp
case "$*" in
  *"-d cwd"*) exit 0;;
esac
if [ -n "$OPEN_FILE" ]; then
  echo f3
  echo "n$OPEN_FILE"
fi`,
      );
      shim(
        'gh',
        `[ "$FAIL" != gh ] || exit 1
 case "$*" in
 *branches*) echo "$BRANCHES";;
 *state=open*) echo "$OPEN";;
 *state=closed*) echo "$CLOSED";;
 *) exit 1;;
 esac`,
      );
      const index = join(git('-C', dir, 'rev-parse', '--absolute-git-dir'), 'index');
      const run = (options: Record<string, string> = {}, ...args: string[]) => {
        utimesSync(index, 1577836800, 1577836800);
        const before = statSync(index).mtimeMs;
        const result = JSON.parse(
          execFileSync(process.execPath, [script, '--inventory', '--json', ...args], {
            cwd: root,
            encoding: 'utf8',
            env: {
              ...env,
              PATH: `${bin}:${process.env.PATH}`,
              ORIGINAL_PATH: process.env.PATH,
              OPEN: '[[]]',
              CLOSED: '[[]]',
              BRANCHES: '[[]]',
              FAIL: '',
              WARN: '',
              ...options,
            },
          }),
        );
        expect(statSync(index).mtimeMs).toBe(before);
        return { ...result.worktrees[1], reviews: result.branchReviews };
      };
      return { run, root, dir, script, git };
    }

    test('keeps missing detached commits until another ref protects them', () => {
      const { run, dir, git } = setupAudit();
      git('-C', dir, 'switch', '--quiet', '--detach');
      git('-C', dir, 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'unique');
      const head = git('-C', dir, 'rev-parse', 'HEAD');
      rmSync(dir, { recursive: true });
      expect(run()).toMatchObject({ verdict: 'keep', facts: { headReferenced: false } });
      git('tag', 'preserve', head);
      expect(run({ FAIL: 'contains' })).toMatchObject({
        verdict: 'keep',
        facts: { headReferenced: null },
      });
      expect(run()).toMatchObject({ verdict: 'prunable', facts: { headReferenced: true } });
    }, 30000);

    test('holds a missing checkout when lsof reports a deleted working directory', () => {
      const { run, dir } = setupAudit();
      rmSync(dir, { recursive: true });
      expect(run({ OPEN_FILE: `${dir} (deleted)` })).toMatchObject({
        verdict: 'keep',
        facts: { inUse: true },
      });
      expect(run({ OPEN_FILE: `${dir}-other (deleted)` }).verdict).toBe('prunable');
    }, 30000);

    test('holds missing registrations when consumers or retention cannot be excluded', () => {
      const { run, dir, root, git } = setupAudit();
      writeFileSync(join(root, 'docs/project-coordination.md'), dir);
      git('commit', '--no-gpg-sign', '-qam', 'retain evidence');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      rmSync(dir, { recursive: true });
      expect(run()).toMatchObject({ verdict: 'keep', facts: { retained: true } });
    }, 30000);

    test('checks detached heads against open PR tips even when no branch is checked out', () => {
      const { run, git, dir } = setupAudit();
      git('-C', dir, 'switch', '--quiet', '--detach');
      const sha = git('rev-parse', 'HEAD');
      const open = (tip?: unknown) => ({
        OPEN: JSON.stringify([
          [{ number: 1, head: { ref: 'other', sha: tip }, base: { ref: 'main' } }],
        ]),
      });
      expect(run(open(sha))).toMatchObject({ verdict: 'keep', facts: { prState: 'open' } });
      expect(run(open('a'.repeat(40))).verdict).toBe('removable');
      expect(run(open([sha])).facts.prState).toBe('unknown');
      expect(run(open())).toMatchObject({ verdict: 'check', facts: { prState: 'unknown' } });
      expect(run({ FAIL: 'gh' }).verdict).toBe('check');
      expect(run({}, '--offline').verdict).toBe('check');
    }, 30000);

    test('requires valid delivery evidence across repeated PRs at the same tip', () => {
      const { run, git } = setupAudit();
      const row = {
        state: 'closed',
        head: { ref: 'topic', sha: git('rev-parse', 'HEAD') },
        base: { ref: 'main' },
        merged_at: null,
      };
      const merged = { ...row, merged_at: '2020-01-01T00:00:00Z' };
      const history = (...pages: unknown[]) => run({ CLOSED: JSON.stringify(pages) });
      expect(history([{ ...row, merged_at: 'not a date' }])).toMatchObject({
        verdict: 'check',
        facts: { prState: 'unknown' },
      });
      expect(history([{ ...row, merged_at: '2020-02-31T00:00:00Z' }]).facts.prState).toBe(
        'unknown',
      );
      expect(history([row], [merged]).facts.prState).toBe('merged');
      expect(history([merged], [row]).facts.prState).toBe('merged');
      expect(history([{ ...merged, base: { ref: 'other' } }]).facts.prState).toBe('none');
    }, 30000);

    test('requires an actual GitHub origin before querying live evidence', () => {
      const { run, git } = setupAudit();
      git('remote', 'set-url', 'origin', 'https://notgithub.com/example/chat.git');
      expect(run()).toMatchObject({
        verdict: 'check',
        facts: { prState: 'unknown', protected: null },
      });
      git('remote', 'set-url', 'origin', 'https://user@github.com/example/chat.git');
      expect(run().verdict).toBe('removable');
      git('remote', 'set-url', 'origin', 'ssh://git@github.com/example/chat.git');
      expect(run().verdict).toBe('removable');
      git('remote', 'set-url', 'origin', 'git@github.com:example/chat.git');
      expect(run().verdict).toBe('removable');
    }, 30000);

    test('isolates a failed date lookup from other commits in the batch', () => {
      const { run, root, git } = setupAudit();
      const second = join(root, 'zz second');
      git('worktree', 'add', '-q', '--detach', second);
      git('-C', second, 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'another tip');
      expect(run({ BAD_HEAD: git('-C', second, 'rev-parse', 'HEAD') }).verdict).toBe('removable');
      expect(run({ BAD_HEAD: git('rev-parse', 'HEAD') })).toMatchObject({
        verdict: 'check',
        facts: { idleDays: null },
      });
    }, 30000);

    test('batches commit dates but verifies each checkout and its index independently', () => {
      const { run, root, git } = setupAudit();
      git('worktree', 'add', '-q', '--detach', join(root, 'zz second'));
      const trace = join(root, 'commands');
      expect(run({ AUDIT_TRACE: trace }).verdict).toBe('removable');
      const commands = readFileSync(trace, 'utf8').trim().split('\n');
      expect(commands.filter((line) => line.startsWith('log '))).toHaveLength(1);
      expect(commands.filter((line) => line.startsWith('status '))).toHaveLength(2);
      expect(commands.filter((line) => line.endsWith(' --git-dir'))).toHaveLength(0);
    }, 30000);

    test('does not call a dangling registration symlink a missing directory', () => {
      const { run, root, dir } = setupAudit();
      renameSync(dir, join(root, 'moved'));
      symlinkSync(join(root, 'missing'), dir);
      expect(run()).toMatchObject({
        prunable: true,
        verdict: 'keep',
        facts: { missing: false },
      });
    }, 30000);

    test('audits real Git registration before accepting an unrelated clone at the same path', () => {
      const { run, root, dir, git } = setupAudit();
      renameSync(dir, join(root, 'moved'));
      git('clone', '--quiet', '--local', '--branch', 'topic', root, dir);
      utimesSync(join(dir, '.git/index'), 1577836800, 1577836800);
      const row = run();
      expect(row).toMatchObject({
        verdict: 'keep',
        facts: { dirty: null, unpushed: null, merged: null, idleDays: null },
      });
      expect(row.reasons).toContain('checkout identity unverified');
    }, 30000);

    test('audits real Git state independently of inherited checkout and index overrides', () => {
      const { run, root, dir } = setupAudit();
      writeFileSync(join(root, '.git/info/exclude'), '/bin/\n/linked task/\n');
      writeFileSync(join(dir, 'untracked'), 'draft');
      expect(
        run({
          GIT_DIR: join(root, '.git'),
          GIT_WORK_TREE: root,
          GIT_INDEX_FILE: join(root, '.git/index'),
        }),
      ).toMatchObject({ verdict: 'keep', facts: { dirty: 1 } });
    }, 30000);

    test('distinguishes use and incomplete inspections from a clean checkout', () => {
      const { run, dir } = setupAudit();
      expect(run().verdict).toBe('removable');
      expect(run({ WARN: 'lsof' })).toMatchObject({
        facts: { inUse: null },
        verdict: 'check',
      });
      expect(run({ WARN: 'lsof', OPEN_FILE: dir })).toMatchObject({
        facts: { inUse: true },
        verdict: 'keep',
      });
      const partial = run({ WARN: 'status' });
      expect(partial).toMatchObject({ verdict: 'check', facts: { dirty: null } });
      expect(partial.reasons).toContain('Git status unavailable');
      expect(run({ OPEN_FILE: join(dir, 'docs/project-coordination.md') })).toMatchObject({
        facts: { inUse: true },
        verdict: 'keep',
      });
      for (const [FAIL, field] of [
        ['rev-list', 'unpushed'],
        ['lsof', 'inUse'],
        ['merge-base', 'merged'],
        ['log', 'idleDays'],
        ['show', 'retained'],
      ] as const) {
        const row = run({ FAIL });
        expect(row.facts[field], FAIL).toBeNull();
        expect(row.verdict, FAIL).not.toBe('removable');
      }
      expect(run({ FAIL: 'gh' }).verdict).toBe('check');
      expect(run({}, '--offline').verdict).toBe('check');
    }, 30000);

    test('checks protection, live PRs, retained work and exact delivery', () => {
      const { run, dir, git } = setupAudit();
      expect(run({ BRANCHES: '[[{"name":"topic","protected":true}]]' }).verdict).toBe('keep');
      const pr = (head: string, base: string) => ({
        number: 42,
        head: { ref: head },
        base: { ref: base },
      });
      const active = run({ OPEN: JSON.stringify([[], [pr('topic', 'stack')]]) });
      expect(active.verdict).toBe('keep');
      expect(active.reviews[0].dependents).toEqual([42]);
      expect(run({ OPEN: JSON.stringify([[pr('other', 'topic')]]) }).verdict).toBe('keep');
      git('worktree', 'lock', dir);
      expect(run().verdict).toBe('keep');
      git('worktree', 'unlock', dir);
      mkdirSync(join(dir, '.artifacts'));
      writeFileSync(join(dir, '.artifacts', 'receipt'), 'retain');
      expect(run().verdict).toBe('check');
      writeFileSync(join(dir, 'change'), 'dirty');
      expect(run().verdict).toBe('keep');
      expect(run({ WARN: 'status' })).toMatchObject({ verdict: 'keep', facts: { dirty: 1 } });
      expect(run({ FAIL: 'status' })).toMatchObject({ verdict: 'check', facts: { dirty: null } });
      git('-C', dir, 'add', 'change');
      git('-C', dir, 'commit', '--no-gpg-sign', '-qm', 'topic');
      expect(run().facts.unpushed).toBe(1);
      const sha = git('-C', dir, 'rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/topic', sha);
      const closed = {
        ...pr('topic', 'main'),
        state: 'closed',
        head: { ref: 'topic', sha },
        merged_at: null,
      };
      const row = run({ CLOSED: JSON.stringify([[closed]]) });
      expect(row.facts.prState).toBe('closed');
      expect(row.reasons.join()).not.toContain('landed');
      const merged = { ...closed, merged_at: '2020-01-02T00:00:00Z' };
      expect(run({ CLOSED: JSON.stringify([[merged]]) }).facts.prState).toBe('merged');
      expect(
        run({
          CLOSED: JSON.stringify([[{ ...merged, head: { ref: 'topic', sha: 'a'.repeat(40) } }]]),
        }).verdict,
      ).toBe('keep');
      rmSync(dir, { recursive: true });
      expect(run({}, '--offline').verdict).toBe('prunable');
    }, 30000);
  },
);
