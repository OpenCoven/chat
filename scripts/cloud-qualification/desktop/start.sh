#!/bin/sh
set -eu
mkdir -p "$HOME"
Xvfb "$DISPLAY" -screen 0 1024x768x24 -nolisten tcp -noreset &
for i in $(seq 1 100); do
  xdpyinfo >/dev/null 2>&1 && break
  sleep 0.1
done
xdpyinfo >/dev/null
openbox --sm-disable &
sleep 1
xterm -title "Terminal" -geometry 44x12+620+386 -bg '#142337' -fg '#a6efda' -fa 'DejaVu Sans Mono' -fs 11 -e sh -c 'printf "  $DESKTOP  /  Offline session\n\n"; uname -sm; printf "\n  Waiting for keyboard input...\n"; stty -echo -icanon min 1; while key=$(dd bs=1 count=1 2>/dev/null); do case "$key" in k|K) printf "\n  Key received   K\n"; if test -e /tmp/keyboard; then rm /tmp/keyboard; else touch /tmp/keyboard; fi;; esac; done' &
python3 /opt/desktop.py &
x11vnc -display "$DISPLAY" -localhost -rfbport 5900 -forever -shared -nopw -noxdamage -nosel -quiet &
exec websockify 127.0.0.1:6080 127.0.0.1:5900
