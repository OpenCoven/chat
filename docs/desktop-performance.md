# Desktop performance checks

Use the [pinned toolchain](developer-toolchains.md) and install dependencies with `pnpm install --frozen-lockfile`. Run both checks from the checkout root. Keep the revision, OS, hardware, runtime versions, command output and system load with each comparison.

## Typing in Chromium and WebKit

```sh
pnpm exec playwright install chromium webkit
pnpm exec playwright test e2e/typing-performance.spec.ts --workers=1
```

Playwright builds the production app and serves it on loopback. Set `COVEN_E2E_PORT` if the default port is busy. The test opens a 120-message transcript with either one or 500 familiar rows. It makes 35 plain textarea edits, verifies the draft and sidebar, and counts React commits through the next frame. Every edit must register a commit and p95 must be one. The printed milliseconds cover input dispatch through the next microtask. They exclude physical keystrokes and display latency.

## Startup, reopening and turns on macOS

Use a logged-in macOS desktop with Swift, the Tauri build prerequisites and Accessibility access for the test driver. Set `COVEN_BIN` to the native Coven CLI 0.5.3 executable and `ENGINE_BIN` to the coven-code 0.9.4 executable for this Mac. Use actual binaries so the copies run without a package launcher. The check builds an optimized executable with its own app identifier. It needs no provider credentials.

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

## Diagnostic host stages

On a Mac with the prerequisites above, run one diagnostic home before comparing optimized builds.

```sh
node --test scripts/native-acceptance/native-stages.test.mjs
CHAT_DESKTOP_STAGES=1 node scripts/native-acceptance/desktop-performance.mjs "$COVEN_BIN" "$ENGINE_BIN" 1
```

This builds with the optional Cargo feature `desktop-profile` under a separate target directory. The feature also requires a switch passed by the observer to the disposable child. Normal builds compile out the probes. The observer accepts only fixed stage names and numeric timings. It rejects missing initialization, malformed stage records and saturation at 2,048 spans per process. The diagnostic adds work, so leave the variable unset for before-and-after latency comparisons.

In each version 1 `native` object, `entryObservedMs` is the Node observer's elapsed time from before spawn until receipt of the native entry marker, including pipe scheduling. Rust `offsetUs` and `durationUs` use a process-local monotonic clock starting at the first probe in the application run function. Reopening resets this clock and the synthetic sequence numbers. Never subtract offsets from observer times. After stdout drains, each launch row includes its completed spans. Group by home and launch, then order by sequence. The nine `send_turn_with_history` spans in start order correspond to the fresh turn and eight resumes. Missing or extra completed turns invalidate the diagnostic. Unfinished spans at termination are unavailable. Check stage coverage before drawing conclusions.

Inspect nested intervals instead of summing durations. For example, CLI discovery includes version probes, audit includes configuration lookup, and adapter and engine support checks overlap. `process_spawn` covers the host spawn call. `execute_command_output` includes output collection and supervision. `first_event` marks the first host event callback, which can precede visible text. No span alone establishes durable storage.
