#!/bin/bash
set -eu
mkdir -p "$HOME"
Xvfb "$DISPLAY" -screen 0 1024x768x24 -nolisten tcp -noreset &
for i in $(seq 1 100); do
  xdpyinfo >/dev/null 2>&1 && break
  sleep 0.1
done
xdpyinfo >/dev/null
x11vnc -display "$DISPLAY" -localhost -rfbport 5901 -viewonly -safer -forever -shared -nopw -noxdamage -nosel -quiet &
websockify 127.0.0.1:6081 127.0.0.1:5901 &
# An exclusive controller exits on disconnect. Do not admit its successor
# until the X server confirms that no keys or buttons remain pressed.
(
  python3 /opt/release.py reset || exit 1
  while true; do
    result=0
    x11vnc -display "$DISPLAY" -localhost -rfbport 5900 -safer -once -nevershared -dontdisconnect -nopw -noxdamage -nosel -quiet || result=$?
    python3 /opt/release.py reset || exit 1
    if (( result != 0 )); then exit 1; fi
  done
) &
websockify 127.0.0.1:6080 127.0.0.1:5900 &
# No partial service if the display, either bridge or either RFB job dies.
wait -n
exit 1
