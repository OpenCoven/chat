# Familiar handoffs

> **Status (2026-12-06):** Current. Tracks [#782](https://github.com/OpenCoven/chat/issues/782).
> The Coven side is [OpenCoven/coven#1914](https://github.com/OpenCoven/coven/issues/1914).

A person hands work from one familiar to another without leaving Chat. The receiving familiar gets
the brief in its own chat. The sender can see the handoff's status, and when the receiver finishes,
its result can be brought back into the sender's chat with one control.

## What exists before this work

- `@familiar` inserts reference text. It doesn't change the recipient or delegate anything.
- Coven's Calls ledger records familiar-to-familiar calls. Calls the daemon launched never reach a
  terminal state, and none carries a result (coven#1914).
- Chat starts every turn with `coven run`, which can't record a caller.
- Chat runs one turn at a time, across all familiars (`register_run` in `coven_runtime.rs`).

## Design

### A handoff is a turn Chat starts in the receiver's chat

When Chat starts the receiver's turn itself, it already sees the turn's status and final reply, so
the first version doesn't depend on the ledger. When Coven ships `coven run --caller-familiar`
(coven#1914), Chat passes it too, detected from the installed Coven. Cave and the Coven TUI can then
see Chat's handoffs in the ledger. Chat never reports a status the turn itself didn't produce.

### Host side (`src-tauri`)

- `SendInput` gains an optional `handoff: { fromFamiliarId, fromSessionId? }`.
- Before the turn starts, the host checks four things. The sender differs from the receiver. Both
  ids are valid. The sender is a familiar Coven knows. `fromSessionId` is the sender's current
  chat, checked under the same storage lock as the receiver's chat. A stale sender view is refused
  with a message that names **Reopen** in the sidebar.
- The prompt the engine receives starts with one line, `Handoff from <Name> (<id>):`, then a blank
  line and the brief. The host builds that line from Coven's own familiar record, and the review
  dialog shows it. The window mirrors the same template, and tests on both sides pin it.
- Chat's saved input record gains
  `handoff: { from_familiar_id, from_name, from_session_id }`, so the receiver's chat can show
  where the brief came from after a restart.
- `chat_handoffs.rs` keeps `handoffs.json` in Chat's private data folder. It holds ids and outcomes
  only: run id, sender, sender chat, receiver, receiver session, time started and outcome. The
  brief and the result stay in the transcripts. The host writes an entry when the receiver's
  session starts and closes it when the turn ends. Writes are atomic, and the index keeps the
  newest 200 entries.
- `coven_runtime_handoffs { familiarId }` returns the entries in which the familiar is sender or
  receiver, newest first. Each entry adds the brief (from the receiver's saved input), the
  receiver's final reply (up to 16 KiB, flagged when cut short), and a status:
  - `working`: the turn is the active run.
  - `finished`, `failed` or `stopped`: the recorded outcome.
  - `interrupted`: there is no outcome and no active run, because Chat closed mid-turn.
  - `gone`: the receiver's chat was deleted, so there is no transcript to read.

  An unreadable index is an error, never an empty list.

### Window side (`src`)

- **Hand off…** sits in the composer toolbar, next to **Add context**. It opens a dialog with
  two steps.
  1. Choose a familiar, using the same cards as Add context and excluding the current one. Then
     write the **Brief**. It starts with the current draft, including any quoted passages, and is
     never written by Chat.
  2. Review shows the receiver's name and identity, the chat it comes from, and the exact text the
     receiver will get, including the `Handoff from …` line. **Send handoff** sends it, and
     **Back** returns to step 1.

  The dialog refuses with the reason while any run is active. Chat doesn't queue sends.
- Sending opens the receiver's chat and runs the turn there through the ordinary turn path, so
  the run indicator, **Stop**, rail markers and announcements behave as they do for any message.
  The sender's draft is cleared only when the turn starts. If the turn fails, the draft is put
  back in the sender's composer.
- In the receiver's chat, the handoff message carries the label **Handoff from <Name>** and an
  **Open <Name>'s chat** control.
- An inspector **Handoffs** tab lists the familiar's handoffs in both directions. Each one shows
  its status in plain words, the brief, and the result when there is one. It offers
  **Open <Name>'s chat**, and on handoffs this familiar sent, **Add result to message**. That
  control appends the result to this familiar's draft as a quote and never sends it. If the list
  can't be read, the tab says so and offers **Try again**.

### Not in this version

- Results sent back automatically, two runs at once, familiars starting handoffs on their own, and
  rewriting old ledger records. These wait for the owner decisions on #782.
- Remote execution (#154) and missions (#155).

## Verification

- Rust unit tests: the handoff checks and their error strings, the prompt line, the saved input
  record, and the index round trip, including bounds, outcomes and unreadable vs empty.
- vitest: the dialog's two steps and its refusals, the receiver label, and every state in the
  Handoffs tab.
- `app:dev` against a real Coven under a scratch home, recorded in `docs/verification/`.
