# Multi-session coordination: surface claims

Several agent sessions usually edit this repo at once, each in its own worktree. Worktrees stop
git operations from racing. They don't stop two sessions from rewriting the same file for different
reasons, or one session polishing a file another is about to delete. Git catches neither until the
work has already been done twice.

The claim, worktree, stash and PR rules are in [AGENTS.md](../AGENTS.md) →
**Working alongside other agents**. This page covers the one mechanism that runs by itself: the
surface-claim ledger.

## 1. The surface-claim ledger

`scripts/surface-claim-guard.mjs` is a Claude Code PreToolUse hook, wired in
`.claude/settings.json` for `Edit`, `Write` and `NotebookEdit`. On every edit it:

- records the edited file against the session's id in `.claude/claims.json` in the **primary
  checkout**, even when the edit happens in a worktree;
- maps `.worktrees/<name>/src/x.ts` and `src/x.ts` to the same surface, `src/x.ts`, because two
  sessions editing one file in different worktrees are still duplicating effort;
- forgets a session's claims after about two hours without an edit;
- warns, when another live session has claimed the same file, by naming that session, how long
  ago it claimed the file, and the worktree it's in.

The hook is advisory. It never blocks an edit and always exits 0, even on bad input. It doesn't
track `.claude/` or `node_modules/`. The ledger is gitignored and local to this machine.

**When it warns,** stop before you edit. Find the other session: its worktree name usually
carries the issue number, and `ListAgents` lists live Claude Code sessions. Then check that issue's
latest claim. If the work overlaps, coordinate on the issue rather than in a peer message, which can
be held or expire. If it doesn't overlap, carry on and say so in your progress file.

**What it can't see:** files changed through `Bash` (`sed -i`, `git apply`, `mv`) don't trigger it. Codex and Copilot sessions don't run Claude Code hooks, and a session that
only plans (no edits yet) has claimed nothing. An empty ledger means "no Claude Code edits in the
last two hours", not "nobody is working". Issue claims stay the source of truth.

**Where it came from:** the hook is a port of `OpenCoven/coven-cave`'s
`scripts/surface-claim-guard.mjs`, with the same file format and TTL (#780). Sessions rooted in
coven-cave already wrote this ledger whenever they edited a Chat worktree, because the hook files
an edit under the repository whose `.worktrees/` holds it. Keep the two copies compatible.

The hook waits up to one second for another Chat writer. If it cannot take the lock, it skips recording this edit and lets the edit proceed. A lock left behind for over five seconds can be reclaimed. Other tools that ignore the lock can still overwrite claims.

Tests: `node --test scripts/surface-claim-guard*.test.mjs`, run by the **Agent hooks** workflow.
