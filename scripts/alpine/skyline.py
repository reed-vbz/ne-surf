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
from horizon import source_tile

CACHE = Path(os.environ.get("ALPINE_CACHE", "workers/.scratch/alpine")) / "skyline-sources"
OUT = Path(os.environ.get("SKYLINE_OUT", ATLAS / "alpine" / "sky"))
URL = "https://s3.amazonaws.com/elevation-tiles-prod/geotiff/9"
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


def cross_check(surface, x, y):
    # Some coastal no-data edges also contaminate zoom 9 with *positive*
    # values. Revisit suspect footprints at zoom 11 before quantizing.
    # A steep face is a reason to consult the finer source, not a height cap.
    suspect = np.zeros_like(surface, dtype=bool)
    for axis in (0, 1):
        jump = np.abs(np.diff(surface, axis=axis)) > 135
        for offset in (0, 1):
            pad = [(0, 0), (0, 0)]
            pad[axis] = (offset, 1 - offset)
            suspect |= np.pad(jump, pad)
    result = surface.reshape(256, 2, 256, 2).mean(axis=(1, 3))
    if not suspect.any():
        return result
    rows, cols = np.nonzero(suspect.reshape(256, 2, 256, 2).any(axis=(1, 3)))
    keys = (rows // 64) * 4 + cols // 64
    for key in np.unique(keys):
        fine = source_tile(4 * x + int(key % 4), 4 * y + int(key // 4))
        r, c = rows[keys == key], cols[keys == key]
        block = fine.reshape(64, 8, 64, 8)[r % 64, :, c % 64, :].astype("float32")
        # Robust central height over the same 8 x 8 footprint. A single
        # void or bad sounding must not be magnified into a coastal peak.
        block[(block > 2040) | (block < -7000)] = np.nan
        height = np.nanmedian(np.maximum(block, 0), axis=(1, 2))
        assert np.isfinite(height).all(), (x, y, key)
        result[r, c] = height
    return result


def quadrant(x, y):
    # Some zoom-8 samples are isolated false peaks hundreds of metres
    # above ground, yet still within the region's range of real heights.
    # Integrate four child samples over the exact original pixel footprint.
    cache = CACHE / f"9-{x}-{y}.tif"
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
        assert abs(source.bounds.left - (x / (2 * ZOOM) - 0.5) * EARTH) < 0.01
        assert abs(source.bounds.top - (0.5 - y / (2 * ZOOM)) * EARTH) < 0.01
        assert abs(source.bounds.right - ((x + 1) / (2 * ZOOM) - 0.5) * EARTH) < 0.01
        assert abs(source.bounds.bottom - (0.5 - (y + 1) / (2 * ZOOM)) * EARTH) < 0.01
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
    return cross_check(surface, x, y)


def prepare(tile):
    x, y = tile
    surface = np.block([[quadrant(2 * x + dx, 2 * y + dy) for dx in (0, 1)] for dy in (0, 1)])
    # Fail on an implausible needle, never smooth away a real ridgeline
    # to make an integrity check pass. Preserve the single-channel format.
    neighbors = (surface[:-2, 1:-1] + surface[2:, 1:-1] + surface[1:-1, :-2] + surface[1:-1, 2:]) / 4
    residual = np.max(np.abs(surface[1:-1, 1:-1] - neighbors))
    assert residual < 190, (tile, residual)
    grid = np.rint(surface / 8).astype("uint8")
    dest = OUT / f"{x}-{y}.png"
    Image.fromarray(grid).save(dest, compress_level=9)
    return dest.stat().st_size


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE.parent / "range").mkdir(parents=True, exist_ok=True)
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
