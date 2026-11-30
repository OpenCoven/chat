#!/usr/bin/env bash
set -euo pipefail
cd /tmp/chat704
export PATH="/tmp/chat704/node/bin:$PATH"
exec xvfb-run -a -s '-screen 0 1440x1000x24 -noreset' dbus-run-session -- bash -c '
  set -eu
  openbox --sm-disable >/tmp/chat704/openbox.log 2>&1 &
  for _ in {1..90}; do
    xprop -root _NET_SUPPORTING_WM_CHECK | grep -Eq "window id # 0x[1-9a-f]" && break
    sleep 0.25
  done
  xprop -root _NET_SUPPORTING_WM_CHECK | grep -Eq "window id # 0x[1-9a-f]"
  /usr/libexec/at-spi-bus-launcher --launch-immediately >/tmp/chat704/atspi.log 2>&1 &
  gsettings set org.gnome.desktop.interface toolkit-accessibility true
  dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus org.a11y.Bus.GetAddress >/dev/null
  exec "$@"
' _ "$@"
