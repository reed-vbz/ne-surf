"""Additional shared ridge surveys for Alpine. Build offline, never at forecast time."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from itertools import product
import math
import json
import os
import sys
import subprocess
import gzip
import io

from PIL import Image
import numpy as np
import rasterio
from rasterio.io import MemoryFile
from canopy import ATLAS, EARTH, SIZE, area, header
from landcover import coverage, composite

CACHE = Path(os.environ.get("ALPINE_CACHE", "workers/.scratch/alpine")) / "range"
OUT = Path(os.environ.get("RIDGE_OUT", ATLAS / "alpine" / "ridge"))
COVER = 640
SOURCE = "https://s3.amazonaws.com/elevation-tiles-prod/geotiff/11"


def footprint(k):
    with (ATLAS / "alpine" / "local" / k).open("rb") as f:
        h = header(f)
    p = ATLAS / "alpine" / "pistes" / k
    with gzip.open(p if p.exists() else ATLAS / "field" / k) as f:
        t = header(f)
    assert h["frame"] == t["frame"]
    x, y, s = t["frame"]
    span = t["span"]
    # Match the client. One 28 or 56 km square centered on the same frame.
    r = s * (14000 if span < 5000 else 28000) / span
    return product(
        range(int((x - r) * 1024), math.ceil((x + r) * 1024)),
        range(int((y - r) * 1024), math.ceil((y + r) * 1024)),
    )


def source_tile(i, j):
    file = CACHE / f"{i}-{j}.tif"
    if file.exists():
        raw = file.read_bytes()
    else:
        raw = subprocess.run(
            [
                "curl",
                "-fsSL",
                "--max-time",
                "40",
                "--retry",
                "2",
                "--max-filesize",
                "2097152",
                f"{SOURCE}/{i}/{j}.tif",
            ],
            stdout=subprocess.PIPE,
            check=True,
        ).stdout
    with MemoryFile(raw) as data, data.open() as src:
        assert src.width == src.height == 512 and src.crs.to_epsg() == 3857
        assert abs(src.bounds.left - (i / 2048 - 0.5) * EARTH) < 0.01
        assert abs(src.bounds.top - (0.5 - j / 2048) * EARTH) < 0.01
        tile = src.read(1)
    if not file.exists():
        file.write_bytes(raw)
    return tile


def survey(tile):
    i, j = tile
    try:
        a = np.block([[source_tile(2 * i + x, 2 * j + y) for x in range(2)] for y in range(2)])
        return a
    except Exception as e:
        print("Unavailable", i, j, str(e)[:145], flush=True)
        return None


def tiles():
    wanted = sorted({p for k in (ATLAS / "alpine" / "local").glob("*.bin") for p in footprint(k.name)})
    return wanted


def woodland(tile):
    # z10 tiles are registered to the same grid. Use the 32x overview
    # of the canopy model to retain the forest edge and larger openings
    # across the whole 28 / 56 km panorama. Always keep the DEM separate.
    x, y = tile
    key = CACHE / f"forest-{x}-{y}.webp"
    if key.exists():
        return key.read_bytes()
    h = area(x * SIZE, y * SIZE, SIZE, COVER)
    buf = io.BytesIO()
    shade = np.minimum(h, 28) * 9
    Image.fromarray(shade).save(buf, "WEBP", quality=33, method=4)
    result = buf.getvalue()
    decoded = np.asarray(Image.open(io.BytesIO(result)).convert("L"))
    err = np.mean(np.abs(decoded.astype("float32") - shade)) / 9
    assert err < 1.75, (x, y, err)
    key.write_bytes(result)
    return result


def encode(tile):
    x, y = tile
    key = f"{x}-{y}"
    out = OUT / f"{key}.bin"
    if out.exists():
        return True
    z = survey(tile)
    if z is None:
        return False
    try:
        forest, water = coverage(x / 1024, y / 1024, 1 / 1024, COVER)
        try:
            raw = woodland(tile)
            estimates = np.asarray(Image.open(io.BytesIO(raw)).convert("L"), dtype="float32") / 9
        except rasterio.errors.RasterioError as err:
            if "404" not in str(err) or np.max(z) > 2 or np.any(forest):
                raise
            # Seven water-only tiles have no CHM asset. Require both a
            # flat/underwater survey and no classified forest to use them.
            water[:] = 1
            estimates = np.zeros_like(water)
        values = composite(forest, water, estimates, 44)
        buf = io.BytesIO()
        a = np.clip(np.rint((values + 6) * 5), 0, 255).astype("u1")
        Image.fromarray(a).save(buf, "WEBP", quality=47, method=4)
        woods = buf.getvalue()
    except Exception as err:
        print("Forest unavailable", key, str(err)[:200], flush=True)
        return False
    # Void sentinels, including pixels touching resampled voids, must never
    # turn into spikes. Open water is at sea level.
    from rasterio.fill import fillnodata

    z = z.astype("float32")
    bad = (z > 2100) | (z < -7000)
    z = np.maximum(z, 0)
    for axis in (0, 1):
        jump = np.abs(np.diff(z, axis=axis)) > 115
        for j in (0, 1):
            pad = [(0, 0), (0, 0)]
            pad[axis] = (j, 1 - j)
            bad |= np.pad(jump, pad)
    if bad.any():
        assert bad.mean() < 0.03, (key, bad.mean())
        z = fillnodata(z, mask=(~bad).astype("u1"), max_search_distance=128, smoothing_iterations=2)
    n = 768
    ground = np.asarray(Image.fromarray(z).resize((n, n), Image.Resampling.BILINEAR))
    g = np.rint((ground + 128) / 2).astype("<i2")
    assert g.min() >= 64 and g.max() <= 1114
    h = dict(
        version=2,
        key=key,
        size=n,
        pixels=COVER,
        step=2,
        cover="CHMv2+WC21",
        lo=int(g.min()) * 2 - 128,
        hi=int(g.max()) * 2 - 128,
        source="Mapzen",
    )
    g[:, 1:] -= g[:, :-1]
    g[1:] -= g[:-1]
    zig = (g << 1) ^ (g >> 15)
    data = gzip.compress(
        zig.astype("u1").tobytes() + (zig >> 8).astype("u1").tobytes(), compresslevel=5, mtime=0
    )
    header_bytes = json.dumps(dict(**h, length=len(data)), separators=(",", ":")).encode()
    out.write_bytes(len(header_bytes).to_bytes(4, "little") + header_bytes + data + woods)
    return True


if __name__ == "__main__":
    CACHE.mkdir(exist_ok=True, parents=True)
    OUT.mkdir(exist_ok=True, parents=True)
    wanted = tiles() if not sys.argv[1:] else sorted({p for k in sys.argv[1:] for p in footprint(k + ".bin")})
    print("Shared ridge tiles", len(wanted), flush=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        ok = 0
        for i, result in enumerate(pool.map(encode, wanted), 1):
            ok += result
            if i % 50 == 0:
                print(i, ok, flush=True)
    print("Encoded", ok, "/", len(wanted))
    if ok != len(wanted):
        sys.exit(1)
