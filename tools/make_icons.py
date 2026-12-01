"""Generate simple PNG icons for the extension using only the Python stdlib.

Run from any directory:
    python tools/make_icons.py

No Pillow required: PNGs are written directly with zlib + struct.
"""
from __future__ import annotations

import os
import struct
import zlib

BG = (26, 115, 232, 255)      # blue
FG = (255, 255, 255, 255)     # white play glyph
TRANSPARENT = (0, 0, 0, 0)


def inside_rounded_rect(x: float, y: float, size: int, radius: float) -> bool:
    r = radius
    if r <= 0:
        return 0 <= x <= size and 0 <= y <= size
    cx = min(max(x, r), size - r)
    cy = min(max(y, r), size - r)
    dx, dy = x - cx, y - cy
    if dx * dx + dy * dy <= r * r:
        return True
    return (r <= x <= size - r) or (r <= y <= size - r)


def point_in_triangle(px: float, py: float, a, b, c) -> bool:
    def sign(p1, p2, p3):
        return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])

    d1 = sign((px, py), a, b)
    d2 = sign((px, py), b, c)
    d3 = sign((px, py), c, a)
    has_neg = d1 < 0 or d2 < 0 or d3 < 0
    has_pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (has_neg and has_pos)


def make_pixels(size: int):
    radius = size * 0.22
    a = (size * 0.38, size * 0.28)
    b = (size * 0.38, size * 0.72)
    c = (size * 0.74, size * 0.50)
    rows = []
    for y in range(size):
        row = []
        for x in range(size):
            px, py = x + 0.5, y + 0.5
            if not inside_rounded_rect(px, py, size, radius):
                row.append(TRANSPARENT)
            elif point_in_triangle(px, py, a, b, c):
                row.append(FG)
            else:
                row.append(BG)
        rows.append(row)
    return rows


def write_png(path: str, size: int, rows) -> None:
    raw = b"".join(b"\x00" + bytes(channel for pixel in row for channel in pixel) for row in rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(png)


def main() -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    out_dir = os.path.join(here, "..", "icons")
    os.makedirs(out_dir, exist_ok=True)
    for size in (16, 32, 48, 128):
        path = os.path.join(out_dir, f"icon{size}.png")
        write_png(path, size, make_pixels(size))
        print(f"wrote {path}")


if __name__ == "__main__":
    main()
