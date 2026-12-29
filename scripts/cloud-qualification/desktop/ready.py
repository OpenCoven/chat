"""Observe the private listeners without consuming the one-shot controller."""
import time

for _ in range(150):
    with open("/proc/net/tcp", encoding="ascii") as table:
        next(table)
        ports = {
            int(row[1].split(":")[1], 16)
            for row in map(str.split, table)
            if row[3] == "0A"
        }
    if {5900, 5901, 6080, 6081} <= ports:
        break
    time.sleep(0.1)
else:
    raise RuntimeError("Missing display listener")
