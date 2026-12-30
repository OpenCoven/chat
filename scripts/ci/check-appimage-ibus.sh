#!/usr/bin/env bash
# Check that the final AppImage can take input from IBus, without launching Chat.
# GTK only uses the modules inside the image, so one the build machine lacked
# would leave Japanese, Chinese and Korean typing as Latin letters.
set -euo pipefail
[[ $# == 1 && -f $1 ]] || { echo 'Expected one AppImage' >&2; exit 1; }
image=$(realpath "$1")
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
"$image" --appimage-extract > /dev/null
for file in im-ibus.so 'libibus-1.0.so*'; do
  [[ -n $(find squashfs-root -name "$file" -print -quit) ]] || { echo "AppImage has no $file" >&2; exit 1; }
done
cache=$(find squashfs-root -name immodules.cache -print -quit)
[[ -n $cache ]] && grep -q 'im-ibus\.so' "$cache" || { echo "AppImage does not list IBus as an input module" >&2; exit 1; }
