"""Offline, fixed 360-degree elevation coverage around each outdoor resort.

The middle survey is registered to the *published* piste frame. Heights come
from 3DEP or NRCan, with Mapzen filling voids and the far side of the border.
Never run from the web build or an hourly weather refresh.
"""
import gzip
import io
import json
import math
import os
import sys
import time
import zlib
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from rasterio.fill import fillnodata

from survey import dtm, read_raster
from sources import download, CACHE, PUB, WORLD, places, projected_size
import canopy
import landcover
import horizon

OUT = Path(os.environ.get("BASIN_OUT", PUB / "atlas/alpine/basin"))
SAMPLES = 1024
if os.environ.get("ALPINE_COVER"):
    landcover.ROOT = Path(os.environ["ALPINE_COVER"])
if os.environ.get("ALPINE_RANGE"):
    horizon.CACHE = Path(os.environ["ALPINE_RANGE"])


def survey_frame(key):
    p = PUB / "atlas/alpine/pistes" / (key + ".bin")
    with gzip.open(p if p.exists() else PUB / "atlas/field" / p.name) as f:
        t = json.loads(f.read(int.from_bytes(f.read(4), "little")))
    u, v, s = t["frame"]
    span = max(16800 if t["span"] >= 6000 else 13200, round(t["span"] * 1.85))
    side = s * span / t["span"]
    x, y, r = (u - 0.5) * WORLD, (0.5 - v) * WORLD, 0.5 * side * WORLD
    return [u, v, side], (x - r, y - r, x + r, y + r), span


def source(key):
    return CACHE / (key + "-basin.tif")


def acquire(key):
    f = source(key)
    _, box, _ = survey_frame(key)
    if not f.exists():
        size = projected_size(SAMPLES)
        for n in [size, size + 6, size - 6]:
            if download(f, dtm(box, n, places[key]["ca"]), (b"II", b"MM"), 8192, 1):
                break
            time.sleep(2)
        else:
            return False
        time.sleep(0.5)
    _, mask = read_raster(f, box)
    print(key, "surveyed", round(mask.mean(), 3), flush=True)
    return True


def outdoor():
    return [k for k, p in places.items() if p["page"] and k != "big-snow-american-dream-nj"]


def national(key):
    return CACHE / (key + "-mrdem.npy")


def supplement(keys):
    """Read only the intersecting blocks of NRCan's national bare-earth mosaic.

    The local high-resolution service can have missing blocks (particularly
    Newfoundland). Its no-data mask must never be treated as sea level.
    """
    from rasterio.transform import from_bounds
    from rasterio.vrt import WarpedVRT

    url = "https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif"
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT=30,
                      GDAL_HTTP_CONNECTTIMEOUT=12, GDAL_CACHEMAX=24 * 1024 * 1024,
                      GDAL_HTTP_MULTIRANGE="SERIAL"), rasterio.open("/vsicurl/" + url) as dem:
        for key in keys:
            if not places[key]["ca"] or national(key).exists():
                continue
            _, box, span = survey_frame(key)
            if source(key).exists() and read_raster(source(key), box)[1].mean() >= .99:
                continue
            n = math.ceil(span / 30)
            with WarpedVRT(dem, crs="EPSG:3857", transform=from_bounds(*box, n, n),
                           width=n, height=n, resampling=rasterio.enums.Resampling.bilinear,
                           dtype="float32", nodata=-9999) as vrt:
                data = vrt.read(1, masked=True)
            assert data.count() > 0 and np.isfinite(data).all() and data.max() < 2450
            np.save(national(key), data.filled(-9999), allow_pickle=False)
            print(key, "MRDEM", round(data.count() / data.size, 3), flush=True)


def trees(key):
    target = CACHE / (key + "-basin.npy")
    if not target.exists():
        u, v, s = survey_frame(key)[0]
        data = canopy.area((u - s / 2) * canopy.WORLD, (v - s / 2) * canopy.WORLD, s * canopy.WORLD, SAMPLES)
        assert data.shape == (SAMPLES, SAMPLES) and data.dtype == np.uint8
        np.save(target, data)
        time.sleep(0.35)
    print(key, "canopy", flush=True)


def fallback(frame):
    """Bilinear sampling of contiguous, registered Mapzen zoom-11 DEM tiles."""
    u, v, s = frame
    left, top, side = (u - s / 2) * 2048, (v - s / 2) * 2048, s * 2048
    i, j = math.floor(left), math.floor(top)
    rows = []
    for y in range(j, math.ceil(top + side)):
        row = []
        for x in range(i, math.ceil(left + side)):
            assert (horizon.CACHE / f"{x}-{y}.tif").exists(), (x, y)
            row.append(horizon.source_tile(x, y))
        rows.append(row)
    grid = np.block(rows).astype("float32")
    bad = ~np.isfinite(grid) | (grid > 2100) | (grid < -7000)
    grid = np.maximum(grid, 0)
    for axis in (0, 1):
        jump = np.abs(np.diff(grid, axis=axis)) > 115
        for d in (0, 1):
            pad = [(0, 0), (0, 0)]
            pad[axis] = (d, 1 - d)
            bad |= np.pad(jump, pad)
    if bad.any():
        assert bad.mean() < 0.1
        grid = fillnodata(grid, mask=(~bad).astype("u1"), max_search_distance=128, smoothing_iterations=2)
    window = tuple(v * 512 for v in [left - i, top - j, left - i + side, top - j + side])
    return np.asarray(Image.fromarray(grid).resize((SAMPLES,) * 2, Image.Resampling.BILINEAR, window))


def heights(key, frame, box):
    base = fallback(frame)
    backup = "Mapzen"
    if national(key).exists():
        z = np.load(national(key), allow_pickle=False)
        z = np.asarray(Image.fromarray(z).resize((SAMPLES,) * 2, Image.Resampling.BILINEAR))
        good = (z >= -10) & (np.abs(z - base) < 110)
        base = np.where(good, np.maximum(z, 0), base)
        backup = "MRDEM" if good.all() else "MRDEM+Mapzen"
    if not source(key).exists():
        return base, backup, 0
    z, valid = read_raster(source(key), box)
    z = np.where(valid, np.maximum(z, 0), 0).astype("float32")
    if len(z) != SAMPLES:
        z = np.asarray(Image.fromarray(z).resize((SAMPLES,) * 2, Image.Resampling.BILINEAR))
        valid = np.asarray(Image.fromarray(valid.astype("u1") * 255).resize(
            (SAMPLES,) * 2, Image.Resampling.BILINEAR
        )) == 255
    # Clusters of bad cells near service edges and international boundaries
    # are never interpolated as if they were valleys. Feather back to the
    # co-registered terrain instead of creating ledges at no-data boundaries.
    valid &= np.abs(z - base) < 95
    if not valid.all():
        from PIL import ImageFilter
        mask = Image.fromarray(valid.astype("u1") * 255)
        weight = np.asarray(mask.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.BoxBlur(2)), dtype="float32") / 255
        z = base + weight * (z - base)
    primary = "NRCan" if places[key]["ca"] else "3DEP"
    name = primary if valid.all() else (primary + "+" + backup if valid.any() else backup)
    return z, name, round(valid.mean(), 4)


def encode(key):
    frame, box, span = survey_frame(key)
    u, v, side = frame
    z, name, fraction = heights(key, frame, box)
    assert np.isfinite(z).all() and z.min() >= 0 and z.max() < 2100
    forest, water = landcover.coverage(u - side / 2, v - side / 2, side, SAMPLES)
    h = np.load(CACHE / (key + "-basin.npy"), allow_pickle=False)
    assert h.shape == z.shape and h.dtype == np.uint8
    canopy_map = landcover.composite(forest, water, h.astype("float32"), span / SAMPLES)
    cover = Image.fromarray(np.clip(np.rint((canopy_map + 6) * 5), 0, 255).astype("u1"))
    # Same signed differences as the ridge tiles. A fixed, mountain-centred
    # survey covers all bearings without a download or mesh swap on rotation.
    step = 1
    g = np.rint((z + 128) / step).astype("<i2")
    header = dict(version=2, frame=frame, key=key, size=SAMPLES, pixels=SAMPLES, step=step,
                  cover="CHMv2+WC21", lo=int(g.min()) * step - 128, hi=int(g.max()) * step - 128,
                  source=name, fraction=fraction)
    g[:, 1:] -= g[:, :-1]
    g[1:] -= g[:-1]
    codes = (g << 1) ^ (g >> 15)
    raw = codes.astype("u1").tobytes() + (codes >> 8).astype("u1").tobytes()
    # Flat valleys and rugged ridges compress differently. Both choices are
    # ordinary gzip with identical decoded heights and no extra client work.
    rle = zlib.compressobj(6, zlib.DEFLATED, 31, 8, zlib.Z_RLE)
    data = min(gzip.compress(raw, compresslevel=6, mtime=0), rle.compress(raw) + rle.flush(), key=len)
    header = json.dumps(dict(**header, length=len(data)), separators=(",", ":")).encode()
    out = OUT / (key + ".bin")
    for quality in [46, 34, 24, 17]:
        buf = io.BytesIO()
        cover.save(buf, "WEBP", quality=quality, method=4)
        if 4 + len(header) + len(data) + buf.tell() < 560_000:
            break
    else:
        raise ValueError(key + " basin budget")
    out.write_bytes(len(header).to_bytes(4, "little") + header + data + buf.getvalue())
    print(key, name, fraction, out.stat().st_size, flush=True)


if __name__ == "__main__":
    args = sys.argv[1:]
    if args and args[0] == "--regional":
        supplement(args[1:] or outdoor())
    if args and args[0] == "--download":
        failed = [k for k in args[1:] or outdoor() if not acquire(k)]
        print("Unavailable", failed, flush=True)
        sys.exit(bool(failed))
    if args and args[0] == "--encode":
        OUT.mkdir(parents=True, exist_ok=True)
        for k in args[1:] or outdoor():
            encode(k)
    if args and args[0] == "--trees":
        failed = []
        for k in args[1:] or outdoor():
            try:
                trees(k)
            except (ValueError, rasterio.errors.RasterioError) as ex:
                failed.append(k)
                print(k, str(ex)[:150], flush=True)
        print("Unavailable", failed, flush=True)
        sys.exit(bool(failed))
