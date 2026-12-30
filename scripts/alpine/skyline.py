"""A low-cost outer ring for perspective views over the main Alpine atlas.

This layer is only used for the skyline. It never affects hit testing,
slope, snow interpolation, elevation readouts or the navigation bounds.
"""

import gzip
import math
import os
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import subprocess
import sys

import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.fill import fillnodata
from PIL import Image

from canopy import ATLAS, EARTH, header

CACHE = Path(os.environ.get("ALPINE_CACHE", "workers/.scratch/alpine")) / "sky"
OUT = ATLAS / "alpine" / "sky"
URL = "https://s3.amazonaws.com/elevation-tiles-prod/geotiff/8"
REACH = 80000
ZOOM = 256


def footprint(key):
    extra = ATLAS / "alpine" / "pistes" / key
    with gzip.open(extra if extra.exists() else ATLAS / "field" / key) as f:
        t = header(f)
    x, y, s = t["frame"]
    r = s * REACH / t["span"]
    return product(
        range(int((x - r) * ZOOM), math.ceil((x + r) * ZOOM)),
        range(int((y - r) * ZOOM), math.ceil((y + r) * ZOOM)),
    )


def prepare(tile):
    x, y = tile
    cache = CACHE / f"{x}-{y}.tif"
    src = f"{URL}/{x}/{y}.tif"
    if cache.is_file():
        buf = cache.read_bytes()
    else:
        tmp = cache.with_suffix(".part")
        subprocess.run(
            [
                "curl",
                "-fsSL",
                "--retry",
                "4",
                "--retry-all-errors",
                "--connect-timeout",
                "15",
                "--max-time",
                "150",
                "--max-filesize",
                "2097152",
                "-o",
                str(tmp),
                src,
            ],
            check=True,
        )
        buf = tmp.read_bytes()
    with MemoryFile(buf) as m, m.open() as source:
        assert source.width == source.height == 512 and source.crs.to_epsg() == 3857
        assert abs(source.bounds.left - (x / ZOOM - 0.5) * EARTH) < 0.01
        assert abs(source.bounds.top - (0.5 - y / ZOOM) * EARTH) < 0.01
        surface = source.read(1).astype("float32")
    if not cache.exists():
        tmp.rename(cache)
    valid = np.isfinite(surface) & (surface <= 2040) & (surface >= -7000)
    assert valid.mean() > 0.96, (x, y, valid.mean())
    surface = np.maximum(surface, 0)
    if not valid.all():
        surface = fillnodata(
            surface, mask=valid.astype("uint8"), max_search_distance=96, smoothing_iterations=2
        )
    assert np.max(surface) <= 2040 and np.min(surface) >= 0
    # Lossless 8 m steps at 200+ metre horizontal spacing. Preserve
    # measured heights rather than a baked camera angle or lighting.
    grid = np.rint(surface / 8).astype("uint8")
    dest = OUT / f"{x}-{y}.png"
    Image.fromarray(grid).save(dest, compress_level=9)
    return dest.stat().st_size


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    places = [key + ".bin" for key in sys.argv[1:]] or [
        p.name for p in (ATLAS / "alpine" / "local").glob("*.bin")
    ]
    wanted = {tile for place in places for tile in footprint(place)}
    order = sorted(wanted, key=lambda t: (t[0] - 77) ** 2 + (t[1] - 93) ** 2)
    total = 0
    print("Skyline", len(order), "tiles")
    with ThreadPoolExecutor(max_workers=2) as pool:
        for i, size in enumerate(pool.map(prepare, order)):
            total += size
            if not i % 20:
                print(i + 1, "complete", total)
    print(len(order), "verified", total, "bytes")
