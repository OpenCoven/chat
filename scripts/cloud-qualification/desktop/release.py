"""Reset synthetic X11 input between controllers, even on transport loss."""
import sys
import time

from Xlib import X, XK, display
from Xlib.ext import xtest

server = display.Display()
mode, = sys.argv[1:]
if mode in ("held", "clean"):
    # Read only. The observer must never repair the state it is testing.
    shift = server.keysym_to_keycode(XK.string_to_keysym("Shift_L"))
    for _ in range(80):
        keys = server.query_keymap()
        buttons = server.screen().root.query_pointer().mask & 0x1f00
        held = keys[shift // 8] & (1 << (shift % 8)) and buttons & X.Button1Mask
        if (mode == "held" and held) or (mode == "clean" and not any(keys) and not buttons):
            server.close()
            sys.exit(0)
        time.sleep(0.05)
    raise RuntimeError("Unexpected input state")
if mode != "reset":
    raise ValueError("Expected input check or reset")
keys = server.query_keymap()
for code in range(8, 256):
    if keys[code // 8] & (1 << (code % 8)):
        xtest.fake_input(server, X.KeyRelease, code)
for button in range(1, len(server.get_pointer_mapping()) + 1):
    xtest.fake_input(server, X.ButtonRelease, button)
server.sync()
if any(server.query_keymap()) or server.screen().root.query_pointer().mask & 0x1f00:
    raise RuntimeError("Input release failed")
server.close()
