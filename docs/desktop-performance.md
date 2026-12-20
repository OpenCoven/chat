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

## Observer milestones

The native harness uses Node’s monotonic performance clock for window discovery, textbox discovery and an idle composer. The cumulative fields `windowMs`, `textboxMs` and `composerMs` start just before process spawn. They include Accessibility polling. On reopen the original `ms` also waits for restored replies.

For each synthetic turn, `sendToFixtureMs` includes the Send button action through arrival of the model request headers. `fixtureMs` includes reading and parsing the body and preparing the reply until emission begins. `emissionToVisibleMs` ends at observation of the expected heading. Their sum equals visible latency within floating-point precision. The ordinal `turn` starts at zero in each disposable home. Count-token calls do not count as model replies. A missing or duplicate model call fails the benchmark. Run `node --test scripts/native-acceptance/observer-stages.test.mjs` to exercise both response formats over loopback.
