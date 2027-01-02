# CLAUDE.md: OpenCoven Chat

Tauri desktop app (React 19 + Vite frontend, Rust backend) that talks to the
user's locally installed **Coven CLI**. `README.md` is the product-behavior
contract; read it before changing user-visible behavior. This file is the map.
Start at `AGENTS.md`: it is the entry point for every agent, says where current
work lives, sets the rules for working next to other sessions, and covers the
chat transport's failure mode and the write-root check.

## You are probably in the right repo: verify before wandering

`~/Documents/GitHub/OpenCoven/` holds ~80 sibling checkouts with overlapping
vocabulary (*familiar*, *coven*, *chat*). Agents have burned entire sessions
grepping the wrong one. Disambiguate by product, not by name:

| Checkout | What it is | Not this repo's concern |
| --- | --- | --- |
| **`chat`** (here) | The **OpenCoven Chat** desktop app. Tauri shell, one canonical chat per familiar. | (none) |
| `coven-cave` | **Cave**, a separate desktop control room. | Chat has no Cave import; Cave history never appears in Chat. |
| `coven-agents` | Next.js SaaS control plane (accounts, billing, Daytona runs). | Not a desktop app at all. |
| `coven` | The Coven CLI/engine this app shells out to. | Owns sessions; Chat only maps them. |

**Fast check:** grep a string you can see in the running UI.
`grep -rn "<visible string>" src/ src-tauri/src/`. The Chat UI's strings live
in `src/coven/` and `src-tauri/src/`. If a string is absent here, it belongs to
a sibling checkout. Confirm before assuming, and do not assume the reverse
(shared words like "Select a familiar" appear in several repos).

## Where things are

```
src/coven/          The live chat UI. chat-app.tsx (state) + chat-layout.tsx (render).
src/coven/sidebar/  The familiar sidebar, one file per part, and its sidebar.css.
src/design/         familiars-ui + familiars-shell.css — the .fr-* design system.
src/onboarding/     First-run setup, shown until Coven is ready (see below).
src/ui/             Composer, attachment chips (vendored OpenCoven/ui).
src/vendor/         Vendored noVNC for the remote screen viewer.
src/lib/            coven-runtime.ts is the chat's bridge to the CLI. setup.ts,
                    companion.ts, companion-runs.ts and screen-relay.ts wrap the
                    other host commands. lib/sdk/ is the Cave SDK boundary:
                    unmounted, but run by the protected conformance producer by
                    file name. Do not delete or rename it.
src-tauri/src/      Rust backend. Most user-facing error strings start here; some
                    start in TypeScript, such as src/coven/attachments.ts.
src-tauri/src/companion/   Opt-in, LAN-only listener for the iPhone companion.
apps/ios/ChatCompanion/    The native iPhone companion app. See docs/iphone-companion.md.
docs/               Conformance, release, platform notes.
```

Backend modules worth knowing before touching chat behavior:

- `chat_canonical.rs`: each familiar maps to exactly one current chat ("head").
  Guards reads and lifecycle changes.
- `chat_lifecycle.rs`: archive, restore, and delete, with permanent tombstones.
- `chat_origin.rs`: only app-owned history may become a familiar's head.
- `coven_runtime.rs`: spawns the CLI, streams run events, enforces send rules.

`src/main.tsx` mounts `src/coven/chat-app.tsx` at `/`, inside
`src/onboarding/onboarding.tsx`. That is first-run setup: it runs the read-only
`setup_check` (`src-tauri/src/setup.rs`) and shows the chat once Coven is ready.
The former demo shell, the Cave-connected app, and the IndexedDB chat store were
removed; `?demo=` is gone. If a file is not reachable from `main.tsx`, the
user cannot see it.

## Commands

```bash
corepack pnpm install:clean      # frozen lockfile
corepack pnpm app:dev            # THE desktop app — needed for any runtime work
corepack pnpm dev                # browser only: renders UI, cannot reach the CLI
corepack pnpm typecheck
corepack pnpm exec vitest run <file>   # single file; plain `test` runs the heavy suite too
corepack pnpm exec vitest run --config vitest.heavy.config.ts <file>   # a heavy file (phase1-*)
corepack pnpm lint               # biome; `format` to write
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings
```

`pnpm dev` cannot execute commands or reach a daemon. Anything about runs,
sessions, or attachments must be verified in `app:dev`.

The cargo lines need rustup's cargo, which reads `rust-toolchain.toml` (1.95.0);
a Homebrew `cargo` earlier on PATH ignores it. Check `cargo --version`. Local
failures that aren't yours (PowerShell, the exact Node, a taken port 4173) are
listed in `docs/agents/working-here.md` → **Local checks that fail without your
change**.

## Conventions that bite

- **User-facing strings carry no internal jargon.** "Canonical head", "origin",
  and "tombstone" are precise in code and in `README.md`; they must not reach the
  window. A message the reader cannot act on is a bug: say what changed and
  name the control that fixes it.
- **Empty states must agree with the heading.** Copy is chosen by
  `emptyThreadText(connected, familiarName, anyFamiliars)` in `chat-layout.tsx`,
  and the empty state does not render while this familiar has a run (`runHere`).
  It used to stack "Select a familiar" under "Chat with Astra" on top of a live
  run indicator.
- **Rust error strings are asserted in tests** (`coven_runtime.rs` tests match
  on substrings). Change the message and the assertion together.
- **No simulation.** The UI shows real runtime results; unavailable
  capabilities are disclosed, never faked with sample data or timed replies.
- **Conversation content never touches browser storage** (see `SECURITY.md`).
  Drafts are per-familiar and in-memory only.
- **Worktrees:** `git fetch origin`, then
  `git worktree add -b <type>/<issue>-<slug> .worktrees/<issue>-<slug> origin/main`.
  Several are live and some are `locked`. Run `git worktree list` before any
  branch surgery. Never work in the primary checkout, never touch another
  session's worktree, branch, PR or stash entry: `AGENTS.md` → **Working
  alongside other agents** has the full rules.
- **Commits must be signed**; `main` rejects unsigned ones. Sign and check
  them with the commands in `docs/agents/working-here.md` → **Commit
  signing**: with an SSH key, a plain `git log --show-signature` prints "No
  signature" even for a signed commit.
