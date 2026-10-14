"""
The 3D radar's data (components/map/radar3d.ts; Reed 2026-10-14: "the 3d view for the radar makes a weird view of the radar. I
want cool options that are accurate"). Everything here is measured, from NOAA MRMS on the public noaa-mrms-pds bucket:

* MergedReflectivityQC_{km} — the 3D mosaic of every radar, quality-controlled, on constant-altitude levels above mean sea level
  (33 of them, 0.5 to 19 km; 0.01 degree; every 2 minutes). LEVELS_KM of them, coloured with the flat radar's own ramps
  (fetch_radar.colorize) and resampled onto the radar frames' Web Mercator rows at half their resolution: each slice lies over
  the same BBOX as the flat radar, at its altitude ("volume" option: the slices stacked).
* EchoTop_18 — the height of the 18 dBZ echo top (km MSL), and MergedReflectivityQCComposite — the column maximum, both at the
  same 2-minute stamp: the "top of the rain" surface ("tops" option), as a height image (decimetres in R*256+G) and its colour
  image, TOPS_N square with its pixel centres on the bounds' edges (the mesh maps them linearly between the bounds).

MRMS covers the US radars and the Canadian ones it ingests, to 60 W: east of that (and beyond every radar's reach) the 3D
options show nothing above the flat radar, which still draws there (fetch_radar.py: Environment Canada, then a model estimate).

    cd workers && python -m nesurf.fetch_radar3d           # the newest complete volume → public/cache/radar3d/
    # a past storm for comparing the looks (2026-07-28 19:30Z: the summer's largest 50 dBZ area over New England, a 13 km core)
    NESURF_RADAR3D_AT=2026-07-28T19:31:00Z NESURF_RADAR3D_OUT=../public/cache/radar3d-demo python -m nesurf.fetch_radar3d

Also written, from the same scan, so the options and the ground under them agree: cells.json (the 18 dBZ echo top and composite
reflectivity on 0.05 degree cells, as fetch_storms.py) and ground.png (the composite as the flat radar draws it, for a past scan).
"""
from __future__ import annotations

import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

from . import fetch_radar as fr
from .fetch_storms import BUCKET, SESSION, read_grid, stamp

# every half kilometre to 9 km (where nearly all New England rain lives), then every kilometre to 14 km (thunderstorm tops)
LEVELS_KM = ("00.50", "01.00", "01.50", "02.00", "02.50", "03.00", "03.50", "04.00", "04.50", "05.00", "05.50", "06.00", "06.50",
             "07.00", "07.50", "08.00", "08.50", "09.00", "10.00", "11.00", "12.00", "13.00", "14.00")
STEP = 2                                   # output pixels: every STEP-th of the flat radar's (0.02 degree)
VOL_DBZ = (12.0, 50.0, 1.6)                # slice opacity: 0 at 12 dBZ rising (power 1.6) to full at 50 dBZ
TOPS_N = 1025                              # the echo-top images are TOPS_N square (2^10 + 1: the mesh builder's fast path)
TOPS_SOFT_KM = 9                           # the echo-top surface's softening, so a 1 km grid does not draw as needles
OUT = Path(os.environ.get("NESURF_RADAR3D_OUT") or Path(__file__).resolve().parents[2] / "public" / "cache" / "radar3d")
AT = os.environ.get("NESURF_RADAR3D_AT")    # a past time (ISO, UTC) instead of the newest: the demo storm (MRMS keeps its archive)


def latest_keys(product: str, day: str) -> list[str]:
    import re
    r = SESSION.get(f"{BUCKET}/?list-type=2&prefix=CONUS/{product}/{day}/", timeout=30)
    r.raise_for_status()
    return re.findall(r"<Key>([^<]+)</Key>", r.text)


def common_stamp(day: str, at: datetime | None = None) -> datetime | None:
    """The newest 2-minute stamp that every wanted product has posted (at or before `at`, when given)."""
    sets = []
    for p in [f"MergedReflectivityQC_{k}" for k in LEVELS_KM] + ["EchoTop_18_00.50", "MergedReflectivityQCComposite_00.50"]:
        ks = latest_keys(p, day)
        st = [stamp(k) for k in ks]
        if at is not None: st = [t for t in st if t <= at]
        sets.append(set(st[-15:]))
    both = set.intersection(*sets)
    return max(both) if both else None


def key_for(product: str, t: datetime) -> str:
    return f"CONUS/{product}/{t:%Y%m%d}/MRMS_{product}_{t:%Y%m%d-%H%M%S}.grib2.gz"


def in_grid(meta: dict, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
    """Output pixels (rows of `lats` × columns of `lons`) that fall on the MRMS grid."""
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta["iDirectionIncrementInDegrees"], meta["jDirectionIncrementInDegrees"]
    return ((lats <= lat0) & (lats >= lat0 - (meta["Nj"] - 1) * dj))[:, None] & ((lons >= lon0) & (lons <= lon0 + (meta["Ni"] - 1) * di))[None, :]


def slice_image(dbz: np.ndarray, meta: dict, volume: bool = False) -> Image.Image:
    """One level in the flat radar's colours (rain ramp; the level's type is not known), every STEP-th output pixel. As a volume
    slice its opacity rises with reflectivity (VOL_DBZ: a volume renderer's transfer function), so light rain stacks into a faint
    haze and the 40-50 dBZ cores into solid towers instead of being buried under every slice's green fringe."""
    rows, cols, _, _, lats, lons = fr.mercator_sample(meta)
    rows, cols, lats, lons = rows[::STEP], cols[::STEP], lats[::STEP], lons[::STEP]
    d = fr.bilinear(np.where(dbz < -30, -10.0, dbz).astype(np.float32), rows, cols)
    d = fr.blur(np.where(in_grid(meta, lats, lons), d, -10.0))       # nothing beyond the grid (clipped sampling repeats its edge)
    z = np.zeros(d.shape, np.float32)
    rgb, a = fr.colorize(d, z, z, z)
    if volume:
        lo, hi, g = VOL_DBZ
        a = np.minimum(a, 255 * np.clip((d - lo) / (hi - lo), 0, 1) ** g)
    return Image.fromarray(np.dstack([rgb, a]).round().clip(0, 255).astype(np.uint8), "RGBA")


def tops_images(top_km: np.ndarray, comp: np.ndarray, meta: dict) -> tuple[Image.Image, Image.Image]:
    """The echo-top surface: heights (decimetres, R*256+G) and colours, TOPS_N square over fr.BBOX (plain latitude rows). Heights are
    softened, and tapered to 0 at the rain's edge (a soft coverage mask) so the surface meets the ground instead of a cliff."""
    w, s, e, n = fr.BBOX
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta["iDirectionIncrementInDegrees"], meta["jDirectionIncrementInDegrees"]
    lats = np.linspace(n, s, TOPS_N); lons = np.linspace(w, e, TOPS_N)   # pixel centres on the bounds' edges (the mesh's vertices)
    rows = np.clip((lat0 - lats) / dj, 0, meta["Nj"] - 1.001); cols = np.clip((lons - lon0) / di, 0, meta["Ni"] - 1.001)
    inside = in_grid(meta, lats, lons)
    d = fr.bilinear(np.where(comp < -30, -10.0, comp).astype(np.float32), rows, cols) * inside + (-10.0) * ~inside
    h = fr.bilinear(np.where(top_km > 0, top_km, 0).astype(np.float32), rows, cols) * inside
    lit = (d >= 18).astype(np.float32)
    sy = TOPS_SOFT_KM / ((n - s) / (TOPS_N - 1) * 111.32); sx = TOPS_SOFT_KM / ((e - w) / (TOPS_N - 1) * 111.32 * math.cos(math.radians(43.5)))
    soft = gaussian_filter(lit, (sy * 0.4, sx * 0.4), mode="constant")
    hs = gaussian_filter(h * lit, (sy, sx), mode="constant") / np.maximum(gaussian_filter(lit, (sy, sx), mode="constant"), 1e-3)
    hm = np.clip(hs * np.clip(soft * 1.6, 0, 1), 0, 25.0) * 1000.0          # metres, 0 where no rain
    dm = np.clip(np.round(hm / 10), 0, 65535).astype(np.uint32)
    hrgb = np.dstack([(dm >> 8).astype(np.uint8), (dm & 255).astype(np.uint8), np.zeros(dm.shape, np.uint8)])
    z = np.zeros(d.shape, np.float32)
    rgb, a = fr.colorize(fr.blur(d), z, z, z)
    return Image.fromarray(hrgb, "RGB"), Image.fromarray(np.dstack([rgb, a]).round().clip(0, 255).astype(np.uint8), "RGBA")


def storm_cells(top_km: np.ndarray, comp: np.ndarray, meta: dict) -> list[list[float]]:
    """The echo top and composite on fetch_storms' 0.05 degree cells (block maxima), where the composite reaches 18 dBZ."""
    from . import fetch_storms as fs
    top_r, lat_n, lon_w = fs.crop_reduce(np.where(top_km < 0, 0.0, top_km), meta)
    dbz_r, _, _ = fs.crop_reduce(np.where(comp < -30, -99.0, comp), meta)
    out = []
    for j, i in zip(*np.nonzero((dbz_r >= fs.MIN_DBZ) & (top_r > 0))):
        out.append([round(lon_w + (i + .5) * fs.CELL_DEG, 3), round(lat_n - (j + .5) * fs.CELL_DEG, 3), int(top_r[j, i] * 1000), round(float(dbz_r[j, i]), 1)])
    return out


def run_once() -> int:
    now = datetime.now(timezone.utc)
    at = datetime.fromisoformat(AT.replace("Z", "+00:00")) if AT else None
    t = common_stamp(f"{(at or now):%Y%m%d}", at)
    if t is None:
        print(f"{datetime.now():%H:%M:%S} radar3d: no common stamp yet", flush=True)
        return 0
    OUT.mkdir(parents=True, exist_ok=True)
    tag = f"{t:%Y%m%dT%H%M%S}Z"
    levels = []
    for k in LEVELS_KM:
        dbz, meta = read_grid(key_for(f"MergedReflectivityQC_{k}", t))
        name = f"{tag}.{k}.png"
        slice_image(dbz, meta, volume=True).save(OUT / name, optimize=True)
        levels.append({"km": float(k), "file": name})
        del dbz
    top, meta = read_grid(key_for("EchoTop_18_00.50", t))
    comp, meta_c = read_grid(key_for("MergedReflectivityQCComposite_00.50", t))
    himg, cimg = tops_images(top, comp, meta_c)
    himg.save(OUT / f"{tag}.tops.h.png", optimize=True); cimg.save(OUT / f"{tag}.tops.c.png", optimize=True)
    cells = storm_cells(top, comp, meta_c)
    (OUT / f"{tag}.cells.json").write_text(json.dumps(cells, separators=(",", ":")))
    slice_image(comp, meta_c).save(OUT / f"{tag}.ground.png", optimize=True)
    keep = {l["file"] for l in levels} | {f"{tag}.tops.h.png", f"{tag}.tops.c.png", f"{tag}.cells.json", f"{tag}.ground.png"}
    for p in list(OUT.glob("*.png")) + list(OUT.glob("*.cells.json")):
        if p.name not in keep: p.unlink()
    doc = {
        "valid_time": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "NOAA MRMS MergedReflectivityQC (3D mosaic, km above mean sea level), EchoTop_18, MergedReflectivityQCComposite",
        "bounds": list(fr.BBOX), "projection": "slices: rows evenly spaced in Web Mercator (as the flat radar); tops: plain latitude rows",
        "levels": levels,
        "tops": {"height": f"{tag}.tops.h.png", "color": f"{tag}.tops.c.png", "encoding": "decimetres = R*256 + G", "size": TOPS_N},
        "cells": f"{tag}.cells.json", "cells_columns": "[lon, lat, echo_top_m, composite_dbz]",
        "ground": f"{tag}.ground.png",
        "note": "MRMS reaches 60 W; nothing above the flat radar beyond it",
    }
    (OUT / "index.json").write_text(json.dumps(doc, indent=1))
    print(f"{datetime.now():%H:%M:%S} radar3d: volume {t:%H:%M:%S}Z, {len(levels)} levels", flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(0 if run_once() >= 0 else 1)
