"""Create synthetic marker portraits and identify their colors in native screen captures."""
import json
import sys
from PIL import Image, ImageDraw

COLORS = {"coral": (226, 55, 93), "teal": (22, 192, 159)}
mode, path, *args = sys.argv[1:]
if mode == "create":
    image = Image.new("RGB", (128, 128), COLORS[args[0]])
    draw = ImageDraw.Draw(image)
    draw.ellipse((48, 20, 80, 52), fill="white")
    draw.ellipse((32, 62, 96, 126), fill="white")
    image.save(path)
elif mode == "sample":
    with Image.open(path) as image:
        x, y, w, h, screen_w, screen_h = map(float, args)
        sx, sy = image.width / screen_w, image.height / screen_h
        box = tuple(round(v) for v in (x*sx, y*sy, (x+w)*sx, (y+h)*sy))
        sample = image.crop(box).convert("RGB")
        counts = {name: sum(n for n, rgb in sample.getcolors(sample.width*sample.height)
                            if max(abs(a-b) for a, b in zip(rgb, color)) <= 18)
                  for name, color in COLORS.items()}
        print(json.dumps(counts))
else:
    raise ValueError(mode)
