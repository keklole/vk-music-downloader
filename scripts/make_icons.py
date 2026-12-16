"""Генерация иконок расширения (Pillow, суперсэмплинг 4x).

Иконка: скруглённый квадрат с диагональным синим → фиолетовым градиентом,
чистая белая стрелка скачивания и скруглённая подставка.
Запуск: python scripts/make_icons.py
"""
import math
import os

from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
SIZE = 128
SS = 4
N = SIZE * SS

# Палитра градиента (слева-сверху → справа-снизу)
C0 = (95, 156, 255)    # #5F9CFF
C1 = (110, 98, 255)    # #6E62FF
C2 = (168, 82, 255)    # #A852FF


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def gradient_bg():
    img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    px = img.load()
    for y in range(N):
        ty = y / (N - 1)
        for x in range(N):
            tx = x / (N - 1)
            t = (tx * 0.45 + ty * 0.55)
            if t < 0.5:
                col = lerp(C0, C1, t / 0.5)
            else:
                col = lerp(C1, C2, (t - 0.5) / 0.5)
            # мягкий блик сверху слева
            d = math.hypot(tx - 0.24, (ty - 0.14) * 1.2)
            glow = max(0.0, 1.0 - d / 0.6) ** 2
            col = tuple(min(255, int(col[i] + (255 - col[i]) * 0.18 * glow)) for i in range(3))
            # лёгкое затемнение к правому-нижнему углу
            shade = max(0.0, (tx * 0.55 + ty * 0.45 - 0.55)) * 0.22
            col = tuple(int(col[i] * (1 - shade)) for i in range(3))
            px[x, y] = (col[0], col[1], col[2], 255)
    return img


def build(flat=False):
    img = gradient_bg()

    # равномерная тонкая светлая обводка внутри
    if not flat:
        border = Image.new("RGBA", (N, N), (0, 0, 0, 0))
        db = ImageDraw.Draw(border)
        b = SS * 2
        db.rounded_rectangle([b, b, N - b, N - b], radius=108, outline=(255, 255, 255, 46), width=SS * 2)
        img = Image.alpha_composite(img, border)

    # маска скругления
    mask = Image.new("L", (N, N), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, N - 1, N - 1], radius=112, fill=255)
    img.putalpha(mask)

    def s(v):
        return int(round(v * SS))

    # ---- глиф: стрелка вниз + скруглённая подставка ----
    glyph = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    dg = ImageDraw.Draw(glyph)

    # наконечник (треугольник) — рисуем первым
    dg.polygon([(s(36), s(56)), (s(92), s(56)), (s(64), s(94))], fill=(255, 255, 255, 255))
    # стебель поверх основания треугольника, чтобы не было шва
    dg.rounded_rectangle([s(55), s(22), s(73), s(66)], radius=s(9), fill=(255, 255, 255, 255))
    # подставка с зазором от острия (94 → 104)
    dg.rounded_rectangle([s(30), s(104), s(98), s(115)], radius=s(5.5), fill=(255, 255, 255, 255))
    if flat:
        # для 16–32 px: без тени, знак крупнее и толще, без лишних деталей
        glyph = Image.new("RGBA", (N, N), (0, 0, 0, 0))
        dg = ImageDraw.Draw(glyph)
        dg.polygon([(s(32), s(52)), (s(96), s(52)), (s(64), s(92))], fill=(255, 255, 255, 255))
        dg.rounded_rectangle([s(53), s(18), s(75), s(62)], radius=s(11), fill=(255, 255, 255, 255))
        dg.rounded_rectangle([s(27), s(104), s(101), s(118)], radius=s(7), fill=(255, 255, 255, 255))
        img = Image.alpha_composite(img, glyph)
        img.putalpha(mask)
        return img

    # мягкая тень под глифом
    shadow = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    shadow.paste((24, 18, 86, 110), (0, s(4)), glyph)
    shadow = shadow.filter(ImageFilter.GaussianBlur(s(4)))

    img = Image.alpha_composite(img, shadow)
    img = Image.alpha_composite(img, glyph)
    img.putalpha(mask)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    big = build(flat=False)
    small = build(flat=True)
    for size in (128, 48, 32, 16):
        src = big if size >= 48 else small
        im = src.resize((size, size), Image.LANCZOS)
        path = os.path.join(OUT, "icon%d.png" % size)
        im.save(path, optimize=True)
        print("ok", path, os.path.getsize(path))


if __name__ == "__main__":
    main()
