# Release notes

Each published desktop version has a notes file named after its tag. The release workflow publishes that file with the installers. For later corrections, merge the source change and apply the file to the existing release. [Release procedure](../releasing.md)

`node scripts/release-notes.mjs` checks every file, and `node scripts/release-notes.mjs <tag>`
checks one. `src/release-notes.test.ts` runs the same check in CI.

The [rolling updater feed](updater.md) has its own downloader guidance. Apply that file to the `updater` release when its description changes.

## Releases

Newest first. Every release so far is a pre-release, because the major version is `0`.

| Release | Published | What changed | Verification record |
| --- | --- | --- | --- |
| [v0.1.17](v0.1.17.md) | Not yet published | The familiars sidebar stays pinned and is easier to search, Chat keeps your place while replies arrive, and failed sends, saves and archives say why and are easier to retry. | None yet |
| [v0.1.16](v0.1.16.md) | Not yet published | The message box fits long lines, typing with an input method no longer stops a reply by accident, **Find** keeps your place, long saved files open page by page, and familiars show their Order emblem. | None yet |
| [v0.1.15](v0.1.15.md) | 2026-12-31 | Connect an iPhone over Tailscale and optionally restore access when Chat opens. | [Published installer verification](../verification/2026-12-31-release-v0.1.15.md) |
| [v0.1.14](v0.1.14.md) | 2026-12-31 | Long replies arrive more smoothly, Chat keeps following a reply when it should, and it says when Coven is slow instead of asking you to install it. The Linux AppImage takes Japanese input, and setup installs Coven 0.5.5. | [Published installer verification](../verification/2026-12-31-release-v0.1.14.md) |
| [v0.1.13](v0.1.13.md) | 2026-12-31 | A new look, **Screen** lists the Macs on your Tailscale network, and Chat keeps your place, draft and files when a reply stops or fails. The Mac app menu can install an update, and Chat works with Coven 0.5.5. | [Published installer verification](../verification/2026-12-31-release-v0.1.13.md) |
| [v0.1.12](v0.1.12.md) | 2026-12-17 | One familiar can hand work to another, Missions can be sent to Coven 0.5.3, and Recall filters by your own days. | [Published installer verification](../verification/2026-12-17-release-v0.1.12.md) |
| [v0.1.11](v0.1.11.md) | 2026-12-16 | Recall and Missions are redesigned, a message can run for 30 minutes, typing stays quick in long chat lists, and setup headings work with Linux screen readers. | [Published installer verification](../verification/2026-12-16-release-v0.1.11.md) |
| [v0.1.10](v0.1.10.md) | 2026-12-14 | Chat checks Coven compatibility, fixes Fedora startup and preserves the transcript when restoring a chat. | [Published installer verification](../verification/2026-12-14-release-v0.1.10.md) |
| [v0.1.9](v0.1.9.md) | 2026-12-13 | Chat loads session lists larger than 16 MiB. Recall searches earlier conversations, and Screen connects to a Mac over Tailscale. | [Published installer verification](../verification/2026-12-13-release-v0.1.9.md) |
| [v0.1.8](v0.1.8.md) | 2026-12-11 | VoiceOver no longer finds a second, invisible **Show inspector** button on macOS | [Published installer verification](../verification/2026-12-11-release-v0.1.8.md) |
| [v0.1.7](v0.1.7.md) | 2026-12-10 | A new window layout: one rounded card, a familiar list that folds to its avatars and pins open, chat actions in the details panel, and the remote screen as a **Screen** tab | [Published installer verification](../verification/2026-12-10-release-v0.1.7.md) |
| [v0.1.6](v0.1.6.md) | 2026-12-06 | ChatGPT familiars retry a refused connection and say why a send failed (engine 0.9.4); familiar portraits in the picker and inspector | [Published installer verification](../verification/2026-12-06-release-v0.1.6.md) |
| [v0.1.5](v0.1.5.md) | 2026-11-30 | Continue an older conversation after upgrading | [Published installer results](https://github.com/OpenCoven/chat/issues/747#issuecomment-7289413321) |
| [v0.1.4](v0.1.4.md) | 2026-11-30 | Coven Code chats get a model-round allowance and continue from saved work (Coven 0.5.2, engine 0.9.3); signed Windows installers | [2026-11-30](../verification/2026-11-30-release-v0.1.4.md) |
| [v0.1.3](v0.1.3.md) | 2026-11-22 | Updates itself; full access for chats signed in with a Claude subscription (Coven engine 0.9.1) | [2026-11-22](../verification/2026-11-22-release-v0.1.3.md) |
| [v0.1.2](v0.1.2.md) | 2026-11-14 | Coven Chat branding; functional, scrollable Settings; composer and saved-chat fixes; Windows clears old autofill entries | [2026-11-14](../verification/2026-11-14-release-v0.1.2.md) |
| [v0.1.1](v0.1.1.md) | 2026-11-11 | Aligns the released source with its conformance authority; carries v0.1.0's full-access chats | none |
| [v0.1.0](v0.1.0.md) | 2026-11-11 | Familiar chats run with full access; **Settings › Access** explains it | none; native acceptance [run 43023336301](https://github.com/OpenCoven/chat/actions/runs/43023336301) |
| [v0.0.9](v0.0.9.md) | 2026-11-09 | Five fixes the native acceptance lane found in v0.0.8, including Windows autofill | [2026-11-09](../verification/2026-11-09-release-v0.0.9.md) |
| [v0.0.8](v0.0.8.md) | 2026-11-04 | Fixes the Linux AppImage on newer distributions | [2026-11-04](../verification/2026-11-04-release-v0.0.8.md) |
| [v0.0.7](v0.0.7.md) | 2026-10-25 | Rebuilt from current source; the app is unchanged from v0.0.6 | [2026-10-25](../verification/2026-10-25-release-v0.0.7.md) |
| [v0.0.6](v0.0.6.md) | 2026-10-20 | Adds **Settings › Model** | [2026-10-20](../verification/2026-10-20-release-v0.0.6.md) |
| [v0.0.5](v0.0.5.md) | 2026-10-14 | First Windows build; setup can create your first familiar | none |
| [v0.0.4](v0.0.4.md) | 2026-10-14 | Chat sets itself up: installs Coven and its engine, signs you in | none |
| [v0.0.3](v0.0.3.md) | 2026-10-11 | Easier-to-read replies, failure reasons kept in the chat, iPhone pairing | none |
| [v0.0.2](v0.0.2.md) | 2026-10-07 | The first public release | none |
| [v0.0.1-demo.1](v0.0.1-demo.1.md) | 2026-09-02 | A demo of the chat design with sample data; not the app, historical demo | none |

There is no v0.0.1 release. Its tag exists, but the release run stopped at the signing gate, so
nothing was published ([`docs/releasing.md`](../releasing.md)).

## Writing a release's notes

Write for the person deciding whether to install. Lead with what changes for them, use the
names they see in the window (in bold), and say what they have to do differently, if anything.
Leave out how it was built and tested unless it changes what they get; the verification record
holds that.

Start from this template. The check enforces the title, the **Before you install** section, the
`SHA256SUMS` instructions, that every installer filename carries this version, and the full
changelog line at the end. The rest is judgment.

```markdown
# Coven Chat vX.Y.Z

One or two sentences on what changes for someone who installs this. For a patch, name the
release it follows and say whether updating is optional.

## A heading people can scan, such as "Fixed: Windows kept typed text"

What's new or fixed, in the window's words. One section per change worth a heading; group
small fixes under "Also fixed".

## Before you install

- Link each manual installer and checksum list using its published asset name. Explain which processor or package format to choose and how to install it.
- Include release-specific known limitations and recovery steps, such as how to reopen the app after an interrupted update.
- Describe signed Windows installers as Authenticode-signed. Include the Check for updates action when enabled, or tell users to install the new package manually when it is disabled.
- Platforms and installers: macOS (Apple silicon, Intel), Windows x64, Linux x64.
- Signing: macOS signed and notarized; describe the actual Windows signing status for this tag and any relevant SmartScreen steps.
- Updates: whether this release updates itself. While the updater is off, say to download
  newer versions from the Releases page.
- Works with: the Coven and engine versions it was tested with, and the iPhone companion
  builds that work with it.
- Checking a download against `SHA256SUMS`, with an example filename for this version, such as
  `Coven.Chat_X.Y.Z_aarch64.dmg`.

**Full changelog:** [vA.B.C...vX.Y.Z](https://github.com/OpenCoven/chat/compare/vA.B.C...vX.Y.Z)
```

The full changelog line compares with the previous release that has notes here, and it is the
file's last line. The first public release, v0.0.2, has none.

## Historical drafts

The [unreleased v0.0.10 draft](../design-audits/2026-11-10-unpublished-v0.0.10-draft.md) is retained from earlier local work. Its wording is historical; it does not describe a published release or define a release target.
