# Roadmap

> **Status (2027-01-02).** Each issue’s latest owner update takes precedence over this roadmap. Refresh the release section when the candidate or its publication status changes.

Use this plan to distinguish published features, work on main and remaining acceptance checks. See the [September conformance log](archive/2026-09-conformance-log.md) for the earlier consolidation work.

Run the [agent preflight](agents/preflight.md) to refresh issue ownership and PR evidence before selecting work.

Run budgets shipped in v0.1.4 and v0.1.5. Published-runtime verification completed [#652](https://github.com/OpenCoven/chat/issues/652).

Published Chat v0.1.5 reopened the original attachment on macOS, Windows and Ubuntu, completing [#700](https://github.com/OpenCoven/chat/issues/700). [Cave acceptance record](https://github.com/OpenCoven/coven-cave/issues/4781#issuecomment-7289900541)

## Next: v0.1.17, after v0.1.16

**v0.1.16** is merged and tested but not published. It collects 29 reviewed fixes and the [Order emblems](https://github.com/OpenCoven/chat/issues/1142). Val publishes it by pushing the tag; the commands are on [#1229](https://github.com/OpenCoven/chat/issues/1229).

**v0.1.17** collects the fixes opened after that list was made, and the [familiars sidebar](https://github.com/OpenCoven/chat/issues/1238) work. [#1376](https://github.com/OpenCoven/chat/issues/1376) lists the 45 pull requests, what was repaired in review and what was tested. It's merged and has passed all six installers and the Debian upgrades. Val publishes it too, after v0.1.16; the commands are on #1376.

[#1375](https://github.com/OpenCoven/chat/issues/1375) tests Coven’s next release beside Chat v0.1.15, the newest published Chat. Publishing a newer Chat before that finishes may mean repeating the test.

Fixes opened later wait for v0.1.18. Open desktop work is tracked in [#1020](https://github.com/OpenCoven/chat/issues/1020).

**Held:** #1078, #1086, #1132, #1143, [following again on some wheel scrolls](https://github.com/OpenCoven/chat/pull/1152), and #1084’s virtualized list. #575, #707 and #743 wait for their own decisions.

## Settled decisions

Val settled these on 2026-12-16: handoff results return only through **Add result to message**, only people start handoffs, one run at a time, and old records stay as they are (#782); Chat doesn't restart a one-message legacy chat on its own (#870); the [design review](https://github.com/OpenCoven/chat/issues/533) values stay.

## Shipped

GitHub published [v0.1.14](https://github.com/OpenCoven/chat/releases/tag/v0.1.14) on December 31. Setup installs Coven 0.5.5 (#1161). Long replies arrive more smoothly (#1138), Chat [keeps following a reply](https://github.com/OpenCoven/chat/issues/1131), says [when Coven is slow](https://github.com/OpenCoven/chat/issues/1141), no longer [hangs quick commands on a Mac](https://github.com/OpenCoven/chat/issues/1146), and [takes Japanese input in the AppImage](https://github.com/OpenCoven/chat/issues/1150). [Release verification](verification/2026-12-31-release-v0.1.14.md)

GitHub published [v0.1.13](https://github.com/OpenCoven/chat/releases/tag/v0.1.13) on December 31. It brings the new look (#1095), finds Macs on your Tailscale network in **Screen** (#1006), keeps your place, draft and files when a reply stops or fails, updates from the Mac app menu (#1008), and works with [Coven 0.5.5](https://github.com/OpenCoven/chat/issues/1159). Setup gets past [files in use on Windows](https://github.com/OpenCoven/chat/issues/1121) and [a Coven that's still starting](https://github.com/OpenCoven/chat/issues/1134). [Release verification](verification/2026-12-31-release-v0.1.13.md)

GitHub published [v0.1.12](https://github.com/OpenCoven/chat/releases/tag/v0.1.12) on December 17. One familiar can hand work to another (#782), Missions are sent in Coven 0.5.3’s format (#967), Recall filters by your own days and returns to the result you were reading (#944), and typing and streaming repeat less work (#972). It also has three window fixes (#799) and accepts large active databases during setup on a Mac (#992). No mission has been seen to finish with a report yet. [Release verification](verification/2026-12-17-release-v0.1.12.md)

GitHub published [v0.1.11](https://github.com/OpenCoven/chat/releases/tag/v0.1.11) on December 16. It redesigns Recall and Missions (#944), lets a message run for 30 minutes (#968), keeps typing quick in long chat lists (#893), handles damaged mission dates (#894) and exposes the AppImage's setup headings to screen readers (#962). Read-only missions still can't run. [Release verification](verification/2026-12-16-release-v0.1.11.md)

GitHub published [v0.1.10](https://github.com/OpenCoven/chat/releases/tag/v0.1.10) on December 14. Chat selects compatible Coven 0.5.3 installations, uses Fedora’s system Wayland client and preserves restored transcripts. [Release verification](verification/2026-12-14-release-v0.1.10.md)

GitHub published [v0.1.9](https://github.com/OpenCoven/chat/releases/tag/v0.1.9) on December 13. It restores active and archived chats when the session list exceeds 16 MiB. The release also includes Recall, legacy history recovery for marked chats and the Screen tab. Updating does not require deleting history. [Release checks](https://github.com/OpenCoven/chat/actions/runs/49138569509) · [Installed checks](https://github.com/OpenCoven/chat/actions/runs/49140554009)

GitHub published **v0.1.8** as a prerelease on December 11. It fixes a duplicate VoiceOver inspector button on macOS. The release includes both macOS DMGs, Windows MSI and setup installers, Linux AppImage and Debian packages, updater artifacts and checksums. [Downloads](https://github.com/OpenCoven/chat/releases/tag/v0.1.8) · [Verification record](verification/2026-12-11-release-v0.1.8.md)

**v0.1.7** introduced the inset shell and layered familiar rail. [Release notes](release-notes/v0.1.7.md)

## Follow-up checks

Hear a screen reader move through the [published AppImage's setup headings](https://github.com/OpenCoven/chat/issues/962). Follow [Missions support](https://github.com/OpenCoven/chat/issues/155). Keep Coven 0.5.3 installed. A database it has opened may no longer work with 0.5.2.

[Missions on Coven 0.5.3](https://github.com/OpenCoven/chat/issues/967) send `r0-read.2` with the files and folders you choose. Sending, running, cancelling, restarting and each refusal were checked against the published daemon with the network blocked. A finished report needs a paid model run that Val approves. Coven can't yet settle a mission that ended any other way, so it keeps that familiar's place in the project: [Coven #1313](https://github.com/OpenCoven/coven/issues/1313#issuecomment-7765700985). [What was checked](verification/2026-12-16-missions-scoped-read.md)

[Legacy retry handling](https://github.com/OpenCoven/chat/pull/909) landed after v0.1.9. Verify [Screen on two physical Macs](https://github.com/OpenCoven/chat/issues/818#issuecomment-7651240978) and the outstanding accessibility checks separately.

The [desktop sweep](https://github.com/OpenCoven/chat/issues/793) also delivered local calendar dates, first-reply status, clearer Missions guidance, restored-chat selection, setup scrolling and a single Settings control in the compact familiar list. Earlier verification covered [cancellation, engine setup and restart](https://github.com/OpenCoven/chat/issues/824#issuecomment-7631056826) and [Linux native acceptance](https://github.com/OpenCoven/chat/issues/838#issuecomment-7631132312).

## Decisions for Val

| Work | Decision |
| --- | --- |
| [iPhone fixes](https://github.com/OpenCoven/chat/issues/692) | [#1374](https://github.com/OpenCoven/chat/pull/1374) combines #865, #896 and #907 and has passed full CI. Merging it uploads one TestFlight build, so decide whether to go ahead. |
| [Permission asking](https://github.com/OpenCoven/chat/issues/573) and [draft #575](https://github.com/OpenCoven/chat/pull/575) | Keep asking off until Val authorizes qualification. |
| [Runtime migration](https://github.com/OpenCoven/chat/issues/839) | Decide the replacement, default and rollback with the [runtime owner](https://github.com/OpenCoven/coven/issues/1994). Preserve desktop and paired-mobile sessions, permissions and saved tool results across restarts. |
| [Mission review](https://github.com/OpenCoven/chat/issues/154) and [local execution](https://github.com/OpenCoven/chat/issues/155) | Require an authorized build, rollback operator and budget window before staging. The producer must certify the [local runtime tuple](https://github.com/OpenCoven/coven/issues/1608). Verify remote principal, revision and usage receipts separately. |
| [iPhone menu](https://github.com/OpenCoven/chat/issues/640) | Confirm whether to revisit the closed #645. The [failed tap](https://github.com/OpenCoven/chat/issues/640#issuecomment-7653870783) reached neither the action nor the sheet. |
| [Windows signing](https://github.com/OpenCoven/chat/issues/411) | Decide whether to keep the PFX fallback. Both v0.1.8 installer signatures and timestamps [verified](https://github.com/OpenCoven/chat/issues/411#issuecomment-7650075336). |

## Checks that need an operator

| Work | Next observation |
| --- | --- |
| [Familiar rows](https://github.com/OpenCoven/chat/issues/808) and [drawers](https://github.com/OpenCoven/chat/issues/851) | A VoiceOver user checks activity and unsent draft announcements, completed replies behind each drawer and Escape focus restoration. On the [installed Debian candidate](https://github.com/OpenCoven/chat/issues/829#issuecomment-7648236289), Orca announced the width and resize keys on first focus. |
| [Surface claims](https://github.com/OpenCoven/chat/issues/780) | Confirm that a real Claude Code session rooted in Chat records an edit in the primary ledger. |
| [Installers](https://github.com/OpenCoven/chat/issues/520), [link review](https://github.com/OpenCoven/chat/issues/515), [setup headings](https://github.com/OpenCoven/chat/issues/962) and [two Macs](https://github.com/OpenCoven/chat/issues/818) | Use [Checks that need a person](verification/checks-for-a-person.md): one page, shortest first, about two and a half hours in all. It also has the VoiceOver checks above, the iPhone away from Wi-Fi and a real Antigravity account. |
| [Updater](https://github.com/OpenCoven/chat/issues/539) | The published v0.1.14 [updated itself to v0.1.15](https://github.com/OpenCoven/chat/actions/runs/53054598626) from inside the window on both Macs, both Windows installers, Debian and the AppImage, and kept its chats. The historical v0.1.3 “Up to date” observation remains open. |
| [iPhone pairing](https://github.com/OpenCoven/chat/issues/465) and [mobile program](https://github.com/OpenCoven/chat/issues/612) | Run the five physical checks on TestFlight 0.3.0 (1910) with Chat v0.1.3. Remote access, media, sharing and notifications also need [mobile transport](https://github.com/OpenCoven/coven/issues/1744), relay and APNs configuration. |

## Integration and ownership

Use the [runtime verification record](verification/2026-12-12-recall-runtime.md) to check the refreshed draft.

- Handoffs landed in [#787](https://github.com/OpenCoven/chat/pull/787). [Small leftovers](https://github.com/OpenCoven/chat/issues/996) are separate. Never merge [rehearsal #855](https://github.com/OpenCoven/chat/pull/855).
- [Desktop research recovery](https://github.com/OpenCoven/chat/pull/864) landed. Preserve [#707](https://github.com/OpenCoven/chat/pull/707) and [#743](https://github.com/OpenCoven/chat/pull/743) with their owners. Hold [#865](https://github.com/OpenCoven/chat/pull/865) for Val because its production iPhone changes trigger TestFlight. [#692](https://github.com/OpenCoven/chat/issues/692) also needs [engine support](https://github.com/OpenCoven/coven-code/pull/631) and a physical Local Network check.
- [#878](https://github.com/OpenCoven/chat/pull/878) waits for draft restoration after reconnect. Switch-trace-30 retains the [privacy switch investigation](https://github.com/OpenCoven/chat/issues/665). [#880](https://github.com/OpenCoven/chat/issues/880) tracks compact table readiness during desktop package checks.
- The desktop [mission integration](https://github.com/OpenCoven/chat/pull/859) and [owner checks](https://github.com/OpenCoven/chat/pull/863) landed. #778 is reachable by ancestry. #733 closed with four commits outside main. Consult [#155](https://github.com/OpenCoven/chat/issues/155) before resuming that work.
- Check [desktop coordination](https://github.com/OpenCoven/chat/issues/793), [current PRs](https://github.com/OpenCoven/chat/pulls) and the latest claims before changing branches or worktrees.
