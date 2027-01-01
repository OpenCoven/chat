#!/usr/bin/env bash
# Installs both .deb files in order. Run on a disposable Ubuntu guest.
set -euo pipefail
bundle=$(realpath "$1")
out=$(realpath -m "$2")
repo=$(cd "$(dirname "$0")/../../.." && pwd)
mkdir -p "$out/bin" "$out/profile"
exec > >(tee "$out/upgrade.log") 2>&1
cd "$out"
mapfile -t candidates < <(find "$bundle" -type f -name '*.deb')
test "${#candidates[@]}" = 1
candidate=${candidates[0]}
export ATTACHMENT_BASELINE=${ATTACHMENT_BASELINE:-0.1.3}
case "$ATTACHMENT_BASELINE" in
  0.1.3)
    cli=0.4.10
    deb_sha=a827ce8f319443bda773d4b4de8fcc842b0f1313fb2b50ce2c7cd53b4ddf8f07
    cli_sha=01589044d05f1dd40823c218531386c6cdc89648a5a3ca4056a0b672c80db7cc
    ;;
  0.1.9)
    cli=0.5.2
    deb_sha=a298319365d1d639c1dc107836d5c2246284acb85c6382c6911c979b04327d56
    cli_sha=9639342c6714d72cb84fc141069305dfe2c46f95a963bc380e22fd65769dab97
    ;;
  0.1.10)
    cli=0.5.3
    deb_sha=c67886b24b4c42d95f19e3f8ee1489ba94b7bd8705477428f9957aa313f111ea
    cli_sha=cb2b7ee1abb4cd66c2af9bea9898f8e5d4a707e52122c045106f0177f080e88e
    ;;
  0.1.11)
    cli=0.5.3
    deb_sha=b3717d957d379c0c0a1d5d10c26b1cc1248b93896df0757d4e65f52eb6182862
    cli_sha=cb2b7ee1abb4cd66c2af9bea9898f8e5d4a707e52122c045106f0177f080e88e
    ;;
  0.1.12)
    cli=0.5.3
    deb_sha=5d11fc76c939a83469f54d58f841e2525b5a05ab0b1de6de364fa4345156f1ae
    cli_sha=cb2b7ee1abb4cd66c2af9bea9898f8e5d4a707e52122c045106f0177f080e88e
    ;;
  0.1.13)
    cli=0.5.3
    # Written before v0.1.13 was published, so its own checksum list is used.
    deb_sha=$(curl -fsSL --retry 3 "https://github.com/OpenCoven/chat/releases/download/v0.1.13/SHA256SUMS" \
      | awk '$2 == "Coven.Chat_0.1.13_amd64.deb" { print $1 }')
    test "${#deb_sha}" = 64
    cli_sha=cb2b7ee1abb4cd66c2af9bea9898f8e5d4a707e52122c045106f0177f080e88e
    ;;
  0.1.14)
    cli=0.5.5
    deb_sha=bab295f318cee55a8596185d418a3c4552df7918e38b75e3091447f3b0651950
    cli_sha=47f2b79e13f31d43a7daa5df90e49778ce6cb9d3b30c7949417a7e1f6cd249be
    ;;
  0.1.15)
    cli=0.5.5
    deb_sha=0c1c2a1519e2a9969d67565b43f2b1428c362b93498682badff6b06d93d4ac59
    cli_sha=47f2b79e13f31d43a7daa5df90e49778ce6cb9d3b30c7949417a7e1f6cd249be
    ;;
  *) exit 2 ;;
esac
curl -fsSL --retry 3 -o published.deb "https://github.com/OpenCoven/chat/releases/download/v$ATTACHMENT_BASELINE/Coven.Chat_${ATTACHMENT_BASELINE}_amd64.deb"
curl -fsSL --retry 3 -o cli.tar.gz "https://github.com/OpenCoven/coven/releases/download/v$cli/coven-v$cli-linux-x64.tar.gz"
sha256sum -c <<SUMS
$deb_sha  published.deb
$cli_sha  cli.tar.gz
SUMS
tar xf cli.tar.gz -C bin
sha256sum "$candidate"
sudo apt-get update -qq
sudo apt-get install -y -qq xvfb openbox x11-utils xdotool xclip at-spi2-core python3-pyatspi dbus-x11 "$out/published.deb"
drive() {
  dpkg-query -W -f='Installed ${Package} ${Version}\n' "$(dpkg-deb -f "$2" Package)"
  xvfb-run -a -s '-screen 0 1440x1000x24 -noreset' dbus-run-session -- bash -c '
    set -eu
    for _ in {1..60}; do xdpyinfo >/dev/null 2>&1 && break; sleep 0.2; done
    xdpyinfo >/dev/null
    openbox --sm-disable > "$2/openbox-$1.log" 2>&1 &
    wm=$!
    for _ in {1..60}; do
      kill -0 "$wm" || { cat "$2/openbox-$1.log"; exit 1; }
      xprop -root _NET_SUPPORTING_WM_CHECK | grep -Eq "window id # 0x[1-9a-f]" && break
      sleep 0.2
    done
    xprop -root _NET_SUPPORTING_WM_CHECK | grep -Eq "window id # 0x[1-9a-f]"
    /usr/libexec/at-spi-bus-launcher --launch-immediately > "$2/atspi-$1.log" 2>&1 &
    gsettings set org.gnome.desktop.interface toolkit-accessibility true
    dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null
    exec node "$3/scripts/native-acceptance/retained-attachments.mjs" "$1" "$(command -v opencoven-chat)" "$2/profile" "$2/bin/coven"
  ' bash "$1" "$out" "$repo"
}
drive seed "$out/published.deb"
sudo apt-get install -y -qq "$candidate"
drive verify "$candidate"
cmp bin/coven profile/home/.local/bin/coven
