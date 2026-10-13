"""Terrain statics for the snow engine (DESIGN 3.1 `dem.py`, CONTRACTS C1/C2/C5).

Built once and cached under ``W/.scratch/snow/dem/`` (never published except the geometry PNG, which B4 copies)::

    terrarium/z8/<x>_<y>.png, terrarium/z9/<x>_<y>.png     AWS Terrarium tiles (s3.amazonaws.com/elevation-tiles-prod) [V]
    engine_E.npy        float32 (1876, 1841): area mean of despiked, lake-filled, sea-clamped Terrarium z8 over each E cell
    geometry_N.npz      zlo, zhi int16 (1001, 1151) DECODED metres (multiples of 10, zhi incl. the +25 m pad); land uint8
    geometry-<dem_hash>.png   the C2 geometry texture
    ranges.npz          Froude ranges on E (DESIGN 1.2a, C1)
    nbm_cell_E.npy, nbm_cell_N.npy   NBM-cell height stand-in (DESIGN 1.5) on E and at the N nodes
    statics.json        dem_hash, lake check, despike counts, Mt Washington check, timings

Build: ``cd W && python -m nesurf.snow.dem --build`` (about 1,260 tiles, about 90 MB, once).
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np

from .grid import DEG_M, EXTENT, NODES, SOLVE, pixel_area_km2

TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"  # [V lt_reference.py:178]
USER_AGENT = os.environ.get("NESURF_USER_AGENT") or "ne-surf-research/1.0"
Z_ENGINE = 8   # E heights (about 0.4-0.5 km pixels) [V backend-design 2.2]
Z_NODES = 9    # node zlo/zhi (Mt Washington reads 1904 m at z9 vs 1816 m at z7) [V backend-design 2.1]
ZHI_PAD_M = 25.0
SPIKE_M = 250.0


def dem_dir() -> Path:
    env = os.environ.get("NESURF_SNOW_DEM_DIR")
    if env:
        return Path(env)
    from ..common import SCRATCH_DIR
    return SCRATCH_DIR / "snow" / "dem"


# ---------------------------------------------------------------- tile maths (Web Mercator XYZ, 256 px tiles)

def lonlat_to_tile(lon, lat, z):
    """Fractional global tile coordinates (x, y) of a lon/lat at zoom z."""
    n = 2 ** z
    lat_r = np.radians(np.asarray(lat, dtype=np.float64))
    x = (np.asarray(lon, dtype=np.float64) + 180.0) / 360.0 * n
    y = (1.0 - np.log(np.tan(lat_r) + 1.0 / np.cos(lat_r)) / math.pi) / 2.0 * n
    return x, y


def tile_range(z: int, west=EXTENT.west, south=EXTENT.south, east=EXTENT.east, north=EXTENT.north):
    """Inclusive (x0, x1, y0, y1) of the tiles that cover a lon/lat box."""
    x0, y0 = lonlat_to_tile(west, north, z)
    x1, y1 = lonlat_to_tile(east, south, z)
    return int(math.floor(x0)), int(math.floor(x1)), int(math.floor(y0)), int(math.floor(y1))


def pixel_centres(z: int, x0: int, y0: int, nrows: int, ncols: int):
    """(lon (ncols,), lat (nrows,)) of the pixel centres of a mosaic whose top-left tile is (x0, y0)."""
    npx = 256 * 2 ** z
    gx = x0 * 256 + np.arange(ncols, dtype=np.float64) + 0.5
    gy = y0 * 256 + np.arange(nrows, dtype=np.float64) + 0.5
    lon = gx / npx * 360.0 - 180.0
    lat = np.degrees(np.arctan(np.sinh(math.pi * (1.0 - 2.0 * gy / npx))))
    return lon, lat


def decode_terrarium(rgb: np.ndarray) -> np.ndarray:
    """Terrarium encoding: h = R*256 + G + B/256 - 32768 (m)."""
    a = rgb.astype(np.float32)
    return a[..., 0] * 256.0 + a[..., 1] + a[..., 2] / 256.0 - 32768.0


def tile_path(z: int, x: int, y: int, root: Path | None = None) -> Path:
    return (root or dem_dir()) / "terrarium" / f"z{z}" / f"{x}_{y}.png"


def read_tile(path: Path) -> np.ndarray:
    from PIL import Image
    with Image.open(path) as im:
        a = np.asarray(im.convert("RGB"))
    if a.shape != (256, 256, 3):
        raise ValueError(f"{path}: tile shape {a.shape}")
    return decode_terrarium(a)


def _fetch_one(session, z, x, y, root) -> tuple[str, int]:
    p = tile_path(z, x, y, root)
    if p.exists() and p.stat().st_size > 0:
        return "cached", p.stat().st_size
    url = TERRARIUM_URL.format(z=z, x=x, y=y)
    r = session.get(url, timeout=60)
    if r.status_code != 200:
        raise IOError(f"{url}: HTTP {r.status_code}")
    from PIL import Image
    Image.open(io.BytesIO(r.content)).verify()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".part")
    tmp.write_bytes(r.content)
    os.replace(tmp, p)
    return "fetched", len(r.content)


def fetch_tiles(z: int, root: Path | None = None, workers: int = 8, log=print) -> dict:
    """Download (once) every Terrarium tile covering EXTENT at zoom z. Returns counts and bytes."""
    from ..common import make_session
    x0, x1, y0, y1 = tile_range(z)
    jobs = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
    session = make_session()
    session.headers["User-Agent"] = USER_AGENT
    t = time.time()
    counts = {"fetched": 0, "cached": 0, "bytes": 0}
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for i, (status, n) in enumerate(ex.map(lambda xy: _fetch_one(session, z, xy[0], xy[1], root), jobs)):
            counts[status] += 1
            counts["bytes"] += n
            if log and (i + 1) % 100 == 0:
                log(f"z{z}: {i + 1}/{len(jobs)} tiles")
    counts["tiles"] = len(jobs)
    counts["seconds"] = round(time.time() - t, 1)
    counts["range"] = [x0, x1, y0, y1]
    return counts




def mosaic(z: int, root: Path | None = None, rows: tuple[int, int] | None = None):
    """Float32 mosaic of the cached tiles covering EXTENT at zoom z -> (h, x0, y0). `rows` = optional tile-row range (y0, y1)."""
    x0, x1, y0, y1 = tile_range(z)
    if rows is not None:
        y0, y1 = rows
    out = np.empty(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), dtype=np.float32)
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            p = tile_path(z, tx, ty, root)
            if not p.exists():
                raise FileNotFoundError(f"{p} missing: run `python -m nesurf.snow.dem --build` (network, once)")
            out[(ty - y0) * 256:(ty - y0 + 1) * 256, (tx - x0) * 256:(tx - x0 + 1) * 256] = read_tile(p)
    return out, x0, y0


# ---------------------------------------------------------------- despike (DESIGN 3.1: 3x3 median, > 250 m)

def despike_single(h: np.ndarray, thresh: float = SPIKE_M, chunk: int = 1024, inplace: bool = False):
    """DESIGN rule: replace every pixel more than `thresh` m above the max of its 8 neighbours by the 3x3 median (same rule as
    `snow2/lt_reference.despike`; neighbours are always the ORIGINAL values). Row chunks; with `inplace` the extra memory is a
    few chunk-sized buffers. Returns (out, info)."""
    h = np.asarray(h, dtype=np.float32)
    out = h if inplace else h.copy()
    ny, nx = h.shape
    spikes = []
    prev_orig = None  # original values of the row just above the current chunk
    for r0 in range(0, ny, chunk):
        r1 = min(r0 + chunk, ny)
        a0, a1 = max(r0 - 1, 0), min(r1 + 1, ny)
        blk = out[a0:a1].copy()
        if prev_orig is not None:
            blk[0] = prev_orig
        p = np.pad(blk, 1, mode="edge")
        o = r0 - a0 + 1  # row offset of r0 inside p
        n = r1 - r0
        c = p[o:o + n, 1:1 + nx]
        prev_orig = c[-1].copy()
        nbmax = np.full((n, nx), -np.inf, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                np.maximum(nbmax, p[o + dy:o + dy + n, 1 + dx:1 + dx + nx], out=nbmax)
        bad = np.argwhere(c > nbmax + thresh)
        for rr, cc in bad:
            win = p[o + rr - 1:o + rr + 2, cc:cc + 3]
            med = float(np.median(win))
            spikes.append((int(r0 + rr), int(cc), float(c[rr, cc]), med))
            out[r0 + rr, cc] = med
    spikes.sort(key=lambda s: -abs(s[2] - s[3]))
    return out, {"replaced": len(spikes), "top": spikes[:10]}


def _sparse_components(rr: np.ndarray, cc: np.ndarray) -> np.ndarray:
    """8-connected component id per pixel of a sparse pixel set (union-find; no full-size arrays)."""
    key = {(int(r), int(c)): k for k, (r, c) in enumerate(zip(rr, cc))}
    parent = list(range(len(key)))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for (r, c), k in key.items():
        for dr, dc in ((0, 1), (1, -1), (1, 0), (1, 1)):
            j = key.get((r + dr, c + dc))
            if j is not None:
                ra, rb = find(k), find(j)
                if ra != rb:
                    parent[rb] = ra
    return np.array([find(k) for k in range(len(key))], dtype=np.int64)


CLUSTER_M = 400.0      # [G] cluster artefact threshold vs the 5x5 median (measured artefacts: +1300 m spikes, -1600 m pits)
CLUSTER_MAX_PX = 8     # [G] only small components are artefacts; fjords and notches form long components and are kept


def despike_clusters(h: np.ndarray, thresh: float = CLUSTER_M, max_px: int = CLUSTER_MAX_PX, chunk: int = 1024,
                     inplace: bool = False):
    """Second pass (deviation from DESIGN 3.1, recorded in the B1 report): Terrarium also carries 2-8 pixel spike clusters
    (e.g. z9 1503 m at -68.383, 47.314 where the 5x5 median is 174 m) and below-sea-level pits on land (z9 -1609 m at
    -68.378, 47.342), which the single-pixel rule cannot see because cluster pixels shield each other. A pixel is suspect if it is
    more than `thresh` above its 5x5 median, or more than `thresh` below it AND below 0 m; 8-connected suspect components of at
    most `max_px` pixels are replaced by the 5x5 median. Returns (out, info)."""
    h = np.asarray(h, dtype=np.float32)
    ny, nx = h.shape
    cand_r, cand_c = [], []
    for r0 in range(0, ny, chunk):
        r1 = min(r0 + chunk, ny)
        a0, a1 = max(r0 - 1, 0), min(r1 + 1, ny)
        p = np.pad(h[a0:a1], 1, mode="edge")
        o, n = r0 - a0 + 1, r1 - r0
        c = p[o:o + n, 1:1 + nx]
        nbmin = np.full((n, nx), np.inf, dtype=np.float32)
        nbmax = np.full((n, nx), -np.inf, dtype=np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                v = p[o + dy:o + dy + n, 1 + dx:1 + dx + nx]
                np.minimum(nbmin, v, out=nbmin)
                np.maximum(nbmax, v, out=nbmax)
        rr, cc = np.nonzero((c > nbmin + thresh) | ((c < nbmax - thresh) & (c < 0)))
        cand_r.append(rr + r0)
        cand_c.append(cc)
    rr = np.concatenate(cand_r) if cand_r else np.zeros(0, np.int64)
    cc = np.concatenate(cand_c) if cand_c else np.zeros(0, np.int64)
    out = h if inplace else h.copy()
    if rr.size == 0:
        return out, {"suspect_px": 0, "fixed_px": 0, "fixed_components": 0, "kept_components": 0, "top": []}
    offs = [(dy, dx) for dy in range(-2, 3) for dx in range(-2, 3)]
    vals = np.stack([h[np.clip(rr + dy, 0, ny - 1), np.clip(cc + dx, 0, nx - 1)] for dy, dx in offs])
    med = np.median(vals, axis=0)
    hv = h[rr, cc]
    sus = (hv > med + thresh) | ((hv < med - thresh) & (hv < 0))
    rr, cc, med, hv = rr[sus], cc[sus], med[sus], hv[sus]
    info = {"suspect_px": int(rr.size), "fixed_px": 0, "fixed_components": 0, "kept_components": 0, "top": []}
    if rr.size == 0:
        return out, info
    comp = _sparse_components(rr, cc)
    sizes = np.bincount(comp)
    fix = sizes[comp] <= max_px
    out[rr[fix], cc[fix]] = med[fix]
    info["fixed_px"] = int(fix.sum())
    info["fixed_components"] = int(len(np.unique(comp[fix])))
    info["kept_components"] = int(len(np.unique(comp[~fix])))
    order = np.argsort(-np.abs(hv - med))
    info["top"] = [(int(rr[i]), int(cc[i]), float(hv[i]), float(med[i]), bool(fix[i])) for i in order[:10]]
    info["kept"] = [(int(rr[i]), int(cc[i]), float(hv[i]), float(med[i]), int(sizes[comp[i]])) for i in np.where(~fix)[0][:20]]
    return out, info


def despike(h: np.ndarray, thresh: float = SPIKE_M, inplace: bool = False):
    """Full despike: DESIGN's single-pixel rule, then the cluster pass, then the single-pixel rule again. Returns (out, info)."""
    a, i1 = despike_single(h, thresh, inplace=inplace)
    a, i2 = despike_clusters(a, inplace=True)
    a, i3 = despike_single(a, thresh, inplace=True)
    return a, {"replaced": i1["replaced"] + i2["fixed_px"] + i3["replaced"], "single": i1, "clusters": i2, "single2": i3}


# ---------------------------------------------------------------- lakes (DESIGN 7 #8)

@dataclass(frozen=True)
class Lake:
    name: str
    lon: float
    lat: float
    surface_m: float    # [K] mean water level
    bbox: tuple         # (west, south, east, north) the fill may not leave


LAKES = (
    # Lake Ontario: mean level about 74-75 m (IGLD 85) [K]; only its eastern half is inside EXTENT.
    Lake("Lake Ontario", -77.5, 43.6, 74.5, (-78.0, 43.15, -75.9, 44.35)),
    # Lake Champlain: mean level about 29-30 m (95-98 ft) [K].
    Lake("Lake Champlain", -73.33, 44.53, 29.5, (-73.5, 43.55, -73.05, 45.1)),
)
LAKE_TOL_M = 5.0  # a centre reading within 5 m below the surface is a surface reading [G]


def sample_mosaic(h: np.ndarray, z: int, x0: int, y0: int, lon: float, lat: float, r: int = 2) -> np.ndarray:
    gx, gy = lonlat_to_tile(lon, lat, z)
    px, py = int(math.floor((gx - x0) * 256)), int(math.floor((gy - y0) * 256))
    return h[max(py - r, 0):py + r + 1, max(px - r, 0):px + r + 1]


def lake_check(h: np.ndarray, z: int, x0: int, y0: int) -> list[dict]:
    """Terrarium value at each lake centre vs its surface level: does the DEM carry the surface or the bed?"""
    out = []
    for lk in LAKES:
        gx, gy = lonlat_to_tile(lk.lon, lk.lat, z)
        px, py = (gx - x0) * 256, (gy - y0) * 256
        if not (2 <= px < h.shape[1] - 2 and 2 <= py < h.shape[0] - 2):
            out.append({"lake": lk.name, "lon": lk.lon, "lat": lk.lat, "zoom": z, "outside": True, "is_bed": False})
            continue
        v = sample_mosaic(h, z, x0, y0, lk.lon, lk.lat)
        med = float(np.median(v))
        out.append({"lake": lk.name, "lon": lk.lon, "lat": lk.lat, "zoom": z, "median_m": round(med, 2),
                    "min_m": round(float(v.min()), 2), "surface_m": lk.surface_m,
                    "is_bed": bool(med < lk.surface_m - LAKE_TOL_M)})
    return out


def fill_lake(h: np.ndarray, z: int, x0: int, y0: int, lake: Lake) -> int:
    """Raise the pixels connected (8-neighbour) to the lake centre with h < surface, inside the lake bbox, to the surface level.
    In place; returns the number of pixels raised."""
    from scipy import ndimage
    ny, nx = h.shape
    lon, lat = pixel_centres(z, x0, y0, ny, nx)
    cols = np.where((lon >= lake.bbox[0]) & (lon <= lake.bbox[2]))[0]
    rows = np.where((lat >= lake.bbox[1]) & (lat <= lake.bbox[3]))[0]
    if cols.size == 0 or rows.size == 0:
        return 0
    sub = h[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    lab, _ = ndimage.label(sub < lake.surface_m, structure=np.ones((3, 3), bool))
    gx, gy = lonlat_to_tile(lake.lon, lake.lat, z)
    py, px = int((gy - y0) * 256) - rows[0], int((gx - x0) * 256) - cols[0]
    seed = lab[py, px]
    if seed == 0:
        return 0
    m = lab == seed
    sub[m] = lake.surface_m
    return int(m.sum())


def apply_lakes(h: np.ndarray, z: int, x0: int, y0: int) -> list[dict]:
    """Check both lakes and fill the ones whose centre reads below the surface (in place)."""
    checks = lake_check(h, z, x0, y0)
    for lk, c in zip(LAKES, checks):
        c["filled_px"] = fill_lake(h, z, x0, y0, lk) if c["is_bed"] else 0
    return checks


# ---------------------------------------------------------------- separable group reductions

def _groups(index: np.ndarray, n: int, partial: bool = False):
    """For a non-decreasing integer group index per pixel (values outside 0..n-1 dropped): (a, b, starts, counts, g0) where
    pixels a..b-1 are used, `starts` are the reduceat offsets (relative to a) of groups g0..g0+len(starts)-1. Full mode needs
    every group 0..n-1; partial mode covers the contiguous groups present. Raises if a group in range is empty."""
    valid = np.where((index >= 0) & (index < n))[0]
    if valid.size == 0:
        raise ValueError("no pixel inside the grid")
    a, b = int(valid[0]), int(valid[-1]) + 1
    idx = index[a:b]
    if np.any(np.diff(idx) < 0):
        raise ValueError("group index must be non-decreasing")
    g0, g1 = (int(idx[0]), int(idx[-1]) + 1) if partial else (0, n)
    starts = np.searchsorted(idx, np.arange(g0, g1), side="left")
    counts = np.diff(np.append(starts, b - a))
    if (counts <= 0).any():
        raise ValueError(f"{int((counts <= 0).sum())} empty groups")
    return a, b, starts, counts, g0


def _engine_index(lon: np.ndarray, lat: np.ndarray):
    """E cell of each pixel centre: column cell [lon_e - 0.00625, lon_e + 0.00625), row cell (lat_e - 0.004, lat_e + 0.004]."""
    col = np.floor((lon - EXTENT.west + SOLVE.dlon / 2) / SOLVE.dlon).astype(np.int64)
    row = np.floor((EXTENT.north - lat + SOLVE.dlat / 2) / SOLVE.dlat).astype(np.int64)
    return col, row


def engine_dem(h: np.ndarray, z: int, x0: int, y0: int) -> np.ndarray:
    """Area mean of a (despiked, lake-filled) mosaic onto E with the sea clamped to 0 m: float32 (1876, 1841)."""
    ny, nx = h.shape
    lon, lat = pixel_centres(z, x0, y0, ny, nx)
    col, row = _engine_index(lon, lat)
    ca, cb, cs, cc, _ = _groups(col, SOLVE.nx)
    ra, rb, rs, rc, _ = _groups(row, SOLVE.ny)
    sub = np.maximum(h[ra:rb, ca:cb], 0.0).astype(np.float64)
    s = np.add.reduceat(np.add.reduceat(sub, cs, axis=1), rs, axis=0)
    return (s / (rc[:, None] * cc[None, :])).astype(np.float32)


def node_cells(h: np.ndarray, z: int, x0: int, y0: int, partial: bool = False):
    """Per node-cell (the (1000, 1150) cells between nodes: x in [lon_c, lon_c + 0.02), lat in (lat_c - 0.015, lat_c]) the
    min and max of the raw mosaic over the pixel centres inside (pixels outside EXTENT are dropped).
    Returns (cmin, cmax, c0, r0): (c0, r0) = index of the first cell (0, 0 unless `partial`, used for single-tile tests)."""
    ny, nx = h.shape
    lon, lat = pixel_centres(z, x0, y0, ny, nx)
    col = np.floor((lon - EXTENT.west) / NODES.dlon).astype(np.int64)
    row = np.floor((EXTENT.north - lat) / NODES.dlat).astype(np.int64)
    ca, cb, cs, _, c0 = _groups(col, NODES.nx - 1, partial)
    ra, rb, rs, _, r0 = _groups(row, NODES.ny - 1, partial)
    sub = h[ra:rb, ca:cb]
    cmin = np.minimum.reduceat(np.minimum.reduceat(sub, cs, axis=1), rs, axis=0)
    cmax = np.maximum.reduceat(np.maximum.reduceat(sub, cs, axis=1), rs, axis=0)
    return cmin, cmax, c0, r0


def node_support(cmin: np.ndarray, cmax: np.ndarray):
    """Node (i, j) support = cells (i-1..i) x (j-1..j) clipped to the grid -> (min, max) per node (1001, 1151)."""
    big = np.float32(1e9)
    pmin = np.pad(cmin, 1, mode="constant", constant_values=big)
    pmax = np.pad(cmax, 1, mode="constant", constant_values=-big)
    ny, nx = NODES.ny, NODES.nx
    lo = np.minimum.reduce([pmin[dj:dj + ny, di:di + nx] for dj in (0, 1) for di in (0, 1)])
    hi = np.maximum.reduce([pmax[dj:dj + ny, di:di + nx] for dj in (0, 1) for di in (0, 1)])
    return lo, hi


def node_geometry(h: np.ndarray, z: int, x0: int, y0: int):
    """zlo/zhi per node (C2/C5): min / max(+25 m) of the despiked, sea-clamped mosaic over the node's bilinear support, quantised
    (floor / ceil to 10 m) and returned DECODED as int16 metres, plus land (any pixel > 0 m in the support) and the raw max."""
    cmin, cmax, c0, r0 = node_cells(h, z, x0, y0)
    assert (c0, r0) == (0, 0) and cmin.shape == (NODES.ny - 1, NODES.nx - 1)
    lo, hi = node_support(cmin, cmax)
    zlo, zhi, land = quantise_geometry(lo, hi)
    return zlo, zhi, land, np.maximum(hi, 0.0).astype(np.float32)


def quantise_geometry(lo: np.ndarray, hi: np.ndarray):
    """Raw support min/max (m, sea not yet clamped) -> DECODED zlo = 10 floor(max(lo, 0) / 10), zhi = 10 ceil((max(hi, 0) + 25) / 10)
    as int16, and land = any pixel above 0 m (C2/C5)."""
    land = hi > 0.0
    zlo_raw = np.maximum(lo, 0.0)
    zhi_raw = np.maximum(hi, 0.0)
    zlo = (10 * np.clip(np.floor(zlo_raw / 10.0), 0, 255)).astype(np.int16)
    zhi = (10 * np.clip(np.ceil((zhi_raw + ZHI_PAD_M) / 10.0), 0, 255)).astype(np.int16)
    zhi = np.maximum(zhi, zlo)
    return zlo, zhi, land


def dem_hash(zlo: np.ndarray, zhi: np.ndarray) -> str:
    """sha256 hex of zlo then zhi as little-endian int16, C order (C5)."""
    a = np.ascontiguousarray(zlo, dtype="<i2").tobytes(order="C")
    b = np.ascontiguousarray(zhi, dtype="<i2").tobytes(order="C")
    return hashlib.sha256(a + b).hexdigest()


# ---------------------------------------------------------------- Gaussian low-pass on E (`heff`, ranges)

FWHM_TO_SIGMA = 1.0 / (2.0 * math.sqrt(2.0 * math.log(2.0)))


def smooth_fwhm(h: np.ndarray, fwhm_km: float, mode: str = "nearest") -> np.ndarray:
    """Gaussian low-pass `G(h, FWHM)` on E (DESIGN 1.1 `heff`): separable, sigma_y constant, sigma_x per row from the row's
    latitude (sphere of C1). float32 (1876, 1841)."""
    from scipy import ndimage
    if fwhm_km <= 0:
        return np.asarray(h, dtype=np.float32).copy()
    sig_km = fwhm_km * FWHM_TO_SIGMA
    dy_km = SOLVE.dlat * DEG_M / 1000.0
    a = ndimage.gaussian_filter1d(np.asarray(h, dtype=np.float64), sig_km / dy_km, axis=0, mode=mode)
    dx_km = SOLVE.dlon * DEG_M / 1000.0 * np.cos(np.radians(SOLVE.lats))
    out = np.empty(a.shape, dtype=np.float32)
    for j in range(a.shape[0]):
        out[j] = ndimage.gaussian_filter1d(a[j], sig_km / dx_km[j], mode=mode)
    return out


def heff(h: np.ndarray, fwhm_km: float) -> np.ndarray:
    """`G(h, heff)` of DESIGN 1.1 (alias of `smooth_fwhm`; `Statics.heff()` caches it per FWHM)."""
    return smooth_fwhm(h, fwhm_km)


# ---------------------------------------------------------------- ranges for the Froude number (DESIGN 1.2a, C1)

# Range definition (CONTRACTS C1, revised by the B1 review 2026-10-02) [G]: G(h_E, 10 km FWHM) >= 450 m, area >= 150 km^2.
# The first definition (20 km, 500 m, 400 km^2; DESIGN 1.2a) left 9 of 26 representative points of the DESIGN section 2 ranges more
# than 40 km (the F_fr dilation) from any range, among them Mt Mansfield (44 km) and Jay Peak (48 km) -- the northern Greens, where
# Muccilli's Froude evidence comes from -- plus Tug Hill, Katahdin, Sutton, Cape Breton and western Newfoundland, so F_fr was 1
# there whatever the flow. Measured on the built statics: 10 km / 450 m / 150 km^2 gives 41 ranges (largest 19,562 km^2, about the
# old largest 12,478) and leaves 1 of 26 points beyond 40 km (Lewis Hills, 63 km); 20 km / 400 m merges the Greens, Whites and
# Adirondacks into one 121,876 km^2 component.
RANGE_FWHM_KM = 10.0
RANGE_MIN_H_M = 450.0
RANGE_MIN_AREA_KM2 = 150.0


def build_ranges(h_e: np.ndarray) -> dict:
    """Connected components (8-neighbour) of G(h_E, RANGE_FWHM_KM) >= RANGE_MIN_H_M with area >= RANGE_MIN_AREA_KM2 [G], labelled
    1..n in raster order. Per range: spine axis (principal axis of its pixels, degrees from north in [0, 180)), h_crest_m (90th
    percentile of h_E), area_km2, centroid."""
    from scipy import ndimage
    g = smooth_fwhm(h_e, RANGE_FWHM_KM)
    lab, n = ndimage.label(g >= RANGE_MIN_H_M, structure=np.ones((3, 3), bool))
    area_row = pixel_area_km2(SOLVE)
    areas = ndimage.sum(np.broadcast_to(area_row[:, None], lab.shape), lab, index=np.arange(1, n + 1))
    keep = [k + 1 for k in range(n) if areas[k] >= RANGE_MIN_AREA_KM2]
    labels = np.zeros(lab.shape, dtype=np.int16)
    lons, lats = SOLVE.lons, SOLVE.lats
    info = {"ids": [], "axis_deg": [], "h_crest_m": [], "area_km2": [], "lon_c": [], "lat_c": []}
    for new, old in enumerate(keep, start=1):
        m = lab == old
        labels[m] = new
        jj, ii = np.nonzero(m)
        lat_p, lon_p = lats[jj], lons[ii]
        lat_c, lon_c = float(lat_p.mean()), float(lon_p.mean())
        x = (lon_p - lon_c) * DEG_M / 1000.0 * math.cos(math.radians(lat_c))
        y = (lat_p - lat_c) * DEG_M / 1000.0
        cov = np.cov(np.vstack([x, y]))
        w, v = np.linalg.eigh(cov)
        ex, ey = v[:, int(np.argmax(w))]
        axis = math.degrees(math.atan2(ex, ey)) % 180.0  # bearing from north
        info["ids"].append(new)
        info["axis_deg"].append(round(axis, 2))
        info["h_crest_m"].append(round(float(np.percentile(h_e[m], 90)), 1))
        info["area_km2"].append(round(float(areas[old - 1]), 1))
        info["lon_c"].append(round(lon_c, 4))
        info["lat_c"].append(round(lat_c, 4))
    return {"labels": labels, **{k: np.asarray(v) for k, v in info.items()}}


# ---------------------------------------------------------------- NBM-cell height stand-in (DESIGN 1.5)

@dataclass(frozen=True)
class LCCGrid:
    """NBM CONUS 2.5 km grid as published in the COGs (row 0 = north). Values [V timing/nbm_qpf06.tif transform and CRS;
    GRIB2 core: Nx 2345, Ny 1597, La1 19.229, Lo1 233.7234, LaD = Latin1 = Latin2 = 25, LoV 265, Dx 2539.703 m,
    R 6371200 m, jScansPositively 1; snow-research/nbm-snowlvl-f024.grib2]."""

    nx: int = 2345
    ny: int = 1597
    lat0: float = 25.0
    lon0: float = -95.0
    lat1: float = 25.0
    radius: float = 6371200.0
    x_left: float = -3272421.4573371694
    y_top: float = 3790842.106035436
    dx: float = 2539.703

    def forward(self, lon, lat):
        """Spherical tangent LCC (Snyder 1987 eq. 15-1..15-4 with one standard parallel) -> (x, y) metres."""
        p1 = math.radians(self.lat1)
        n = math.sin(p1)
        F = math.cos(p1) * math.tan(math.pi / 4 + p1 / 2) ** n / n
        rho0 = self.radius * F / math.tan(math.pi / 4 + math.radians(self.lat0) / 2) ** n
        phi = np.radians(np.asarray(lat, dtype=np.float64))
        lam = np.radians(np.asarray(lon, dtype=np.float64) - self.lon0)
        rho = self.radius * F / np.tan(np.pi / 4 + phi / 2) ** n
        return rho * np.sin(n * lam), rho0 - rho * np.cos(n * lam)

    def to_colrow(self, lon, lat):
        """Fractional COG (col, row) with integer values at cell CENTRES (row 0 = north)."""
        x, y = self.forward(lon, lat)
        return (x - self.x_left) / self.dx - 0.5, (self.y_top - y) / self.dx - 0.5


NBM_GRID = LCCGrid()


def nbm_cell_height(h_e: np.ndarray, grid: LCCGrid = NBM_GRID):
    """NBM-cell height stand-in (DESIGN 1.5): the mean of the E heights (themselves the z8 area mean) whose centres fall in each
    2.5 km NBM cell, interpolated bilinearly from the cell centres back to every E pixel and to every N node (the same bilinear
    warp B2 applies to NBM fields) [I]. Returns (z_cell_E (1876, 1841), z_cell_N (1001, 1151)) float32."""
    lon2, lat2 = SOLVE.mesh()
    cf, rf = grid.to_colrow(lon2, lat2)
    ci = np.floor(cf + 0.5).astype(np.int64)
    ri = np.floor(rf + 0.5).astype(np.int64)
    c0, r0 = int(ci.min()) - 1, int(ri.min()) - 1
    w, hgt = int(ci.max()) - c0 + 2, int(ri.max()) - r0 + 2
    flat = (ri - r0) * w + (ci - c0)
    s = np.bincount(flat.ravel(), weights=np.asarray(h_e, dtype=np.float64).ravel(), minlength=w * hgt)
    n = np.bincount(flat.ravel(), minlength=w * hgt)
    with np.errstate(invalid="ignore", divide="ignore"):
        cell = np.where(n > 0, s / np.maximum(n, 1), np.nan).reshape(hgt, w)

    def interp(cfx, rfy):
        x = cfx - c0
        y = rfy - r0
        x0 = np.floor(x).astype(np.int64)
        y0 = np.floor(y).astype(np.int64)
        fx, fy = x - x0, y - y0
        num = np.zeros(x.shape)
        den = np.zeros(x.shape)
        for dy, dx, wt in ((0, 0, (1 - fx) * (1 - fy)), (0, 1, fx * (1 - fy)), (1, 0, (1 - fx) * fy), (1, 1, fx * fy)):
            v = cell[np.clip(y0 + dy, 0, hgt - 1), np.clip(x0 + dx, 0, w - 1)]
            ok = np.isfinite(v)
            num += np.where(ok, wt * np.nan_to_num(v), 0.0)
            den += np.where(ok, wt, 0.0)
        return (num / np.maximum(den, 1e-12)).astype(np.float32)

    zc_e = interp(cf, rf)
    nlon, nlat = NODES.mesh()
    ncf, nrf = grid.to_colrow(nlon, nlat)
    zc_n = interp(ncf, nrf)
    return zc_e, zc_n


# ---------------------------------------------------------------- statics (build + load)

MT_WASHINGTON = (-71.3033, 44.2706)  # summit [K]


@dataclass
class Statics:
    """Everything static the engine needs (B1 -> B3/B4/B5). Arrays are read-only."""

    h_E: np.ndarray            # float32 (1876, 1841) m, sea 0
    zlo_N: np.ndarray          # int16 (1001, 1151) DECODED geometry zlo (m, multiple of 10)
    zhi_N: np.ndarray          # int16 (1001, 1151) DECODED geometry zhi (m, multiple of 10, incl. +25 m pad)
    land_N: np.ndarray         # bool (1001, 1151) geometry B > 0
    ocean_zero_N: np.ndarray   # bool (1001, 1151) C2 ocean zeroing mask
    z_cell_E: np.ndarray       # float32 (1876, 1841) NBM-cell height stand-in
    z_cell_N: np.ndarray       # float32 (1001, 1151)
    ranges: dict               # labels int16 (1876, 1841) + per-range arrays (ids, axis_deg, h_crest_m, area_km2, lon_c, lat_c)
    dem_hash: str
    geometry_png: Path         # cached copy of geometry-<dem_hash>.png
    meta: dict = field(default_factory=dict)
    _heff_cache: dict = field(default_factory=dict, repr=False)

    def geometry_rgba(self) -> np.ndarray:
        from .encode import geometry_rgba
        return geometry_rgba(self.zlo_N, self.zhi_N, self.land_N)

    def heff(self, fwhm_km: float) -> np.ndarray:
        """G(h_E, fwhm_km) (cached per FWHM; 2-3 distinct values per config)."""
        key = round(float(fwhm_km), 6)
        if key not in self._heff_cache:
            a = smooth_fwhm(self.h_E, key)
            a.setflags(write=False)
            self._heff_cache[key] = a
        return self._heff_cache[key]

    def residual(self, fwhm_km: float) -> np.ndarray:
        """h_E - G(h_E, heff): the terrain NBM cannot see (DESIGN 1.1 step 2)."""
        return (self.h_E - self.heff(fwhm_km)).astype(np.float32)


def build_statics(root: Path | None = None, fetch: bool = True, log=print) -> dict:
    """Fetch tiles (once) and write every derived static into the DEM cache. Returns the statics.json document."""
    from .encode import geometry_rgba, ocean_zero_mask, write_geometry_png
    root = root or dem_dir()
    root.mkdir(parents=True, exist_ok=True)
    t_all = time.time()
    meta: dict = {"version": 1, "built_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "timings": {}}
    if fetch:
        for z in (Z_ENGINE, Z_NODES):
            meta[f"fetch_z{z}"] = fetch_tiles(z, root, log=log)

    t = time.time()
    h8, x0, y0 = mosaic(Z_ENGINE, root)
    h8, sp8 = despike(h8, inplace=True)
    lakes8 = apply_lakes(h8, Z_ENGINE, x0, y0)
    h_e = engine_dem(h8, Z_ENGINE, x0, y0)
    del h8
    meta["timings"]["engine_E"] = round(time.time() - t, 1)
    meta["despike_z8"] = _spike_doc(sp8, Z_ENGINE, x0, y0)
    log(f"engine_E: {h_e.shape} max {h_e.max():.0f} m; z8 spikes {sp8['replaced']}")

    t = time.time()
    h9, x0, y0 = mosaic(Z_NODES, root)
    h9, sp9 = despike(h9, inplace=True)
    lakes9 = apply_lakes(h9, Z_NODES, x0, y0)
    zlo, zhi, land, zhi_raw = node_geometry(h9, Z_NODES, x0, y0)
    del h9
    meta["timings"]["geometry_N"] = round(time.time() - t, 1)
    meta["despike_z9"] = _spike_doc(sp9, Z_NODES, x0, y0)
    meta["lakes"] = lakes8 + lakes9
    log(f"geometry_N: zhi max {zhi.max()} m, land nodes {int(land.sum())}; z9 spikes {sp9['replaced']}")

    t = time.time()
    rng = build_ranges(h_e)
    meta["timings"]["ranges"] = round(time.time() - t, 1)
    t = time.time()
    zc_e, zc_n = nbm_cell_height(h_e)
    meta["timings"]["nbm_cell"] = round(time.time() - t, 1)

    dh = dem_hash(zlo, zhi)
    meta["dem_hash"] = dh
    # Mt Washington acceptance: max zhi of the nodes within 1.75 km of the summit (DESIGN 6.1 B1)
    from .grid import haversine_km
    nlon, nlat = NODES.mesh()
    near = haversine_km(nlon, nlat, *MT_WASHINGTON) <= 1.75
    meta["mt_washington"] = {"nodes_within_1p75km": int(near.sum()), "zhi_decoded_max_m": int(zhi[near].max()),
                             "z9_raw_max_m": round(float(zhi_raw[near].max()), 1)}
    meta["ranges"] = {k: rng[k].tolist() for k in ("ids", "axis_deg", "h_crest_m", "area_km2", "lon_c", "lat_c")}

    np.save(root / "engine_E.npy", h_e)
    np.savez(root / "geometry_N.npz", zlo=zlo, zhi=zhi, land=land.astype(np.uint8), zhi_raw=zhi_raw)
    np.savez(root / "ranges.npz", **rng)
    np.save(root / "nbm_cell_E.npy", zc_e)
    np.save(root / "nbm_cell_N.npy", zc_n)
    rgba = geometry_rgba(zlo, zhi, land)
    gpath = root / f"geometry-{dh}.png"
    meta["geometry_png_bytes"] = write_geometry_png(gpath, rgba)
    meta["ocean_zero_nodes"] = int(ocean_zero_mask(land).sum())
    meta["timings"]["total"] = round(time.time() - t_all, 1)
    (root / "statics.json").write_text(json.dumps(meta, indent=1))
    return meta


def _spike_doc(info: dict, z: int, x0: int, y0: int) -> dict:
    def where(r, c):
        lon, lat = pixel_centres(z, x0, y0, r + 1, c + 1)
        return round(float(lon[c]), 4), round(float(lat[r]), 4)

    single = [{"lonlat": where(r, c), "before_m": round(b, 1), "after_m": round(a, 1)} for r, c, b, a in info["single"]["top"]]
    cl = info["clusters"]
    clusters = [{"lonlat": where(r, c), "value_m": round(v, 1), "median5_m": round(m, 1), "fixed": f} for r, c, v, m, f in cl["top"]]
    kept = [{"lonlat": where(r, c), "value_m": round(v, 1), "median5_m": round(m, 1), "component_px": n}
            for r, c, v, m, n in cl.get("kept", [])]
    return {"replaced": info["replaced"], "single_px": info["single"]["replaced"] + info["single2"]["replaced"],
            "cluster_suspect_px": cl["suspect_px"], "cluster_fixed_px": cl["fixed_px"],
            "cluster_fixed_components": cl["fixed_components"], "cluster_kept_components": cl["kept_components"],
            "top_single": single, "top_cluster": clusters, "kept_cluster_examples": kept}


def _ro(a: np.ndarray) -> np.ndarray:
    a.setflags(write=False)
    return a


@lru_cache(maxsize=2)
def _load_cached(root_str: str) -> Statics:
    from .encode import ocean_zero_mask
    root = Path(root_str)
    meta_p = root / "statics.json"
    if not meta_p.exists():
        raise FileNotFoundError(f"{meta_p} missing: run `cd W && python -m nesurf.snow.dem --build` once (network)")
    meta = json.loads(meta_p.read_text())
    g = np.load(root / "geometry_N.npz")
    zlo, zhi, land = g["zlo"], g["zhi"], g["land"].astype(bool)
    dh = dem_hash(zlo, zhi)
    if dh != meta["dem_hash"]:
        raise ValueError(f"geometry_N.npz hash {dh} != statics.json {meta['dem_hash']}")
    r = np.load(root / "ranges.npz")
    ranges = {k: _ro(r[k]) for k in r.files}
    return Statics(h_E=_ro(np.load(root / "engine_E.npy")), zlo_N=_ro(zlo), zhi_N=_ro(zhi), land_N=_ro(land),
                   ocean_zero_N=_ro(ocean_zero_mask(land)), z_cell_E=_ro(np.load(root / "nbm_cell_E.npy")),
                   z_cell_N=_ro(np.load(root / "nbm_cell_N.npy")), ranges=ranges, dem_hash=dh,
                   geometry_png=root / f"geometry-{dh}.png", meta=meta)


def load_statics(root: str | Path | None = None) -> Statics:
    """Load the cached statics (no network). Raises FileNotFoundError until `--build` has run."""
    return _load_cached(str(Path(root) if root else dem_dir()))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Build the snow-engine terrain statics (DEM cache).")
    ap.add_argument("--build", action="store_true", help="fetch tiles if missing and (re)build every derived static")
    ap.add_argument("--no-fetch", action="store_true", help="build from cached tiles only")
    ap.add_argument("--info", action="store_true", help="print statics.json")
    a = ap.parse_args(argv)
    if a.build:
        meta = build_statics(fetch=not a.no_fetch)
        print(json.dumps({k: meta[k] for k in ("dem_hash", "mt_washington", "lakes", "timings")}, indent=1))
    if a.info:
        print((dem_dir() / "statics.json").read_text())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
