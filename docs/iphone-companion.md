# iPhone companion

The iPhone companion, **Coven Chat** on your home screen (source in `apps/ios/ChatCompanion`), connects to a running Mac Chat app on the same private IPv4 network, or over Tailscale from anywhere (see [Connect over Tailscale](#connect-over-tailscale)). Coven runs on the Mac with the same full access and one-run-at-a-time limit as desktop chats. Familiar runs can change files and run commands as the desktop user without per-turn approval. You don't need Cave. This supersedes earlier plans that routed the phone through Cave.

## Connect

1. In Chat on the Mac, open **Settings** (the sliders button, or **Cmd+,**), choose
   **Devices**, then **iPhone companion**.
2. Choose **Turn on companion**. If macOS asks, allow Chat to accept incoming
   connections. Chat listens only on the selected private LAN address.
3. On iPhone, choose **Pair with your Mac** and scan the QR code; the phone
   connects as soon as it reads the code. To use the private pairing link instead, choose
   **Enter pairing link**, paste it and choose **Connect**. A link opened from
   elsewhere fills the field but still waits for **Connect**.

A link grants access to Chat conversations and full-access familiar runs on the Mac. It contains an HTTPS address, a random bearer token and the SHA-256 fingerprint of the Mac's certificate. Before sending credentials, the phone checks that the Mac presents that exact certificate. Bonjour (local network discovery) supplies addresses to try. Credentials stay in the phone's Keychain on that device alone and never sync to your other devices. Native drafts and recent history use protected phone storage as described below. Chat continues to save authoritative history on the Mac.

### Connect over Tailscale

When the Mac is connected to Tailscale, the iPhone companion panel shows
**Connect over**: **Local network** (the default) or **Tailscale**. With
**Tailscale**, Chat listens on the Mac's Tailscale address (`100.64.0.0/10`,
taken only from a `utun` tunnel interface, since carriers use the same range)
and admits only phones with a Tailscale address. The pairing code then carries
that address, so a phone with the Tailscale app on the same tailnet reaches the
Mac from any network. Chat doesn't advertise the Tailscale address over Bonjour,
and iOS doesn't ask for Local Network access for it.

Switching networks moves the listener, so phones paired on the other network
need the new code. The choice is saved. The pinned certificate and bearer token
work the same way on both networks; Tailscale's own access controls decide which
devices can reach the Mac at all.

**Turn off** closes the listener and its connections without revoking pairing.
Turn it on again to let saved phones back in. **Forget paired phones** rotates
access for all phones. **Forget Mac** on iPhone deletes that phone's saved
pairing.

Deleting the app removes the pairing from the phone too. iOS keeps an app's
Keychain items after the app is deleted, so the app stamps the saved pairing
with an install identifier that iOS removes along with the app. A reinstalled
app deletes any pairing it didn't save and asks you to pair again (#465).
Updating the app keeps the pairing. Deleting the app doesn't change the Mac:
the access it gave the phone stays valid until **Forget paired phones**
rotates it for every phone.

iOS asks for Local Network access the first time the app reaches your Mac. If
the access is off, the app says so instead of reporting an unreachable Mac, and
**Open Settings** goes to Coven Chat's page in Settings, where the switch is.

The listener starts off by default. To restore it automatically, turn it on and select **Start the companion when Chat opens**. Chat waits for the selected network if necessary. **Turn off** clears this preference. Keep the Mac awake and Chat running. Cellular access requires Tailscale on both devices.

## Chat

Tap the familiar's name at the top to switch familiars. Each card shows the
familiar's description, its current chat, and whether it is replying or
archived. Send text and watch replies arrive, or stop an active run.

Replies render as Markdown, the way Chat on the Mac shows them:

- headings, lists, task lists, quotes and tables;
- code blocks with a **Copy** button (long blocks fold after 24 lines);
- tool calls fold into one line, such as "Read 2 files and ran 1 command",
  which you tap to see each call. While a reply runs, its last line says what
  the familiar is doing, such as "Running a command…".

Long-press a reply to copy it as text or Markdown, to select part of it, or to
share it. Long-press one of your own messages to copy it or, when the composer
is empty, to edit it as a new message. Pull down to refresh.
**⋯ › Connection Details** shows the Mac's address, the certificate fingerprint
the phone checks, and the app version.

Both devices share one runtime. While a run is going, whichever device started it, a second send can't start another. Archived chats are readable. Restore one on the Mac before sending. Attachments, remote shell and push notifications aren't part of this version.

A connection failure never automatically sends the message again. After
reconnecting, the phone checks the Mac's receipt for the original request. If
the outcome is still uncertain, check the conversation on the Mac before you
dismiss the pending send. Receipts survive desktop restarts. The Mac keeps a
limited number of them. When that limit is reached, it refuses new sends from
the phone rather than dropping old receipts, because dropping one could let a
message run twice.

## Phone storage and recovery

The source implementation saves drafts for their exact familiar and conversation, plus recent history for up to seven days within a 20 MiB total storage budget. Files use complete iOS Data Protection and are excluded from backups. Cached history opens while the Mac is unreachable, with a saved-time label; sending waits for a fresh authenticated read. Older cached history is evicted before drafts or unresolved send identities. If safe storage is unavailable or full, the app keeps the visible draft and refuses dispatch until recovery can be recorded.

If the conversation's destination changes, **Review Recovered Drafts** lets you inspect and edit the earlier draft before adding it to the current draft. Edits in the recovered editor are saved for the original conversation even if the sheet closes or the app relaunches before placement. If the destination changes while the editor is open, review the new destination before adding the draft. Placement preserves text already being composed and never sends automatically. Drafts and the minimal navigation metadata needed to reopen them remain until sent, cleared or removed by forgetting the Mac, even after recent history expires. Cached history cannot learn about a deletion or revocation while offline; deletion is reconciled on a successful refresh, and confirmed revocation clears that peer's phone data.

Open **⋯ › Phone Privacy** to choose **Keep conversation text only while open**. This immediately removes persisted draft and transcript bodies; the current process can still hold its text in memory. Pairing credentials and minimal unresolved-operation metadata remain on the device, including the original request ID, destination, payload digest and submission state. That metadata lets a relaunched app check the original send without reconstructing or resubmitting it. Unsent text cannot be recovered after process termination in this mode.

**Clear Downloaded History** removes cached transcript content while preserving drafts, unresolved operations and the familiar/destination metadata needed to reopen drafts. **Forget Mac** removes the pairing and that peer's cached content and recovery data. Cleanup failures remain visible and retryable. A reinstalled app cannot load another installation's cache.

This is the native persistence milestone under [#612](https://github.com/OpenCoven/chat/issues/612), not evidence of a newly available TestFlight build or completion of remote access, phone attachments or push notifications. Those capabilities still require their own integration and release acceptance. Simulator file-protection attribute support is limited; physical lock/unlock protection remains a device acceptance gate.

## Build and verify

For the separate, opt-in [encrypted snapshot check](mobile-transport-check.md), use a disposable transport identity. The shipping companion still uses the pairing flow above.

Requires Xcode with an iOS 18+ simulator, XcodeGen, the repository's Node toolchain and Rust 1.95.0. Generate the Xcode project with:

```sh
xcodegen generate --spec apps/ios/ChatCompanion/project.yml
```

Run the real HTTPS fixture, native tests, simulator UI flow and unsigned Release
device build together:

```sh
apps/ios/ChatCompanion/Scripts/test-e2e.sh
```

The script creates and removes its own simulator and temporary pairing state. Its test-only HTTPS proxy pins the real fixture upstream and uses a separate certificate for the phone, so Bonjour cannot bypass injected faults. The relaunch flow drops a response after host admission, checks the original receipt after relaunch and verifies one send dispatch. This fixture is not packaged with the app.
These variables change what it does:

- `CHAT_IOS_DESTINATION` selects an existing simulator, which the script keeps.
- `CHAT_IOS_FIXTURE_IP=10.255.255.1` binds the fixture to that private-range
  alias of the loopback interface (added with `sudo ifconfig lo0 alias` if
  absent, removed on exit) instead of the Mac's LAN address. CI sets it because
  the simulator's connections to a hosted runner's NAT address drop now and
  then (#418).
- `CHAT_IOS_UI_FLOW=0` runs the native unit tests only. CI sets it on pull
  requests without the `ci:full` label, because the simulator UI flow isn't
  deterministic on hosted runners (#414). Pushes to `main`, labelled pull
  requests and a manual run with `ui_flow` on still run the whole flow.
- `CHAT_IOS_DERIVED_DATA` selects a persistent directory for Xcode test results.

The fixture uses synthetic chats, is gated behind `companion-fixture`, and is
absent from production builds. You may need to allow this specific executable in
the macOS Firewall before same-LAN verification can run.

Simulator apps use ad-hoc signing so tests exercise the real Keychain. Disabling
signing produces a missing-entitlement error; no plaintext credential fallback
exists. The test suite checks malformed links, incorrect certificates and
tokens, Keychain replacement and deletion, forgotten-client races, uncertain
sends, and pairing, sending, streaming, stopping, relaunching and forgetting
through the native UI.

The `iPhone companion` GitHub workflow runs this path. Simulator tests and
unsigned device builds don't prove physical-device behavior or TestFlight
distribution; see [Device acceptance](#device-acceptance).

`project.yml` signs under the Soul Protocol LLC team (`9LR8Z8UQ9X`), where the
bundle ID `ai.opencoven.chat.companion` is registered. To install on a physical
device, sign in to Xcode with an account on that team, open the generated
project and run on the device. `test-e2e.sh` overrides the team and signing on
the `xcodebuild` command line, so tests and CI need no team account.

## TestFlight

CI sends the companion to TestFlight. Every push to `main` that changes the app
under `apps/ios` runs the `iPhone companion` workflow's **TestFlight** job after
the tests pass. A push that changes only the tests (`Tests/`, `UITests/`,
`Scripts/test-e2e.sh` or `Scripts/fixture-proxy.mjs`) runs them but sends no
build, since its app would match the last one. The job runs `Scripts/testflight.sh` and uploads a build numbered by
the commit count, using the App Store Connect key in the `release-signing`
environment. The archive is unsigned, and the export signs it with Apple's
cloud-managed distribution certificate (`CHAT_IOS_UNSIGNED_ARCHIVE=1`), so the
runner needs no certificate.

To prove signing without uploading, run the workflow by hand from `main` with
**testflight** set to `export`. The `release-signing` environment admits only
`main` and `v*` tags, so a run from another branch stops before the
**TestFlight** job starts and never receives the App Store Connect key. To check
signing for an unmerged change, run `Scripts/testflight.sh` on your Mac with
`CHAT_IOS_EXPORT=export` (see below).

The upload needs an App Store Connect app record for the bundle ID. The App
Store Connect API can't create one, so create it once on the website under
**Apps → New App**. A build appears in TestFlight after Apple finishes
processing it. External testers need Beta App Review first.

### Verify processing and testing availability

An accepted upload is not evidence that Apple finished processing it. Run the **TestFlight status** workflow from `main` with the exact build number printed in the upload log and its marketing version. For the native persistence upload in run [43573491965](https://github.com/OpenCoven/chat/actions/runs/43573491965), those values are `1910` and `0.3.0`; that run ties the upload to source `181ff52523b6d3aed8c51d5c16b5c92f9ba247c5`. The status query does not establish source provenance on its own.

The workflow uses the existing `release-signing` environment and makes only GET requests to App Store Connect. Its short-lived JWT is scoped to each exact request; it cannot upload builds, assign testers or send notifications. The helper checks the returned app bundle, build number, marketing version, iOS platform, expiry and related beta detail instead of trusting server filters alone. It polls a missing or processing build, or rate limits, for up to 15 minutes. Invalid or unknown metadata, HTTP failures and timeouts fail the workflow; the nonsecret `testflight-status` artifact records the result. No API response bodies, tester details, keys or tokens are retained.

`testing_available` means Apple reports `IN_BETA_TESTING` for at least one audience; `internalTesting` and `externalTesting` distinguish those audiences. `READY_FOR_BETA_TESTING` alone is reported as `action_required`. This is Apple metadata, not proof that a named tester received an invitation, installed the candidate or completed device acceptance. Other results require inspecting the recorded state in App Store Connect; the verifier never changes distribution settings. See Apple's [build API](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-builds), [internal beta states](https://developer.apple.com/documentation/appstoreconnectapi/internalbetastate), [external beta states](https://developer.apple.com/documentation/appstoreconnectapi/externalbetastate) and [scoped tokens](https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests).

Run the helper's credential-free regressions with `node --test scripts/testflight-status.test.mjs`. For an actual local read, supply `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH`, then run `node scripts/testflight-status.mjs 1910 0.3.0 /path/to/status.json`. A local fixture pass is not a live Apple status result.

### Upload from your Mac

`Scripts/testflight.sh` archives the app under the team and uploads it to App
Store Connect. It uses the App Store Connect API key the desktop release
notarizes with ([releasing](releasing.md)), so you don't need to sign in to
Xcode:

```sh
APPLE_API_KEY=<key id> APPLE_API_ISSUER=<issuer id> apps/ios/ChatCompanion/Scripts/testflight.sh
```

The `.p8` is read from `~/.appstoreconnect/private_keys/AuthKey_<key id>.p8`
unless `APPLE_API_KEY_PATH` names another file. Xcode creates or refreshes the
App Store provisioning profile through the key.

The build number defaults to the commit count of `HEAD`, so upload from `main`;
`CHAT_IOS_BUILD_NUMBER` overrides it. `CHAT_IOS_EXPORT=export` signs an `.ipa`
and leaves it in a temporary folder without uploading.

### Install from TestFlight

1. Accept the TestFlight invitation for **Coven Chat** sent to your Apple ID.
   Internal testers are members of the team's *Internal* group, which can see
   every build.
2. On the iPhone, open the **TestFlight** app, choose **Coven Chat** and tap
   **Install** (or **Update**). TestFlight installs the newest build; earlier
   builds are under **Previous Builds**.
3. Open Coven Chat and pair it with your Mac as described in
   [Connect](#connect).

A successful upload doesn't prove the app works on a device; that's what the
device acceptance run below is for.

To tell which build a phone runs, use App Store Connect, not `devicectl`. A
TestFlight install reports `builtByDeveloper: true` in
`xcrun devicectl device info apps`, the same as an Xcode install. A TestFlight
install raises the build's `installCount` in App Store Connect.

## Device acceptance

Accepted on 2026-10-15 on an iPhone 16 Pro Max running iOS 27.0.1, with
TestFlight build 0.2.0 (1454) and the published Chat 0.0.5 on macOS 26.7.1
(#422). On a physical phone, against the shipped desktop app:

- pairing by scanning the QR with the camera, and by **Enter pairing link**;
- reading, sending, streaming and **Stop** over the real Wi-Fi network, through
  the Mac's firewall rule for the shipped app;
- reconnecting by itself after the Mac sleeps and after its Wi-Fi drops;
- keeping the pairing across an app relaunch and a phone restart, and
  removing it with **Forget Mac**;
- recovering a reply after the app spends 30 seconds in the background;
- not sending a message twice when the network drops during the send.

Not proven yet:

- **Local Network permission.** iOS 27.0.1 never asked for it and listed no
  Local Network switch for the app, although the app declares it, browses
  `_coven-chat._tcp` and connects to a LAN address. Apple's
  [TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)
  says each of those needs the permission. Apple's iOS 27 and 27.2 release
  notes describe no change to it. The Simulator does not apply Local Network
  privacy, so it cannot stand in for a phone. The app detects a denial in the
  two ways TN3179 describes: a browse waiting with `kDNSServiceErr_PolicyDenied`,
  or a connection whose path reports `localNetworkDenied`. The denied state has
  still not been seen on a phone (#465).
- **A change of the Mac's address while paired.** The Mac kept its address
  when its Wi-Fi was turned off and on.
