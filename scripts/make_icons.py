"""Генерация иконок расширения (чистый Python, без зависимостей)."""
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
SS = 4          # суперсэмплинг: рисуем 128*SS
SIZE = 128
N = SIZE * SS


def rounded_rect(x, y, w, h, r):
    """Возвращает функцию проверки попадания точки в скруглённый прямоугольник."""
    def inside(px, py):
        if px < x or px > x + w or py < y or py > y + h:
            return False
        cx = min(max(px, x + r), x + w - r)
        cy = min(max(py, y + r), y + h - r)
        return (px - cx) ** 2 + (py - cy) ** 2 <= r * r
    return inside


def point_in_tri(px, py, a, b, c):
    def sign(p1, p2, p3):
        return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
    d1, d2, d3 = sign((px, py), a, b), sign((px, py), b, c), sign((px, py), c, a)
    neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (neg and pos)


def render():
    bg = rounded_rect(0, 0, 128, 128, 28)
    stem = rounded_rect(55.5, 24, 17, 44, 3)
    tri = ((40, 58), (88, 58), (64, 96))
    bar = rounded_rect(34, 103, 60, 11, 5.5)

    px = [[(0, 0, 0, 0)] * N for _ in range(N)]
    for j in range(N):
        y = (j + 0.5) / SS
        # вертикальный градиент фона: #3A93FF -> #0F6FE0
        t = y / 128.0
        r = int(0x3A + (0x0F - 0x3A) * t)
        g = int(0x93 + (0x6F - 0x93) * t)
        b = int(0xFF + (0xE0 - 0xFF) * t)
        for i in range(N):
            x = (i + 0.5) / SS
            if not bg(x, y):
                continue
            if stem(x, y) or point_in_tri(x, y, *tri) or bar(x, y):
                px[j][i] = (255, 255, 255, 255)
            else:
                px[j][i] = (r, g, b, 255)
    return px


def downsample(px, src_size, dst_size):
    """Box-фильтр с учётом альфы (усредняем премультиплицированные цвета)."""
    out = []
    scale = src_size / dst_size
    for ty in range(dst_size):
        y0, y1 = ty * scale, (ty + 1) * scale
        row = []
        for tx in range(dst_size):
            x0, x1 = tx * scale, (tx + 1) * scale
            sr = sg = sb = sa = wsum = 0.0
            for sy in range(int(y0), min(int(y1) + 1, src_size)):
                wy = min(sy + 1, y1) - max(sy, y0)
                if wy <= 0:
                    continue
                for sx in range(int(x0), min(int(x1) + 1, src_size)):
                    wx = min(sx + 1, x1) - max(sx, x0)
                    if wx <= 0:
                        continue
                    w = wx * wy
                    r, g, b, a = px[sy][sx]
                    sr += r * w * (a / 255.0)
                    sg += g * w * (a / 255.0)
                    sb += b * w * (a / 255.0)
                    sa += a * w
                    wsum += w
            if wsum == 0 or sa == 0:
                row.append((0, 0, 0, 0))
            else:
                alpha = sa / wsum
                k = 255.0 / sa
                row.append((int(sr * k + 0.5), int(sg * k + 0.5), int(sb * k + 0.5), int(alpha + 0.5)))
        out.append(row)
    return out


def write_png(path, px):
    size = len(px)
    raw = bytearray()
    for row in px:
        raw.append(0)
        for r, g, b, a in row:
            raw += bytes((r, g, b, a))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def main():
    os.makedirs(OUT, exist_ok=True)
    big = render()
    base = downsample(big, N, SIZE)
    for size in (128, 48, 32, 16):
        img = base if size == 128 else downsample(base, SIZE, size)
        path = os.path.join(OUT, "icon%d.png" % size)
        write_png(path, img)
        print("ok", path, os.path.getsize(path))


if __name__ == "__main__":
    main()
