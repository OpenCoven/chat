#!/usr/bin/env bash
# Build a disposable Chat client and Rust fixture from a verified Coven package.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
coven=${1:?supply an absolute path to the Coven repository}
product=${2:?supply the absolute path to the output of the Apple build}
work=${3:?supply a new absolute private directory}
[[ $coven = /* && $product = /* && $work = /* && ! -e $work ]]
pin=05873c48d22d21b7956a8625ee8d6875ad9ab4b6
[[ $(head -1 "$product/source.txt") == "$pin" ]] || { echo "Unexpected package revision" >&2; exit 1; }
(cd "$product" && shasum -a 256 -c SHA256SUMS)
mkdir "$work" "$work/Sources"
git -C "$coven" show "$pin:crates/coven-mobile-apple/swift/MobileChannel.swift" > "$work/Sources/MobileChannel.swift"
cp TransportCheck/*.swift Sources/RemoteCompanionClient.swift Sources/Protocol.swift "$work/Sources/"
cp TransportCheck/project.yml "$work/"
cp -R "$product/CovenMobile.xcframework" "$work/"
lib="$work/CovenMobile.xcframework/macos-arm64"
xcrun swiftc -parse-as-library -D CHAT_MOBILE_TRANSPORT -I "$lib/Headers" "$work"/Sources/*.swift \
    "$lib/libcoven_mobile_apple.a" -framework Security -framework SystemConfiguration -o "$work/client"
(cd "$work" && xcodegen generate)
cd ../../../src-tauri
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-"$work/target"}
cargo build --locked --features mobile-transport,companion-fixture --example mobile-snapshot
cp "$CARGO_TARGET_DIR/debug/examples/mobile-snapshot" "$work/host"
cd "$work"
./host fixture.json >host.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for ((i=0; i<100; i++)); do
    if grep -qs '^ready$' host.log; then break; fi
    kill -0 "$pid" || { cat host.log >&2; exit 1; }
    sleep .1
done
grep -q '^ready$' host.log
./client fixture.json
wait "$pid"
trap - EXIT
cat host.log
rm fixture.json
