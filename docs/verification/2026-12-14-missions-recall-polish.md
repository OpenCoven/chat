# Missions and Recall polish: checks for the #944 stack

[#944](https://github.com/OpenCoven/chat/issues/944) polished the inspector's Recall and Missions tabs in fourteen stacked pull requests, [#946](https://github.com/OpenCoven/chat/pull/946) to [#960](https://github.com/OpenCoven/chat/pull/960). The spec is [2026-12-14-missions-recall-polish.md](../superpowers/specs/2026-12-14-missions-recall-polish.md). This record says what was checked on the top of the stack, first at `fd1cb878` and again after an independent review, and what still needs a person.

## Independent review and full CI, December 15

A separate reviewer read the whole stack as one change and reported 15 defects. All are fixed, in [#954](https://github.com/OpenCoven/chat/pull/954) for Recall and [#960](https://github.com/OpenCoven/chat/pull/960) for Missions. The [list](https://github.com/OpenCoven/chat/issues/964#issuecomment-7741550925) says what each one was. The pull requests between them still contain some of those defects, so don't release from a point inside the stack.

[Rehearsal #965](https://github.com/OpenCoven/chat/pull/965) merged the corrected stack with `main` at `1db572af` and passed CI with `ci:full` at `5264bfda`: Rust, web checks, the browser suite, macOS conformance, Windows supervisor behavior, and the MSI, Debian and AppImage packages. Those Rust, Windows and macOS jobs don't run on the stack's own pull requests.

## What ran on `fd1cb878`

All of this ran on macOS, from the owned worktree, with the browser fixture. None of it touched a user profile.

- `corepack pnpm typecheck` and `corepack pnpm lint`: no errors. One warning predates this work, in `src/coven/chat-app.css`.
- `corepack pnpm exec vitest run`: 124 files and 2,092 tests passed, with 109 skipped as usual.
- `corepack pnpm exec playwright test` (Chromium and WebKit): 291 passed, with 3 skipped as usual.
- In `e2e/recall.spec.ts`, each width (1440, 900 and 480 px) and scheme (dark and light) runs with reduced motion. Each one checks for no horizontal overflow and passes the contrast check (`e2e/contrast.ts`) once results settle. While a search is pending, results are dimmed on purpose. The check waits for that dimming to clear.
- `e2e/design-review/inspector.review.ts` captured every reachable Recall and Missions state in dark and light at 1440 and 480 px. The before-and-after pairs are on a private review page linked from each pull request.

The capture script covers 1440 and 480 px, the widths the inspector is designed for. The 900 px drawer width is covered by the Recall journey above, not by screenshots.

## What the installed Coven can reach

This computer has `coven v0.5.3 (engine coven-code 0.9.4, pinned 0.9.3)`. As [the Recall and runtime record](2026-12-12-recall-runtime.md#cli-continuity-and-missions) found, 0.5.3 advertises only the `r0-read.2` mission format. Chat requires `r0-read.1`. On this Coven, the Missions tab can therefore only reach the **This Coven can't run read-only missions** notice (M1). The form, review, cards, recovery and Remove states were checked with the fixture only. Seeing them against a real daemon waits on Coven: a release that can run a read-only mission ([coven#1608](https://github.com/OpenCoven/coven/issues/1608)), and Chat support for the format it offers ([#155](https://github.com/OpenCoven/chat/issues/155)). Coven 0.5.2 did offer `r0-read.1`, but it settled every mission as `authority_unavailable` without running it.

## For a person: the desktop app

Run these in `corepack pnpm app:dev`, with synthetic exchanges in a disposable profile, as the Recall record above describes. Don't use a real profile.

1. **Recall**
   1. Open Recall before any chat. It names what to do first.
   2. Send two messages, then open Recall again. Search a word from the first one. The result shows the local date and time, and the word is highlighted.
   3. Open **Filters**, choose **Last week**, and press Escape. A chip shows the range in words. **Clear all** removes it and returns focus to the search.
   4. Move through results with the arrow keys. Press Enter on one. The original turn opens, and **Latest** returns.
   5. Expand **Memory and context**, then add the quote to the draft. The composer shows it, and nothing is sent.
   6. Pin a note on a result. The memory card shows its type, its state and when it changed.
2. **Missions on 0.5.3**
   1. Open Missions. The notice reads **This Coven can't run read-only missions**, with **Try again**.
   2. If Coven isn't running, the notice reads **Coven isn't ready for missions** instead.

## For a person: VoiceOver

The checklist is posted on #944 as a comment marked needs-human. It covers the Recall header and filters, result navigation and the search summary, the memory editor, the Missions notices, the form counters, the review, the state pills and the Remove confirmation.

## Known gaps

- Exact local-time date filters need a change to `chat_recall.rs`. That decision is open on #944. Until then, Filters compares dates as UTC calendar days, and `docs/recall.md` says so.
- After opening a result in the 900 and 480 px drawer, focus doesn't come back to it. Fixing that touches `chat-layout.tsx`, which waits on [#787](https://github.com/OpenCoven/chat/pull/787).
