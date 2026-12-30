"""Generate branch material for the layered, instanced Alpine trees.

Trees are illustrative. This is an offline procedural model, not a second
terrain survey. Each specimen has a trunk, whorls of sweeping boughs, and
individual shoots with a cap of snow. Bake a side and a plan projection.
Both share an albedo scale for the sun and terrain-shadow pass at runtime.
"""

import math
from pathlib import Path
from random import Random

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[2] / "public/atlas/alpine/boughs.webp"
SIZE = 192
TAU = 2 * math.pi


def plant(i):
    rand = Random(28513 + i)
    r = rand.uniform
    out = []

    def tip(x, y, z, size, light):
        out.append((x, y, z, size, min(0.99, max(0.025, light))))

    def stem(a, b, base, end, light):
        steps = max(1, math.ceil(math.dist(a, b) * 660))
        for j in range(steps):
            t = j / steps
            point = [v + t * (w - v) for v, w in zip(a, b)]
            tip(*point, base + (end - base) * t, light * r(0.65, 1.16))

    stem((0, 0, 0), (0, 0, 0.984 if i < 4 else 0.74), 0.010, 0.002, 0.16)
    if i >= 4:
        # Low elevation hardwood with forked, snow-dusted bare branches.
        def fork(x, y, z, yaw, spread, up, level):
            yaw += r(-0.36, 0.36)
            dx, dy = math.cos(yaw) * spread, math.sin(yaw) * spread
            xx, yy, zz = x + dx, y + dy, z + up
            if math.hypot(xx, yy) > 0.236 or zz > 1:
                return
            s = (0.00052, 0.00082, 0.00165, 0.00245, 0.0037, 0.0058)[level]
            stem((x, y, z), (xx, yy, zz), s, s * 0.66, 0.12 + z * 0.14 + r(0, 0.09))
            if level < 4 and rand.random() < 0.71:
                stem((x, y, z + s * 1.12), (xx, yy, zz + s * 1.15), s * 0.74, s * 0.65, 0.33 + r(0.04, 0.47))
            if not level:
                return
            for sign in (-1, 1):
                fork(
                    xx,
                    yy,
                    zz,
                    yaw + sign * r(0.26, 1.46),
                    r(0.42, 0.86) * spread,
                    r(0.39, 0.98) * up,
                    level - 1,
                )

        for j in range(24):
            z = r(0.21, 0.73)
            fork(0, 0, z, j * 2.399, r(0.026, 0.105), r(0.062, 0.21), 5)
        return out

    start = [0.085, 0.15, 0.24, 0.116][i]
    count = [23, 28, 19, 24][i]
    spread = [0.207, 0.166, 0.2, 0.18][i]
    load = [0.77, 0.45, 0.52, 0.92][i]
    for j in range(count):
        f = j / count
        z0 = start + f * (1 - start)
        n = rand.randint(5, 9)
        rot = r(0, TAU)
        for k in range(n):
            a = rot + k * TAU / n + r(-0.18, 0.18)
            length = (1 - f) ** (0.63 + i * 0.045) * spread * r(0.55, 1.04)
            droop = r(0.23, 0.53) * length
            dx, dy = math.cos(a), math.sin(a)
            flake = r(0.48, 0.94) * (0.68 + z0 * 0.34)

            def at(t):
                return (t * dx * length, t * dy * length, z0 - droop * math.sin(t * 1.89) + 0.015 * t**3)

            for side in (-1, 1):
                for part in range(13):
                    t = (part + 0.22) / 13
                    x, y, z = at(t)
                    w = length * (0.08 + 0.19 * (1 - t)) * r(0.57, 1.18)
                    s = min(0.008, 0.002 + 0.045 * length) * r(0.63, 1.3)
                    bent = side * r(0.54, 1.65)
                    loaded = rand.random() < load
                    for h in range(9):
                        v = (h + 0.8) / 9
                        xx = x + math.cos(a + bent) * w * v
                        yy = y + math.sin(a + bent) * w * v
                        zz = z - w * 0.31 * math.sin(v * 2.66) + s * v**2
                        rad = s * (1.21 - v * 0.81) * r(0.68, 1.15)
                        brush = 0.087 + t * 0.066 + z0 * 0.049 + v * 0.046
                        tip(xx, yy, zz, rad, brush * r(0.46, 1.32))
                        tip(
                            xx + r(-s, s),
                            yy + r(-s, s),
                            zz - r(0.3, 1.65) * rad,
                            rad * 0.54,
                            brush * r(0.26, 0.89),
                        )
                        if loaded:
                            tip(
                                xx,
                                yy,
                                zz + rad * 0.91,
                                rad * r(0.56, 1.05),
                                flake * (0.64 + 0.32 * t) * r(0.74, 1.22),
                            )
        if f > 0.78:
            tip(0, 0, z0, 0.006, 0.48)
    return out


def draw(pts, top):
    n = SIZE * 3
    img = Image.new("RGBA", (n, n if top else 2 * n))
    g = ImageDraw.Draw(img)
    scale = n / 0.53
    for x, y, z, s, col in sorted(pts, key=lambda p: p[2] if top else p[1]):
        u = n * 0.5 + x * scale
        v = n * 0.5 + y * scale if top else 2 * n - (z + 0.025) * scale
        radius = max(0.43, s * scale)
        c = int(255 * col)
        g.ellipse((u - radius, v - radius, u + radius, v + radius), (c, c, c, 255))
    return img.resize((SIZE, SIZE if top else 2 * SIZE), Image.Resampling.LANCZOS)


def stand(atlas, variety):
    """Pre-filter a short row of trees for the second, kilometre-scale LOD."""
    rng = Random(140 + variety)
    img = Image.new("RGBA", (SIZE, SIZE))
    for row in range(3):
        for col in range(4):
            if rng.random() < 0.12:
                continue
            k = rng.randrange(4) if variety < 4 or rng.randrange(4) == 0 else rng.randrange(4, 6)
            sample = atlas.crop((k * SIZE, 0, (k + 1) * SIZE, 2 * SIZE))
            length = int(SIZE * rng.uniform(0.61, 0.92) * (1.0 - 0.097 * row))
            width = int(0.411 * length)
            tile = sample.resize((width, length), Image.Resampling.LANCZOS)
            u = int((0.169 + col * 0.216 + rng.uniform(-0.071, 0.071)) * SIZE - width / 2)
            v = int((0.914 + row * 0.039 + rng.uniform(-0.025, 0.005)) * SIZE - length)
            img.alpha_composite(tile, (u, v))
    return img


if __name__ == "__main__":
    atlas = Image.new("RGBA", (6 * SIZE, 4 * SIZE))
    for i in range(6):
        model = plant(i)
        atlas.paste(draw(model, False), (i * SIZE, 0))
        atlas.paste(draw(model, True), (i * SIZE, 2 * SIZE))
    for i in range(6):
        atlas.paste(stand(atlas, i), (i * SIZE, 3 * SIZE))
    atlas.save(OUT, "WEBP", quality=89, method=5)
    print(OUT.name, atlas.size, OUT.stat().st_size)
