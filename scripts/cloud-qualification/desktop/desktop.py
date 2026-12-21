"""Interactive X11 test card. The browser reads pixels, never this process's state."""
import os
import time
import tkinter as tk

root = tk.Tk()
name = os.environ["DESKTOP"]
lab = name == "Lab"
root.title(name)
root.overrideredirect(True)
root.geometry("1024x768+0+0")
canvas = tk.Canvas(root, width=1024, height=768, bg="#362345" if lab else "#132438", highlightthickness=0)
canvas.pack()


def box(x, y, w, h, color):
    return canvas.create_rectangle(x, y, x+w, y+h, fill=color, outline="")


def label(x, y, value, size=14, color="#e8f1ff", weight="normal"):
    return canvas.create_text(x, y, anchor="nw", text=value,
                              font=("DejaVu Sans", -size, weight), fill=color)


box(0, 0, 1024, 54, "#0d1a2b")
box(30, 20, 14, 14, "#ff743b" if lab else "#59e1ae")
label(56, 15, name, 18, weight="bold")
label(840, 17, "Offline  /  X11 desktop", 14, "#afc3dc")
label(42, 104, "Display monitor", 34, weight="bold")
label(44, 162, "Live picture and input check", 17, "#afc3dc")
box(44, 226, 534, 428, "#203750")
label(76, 258, "Video signal", 20, weight="bold")
clock = label(74, 300, "", 42, "#59e1ae")
bits = [box(80 + 36*i, 386, 28, 34, "#284864") for i in range(12)]
box(80, 459, 442, 2, "#3c526b")
label(80, 492, "Click here, then type K in Terminal", 19, weight="bold")
pointer = box(82, 556, 22, 22, "#49637e")
label(116, 556, "Pointer", 16)
keyboard = box(300, 556, 22, 22, "#49637e")
label(336, 556, "Keyboard", 16)
label(44, 698, "Coven   /   Desktop qualification", 14, "#afc3dc")


def click(event):
    if 44 < event.x < 578 and 460 < event.y < 654:
        lit = canvas.itemcget(pointer, "fill") == "#59e1ae"
        canvas.itemconfigure(pointer, fill="#49637e" if lit else "#59e1ae")


def tick():
    # The WebKit probe compares this 100 ms timecode to the host clock.
    canvas.itemconfigure(keyboard, fill="#59e1ae" if os.path.exists("/tmp/keyboard") else "#49637e")
    frame = time.time_ns() // 100_000_000
    canvas.itemconfigure(clock, text=time.strftime("%H:%M:%S", time.gmtime()) + f".{frame % 10}")
    for index, item in enumerate(bits):
        canvas.itemconfigure(item, fill="#59e1ae" if frame & (1 << index) else "#284864")
    root.after(40, tick)


canvas.bind("<Button-1>", click)
root.after(150, root.lower)
tick()
root.mainloop()
