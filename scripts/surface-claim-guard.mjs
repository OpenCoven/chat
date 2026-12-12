#!/usr/bin/env node

/**
 * surface-claim-guard.mjs — PreToolUse hook that operationalizes the
 * surface-claim coordination protocol (docs/multi-session-coordination.md §1).
 *
 * Adapted from OpenCoven/coven-cave (#780). Cave-rooted
 * sessions already wrote Chat's ledger when they edited a Chat worktree, so the
 * two copies must keep the same file format and the same 2h TTL. The incident
 * ids below (cave-ahc91, the /api/theme race) refer to coven-cave history.
 *
 * The protocol says sessions *should* record what surfaces they're touching in
 * `.claude/claims.json` and check for collisions before editing — but nothing
 * enforced it, so in practice nobody did (a 12-day-stale claim and clobbered
 * edits across 7 concurrent sessions is what prompted this). This hook makes the
 * protocol automatic and zero-discipline:
 *
 *   • On every Edit/Write/NotebookEdit to the SHARED primary checkout, it
 *     records this session's claim on the target file (keyed by session id).
 *   • If another live (non-expired) session already claimed that same file, it
 *     surfaces a collision warning to the user AND the model — so the second
 *     session can coordinate or move to a worktree instead of silently
 *     clobbering the first session's work.
 *
 * It is ADVISORY ONLY. It never blocks or fails a tool: on any error, or for any
 * path it doesn't care about, it exits 0 silently.
 *
 * Edits inside `.worktrees/` are CANONICALISED, not skipped (cave-ahc91). They
 * used to be skipped on the reasoning that worktrees are isolated and diverge
 * visibly at PR/merge time — but the convention mandates a worktree per
 * concurrent session, so that made every session this hook exists to coordinate
 * invisible to it, and PR/merge only catches conflicting edits, never duplicated
 * work. A file is one surface no matter which worktree it is edited from, and
 * the ledger lives in the primary checkout so every session shares one view.
 *
 * Hook wiring lives in .claude/settings.json (PreToolUse, matcher
 * Edit|Write|NotebookEdit). claims.json stays gitignored — never committed.
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/** Claims older than this (no edit activity) are treated as dead and pruned. */
const TTL_MS = 2 * 60 * 60 * 1000; // 2 hours — matches the protocol doc.
/** Cap stored surfaces per session so the file can't grow without bound. */
const MAX_SURFACES = 60;

/** Read all of stdin. Returns "" if nothing arrives promptly. */
function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** Exit 0 silently — the only non-warning exit path. NEVER throw past here. */
function done(output) {
  if (output) process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

function shortId(id) {
  return typeof id === 'string' && id.length > 8 ? id.slice(0, 8) : id || 'unknown';
}

function relAge(ms, now) {
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs}h ago`;
}

/**
 * The checkout a path sits in and the primary checkout that owns it, read from
 * `.git` (a directory in the primary checkout, a `gitdir:` file in a worktree)
 * so a worktree counts wherever it was created. Null outside a repository.
 */
function checkoutOf(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    const found = statSync(dotGit, { throwIfNoEntry: false });
    if (found?.isDirectory()) return { root: dir, primary: dir };
    if (found?.isFile()) {
      const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
      const worktree = gitdir && /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(gitdir.trim());
      return { root: dir, primary: worktree ? path.resolve(dir, worktree[1]) : dir };
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** Holds the ledger while `work` reads and rewrites it; waits at most ~1 s. */
function withLedgerLock(claimsDir, work) {
  const lock = path.join(claimsDir, '.claims.lock');
  const deadline = Date.now() + 1000;
  let held = false;
  try {
    mkdirSync(claimsDir, { recursive: true });
    while (!held && Date.now() < deadline) {
      try {
        mkdirSync(lock);
        held = true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // A hook killed mid-write leaves its lock behind; take it after 5 s.
        const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 5000) rmdirSync(lock);
        else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } catch {
    return undefined;
  }
  // Never overwrite a concurrent update if the wait expired. Editing still proceeds.
  if (!held) return undefined;
  try {
    return work();
  } finally {
    rmdirSync(lock);
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    return done(); // No/garbled payload → nothing to do.
  }
  if (!input || typeof input !== 'object') return done();

  const sessionId = typeof input.session_id === 'string' ? input.session_id : 'unknown';
  const toolInput =
    input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const rawTarget =
    (typeof toolInput.file_path === 'string' && toolInput.file_path) ||
    (typeof toolInput.notebook_path === 'string' && toolInput.notebook_path) ||
    '';
  if (!rawTarget) return done();

  const projectRoot =
    process.env.CLAUDE_PROJECT_DIR || (typeof input.cwd === 'string' ? input.cwd : process.cwd());
  const absTarget = path.resolve(projectRoot, rawTarget);

  // Worktree edits are canonicalised, not skipped (cave-ahc91).
  //
  // This used to `return done()` on any path containing `.worktrees`, on the
  // reasoning that worktrees are already isolated and divergence surfaces at
  // PR/merge time. But CLAUDE.md mandates a worktree per concurrent session, so
  // that skip made every session the guard exists to coordinate invisible to it:
  // observed 2026-08-09 with 5 live sessions and 14 worktrees, claims.json held
  // one session, three days stale. And PR/merge only catches CONFLICTING edits —
  // it never surfaces duplicated work, which is the costlier failure.
  //
  // Isolation protects the filesystem, not the reasoning. Two sessions editing
  // the same file in different worktrees are still duplicating effort, so both
  // map to one canonical surface: the path relative to the repository, with any
  // `.worktrees/<unit>/` prefix stripped.
  const segments = absTarget.split(path.sep);
  const wtIndex = segments.indexOf('.worktrees');
  const inWorktree = wtIndex !== -1 && segments.length > wtIndex + 2;
  const target = checkoutOf(path.dirname(absTarget));
  // Same repository, whichever checkout either side is in. Anything else falls
  // back to the path itself, which is how Cave sessions reach Chat's ledger.
  const shared = target !== null && target.primary === checkoutOf(projectRoot)?.primary;
  // A nested repository can itself live under another project's .worktrees.
  // Only use the directory convention when Git cannot identify a shared root.
  const usePath = inWorktree && !shared;
  const worktreeUnit = usePath
    ? segments[wtIndex + 1]
    : shared && target.root !== target.primary
      ? path.basename(target.root)
      : null;
  const relPath = usePath
    ? segments.slice(wtIndex + 2).join(path.sep)
    : path.relative(shared ? target.root : projectRoot, absTarget);

  // The ledger must live in ONE place or it cannot correlate anything. Deriving
  // it from projectRoot would give a worktree-rooted session its own
  // .claude/claims.json inside the worktree, so no session would ever see
  // another's claims — the same inertness by a different route.
  const repoRoot = usePath
    ? segments.slice(0, wtIndex).join(path.sep)
    : shared
      ? target.primary
      : projectRoot;
  // Outside the project, or coordination plumbing itself — don't track.
  if (
    !relPath ||
    relPath.startsWith('..') ||
    relPath.startsWith(`.claude${path.sep}`) ||
    relPath.startsWith(`node_modules${path.sep}`)
  ) {
    return done();
  }
  const surface = relPath.split(path.sep).join('/');

  const claimsDir = path.join(repoRoot, '.claude');
  const claimsPath = path.join(claimsDir, 'claims.json');
  return done(
    withLedgerLock(claimsDir, () =>
      claim({ sessionId, surface, worktreeUnit, claimsDir, claimsPath }),
    ),
  );
}

/** Records the claim; returns the hook's warning when another session holds it. */
function claim({ sessionId, surface, worktreeUnit, claimsDir, claimsPath }) {
  const now = Date.now();

  // ── Load + prune ────────────────────────────────────────────────────────────
  let claims = {};
  if (existsSync(claimsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(claimsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) claims = parsed;
    } catch {
      claims = {}; // Corrupt file — start fresh rather than break the edit.
    }
  }

  const isMeta = (k) => k.startsWith('_');
  const liveAt = (entry) => {
    const t = Date.parse(entry?.updated || entry?.started || '');
    return Number.isFinite(t) ? t : 0;
  };
  for (const key of Object.keys(claims)) {
    if (isMeta(key)) continue;
    if (now - liveAt(claims[key]) > TTL_MS) delete claims[key];
  }

  // ── Collision check (other live sessions claiming this exact surface) ─────────
  const collisions = [];
  for (const [key, entry] of Object.entries(claims)) {
    if (isMeta(key) || key === sessionId) continue;
    const surfaces = Array.isArray(entry?.surfaces) ? entry.surfaces : [];
    if (surfaces.includes(surface)) {
      // `files` says when and where this file was edited. Cave's copy doesn't
      // write it, so its entries fall back to the session's last edit.
      const file = entry.files?.[surface];
      const at = Date.parse(file?.at ?? '');
      if (Number.isFinite(at) && now - at > TTL_MS) continue;
      const worktree = file ? file.worktree : entry.worktree;
      collisions.push({
        session: shortId(key),
        age: relAge(Number.isFinite(at) ? at : liveAt(entry), now),
        intent: entry?.intent,
        worktree: typeof worktree === 'string' ? worktree : null,
      });
    }
  }

  // ── Record / refresh this session's claim ─────────────────────────────────────
  const mine =
    claims[sessionId] && typeof claims[sessionId] === 'object' ? claims[sessionId] : null;
  const surfaces = mine && Array.isArray(mine.surfaces) ? mine.surfaces : [];
  const kept = [...surfaces.filter((item) => item !== surface), surface].slice(-MAX_SURFACES);
  const files = Object.fromEntries(
    Object.entries(mine?.files ?? {}).filter(([name]) => kept.includes(name)),
  );
  files[surface] = {
    at: new Date(now).toISOString(),
    ...(worktreeUnit ? { worktree: worktreeUnit } : {}),
  };
  claims[sessionId] = {
    started: mine?.started || new Date(now).toISOString(),
    updated: new Date(now).toISOString(),
    surfaces: kept,
    files,
    ...(worktreeUnit ? { worktree: worktreeUnit } : {}),
    ...(mine?.intent ? { intent: mine.intent } : {}),
  };
  claims._protocol =
    'Surface-claim coordination (docs/multi-session-coordination.md §1), auto-maintained by scripts/surface-claim-guard.mjs. Gitignored — never committed. Entries expire after ~2h of inactivity.';
  claims._updated = new Date(now).toISOString();

  // Atomic write with a unique tmp name (concurrent writers must not collide on a
  // fixed tmp path — see the /api/theme write-race incident). Best-effort: any
  // failure is swallowed so a write hiccup never blocks the edit.
  try {
    if (!existsSync(claimsDir)) mkdirSync(claimsDir, { recursive: true });
    const tmp = path.join(
      claimsDir,
      `.claims.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
    );
    writeFileSync(tmp, JSON.stringify(claims, null, 2));
    renameSync(tmp, claimsPath);
  } catch {
    /* best effort — never break the edit over a claims write */
  }

  if (collisions.length === 0) return undefined; // Silent in the common case.

  const lines = collisions.map(
    (c) =>
      `  • session ${c.session} claimed it ${c.age}` +
      `${c.worktree ? ` in worktree ${c.worktree}` : ' on the primary checkout'}` +
      `${c.intent ? ` (intent: ${c.intent})` : ''}`,
  );
  const msg =
    `⚠️ Multi-session collision on \`${surface}\`:\n${lines.join('\n')}\n` +
    `Another Claude session may be editing this file. Surfaces are canonical, so this ` +
    `collides even across separate worktrees — being isolated on disk does not stop two ` +
    `sessions duplicating the same reasoning. Before continuing, confirm you won't clobber ` +
    `or duplicate its work; coordinate on the issue.`;

  return {
    systemMessage: msg,
    hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg },
  };
}

try {
  main();
} catch {
  done(); // Absolute backstop: never fail the tool.
}
