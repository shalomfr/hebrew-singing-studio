# -*- coding: utf-8 -*-
"""מצייר את הסמל המקורי של התוכנה (app.ico). דורש Pillow: python make_icon.py"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
OUT = Path(__file__).resolve().parent / "app.ico"


def main() -> None:
    # רקע: מעבר צבע כתום-ורוד בריבוע מעוגל
    gradient = Image.new("RGB", (SIZE, SIZE))
    draw = ImageDraw.Draw(gradient)
    top, bottom = (255, 138, 61), (255, 61, 139)
    for y in range(SIZE):
        t = y / (SIZE - 1)
        draw.line([(0, y), (SIZE, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle([32, 32, SIZE - 32, SIZE - 32], radius=220, fill=255)
    icon = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    icon.paste(gradient, (0, 0), mask)

    # שתי תווים מחוברים בקורה
    draw = ImageDraw.Draw(icon)
    white = (255, 255, 255, 255)
    for cx, cy in ((330, 730), (680, 660)):
        draw.ellipse([cx - 125, cy - 92, cx + 125, cy + 92], fill=white)
    draw.rectangle([395, 300, 455, 730], fill=white)
    draw.rectangle([745, 230, 805, 660], fill=white)
    draw.polygon([(395, 300), (805, 218), (805, 340), (395, 422)], fill=white)

    icon.save(OUT, sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
    print(OUT)


if __name__ == "__main__":
    main()
