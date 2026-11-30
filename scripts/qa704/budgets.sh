#!/usr/bin/env bash
set -euo pipefail
root=/tmp/chat704
mkdir -p "$root"/{bin,guest,scripts}
cp -R scripts/native-acceptance "$root/scripts/"
cp .qa-harness/scripts/qa704/{display.sh,journeys.mjs,model.mjs} "$root/guest/"
curl -fsSL --retry 3 https://github.com/OpenCoven/coven/releases/download/v0.5.1/coven-v0.5.1-linux-x64.tar.gz -o "$root/prior.tar.gz"
echo "5bfdc020ee8590204fb3e6427e13918118ff847a555f3d25670a1b627a0d50fb  $root/prior.tar.gz" | sha256sum -c -
tar xf "$root/prior.tar.gz" -C "$root/bin" coven
export XDG_RUNTIME_DIR="$root/runtime"
mkdir -m 700 "$XDG_RUNTIME_DIR"
bash "$root/guest/display.sh" node guest/journeys.mjs "$root/clean" "$root/bin/coven" 0.5.2 Twelve Ten
PROOF_STAGED_CLI="$root/bin/coven" bash "$root/guest/display.sh" node guest/journeys.mjs "$root/upgrade" "$root/bin/coven" 0.5.2 Twelve
for mode in clean upgrade; do
  python3 .qa-harness/scripts/qa704/audit.py "$root/$mode" > "$root/$mode/audit.json"
  cat "$root/$mode/audit.json"
done
