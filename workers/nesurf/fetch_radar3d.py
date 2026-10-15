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

import gzip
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

# every half kilometre to 9 km (where nearly all New England rain lives), then every kilometre to 19 km (thunderstorm tops; MRMS's
# highest level)
LEVELS_KM = ("00.50", "01.00", "01.50", "02.00", "02.50", "03.00", "03.50", "04.00", "04.50", "05.00", "05.50", "06.00", "06.50",
             "07.00", "07.50", "08.00", "08.50", "09.00", "10.00", "11.00", "12.00", "13.00", "14.00", "15.00", "16.00", "17.00", "18.00", "19.00")
STEP = 2                                   # output pixels: every STEP-th of the flat radar's (0.02 degree)
VOL_DBZ = (12.0, 50.0, 1.6)                # slice opacity: 0 at 12 dBZ rising (power 1.6) to full at 50 dBZ
TOPS_N = 1025                              # the echo-top images are TOPS_N square (2^10 + 1: the mesh builder's fast path)
TOPS_SOFT_KM = 9                           # the echo-top surface's softening, so a 1 km grid does not draw as needles
# The cube the storm shells, contour rings, curtain and rain cloud are cut from: each level cropped to where MRMS reaches inside the
# map's bounds and averaged over CUBE_K × CUBE_K of its 0.01 degree cells as reflectivity factor Z (so a core is not diluted the
# way averaging decibels would), then back to dBZ. MRMS marks a cell -999 where no radar beam reaches that altitude and -99 where
# one does and finds nothing (2026-07-28: -999 is 86% of the 0.5 km level and 26% of the 10 km one, the beam's reach).
CUBE_K = 3                                 # 0.03 degree cells (~3 km)
CUBE_EAST = -60.0                          # MRMS's last column (60.005 W)
CUBE_NONE = -30.0                          # no echo, as a value the surfaces can cross
NO_BEAM = -999.0
SHELL_DBZ = (36.0, 45.0, 50.0)             # the storm shells: heavy rain (the key turns yellow), very heavy (orange), intense (red). No
                                           # 20 dBZ shell: over the July 28 storms it took 1.1 million triangles (18 MB) to say what the
                                           # flat radar already shows
RING_DBZ = (20.0, 36.0, 50.0)              # the rings: rain, heavy rain, intense
RING_KM = tuple(k for k in LEVELS_KM if k.endswith(".00"))   # every kilometre: at the 3D view's 2.5× half-kilometre rings drew as one band
TOP_DBZ = 18.0                             # a storm's top: where its rain (3 km cells, as the cube) falls below 18 dBZ, the echo-top convention
TOP_MIN_M, TOP_N, TOP_SEP_KM = 8000, 6, 60  # labelled: tops of 8 km (26,000 ft) or more, the tallest 6, each the tallest within 60 km
CUBE_SOFT = 0.8                            # the shells' and rings' softening (gaussian, in cells, within each level)
CUBE_ATLAS_SCALE = 3.0                     # the cube picture's grey levels per dB (0 = no echo; 1-255 = 1/3 to 85 dBZ)
TRUST_KM = 3.0                             # the 3D shows a column only where some radar's beam reaches this low (km above sea level, about
                                           # 160 km from a radar): farther out the beam passes over the rain and smears it upward (2026-10-15
                                           # 00:38Z: steady rain off Nova Scotia, first reached at 6 km, read 18 dBZ to 14.9 km); the flat radar
                                           # still shows the rain there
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


def cube_level(dbz: np.ndarray, meta: dict) -> tuple[np.ndarray, float, float]:
    """One level on the cube's grid (CUBE_K-cell Z averages; NO_BEAM where no beam reached any of the cell's 0.01 degree cells,
    CUBE_NONE where one did and found nothing), with the latitude of its first row's centres and the longitude of its first column's.
    Rows run north → south."""
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta["iDirectionIncrementInDegrees"], meta["jDirectionIncrementInDegrees"]
    w, s, _, n = fr.BBOX
    j0, j1 = max(0, math.floor((lat0 - n) / dj + 0.5)), min(meta["Nj"], math.floor((lat0 - s) / dj + 0.5))
    i0, i1 = max(0, math.floor((w - lon0) / di + 0.5)), min(meta["Ni"], math.floor((CUBE_EAST - lon0) / di + 0.5) + 1)
    k = CUBE_K
    R, C = (j1 - j0) // k, (i1 - i0) // k
    sub = dbz[j0:j0 + R * k, i0:i0 + C * k].reshape(R, k, C, k)
    beam = (sub > NO_BEAM + 1).any(axis=(1, 3))
    z = np.where(sub > -30, np.power(10.0, sub / 10.0, dtype=np.float64), 0.0).mean(axis=(1, 3))
    d = np.where(z > 10 ** (CUBE_NONE / 10), 10 * np.log10(np.maximum(z, 1e-12)), CUBE_NONE)
    return np.where(beam, d, NO_BEAM).astype(np.float32), lat0 - (j0 + (k - 1) / 2) * dj, lon0 + (i0 + (k - 1) / 2) * di


def fill_down(cube: np.ndarray) -> np.ndarray:
    """Levels no beam reached, under a column's lowest reached level, take that level's value: the rain reaches the ground under
    what the radar sees (the beam passes over the lowest levels away from a radar, and mountains block them), as the flat radar
    draws it. Only unreached levels are filled, so an anvil over a level a beam found empty stays aloft. A column first reached
    above TRUST_KM is left out (its height is not measured, only smeared); then no beam = no echo."""
    z = np.array([float(k) for k in LEVELS_KM[: cube.shape[0]]])
    reached = cube > NO_BEAM + 1
    first = np.argmax(reached, axis=0)                                         # lowest reached level (0 where none is)
    trusted = reached.any(axis=0) & (z[first] <= TRUST_KM)
    base = np.take_along_axis(cube, first[None], 0)[0]
    lvl = np.arange(cube.shape[0])[:, None, None]
    out = np.where(~reached & (lvl < first[None]) & trusted[None], base[None], cube)
    out = np.where(trusted[None] & (out > NO_BEAM + 1), out, CUBE_NONE)
    return out.astype(np.float32)


def tallest(filled: np.ndarray, lat_n: float, lon_w: float) -> list[list[float]]:
    """The tallest storms' tops: in each column of the cube (3 km cells, rain carried down, untrusted columns out: fill_down), the
    rain at TOP_DBZ or more from the lowest level up without a break, and the height where it falls below (linear between levels).
    An echo with no rain under it (an anvil, or the high, isolated echoes that read 15-17 km over steady October rain on
    2026-10-15) is no storm top. Tops of TOP_MIN_M or more, the tallest first, each the tallest within TOP_SEP_KM: at most TOP_N of
    [lon, lat, top m]."""
    res, z = CUBE_K * 0.01, np.array([float(k) for k in LEVELS_KM[: filled.shape[0]]]) * 1000
    run = np.cumprod(filled >= TOP_DBZ, axis=0).sum(axis=0)                    # levels of unbroken rain from the lowest up
    if not run.any(): return []
    L = len(z)
    k = np.maximum(run - 1, 0)                                                 # the top level of the run
    has = run > 0
    lo = np.take_along_axis(filled, k[None], 0)[0]
    hi = np.take_along_axis(filled, np.minimum(k + 1, L - 1)[None], 0)[0]
    f = np.where((k < L - 1) & (lo > hi), (lo - TOP_DBZ) / np.maximum(lo - hi, 1e-6), 0.0)
    top = np.where(has, z[k] + np.clip(f, 0, 1) * (z[np.minimum(k + 1, L - 1)] - z[k]), 0.0)
    out: list[list[float]] = []
    kx = 111.32 * math.cos(math.radians(lat_n - top.shape[0] * res / 2))
    for idx in np.argsort(top, axis=None)[::-1]:
        r, c = divmod(int(idx), top.shape[1])
        if top[r, c] < TOP_MIN_M or len(out) >= TOP_N: break
        lon, lat = lon_w + c * res, lat_n - r * res
        if all(math.hypot((lon - o[0]) * kx, (lat - o[1]) * 111.32) > TOP_SEP_KM for o in out):
            out.append([round(lon, 3), round(lat, 3), int(round(float(top[r, c]), -2))])
    return out


def soften_cube(cube: np.ndarray) -> np.ndarray:
    """Each level softened by CUBE_SOFT cells (no echo counts as 0 dBZ there, so edges ease out instead of reaching for -30)."""
    return np.stack([gaussian_filter(np.maximum(l, 0.0), CUBE_SOFT, mode="nearest") for l in cube]).astype(np.float32)


# a cube's corners as (dz, dy, dx) offsets, corner c = 4·dz + 2·dy + dx; the cube split into six tetrahedra along its 0-7
# diagonal (Freudenthal), the same way in every cube, so neighbours share faces and the surface has no cracks
_CORNER = np.array([[(c >> 2) & 1, (c >> 1) & 1, c & 1] for c in range(8)])
_TETS = np.array([(0, a, a + b, 7) for a, b, _ in __import__("itertools").permutations((4, 2, 1))])


def isosurface(v: np.ndarray, z: np.ndarray, y: np.ndarray, x: np.ndarray, level: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Marching tetrahedra: where the gridded field `v` (levels × rows × columns, at coordinates z, y, x in one metric unit, any
    spacing) crosses `level`, the part at or above it counted inside. Returns vertices as fractional grid indices (n×3: level, row,
    column), unit normals pointing out (down the field's gradient; components along x, y, z) and triangles (m×3), one vertex per
    grid edge the surface crosses, each triangle wound counter-clockwise seen from outside in (x, y, z)."""
    L, R, C = v.shape
    lo = v[:-1, :-1, :-1].copy(); hi = lo.copy()
    for dz, dy, dx in _CORNER[1:]:
        s = v[dz:L - 1 + dz, dy:R - 1 + dy, dx:C - 1 + dx]
        np.minimum(lo, s, out=lo); np.maximum(hi, s, out=hi)
    kk, jj, ii = np.nonzero((lo < level) & (hi >= level))
    if kk.size == 0:
        return np.zeros((0, 3), np.float32), np.zeros((0, 3), np.float32), np.zeros((0, 3), np.uint32)
    flat = v.reshape(-1)
    corners = ((kk[:, None] + _CORNER[None, :, 0]) * R + jj[:, None] + _CORNER[None, :, 1]) * C + ii[:, None] + _CORNER[None, :, 2]
    ea, eb, out_dir = [], [], []                                                # per triangle: 3 edges (two grid points each), outward hint
    coords = lambda g: np.stack([z[g // (R * C)], y[(g // C) % R], x[g % C]], -1)
    for tet in _TETS:
        g = corners[:, tet]
        inside = flat[g] >= level
        cnt = inside.sum(1)
        go = np.take_along_axis(g, np.argsort(~inside, axis=1, kind="stable"), 1)   # inside corners first
        for want, tris in ((1, [((0, 1), (0, 2), (0, 3))]), (3, [((3, 0), (3, 1), (3, 2))]), (2, [((0, 2), (0, 3), (1, 3)), ((0, 2), (1, 3), (1, 2))])):
            m = cnt == want
            if not m.any(): continue
            gm = go[m]
            p = coords(gm)                                                       # (n, 4, 3)
            ins, outs = p[:, :want].mean(1), p[:, want:].mean(1)
            for tri in tris:
                ea.append(np.stack([gm[:, a] for a, _ in tri], 1)); eb.append(np.stack([gm[:, b] for _, b in tri], 1))
                out_dir.append(outs - ins)
    ea, eb, out_dir = np.concatenate(ea), np.concatenate(eb), np.concatenate(out_dir)
    lo_g, hi_g = np.minimum(ea, eb), np.maximum(ea, eb)
    keys, inv = np.unique((lo_g.astype(np.int64) * flat.size + hi_g).reshape(-1), return_inverse=True)
    tri = inv.reshape(-1, 3).astype(np.uint32)
    ga, gb = (keys // flat.size), (keys % flat.size)
    fa, fb = flat[ga], flat[gb]
    t = np.clip((level - fa) / np.where(fb != fa, fb - fa, 1), 0, 1)[:, None]
    idx = lambda g: np.stack([g // (R * C), (g // C) % R, g % C], -1).astype(np.float64)
    verts = idx(ga) + t * (idx(gb) - idx(ga))
    # outward normals: minus the gradient (central differences, one-sided at the edges), interpolated along the edge
    def grad(g):
        out = []
        for ax, (cs, n, stride) in enumerate(((z, L, R * C), (y, R, C), (x, C, 1))):
            i = (g // stride) % n
            a, b = np.maximum(i - 1, 0), np.minimum(i + 1, n - 1)
            out.append((flat[g + (b - i) * stride] - flat[g + (a - i) * stride]) / np.where(b > a, cs[b] - cs[a], 1))
        return np.stack(out, -1)
    nrm = -(grad(ga) * (1 - t) + grad(gb) * t)
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-12)
    # wind each triangle counter-clockwise seen from outside, in (x, y, z) (a right-handed frame: east, north, up)
    zz = lambda f: np.interp(f, np.arange(L), z)
    pos = np.stack([np.interp(verts[:, 2], np.arange(C), x), np.interp(verts[:, 1], np.arange(R), y), zz(verts[:, 0])], -1)
    a, b, c = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    flip = (np.cross(b - a, c - a) * out_dir[:, ::-1]).sum(1) < 0               # out_dir is (z, y, x)
    tri[flip] = tri[flip][:, [0, 2, 1]]
    return verts.astype(np.float32), nrm[:, ::-1].astype(np.float32), tri


# marching squares: corners 0 = (row, col), 1 = (row, col + 1), 2 = (row + 1, col + 1), 3 = (row + 1, col); edges 0 = 0-1, 1 = 1-2,
# 2 = 2-3, 3 = 3-0; a case is the sum of 2^corner over the corners at or above the level. The two saddles (5, 10) are decided by
# the cell's mean: above it, the high corners join.
_SQ_EDGES = ((0, 1), (1, 2), (2, 3), (3, 0))
_SQ_CASES = {1: [(3, 0)], 2: [(0, 1)], 3: [(3, 1)], 4: [(1, 2)], 6: [(0, 2)], 7: [(3, 2)], 8: [(2, 3)], 9: [(0, 2)], 11: [(1, 2)],
             12: [(1, 3)], 13: [(0, 1)], 14: [(3, 0)]}
_SQ_SADDLE = {5: ([(0, 1), (2, 3)], [(3, 0), (1, 2)]), 10: ([(3, 0), (1, 2)], [(0, 1), (2, 3)])}   # (mean above, mean below)


def rings(v: np.ndarray, level: float) -> np.ndarray:
    """The contour of a 2D field at `level` as line segments (n×2×2: [row, column] fractional grid indices of both ends)."""
    R, C = v.shape
    q = [v[:-1, :-1], v[:-1, 1:], v[1:, 1:], v[1:, :-1]]
    case = sum((q[k] >= level).astype(np.int32) << k for k in range(4))
    rc = [(0, 0), (0, 1), (1, 1), (1, 0)]
    def point(e, jj, ii):
        a, b = _SQ_EDGES[e]
        fa, fb = q[a][jj, ii], q[b][jj, ii]
        t = np.clip((level - fa) / np.where(fb != fa, fb - fa, 1), 0, 1)
        (ra, ca), (rb, cb) = rc[a], rc[b]
        return np.stack([jj + ra + t * (rb - ra), ii + ca + t * (cb - ca)], -1)
    segs = []
    for c, pairs in _SQ_CASES.items():
        jj, ii = np.nonzero(case == c)
        for e1, e2 in pairs:
            segs.append(np.stack([point(e1, jj, ii), point(e2, jj, ii)], 1))
    for c, (above, below) in _SQ_SADDLE.items():
        jj, ii = np.nonzero(case == c)
        hi = sum(q[k][jj, ii] for k in range(4)) / 4 >= level
        for pick, pairs in ((hi, above), (~hi, below)):
            for e1, e2 in pairs:
                segs.append(np.stack([point(e1, jj[pick], ii[pick]), point(e2, jj[pick], ii[pick])], 1))
    return np.concatenate(segs).astype(np.float32) if segs else np.zeros((0, 2, 2), np.float32)


def cube_products(cube: np.ndarray, lat_n: float, lon_w: float, tag: str) -> dict:
    """The shells, rings and cube picture from the cube (levels LEVELS_KM × rows × columns; first row/column centres at lat_n,
    lon_w; CUBE_K × 0.01 degrees apart). Writes {tag}.shell{dBZ}.bin.gz, {tag}.rings.bin.gz and {tag}.cube.png;
    returns their index entry.

    Positions are quantised to 16 bits over `box` (west, south, east, north, metres from, metres to); a shell file (gzipped) is
    its vertices (uint16 lon, lat, altitude), its normals (int8 × 127: east, north, up; padded so the triangles start on 4 bytes)
    and its triangles (uint32); the rings file (gzipped) is segments (uint16 lon, lat, lon, lat), grouped by level, then threshold."""
    res = CUBE_K * 0.01
    L, R, C = cube.shape
    filled = fill_down(cube)
    soft = soften_cube(filled)
    # closed shells: a ground level (the lowest level's rain carried to sea level) and empty levels under it, over the top and around
    v = np.pad(np.concatenate([soft[:1], soft]), ((1, 1), (1, 1), (1, 1)), constant_values=0.0)
    zk = np.array([-0.5, 0.0] + [float(k) for k in LEVELS_KM] + [float(LEVELS_KM[-1]) + 1.0])
    lat_mid = lat_n - (R - 1) * res / 2
    yk = -(np.arange(R + 2) - 1) * res * 111.32
    xk = (np.arange(C + 2) - 1) * res * 111.32 * math.cos(math.radians(lat_mid))
    box = (lon_w - res, lat_n - R * res, lon_w + C * res, lat_n + res, zk[0] * 1000, zk[-1] * 1000)
    q = lambda a, lo, hi: np.clip(np.round((a - lo) / (hi - lo) * 65535), 0, 65535).astype(np.uint16)
    lon_of = lambda col: lon_w + (col - 1) * res
    lat_of = lambda row: lat_n - (row - 1) * res
    shells = []
    for dbz in SHELL_DBZ:
        verts, nrm, tri = isosurface(v, zk, yk, xk, dbz)
        alt = np.interp(verts[:, 0], np.arange(len(zk)), zk) * 1000
        pos = np.stack([q(lon_of(verts[:, 2]), box[0], box[2]), q(lat_of(verts[:, 1]), box[1], box[3]), q(alt, box[4], box[5])], -1)
        n8 = np.round(nrm * 127).astype(np.int8).reshape(-1)
        n8 = np.concatenate([n8, np.zeros(-(pos.size * 2 + n8.size) % 4, np.int8)])   # the triangles start on a 4-byte boundary
        name = f"{tag}.shell{int(dbz)}.bin.gz"
        (OUT / name).write_bytes(gzip.compress(pos.astype("<u2").tobytes() + n8.tobytes() + tri.astype("<u4").tobytes(), 6, mtime=0))
        shells.append({"dbz": dbz, "file": name, "vertices": int(len(verts)), "triangles": int(len(tri))})
    groups, chunks, start = [], [], 0
    for km in RING_KM:
        lvl = np.pad(soft[LEVELS_KM.index(km)], 1, constant_values=0.0)
        for dbz in RING_DBZ:
            s = rings(lvl, dbz)
            if not len(s): continue
            chunks.append(np.stack([q(lon_of(s[:, 0, 1]), box[0], box[2]), q(lat_of(s[:, 0, 0]), box[1], box[3]),
                                    q(lon_of(s[:, 1, 1]), box[0], box[2]), q(lat_of(s[:, 1, 0]), box[1], box[3])], -1))
            groups.append({"km": float(km), "dbz": dbz, "start": start, "count": int(len(s))}); start += len(s)
    (OUT / f"{tag}.rings.bin.gz").write_bytes(gzip.compress(np.concatenate(chunks).astype("<u2").tobytes() if chunks else b"", 6, mtime=0))
    g = np.clip(np.round(np.where(filled > 0, filled, 0) * CUBE_ATLAS_SCALE), 0, 255).astype(np.uint8)
    Image.fromarray(g.reshape(L * R, C), "L").save(OUT / f"{tag}.cube.png", optimize=True)
    return {
        "tallest": tallest(filled, lat_n, lon_w), "tallest_columns": "[lon, lat, top m]: the height the rain falls below 18 dBZ",
        "box": [round(b, 5) for b in box],
        "shells": shells,
        "rings": {"file": f"{tag}.rings.bin.gz", "groups": groups},
        "cube": {"file": f"{tag}.cube.png", "levels_km": [float(k) for k in LEVELS_KM], "rows": R, "cols": C, "north": round(lat_n, 5),
                 "west": round(lon_w, 5), "res": res, "per_db": CUBE_ATLAS_SCALE,
                 "layout": "one grey picture: level by level from the lowest, each `rows` tall (north first) × `cols`; grey = dBZ × per_db, 0 = none"},
    }


def run_once() -> int:
    now = datetime.now(timezone.utc)
    at = datetime.fromisoformat(AT.replace("Z", "+00:00")) if AT else None
    t = common_stamp(f"{(at or now):%Y%m%d}", at)
    if t is None:
        print(f"{datetime.now():%H:%M:%S} radar3d: no common stamp yet", flush=True)
        return 0
    OUT.mkdir(parents=True, exist_ok=True)
    tag = f"{t:%Y%m%dT%H%M%S}Z"
    levels, cube = [], []
    for k in LEVELS_KM:
        dbz, meta = read_grid(key_for(f"MergedReflectivityQC_{k}", t))
        name = f"{tag}.{k}.png"
        slice_image(dbz, meta, volume=True).save(OUT / name, optimize=True)
        levels.append({"km": float(k), "file": name})
        lvl, lat_n, lon_w = cube_level(dbz, meta)
        cube.append(lvl)
        del dbz
    made = cube_products(np.stack(cube), lat_n, lon_w, tag)
    del cube
    top, meta = read_grid(key_for("EchoTop_18_00.50", t))
    comp, meta_c = read_grid(key_for("MergedReflectivityQCComposite_00.50", t))
    himg, cimg = tops_images(top, comp, meta_c)
    himg.save(OUT / f"{tag}.tops.h.png", optimize=True); cimg.save(OUT / f"{tag}.tops.c.png", optimize=True)
    cells = storm_cells(top, comp, meta_c)
    (OUT / f"{tag}.cells.json").write_text(json.dumps(cells, separators=(",", ":")))
    slice_image(comp, meta_c).save(OUT / f"{tag}.ground.png", optimize=True)
    keep = ({l["file"] for l in levels} | {s["file"] for s in made["shells"]}
            | {made["rings"]["file"], made["cube"]["file"], f"{tag}.tops.h.png", f"{tag}.tops.c.png", f"{tag}.cells.json", f"{tag}.ground.png"})
    for p in list(OUT.glob("*.png")) + list(OUT.glob("*.cells.json")) + list(OUT.glob("*.bin")) + list(OUT.glob("*.bin.gz")):
        if p.name not in keep: p.unlink()
    doc = {
        "valid_time": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "NOAA MRMS MergedReflectivityQC (3D mosaic, km above mean sea level), EchoTop_18, MergedReflectivityQCComposite",
        "bounds": list(fr.BBOX), "projection": "slices: rows evenly spaced in Web Mercator (as the flat radar); tops: plain latitude rows",
        "levels": levels,
        "tops": {"height": f"{tag}.tops.h.png", "color": f"{tag}.tops.c.png", "encoding": "decimetres = R*256 + G", "size": TOPS_N},
        "cells": f"{tag}.cells.json", "cells_columns": "[lon, lat, echo_top_m, composite_dbz]",
        "ground": f"{tag}.ground.png",
        **made,
        "note": "MRMS reaches 60 W; nothing above the flat radar beyond it. Shells, rings and the cube carry rain down to the ground "
                "where no beam reached the lowest levels (cube_products, fill_down)",
    }
    (OUT / "index.json").write_text(json.dumps(doc, indent=1))
    print(f"{datetime.now():%H:%M:%S} radar3d: volume {t:%H:%M:%S}Z, {len(levels)} levels", flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(0 if run_once() >= 0 else 1)
