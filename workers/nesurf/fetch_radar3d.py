"""
The 3D radar's data (components/map/radar3d.ts; Reed 2026-10-14: "the 3d view for the radar makes a weird view of the radar. I
want cool options that are accurate"). Everything here is measured, from NOAA MRMS on the public noaa-mrms-pds bucket:

* MergedReflectivityQC_{km} — the 3D mosaic of every radar, quality-controlled, on constant-altitude levels above mean sea level
  (33 of them, 0.5 to 19 km; 0.01 degree; every 2 minutes). LEVELS_KM of them, coloured with the flat radar's own ramps
  (fetch_radar.colorize) and resampled onto the radar frames' Web Mercator rows at half their resolution: each slice lies over
  the same BBOX as the flat radar, at its altitude ("volume" option: the slices stacked).
* The storm tops ("tops" option): each column's 18 dBZ echo top from the same 3D mosaic (top_field: found as NOAA finds echo
  tops, linear between the levels around the threshold, but only for rain that starts within TOP_START_KM of sea level and only
  where a beam reaches within TRUST_KM), as a height image, a colour picture (cloud white, the flat radar's colours where the
  composite under it is heavy; sunlit, shadowed and baked in) and height lines every TOPS_LINE_FT feet (storm_tops).
* EchoTop_18 and MergedReflectivityQCComposite (the column maximum) at the same stamp: the cells (cells.json) the shafts and
  prisms stand on, the storm tops' colours and the ground picture.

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
TOPS_N = 1025                              # the storm tops' height image is TOPS_N square (2^10 + 1: the mesh builder's fast path)
TOPS_TEX = 2049                            # its colour picture, TOPS_TEX square, with the light baked in
TOP_START_KM = 3.0                         # a storm column starts with rain at TOP_DBZ at or below this height (km above sea level)
TOPS_SOFT = (1.0, 1500.0)                  # the surface's softening inside the rain: neighbours within ~1 cube cell (σ, cells) whose tops
                                           # agree to ~1.5 km (σ, m) are averaged, so small differences smooth out and a tower standing
                                           # kilometres over its surroundings keeps its height (an edge-preserving, bilateral filter;
                                           # over the rain only, so its edge does not sag). Unsoftened, the 3 km tops drew steady rain
                                           # as a bed of spikes at the 3D view's 2.5× (2026-07-28: neighbouring tops differ by 230 m in
                                           # half the cells, by 1.1 km in a tenth, by 3.1 km in a hundredth); a plain 3 km gaussian took
                                           # 3.5 km off a 6 km-wide 12 km core, as the old surface's 9 km softening and taper took a
                                           # third off a small storm's top. The labels keep the exact tops
TOPS_SKIRT_KM = 5.0                        # outside the rain the surface eases to the ground over this far, fading out near it (a soft
                                           # edge instead of a cliff)
TOPS_LIGHT = (250.0, 38.0)                 # the sun, baked in: from the west-south-west, 38° up — a side light for the 3D view, which looks
                                           # north, so the towers' shadows fall across the view (lit from the north-west, the cartographic
                                           # convention, every side facing the camera was in shadow; from the south-west, the light came
                                           # from behind the camera and the shadows fell out of sight)
TOPS_CLOUD = (236.0, 240.0, 244.0)         # the tops' own colour where the rain under them is lighter than heavy: cloud white, which takes
                                           # the light (in the key's colours the dark greens of 30-35 dBZ shaded to a muddy olive)
TOPS_HEAVY_DBZ = (33.0, 36.5)              # from cloud white into the key's colours between these: its yellow (36.4 dBZ) and on up, never
                                           # through its greens (white over dark green made grey)
TOPS_SKY_SUN = (0.85, 0.55)                # the sky's share of the light and the sun's (scaled so a flat top in full sun is the key's colour):
                                           # a bright sky, so a shadow is ~0.7 of the key, not a muddy olive (at 0.6 / 0.7 it was ~0.5)
TOPS_SHADOW_SOFT_M = 2500.0                # a cast shadow deepens over this much height (metres as drawn) under the sun's line: soft edges
TOPS_AO = 0.6                              # how much less sky reaches a spot below its surroundings (ambient occlusion: the gaps between
                                           # towers darker than the open tops)
TOPS_TINT = (0.07, 0.02, -0.10)            # warm where the sun lights a top, cool where only the sky does (red, green, blue per unit of sun
                                           # share; twice this turned sunlit light greens toward the key's yellow-green, 36 dBZ)
TOPS_GLOW_DBZ = (38.0, 46.0)               # rain this heavy glows: the shade fades off it between these (the key's yellow to orange), so a
                                           # core keeps its colour in a shadow and never draws darker than the key
TOPS_SHADE_LIFT = 2.5                      # the shading's vertical exaggeration: the 3D view's lift with the radar on (radar3d.ts)
TOPS_LINE_FT = 10_000                      # height lines every this many feet (echo tops are read in thousands of feet), from TOPS_LINE_FROM_FT:
TOPS_LINE_FROM_FT = 20_000                 # nearly all rain tops out over 10,000 ft, so that line only traced the rain's edge
TOPS_UNDER_M = 400                         # the height image's zero: no storm top sits this far under sea level, so the empty surface
                                           # never covers the map; a top is stored this much higher (radar3d.ts decodes with -400)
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


def top_field(filled: np.ndarray) -> np.ndarray:
    """Each column's storm top, metres (0: none): the rain at TOP_DBZ or more from where it starts, at or below TOP_START_KM, up
    without a break, and the height where it falls below TOP_DBZ, linear between the two levels around it (as NOAA finds echo
    tops). A column has none when no rain starts that low: an echo aloft with nothing under it (an anvil out over dry ground, or
    the isolated echoes 10-18 km up that read 15-17 km "tops" over steady October rain on 2026-10-15), or a column fill_down left
    out (no beam within TRUST_KM). A break low down (drier air under the cloud) does not end it: rain that starts again at or
    below TOP_START_KM carries on. Rain to the top level tops out there."""
    z = np.array([float(k) for k in LEVELS_KM[: filled.shape[0]]]) * 1000
    state = np.zeros(filled.shape[1:], np.int8)                                # 0 not started, 1 in the rain, 2 above its top
    top = np.zeros(filled.shape[1:], np.float32)
    for k in range(len(z)):
        on = filled[k] >= TOP_DBZ
        start = (state != 1) & on & (z[k] <= TOP_START_KM * 1000)
        end = (state == 1) & ~on
        if end.any():
            lo, hi = filled[k - 1][end], filled[k][end]
            f = np.clip((lo - TOP_DBZ) / np.maximum(lo - hi, 1e-6), 0, 1)
            top[end] = z[k - 1] + f * (z[k] - z[k - 1])
        state[start] = 1; state[end] = 2
    top[state == 1] = z[-1]
    return top


def tallest(top: np.ndarray, lat_n: float, lon_w: float) -> list[list[float]]:
    """The tallest storms in the top field (top_field, on the cube's grid): tops of TOP_MIN_M or more, the tallest first, each the
    tallest within TOP_SEP_KM, at most TOP_N of [lon, lat, top m]."""
    res = CUBE_K * 0.01
    out: list[list[float]] = []
    kx = 111.32 * math.cos(math.radians(lat_n - top.shape[0] * res / 2))
    for idx in np.argsort(top, axis=None)[::-1]:
        r, c = divmod(int(idx), top.shape[1])
        if top[r, c] < TOP_MIN_M or len(out) >= TOP_N: break
        lon, lat = lon_w + c * res, lat_n - r * res
        if all(math.hypot((lon - o[0]) * kx, (lat - o[1]) * 111.32) > TOP_SEP_KM for o in out):
            out.append([round(lon, 3), round(lat, 3), int(round(float(top[r, c]), -2))])
    return out


def soften_tops(top: np.ndarray) -> np.ndarray:
    """The top field (metres, 0 = none) softened as TOPS_SOFT says: a bilateral filter over the tops only (0 where there are none)."""
    ss, sr = TOPS_SOFT
    k = int(math.ceil(2 * ss))
    inside = top > 0
    t = np.pad(top.astype(np.float64), k); m = np.pad(inside, k)
    num = np.zeros(top.shape); den = np.zeros(top.shape)
    R, C = top.shape
    for dy in range(-k, k + 1):
        for dx in range(-k, k + 1):
            ws = math.exp(-(dy * dy + dx * dx) / (2 * ss * ss))
            tv = t[k + dy:k + dy + R, k + dx:k + dx + C]
            w = ws * m[k + dy:k + dy + R, k + dx:k + dx + C] * np.exp(-((tv - top) ** 2) / (2 * sr * sr))
            num += w * tv; den += w
    return np.where(inside, num / np.maximum(den, 1e-12), 0.0).astype(np.float32)


def sun_visibility(ex: np.ndarray, mx: np.ndarray, my: float) -> np.ndarray:
    """How much of the sun (TOPS_LIGHT) each point of a height field sees, 0-1: the line toward the sun marched over the heights
    `ex` (metres as drawn; rows north → south, `mx` metres per column for each row, `my` per row), a point in shadow by as much as
    the heights stand over that line, fading in over TOPS_SHADOW_SOFT_M. Worked on every other point (shadows are soft)."""
    from scipy.ndimage import map_coordinates
    az, alt = map(math.radians, TOPS_LIGHT)
    k = 2
    e2, mx2, my2 = ex[::k, ::k].astype(np.float32), mx[::k] * k, my * k
    out = np.ones(e2.shape, np.float32)
    rr, cc = np.nonzero(e2 > 0)
    if len(rr):
        step = float(min(mx2.min(), my2))
        n = int(math.ceil(float(e2.max()) / math.tan(alt) / step)) + 1
        # only where a shadow can fall: the heights' box, widened by the longest shadow
        pr, pc = int(math.ceil(n * step / my2)) + 1, int(math.ceil(n * step / mx2.min())) + 1
        r0, r1 = max(rr.min() - pr, 0), min(rr.max() + pr + 1, e2.shape[0]); c0, c1 = max(cc.min() - pc, 0), min(cc.max() + pc + 1, e2.shape[1])
        sub = e2[r0:r1, c0:c1]
        ux, uy = math.sin(az), math.cos(az)                                   # toward the sun: east, north
        gr = np.arange(r0, r1, dtype=np.float64)[:, None] * np.ones((1, c1 - c0))
        gc = np.arange(c0, c1, dtype=np.float64)[None, :] * np.ones((r1 - r0, 1))
        worst = np.full(sub.shape, -np.inf, np.float32)
        for i in range(1, n + 1):
            h = map_coordinates(e2, [gr - i * step * uy / my2, gc + i * step * ux / mx2[r0:r1, None]], order=1, mode="constant", cval=0.0)
            np.maximum(worst, h - sub - i * step * math.tan(alt), out=worst)
        out[r0:r1, c0:c1] = np.clip(1 - worst / TOPS_SHADOW_SOFT_M, 0, 1)
    full = np.repeat(np.repeat(out, k, 0), k, 1)[: ex.shape[0], : ex.shape[1]]
    return gaussian_filter(full, 1.0)


def tops_light(ex: np.ndarray, mx: np.ndarray, my: float) -> tuple[np.ndarray, np.ndarray]:
    """The storm tops' light from their heights as drawn (`ex`, metres; rows north → south; `mx` metres per column for each row,
    `my` per row): 1 where a flat top stands in full sun (the key's own colour), and the sun's share of it (for the tint). The
    sun (TOPS_LIGHT) lights what faces it and casts soft shadows (sun_visibility); the sky lights what faces up, less of it into
    the gaps between towers (TOPS_AO, from how far a point lies under its surroundings at two scales)."""
    gy, gx = np.gradient(ex)                                                   # per point; rows run north → south
    sx, sy = gx / mx[:, None], -gy / my
    nz = 1 / np.sqrt(sx * sx + sy * sy + 1)
    az, alt = map(math.radians, TOPS_LIGHT)
    lx, ly, lz = math.cos(alt) * math.sin(az), math.cos(alt) * math.cos(az), math.sin(alt)
    facing = np.clip((-sx * lx - sy * ly + lz) * nz, 0, None)
    mxm = float(np.median(mx))
    occ = np.zeros(ex.shape, np.float32)
    for sig_m in (4000.0, 15000.0):
        occ += 0.5 * np.clip((gaussian_filter(ex, (sig_m / my, sig_m / mxm)) - ex) / (2 * sig_m), 0, 1)
    ksky, ksun = TOPS_SKY_SUN
    sky = ksky * (0.5 + 0.5 * nz) * (1 - TOPS_AO * occ)
    sun = ksun * facing * sun_visibility(ex, mx, my)
    return ((sky + sun) / (ksky + ksun * lz)).astype(np.float32), (sun / np.maximum(sky + sun, 1e-6)).astype(np.float32)


def tops_colour(dz: np.ndarray) -> np.ndarray:
    """The storm tops' colour before the light, for the composite under them (dBZ): cloud white (TOPS_CLOUD) where the rain is
    lighter than heavy, the flat radar's own colours from its yellow up (TOPS_HEAVY_DBZ)."""
    lo, hi = TOPS_HEAVY_DBZ
    w = np.clip((dz - lo) / (hi - lo), 0, 1)[..., None]
    w = w * w * (3 - 2 * w)
    heavy, _ = fr.ramp(fr.RAIN, np.maximum(dz, hi))
    return np.array(TOPS_CLOUD) * (1 - w) + heavy * w


def shade_tops(rgb: np.ndarray, dz: np.ndarray, light: np.ndarray, sunny: np.ndarray) -> np.ndarray:
    """The key's colours (`rgb`, for the composite `dz`) under the light (tops_light): darker, a little greyer and cooler in
    shade, whiter and warmer where the sun strikes a slope square on; a flat top in full sun keeps the key's colour exactly, and
    rain from TOPS_GLOW_DBZ up keeps it in shade too (it glows)."""
    ksky, ksun = TOPS_SKY_SUN
    lz = math.sin(math.radians(TOPS_LIGHT[1]))
    f0 = ksun * lz / (ksky + ksun * lz)                                       # the sun's share on a flat top in full sun: no tint
    L, f = light[..., None], sunny[..., None]
    grey = (rgb @ np.array([0.299, 0.587, 0.114]))[..., None]
    base = rgb + (grey - rgb) * 0.25 * np.clip(1 - L, 0, 1)
    lit = np.where(L <= 1, base * L, base + (255 - base) * np.minimum((L - 1) * 0.6, 0.3)) * (1 + (f - f0) * np.array(TOPS_TINT))
    lo, hi = TOPS_GLOW_DBZ
    g = np.clip((dz - lo) / (hi - lo), 0, 1)[..., None]
    g = g * g * (3 - 2 * g)
    lum = np.array([0.299, 0.587, 0.114])
    glow = np.where((lit @ lum > rgb @ lum)[..., None], lit, rgb)            # a core: its own colour, or brighter where the sun strikes it
    return np.clip(lit * (1 - g) + glow * g, 0, 255)


def storm_tops(top: np.ndarray, lat_n: float, lon_w: float, comp: np.ndarray, meta_c: dict) -> tuple[Image.Image, Image.Image, list]:
    """The storm-tops surface (radar3d.ts "tops") from the top field (top_field, on the cube's grid; first row/column centres at
    lat_n, lon_w). Returns its height image (TOPS_N square over fr.BBOX, pixel centres on the bounds' edges as the mesh's
    vertices; decimetres over -TOPS_UNDER_M in R*256+G, 0 where there is no top), its colour picture (TOPS_TEX square, pixel
    centres half a pixel in, as a texture is sampled: cloud white, or the flat radar's colours where the composite under it is
    heavy (tops_colour), with the light baked in by tops_light and shade_tops, so the mesh needs no lighting and shows no
    facets; alpha 255 over the measured tops, under 250 on the edge) and its height lines (every TOPS_LINE_FT feet from TOPS_LINE_FROM_FT, over the rain only: [(feet, n×2×2
    [lon, lat] segments)]).

    Inside the rain the heights are the measured tops softened as TOPS_SOFT says (over the rain only, so its edge keeps its
    height; a tower keeps its top). Outside it the surface eases from the nearest top to the ground over TOPS_SKIRT_KM, fading out
    toward the ground: a soft edge where there is no rain. The picture's light is softened further (a cubic B-spline)."""
    from scipy.ndimage import distance_transform_edt, map_coordinates
    res = CUBE_K * 0.01
    R, C = top.shape
    w, s, e, n = fr.BBOX
    cy = res * 111.32
    cx = cy * math.cos(math.radians(lat_n - (R - 1) * res / 2))
    inside = top > 0
    if inside.any():
        soft = soften_tops(top)
        d, (ri, ci) = distance_transform_edt(~inside, sampling=(cy, cx), return_indices=True)
        t = np.clip((d - 0.5 * min(cy, cx)) / TOPS_SKIRT_KM, 0, 1)
        ease = 1 - t * t * (3 - 2 * t)
        H = np.where(inside, soft, soft[ri, ci] * ease).astype(np.float32)
        skirt = np.where(inside, 1.0, ease).astype(np.float32)
    else:
        H = np.zeros(top.shape, np.float32); skirt = np.zeros(top.shape, np.float32)

    def at(field: np.ndarray, lats: np.ndarray, lons: np.ndarray, order: int) -> np.ndarray:
        rr, cc = np.meshgrid((lat_n - lats) / res, (lons - lon_w) / res, indexing="ij")
        # order 3 without the prefilter: a B-spline's smoothing, which never overshoots a cliff the way interpolation rings
        return map_coordinates(field, [rr, cc], order=order, mode="constant", cval=0.0, prefilter=False)

    lats, lons = np.linspace(n, s, TOPS_N), np.linspace(w, e, TOPS_N)
    hm = np.clip(at(H, lats, lons, 1), 0, 25_000)
    dm = np.where(hm > 0, np.round((hm + TOPS_UNDER_M) / 10), 0).astype(np.uint32)
    himg = Image.fromarray(np.dstack([(dm >> 8).astype(np.uint8), (dm & 255).astype(np.uint8), np.zeros(dm.shape, np.uint8)]), "RGB")

    lt = n - (np.arange(TOPS_TEX) + 0.5) / TOPS_TEX * (n - s)
    ln = w + (np.arange(TOPS_TEX) + 0.5) / TOPS_TEX * (e - w)
    sk = np.clip(at(skirt, lt, ln, 1), 0, 1)
    lat0, lon0 = meta_c["latitudeOfFirstGridPointInDegrees"], meta_c["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta_c["iDirectionIncrementInDegrees"], meta_c["jDirectionIncrementInDegrees"]
    rows = np.clip((lat0 - lt) / dj, 0, meta_c["Nj"] - 1.001); cols = np.clip((ln - lon0) / di, 0, meta_c["Ni"] - 1.001)
    dz = fr.bilinear(np.where(comp < -30, -10.0, comp).astype(np.float32), rows, cols)
    dz = np.where(in_grid(meta_c, lt, ln), dz, -10.0)
    rgb = tops_colour(dz)
    # the light, baked (tops_light) on the surface as drawn (TOPS_SHADE_LIFT taller), from its heights softened a little more
    hs = gaussian_filter(at(H, lt, ln, 3), 1.0)
    light, sunny = tops_light(hs * TOPS_SHADE_LIFT, (e - w) / TOPS_TEX * 111_320.0 * np.cos(np.radians(lt)), (n - s) / TOPS_TEX * 111_320.0)
    light = np.where(sk >= 0.999, light, 0.55 * light + 0.45)                 # the glass edge glows a little, as light through cloud
    rgb = shade_tops(rgb, dz, light, sunny)
    # alpha 255 over the measured tops (radar3d.ts draws them solid); under 250 on the eased edge, which it draws as glass, fading
    # to nothing at the foot (the edge is not measured: it shows where the tops end, then gets out of the way of the flat radar)
    ease = sk * sk * (3 - 2 * sk)
    alpha = np.where(sk >= 0.999, 255.0, np.minimum(235 * ease ** 1.5, 249))
    cimg = Image.fromarray(np.dstack([rgb, alpha]).round().clip(0, 255).astype(np.uint8), "RGBA")

    lines = []
    for ft in range(TOPS_LINE_FROM_FT, 70_001, TOPS_LINE_FT):
        m = ft * 0.3048
        if hm.max() < m: break
        sg = rings(hm, m)
        lat_s = n - sg[..., 0] / (TOPS_N - 1) * (n - s); lon_s = w + sg[..., 1] / (TOPS_N - 1) * (e - w)
        r = np.round((lat_n - lat_s.mean(1)) / res).astype(int); c = np.round((lon_s.mean(1) - lon_w) / res).astype(int)
        ok = (r >= 0) & (r < R) & (c >= 0) & (c < C)
        ok[ok] = inside[r[ok], c[ok]]                                          # on the measured tops, not the skirt
        if ok.any(): lines.append((ft, np.stack([lon_s[ok], lat_s[ok]], -1)))
    return himg, cimg, lines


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


def cube_products(cube: np.ndarray, lat_n: float, lon_w: float, tag: str, comp: np.ndarray | None = None, meta_c: dict | None = None) -> dict:
    """The shells, rings, cube picture and (given the composite at the same stamp) storm tops from the cube (levels LEVELS_KM ×
    rows × columns; first row/column centres at lat_n, lon_w; CUBE_K × 0.01 degrees apart). Writes {tag}.shell{dBZ}.bin.gz,
    {tag}.rings.bin.gz, {tag}.cube.png and {tag}.tops.{h,c}.png + {tag}.tops.lines.bin.gz; returns their index entry.

    Positions are quantised to 16 bits over `box` (west, south, east, north, metres from, metres to); a shell file (gzipped) is
    its vertices (uint16 lon, lat, altitude), its normals (int8 × 127: east, north, up; padded so the triangles start on 4 bytes)
    and its triangles (uint32); the rings and tops-lines files (gzipped) are segments (uint16 lon, lat, lon, lat), grouped."""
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
    top = top_field(filled)
    tops = None
    if comp is not None and meta_c is not None:
        himg, cimg, lines = storm_tops(top, lat_n, lon_w, comp, meta_c)
        himg.save(OUT / f"{tag}.tops.h.png", optimize=True); cimg.save(OUT / f"{tag}.tops.c.png", optimize=True)
        tg, tc, start = [], [], 0
        for ft, sg in lines:
            tc.append(np.stack([q(sg[:, 0, 0], box[0], box[2]), q(sg[:, 0, 1], box[1], box[3]), q(sg[:, 1, 0], box[0], box[2]), q(sg[:, 1, 1], box[1], box[3])], -1))
            tg.append({"ft": ft, "m": round(ft * 0.3048, 1), "start": start, "count": int(len(sg))}); start += len(sg)
        (OUT / f"{tag}.tops.lines.bin.gz").write_bytes(gzip.compress(np.concatenate(tc).astype("<u2").tobytes() if tc else b"", 6, mtime=0))
        tops = {"height": f"{tag}.tops.h.png", "color": f"{tag}.tops.c.png", "encoding": f"metres = (R*256 + G) * 10 - {TOPS_UNDER_M}", "size": TOPS_N,
                "texture_size": TOPS_TEX, "light": f"baked into color: from {TOPS_LIGHT[0]:.0f}°, {TOPS_LIGHT[1]:.0f}° up, heights ×{TOPS_SHADE_LIFT}",
                "lines": {"file": f"{tag}.tops.lines.bin.gz", "groups": tg}}
    return {
        **({"tops": tops} if tops else {}),
        "tallest": tallest(top, lat_n, lon_w), "tallest_columns": "[lon, lat, top m]: where the rain, unbroken from near the ground, falls below 18 dBZ",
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
    top, meta = read_grid(key_for("EchoTop_18_00.50", t))
    comp, meta_c = read_grid(key_for("MergedReflectivityQCComposite_00.50", t))
    made = cube_products(np.stack(cube), lat_n, lon_w, tag, comp, meta_c)
    del cube
    cells = storm_cells(top, comp, meta_c)
    (OUT / f"{tag}.cells.json").write_text(json.dumps(cells, separators=(",", ":")))
    slice_image(comp, meta_c).save(OUT / f"{tag}.ground.png", optimize=True)
    keep = ({l["file"] for l in levels} | {s["file"] for s in made["shells"]}
            | {made["rings"]["file"], made["cube"]["file"], f"{tag}.cells.json", f"{tag}.ground.png"}
            | ({made["tops"]["height"], made["tops"]["color"], made["tops"]["lines"]["file"]} if "tops" in made else set()))
    for p in list(OUT.glob("*.png")) + list(OUT.glob("*.cells.json")) + list(OUT.glob("*.bin")) + list(OUT.glob("*.bin.gz")):
        if p.name not in keep: p.unlink()
    doc = {
        "valid_time": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "NOAA MRMS MergedReflectivityQC (3D mosaic, km above mean sea level), EchoTop_18, MergedReflectivityQCComposite",
        "bounds": list(fr.BBOX), "projection": "slices: rows evenly spaced in Web Mercator (as the flat radar); tops: plain latitude rows",
        "levels": levels,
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
