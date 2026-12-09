# Roadmap

> **Status (2026-12-09).** Each issue’s latest owner update takes precedence over this roadmap. Refresh the release section when the candidate or its publication status changes.

This page is for maintainers and agents. It is the plan: what has shipped, what the next
release is, and what each open item is waiting on. It links each issue instead of copying
it. The September 2026 conformance log that used to live here is archived in
[`archive/2026-09-conformance-log.md`](archive/2026-09-conformance-log.md).

Run the [agent preflight](agents/preflight.md) to refresh issue ownership and PR evidence before selecting work.

Run budgets shipped in v0.1.4 and v0.1.5. Published-runtime verification completed [#652](https://github.com/OpenCoven/chat/issues/652).

Published Chat v0.1.5 reopened the original attachment on macOS, Windows and Ubuntu, completing [#700](https://github.com/OpenCoven/chat/issues/700). [Cave acceptance record](https://github.com/OpenCoven/coven-cave/issues/4781#issuecomment-7289900541)

## Shipped

The latest release is **v0.1.6** (2026-12-06). ChatGPT familiars retry a refused connection
and say why a send failed, using Coven Code engine 0.9.4, which setup installs by version and
digest ([#760](https://github.com/OpenCoven/chat/pull/760)). Familiar portraits appear in the
**Add context** picker and the inspector, Windows included
([#761](https://github.com/OpenCoven/chat/pull/761), [#762](https://github.com/OpenCoven/chat/pull/762)).
[#766](https://github.com/OpenCoven/chat/issues/766) closed on 2026-12-07 with the published
release, updater manifest and installer receipts verified at `43fb2c1c`
([verification record](verification/2026-12-06-release-v0.1.6.md)). Coven 0.5.2 still pins
engine 0.9.3, so setup asks for 0.9.4 by version until
[coven#1890](https://github.com/OpenCoven/coven/issues/1890) lands Coven's own pin.

**v0.1.5** and **v0.1.4** shipped on 2026-11-30. Every release is listed, with what changed and
its verification record, in [`release-notes/README.md`](release-notes/README.md).

## Next release

**v0.1.7** is in preparation: [#811](https://github.com/OpenCoven/chat/issues/811) is the
release issue, and [#812](https://github.com/OpenCoven/chat/pull/812) sets the version and notes,
cut from `main` at `cc058b7c`. Its scope is every merge since v0.1.6 up to that commit, led by
the inset shell ([#804](https://github.com/OpenCoven/chat/pull/804)). The fixes under **Open
pull requests** below are not in it.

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

Every open PR not named above.

| PR | Draft | For | Waiting on |
| --- | --- | --- | --- |
| [#801](https://github.com/OpenCoven/chat/pull/801) | no | [#797](https://github.com/OpenCoven/chat/issues/797) | Review. Chat dates in local time everywhere |
| [#802](https://github.com/OpenCoven/chat/pull/802) | no | [#798](https://github.com/OpenCoven/chat/issues/798) | Review. A familiar's first chat says it is starting while it answers |
| [#805](https://github.com/OpenCoven/chat/pull/805) | no | [#796](https://github.com/OpenCoven/chat/issues/796) | Review. The Missions tab follows the connection state |
| [#807](https://github.com/OpenCoven/chat/pull/807) | no | [#806](https://github.com/OpenCoven/chat/issues/806) | Review. Restore chat keeps the restored familiar selected |
| [#814](https://github.com/OpenCoven/chat/pull/814) | no | [#810](https://github.com/OpenCoven/chat/issues/810) | Review. The contrast tests read colours once transitions settle |
| [#815](https://github.com/OpenCoven/chat/pull/815) | no | [#809](https://github.com/OpenCoven/chat/issues/809) | Review; `ci:full`. Plainer delete, Missions and screen-address wording |
| [#816](https://github.com/OpenCoven/chat/pull/816) | no | [#808](https://github.com/OpenCoven/chat/issues/808) | Review. Familiar rows tell screen readers which familiar is responding or holds a draft |
| [#781](https://github.com/OpenCoven/chat/pull/781) | no | [#780](https://github.com/OpenCoven/chat/issues/780) | Review |
| [#787](https://github.com/OpenCoven/chat/pull/787) | no | [#782](https://github.com/OpenCoven/chat/issues/782) | Conflicts with `main`; #782 also waits on a decision and a person |
| [#788](https://github.com/OpenCoven/chat/pull/788) | no | (none) | A README update: rebase its visual changes on `main` and keep the published v0.1.6 link ([review](https://github.com/OpenCoven/chat/pull/788)) |
| [#778](https://github.com/OpenCoven/chat/pull/778), [#786](https://github.com/OpenCoven/chat/pull/786) | yes | [#776](https://github.com/OpenCoven/chat/issues/776), [#783](https://github.com/OpenCoven/chat/issues/783) (both closed) | Their owners finish them under a new issue or close them |
| [#707](https://github.com/OpenCoven/chat/pull/707), [#743](https://github.com/OpenCoven/chat/pull/743) | yes | [#692](https://github.com/OpenCoven/chat/issues/692) | The #707 owner resolves five conflicts with main. The #743 owner then reapplies the reconnect fix and reruns both iPhone UI flows with the #678 waits. #692 still needs the engine change from coven-code#631 and physical-device evidence. [Failed run and owner handoff](https://github.com/OpenCoven/chat/pull/743#issuecomment-7438143667) |
| [#730](https://github.com/OpenCoven/chat/pull/730), [#733](https://github.com/OpenCoven/chat/pull/733) | yes | [#155](https://github.com/OpenCoven/chat/issues/155) | The producer's local-inference runtime and installed qualification |

## Later

| Issue | What it is | Waiting on |
| --- | --- | --- |
| [#612](https://github.com/OpenCoven/chat/issues/612) | The mobile experience upgrade: remote access, photos, share-to-compose, alerts | Coven's mobile transport, a relay and APNs operator, a phone check |
| [#154](https://github.com/OpenCoven/chat/issues/154), [#155](https://github.com/OpenCoven/chat/issues/155) | Familiar missions, then optional cloud execution | The producer-owned mission binding in Coven and coven-agents, and Val's staging decision |
| [#573](https://github.com/OpenCoven/chat/issues/573) | Asking for permission, back on | Its go-ahead and Val's hand rows |
