# Recall and runtime checks before v0.1.9

On December 12, [#900](https://github.com/OpenCoven/chat/pull/900) merged at [f94680d2](https://github.com/OpenCoven/chat/commit/f94680d21f82e27e1bcb8d2b3102680d7ad38ed0). The signed [#866 rehearsal](https://github.com/OpenCoven/chat/issues/866#issuecomment-7661410976) was based on `504fec88`. It predates [search and navigation fixes](https://github.com/OpenCoven/chat/pull/898) and the quote changes. The release owner needs to compare the actual draft with current main and rerun the [preparation checks](../releasing.md) before proposing a merge.

## Recall

Use synthetic exchanges in a disposable profile. Create two results on the same day ending in “Ship” and “Ship tomorrow”. Type a draft, add the longer quote and expand the shorter result. It must offer **Add quote to draft**. Add it, remove either quote and check that the other quote and draft are intact. Repeat in reverse order. Append text on the last line of a quote and check that adding its source again preserves that edit. Check a note with emoji at the size limit. The quote must end on a complete character.

Run the focused checks from an owned checkout with the [pinned tools](../developer-toolchains.md). Use a separate Playwright output directory to keep browser cleanup away from other tests.

```sh
corepack pnpm exec vitest run src/coven/recall.test.tsx --maxWorkers=1
corepack pnpm test:e2e e2e/recall.spec.ts --workers=1 --output=.artifacts/recall-browser
```

The #900 candidate `035dd115` passed 15 focused tests and 12 Recall journeys in Chromium and WebKit. [Full CI](https://github.com/OpenCoven/chat/actions/runs/49042241855) passed on that head. The macOS [conformance job](https://github.com/OpenCoven/chat/actions/runs/49042241855/job/150852206587) counted 46 SDK and 41 Chat assertions. MSI recorded 13 of 13 package observations. Debian and AppImage each recorded 13 of 14. The Linux driver emitted a primary click after a right press, leaving the link context menu unjudged. Installed desktop checks remain separate.

## CLI continuity and Missions

Use separate disposable homes for every independent trial. The [scratch wrapper](../../scripts/coven-scratch-homes.mjs) moves HOME, COVEN_HOME and COVEN_CODE_HOME. Verify published archives before launching them. Record CLI and engine versions separately. Keep the project path constant across continuations. Use a loopback model with synthetic data.

1. Create a two-turn conversation with a replay marker using Coven 0.4.10 and engine 0.9.1. Put a distinct word in the first exchange. Use the [legacy reader](../../src-tauri/src/chat_legacy_history.rs) and the [runtime](../../src-tauri/src/coven_runtime.rs) to continue twice with engine 0.9.4. Repeat from a fresh seed for each CLI. On the #900 branch before the search merge, both 0.5.2 and 0.5.3 retained the word in both model requests. Neither included unsent input. Both attempts on the unmarked single-turn 0.5.3 control failed. Preserve [#870](https://github.com/OpenCoven/chat/issues/870).
2. In a separate temporary profile, start a new turn on 0.5.2, continue twice on 0.5.3, then try 0.5.2 again. The older CLI refused the changed audit schema before calling the model. Returning to 0.5.3 succeeded. Do not try this on a user profile.
3. Start each version’s daemon in its own fresh home, run `coven missions envelopes --json`, then stop only that test daemon. The 0.5.2 daemon advertised `r0-read.1`. The 0.5.3 daemon advertised only `r0-read.2`. [Chat](../../src-tauri/src/chat_missions.rs) requires the former and returns `no-read-envelope` before dispatch if it is absent. Keep [#871](https://github.com/OpenCoven/chat/pull/871) separate from release preparation.

## What the daemon phases establish

[Coven’s main-session program](https://github.com/OpenCoven/coven/issues/1183#issuecomment-6348190805) covers identity and reset, inbox delivery, automation results, event streaming and rollover in P1–P5. The merged changes are ancestors of both [0.5.2](https://github.com/OpenCoven/coven/releases/tag/v0.5.2) and [0.5.3](https://github.com/OpenCoven/coven/releases/tag/v0.5.3). Chat still starts the CLI for each run. Proving the daemon’s pointer, notice delivery or stream cursor survives a client switch would require exercising those interfaces directly from the clients.

P6 depends on [trusted context admission](https://github.com/OpenCoven/coven/issues/1137). [Recall](../recall.md) adds a quote only when a person chooses it. A saved note does not grant access to a project or authorize automatic context.
