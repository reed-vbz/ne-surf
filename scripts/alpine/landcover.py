"""Secondary forest and water observations from ESA WorldCover 2021 v200.

Keep these inputs outside the published atlas. Reproject class labels with
nearest sampling at source resolution before reducing coverage fractions.
"""

import os
import subprocess
from itertools import product
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window
from PIL import Image, ImageFilter

ROOT = Path(os.environ.get("ALPINE_CACHE", "workers/.scratch/alpine")) / "cover"
URL = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map"
PPD = 12000


def sheet(lat, lon):
    return f"ESA_WorldCover_10m_2021_v200_N{lat:02}W{-lon:03}_Map.tif"


def geo(x, y):
    return x * 360 - 180, np.rad2deg(np.arctan(np.sinh(np.pi * (1.0 - 2 * y))))


def download(cell):
    name = sheet(*cell)
    target = ROOT / name
    if not target.exists():
        tmp = target.with_suffix(f".{os.getpid()}.part")
        subprocess.run(
            [
                "curl",
                "-fsSL",
                "--retry",
                "3",
                "--max-time",
                "1500",
                "--max-filesize",
                "420000000",
                "-o",
                str(tmp),
                f"{URL}/{name}",
            ],
            check=True,
        )
        with rasterio.open(tmp) as src:
            assert src.crs.to_epsg() == 4326
            assert src.height == src.width == 3 * PPD
            assert src.count == 1 and src.dtypes == ("uint8",)
            assert abs(src.bounds.left - cell[1]) < 0.00001 and abs(src.bounds.bottom - cell[0]) < 0.00001
        if not target.exists():
            tmp.rename(target)
    print(name, target.stat().st_size, flush=True)


def tiles(keys):
    cells = set()
    for i, j in keys:
        for x, y in product([i, i + 1], [j, j + 1]):
            lon, lat = geo(x / 1024, y / 1024)
            cells.add((int(lat // 3 * 3), int(lon // 3 * 3)))
    return sorted(cells, key=lambda p: (p != (42, -72), p))


def classes(left, top, span, side):
    # Evaluate categorical labels in the original projection at pixel
    # centres before filtering any fractional coverage. One or two files
    # along either axis. A shared 10 m map can cover hundreds of hills.
    v = (np.arange(side) + 0.5) / side * span
    lon, lat = geo(left + v, top + v)
    lng0, lat0 = np.floor(lon / 3).astype(int) * 3, np.floor(lat / 3).astype(int) * 3
    labels = np.zeros((side, side), dtype="u1")
    with rasterio.Env(GDAL_CACHEMAX=33554432):
        for north in np.unique(lat0):
            rows = np.where(lat0 == north)[0]
            y = ((north + 3 - lat[rows]) * PPD).astype(int)
            for east in np.unique(lng0):
                cols = np.where(lng0 == east)[0]
                x = ((lon[cols] - east) * PPD).astype(int)
                x0 = int(x.min())
                y0 = int(y.min())
                win = Window(x0, y0, int(x.max()) - x0 + 1, int(y.max()) - y0 + 1)
                with rasterio.open(ROOT / sheet(north, east)) as src:
                    values = src.read(1, window=win)
                labels[np.ix_(rows, cols)] = values[np.ix_(y - y0, x - x0)]
    return labels


def coverage(left, top, span, n):
    side = min(2048, max(n, min(2 * n, int(span * PPD * 360 * 1.2))))
    lab = classes(left, top, span, side)

    def mask(value):
        a = Image.fromarray((lab == value).astype("u1") * 255)
        return (
            np.asarray(
                a.resize((n, n), Image.Resampling.BILINEAR).filter(ImageFilter.BoxBlur(0.70)), dtype="float32"
            )
            / 255
        )

    return mask(10), mask(80)


def composite(trees, water, h, pixels, photo=None):
    # Zero-height blocks can be holes in the height retrieval. Only
    # repair where the independent classification indicates forest.
    # Keep mapped clearings and suppress refilling narrow sunny runs.
    def blur(a, r):
        return np.asarray(Image.fromarray(a).filter(ImageFilter.BoxBlur(r)), dtype="float32")

    def near(a):
        return blur(a, min(140, max(2.1, 128 / pixels)))

    def sat(x):
        return np.clip(x, 0, 1)

    crown = np.clip(np.rint(h * 6), 0, 252).astype("u1")
    valid = (h > 2.3).astype("u1") * 255
    w = near(valid)
    guess = np.minimum(13, near(np.where(valid, crown, 0)) * 42.5 / np.maximum(w, 1))
    guess = np.maximum(3.55, guess)
    # In broad, unmeasured forest patches fall back to a low canopy.
    guess = 4.9 + (guess - 4.9) * sat(w / 86)
    fill = sat((trees - 0.30) * 1.63) * sat((8.4 - h) / 6.4)
    if photo is not None:
        image = photo.convert("L").resize((len(h), len(h)), Image.Resampling.BILINEAR)
        tones = np.array(image)
        ref = np.asarray(image.filter(ImageFilter.BoxBlur(min(85, 76 / pixels))), dtype="float32")
        fill *= sat((ref + 26 - tones) / 21)
        # Vary the supplementary canopy using local registered texture.
        guess *= np.clip(1 + (ref - tones) * 0.013, 0.63, 1.35)
    height = h + fill * np.maximum(guess - h, 0)
    # Reserve the low end of the single-channel map for water. This avoids
    # mistaking a dark, shaded patch of forest for a lake in Alpine mode.
    wet = sat((water - 0.21) * 1.72) * sat((5.0 - h) / 3.0)
    return height - (height + 6) * wet


if __name__ == "__main__":
    from concurrent.futures import ThreadPoolExecutor
    from horizon import tiles as scope

    ROOT.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(download, tiles(scope())))
