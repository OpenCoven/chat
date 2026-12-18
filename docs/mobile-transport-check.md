# Check an encrypted Chat snapshot

Use this developer check to verify a Swift client against Chat’s Rust host on an Apple Silicon Mac or a development iPhone. It uses synthetic data from Chat’s fixture backend. The regular [iPhone companion](iphone-companion.md) keeps its existing pairing, credentials and release target.

## What crosses the connection

The [Swift adapter](../apps/ios/ChatCompanion/Sources/RemoteCompanionClient.swift) opens a single Coven channel, asks for `chat.snapshot.v2` with a new UUID, checks the reply ID and decodes Chat’s existing `Snapshot`. The [Rust adapter](../src-tauri/src/companion/remote/mod.rs) requires a Chat policy check during admission, before reading and before sending. It accepts one identified read and rejects extra fields. No bearer, arbitrary HTTP route, shell, execution, approval or retry operation is exposed.

The test host uses one synthetic enrollment and in-memory routing counters. The client signs through CryptoKit and commits counters in a temporary directory. Both sides discard state after the check. The relay case exercises the relay channel profile on the same TCP test connection. A real broker, production enrollment, durable host storage, cellular handoff and the [release acceptance matrix](iphone-companion.md#device-acceptance) remain separate work.

## Run on the Mac

Use Xcode, XcodeGen, Chat’s pinned Rust toolchain and a trusted, clean checkout of [Coven at the delivered revision](https://github.com/OpenCoven/coven/tree/05873c48d22d21b7956a8625ee8d6875ad9ab4b6). Follow [Coven’s Apple build prerequisites](https://github.com/OpenCoven/coven/blob/05873c48d22d21b7956a8625ee8d6875ad9ab4b6/crates/coven-mobile-apple/README.md#build-and-run-the-example). Keep all output private and outside both repositories. From the Chat root, adjust the checkout path before running these commands.

```sh
umask 077
coven=/absolute/path/to/pinned/coven
work=$(mktemp -d)
(cd "$coven" && bash crates/coven-mobile-apple/build.sh "$work/product")
bash apps/ios/ChatCompanion/Scripts/check-mobile-transport.sh "$coven" "$work/product" "$work/check"
```

The script checks the source revision and package digests, reads the Swift wrapper from the pinned commit, builds the host with both `mobile-transport` and `companion-fixture`, and generates an isolated Xcode project. Expect both the client and host to pass wrong pin, wrong device, wrong grant, stale generation, malformed reply, cancellation, memory-only refusal, direct read, lost reply, reconnect, relay profile and revocation. A lost reply must surface as uncertain. The next read is a new operation.

## Repeat on a development iPhone

1. Open `$work/check/TransportCheck.xcodeproj` and select the approved development team and phone. Verify that the separate identifier `ai.opencoven.chat.transportcheck` is unused. Build and install only this test app.
2. On a trusted private network, start `"$work/check/host" "$work/fixture.json" "$mac_ip"` with the Mac’s private IPv4 address. Wait for `ready`. The file contains disposable signing material. Keep it out of logs, source control and synced storage.
3. Use Xcode’s paired device channel to copy the fixture into the test container. With `phone` set to the authorized CoreDevice identifier, run the following commands from a second terminal with the same `work` path.

```sh
bundle=ai.opencoven.chat.transportcheck
xcrun devicectl device copy to --device "$phone" --domain-type appDataContainer --domain-identifier "$bundle" --source "$work/fixture.json" --destination Documents/fixture.json
xcrun devicectl device process launch --device "$phone" "$bundle"
```

Allow local network access if prompted. If the first connection was denied before the Mac received anything, relaunch the test app. After any partial exchange, restart with a fresh host, file and credentials. Read the result after the Mac reports every pass.

```sh
xcrun devicectl device copy from --device "$phone" --domain-type appDataContainer --domain-identifier "$bundle" --source Documents/result.txt --destination "$work/result.txt"
shasum -a 256 "$work/fixture.json"
cat "$work/result.txt"
```

Require the fixture digest on the first line and all twelve passes on the second. The client deletes its input after success. Remove the test app and disposable fixture when done.

## Before connecting a real account

The host must bind every check to a current, Mac-confirmed Chat enrollment and commit verified proofs under a durable storage lock. Never promote memory access to a Chat grant. Keep the existing operation and receipt checks for any future mutating routes. The combined Rust feature graph enables both Ring and AWS-LC. A future WSS host must select or verify its process TLS provider before building a default rustls client. This check uses framed TCP and does not change global TLS configuration.
