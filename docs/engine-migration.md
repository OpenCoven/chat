# Moving Chat off the Coven Code engine

**Status (2026-12-12):** groundwork for [#839](https://github.com/OpenCoven/chat/issues/839). This
page records what Chat depends on today, what has to keep working, and how each part would be
proven. Nothing in it switches a runtime or a default. Refresh the rollout state before you act on
it.

The parent rollout is [coven#1994](https://github.com/OpenCoven/coven/issues/1994): ship Coven's
own Rust TUI, move Chat and Cave off the Claurst-derived `coven-code` engine, then retire the
engine. Each cutover has its own release decision, owned by Val.

## Where the rollout stands

As of 2026-12-12, about 09:30 UTC:

| Milestone | State |
| --- | --- |
| [coven#1995](https://github.com/OpenCoven/coven/issues/1995) opt-in native TUI | Merged in [coven#2000](https://github.com/OpenCoven/coven/pull/2000) (`2390ae8c`), not checked here for a release. `coven tui --native` or `COVEN_NATIVE_TUI=1`. Interactive only, and it keeps the headless engine for Chat and Cave |
| [chat#839](https://github.com/OpenCoven/chat/issues/839) Chat migration | Open. This page |
| [coven-cave#6960](https://github.com/OpenCoven/coven-cave/issues/6960) Cave migration | Open, not started |
| [coven#1997](https://github.com/OpenCoven/coven/issues/1997) retire the engine | Open, waits on the two migrations above |

On the machine that wrote this page, `coven --version` printed
`coven v0.5.2 (engine coven-code 0.9.4, pinned 0.9.3)`. Chat v0.1.8 requires engine 0.9.4
(`ENGINE_VERSION` in `src-tauri/src/setup.rs:53`).

**No replacement for Chat's headless send path exists yet.** Chat runs every message as
`coven run <harness> --stream-json …`. The native TUI doesn't change that path. Chat
already supports two other harnesses, Codex and Claude Code, so "a supported replacement" could
mean either of them or a Coven-native headless runtime that doesn't exist yet. Choosing is the first
gate below.

## What Chat depends on

Line numbers are for `main` at `4bb6f764` plus this change.

### Setup and readiness

| Where | What the user sees today | What must survive | How to prove it |
| --- | --- | --- | --- |
| `src-tauri/src/setup.rs:53-75` (`ENGINE_VERSION`, `engine_archive_sha256`) | Setup installs engine 0.9.4 by version and digest | A clean install that never downloads or starts `coven-code` (coven#1994 acceptance) | Packaged clean install on each desktop, with a process trace showing no engine |
| `src-tauri/src/setup.rs:417` (`check`) and `src/lib/setup.ts:156` (`chatReachable`) | Chat stays on setup until an engine is installed and new enough | A working Chat with no engine installed | Setup check against an engine-free Coven, in `app:dev` and packaged |
| `src-tauri/src/coven_runtime.rs:1135-1180` (`engine_readiness`, `coven_runtime_status`), `src/coven/setup-step.tsx:16-19`, `src/lib/coven-runtime.ts:170` | A second gate, checked each time the chat loads: with no engine the chat stays disconnected and shows **Install the Coven engine** | The same readiness as setup. Changing only `setup.rs` would pass setup and leave the chat disconnected | `e2e/journeys/missing-engine.spec.ts`, rewritten for an engine-free Coven |
| `src-tauri/src/setup.rs:452-458` | The sign-in checks ask the engine (`auth status`, `codex status`) | Sign-in status that needs no engine | Setup walk with each sign-in already done |
| `src-tauri/src/setup.rs:211-301`, `src/onboarding/onboarding.tsx:369` | `COVEN_ENGINE_BIN` picks the engine, and setup explains an old one | Drop it, or say what replaces it | `setup.rs` override tests |
| `src-tauri/src/setup.rs:693` (`SignInChatgpt`) | **Sign in with ChatGPT** runs the engine's `codex login` | A ChatGPT sign-in path that needs no engine | Setup walk on a fresh profile |
| `src-tauri/src/chat_run_budget.rs:11` (`takes_budgets`), `src-tauri/src/coven_install.rs:312` | Coven counts as ready only when its `coven-code` adapter row declares run-budget v1 | Readiness that doesn't name the engine's adapter | Setup check against a Coven whose adapter list has no `coven-code` row |
| `src/onboarding/onboarding.tsx` (engine step), README → First-run setup | **Install the engine** and **Update the engine** | Steps that match whatever runtime replaces it | `e2e/journeys/` first-run journey and the native lane's setup rows |

**Hazard:** if Coven drops the `coven-code` adapter before Chat changes, every Chat opens on setup,
even for people who use only Codex or Claude Code.
`a_coven_that_lists_no_coven_code_adapter_counts_as_outdated` pins that. What setup offers next
depends on which Coven it found, read from `onboarding.tsx` (`CovenStep`) and `coven_install.rs`, not
run:

- Chat's own copy: **Update Coven** installs the version Chat pins (`COVEN_VERSION`, 0.5.2 today)
  without comparing versions, so it would *downgrade* an engine-free Coven and bring the engine back.
- Another copy that comes first: setup names its path and suggests `npm install -g @opencoven/cli`,
  which would install the same engine-free Coven again. That person is stuck.

So Chat has to accept an engine-free Coven before Coven ships one, and an older Chat on the same
computer can undo the retirement.

### Sending, streaming and Stop

| Where | What the user sees today | What must survive | How to prove it |
| --- | --- | --- | --- |
| `src-tauri/src/coven_runtime.rs:1031` (`run_arguments`) | Allowlist `coven-code`, `codex`, `claude`; every run gets `--permission full` | Fresh send, streamed output and full access on the replacement | Native lane send rows; `fresh_and_continued_turns_use_full_permission_for_every_chat_harness` |
| `src-tauri/src/coven_runtime.rs:2179` (`DEFAULT_CHAT_HARNESS`) | A send that names no harness starts on Coven Code. The webview never names Coven Code (`sendOptions` omits it) and the iPhone companion never names any (`src-tauri/src/companion/runtime.rs:214`) | Moving the default changes desktop and phone together, on purpose | `a_chat_that_names_no_harness_starts_on_coven_code` |
| `src/coven/preferences.ts:99` | **Settings › Model › Runs on** defaults to Coven Code | The new default, chosen by Val | `preferences.test.ts` default test |
| `src-tauri/src/coven_runtime.rs:676` (`runtime_command`), `:710` | Coven Code runs get Coven's managed engine home. Every Coven command Chat runs gets `COVEN_CODE_CLAUDE_BIN` | Whatever environment the replacement needs, from Finder launches too | `coven_code_runs_use_covens_managed_engine_home`; native lane engine-home row |
| `src-tauri/src/coven_runtime.rs:2670-2780` (`readable_report` and the failure helpers), `src/coven/events.ts:112-126,276` | Failure notices parse the engine's stderr and its `tool_start` events | Readable failures and tool rows from the replacement | Unit tests per format; a provider-failure native row |
| `scripts/native-acceptance/stop-recovery.mjs:44,67` | Stop is proven against a live `coven-code` child process | Stop on the replacement | Rewrite the row to find the replacement's process |

### Resuming existing chats

| Where | What the user sees today | What must survive | How to prove it |
| --- | --- | --- | --- |
| `src-tauri/src/coven_runtime.rs:2191` (`resumed_target`) | A chat keeps the harness and familiar it started on. A request for another is refused: "A resumed session must use its original harness." | Every existing Coven Code chat can still be read, and either keeps working or says clearly why not | `a_resumed_chat_keeps_its_harness_and_familiar` |
| `src-tauri/src/coven_runtime.rs:1040` | A session Coven reports on a harness Chat doesn't know is refused: "This harness is not supported in Chat. Use Coven Code, Codex or Claude." | A migrated chat whose session Coven reports on a new runtime can continue | `a_chat_recorded_on_a_harness_chat_does_not_know_cannot_continue` |
| `src/coven/preferences.ts:203-268` (`runOptions`, `sendOptions`, `canAttach`), `src/coven/chat-layout.tsx:906` | A chat with no recorded harness shows as Coven Code. A chat on an unknown harness shows its raw id under **Runs on**, sends no options and can't attach | Runs on, model and attach for the new runtime | `sends nothing for a chat on a runtime Chat does not know` |
| `src-tauri/src/chat_canonical.rs`, `chat_lifecycle.rs`, `chat_origin.rs` | One chat per familiar; archive, restore and delete | Unchanged: these don't depend on the harness | Existing unit tests and the tidying-up journey |
| `src-tauri/src/coven_runtime.rs:1756` (`transcripts_dir`) | Chat keeps its own transcript of each session | The visible history of every chat, after upgrade and rollback | Retained-conversation rows in the published-updater record |
| Coven's engine store (`~/.coven/code/sessions/<id>.json`) | Coven Code chats resume the engine's saved transcript, tool results included | Saved context and tool results (#839 acceptance) | Resume a pre-upgrade chat after restarting app and daemon, and check a tool result is used |
| `src-tauri/src/chat_legacy_history.rs:31` (`prepare`) | Once, for an old chat the engine has no saved session for, Chat carries recent visible messages into a new engine session and says so in a notice. Other old chats resume normally, without an allowance. `coven_runtime.rs:1679` accepts that carried-over history only on `coven-code` | A precedent for moving a chat between runtimes. It keeps text only, so tool results would be lost | Its unit tests; decide whether it is acceptable here (gate 3) |

### Engine-only features

`engine_only_capabilities_by_harness` pins this table:

| Harness | Attachments | Model rounds | Think longer | Speed |
| --- | --- | --- | --- | --- |
| Coven Code | yes (`--stream-json-input`) | yes, always sent, default 50 | yes | yes |
| Codex | refused | refused | refused | refused |
| Claude Code | refused | refused | yes | yes |

| Where | What the user sees today | What must survive | How to prove it |
| --- | --- | --- | --- |
| `src-tauri/src/chat_attachments.rs`, `coven_runtime.rs:1108` | Text and code files attach only on Coven Code; images and PDFs are refused | Attachments on the replacement, or a clear disclosure | Retained-attachments native script; attach journey |
| `src-tauri/src/chat_run_budget.rs:90` (`settle`), `coven_runtime.rs:2360-2560` | Finite model rounds with a settled receipt, **Continue saved work**, and the one unbudgeted retry for old chats | Budgets on the replacement, or a visible statement that there are none | Budget rows on the native lane; settle unit tests |
| `src/coven/chat-app.tsx:553,622`, `src/coven/settings-dialog.tsx:537` | The window checks model rounds before a send, and shows **Model rounds** in Settings, only for Coven Code | The same checks for whatever runtime takes budgets | `chat-app.test.tsx`, `settings-dialog.test.tsx` |
| `src/coven/settings-dialog.tsx` (`ENGINE_MODEL_GROUPS`) | Coven Code's GPT presets go through its Codex sign-in | Model presets for the replacement | `model-presets.spec.ts`, `model-engine-binding.spec.ts` |

### Permissions

Every run uses `--permission full` (`run_arguments`). Asking for permission is off
(`ASKING_ENABLED` in `src-tauri/src/chat_approvals.rs:149`, decided in #833; #573 tracks switching
it back on). Engines older than 0.9.1 dropped `--permission-mode` for keyless Claude Code, and the
native lane only covers the API-key path (`docs/agents/working-here.md`). The replacement needs the
same full access on both sign-in paths, with **Sign in with Claude** proven by hand.

### iPhone companion

The companion sends through the desktop host (`send_local`) with no harness, model or budget
(`src-tauri/src/companion/runtime.rs:209-220`), so a phone chat starts wherever the host default
says. The iOS app names no engine. Paired-phone evidence comes from a physical device and stays
separate from desktop evidence.

### Tests and lanes that name the engine

`e2e/fixtures/runtime.ts:624` (sessions default to `coven-code`),
`e2e/journeys/missing-engine.spec.ts`, `e2e/design-review/capture.review.ts`,
`e2e/model-engine-binding.spec.ts`, `e2e/model-presets.spec.ts`, `e2e/chat-lifecycle.spec.ts`,
`e2e/journeys/settings-mid-project.spec.ts`, `e2e/app.tauri-mock.spec.ts`,
`scripts/native-acceptance/{run,stop-recovery,engine-home-row,installer-pin,retained-attachments,model-row,approval,fixture}.mjs`,
`scripts/agent-doctor.mjs` (engine pin and releases), `scripts/coven-scratch-homes.mjs`,
`scripts/packaged-acceptance/{run,model-fixture}.mjs` (the fixture points the engine at a local
Anthropic-compatible endpoint) and `.github/workflows/packaged-acceptance.yml`. Each needs a
replacement-runtime variant before cutover, and the engine variant has to keep running until the
rollback window closes.

## Evidence matrix

Each cell needs a result on the exact tuple below. "Lane" means it can be automated; "hand"
needs a person.

| Journey (#839 acceptance) | Desktop fresh install | Desktop upgrade | Desktop rollback | Paired iPhone |
| --- | --- | --- | --- | --- |
| Fresh send and streamed output | lane | lane | lane | hand |
| Stop | lane | lane | lane | hand |
| Resume an existing chat after restarting app and daemon | n/a | lane | lane | hand |
| Saved context and tool results used on resume | n/a | lane | lane | hand |
| Full access, and Sign in with Claude | lane (API key), hand (Claude) | same | same | hand |
| Attachments | lane | lane | lane | n/a (phone sends none) |
| Model-round budget and Continue saved work | lane | lane | lane | n/a |
| A chat that can't migrate says so and keeps its history | n/a | lane | lane | hand |
| Recovery evidence kept (transcripts, failure reports) | lane | lane | lane | n/a |
| No `coven-code` download or process | process trace | process trace | expected to start it | n/a |

## The tuple to record

For every result: Chat version and commit, the packaged installer's file name and SHA-256, Coven
CLI version and commit, the runtime and its version (and the engine version, while one exists),
the harness id Coven reports for the session, OS and architecture, the sign-in path (API key,
Sign in with Claude or ChatGPT), the iPhone app build and iOS version for phone rows, and the
rollback pair (from and to installers).

## Gates that need Val, in order

1. **Choose the replacement for Chat's send path.** Codex, Claude Code, or a Coven-native headless
   runtime that Coven would have to ship. coven#1995's TUI is interactive only.
2. **Choose the new default** for **Runs on**, on desktop and phone together (they share
   `DEFAULT_CHAT_HARNESS`).
3. **Decide what happens to existing Coven Code chats.** Options: keep them on the engine until
   retirement, carry them into a new session the way `chat_legacy_history.rs` does (text only:
   tool results are lost, which #839's acceptance doesn't allow as written), or have Coven move the
   saved session itself, which needs a Coven contract.
4. **Decide what replaces the engine-only features:** attachments, model-round budgets with
   receipts, and the ChatGPT sign-in that runs through the engine.
5. **Name the client and runtime tuple and the rollback pair** for the first desktop continuity
   check (owner comment on #839, 2026-12-11).
6. **Approve the cutover release**, then separately the engine retirement (coven#1997).

## Characterization tests added with this page

These pin today's behavior so the migration changes each one on purpose. They don't need a real
engine.

- `coven_runtime.rs`: `a_chat_that_names_no_harness_starts_on_coven_code`,
  `a_resumed_chat_keeps_its_harness_and_familiar`,
  `a_chat_recorded_on_a_harness_chat_does_not_know_cannot_continue`,
  `engine_only_capabilities_by_harness`. The harness choice moved into `new_chat_harness` and
  `resumed_target` so it can be tested without a CLI; behavior is unchanged. They test those
  functions, not that each sender calls them, so a change at a call site needs its own test.
- `chat_run_budget.rs`: `a_coven_that_lists_no_coven_code_adapter_counts_as_outdated`.
- `src/coven/preferences.test.ts`: `sends nothing for a chat on a runtime Chat does not know`.

Already covered elsewhere, and not repeated: the managed engine environment
(`coven_code_runs_use_covens_managed_engine_home`), full access for every harness, the budget
adapter check (`capability_is_declared_instead_of_inferred_from_version`), Coven Code sent as an
absent harness (`preferences.test.ts`), and setup requiring the engine (`src/lib/setup.test.ts`).
