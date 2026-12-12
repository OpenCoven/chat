# Familiar handoffs (#782): what was verified

> **Status (2026-12-06):** Current for branch `feat/782-familiar-handoffs`. The hand-run desktop check
> below is still open.

## Real Coven, scratch home

The opt-in probe `installed_native_chat_handoff` in `src-tauri/src/coven_runtime.rs` sends one real
handoff through the host's send path (`send_local`). It ran on macOS with Coven `v0.5.2` (engine
coven-code 0.9.3), through `node scripts/coven-scratch-homes.mjs`. `HOME`, `COVEN_HOME`,
`COVEN_CODE_HOME` and the XDG folders were all scratch, and the scratch home had one exception: a
`Library/Keychains` symlink so the keyless `claude` harness could sign in. The run created two
scratch familiars, `astra` and `cody`, and handed from astra to cody on the `claude` harness.

```sh
COVEN_CHAT_MODEL_SMOKE=1 COVEN_CHAT_SMOKE_SENDER=astra COVEN_CHAT_SMOKE_FAMILIAR=cody \
  COVEN_CHAT_SMOKE_HARNESS=claude \
  <test binary> --ignored installed_native_chat_handoff --nocapture
```

What it proved:

- The receiver replied `astra`. The prompt asked for the id in the first line's parentheses, and
  that id exists only in the line the host adds, so the line reached the engine.
- Chat's saved input record names the sender (`handoff.from_familiar_id`, `from_name`).
- The handoff index (`chat-handoffs-v1.json`) recorded the receiver's session and the outcome
  `completed`.
- `handoffs::list` reports the handoff as `finished`, with the receiver's turn.

The real `~/.coven/engine/current` read `0.9.3` before and after, and the helper reported no change.

## Automated

- `cargo test --lib`: 409 passed, 11 ignored. Clippy with `-D warnings` is clean.
- vitest: `handoff.test.ts`, `handoff-dialog.test.tsx` (dialog and Handoffs tab),
  `chat-app.test.tsx` (the handoff opens the receiver's chat and sends `handoff` with both ids;
  it is refused during a run and toward an archived chat), `chat-layout.test.tsx` (the received
  label, Hand off… from the composer, disabled during a run), `coven-runtime.test.ts` (list
  validation). The full normal suite fails only `phase1-schema-v2-evidence.test.ts`, which fails
  the same way on `main` locally.

## Still to do by hand

Nobody has run `corepack pnpm app:dev` and clicked through Hand off… against a real Coven: this
session could not drive a desktop window. A person should do the following in `app:dev` with two
familiars:

1. Use Hand off… to review and send.
2. Watch the receiver's chat run, then read **Handoff from …** and use its control to open the
   sender's chat.
3. In the sender's Handoffs tab, use **Add result to message**.
4. Restart the app and confirm both chats still show the handoff.

On macOS the `app:dev` WebView writes `~/Library/WebKit/opencoven-chat` and
`~/Library/Caches/opencoven-chat` even under a scratch `HOME`.
