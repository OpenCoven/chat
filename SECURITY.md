# Security policy

## Supported versions

OpenCoven Chat is pre-1.0 and ships from a single release line. Only the most recent published
release receives security fixes. Older tags aren't patched, so upgrade to the latest release before
you report an issue.

| Version | Supported |
| --- | --- |
| Latest release | :white_check_mark: |
| Any earlier tag | :x: |

## Scope

Report vulnerabilities in the OpenCoven Chat desktop client, its packaged release artifacts, or
this repository's build and release automation here. Chat runs your installed Coven CLI, and
first-run setup installs it from `OpenCoven/coven`.

- Vulnerabilities in the Coven CLI, its daemon, or the engine it installs belong in
  [`OpenCoven/coven`](https://github.com/OpenCoven/coven/security).
- Cave is a separate app: report its vulnerabilities in
  [`OpenCoven/coven-cave`](https://github.com/OpenCoven/coven-cave/security).

In either repository, use its private vulnerability reporting rather than a public issue.

OpenCoven Chat does not persist authenticated conversation bodies in IndexedDB, `localStorage`, or `sessionStorage`. The window keeps only your selected familiar and your Settings choices in `localStorage`: display preferences, whether the familiar list is pinned, and the harness, model, reasoning and speed your messages ask for. Desktop window drafts stay in memory; native iPhone storage is described below. On Windows the window turns WebView2's general autofill off, and every text field is marked `autocomplete="off"`, so what you type is not kept in the web view's own autofill data either. Versions before v0.0.9 left that autofill on, so each time Chat starts on Windows it clears the web view's saved autofill data. It clears nothing else: your selected familiar and Settings stay. The desktop host keeps the following in Chat's local app data folder (on macOS, `~/Library/Application Support/ai.opencoven.chat`):

- **Recall.** Each familiar’s local SQLite library contains sensitive search tokens, source identifiers, grouping labels, notes and retraction records. Recall reads excerpts from the saved transcripts. Rebuilding the index preserves user edits. Deleting the chat removes its Recall library. Quoted text added to a draft is shared with the selected runtime when you send it.
- **Transcripts.** Chat saves one transcript per message you send, as
  `coven-transcripts/<session-id>.jsonl`, so your history survives restarts.
  On macOS and Linux each file is readable and writable only by your user
  account. **Delete chat** removes every transcript the chat is made of.
  Chats deleted in v0.0.5 or earlier left the transcripts of their earlier
  messages behind; Chat removes those once per launch.
- **Handoff records.** `chat-handoffs-v1.json` lists the handoffs Chat sent
  between familiars (#782): which familiars and chats each one linked, when it
  started and how it ended. It holds no brief or reply text; those stay in the
  transcripts. On macOS and Linux only your user account can read it. It keeps
  the newest 200 handoffs. After explicit confirmation, Chat moves a damaged list to a private `chat-handoffs-<uuid>.bak` beside the original. This preserves the original file and its permissions. Chat never reads the backup as active history.
- **Attachments.** Files you attach, and the message sent with them, are kept
  in `coven-attachments/`, up to 64 MiB in total. On macOS and Linux only your
  user account can read them. **Delete chat** removes the attachments of the
  chat's messages. Once per launch, Chat also removes staged folders that no
  saved message names, such as copies left by earlier versions. Your chats
  keep the attached text; only the staged copy goes. The Chat window can read
  a saved copy back only through the card of the message that sent it: it
  names that message and the file's position, and Chat finds the file from its
  own records for the selected familiar's chat, never from a path the window
  supplies. Deleted chats' copies cannot be opened.
- **Companion credentials.** The iPhone companion's certificate and key, its
  bearer token, and its send receipts live in a private `iphone-companion/`
  folder.
- **Missions.** For each mission you send from Chat, a private `coven-missions/`
  folder keeps the keys Chat needs to learn its outcome after a restart: the
  mission's id, the familiar it was sent to and that familiar's revision, and the
  Coven owner that accepted it. It keeps no title, prompt, project path or
  result; Chat reads those from Coven. On macOS and Linux only your user account
  can read it. Removing a finished mission removes its record. The files and
  folders a mission may read are not in that record either. To let you choose
  them, Chat lists names, never contents, and only inside the familiar's own
  projects. It leaves out links, `.git` and `.env` files.

Familiar chats run with the desktop user's filesystem and command permissions. Chat uses the same policy for messages sent from the window and from a paired iPhone. Pairing links allow their holders to read conversations and start these runs. **Forget paired phones** rotates the credentials used by all paired phones.

The window has no general keyring API. Installation and Cave credentials remain inaccessible to the window. Native Screen commands keep WorkOS tokens in the OS credential store under the configured client and gateway origin. The window receives account information and machine handles. Only the native host can request and redeem cloud grants. The gateway independently verifies the subscriber and desktop on connection, renewal and periodic rechecks.

Saving a Mac sign-in requires a selected device, an open matching native relay and a system confirmation. Records bind the tailnet, local node and remote node. An index of saved labels and opaque handles supports removal without contacting the Mac. To use a saved sign-in the host asks for explicit approval, rechecks the active peer and socket endpoints and returns the credentials to the viewer for the Apple Remote Desktop challenge. Like typed credentials, the answer is visible to the webview during authentication. Chat clears noVNC’s answer fields after authentication or teardown. JavaScript strings cannot be reliably erased from memory. A compromised renderer during this exchange is a security concern.

The host rechecks reviewed Markdown links before passing a single printable HTTP(S) URL of up to 8,192 bytes with a host and no user information to the system browser. Native Screen account actions also open fixed WorkOS authorization and logout endpoints and the configured hosted account page. A user-supplied WebSocket bridge gets no automatic credentials, cloud headers or keyring access. Credential disclosure, unexpected browser launches, private addresses in diagnostics or conversation data in browser storage are in scope.

## Reporting a vulnerability

> **Warning:** Don't open a public issue for a security problem.

Report vulnerabilities privately through GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability** to open a private security advisory.

This creates a private channel visible only to you and the maintainers. If you can't use GitHub
advisories, contact the maintainers through the security contact listed on the OpenCoven
organization profile.

Include:

- the affected version or commit
- your platform (macOS, Windows, or Linux)
- a description of the impact
- reproduction steps or a proof of concept

## What to expect

- We aim to acknowledge a report within **3 business days**.
- We'll confirm the issue, assess its severity, and keep you updated as we work on a fix.
- Fixes ship in a new release. Once a fix is available, we publish the advisory, crediting you
  unless you ask to stay anonymous.

## Verifying releases

The tag-triggered release workflow builds and publishes every release. Download installers only
from the [Releases page](https://github.com/OpenCoven/chat/releases). Each release includes a
`SHA256SUMS` file that lists every asset by the exact name GitHub serves it under, such as
`OpenCoven.Chat_0.0.5_x64-setup.exe`. If your browser renamed a download, rename it back first.
Then, in the folder that holds the installer and `SHA256SUMS`, run:

```bash
shasum -a 256 -c --ignore-missing SHA256SUMS
```

On Windows, check both the checksum and the Authenticode signature. The [v0.1.8 release](https://github.com/OpenCoven/chat/releases/tag/v0.1.8) includes signed and timestamped `.exe` and `.msi` installers. Windows installers through v0.1.3 were unsigned. Check the release notes for your version.

In PowerShell, set `$installer` to the exact filename you downloaded. This example checks the v0.1.8 setup wizard.

```powershell
$installer = '.\Coven.Chat_0.1.8_x64-setup.exe'
Get-FileHash -Algorithm SHA256 -LiteralPath $installer
Get-AuthenticodeSignature -LiteralPath $installer | Format-List Status, SignerCertificate, TimeStamperCertificate
```

Compare the hash with the matching line in `SHA256SUMS`. For a signed release, look for `Valid` and check the publisher and timestamp certificate. If the signature is missing or invalid, the publisher is unfamiliar, or Windows warns you about the installer, stop and verify the download before proceeding.

- **macOS:** the app and disk images are signed and notarized.
- **Linux:** the `.AppImage` and `.deb` are not signed.

On Linux, check the download against its line in `SHA256SUMS`.

> **Warning:** Treat a macOS build that isn't signed and notarized, or any download whose hash
> doesn't match its `SHA256SUMS` line, as untrusted.

The app updates itself only when you choose **Restart to update** under **Settings › About**. It reads one feed, the `latest.json` on the `updater` release of this repository, over HTTPS. It installs only an update whose signature verifies against the public key built into the app, and it waits while a reply is running. Published versions through v0.1.2 have no updater and do not update themselves; install a release containing this feature by hand.

## iPhone companion boundary

The optional companion listener is off when the desktop app launches, and stays off until you
explicitly enable it on the desktop. It exposes a narrow, authenticated HTTPS API on a private IPv4
interface.

- The listener refuses browser Origin requests and redirects.
- The phone pins the paired certificate before it sends its random bearer and keeps the pairing in device-only Keychain storage. Native drafts and recent history use complete iOS Data Protection and backup exclusion; recent history expires after seven days and is evicted to stay within a 20 MiB total store budget. The browser storage prohibition above is unchanged.
- Phone cache partitions bind the installation, trusted host, authorization identity, familiar and exact conversation. Discovery never supplies trust. Forget/reinstall/confirmed revocation purge the appropriate phone data; offline caches cannot learn about host deletion or revocation until reconnection.
- Phone Privacy can remove persisted conversation/draft bodies while retaining device credentials and minimal unresolved-operation metadata. Before dispatch, the phone saves the original request ID, destination and payload digest. Relaunch reconciles that identity without automatically resending. Corrupt, full or unavailable recovery storage blocks dispatch instead of forgetting an uncertain request. Clearing downloaded history preserves drafts and recovery metadata; cleanup failures stay visible.
- Desktop credentials and durable idempotency receipts use private app storage.
- Revoking phones rotates the bearer and closes existing connections.
- Discovery records contain only a candidate endpoint and a public fingerprint, never a token.
- The test-only `companion-fixture` Cargo feature is not enabled in releases.
