# Contributing to OpenCoven Chat

Thanks for wanting to help. OpenCoven Chat is a Tauri desktop client with a
deliberately narrow native surface and a cryptographic conformance lock, so a
few of the rules below are stricter than in a typical web project. Read the
sections that apply to your change before you open a pull request.

## Before you start

- For anything larger than a bug fix or a docs correction, open an issue first
  and describe the change. Large unsolicited pull requests are hard to land.
- Check the open pull requests first: someone may already be working on what you want.
- Security issues do _not_ go through pull requests. See [`SECURITY.md`](SECURITY.md).

## Development setup

Requirements:

- Node.js 24.18.1 (the package engine accepts `>=24.18.0 <25`)
- pnpm 10.34.0 via Corepack (`corepack enable`)
- Rust 1.95.0 with `clippy` and `rustfmt` (see
  [`rust-toolchain.toml`](rust-toolchain.toml))
- [Tauri desktop prerequisites](https://v2.tauri.app/start/prerequisites/) for
  your platform

The complete pin list is in
[`docs/developer-toolchains.md`](docs/developer-toolchains.md).

```bash
corepack enable
pnpm install:clean
pnpm dev          # renders the app's UI in a browser; cannot reach the Coven CLI
pnpm app:dev      # production Tauri desktop path
```

The browser build renders the interface but cannot run commands or reach a
daemon. Only the desktop app spawns your installed Coven CLI (see
`src-tauri/src/coven_runtime.rs`), so verify anything about runs, sessions, or
attachments in `pnpm app:dev`.

### Verify a runtime change against the published installer pin

On macOS, from the checkout you want to test, run the following after installing the development dependencies above. Use a logged-in desktop with Xcode command-line tools, Accessibility and input permissions for the terminal, and network access to GitHub release assets. Give the test window keyboard focus while it runs.

```bash
node scripts/native-acceptance/installer-pin.mjs
```

The command builds a separately identified desktop app, verifies the published CLI archive against this checkout’s installer digest, and asks Chat’s setup screen to install the engine in a disposable home. It sends a default familiar message to the loopback fixture and checks the running CLI and engine paths while the reply is streaming. A pass requires the completed reply in the transcript after the composer becomes idle. Use this alongside candidate-runtime tests when changing the Chat-to-Coven contract.

Each invocation prints its directory under `.artifacts/installer-pin/`. Inspect `result.json` for versions, process paths, outcome and request count, `last-tree.txt` for the window state, and `app.log` and `requests.jsonl` for host and fixture evidence. A capability rejection before dispatch leaves the model request count at zero. The script exits non-zero for that rejection as well as for a failure, so read `outcome` in `result.json` to tell them apart: `completed` is a pass, `run-budget capability rejected` means the CLI refused the run budget before dispatch (expected for a Chat revision that sends one, such as #654, against a CLI that can't apply it), and `incomplete` is any other failure. The window's own files stay in the disposable home too: the script starts the app with `CFFIXED_USER_HOME` set to that home, so the WebView writes `Library/WebKit/opencoven-chat` and `Library/Caches/opencoven-chat` inside it rather than under your `~/Library`. A plain scratch `HOME`, as in `app:dev`, doesn't redirect those. To compare an older Chat revision, run the same script by absolute path from that revision’s clean checkout after installing its dependencies.

### Exercise the no-launch Missions contract

This check sends a real mission to a published Coven 0.5.3 daemon in a disposable home, with no Claude Code installed there, so nothing can start and no model is called. Run it on macOS with `jq` from a clean checkout using its pinned tools. It saves a made-up API key, because Chat won't prepare a mission without one, and registers a familiar in Coven's ledger, because a roster entry alone isn't enough.

Coven 0.5.3 offers only the `r0-read.2` format, and Chat sends only that. To check the published v0.1.9 behavior with Coven 0.5.2 and `r0-read.1`, use [this section as it was then](https://github.com/OpenCoven/chat/blob/72ba8d0d/CONTRIBUTING.md#exercise-the-no-launch-missions-contract). Never run an older CLI against an upgraded store.

```bash
(
  set -euo pipefail
  test_bin=$(cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --no-run --message-format=json |
    jq -ers '[.[] | select(.reason == "compiler-artifact" and .profile.test and .executable) | .executable] | select(length == 1) | .[0]')
  pin=$(node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { pinFor, pinSource } from './scripts/native-acceptance/installer-pin-source.mjs';
console.log(JSON.stringify(pinFor(readFileSync(pinSource, 'utf8'), process.arch)));
JS
  )
  asset=$(jq -er 'select(.version == "0.5.3") | .asset' <<<"$pin")
  digest=$(jq -er '.sha256' <<<"$pin")
  TMPDIR=/private/tmp node scripts/coven-scratch-homes.mjs -- bash -s -- "$test_bin" "$asset" "$digest" <<'SH'
set -euo pipefail
cd "$HOME"
mkdir -p .local/bin Atlas
echo 'Example project' > Atlas/README.md
curl -fsSL --retry 3 -o cli.tar.gz "https://github.com/OpenCoven/coven/releases/download/v0.5.3/$2"
printf '%s  cli.tar.gz\n' "$3" | shasum -a 256 -c -
tar -xzf cli.tar.gz -C .local/bin
isolated() {
  env -i HOME="$HOME" COVEN_HOME="$COVEN_HOME" COVEN_CODE_HOME="$COVEN_CODE_HOME" \
    USER=scratch TMPDIR=/tmp PATH="$HOME/.local/bin:/usr/bin:/bin" "$@"
}
isolated coven daemon start
trap 'isolated coven daemon stop' EXIT
isolated coven missions envelopes --json | jq -e '.envelopes | any(.id == "r0-read.2")'
isolated coven familiars create --json -- Finch
isolated coven familiar-ledger register finch
echo sk-ant-not-a-real-key | isolated coven automations api-key set
isolated env COVEN_CHAT_MISSION_SMOKE_FAMILIAR=finch COVEN_CHAT_MISSION_SMOKE_PROJECT="$HOME/Atlas" \
  "$1" installed_coven_missions_round_trip --ignored --nocapture --test-threads=1 | tee test.log
grep -F 'test result: ok. 1 passed' test.log
SH
)
```

Require one test to run. Look for `CAPABILITY_UNSUPPORTED` for the incorrect digest, `REVISION_CONFLICT` for the stale revision, then a committed mission read back as `unavailable`. The trap stops only the scratch daemon. If that home had the Claude Code build Coven accepts, the mission would start and use the saved key: [Missions on Coven 0.5.3](docs/verification/2026-12-16-missions-scoped-read.md) shows how to run that with the network blocked. A completed mission is still unproven; follow [#155](https://github.com/OpenCoven/chat/issues/155).

### Verify retained attachments on packaged Linux

To run the complete Debian install and upgrade on a fresh Ubuntu runner, dispatch **Native acceptance** on the candidate branch with `attachment_upgrade_run` set to the CI run ID that produced its `linux-bundle` artifact. Separate jobs upgrade from v0.1.3, v0.1.9, v0.1.10, v0.1.11, v0.1.12, v0.1.13, v0.1.14 and v0.1.15. The workflow checks the source revision and records both installed package versions, the candidate digest and the UI observations. For a published upgrade, dispatch on the published tag with the same CI run ID and set `release` to that tag. Each job then verifies the published deb against GitHub’s asset digest and SHA256SUMS before installation. You can also run `bash scripts/native-acceptance/linux/attachment-upgrade.sh "$bundle_directory" "$new_output_directory"` on a disposable Ubuntu machine.

For the v0.1.9 baseline, set `ATTACHMENT_BASELINE=0.1.9` when running the shell script. It seeds Coven 0.5.2 and engine 0.9.4, opens both saved previews before the upgrade and checks that the original CLI remains unchanged. For v0.1.10, v0.1.11, v0.1.12 or v0.1.13, set `ATTACHMENT_BASELINE` to that version. It seeds Coven 0.5.3 and engine 0.9.4. For v0.1.14 or v0.1.15 it seeds Coven 0.5.5. While the candidate still qualifies the seeded Coven, the upgrade must open without offering any setup step. Once it doesn’t, the upgrade must offer **Update Coven**. Use a fresh machine for each baseline. The v0.1.13 job checks its package against that release’s `SHA256SUMS`.

Run the two phases on a disposable Linux desktop with X11, AT-SPI, xdotool, and the repository’s Node version. Use an installed v0.1.3 binary for the first phase and upgrade the package before the second. Supply the absolute path to a Coven 0.4.10 CLI. The first phase copies it into the private home and installs engine 0.9.1 by version and digest, as v0.1.3's setup does, so the second phase meets v0.1.3's runtime and must choose **Update Coven** and **Update the engine** before every chat sends again. Each phase uses a private Chat home under the same test directory and an HTTP model fixture on loopback.

```sh
qa=$(mktemp -d)
node scripts/native-acceptance/retained-attachments.mjs seed "$published_chat" "$qa" "$coven_cli"
# Upgrade the package in the disposable environment.
node scripts/native-acceptance/retained-attachments.mjs verify "$candidate_chat" "$qa" "$coven_cli"
```

The first phase sends two different files named `report.txt` through the file picker in separate conversations and clicks each published card. The second updates Coven and the engine through setup, sends a new turn in both conversations, opens both saved cards, restarts Chat, exercises archive and restore, then removes one staged copy and checks the recovery message. It also uses Delete from Chat on the other conversation and verifies that its saved file stays deleted after relaunch. For a storage-only regression check, run `cargo test --manifest-path src-tauri/Cargo.toml --lib retained_slot_belongs`.

## Branching and pull requests

`main` is the integration branch; release tags are cut only from `main`. Base
every change on current `origin/main`, use a short-lived branch, and open a
pull request:

```bash
git worktree add -b <type>/<short-name> .worktrees/<short-name> origin/main
cd .worktrees/<short-name>
```

Use a descriptive prefix such as `feat/`, `fix/`, `chore/`, `docs/`, `ci/`,
`refactor/`, or `test/`.

Maintainers own release preparation. Version changes land through a pull request; maintainers
then create a signed, annotated `v*` tag from the merged commit on `main`. Don't create or move
release tags from a topic branch.

Pull request expectations:

- One logical change per pull request. Split unrelated work into separate pull requests.
- Describe what changed, why, and how you verified it. Paste the commands you
  ran and their results.
- Keep the diff free of unrelated formatting churn.
- Update documentation in the same pull request as the behavior it describes.

## Commits must be signed

Project policy requires every commit to be cryptographically signed and to
show as **Verified** on GitHub. Maintainers may ask you to replace unsigned
commits before merging.

Confirm your signing configuration before your first commit:

```bash
git config --get user.signingkey   # your signing key, or pass -c user.signingkey=... per command
git config --get gpg.format        # blank means the OpenPGP default
git commit -S -m "feat: short imperative summary"
git show --show-signature --no-patch HEAD
```

With SSH signing (`gpg.format` set to `ssh`), the last command also needs
`gpg.ssh.allowedSignersFile` to point at a file listing your email and public key, or it prints
"No signature" for a signed commit. GitHub's **Verified** badge is the final word.

Prefer a `type: summary` first line in the imperative mood, kept under 72
characters, with detail in the body.

## Verification

For code changes, run the baseline checks before pushing:

```bash
corepack pnpm typecheck          # TypeScript, no emit
corepack pnpm lint               # Biome, must be clean
corepack pnpm test               # unit suites (normal + heavy; heavy is slow)
corepack pnpm build              # production web build
```

If you touched Rust:

```bash
corepack pnpm cargo:fmt
corepack pnpm cargo:clippy       # warnings are denied
corepack pnpm cargo:test
```

The default end-to-end suite runs in Chromium and WebKit and starts its own preview server. Install both browsers on a fresh machine and again after upgrading Playwright if it reports a missing executable.

```bash
corepack pnpm exec playwright install chromium webkit
corepack pnpm test:e2e
```

Playwright clears its output directory before each run. Browser traces and screenshots go in `test-results/playwright/`, and the design review runner uses `test-results/design-review/` for its test output. Keep these separate from Vitest fixtures and Phase 1 evidence. Avoid passing the shared `test-results/` directory to `--output`.

New behavior needs a test. Bug fixes need a regression test that fails before the fix.

Documentation-only changes don't need the broad code, test, and build suite. Run
`git diff --check`, keep prose wrapped at 100 columns, and verify new or changed links. The current
Biome configuration doesn't process these governance documents, so don't report `pnpm lint` as
validation for them. If you changed `AGENTS.md`, `CLAUDE.md`, the orientation skill, or anything
the docs index lists, also run the agent-doc path check, which fails on any path or link that no
longer resolves (the unit suite runs it in CI too).

```bash
git diff --check
node scripts/agent-doc-paths.mjs
```

## Code style

[Biome](https://biomejs.dev) enforces formatting and linting for source and configuration files:
two-space indentation, 100-column lines, single quotes in TypeScript, and double quotes in JSX. Run
`corepack pnpm format` rather than hand-formatting supported files. Don't disable lint rules with
blanket suppressions; a `biome-ignore` must be a single line directly above the diagnostic and must
carry a reason.

Comment only what needs clarification. Prefer explicit types at module
boundaries and narrow, well-named modules over large ones.

## The conformance lock

`phase1-conformance.lock.json` cryptographically pins the Phase 1 authority
graph: the Chat, SDK, Cave, Coven, and harness revisions; selected Chat host
files; selected harness scripts and the two governed workflow files
(`.github/workflows/ci.yml` and `.github/workflows/client-v1-conformance.yml`);
release and evidence metadata; and the Windows supervisor artifact. It does
not pin every file under `src-tauri/` or `scripts/`. If your change touches a
listed authority path, coordinate with a maintainer before repinning.

Authority changes normally land in two stages:

1. Land the functional change without pointing the lock at an unreachable
   topic-branch commit. Merge it with a merge commit, not a squash: the
   freshness guard (`scripts/phase1-authority-freshness.mjs`) accepts only a
   merge commit as the authority.
2. After that merge commit is reachable, land a follow-up pin that updates the
   relevant revisions, Git objects, digests, and lock-test expectations.
   Documentation byte-count and digest rows change only when their governed
   producer bytes change.

If you're not sure whether your change is pinned, say so in the pull request and a maintainer will
help. Don't repin speculatively.

## Security-sensitive areas

Changes in these areas get extra scrutiny, so propose them in an issue first:

- The Tauri capability set and any new native command.
- Keyring, pairing, or credential handling in `src-tauri/`.
- Anything that widens what the webview can reach.
- The release and packaging workflows.

The native surface is intentionally minimal. "It would be convenient" isn't enough reason to widen
it.

## Code of conduct

Participation is governed by the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the MIT
License, as described in [`LICENSE`](LICENSE).
