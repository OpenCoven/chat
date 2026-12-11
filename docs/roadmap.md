# Roadmap

> **Status (2026-12-11).** Each issue’s latest owner update takes precedence over this roadmap. Refresh the release section when the candidate or its publication status changes.

This page is for maintainers and agents. It is the plan: what has shipped, what the next
release is, and what each open item is waiting on. It links each issue instead of copying
it. The September 2026 conformance log that used to live here is archived in
[`archive/2026-09-conformance-log.md`](archive/2026-09-conformance-log.md).

Run the [agent preflight](agents/preflight.md) to refresh issue ownership and PR evidence before selecting work.

Run budgets shipped in v0.1.4 and v0.1.5. Published-runtime verification completed [#652](https://github.com/OpenCoven/chat/issues/652).

Published Chat v0.1.5 reopened the original attachment on macOS, Windows and Ubuntu, completing [#700](https://github.com/OpenCoven/chat/issues/700). [Cave acceptance record](https://github.com/OpenCoven/coven-cave/issues/4781#issuecomment-7289900541)

## Shipped

GitHub published **v0.1.8** as a prerelease on December 11. It fixes a duplicate VoiceOver inspector button on macOS. The release includes both macOS DMGs, Windows MSI and setup installers, Linux AppImage and Debian packages, updater artifacts and checksums. [Downloads](https://github.com/OpenCoven/chat/releases/tag/v0.1.8) · [Verification record](verification/2026-12-11-release-v0.1.8.md)

**v0.1.7** introduced the inset shell and layered familiar rail. Linux users can resize the inspector with the keyboard, but Orca's spoken width is still under investigation. [Release notes](release-notes/v0.1.7.md) · [Orca issue](https://github.com/OpenCoven/chat/issues/829)

## After v0.1.8

The desktop sweep landed local calendar dates, first-reply status, clearer Missions guidance, restored-chat selection, setup scrolling and a single Settings control in the compact familiar list. Familiar rows now announce responding and unsent-draft states. A VoiceOver listener still needs to check those row names. [Desktop sweep](https://github.com/OpenCoven/chat/issues/793) · [VoiceOver check](https://github.com/OpenCoven/chat/issues/808)

The cancellation, engine setup and restart journeys passed 60 browser cases on main at `3bfdf79d`. Linux native acceptance can fall back to another Ubuntu mirror during installation. Its first attempt installed Orca and launched the published Debian app. The inspector-width speech regression remains open. [Journey results](https://github.com/OpenCoven/chat/issues/824#issuecomment-7631056826) · [Linux results](https://github.com/OpenCoven/chat/issues/838#issuecomment-7631132312) · [Orca investigation](https://github.com/OpenCoven/chat/issues/829)

The runtime migration requires desktop and paired-mobile continuity across upgrades and restarts, including permissions and saved tool results. Its parent rollout owns the replacement runtime and cutover decisions. [Chat migration](https://github.com/OpenCoven/chat/issues/839) · [Runtime rollout](https://github.com/OpenCoven/coven/issues/1994)

## Waiting on a decision from Val

Each issue here states its question in its State block or newest comment.

| Issue | The decision |
| --- | --- |
| [#640](https://github.com/OpenCoven/chat/issues/640) | Was closing #645 on 2026-12-03 deliberate? [#741](https://github.com/OpenCoven/chat/pull/741), merged, lets it merge without a TestFlight upload |
| [#573](https://github.com/OpenCoven/chat/issues/573) | Go-ahead for the switched-on qualification of asking. It waited for v0.1.4's engine, which shipped |
| [#533](https://github.com/OpenCoven/chat/issues/533) | Prose width, supporting text and spacing (findings 2, 4 and 5): adopt draft [#746](https://github.com/OpenCoven/chat/pull/746)'s treatment or keep today's |
| [#154](https://github.com/OpenCoven/chat/issues/154), [#155](https://github.com/OpenCoven/chat/issues/155) | Missions: the remote-execution staging window is NO-GO until a build is authorized, a rollback operator is named and a window is budgeted |
| [#575](https://github.com/OpenCoven/chat/pull/575) (draft) | Held since 2026-11-14 and now conflicting with `main`: keep holding, or close |

## Waiting on a person

These need someone at an installed app, a phone or an account. Each issue has a current checklist.

| Issue | What to do |
| --- | --- |
| [#539](https://github.com/OpenCoven/chat/issues/539) | Apple silicon, Windows MSI, Debian and [Linux AppImage](https://github.com/OpenCoven/chat/issues/539#issuecomment-7438273309) passed through v0.1.5. Nsis-dec04 owns Windows setup. An Intel Mac operator owns that architecture. The historical v0.1.3 current-version check remains open. |
| [#520](https://github.com/OpenCoven/chat/issues/520), [#515](https://github.com/OpenCoven/chat/issues/515) | The published installers and link review on each desktop, from the [v0.1.3 operator plan](verification/v0.1.3-operator-plan.md) |
| [#411](https://github.com/OpenCoven/chat/issues/411) | Both published Windows installer formats passed digest, signature and timestamp verification on v0.1.4 and v0.1.5. Val records the PFX fallback decision before closure. [Installer receipts](https://github.com/OpenCoven/chat/issues/411#issuecomment-7438050333) |
| [#465](https://github.com/OpenCoven/chat/issues/465) | Pairing and Local Network on a physical iPhone, TestFlight 0.3.0 (1910) |
| [#612](https://github.com/OpenCoven/chat/issues/612) | Coven's mobile transport ([coven#1744](https://github.com/OpenCoven/coven/issues/1744)), a relay and APNs operator, and a phone check |
| [#692](https://github.com/OpenCoven/chat/issues/692) | Recovering interrupted research on the paired iPhone; also blocked on [coven-code#631](https://github.com/OpenCoven/coven-code/pull/631), which isn't in v0.9.4 |

The iPhone menu and draft changes from [#678](https://github.com/OpenCoven/chat/pull/678) passed both UI flows on the first main push. Switch-trace-30 owns the separate privacy-switch investigation in [#665](https://github.com/OpenCoven/chat/issues/665). [Simulator results](https://github.com/OpenCoven/chat/actions/runs/47486553504)

## Open pull requests

The desktop sweep issue records integration results. GitHub lists the current PR heads, bases and checks. [Desktop sweep](https://github.com/OpenCoven/chat/issues/793) · [Open PRs](https://github.com/OpenCoven/chat/pulls)

| PR | Draft | For | Waiting on |
| --- | --- | --- | --- |
| [#781](https://github.com/OpenCoven/chat/pull/781) | no | [#780](https://github.com/OpenCoven/chat/issues/780) | Review |
| [#787](https://github.com/OpenCoven/chat/pull/787) | no | [#782](https://github.com/OpenCoven/chat/issues/782) | Owner review, a hand-run of the sender and receiver flow, and the decisions in #782 |
| [#788](https://github.com/OpenCoven/chat/pull/788) | no | (none) | A README update: rebase its visual changes on `main` and keep the published v0.1.6 link ([review](https://github.com/OpenCoven/chat/pull/788)) |
| [#778](https://github.com/OpenCoven/chat/pull/778), [#786](https://github.com/OpenCoven/chat/pull/786) | yes | [#776](https://github.com/OpenCoven/chat/issues/776), [#783](https://github.com/OpenCoven/chat/issues/783) (both closed) | Review #778 with the recovery stack under #155 and #786 with the desktop mission candidate in #746 |
| [#707](https://github.com/OpenCoven/chat/pull/707), [#743](https://github.com/OpenCoven/chat/pull/743) | yes | [#692](https://github.com/OpenCoven/chat/issues/692) | The owners qualify #707 against current main, then recheck the stacked reconnect fix and both iPhone UI flows. #692 still needs the engine change from coven-code#631 and physical-device evidence. [Failed run and owner handoff](https://github.com/OpenCoven/chat/pull/743#issuecomment-7438143667) |
| [#730](https://github.com/OpenCoven/chat/pull/730), [#733](https://github.com/OpenCoven/chat/pull/733) | yes | [#155](https://github.com/OpenCoven/chat/issues/155) | The producer's local-inference runtime and installed qualification |

## Later

| Issue | What it is | Waiting on |
| --- | --- | --- |
| [#612](https://github.com/OpenCoven/chat/issues/612) | The mobile experience upgrade: remote access, photos, share-to-compose, alerts | Coven's mobile transport, a relay and APNs operator, a phone check |
| [#154](https://github.com/OpenCoven/chat/issues/154), [#155](https://github.com/OpenCoven/chat/issues/155) | Familiar missions, then optional cloud execution | The producer-owned mission binding in Coven and coven-agents, and Val's staging decision |
| [#573](https://github.com/OpenCoven/chat/issues/573) | Asking for permission, back on | Its go-ahead and Val's hand rows |
