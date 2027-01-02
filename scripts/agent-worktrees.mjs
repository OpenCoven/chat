#!/usr/bin/env node
// Reports every worktree of this repo and whether it looks safe to remove.
//
// Several agent sessions share this checkout, each in its own worktree, and
// nothing removes a worktree when its work lands. This report is read-only: it
// removes nothing. It marks a worktree "removable" only when its work is
// merged, it has no uncommitted or unpushed changes, it
// isn't locked, no process is running inside it, and it has been idle for at
// least --idle-days days (default 3). Before removing one, check that
// docs/project-coordination.md doesn't retain it and that no peer session owns
// it (AGENTS.md -> Working alongside other agents).
//
// Run `git fetch origin` first: merge state is read from origin/main. Fetching
// only moves origin/* refs, so it can't disturb another session's work.
//
//   node scripts/agent-worktrees.mjs              # table, with PR state from GitHub
//   node scripts/agent-worktrees.mjs --json       # machine-readable
//   node scripts/agent-worktrees.mjs --offline    # skip GitHub; merge state from git only
//   node scripts/agent-worktrees.mjs --idle-days 7
//   node scripts/agent-worktrees.mjs --inventory  # include paths and branches outside the roster

import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Parses `git worktree list --porcelain` into one record per worktree. */
export function parseWorktreeList(porcelain) {
  const worktrees = [];
  const nul = porcelain.includes('\0');
  for (const block of porcelain.split(nul ? '\0\0' : /\n\s*\n/)) {
    const entry = { path: '', head: '', branch: null, locked: false, prunable: false };
    for (const line of block.split(nul ? '\0' : '\n')) {
      const [key, ...rest] = line.split(' ');
      const value = rest.join(' ');
      if (key === 'worktree') entry.path = value;
      else if (key === 'HEAD') entry.head = value;
      else if (key === 'branch') entry.branch = value.replace(/^refs\/heads\//, '');
      else if (key === 'locked') entry.locked = true;
      else if (key === 'prunable') entry.prunable = true;
    }
    if (entry.path) worktrees.push(entry);
  }
  return worktrees;
}

/** Parses lsof name fields, including working directories and open files. */
export function parseCwdList(lsofOutput) {
  return lsofOutput
    .split('\n')
    .filter((line) => line.startsWith('n'))
    .map((line) => line.slice(1));
}

/**
 * Decides what a worktree is, from facts gathered about it. Returns a verdict
 * and the reasons behind it. Only "removable" means safe to remove, and even
 * then only after the checks in the header comment.
 */
export function classifyWorktree(facts, { idleDays = 3 } = {}) {
  const reasons = [];
  if (facts.primary) return { verdict: 'primary', reasons: ['the primary checkout; never remove'] };
  if (facts.missing === null)
    return { verdict: 'keep', reasons: ['checkout path inspection unavailable'] };
  if (facts.missing) {
    if (facts.locked) return { verdict: 'keep', reasons: ['missing but locked'] };
    if (facts.retained !== false) {
      return {
        verdict: 'keep',
        reasons: [
          facts.retained
            ? 'missing but retained by coordination'
            : 'coordination record unavailable',
        ],
      };
    }
    if (facts.inUse !== false) {
      return {
        verdict: 'keep',
        reasons: [facts.inUse ? 'missing but still in use' : 'process inspection unavailable'],
      };
    }
    if (facts.headReferenced !== true) {
      return {
        verdict: 'keep',
        reasons: [
          facts.headReferenced === false
            ? 'no branch, tag or remote protects HEAD'
            : 'HEAD reachability unavailable',
        ],
      };
    }
    return { verdict: 'prunable', reasons: ['directory is gone; verify ownership before pruning'] };
  }
  if (facts.checkoutVerified === false) reasons.push('checkout identity unverified');
  if (facts.inUse === null) reasons.push('process inspection unavailable');
  if (facts.dirty === null) reasons.push('Git status unavailable');
  if (facts.unpushed === null) reasons.push('unpushed count unavailable');
  if (facts.merged === null) reasons.push('origin/main ancestry unavailable');
  if (facts.retained === null) reasons.push('coordination record unavailable');
  if (facts.artifacts === null) reasons.push('artifact inspection unavailable');
  if (facts.artifacts) reasons.push('review retained .artifacts evidence');
  if (facts.prState === 'unknown') reasons.push('verify live PR state');
  if (facts.protected === null) reasons.push('verify branch protection');
  if (facts.dependents === null) reasons.push('verify PR bases');
  if (facts.protected) reasons.push('protected branch');
  if (facts.dependents?.length) reasons.push(`base of PR #${facts.dependents.join(', #')}`);
  if (facts.prState === 'open') reasons.push('PR open');
  if (facts.inUse) reasons.push('a process has a working directory or file open here');
  if (facts.locked) reasons.push('locked');
  if (facts.dirty > 0) reasons.push(`${facts.dirty} uncommitted path(s)`);
  if (facts.unpushed > 0) reasons.push(`${facts.unpushed} commit(s) on no remote`);
  if (facts.retained) reasons.push('named in docs/project-coordination.md');
  if (!Number.isFinite(facts.idleDays)) reasons.push('last activity unavailable');
  else if (facts.idleDays < Math.max(3, idleDays))
    reasons.push(`active ${facts.idleDays.toFixed(1)} day(s) ago`);
  const landed = facts.merged || facts.prState === 'merged';
  const blocking =
    facts.checkoutVerified === false ||
    facts.inUse ||
    facts.locked ||
    facts.dirty > 0 ||
    facts.unpushed > 0 ||
    facts.protected ||
    facts.dependents?.length ||
    facts.prState === 'open';
  if (!landed) {
    reasons.push(facts.prState === 'closed' ? 'PR closed without merge' : 'delivery unverified');
    return { verdict: 'keep', reasons };
  }
  const verdict = blocking ? 'keep' : reasons.length ? 'check' : 'removable';
  reasons.unshift(facts.merged ? 'landed (head is in origin/main)' : 'landed (PR merged)');
  if (verdict === 'removable') reasons.push('clean and idle; verify ownership and consumers');
  return { verdict, reasons };
}

// GIT_OPTIONAL_LOCKS=0 stops `git status` from refreshing other worktrees'
// index files: the audit stays read-only and can't reset the idle clock it reads.
// A hook or parent Git invocation may have exported its own checkout and index.
// Resolve each worktree from its directory, including the one that starts the audit.
const READ_ONLY_GIT = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_IMPLICIT_WORK_TREE: undefined,
  GIT_PREFIX: undefined,
};

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: READ_ONLY_GIT,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

// Paths can end with spaces or newlines. Remove only Git's record terminator.
function gitRecord(cwd, args) {
  return git(cwd, args).replace(/\n$/, '');
}

function tryGit(cwd, args) {
  try {
    return gitRecord(cwd, args);
  } catch {
    return null;
  }
}

// Query the entire open graph once, including PRs targeting a topic branch.
function pages(repo, path, valid) {
  if (!repo) return null;
  try {
    const data = JSON.parse(
      execFileSync('gh', ['api', '--paginate', '--slurp', `repos/${repo}/${path}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 32 * 1024 * 1024,
      }),
    );
    if (!Array.isArray(data) || !data.length || !data.every(Array.isArray)) return null;
    const rows = data.flat();
    return rows.every(valid) ? rows : null;
  } catch {
    return null;
  }
}

function validTip(sha) {
  return typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha);
}

function validName(name) {
  return typeof name === 'string' && name.length > 0;
}

function validMergeTime(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  // Date.parse also accepts dates like February 31 by carrying into March.
  return new Date(value).toISOString().replace('.000Z', 'Z') === value;
}

function liveBranches(repo) {
  const pulls = pages(
    repo,
    'pulls?state=open&per_page=100',
    (p) => validName(p.head.ref) && validName(p.base.ref) && Number.isInteger(p.number),
  );
  const branches = pages(
    repo,
    'branches?per_page=100',
    (b) => validName(b.name) && typeof b.protected === 'boolean',
  );
  return (branch, detachedHead) => {
    if (!branch) {
      // Detached checkouts have no branch protections or dependent bases.
      // Only a complete tip list can exclude an open PR at this commit.
      const active = pulls?.some((p) => p.head.sha === detachedHead);
      const complete = pulls?.every((p) => validTip(p.head.sha));
      return { protected: false, dependents: [], open: active || (complete ? false : null) };
    }
    return {
      protected: branches ? branches.some((b) => b.name === branch && b.protected) : null,
      dependents: pulls?.filter((p) => p.base.ref === branch).map((p) => p.number) ?? null,
      open: pulls?.some((p) => p.head.ref === branch) ?? null,
    };
  };
}

function prStateFor(repo, branch, head, open) {
  if (!repo) return 'unknown';
  if (open === null) return 'unknown';
  if (open) return 'open';
  if (!branch) return 'none';

  const filter = encodeURIComponent(`${repo.split('/')[0]}:${branch}`);
  const closed = pages(
    repo,
    `pulls?head=${filter}&state=closed&per_page=100`,
    (p) =>
      p.state === 'closed' &&
      validName(p.head.ref) &&
      validTip(p.head.sha) &&
      validName(p.base.ref) &&
      validMergeTime(p.merged_at),
  );
  if (!closed) return 'unknown';
  // The same tip can have both a closed attempt and a later merge.
  const exact = closed.filter(
    (p) => p.head.ref === branch && p.head.sha === head && p.base.ref === 'main',
  );
  if (!exact.length) return 'none';
  return exact.some((p) => p.merged_at !== null) ? 'merged' : 'closed';
}

function inspectProcesses() {
  // An installed rehearsal may still be running from here with its cwd elsewhere.
  const result = spawnSync('lsof', ['-nP', '-F', 'n'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const paths = new Set(parseCwdList(result.stdout ?? '').filter((path) => path.startsWith('/')));
  const complete = result.status === 0 && !result.error && !result.stderr && paths.size > 0;
  return (checkout) => {
    // Incomplete output can prove use but cannot establish the absence of consumers.
    for (const path of paths) {
      if (path === checkout || path === `${checkout} (deleted)` || path.startsWith(`${checkout}/`))
        return true;
    }
    return complete ? false : null;
  };
}

function hasArtifacts(path) {
  try {
    const dir = join(path, '.artifacts');
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    return Boolean(entry && (!entry.isDirectory() || readdirSync(dir).length));
  } catch {
    return null;
  }
}

function dirtyPaths(path) {
  const result = spawnSync(
    'git',
    ['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none'],
    { cwd: path, env: READ_ONLY_GIT, encoding: 'utf8' },
  );
  if (result.error || result.status !== 0) return null;
  // Git can exit successfully after skipping an unreadable directory.
  // A warning invalidates a clean result but cannot erase observed changes.
  const count = result.stdout.split('\0').filter(Boolean).length;
  return count === 0 && result.stderr ? null : count;
}

function commitTimes(root, entries) {
  // Git's object store is shared. Use the roster IDs verified by each
  // checkout below, with bounded argument lists even on Windows.
  const heads = [
    ...new Set(
      entries
        .slice(1)
        .map((entry) => entry.head)
        .filter((head) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)),
    ),
  ];
  const times = new Map();
  function readBatch(batch) {
    const output = tryGit(root, [
      'log',
      '--no-walk=unsorted',
      '--no-show-signature',
      '--ignore-missing',
      '--format=%H %cI',
      ...batch,
      '--',
    ]);
    // Isolate unreadable objects. Never infer an activity date for a missing
    // object or a failed single-commit query.
    if (output === null) {
      if (batch.length > 1) {
        const middle = Math.floor(batch.length / 2);
        readBatch(batch.slice(0, middle));
        readBatch(batch.slice(middle));
      }
      return;
    }
    for (const line of output.split('\n')) {
      const [head, date] = line.split(' ');
      times.set(head, Date.parse(date));
    }
  }
  const batchSize = 128;
  for (let i = 0; i < heads.length; i += batchSize) {
    readBatch(heads.slice(i, i + batchSize));
  }
  return times;
}

function inspectCheckout({ path, head, branch }, common, root, now, committed) {
  // A moved worktree can leave a stale registration pointing at another clone.
  // Keep the variable admin path last; checkout paths can contain newlines.
  const identity = tryGit(path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
    '--show-toplevel',
    'HEAD',
    '--symbolic-full-name',
    'HEAD',
    '--absolute-git-dir',
  ]);
  const expected = [common, path, head, branch ? `refs/heads/${branch}` : 'HEAD', ''].join('\n');
  if (!identity?.startsWith(expected)) return { checkoutVerified: false };
  const admin = identity.slice(expected.length);
  if (join(dirname(admin)) !== join(common, 'worktrees')) return { checkoutVerified: false };

  let idleDays = null;
  try {
    if (admin && Number.isFinite(committed)) {
      const touched = statSync(join(admin, 'index')).mtimeMs;
      idleDays = Math.max(0, now - Math.max(touched, committed)) / DAY_MS;
    }
  } catch {
    /* Unknown activity must prevent retirement. */
  }
  const count = tryGit(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes']);
  const ancestor = spawnSync(
    'git',
    ['merge-base', '--is-ancestor', head, 'refs/remotes/origin/main'],
    { cwd: root, env: READ_ONLY_GIT, stdio: 'ignore' },
  ).status;
  return {
    checkoutVerified: true,
    idleDays,
    artifacts: hasArtifacts(path),
    dirty: dirtyPaths(path),
    unpushed: count && /^\d+$/.test(count) ? Number(count) : null,
    merged: ancestor === 0 ? true : ancestor === 1 ? false : null,
  };
}

/**
 * The names docs/project-coordination.md would use for a worktree: the
 * `.worktrees/<name>` path and a backticked `<name>` for worktrees under the
 * primary checkout, and the `~/...` path for any other. A bare folder name is
 * not enough: every external Codex checkout is called `chat`.
 */
export function coordinationNames(path, primaryPath, home = '') {
  const under = `${primaryPath}/.worktrees/`;
  if (path.startsWith(under)) {
    const name = path.slice(under.length);
    return [`.worktrees/${name}`, `\`${name}\``];
  }
  return home && path.startsWith(`${home}/`) ? [`~${path.slice(home.length)}`, path] : [path];
}

function missingRegistration(path) {
  // Git can mark an inaccessible checkout prunable. A dangling symlink is
  // still a directory entry and may point at an unmounted volume.
  try {
    return !lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return null;
  }
}

// Pruning removes the registration's HEAD and reflog. Check from the
// surviving repository, including when the missing checkout was detached.
function headReferenced(root, head) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) return null;
  const ref = tryGit(root, [
    'for-each-ref',
    `--contains=${head}`,
    '--count=1',
    '--format=%(refname)',
    'refs/heads/',
    'refs/tags/',
    'refs/remotes/',
  ]);
  return ref === null ? null : ref.length > 0;
}

function primaryCheckout(root, common, listed) {
  // The first record is always the primary. With --separate-git-dir Git may
  // list its metadata directory instead of its working directory.
  if (tryGit(root, ['rev-parse', '--absolute-git-dir']) === common) {
    return tryGit(root, ['rev-parse', '--show-toplevel']);
  }
  if (!listed || listed === common) return null;
  const identity = tryGit(listed, ['rev-parse', '--absolute-git-dir', '--show-toplevel']);
  return identity === `${common}\n${listed}` ? listed : null;
}

/** Gathers facts for every worktree and classifies each one. */
function audit({ root = process.cwd(), offline = false, idleDays = 3 } = {}) {
  const common = gitRecord(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const entries = parseWorktreeList(git(root, ['worktree', 'list', '--porcelain', '-z']));
  const primaryPath = primaryCheckout(root, common, entries[0]?.path);
  if (primaryPath && entries[0]) entries[0].path = primaryPath;
  const remote = tryGit(root, ['remote', 'get-url', 'origin']) ?? '';
  const repo =
    /^(?:https?:\/\/(?:[^\s/@?#\\]+@)?github\.com\/|(?:git@)?github\.com:|ssh:\/\/(?:git@)?github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
      remote,
    )?.[1] ?? '';
  const coordinationText = tryGit(root, [
    'show',
    'refs/remotes/origin/main:docs/project-coordination.md',
  ]);
  const inUse = inspectProcesses();
  const live = liveBranches(offline ? '' : repo);
  const times = commitTimes(root, entries);
  const now = Date.now();
  const rows = entries.map((worktree, index) => {
    const primary = index === 0;
    const missing = worktree.prunable && missingRegistration(worktree.path);
    const facts = {
      primary,
      missing,
      locked: worktree.locked,
      inUse: inUse(worktree.path),
      dirty: null,
      unpushed: null,
      merged: null,
      prState: 'unknown',
      idleDays: null,
      retained:
        coordinationText === null || !primaryPath
          ? null
          : coordinationNames(worktree.path, primaryPath, process.env.HOME).some((name) =>
              coordinationText.includes(name),
            ),
    };
    if (missing) facts.headReferenced = headReferenced(root, worktree.head);
    if (!primary && !missing && !worktree.prunable) {
      const branch = worktree.branch;
      const info = live(branch, worktree.head);
      Object.assign(
        facts,
        inspectCheckout(worktree, common, root, now, times.get(worktree.head)),
        info,
      );
      facts.prState = prStateFor(offline ? '' : repo, branch, worktree.head, info.open);
    }
    return { ...worktree, facts, ...classifyWorktree(facts, { idleDays }) };
  });
  return { rows, live, primaryPath };
}

export function auditWorktrees(options) {
  return audit(options).rows;
}

// Inspect only direct children. Never follow a candidate into another repository.
function retirementInventory(root, { live, rows, primaryPath }) {
  const parent = primaryPath && join(primaryPath, '.worktrees');
  const registered = new Set(rows.map((row) => join(row.path)));
  const unregistered = [];
  if (parent && lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const path = join(parent, entry.name);
      if (!entry.isDirectory() || registered.has(path)) continue;
      const marker = lstatSync(join(path, '.git'), { throwIfNoEntry: false });
      if (marker?.isDirectory() || marker?.isFile()) unregistered.push(path);
    }
  }
  const base = tryGit(root, ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']);
  const mergedBranches = [];
  if (base) {
    const refs = git(root, [
      'for-each-ref',
      `--merged=${base}`,
      '--format=%(refname:lstrip=2)%00%(objectname)%00%(worktreepath)%00',
      'refs/heads/',
    ]);
    // Worktree paths may contain newlines. Split only at NUL field boundaries.
    for (const record of refs.split('\0\n')) {
      if (!record) continue;
      const [branch, head, checkout] = record.split('\0');
      if (branch !== 'main' && !checkout) mergedBranches.push({ branch, head });
    }
  }
  const branchReviews = mergedBranches.map(({ branch }) => ({ branch, ...live(branch) }));
  return { base, unregistered: parent ? unregistered.sort() : null, mergedBranches, branchReviews };
}

function inventorySummary({ base, unregistered, mergedBranches, branchReviews }) {
  return [
    'Review only. Verify ownership, open PRs, evidence and live consumers before retirement.',
    ...(unregistered
      ? unregistered.map((path) => `Unregistered Git marker in ${JSON.stringify(path)}`)
      : ['Primary checkout unavailable. Unregistered path inspection skipped.']),
    base ? `Observed origin/main ${base}` : 'origin/main unavailable. Branch comparison skipped.',
    ...mergedBranches.map(({ branch, head }, i) => {
      const { open, protected: guarded, dependents } = branchReviews[i];
      const holds = [];
      if (open === null) holds.push('verify open PRs and bases');
      if (open) holds.push('PR open');
      if (guarded === null) holds.push('verify protection');
      if (guarded) holds.push('protected');
      if (dependents?.length) holds.push(`base of PR #${dependents.join(', #')}`);
      return [`Merged without checkout: ${branch} ${head}`, ...holds].join('; ');
    }),
  ].join('\n');
}

function table(rows) {
  const order = { removable: 0, check: 1, prunable: 2, keep: 3, primary: 4 };
  const sorted = [...rows].sort((a, b) => order[a.verdict] - order[b.verdict]);
  const lines = ['| Verdict | Worktree | Branch | PR | Why |', '| --- | --- | --- | --- | --- |'];
  for (const row of sorted) {
    const where = row.path.replace(process.env.HOME ?? '\0', '~');
    const why = row.reasons.filter(Boolean).join('; ');
    lines.push(
      `| ${row.verdict} | \`${where}\` | ${row.branch ?? '(detached)'} | ${row.facts.prState} | ${why} |`,
    );
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const idleAt = args.indexOf('--idle-days');
  const idleDays = idleAt >= 0 ? Number(args[idleAt + 1]) : 3;
  if (!Number.isFinite(idleDays)) throw new Error('--idle-days requires a number');
  const report = audit({ offline: args.includes('--offline'), idleDays });
  const { rows } = report;
  const inventory = args.includes('--inventory')
    ? retirementInventory(process.cwd(), report)
    : null;
  if (args.includes('--json')) {
    console.log(JSON.stringify(inventory ? { worktrees: rows, ...inventory } : rows, null, 2));
  } else {
    console.log(table(rows));
    if (inventory) console.log(inventorySummary(inventory));
    const count = (verdict) => rows.filter((row) => row.verdict === verdict).length;
    console.log(
      `\n${rows.length} worktrees: ${count('removable')} removable, ${count('check')} to check, ` +
        `${count('prunable')} prunable, ${count('keep')} kept. Nothing was removed.`,
    );
  }
}
