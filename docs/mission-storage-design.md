# Mission records: storage design

Val approved the original version 1 recovery record and the version 2 owner and reviewed-context commitment in #155. Version 2 is implemented in the candidate stacked on #730. Installed qualification and the producer’s local-inference admission are tracked separately. [Chat #155](https://github.com/OpenCoven/chat/issues/155)

## Why Chat has to keep anything

A mission is submitted with an **adoption key**, and Coven derives the mission's id
from it (`mission-` and the first 32 hex digits of its SHA-256). The key is the only
way to resolve a submit whose answer never arrived:

- `coven missions submit` exits 3 when the request may have been applied and no
  answer proved it. Sending the same key again returns the first commit
  (`replayed`), or the same refusal, and never launches twice.
- After restart, Chat reads a mission whose original owner it recorded. A mismatched producer store returns `AUTHORITY_REQUIRED` on an owner-fenced read. A missing retained mission or report may return `NOT_FOUND`. Even after validity expires, this answer leaves the original recovery record intact.

If Chat forgot the key, an unanswered submit would become "nothing happened", which
#155 forbids. A cancel works the same way: its own adoption key makes a repeated
cancel return the same cancellation instead of a second one.

## What a record holds

One record per mission Chat submitted:

| Field | Value | Why |
| --- | --- | --- |
| `adoptionKey` | `chat-mission:<UUID v4>`, made by the native side | Resend or read an unanswered submit |
| `missionId` | Derived from the key; checked against the derivation on every load | Read the mission's view |
| `familiar` | `{ familiarId, rootId, revisionId }`: Chat's roster id and the exact ledger revision the user reviewed | Show the record only under that familiar, and drop any view that names another |
| `principalId` | The producer-issued principal reviewed before submission. An older row may lack it. | Fence dispatch and later operations against that owner |
| `contextDigest` | SHA-256 over the RFC 8785 encoding of the versioned context object, or `null` for a migrated legacy row | Verify the mission ID, principal, familiar root and revision, project, runtime descriptor, ordered scopes and validity before opening the report |
| `phase` | `sending`, `committed` or `terminal` | Decide what to do after a restart |
| `validUntil` | The submit's `validUntil`, 10 minutes after Chat sent it | Limit replay of the in-memory submit |
| `cancelKey` | `null`, or `chat-mission-cancel:<UUID v4>` once the user asks to cancel | Resend an unanswered cancel |
| `createdAt` | When Chat made the record | Order the list, and prune |

It holds **no task body**: no statement, prompt, project path, report, artifact or
usage. Those stay in Coven, and Chat reads them back with `mission.get` when it shows
the mission. A record is a few hundred bytes.

## Where it lives

- `missions-v1.json` in a private `coven-missions/` folder inside Chat's local app
  data folder (`~/Library/Application Support/ai.opencoven.chat` on macOS). The
  folder is mode 0700 and the file 0600 on macOS and Linux, like `iphone-companion/`.
- It is written the way `chat-lifecycle-v1.json` is (`chat_lifecycle::persist`): a
  new temporary file, `sync_all`, a rename into place, then a sync of the folder.
  Writes are serialized by an in-process lock.
- It is read with `symlink_metadata` first, and refused if it is not a regular file.
  Both formats are bounded to 64 KiB and 100 records and validate each ID. A full legacy store keeps its version 1 representation if the version 2 markers would exceed the byte budget. A new mission requires enough space to save its reviewed context before dispatch.
- It is native-only. **The webview never receives an adoption key or a cancel key.**
  It names a mission by `missionId`, and the native side looks up the keys. No
  mission field goes to `localStorage`, `sessionStorage` or IndexedDB, and the
  iPhone companion cannot read the file.

## When it changes

| Moment | Record |
| --- | --- |
| Before `coven missions submit` runs | Written with `phase: "sending"`, the reviewed owner and context digest. If the write fails, nothing is sent. |
| The submit is `committed` or `replayed` | `phase: "committed"`, after checking the original owner and context against the producer view |
| The submit is refused, or exit 1 proves it was never sent | Removed. Nothing was created. |
| The submit exits 3 | Kept as `sending`. The window shows the mission as being checked, and Chat resends with the same key and the same payload while it still has the payload in memory. |
| Chat restarts with a `sending` record | Chat performs an owner-fenced read of a v2 record. A v1 record written before its first acknowledgement lacks an original principal. Chat preserves it and displays its unverified state. |
| A view is terminal | `phase: "terminal"`. The record stays, so the user can see the result after a restart. |
| The user asks to cancel | `cancelKey` is written before `coven missions cancel` runs. An unanswered cancel is resent with it. |
| The user removes a finished mission | Removed. Only terminal records can be removed. |
| Over 100 records | The oldest terminal records with a verified context commitment are removed first. Legacy records are preserved. Chat never drops a record that isn't terminal. If every record is still open, a new submit is refused with a message saying why. |

## When a view doesn't match

Each view Coven returns names its `missionId`, the familiar's `rootId` and
`revisionId`, and the principal. Chat shows a view only when all of them match the
record. When one doesn't match (M-11 b), or a view arrives late for a familiar the
user has moved away from, Chat drops the view and changes nothing.

If Coven answers `NOT_FOUND` for a committed mission, Chat retains the record. Restoring the original setup and choosing **Check again** can recover its view. Results received from requests started before a mismatch cannot replace that state.

## When the file can't be read

If the file is unreadable, too large or malformed, Chat says it can't read its
mission list and leaves the file as it is. The keys in it may be the only way to
learn what happened to a mission, so Chat never overwrites or resets them. It
refuses new submits until the file is readable or the user removes it.

## Opening a report

The native host requests a fresh view using `missions get --expected-principal`. It checks the context commitment before requesting `missions report --expected-principal`. Both responses must match the mission and reviewed principal. The reference, media type, UTF-8 byte length and SHA-256 digest over the JCS-encoded report string must match the artifact metadata. Closing the report clears the displayed Markdown. A missing retained result shows an unavailable message, and the recovery keys remain available.
