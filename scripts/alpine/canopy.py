"""Bake registered tree-height estimates. Offline only. See README for source and licence.

The source is the 2026 Meta / WRI CHMv2 global model. Each public COG covers
one zoom-10 Web Mercator tile. Request only the blocks covering this mountain,
using overviews so no national rasters or entire source tiles need to be read.
"""

import concurrent.futures
import gzip
import io
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
import rasterio
from rasterio.enums import Resampling
from rasterio.windows import Window
from landcover import coverage, composite

ROOT = Path(__file__).resolve().parents[2]
ATLAS = ROOT / "public" / "atlas"
SOURCE = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm"
OUT = Path(os.environ.get("CANOPY_OUT", ATLAS / "alpine" / "canopy"))
CACHE = Path(os.environ.get("ALPINE_CACHE", "workers/.scratch/alpine")) / "estimates"
SIZE = 32768
WORLD = SIZE * 1024
EARTH = 40075016.68557849


def quad(x, y):
    return "".join(str(((x >> bit) & 1) + 2 * ((y >> bit) & 1)) for bit in reversed(range(10)))


def header(f):
    return json.loads(f.read(int.from_bytes(f.read(4), "little")))


def grid(key):
    with (ATLAS / "alpine" / "local" / f"{key}.bin").open("rb") as f:
        h = header(f)
    chart = ATLAS / "alpine" / "pistes" / f"{key}.bin"
    with gzip.open(chart if chart.exists() else ATLAS / "field" / chart.name) as f:
        t = header(f)
    assert h["key"] == key and h["frame"] == t["frame"]
    x, y, s = h["frame"]
    # One map for the entire registered area. The highest resolution goes
    # to ski terrain. Non-ski summits still have genuine tree-line coverage.
    n = min(2048, max(768, math.ceil(t["span"] / 2.8 / 64) * 64)) if h.get("core") else 512
    return (x - s / 2) * WORLD, (y - s / 2) * WORLD, s * WORLD, n


def read_window(x, y, left, top, right, bottom, step):
    name = quad(x, y)
    win = Window(left % SIZE, top % SIZE, right - left, bottom - top)
    for attempt in range(3):
        try:
            with rasterio.open("/vsicurl/" + SOURCE + "/" + name + ".tif") as src:
                assert src.crs.to_epsg() == 3857 and src.width == src.height == SIZE
                assert src.dtypes == ("uint8",) and src.count == 1 and src.block_shapes == [(512, 512)]
                assert abs(src.bounds.left - (x / 1024 - 0.5) * EARTH) < 0.01
                assert abs(src.bounds.top - (0.5 - y / 1024) * EARTH) < 0.01
                return src.read(
                    1,
                    window=win,
                    out_shape=(int(win.height) // step, int(win.width) // step),
                    resampling=Resampling.nearest,
                )
        except rasterio.errors.RasterioError as err:
            if attempt == 2 or "404" in str(err):
                raise
            time.sleep(1 + attempt)


def area(u, v, side, n):
    step = 2 ** min(5, max(0, math.floor(math.log2(side / n))))
    l = math.floor(u / step) * step
    t = math.floor(v / step) * step
    r = math.ceil((u + side) / step) * step
    b = math.ceil((v + side) / step) * step
    a = np.zeros(((b - t) // step, (r - l) // step), dtype="u1")
    with rasterio.Env(
        GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
        CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
        GDAL_HTTP_TIMEOUT="50",
        GDAL_CACHEMAX=33554432,
        GDAL_HTTP_MAX_RETRY="1",
        GDAL_HTTP_RETRY_DELAY="1",
    ):
        for y in range(t // SIZE, (b - 1) // SIZE + 1):
            for x in range(l // SIZE, (r - 1) // SIZE + 1):
                x0, y0 = max(l, x * SIZE), max(t, y * SIZE)
                x1, y1 = min(r, (x + 1) * SIZE), min(b, (y + 1) * SIZE)
                p = read_window(x, y, x0, y0, x1, y1, step)
                a[(y0 - t) // step : (y1 - t) // step, (x0 - l) // step : (x1 - l) // step] = p
    # Reject missing swaths. An isolated bad estimate (e.g. a lone 121 m
    # cell in 17 m woods) must not become a spire or bleed into its neighbours.
    bad = a > 60
    if bad.any():
        if bad.mean() > 0.001:
            raise ValueError("Incomplete canopy height coverage")
        for row, col in zip(*np.where(bad)):
            near = a[max(0, row - 2) : row + 3, max(0, col - 2) : col + 3]
            valid = near[near <= 60]
            a[row, col] = np.median(valid) if valid.size else 0
    box = ((u - l) / step, (v - t) / step, (u + side - l) / step, (v + side - t) / step)
    # Retain real clearings. Filter heights before rescaling the grey channel.
    return np.asarray(Image.fromarray(a).resize((n, n), Image.Resampling.BILINEAR, box))


def blend_map(key, u, v, side, n):
    # Keep the independently verified, registered estimates in the source
    # cache. Land-cover revisions should never need a second COG download.
    source = CACHE / (key + ".webp")
    if not source.exists():
        heights = area(u, v, side, n)
        raw = np.minimum(heights, 42) * 6
        buf = io.BytesIO()
        Image.fromarray(raw).save(buf, "WEBP", quality=52, method=4)
        decoded = np.asarray(Image.open(io.BytesIO(buf.getvalue())).convert("L"))
        err = np.mean(np.abs(decoded.astype("float32") - raw)) / 6
        assert err < 1.05, (key, err)
        source.parent.mkdir(exist_ok=True, parents=True)
        source.write_bytes(buf.getvalue())
    with (ATLAS / "alpine" / "local" / (key + ".bin")).open("rb") as f:
        meta = header(f)
        f.seek(meta["length"], 1)
        photo = Image.open(io.BytesIO(f.read()))
    height = np.asarray(Image.open(source).convert("L"), dtype="float32") / 6
    assert height.shape == (n, n)
    trees, water = coverage(u / WORLD, v / WORLD, side / WORLD, n)
    lat = math.atan(math.sinh(math.pi * (1 - 2 * meta["frame"][1])))
    step = side / WORLD * EARTH * math.cos(lat) / n
    return composite(trees, water, height, step, photo)


def encode(key):
    target = OUT / (key + ".webp")
    if target.exists() and not os.environ.get("REBUILD_CANOPY"):
        return True
    try:
        t = time.monotonic()
        u, v, side, n = grid(key)
        heights = blend_map(key, u, v, side, n)
        # Five levels per metre. -6 represents permanent water. These
        # values belong only to the illustration, never to the survey.
        raw = np.clip(np.rint((heights + 6) * 5), 0, 255).astype("u1")
        buf = io.BytesIO()
        Image.fromarray(raw).save(buf, "WEBP", quality=60, method=4)
        decoded = np.asarray(Image.open(io.BytesIO(buf.getvalue())).convert("L"))
        delta = np.abs(decoded.astype("float32") - raw) / 5
        assert np.mean(delta) < 1.1, (key, np.mean(delta))
        target.write_bytes(buf.getvalue())
        print(
            key,
            n,
            round(heights.mean(), 1),
            heights.max(),
            round(float(delta.mean()), 2),
            target.stat().st_size,
            round(time.monotonic() - t, 2),
            flush=True,
        )
        return True
    except Exception as exc:
        print("Unavailable", key, str(exc)[:200], flush=True)
        return False


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    keys = sys.argv[1:] or sorted(p.stem for p in (ATLAS / "alpine" / "local").glob("*.bin"))
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(encode, keys))
    print("Verified", sum(results), "/", len(keys))
    if not all(results):
        sys.exit(1)
