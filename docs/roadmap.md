# Roadmap

> **Status (2026-12-16).** Each issue’s latest owner update takes precedence over this roadmap. Refresh the release section when the candidate or its publication status changes.

Use this plan to distinguish published features, work on main and remaining acceptance checks. See the [September conformance log](archive/2026-09-conformance-log.md) for the earlier consolidation work.

Run the [agent preflight](agents/preflight.md) to refresh issue ownership and PR evidence before selecting work.

Run budgets shipped in v0.1.4 and v0.1.5. Published-runtime verification completed [#652](https://github.com/OpenCoven/chat/issues/652).

Published Chat v0.1.5 reopened the original attachment on macOS, Windows and Ubuntu, completing [#700](https://github.com/OpenCoven/chat/issues/700). [Cave acceptance record](https://github.com/OpenCoven/coven-cave/issues/4781#issuecomment-7289900541)

## v0.1.11 candidate

[Release preparation](https://github.com/OpenCoven/chat/issues/964) covers the Recall and Missions redesign (#944), the 30-minute message limit (#968), typing in long chat lists (#893), damaged mission dates (#894) and Linux setup headings (#962). Verify the upgrade from v0.1.10 and the published AppImage's headings before marking the release verified.

## Shipped

GitHub published [v0.1.10](https://github.com/OpenCoven/chat/releases/tag/v0.1.10) on December 14. Chat selects compatible Coven 0.5.3 installations, uses Fedora’s system Wayland client and preserves restored transcripts. [Release verification](verification/2026-12-14-release-v0.1.10.md)

GitHub published [v0.1.9](https://github.com/OpenCoven/chat/releases/tag/v0.1.9) on December 13. It restores active and archived chats when the session list exceeds 16 MiB. The release also includes Recall, legacy history recovery for marked chats and the Screen tab. Updating does not require deleting history. [Release checks](https://github.com/OpenCoven/chat/actions/runs/49138569509) · [Installed checks](https://github.com/OpenCoven/chat/actions/runs/49140554009)

GitHub published **v0.1.8** as a prerelease on December 11. It fixes a duplicate VoiceOver inspector button on macOS. The release includes both macOS DMGs, Windows MSI and setup installers, Linux AppImage and Debian packages, updater artifacts and checksums. [Downloads](https://github.com/OpenCoven/chat/releases/tag/v0.1.8) · [Verification record](verification/2026-12-11-release-v0.1.8.md)

**v0.1.7** introduced the inset shell and layered familiar rail. [Release notes](release-notes/v0.1.7.md)

## Follow-up checks

Follow [AppImage setup heading accessibility](https://github.com/OpenCoven/chat/issues/962) and [Missions support](https://github.com/OpenCoven/chat/issues/155). Keep Coven 0.5.3 installed. A database it has opened may no longer work with 0.5.2.

[Missions on Coven 0.5.3](https://github.com/OpenCoven/chat/issues/967) send `r0-read.2` with the files and folders you choose. Sending, running, cancelling, restarting and each refusal were checked against the published daemon with the network blocked. A finished report needs a paid model run that Val approves. Coven can't yet settle a mission that ended any other way, so it keeps that familiar's place in the project: [Coven #1313](https://github.com/OpenCoven/coven/issues/1313#issuecomment-7765700985). [What was checked](verification/2026-12-16-missions-scoped-read.md)

[Legacy retry handling](https://github.com/OpenCoven/chat/pull/909) landed after v0.1.9. Verify [Screen on two physical Macs](https://github.com/OpenCoven/chat/issues/818#issuecomment-7651240978) and the outstanding accessibility checks separately. Follow [damaged mission timestamps](https://github.com/OpenCoven/chat/issues/894) and [long-list typing](https://github.com/OpenCoven/chat/issues/893) in their own issues.

The [desktop sweep](https://github.com/OpenCoven/chat/issues/793) also delivered local calendar dates, first-reply status, clearer Missions guidance, restored-chat selection, setup scrolling and a single Settings control in the compact familiar list. Earlier verification covered [cancellation, engine setup and restart](https://github.com/OpenCoven/chat/issues/824#issuecomment-7631056826) and [Linux native acceptance](https://github.com/OpenCoven/chat/issues/838#issuecomment-7631132312).

## Decisions for Val

| Work | Decision |
| --- | --- |
| [One-message legacy chats](https://github.com/OpenCoven/chat/issues/870) | Decide when a missing replay marker is enough to restart a chat. A newer interrupted first turn can look the same. |
| [Handoffs](https://github.com/OpenCoven/chat/issues/782) | Choose how results return, who can initiate, whether runs can overlap and whether to rewrite old records. |
| [Design review](https://github.com/OpenCoven/chat/issues/533) and [three UI proposals](https://github.com/OpenCoven/chat/issues/799) | Choose prose width, failure text and spacing. Review setup repetition, tool counts and narrow Settings tabs separately. |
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
| [Installers](https://github.com/OpenCoven/chat/issues/520) and [link review](https://github.com/OpenCoven/chat/issues/515) | Use the [v0.1.3 operator plan](verification/v0.1.3-operator-plan.md) on each desktop. Record browser addresses and focus. |
| [Updater](https://github.com/OpenCoven/chat/issues/539) | Windows NSIS and the historical v0.1.3 “Up to date” observation remain open. Apple silicon, [Intel Mac](https://github.com/OpenCoven/chat/issues/539#issuecomment-7452888756), Windows MSI, Debian and AppImage have upgrade receipts through v0.1.5. |
| [iPhone pairing](https://github.com/OpenCoven/chat/issues/465) and [mobile program](https://github.com/OpenCoven/chat/issues/612) | Run the five physical checks on TestFlight 0.3.0 (1910) with Chat v0.1.3. Remote access, media, sharing and notifications also need [mobile transport](https://github.com/OpenCoven/coven/issues/1744), relay and APNs configuration. |

## Integration and ownership

Use the [runtime verification record](verification/2026-12-12-recall-runtime.md) to check the refreshed draft.

- [#787](https://github.com/OpenCoven/chat/pull/787) stays with chat-80. Preserve the [handoff corrections](https://github.com/OpenCoven/chat/issues/782#issuecomment-7655438828), then complete the human walkthrough and check [daemon completion](https://github.com/OpenCoven/coven/issues/1914). Never merge [rehearsal #855](https://github.com/OpenCoven/chat/pull/855).
- [Desktop research recovery](https://github.com/OpenCoven/chat/pull/864) landed. Preserve [#707](https://github.com/OpenCoven/chat/pull/707) and [#743](https://github.com/OpenCoven/chat/pull/743) with their owners. Hold [#865](https://github.com/OpenCoven/chat/pull/865) for Val because its production iPhone changes trigger TestFlight. [#692](https://github.com/OpenCoven/chat/issues/692) also needs [engine support](https://github.com/OpenCoven/coven-code/pull/631) and a physical Local Network check.
- [#878](https://github.com/OpenCoven/chat/pull/878) waits for draft restoration after reconnect. Switch-trace-30 retains the [privacy switch investigation](https://github.com/OpenCoven/chat/issues/665). [#880](https://github.com/OpenCoven/chat/issues/880) tracks compact table readiness during desktop package checks.
- The desktop [mission integration](https://github.com/OpenCoven/chat/pull/859) and [owner checks](https://github.com/OpenCoven/chat/pull/863) landed. #778 is reachable by ancestry. #733 closed with four commits outside main. Consult [#155](https://github.com/OpenCoven/chat/issues/155) before resuming that work.
- Check [desktop coordination](https://github.com/OpenCoven/chat/issues/793), [current PRs](https://github.com/OpenCoven/chat/pulls) and the latest claims before changing branches or worktrees.
