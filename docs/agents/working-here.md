# Working here: what earlier sessions learned

Practical knowledge that cost earlier sessions time to find. Each entry says what happens, why it
matters, and what to do. Read `AGENTS.md` first; this page assumes it. When you learn something
every agent here needs, add it with the date you verified it. When an entry stops being true, fix
or delete it in the same PR as the change that made it false.

## Preflight

Run `pnpm agent:doctor --pr NUMBER` before delivery. Follow the linked issue comment when it supersedes the dated State block. [Command and receipt guide](preflight.md)

## GitHub

### Use REST, not GraphQL (verified 2026-11-12)

Every session shares one GitHub account, and so one GraphQL quota. `gh issue create`,
`gh pr create` and `gh pr view` go through GraphQL and fail with "API rate limit already exceeded"
when other sessions are busy. The REST endpoints keep working:

```bash
gh api repos/OpenCoven/chat/issues -f title='...' -F body=@body.md
gh api repos/OpenCoven/chat/pulls -f title='...' -f head=<branch> -f base=main -F body=@body.md
gh api repos/OpenCoven/chat/issues/<n>/labels -f 'labels[]=ci:full'
gh api -X DELETE repos/OpenCoven/chat/issues/<n>/labels/agent-ready
gh api repos/OpenCoven/chat/issues/<n> --jq .body > body.md   # then edit the State block
gh api -X PATCH repos/OpenCoven/chat/issues/<n> -F body=@body.md
gh api repos/OpenCoven/chat/issues/<n>/comments -F body=@comment.md
gh api -X PUT repos/OpenCoven/chat/pulls/<n>/merge -f sha=<expected head> -f merge_method=merge
```

Fetch the body right before you patch it, so you don't overwrite an edit made in between. Marking
a draft PR ready has no REST endpoint. Check
`gh api rate_limit --jq .resources.graphql.remaining` before `gh pr ready`.

### Every session is the same GitHub user

Sessions and Val all push, comment and merge as one account, so an issue's author or a PR's
`merged_by` can't tell you who did something. Say a merge "landed under the shared account"
rather than guessing who did it. Pass the expected head `sha` when merging so a concurrent push
can't slip in. To find out who is working on what, read the claim comments on issues and ask
peer sessions directly, not GitHub's attribution.

### Write GitHub prose as one line per paragraph

GitHub renders a newline inside a paragraph in comments and bodies as a line break. Before posting
a body you copied from a wrapped Markdown file, join each paragraph onto one line. Keep lists,
tables and code blocks as they are.

## CI

### A green PR may not have run the Rust or Windows checks (verified 2026-11-12)

On a pull request, `ci.yml` runs `Rust`, `Phase 1 real-authority conformance`,
`Windows supervisor behavior`, `Packaged acceptance (Windows)` and
`Windows profile residual cleanup` only when the PR carries the `ci:full` label. The macOS leg of `Unix producer supervisor` follows the same rule. Without the
label those jobs report `skipped`, branch protection accepts `skipped`, and the PR shows green
with that code never built.

- Add `ci:full` to any PR that touches `src-tauri/`, the supervisors, or Windows paths, before you
  call it green. The **ci:full when needed** check (`.github/workflows/ci-full-label.yml`) fails
  on a PR that changes those paths, or any file the conformance lock governs, without the label,
  and lists them. `scripts/ci-full-check.mjs` holds the rules.
- Read `skipped` on `Rust` as "not tested".
- The **iPhone companion** workflow (`ios.yml`) has the same gap. On a pull request it runs the
  simulator UI flow (`CompanionFlowTests`) only under `ci:full`, and otherwise only the native unit
  tests, still green. For a change to the companion alone, dispatch it on your branch instead of
  starting every Rust and Windows job:
  `gh api -X POST repos/OpenCoven/chat/actions/workflows/ios.yml/dispatches -f ref=<branch> -f 'inputs[ui_flow]=true' -f 'inputs[testflight]=none'`.
  It shares a concurrency group with the PR's run, so dispatch after that run finishes.
- Adding the label starts a new run (`labeled` is a trigger) and cancels the one in progress.
  Check-run lists keep entries from the cancelled run, so read the newest run's jobs.

### Known flaky rows and jobs

When one of these fails, tally that row across recent runs before debugging it, rerun only the
failed job, and record the flake (run link and attempt number) in the PR instead of hiding it:

```bash
gh api -X POST repos/OpenCoven/chat/actions/runs/<run-id>/rerun-failed-jobs
```

| What fails | Symptom | Seen |
| --- | --- | --- |
| Native acceptance row 515 (Open hands the address to the browser) | Firefox shows no window for a plain `http://` address; or, on Windows, the next link's review never opens within 10 s | About 1 in 13 runs, Linux and Windows, 2026-11-10 to 11-11 |
| Native acceptance row 567 (link review while streaming) | "Timed out waiting for the held-stream review to appear" | Linux, 2026-11-10 to 11-11. #588 fixes the lane's cause (it pressed a link below the visible area) |
| Native Windows storage audit row 504-8 | `ENOENT` statting a disappearing `Preferences<UUID>.tmp` file after quitting; the collector stops before privacy assertions | Published v0.1.2, run [43564207450](https://github.com/OpenCoven/chat/actions/runs/43564207450), attempt 1. A Windows-only retry observed all 19 rows. The first failure is retained; [#625](https://github.com/OpenCoven/chat/issues/625) tracks a stable snapshot without weakening checks. |
| iPhone companion: pairing, in either UI test | The chat never opens after Connect: `XCTAssertTrue` on `familiar-picker` (20 s) at `CompanionFlowTests.swift:27` or `:110`; once, "Pairing did not survive relaunch". The app logs nothing about the connection | 7 first failures in the ledger, 2026-11-11 to 11-29, the last on main at `df0a9207` ([46223709817](https://github.com/OpenCoven/chat/actions/runs/46223709817) attempt 1). Runner networking (#414) is the likely cause, but that's unproven. The [companion ledger](https://github.com/OpenCoven/chat/issues/665#issuecomment-7257940625) covers failed job attempts from 2026-11-10 through 11-29. Pairing failed first again in [46435857429, attempt 1](https://github.com/OpenCoven/chat/actions/runs/46435857429/attempts/1) and after ModelTests in [47521286059, attempt 1](https://github.com/OpenCoven/chat/actions/runs/47521286059/attempts/1) |
| iPhone companion UI test `testPairSendStreamStopAndForget`, after Send | Fails at varying steps: the stop button, the fixture reply, Allow, "Created fixture.txt." or the Permission Log | 11 times, 2026-11-11 to 11-16. The latest first failure after Send was [43797382585, attempt 1](https://github.com/OpenCoven/chat/actions/runs/43797382585/attempts/1) (fixture reply after Allow). #640 tracks it |
| iPhone companion UI test `testDraftRelaunchPrivacyAndUncertainSendRecovery` | After a `Connection options` row is chosen, the privacy sheet or the Forget Mac confirmation never opens (`:115`, `:177`, `:181`, `:204`). Or the UI test runner crashes tapping `mobile-privacy`, with `Assertion failure in -[XCPointerEventPath initForTouchAtPoint:offset:]`, XCTest's own touch synthesis. Or the composer's value is read before the restored draft shows (`:161`, `:170`) | The menu tap 8 times and the draft 3 times, 2026-11-14 to 11-22, on main and on PRs that don't touch the companion. The latest restored-draft first failure in the ledger was [44984897796, attempt 1](https://github.com/OpenCoven/chat/actions/runs/44984897796/attempts/1). The crash: [43812025719](https://github.com/OpenCoven/chat/actions/runs/43812025719) attempt 1, [44980805966](https://github.com/OpenCoven/chat/actions/runs/44980805966) attempt 1, [45036858161](https://github.com/OpenCoven/chat/actions/runs/45036858161) attempt 1. The Forget Mac confirmation still failed first in [47385479016, attempt 1](https://github.com/OpenCoven/chat/actions/runs/47385479016/attempts/1) before #678 merged after #741. Both UI flows passed on the [first main run](https://github.com/OpenCoven/chat/actions/runs/47486553504) at `3c4dc454` with TestFlight disabled. #665 still tracks two unresolved branch misses after tapping the privacy switch ([44670885546, attempt 1](https://github.com/OpenCoven/chat/actions/runs/44670885546/attempts/1) and [44682075715, attempt 1](https://github.com/OpenCoven/chat/actions/runs/44682075715/attempts/1)) |
| iPhone companion unit test `ModelTests.testAllowWaitsForTheRunningTurn` | `XCTAssertTrue` fails at `ModelTests.swift:135`, `:136` or `:155`. The test yields once between starting the send and pressing Allow, so their order isn't guaranteed | 10 first failures in the ledger, the latest on November 20 in [44678393655, attempt 1](https://github.com/OpenCoven/chat/actions/runs/44678393655/attempts/1). On December 5 it failed first again in [47521286059, attempt 1](https://github.com/OpenCoven/chat/actions/runs/47521286059/attempts/1) before a separate UI failure after Connect. Attempt 2 passed. #645 proposed synchronizing the send and was closed unmerged. #640 tracks the owner decision |
| iPhone companion unit test `TransportTests.testPinnedHTTPSReadsAndRejectsWrongCertificateAndToken` | Fails at `TransportTests.swift:16` with `NSURLErrorDomain -1005`, "The network connection was lost", or `-1001`, "The request timed out" | 2026-11-12 in two runs, as a secondary failure after relaunch pairing on 2026-11-16 in [43822800872](https://github.com/OpenCoven/chat/actions/runs/43822800872), and on main 2026-11-22 ([45036858161](https://github.com/OpenCoven/chat/actions/runs/45036858161) attempt 2) |
| `Phase 1 real-authority conformance` (macOS) | The only line is `phase1.packaging.coven-client-health-tests.exit-nonzero`; the producer hides the test output. That step runs `cargo test --locked -p coven-client --test health` in the pinned Coven checkout, so a Chat change can't cause it | Once, 2026-11-16, [43788631948](https://github.com/OpenCoven/chat/actions/runs/43788631948) attempt 1; passed on attempt 2 |
| `Unix producer supervisor (darwin-arm64)` | "producer and broker UIDs were not distinct", or `escaped pid unavailable` followed by `restricted production failed` | UIDs once, 2026-11-09; probably a timing race, not equal UIDs. Escaped pid on 2026-11-20 ([44761018649](https://github.com/OpenCoven/chat/actions/runs/44761018649) attempt 1, passed on attempt 2) and on main 2026-11-25 ([45595644019](https://github.com/OpenCoven/chat/actions/runs/45595644019) attempt 1) |
| Native acceptance `Debian upgrade from …` | `file chooser did not return to the chat window`, while the old app attaches a file and before the new package is installed | Once, 2027-01-02, [53299496868](https://github.com/OpenCoven/chat/actions/runs/53299496868) attempt 1 (v0.1.14); passed on attempt 2. #1386 tracks it |
| Packaged acceptance AppImage jobs, and the native lane's `Linux (deb)` job | Ubuntu package mirror unreachable from the runner. For kernel.org, the log shows `Cannot initiate the connection to mirrors.edge.kernel.org:443 (<IPv6 address>) - connect (101: Network is unreachable)` for every package: `scripts/ci/ubuntu-apt.sh --select-only` chose it because its indexes downloaded, and that doesn't prove package downloads work | AppImage 2026-11-11 to 11-12; infrastructure, not the PR. #603 adds a mirror fallback. Native `Linux (deb)` in [43816747589](https://github.com/OpenCoven/chat/actions/runs/43816747589) attempt 1, 2026-11-16, over IPv6; passed on attempt 2 |

### What the native lane does and doesn't cover

- `scripts/native-acceptance/run.mjs` sets `ANTHROPIC_API_KEY`, so every lane row takes the
  engine's API-key path. **Sign in with Claude**, where the engine hands off to the local `claude`
  binary, has no automated coverage. That gap hid a real permission defect in coven-code 0.8.0 and
  0.9.0. When a change touches permissions, say which sign-in path your evidence covers.
- The e2e mock (`e2e/app.tauri-mock.spec.ts`) keeps session ids stable and answers reads
  instantly. A real run moves the chat to a new session and reads it with the composer disabled.
  Anything about focus or state after a run needs a delayed read or the native lane.
- Chromium drops focus as soon as a field is disabled; WebKit does it later. Focus logic that
  passes in one engine can fail in the other.

## User-journey tests (verified 2026-12-10)

`e2e/journeys/` holds one Playwright test per user journey: first run, several familiars,
steering a run, files and replies, references, tidying up, settings, losing the runtime,
keyboard only, small windows, missions, cancelling a mission, a missing or older engine,
a restart, the remote screen, and handing off. Each journey runs as one
continuous session and cites the README section it proves. Each ends with
`endJourney` (`e2e/journeys/journey.ts`), which checks four things:

- no conversation text is in browser storage;
- no Cave, import or pairing commands were sent;
- no internal jargon is on screen;
- there were no console errors.

When you change a behavior a journey walks through, update that journey.

- `installRuntimeFixture(page, { … })` takes an options object for journeys. The old
  positional form still works. The options add `missions` (scripted answers in the shapes
  `src/lib/missions.ts` accepts) and `screen` (a refusal, or an RFB 3.8 no-auth server).
  `covenInstalled` puts Coven on the computer before setup, and `olderEngine` an engine older
  than Chat needs (with `override` when `COVEN_ENGINE_BIN` chose it); `setup_check` answers in
  the host's shape for each. `window.__covenFixture.pushMission(answer)` sends a Coven answer
  down the watch for the mission it names, as the host keeps one watch per mission.
  Setting `window.__fixtureCovenAvailable` takes Coven away or brings it back. The fixture
  also handles first-run setup, the chat lifecycle commands and `coven_runtime_read_attachment`.
  `window.__covenFixture.requests` records the mission, screen and lifecycle calls.
- The fixture's state lives in `localStorage` under `coven-browser-fixture`. It stands in for
  the host's own storage, so the privacy check skips that key.
- A journey that finds a product defect pins it in a separate `test.fail()` test that links
  the issue (for example #790, #791 and #826), so the journey keeps covering everything else.
- There is no journey for declining a permission request: asking is off in this version
  (`ASKING_ENABLED` in `src-tauri/src/chat_approvals.rs`), so the host never returns one.
  The steering journey doesn't walk Allow once for the same reason (#833).
- Host halves of journeys 1, 2, 3 and 6 are Rust tests:
  `each_familiar_starts_one_chat_and_resumes_only_its_own` (`chat_canonical.rs`) and
  `runs_one_at_a_time_then_archive_restore_and_delete_for_good` (`coven_runtime.rs`).
- A focus check needs to wait for CSS transitions to finish before it reads computed
  styles. The search box's ring fades in, and an early read fails only under load.
- After closing Settings, call `settingsClosed(page)` before typing. `dialog.close()` hides
  the dialog at once, but its `close` event, a task later, moves focus back to whatever
  opened Settings. Keys sent in that gap land on that control: a space presses it and
  Settings opens again. A role query alone can't tell, because it stops finding the dialog
  as soon as it is hidden.

## Local checks that fail without your change (verified 2026-12-07)

Compare against an unchanged worktree before diagnosing a local failure. The runner writes prerequisite notices to stderr. For a detailed per-test report, pass `--reporter=default` to the single-file Vitest command below.

- **PowerShell tests.** Off-CI macOS and Linux runs identify missing PowerShell and skip the tests that invoke it. CI and Windows require PowerShell. Install PowerShell 7 to exercise those tests locally. On earlier checkouts, look for `spawnSync pwsh ENOENT` in the client-v1 conformance workflow, native installed-executable, native link-protocol, and native link-guard tests.
- **Both unit suites.** With #674, `corepack pnpm test` runs the normal and heavy suites and exits nonzero when either fails. On earlier revisions the normal suite can stop the command before the heavy suite starts. Run `corepack pnpm@10.34.0 --ignore-workspace test:unit:heavy` separately on those revisions.
- **Release toolchain.** Use the Node version in `.node-version` and put rustup’s `~/.cargo/bin` first on PATH. With #674, a Node mismatch skips the exact-version observation locally. Missing rustup also skips the four Cargo-resolution cases. CI keeps the requirements.

- **A single heavy file** needs the heavy config, because the default config excludes it:
  `corepack pnpm exec vitest run --config vitest.heavy.config.ts src/phase1-conformance.test.ts`.
- **`cargo` may not be rustup's.** `rust-toolchain.toml` pins 1.95.0, but only rustup reads it.
  On the Mac in use on 2026-12-07, `/opt/homebrew/bin/cargo` (1.100.1) comes before
  `~/.cargo/bin` on PATH, so the CLAUDE.md cargo commands build with Homebrew's Rust while CI
  builds with 1.95.0. Check `cargo --version`; prefix
  `PATH="$HOME/.cargo/bin:$PATH"` to get the pinned toolchain.
- **Port 4173 may be taken.** `pnpm dev` and `app:dev` bind it with `strictPort`, and another
  worktree's dev server or an unrelated local server may hold it: on 2026-11-20 a week-old static
  server did. `lsof -nP -iTCP:4173 -sTCP:LISTEN` shows the holder; don't stop a process you
  didn't start. `app:dev` says so before Tauri starts, and
  `OPENCOVEN_CHAT_DEV_PORT=<port> corepack pnpm app:dev` moves the dev server and Tauri's devUrl
  for that run.
- **A scratch `HOME` alone does not isolate the `app:dev` WebView on macOS.** A direct dev run can still write to the account’s `~/Library/WebKit/opencoven-chat` and `~/Library/Caches/opencoven-chat`. The scratch helper below sets `CFFIXED_USER_HOME` to the temporary home for the child process. When a task requires a scratch home, report how you isolated both WebKit and Coven state.
- **The e2e preview port.** `playwright.config.ts` serves the build on 4174, or on
  `COVEN_E2E_PORT` when another worktree's run holds it. WebKit refuses some ports outright:
  with 4190 every WebKit test times out in `page.goto` ("Not allowed to use restricted network
  port"). 4184 and 4391 work.
- **A loaded machine times out spawned checks.** On 2026-12-07, `corepack pnpm test` run beside a
  4-worker Playwright capture failed one case in `src/phase1-schema-v2-evidence.test.ts`
  ("bounds shared-subtree traversal…") with `spawnSync … ETIMEDOUT`. The file passed twice alone.
  Rerun the file by itself before treating it as yours.
- **Playwright WebKit** skips buttons on Tab (Safari's default keyboard setting), so the cross-browser suite uses Option+Tab in WebKit. Its clipboard permissions and RTL Range geometry checks remain Chromium-only, with explicit WebKit skips. The e2e suite runs Chromium and WebKit, and rendered captures provide the text-position check.
- `e2e/design-review/` is a capture harness for rendered design checks. Run it with
  `--config e2e/design-review/playwright.config.ts`.

## Commit signing

`main` rejects unsigned commits. `CONTRIBUTING.md` has the general setup. With an SSH key and no
`gpg` installed, sign per command without changing your config. Use the public key registered
on the GitHub account as a signing key (`~/.ssh/id_ed25519.pub` on the machines in use today):

```bash
git -c gpg.format=ssh -c user.signingkey="$HOME/.ssh/id_ed25519.pub" commit -S
```

To check it, keep an allowed signers file outside the repo (for example
`~/.config/git/allowed_signers`) holding one line: your git email, a space, then the contents of
the `.pub` file. Then:

```bash
git -c gpg.ssh.allowedSignersFile="$HOME/.config/git/allowed_signers" log -1 --show-signature
```

It must print `Good "git" signature`. Without the file, `git log --show-signature` and
`git show --show-signature` print "No signature" even for a signed commit. Don't use a `<(...)`
process substitution for the file: it is read only once, so later checks fail. GitHub's
**Verified** badge is the final word.

## Running Coven without touching the real install (verified 2026-11-20)

`COVEN_HOME` moves Coven's state (its database, sessions and daemon socket), but not its managed
engine. That lives under `$HOME/.coven/engine` whatever `COVEN_HOME` says, and
`coven engine install` writes there and rewrites `$HOME/.coven/engine/current`, the file that
decides which engine the installed Chat starts. On 2026-11-17 a check that moved only
`COVEN_HOME` and `COVEN_CODE_HOME` installed engine 0.9.2 into the real home and switched
`current` from 0.9.1; it had to be put back by hand.

Run anything that starts Coven through the helper instead:

```bash
node scripts/coven-scratch-homes.mjs -- coven engine status --json
node scripts/coven-scratch-homes.mjs --keep -- <command> [args...]   # keep the scratch folder
```

It runs the command with scratch `HOME`, `COVEN_HOME`, `COVEN_CODE_HOME` and XDG folders in a new
folder under the system temp directory (`/var/folders` on macOS, short enough for a daemon
socket), and prints where they are. It records the real `~/.coven/engine/current` and the names
in `~/.coven/engine` (ignoring dotfiles such as `.DS_Store`) before and after. If either changed,
it prints both and exits 3, and you must put them back before anything starts that engine.
Otherwise it exits with the command's status and removes the scratch folder. Ctrl-C and SIGTERM
during the command don't skip that check: the helper waits for the command to stop, checks,
cleans up, prints what it found, and then ends by that signal rather than exiting 3 or with the
command's status, so a calling script stops too. It doesn't pass the signal on, because Ctrl-C
and `timeout` signal the whole process group and so already reach the command. A
`kill <helper pid>` on its own therefore leaves the command running until it exits. If the
command doesn't stop, press Ctrl-C again: the helper stops its direct child (not anything that
child started) with SIGKILL and still checks and cleans up. A repeated SIGTERM never does that.

The helper gives the child absolute paths so they remain valid after a directory change. On macOS it also sets `CFFIXED_USER_HOME` to the scratch `HOME`. It warns when the UTF-8 path to `COVEN_HOME` exceeds the 90-byte budget for a daemon socket. Use a short temporary directory such as `TMPDIR=/tmp` if this happens.

The helper leaves `PATH` and provider environment variables in place. A globally installed `coven-code` can still appear as `"source": "PATH"` in `coven engine status --json`. To test the managed engine, use a `PATH` that excludes global copies. Treat the scratch paths as filesystem isolation only. They do not establish a separate login or guarantee Keychain isolation. A keyless `claude` sign-in may be unavailable in the scratch home.

### Run the native setup checks in a disposable home

The wrapper normally creates sibling folders. The two live setup tests require `COVEN_HOME` **inside** the temporary `HOME`. Set it in the child shell, after the wrapper has moved `HOME`. Build the test executable first so Cargo can use the pinned toolchain. Restrict the child’s search path to the test installation and system tools so a global engine cannot satisfy the check.

On macOS arm64, run this Bash block from the repository root with `jq` installed. It downloads the released CLI and engines. Use a short temporary path for the daemon socket.

```bash
(
  set -euo pipefail
  test_bin=$(cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --no-run --message-format=json |
    jq -ers '[.[] | select(.reason == "compiler-artifact" and .profile.test and .executable) | .executable] | select(length == 1) | .[0]')
  TMPDIR=/tmp node scripts/coven-scratch-homes.mjs -- bash -s -- "$test_bin" <<'SH'
set -euo pipefail
cd "$HOME"
mkdir -p .local/bin
scratch() {
  env -i HOME="$HOME" COVEN_HOME="$HOME/.coven" COVEN_CODE_HOME="$HOME/.coven-code" \
    PATH="$HOME/.local/bin:/usr/bin:/bin" TMPDIR=/tmp USER=scratch "$@"
}
probe() {
  scratch "$test_bin" "$1" --exact --ignored --nocapture --test-threads=1 | tee result.log
  grep -q '^test result: ok\. 1 passed;' result.log
}
test_bin=$1
probe coven_install::tests::live_install_into_a_scratch_home
trap 'scratch coven daemon stop' EXIT
scratch coven --version
probe setup::tests::live_check_in_a_scratch_home
probe coven_runtime::tests::installed_cli_read_contracts
probe setup::tests::live_engine_update_in_a_scratch_home
scratch coven --version
SH
)
```

Expect four individual passes and a successful wrapper exit. With Coven 0.5.3 the CLI’s default engine is 0.9.3. The last test installs that default and then checks Chat’s update to 0.9.4. Compare the active version with the installer requirement even when the CLI still reports its own pin. This covers fresh setup and local reads. It does not exercise a populated upgrade, provider sign-in, a change of CLI version or a rollback.
