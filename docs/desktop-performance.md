# Desktop performance checks

Use the [pinned toolchain](developer-toolchains.md) and install dependencies with `pnpm install --frozen-lockfile`. Run both checks from the checkout root. Keep the revision, OS, hardware, runtime versions, command output and system load with each comparison.

## Typing in Chromium and WebKit

```sh
pnpm exec playwright install chromium webkit
pnpm exec playwright test e2e/typing-performance.spec.ts --workers=1
```

Playwright builds the production app and serves it on loopback. Set `COVEN_E2E_PORT` if the default port is busy. The test opens a 120-message transcript with either one or 500 familiar rows. It makes 35 plain textarea edits, verifies the draft and sidebar, and counts React commits through the next frame. Every edit must register a commit and p95 must be one. The printed milliseconds cover input dispatch through the next microtask. They exclude physical keystrokes and display latency.

A third workload adds one line of streamed TypeScript before each edit with 500 familiars and 1,000 historical messages. It checks the draft, caret and focus on the next animation frame. The browser reports synchronous dispatch, elapsed time through the next microtask and elapsed time to the next frame callback separately. The callback precedes paint. The commit counter covers both streaming and editing until that callback and can miss later timer work. Only plain edits have a one-commit p95 ceiling.

## Startup, reopening and turns on macOS

Use a logged-in macOS desktop with Swift, the Tauri build prerequisites and Accessibility access for the test driver. Set `COVEN_BIN` to the native Coven CLI 0.5.3 executable and `ENGINE_BIN` to the coven-code 0.9.4 executable for this Mac. Use actual binaries so the copies run without a package launcher. The check builds an optimized executable with its own app identifier. It needs no provider credentials.

This benchmark keeps a fixed pair for comparable measurements. The [compatibility manifest](../runtime-compatibility.json) recommends Coven 0.5.5 for installation. Coven 0.5.3 originally pins engine 0.9.3, so supply the separate 0.9.4 executable even if the CLI reports that older pin. The observer checks copies in a temporary home before building and confirms the selected engine in each sample. Leave the installed runtime unchanged. A passing benchmark does not qualify an installer.

The observer compiles a temporary Swift driver and checks its Accessibility access before building Chat. It never requests access. If access is missing, stop and use a desktop configured for this check. The driver edits and presses controls in its own test window through Accessibility, so the benchmark does not require screen recording or global input events.

```sh
node scripts/native-acceptance/desktop-performance.mjs "$COVEN_BIN" "$ENGINE_BIN" 4
```

Each sample gets an empty home, a dedicated `COVEN_HOME`, copied binaries, a loopback model fixture and 5,000 unrelated ledger rows. The driver targets the process it launches. It creates a large first turn, asks the familiar to recall its marker eight times, stops the test process and reopens the same storage. Temporary homes are removed on exit. The default four samples produce 32 resumed turns.

| Stage | Time measured | Maximum CLI and engine launches per sample or turn |
| --- | --- | ---: |
| Startup | Launch through an idle composer, including first-run UI | 19 |
| Reopen | Relaunch through an idle composer and eight restored replies | 22 |
| Fresh send | Send through the first visible marker confirmation | 14 |
| Resumed send | Send through the next visible recall confirmation | 14 |

The final JSON array includes each duration in milliseconds, launch count and, for sends, the time to observe readiness and the expected session reads. A send that lists all sessions fails even if it meets its launch budget. A missing confirmation, inaccessible window, lost history or restarted driver also fails the check. Inspect the first failure before repeating the run.

## Comparing runs

Both checks print median and nearest-rank p95 times. With four launches p95 is the slowest sample. The native clock includes Accessibility polling and fixture work. Compare several alternating batches on the same quiet machine, with the same binaries and sample count. Investigate recurring timing shifts even when counts pass. The checks enforce work budgets because an absolute millisecond limit varies with the host. These measurements cover synthetic local workloads and cannot predict live provider or installed-app latency.

## Checking the saved turn

For each send, `ms` ends at the first matching visible reply and `readyMs` ends when the driver sees the enabled composer, no Stop action and the expected read attempts. The later `verifiedMs` includes an independent check through a read-only connection to the disposable ledger, the benchmark app’s canonical record and the saved transcript. All three durations use the observer’s monotonic clock from the same Send action. The verification timestamp is an upper bound on when committed state became observable. It includes observer overhead and does not measure a storage flush or power-loss resilience.

The check requires exactly one new completed session for Finch, the expected conversation and captured parent, and the same final head after reopening. Run `node --test scripts/native-acceptance/successor.test.mjs` for the isolated WAL and failure cases.

## Alternating fresh profiles on macOS

Prepare two clean, trusted checkouts with frozen dependencies installed and run the following from a clean observer checkout. Choose a new output directory in an ignored evidence folder. Reserve a quiet desktop and record display settings, competing workloads and the measurement window separately. The example builds both revisions once, then runs 20 fresh homes per build in alternating baseline-first and candidate-first order. Use 2 for a smoke run.

```sh
node scripts/native-acceptance/desktop-performance.mjs "$COVEN_BIN" "$ENGINE_BIN" 20 --paired "$BASELINE_ROOT" "$CANDIDATE_ROOT" "$OUTPUT"
node scripts/native-acceptance/compare-performance.mjs "$OUTPUT/baseline.json" "$OUTPUT/candidate.json"
node --test scripts/native-acceptance/compare-performance.test.mjs
```

The version 1 files contain revision and binary hashes, environment, load averages, profile order and per-operation measurements. Each profile starts marked interrupted. A failure leaves partial observations in the source files. The comparison lists incomplete or invalid pairs, returns a nonzero status if any are present and summarizes only matched complete pairs. Never interpret a partial run as qualification.

Differences are candidate minus baseline in profile and turn order. Negative differences count as improved. Relative change uses the sum of paired observations on each side and is null for a zero baseline. The median averages the middle two values for even counts. Tail percentiles use nearest rank. Each resumed distribution has eight observations per completed pair. They share a home within each profile.

A comparison with unmatched measurements in otherwise compatible input files still writes a JSON report and exits with status 1. Check `invalid` for pair numbers and `violations` for process or listing budgets before reading `metrics`. A pair with a diagnostic native trace or mismatched measurement coverage contributes no observations. A complete pair that exceeds a work budget stays in the distributions so slow work remains visible.

When both inputs include the milestones, `startup` and `reopen` report cumulative window, textbox and idle-composer times. `fresh` and `resumed` report the send, fixture and display durations separately. Compare each metric’s `baseline.n` and `candidate.n` with the expected sample size. Legacy pairs that omit the same optional measurements on both sides contribute only the metrics they recorded.

## Observer milestones

The native harness uses Node’s monotonic performance clock for window discovery, textbox discovery and an idle composer. The cumulative fields `windowMs`, `textboxMs` and `composerMs` start just before process spawn. They include Accessibility polling. On reopen the original `ms` also waits for restored replies.

For each synthetic turn, `sendToFixtureMs` includes the Send button action through arrival of the model request headers. `fixtureMs` includes reading and parsing the body and preparing the reply until emission begins. `emissionToVisibleMs` ends at observation of the expected heading. Their sum equals visible latency within floating-point precision. The ordinal `turn` starts at zero in each disposable home. Count-token calls do not count as model replies. A missing or duplicate model call fails the benchmark. Run `node --test scripts/native-acceptance/observer-stages.test.mjs` to exercise both response formats over loopback.

## Diagnostic host stages

On a Mac with the prerequisites above, verify the bounded stage recorder and observer parser locally, then run one diagnostic home before comparing optimized builds.

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib profile_stage_macro_compiles_to_noop_in_default_builds
cargo test --manifest-path src-tauri/Cargo.toml --lib --features desktop-profile desktop_profile
node --test scripts/native-acceptance/native-stages.test.mjs
CHAT_DESKTOP_STAGES=1 node scripts/native-acceptance/desktop-performance.mjs "$COVEN_BIN" "$ENGINE_BIN" 1
```

This builds with the optional Cargo feature `desktop-profile` under a separate `synthetic-stages` target directory. The feature also requires the `CHAT_SYNTHETIC_PROFILE=1` switch passed by the observer to the disposable child. Normal and release builds leave `desktop-profile` disabled and compile out the probes with zero runtime overhead. Both the Rust recorder (`Stage`) and the observer accept only fixed stage names and numeric timings, rejecting arbitrary labels, payloads, paths, missing initialization, malformed records and saturation at 2,048 spans per process. The driver refuses to combine `CHAT_DESKTOP_STAGES=1` with `--paired`, because diagnostic spans add work and must stay out of before-and-after latency comparisons.

In each version 1 `native` object, `entryObservedMs` is the Node observer's elapsed time from before spawn until receipt of the native entry marker, including pipe scheduling. Rust `offsetUs` and `durationUs` use a process-local monotonic clock starting at the first probe in the application run function. Reopening resets this clock and the synthetic sequence numbers. Never subtract offsets from observer times. After stdout drains, each launch row includes its completed spans. Group by home and launch, then order by sequence. The nine `send_turn_with_history` spans in start order correspond to the fresh turn and eight resumes. Missing or extra completed turns invalidate the diagnostic. Unfinished spans at termination are unavailable. Check stage coverage before drawing conclusions.

Inspect nested intervals instead of summing durations. For example, CLI discovery includes version probes, audit includes configuration lookup, and adapter and engine support checks overlap. `process_spawn` covers the host spawn call. `execute_command_output` includes output collection and supervision. `first_event` marks the first host event callback, which can precede visible text. No span alone establishes durable storage.
