#!/usr/bin/env bash
# Inspect the final image without mounting it or launching Chat.
set -euo pipefail
[[ $# == 1 && -f $1 ]] || { echo 'Expected one AppImage' >&2; exit 1; }
image=$(realpath "$1")
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
(
  cd "$scratch"
  "$image" --appimage-extract > /dev/null
  test -x squashfs-root/AppRun
  test -d squashfs-root/usr/lib
  bundled=$(find squashfs-root -name 'libwayland-client.so*' -print -quit)
  [[ -z $bundled ]] || { echo "AppImage shadows the host Wayland client at $bundled" >&2; exit 1; }
)
