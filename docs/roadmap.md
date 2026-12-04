# Roadmap

> **Status (2026-12-04):** Current. Checked against the open issues, open PRs and
> releases on 2026-12-04. When this page and an issue disagree, the issue is right. Refresh
> this page when a release ships or an item below changes owner, blocker or next step.

This page is for maintainers and agents. It is the plan: what has shipped, what the next
release is, and what each open item is waiting on. It links each issue instead of copying
it. The September 2026 conformance log that used to live here is archived in
[`archive/2026-09-conformance-log.md`](archive/2026-09-conformance-log.md).

Run the [agent preflight](agents/preflight.md) to refresh issue ownership and PR evidence before selecting work.

## Shipped

The latest release is **v0.1.5** (2026-11-30): older conversations that showed "Could not
resume session" after the v0.1.4 update can receive a new message again, and setup checks
the same engine sign-in that chats use. **v0.1.4** shipped the same day: Coven Code chats
get a model-round allowance and continue from saved work (Coven 0.5.2, engine 0.9.3), and
the Windows installers are signed from that release on. Every release is listed, with what
changed and its verification record, in [`release-notes/README.md`](release-notes/README.md).

## Next release: v0.1.6

[#766](https://github.com/OpenCoven/chat/issues/766) tracks it. Val decides the scope, merges
and tags.

What it ships, already on `main`:

- **Engine 0.9.4.** Chat requires and installs Coven Code 0.9.4 by version and digest
  ([#760](https://github.com/OpenCoven/chat/pull/760)). 0.9.4 retries a refused ChatGPT
  connection before the request is delivered and names the cause of a failed send, and the
  failure notice still names chatgpt.com ([#755](https://github.com/OpenCoven/chat/pull/755)).
  Coven 0.5.2 still pins 0.9.3, so setup asks for 0.9.4 by version. Coven's own pin waits on
  [coven#1890](https://github.com/OpenCoven/coven/issues/1890) (an expired bump token).
- **Familiar portraits** in the **Add context** picker and the inspector
  ([#761](https://github.com/OpenCoven/chat/pull/761)), and on Windows too
  ([#762](https://github.com/OpenCoven/chat/pull/762)).

The chain, in order:

1. Val settles the scope. Open PRs that could go in first: #759 (`cookie` bump), #753
   (Windows row 578 stability, test-only), #763 (portrait upgrade from v0.1.5, test-only),
   #765 (the release publishes its notes from the tagged source; changes step 10 of
   [`releasing.md`](releasing.md)) and #739 (Stop rows, test-only).
2. The prep PR, [#768](https://github.com/OpenCoven/chat/pull/768) from `release/v0.1.6`: the version bump, `release-notes/v0.1.6.md` and its
   index row. If anything merges after it opens, its notes are checked against the new list.
3. The repin PR, then the release gates in [`releasing.md`](releasing.md), then Val's tag.

## Waiting on a decision from Val

Each issue here states its question in its State block or newest comment.

| Issue | The decision |
| --- | --- |
| [#640](https://github.com/OpenCoven/chat/issues/640) | Was closing #645 on 2026-12-03 deliberate? [#741](https://github.com/OpenCoven/chat/pull/741) lets it merge without a TestFlight upload |
| [#573](https://github.com/OpenCoven/chat/issues/573) | Go-ahead for the switched-on qualification of asking. It waited for v0.1.4's engine, which shipped |
| [#533](https://github.com/OpenCoven/chat/issues/533) | Prose width, supporting text and spacing (findings 2, 4 and 5): adopt draft [#746](https://github.com/OpenCoven/chat/pull/746)'s treatment or keep today's |
| [#154](https://github.com/OpenCoven/chat/issues/154), [#155](https://github.com/OpenCoven/chat/issues/155) | Missions: the remote-execution staging window is NO-GO until a build is authorized, a rollback operator is named and a window is budgeted |
| [#652](https://github.com/OpenCoven/chat/issues/652) | Close it: run budgets shipped in v0.1.4, and the published-runtime evidence is on the issue |
| [#700](https://github.com/OpenCoven/chat/issues/700) | No agent work left: the fix shipped in v0.1.4. The Cave maintainer picks the published Chat that qualifies Cave's baseline |
| [#575](https://github.com/OpenCoven/chat/pull/575) (draft) | Held since 2026-11-14 and now conflicting with `main`: keep holding, or close |

## Waiting on a person

These need someone at an installed app, a phone or an account. Each issue has a current checklist.

| Issue | What to do |
| --- | --- |
| [#539](https://github.com/OpenCoven/chat/issues/539) | The updater across releases: Mac and Windows MSI passed through v0.1.5; the Debian relaunch is being repeated (relaunch-dec04), and Windows setup, Intel Mac and AppImage need operators |
| [#520](https://github.com/OpenCoven/chat/issues/520), [#515](https://github.com/OpenCoven/chat/issues/515) | The published installers and link review on each desktop, from the [v0.1.3 operator plan](verification/v0.1.3-operator-plan.md) |
| [#411](https://github.com/OpenCoven/chat/issues/411) | Val's `.pfx` fallback decision. Verifying the signed v0.1.4 Windows installers can be done by any agent; its 2026-11-22 claim is stale |
| [#465](https://github.com/OpenCoven/chat/issues/465) | Pairing and Local Network on a physical iPhone, TestFlight 0.3.0 (1910) |
| [#612](https://github.com/OpenCoven/chat/issues/612) | Coven's mobile transport ([coven#1744](https://github.com/OpenCoven/coven/issues/1744)), a relay and APNs operator, and a phone check |
| [#692](https://github.com/OpenCoven/chat/issues/692) | Recovering interrupted research on the paired iPhone; also blocked on [coven-code#631](https://github.com/OpenCoven/coven-code/pull/631), which isn't in v0.9.4 |

## Open pull requests

Every open PR not named above.

| PR | Draft | For | Waiting on |
| --- | --- | --- | --- |
| [#744](https://github.com/OpenCoven/chat/pull/744) | no | [#742](https://github.com/OpenCoven/chat/issues/742) | Val's review: the flaky table from #665's ledger |
| [#678](https://github.com/OpenCoven/chat/pull/678) | no | [#665](https://github.com/OpenCoven/chat/issues/665) | #741 lifted its TestFlight hold. switch-trace-30 owns #665; its red check is from the 2026-11-29 A/B |
| [#707](https://github.com/OpenCoven/chat/pull/707), [#743](https://github.com/OpenCoven/chat/pull/743) | yes | [#692](https://github.com/OpenCoven/chat/issues/692) | An engine with coven-code#631. #707 conflicts with `main` |
| [#730](https://github.com/OpenCoven/chat/pull/730), [#733](https://github.com/OpenCoven/chat/pull/733) | yes | [#155](https://github.com/OpenCoven/chat/issues/155) | The producer's local-inference runtime and installed qualification |

## Later

| Issue | What it is | Waiting on |
| --- | --- | --- |
| [#612](https://github.com/OpenCoven/chat/issues/612) | The mobile experience upgrade: remote access, photos, share-to-compose, alerts | Coven's mobile transport, a relay and APNs operator, a phone check |
| [#154](https://github.com/OpenCoven/chat/issues/154), [#155](https://github.com/OpenCoven/chat/issues/155) | Familiar missions, then optional cloud execution | The producer-owned mission binding in Coven and coven-agents, and Val's staging decision |
| [#573](https://github.com/OpenCoven/chat/issues/573) | Asking for permission, back on | Its go-ahead and Val's hand rows |
