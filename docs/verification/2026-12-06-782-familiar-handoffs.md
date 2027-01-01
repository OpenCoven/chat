# Familiar handoffs (#782): what was verified

> **Status (2026-12-16):** Current for PR #787. The desktop walkthrough below was driven through the
> accessibility API, not by a person. The short list at the end is what still needs one.

## Real Coven, scratch home (2026-12-06)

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

## Coven 0.5.3 with a local model (2026-12-16)

The same probe passed on Coven `v0.5.3` (engine coven-code 0.9.4) with two new scratch familiars,
`night-owl` and `finch`, on the `coven-code` harness. `ANTHROPIC_BASE_URL` pointed at a stand-in
model on 127.0.0.1, and a `sandbox-exec` profile refused every other network address, so no paid
model ran. The stand-in logged the exact text it was sent: `Handoff from Night Owl (night-owl):`, a
blank line, and the brief. The real `~/.coven/engine/current` read `0.9.4` before and after.

## Desktop walkthrough (2026-12-16)

A debug build of the macOS app ran against the same kind of scratch home, real Coven and engine, and
stand-in model. Controls were read and pressed through the accessibility API.

| Step | Result |
| --- | --- |
| Open **Hand off…** with a draft | The brief starts as the draft |
| Choose Finch, rewrite the brief, review, send | The text the model got matches the review |
| Finch's chat opens and runs it | Shows **Handoff from Night Owl** and a control that opens that chat |
| Back in Night Owl's chat | The draft is still there |
| **Add result to message** | The reply is quoted under the draft; nothing is sent |
| **Hand off…** during a run | Unavailable |
| Hand off to an archived chat | Refused with "Restore Finch’s chat before handing work to it."; the brief is kept |
| Restart the app | Both chats still list the handoff |
| Kill the app during a handoff, then reopen | "Chat closed before it finished" |

It found three faults, each now fixed and tested:

- **Open Finch’s chat** did nothing when that chat was archived. It now opens the archived chat, and
  a familiar that has left Coven gets a message instead.
- The Handoffs tab read its list before the handoff was recorded, so it didn't show "Finch is
  working on it" until the run ended. It now reads again when the turn starts.
- The choice of familiar was announced as "F Finch", with the avatar's initial first.

## Automated (2026-12-16)

- Rust: `cargo test --lib` 521 passed, 15 ignored; clippy with `-D warnings` is clean.
- Unit: the handoff dialog, the Handoffs tab, recovery after a handoff that doesn't start, and the
  chat's own refusals.
- Browser: `e2e/journeys/handing-off.spec.ts` (journey 16) in Chromium and WebKit.

## Still needs a person

1. With VoiceOver on, hand off from one familiar to another and listen to the dialog, the review and
   the Handoffs tab.
2. Do one handoff between two of your own familiars on the model you use, and judge whether the
   receiver understood the brief.

On macOS the app's WebView writes `~/Library/WebKit/opencoven-chat` and
`~/Library/Caches/opencoven-chat` even under a scratch `HOME`.
