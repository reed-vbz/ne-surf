"""
The 3D radar's data (components/map/radar3d.ts): the storm tops. Reed picked them from a round of looks on 2026-10-14 ("I like
the top of rain"), then on 2026-10-15 asked for no lines on them and for snow to show in 3D as the flat radar shows it. Everything
here is measured, from NOAA MRMS on the public noaa-mrms-pds bucket, at one 2-minute stamp:

* MergedReflectivityQC_{km}: the 3D mosaic of every radar, quality-controlled, on constant-altitude levels above mean sea level
  (33 of them, 0.5 to 19 km; 0.01 degree). LEVELS_KM of them are averaged onto the cube's 3 km cells (cube_level), carried down
  where no beam reached the lowest levels (fill_down), and each column's echo top is read from them (top_field: as NOAA finds echo
  tops, linear between the levels around the threshold, but only for rain that starts within TOP_START_KM of sea level and only
  where a beam reaches within TRUST_KM). The threshold is 18 dBZ in rain and 11 in snow and sleet (TOP_FROZEN_DB).
* MergedReflectivityQCComposite (the column maximum) and PrecipFlag (the surface type: the stamp nearest the mosaic's, which posts
  on the even minute), with HRRR's surface type (fetch_radar.hrrr_ptype_masks): the tops' colours, found as the flat radar finds
  its own (type_shares, tops_colour).

The tops are a height image and a colour picture with the light baked in (storm_tops); the tallest are labelled (tallest). MRMS
covers the US radars and the Canadian ones it ingests, to 60 W: east of that (and beyond every radar's reach) the 3D view shows
nothing above the flat radar, which still draws there (fetch_radar.py: Environment Canada, then a model estimate).

    cd workers && python -m nesurf.fetch_radar3d           # the newest complete volume → public/cache/radar3d/
    # a past storm, with that scan's own flat radar picture (ground.png) for the map to lay under it (2026-07-28 19:30Z: the
    # summer's largest 50 dBZ area over New England, a 13 km core)
    NESURF_RADAR3D_AT=2026-07-28T19:31:00Z NESURF_RADAR3D_OUT=../public/cache/radar3d-demo python -m nesurf.fetch_radar3d

Publishing (publish): every file but index.json carries the scan's stamp in its name and never changes once written; index.json
is replaced last, in one step; the previous volume's files stay until the next volume is published (a map that read the old index
can still load them). One run at a time per folder (a lock in workers/.scratch); a stamp already published is not built again.
"""
from __future__ import annotations

import fcntl
import json
import math
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

from . import fetch_radar as fr
from .common import CACHE_DIR, SCRATCH_DIR
from .fetch_storms import BUCKET, SESSION, read_grid, stamp

# every half kilometre to 9 km (where nearly all New England rain lives), then every kilometre to 19 km (thunderstorm tops; MRMS's
# highest level)
LEVELS_KM = ("00.50", "01.00", "01.50", "02.00", "02.50", "03.00", "03.50", "04.00", "04.50", "05.00", "05.50", "06.00", "06.50",
             "07.00", "07.50", "08.00", "08.50", "09.00", "10.00", "11.00", "12.00", "13.00", "14.00", "15.00", "16.00", "17.00", "18.00", "19.00")
COMPOSITE, FLAG = fr.PRODUCTS["dbz"], fr.PRODUCTS["flag"]
INDEX_REV = 2                              # the index's layout (2: storm tops only, coloured by surface type)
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
TOPS_CLOUD = (236.0, 240.0, 244.0)         # rain's tops where it is lighter than heavy: cloud white, which takes the light (in the key's
                                           # colours the dark greens of 30-35 dBZ shaded to a muddy olive)
TOPS_HEAVY_DBZ = (33.0, 36.5)              # rain turns from cloud white to the key's colours between these: its yellow (36.4 dBZ) and on
                                           # up, never through its greens (white over dark green made grey)
TOPS_SKY_SUN = (0.85, 0.55)                # the sky's share of the light and the sun's (scaled so a flat top in full sun is the key's colour):
                                           # a bright sky, so a shadow is ~0.7 of the key, not a muddy olive (at 0.6 / 0.7 it was ~0.5)
TOPS_SHADOW_SOFT_M = 2500.0                # a cast shadow deepens over this much height (metres as drawn) under the sun's line: soft edges
TOPS_AO = 0.6                              # how much less sky reaches a spot below its surroundings (ambient occlusion: the gaps between
                                           # towers darker than the open tops)
TOPS_TINT = (0.07, 0.02, -0.10)            # warm where the sun lights a top, cool where only the sky does (red, green, blue per unit of sun
                                           # share; twice this turned sunlit light greens toward the key's yellow-green, 36 dBZ)
TOPS_GLOW_DBZ = (38.0, 46.0)               # rain this heavy glows: the shade fades off it between these (the key's yellow to orange), so a
                                           # core keeps its colour in a shadow and never draws darker than the key
TOPS_GLOW_WINTER_DBZ = (27.0, 32.0)        # snow, mix and ice this heavy glow: the same share of their keys (5-45 dBZ, where rain's is
                                           # 5-65), where the snow key reaches its deep blues, so a heavy band is never shaded near black
TOPS_SHADE_LIFT = 2.5                      # the shading's vertical exaggeration: the 3D view's lift with the radar on (radar3d.ts)
TOPS_UNDER_M = 400                         # the height image's zero: no storm top sits this far under sea level, so the empty surface
                                           # never covers the map; a top is stored this much higher (radar3d.ts decodes with -400)
# The cube the tops are read from: each level cropped to where MRMS reaches inside the map's bounds and averaged over CUBE_K × CUBE_K
# of its 0.01 degree cells as reflectivity factor Z (so a core is not diluted the way averaging decibels would), then back to dBZ.
# MRMS marks a cell -999 where no radar beam reaches that altitude and -99 where one does and finds nothing (2026-07-28: -999 is
# 86% of the 0.5 km level and 26% of the 10 km one, the beam's reach).
CUBE_K = 3                                 # 0.03 degree cells (~3 km)
CUBE_EAST = -60.0                          # MRMS's last column (60.005 W)
CUBE_NONE = -30.0                          # no echo, as a value the top can be found across
NO_BEAM = -999.0
TOP_DBZ = 18.0                             # a storm's top: where its rain (3 km cells, as the cube) falls below 18 dBZ, the echo-top convention
TOP_FROZEN_DB = 7.0                        # snow's and sleet's tops are read this much lower (11 dBZ): ice returns about 7 dB less than water
                                           # of the same mass (dielectric factor |K|² 0.18-0.20 against 0.93), so 11 dBZ of snow is the 18 dBZ
                                           # of rain. At 18, a third of the snow the flat radar drew on 2026-01-26 03Z got a top, and that
                                           # third a flat 3 km one (median); at 11, the snow it draws solid nearly all does (99%, median top
                                           # ~5 km). Freezing rain falls as liquid: 18
TOP_MIN_M, TOP_N, TOP_SEP_KM = 8000, 6, 60  # labelled: tops of 8 km (26,000 ft) or more, the tallest 6, each the tallest within 60 km
TRUST_KM = 3.0                             # the 3D shows a column only where some radar's beam reaches this low (km above sea level, about
                                           # 160 km from a radar): farther out the beam passes over the rain and smears it upward (2026-10-15
                                           # 00:38Z: steady rain off Nova Scotia, first reached at 6 km, read 18 dBZ to 14.9 km); the flat radar
                                           # still shows the rain there
LIST_BACK_MIN = 40                         # the bucket is listed from this long before the wanted time (common_stamp looks at 30 minutes)
OUT = Path(os.environ.get("NESURF_RADAR3D_OUT") or CACHE_DIR / "radar3d")
AT = os.environ.get("NESURF_RADAR3D_AT")    # a past time (ISO, UTC) instead of the newest: the demo storm (MRMS keeps its archive)
STAMPED = re.compile(r"\d{8}T\d{6}Z\.")    # the files a volume writes start with its stamp; nothing else in OUT is touched


def latest_keys(product: str, day: str, since: datetime | None = None) -> list[str]:
    """The product's keys in one day's folder (YYYYMMDD), oldest first; with `since`, only those stamped after it."""
    after = f"&start-after=CONUS/{product}/{day}/MRMS_{product}_{since:%Y%m%d-%H%M%S}" if since else ""
    r = SESSION.get(f"{BUCKET}/?list-type=2&prefix=CONUS/{product}/{day}/{after}", timeout=30)
    r.raise_for_status()
    return re.findall(r"<Key>([^<]+)</Key>", r.text)


def common_stamp(day: str, at: datetime | None = None, since: datetime | None = None) -> datetime | None:
    """The newest 2-minute stamp that every level and the composite have posted in that day's folder (at or before `at`, when given)."""
    sets = []
    for p in [f"MergedReflectivityQC_{k}" for k in LEVELS_KM] + [COMPOSITE]:
        st = [stamp(k) for k in latest_keys(p, day, since)]
        if at is not None: st = [t for t in st if t <= at]
        sets.append(set(st[-15:]))
    both = set.intersection(*sets)
    return max(both) if both else None


def newest_stamp(at: datetime | None = None) -> datetime | None:
    """common_stamp for now (or `at`); just after midnight UTC, when the new day's folders hold a scan or two, the day before's."""
    when = at or datetime.now(timezone.utc)
    since = when - timedelta(minutes=LIST_BACK_MIN)
    days = [when] + ([when - timedelta(days=1)] if since.date() != when.date() else [])
    for d in days:
        t = common_stamp(f"{d:%Y%m%d}", at, since)
        if t is not None: return t
    return None


def flag_key(t: datetime) -> str | None:
    """The PrecipFlag grid to colour the scan at `t` with: the nearest stamp (it posts on the even minute, the mosaic about 40 s
    later) within fr.PAIR_TOLERANCE_S, as the flat radar pairs them; None when there is none."""
    lo = t - timedelta(seconds=fr.PAIR_TOLERANCE_S)
    keys = [k for d in sorted({lo.date(), t.date()}) for k in latest_keys(FLAG, f"{d:%Y%m%d}", lo)]
    near = min(keys, key=lambda k: abs((stamp(k) - t).total_seconds()), default=None)
    return near if near and abs((stamp(near) - t).total_seconds()) <= fr.PAIR_TOLERANCE_S else None


def key_for(product: str, t: datetime) -> str:
    return f"CONUS/{product}/{t:%Y%m%d}/MRMS_{product}_{t:%Y%m%d-%H%M%S}.grib2.gz"


def in_grid(meta: dict, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
    """Output pixels (rows of `lats` × columns of `lons`) that fall on the MRMS grid."""
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta["iDirectionIncrementInDegrees"], meta["jDirectionIncrementInDegrees"]
    return ((lats <= lat0) & (lats >= lat0 - (meta["Nj"] - 1) * dj))[:, None] & ((lons >= lon0) & (lons <= lon0 + (meta["Ni"] - 1) * di))[None, :]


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


def top_field(filled: np.ndarray, thr: float | np.ndarray = TOP_DBZ) -> np.ndarray:
    """Each column's storm top, metres (0: none): the rain at `thr` dBZ or more (one value, or one per column: frozen_threshold)
    from where it starts, at or below TOP_START_KM, up without a break, and the height where it falls below `thr`, linear between
    the two levels around it (as NOAA finds echo tops). A column has none when no rain starts that low: an echo aloft with nothing
    under it (an anvil out over dry ground, or the isolated echoes 10-18 km up that read 15-17 km "tops" over steady October rain
    on 2026-10-15), or a column fill_down left out (no beam within TRUST_KM). A break low down (drier air under the cloud) does not
    end it: rain that starts again at or below TOP_START_KM carries on. Rain to the top level tops out there."""
    z = np.array([float(k) for k in LEVELS_KM[: filled.shape[0]]]) * 1000
    thr = np.broadcast_to(np.asarray(thr, np.float32), filled.shape[1:])
    state = np.zeros(filled.shape[1:], np.int8)                                # 0 not started, 1 in the rain, 2 above its top
    top = np.zeros(filled.shape[1:], np.float32)
    for k in range(len(z)):
        on = filled[k] >= thr
        start = (state != 1) & on & (z[k] <= TOP_START_KM * 1000)
        end = (state == 1) & ~on
        if end.any():
            lo, hi = filled[k - 1][end], filled[k][end]
            f = np.clip((lo - thr[end]) / np.maximum(lo - hi, 1e-6), 0, 1)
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


def type_shares(f: np.ndarray | None, types: dict | None, lats: np.ndarray, lons: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The snow, mix and ice shares (0-1; at most 1 together, the rest is rain) at rows of `lats` × columns of `lons`, as the flat
    radar finds them (fetch_radar.render): snow where MRMS's surface type (`f`, already sampled there) or HRRR's (`types`) says
    snow, mix where HRRR has sleet or snow with rain, ice where it has freezing rain; the colder or riskier type on top (ice over
    mix over snow over rain). Either source may be missing: then the other decides (neither: all rain)."""
    shape = (len(lats), len(lons))
    snow = fr.blur(np.isin(f, list(fr.SNOW_CODES)).astype(np.float32)) if f is not None else np.zeros(shape, np.float32)
    mix = ice = np.zeros(shape, np.float32)
    if types is not None:
        t = fr.sample_masks(types, lats, lons)
        ice = t["cfrzr"]; mix = np.maximum(t["cicep"], np.minimum(t["csnow"], t["crain"])); snow = np.maximum(snow, t["csnow"])
    mix = mix * (1 - ice); snow = snow * (1 - ice) * (1 - mix)
    return snow, mix, ice


def frozen_threshold(shape: tuple[int, int], lat_n: float, lon_w: float, flag: np.ndarray | None, meta_c: dict, types: dict | None) -> np.ndarray:
    """top_field's threshold for each of the cube's columns (`shape`; first row/column centres at lat_n, lon_w): TOP_DBZ, less
    TOP_FROZEN_DB by the share of snow and sleet falling there (type_shares at the column's centre; `flag` on the composite's grid,
    `meta_c`), so the threshold eases across a rain/snow line instead of stepping."""
    res = CUBE_K * 0.01
    lats, lons = lat_n - np.arange(shape[0]) * res, lon_w + np.arange(shape[1]) * res
    f = None
    if flag is not None:
        lat0, lon0 = meta_c["latitudeOfFirstGridPointInDegrees"], meta_c["longitudeOfFirstGridPointInDegrees"]
        if lon0 > 180: lon0 -= 360
        rows = np.clip(np.round((lat0 - lats) / meta_c["jDirectionIncrementInDegrees"]), 0, meta_c["Nj"] - 1).astype(int)
        cols = np.clip(np.round((lons - lon0) / meta_c["iDirectionIncrementInDegrees"]), 0, meta_c["Ni"] - 1).astype(int)
        f = flag[np.ix_(rows, cols)]
    snow, mix, _ = type_shares(f, types, lats, lons)
    return (TOP_DBZ - TOP_FROZEN_DB * (snow + mix)).astype(np.float32)


def tops_colour(dz: np.ndarray, snow: np.ndarray | None = None, mix: np.ndarray | None = None, ice: np.ndarray | None = None) -> np.ndarray:
    """The storm tops' colour before the light, for the composite under them (dBZ) and the surface type there (type_shares): rain
    is cloud white (TOPS_CLOUD) until it is heavy, then the flat radar's own colours from its yellow up (TOPS_HEAVY_DBZ); snow,
    mix and ice are their own keys' colours throughout, as the flat radar draws them, so a snowstorm's tops read as snow at a
    glance (cloud white would say rain)."""
    lo, hi = TOPS_HEAVY_DBZ
    w = np.clip((dz - lo) / (hi - lo), 0, 1)[..., None]
    w = w * w * (3 - 2 * w)
    heavy, _ = fr.ramp(fr.RAIN, np.maximum(dz, hi))
    rgb = np.array(TOPS_CLOUD) * (1 - w) + heavy * w
    for share, stops in ((snow, fr.SNOW), (mix, fr.MIX), (ice, fr.ICE)):
        if share is None or not share.any(): continue
        key, _ = fr.ramp(stops, np.maximum(dz, stops[0][0]))
        rgb = rgb * (1 - share[..., None]) + key * share[..., None]
    return rgb


def tops_glow(dz: np.ndarray, winter: np.ndarray | None = None) -> np.ndarray:
    """How much each point keeps its colour in shade (0-1; shade_tops): rain from TOPS_GLOW_DBZ, snow, mix and ice (`winter`: their
    share) from TOPS_GLOW_WINTER_DBZ."""
    def ease(lo: float, hi: float) -> np.ndarray:
        g = np.clip((dz - lo) / (hi - lo), 0, 1)
        return g * g * (3 - 2 * g)
    g = ease(*TOPS_GLOW_DBZ)
    return g if winter is None else g * (1 - winter) + ease(*TOPS_GLOW_WINTER_DBZ) * winter


def shade_tops(rgb: np.ndarray, glow: np.ndarray, light: np.ndarray, sunny: np.ndarray) -> np.ndarray:
    """The tops' colours (`rgb`) under the light (tops_light): darker, a little greyer and cooler in shade, whiter and warmer where
    the sun strikes a slope square on; a flat top in full sun keeps its colour exactly, and heavy rain or snow (`glow`, tops_glow)
    keeps it in shade too (it glows)."""
    ksky, ksun = TOPS_SKY_SUN
    lz = math.sin(math.radians(TOPS_LIGHT[1]))
    f0 = ksun * lz / (ksky + ksun * lz)                                       # the sun's share on a flat top in full sun: no tint
    L, f = light[..., None], sunny[..., None]
    grey = (rgb @ np.array([0.299, 0.587, 0.114]))[..., None]
    base = rgb + (grey - rgb) * 0.25 * np.clip(1 - L, 0, 1)
    lit = np.where(L <= 1, base * L, base + (255 - base) * np.minimum((L - 1) * 0.6, 0.3)) * (1 + (f - f0) * np.array(TOPS_TINT))
    g = glow[..., None]
    lum = np.array([0.299, 0.587, 0.114])
    kept = np.where((lit @ lum > rgb @ lum)[..., None], lit, rgb)            # a core: its own colour, or brighter where the sun strikes it
    return np.clip(lit * (1 - g) + kept * g, 0, 255)


def storm_tops(top: np.ndarray, lat_n: float, lon_w: float, comp: np.ndarray, meta_c: dict, flag: np.ndarray | None = None,
               types: dict | None = None) -> tuple[Image.Image, Image.Image]:
    """The storm-tops surface (radar3d.ts) from the top field (top_field, on the cube's grid; first row/column centres at lat_n,
    lon_w). Returns its height image (TOPS_N square over fr.BBOX, pixel centres on the bounds' edges as the mesh's vertices;
    decimetres over -TOPS_UNDER_M in R*256+G, 0 where there is no top) and its colour picture (TOPS_TEX square, pixel centres half
    a pixel in, as a texture is sampled): the colours of the composite `comp` under it and of the surface type there (tops_colour;
    `flag` is MRMS's type grid, on the composite's, and `types` HRRR's masks, either of them None when missing), with the light
    baked in by tops_light and shade_tops, so the mesh needs no lighting and shows no facets; alpha 255 over the measured tops,
    under 250 on the edge.

    Inside the rain the heights are the measured tops softened as TOPS_SOFT says (over the rain only, so its edge keeps its
    height; a tower keeps its top). Outside it the surface eases from the nearest top to the ground over TOPS_SKIRT_KM, fading out
    toward the ground: a soft edge where there is no rain. The picture's light is softened further (a cubic B-spline)."""
    from scipy.ndimage import distance_transform_edt, map_coordinates
    res = CUBE_K * 0.01
    w, s, e, n = fr.BBOX
    cy = res * 111.32
    cx = cy * math.cos(math.radians(lat_n - (top.shape[0] - 1) * res / 2))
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
    f = flag[np.ix_(np.round(rows).astype(int), np.round(cols).astype(int))] if flag is not None else None
    snow, mix, ice = type_shares(f, types, lt, ln)
    rgb = tops_colour(dz, snow, mix, ice)
    # the light, baked (tops_light) on the surface as drawn (TOPS_SHADE_LIFT taller), from its heights softened a little more
    hs = gaussian_filter(at(H, lt, ln, 3), 1.0)
    light, sunny = tops_light(hs * TOPS_SHADE_LIFT, (e - w) / TOPS_TEX * 111_320.0 * np.cos(np.radians(lt)), (n - s) / TOPS_TEX * 111_320.0)
    light = np.where(sk >= 0.999, light, 0.55 * light + 0.45)                 # the glass edge glows a little, as light through cloud
    rgb = shade_tops(rgb, tops_glow(dz, snow + mix + ice), light, sunny)
    # alpha 255 over the measured tops (radar3d.ts draws them solid); under 250 on the eased edge, which it draws as glass, fading
    # to nothing at the foot (the edge is not measured: it shows where the tops end, then gets out of the way of the flat radar)
    ease = sk * sk * (3 - 2 * sk)
    alpha = np.where(sk >= 0.999, 255.0, np.minimum(235 * ease ** 1.5, 249))
    cimg = Image.fromarray(np.dstack([rgb, alpha]).round().clip(0, 255).astype(np.uint8), "RGBA")
    return himg, cimg


def save_png(img: Image.Image, name: str) -> str:
    """Write OUT/name whole or not at all (a temporary name, then renamed)."""
    tmp = OUT / f"{name}.tmp"
    img.save(tmp, format="PNG", optimize=True)
    os.replace(tmp, OUT / name)
    return name


def files_of(doc: dict | None) -> set[str]:
    """The files an index points at (none for a missing or unreadable one)."""
    if not isinstance(doc, dict): return set()
    tops = doc.get("tops") if isinstance(doc.get("tops"), dict) else {}
    return {f for f in (tops.get("height"), tops.get("color"), doc.get("ground")) if isinstance(f, str)}


def read_index() -> dict | None:
    try:
        return json.loads((OUT / "index.json").read_text())
    except (OSError, ValueError):
        return None


def publish() -> int:
    """Build and publish the newest complete volume (or the one at AT): 1 when it published one, 0 when there was nothing new."""
    at = datetime.fromisoformat(AT.replace("Z", "+00:00")) if AT else None
    t = newest_stamp(at)
    if t is None:
        print(f"{datetime.now():%H:%M:%S} radar3d: no complete scan yet", flush=True)
        return 0
    valid = t.strftime("%Y-%m-%dT%H:%M:%SZ")
    old = read_index()
    if (not AT and old and old.get("valid_time") == valid and old.get("rev") == INDEX_REV
            and all((OUT / f).exists() for f in files_of(old))):
        return 0                                                             # this scan is already up
    OUT.mkdir(parents=True, exist_ok=True)
    tag = f"{t:%Y%m%dT%H%M%S}Z"
    cube = []
    for k in LEVELS_KM:
        dbz, meta = read_grid(key_for(f"MergedReflectivityQC_{k}", t))
        lvl, lat_n, lon_w = cube_level(dbz, meta)
        cube.append(lvl)
        del dbz
    comp, meta_c = read_grid(key_for(COMPOSITE, t))
    fk = flag_key(t)
    flag = None
    if fk:
        flag, _ = read_grid(fk)
        if flag.shape != comp.shape: flag = None
    types = None
    try:                                                                     # ice and mix are an extra: rain and snow still draw
        types = fr.hrrr_ptype_masks(SESSION, t, cache=SCRATCH_DIR / "radar3d-ptype.npz" if AT else None)
    except Exception as ex:
        print(f"{datetime.now():%H:%M:%S} radar3d: HRRR type unavailable ({ex}); rain and snow from the MRMS flag only", flush=True)
    filled = fill_down(np.stack(cube))
    del cube
    top = top_field(filled, frozen_threshold(filled.shape[1:], lat_n, lon_w, flag, meta_c, types))
    del filled
    himg, cimg = storm_tops(top, lat_n, lon_w, comp, meta_c, flag, types)
    doc = {
        "valid_time": valid, "rev": INDEX_REV,
        "source": "NOAA MRMS MergedReflectivityQC (3D mosaic, km above mean sea level), MergedReflectivityQCComposite, PrecipFlag; "
                  "HRRR surface precipitation type",
        "bounds": list(fr.BBOX), "projection": "plain latitude rows",
        "tops": {"height": save_png(himg, f"{tag}.tops.h.png"), "color": save_png(cimg, f"{tag}.tops.c.png"),
                 "encoding": f"metres = (R*256 + G) * 10 - {TOPS_UNDER_M}", "size": TOPS_N, "texture_size": TOPS_TEX,
                 "light": f"baked into color: from {TOPS_LIGHT[0]:.0f}°, {TOPS_LIGHT[1]:.0f}° up, heights ×{TOPS_SHADE_LIFT}"},
        "tallest": tallest(top, lat_n, lon_w), "tallest_columns": "[lon, lat, top m]: where the rain, unbroken from near the ground, falls below 18 dBZ",
        "types": {"flag": stamp(fk).strftime("%Y-%m-%dT%H:%M:%SZ") if flag is not None else None,
                  "hrrr": str(types["key"]) if types is not None else None,
                  "colours": "rain: cloud white, the radar key from its yellow up; snow, mix, ice: their keys (as the flat radar)"},
        "note": "MRMS reaches 60 W: nothing above the flat radar beyond it",
    }
    if AT:
        # a past scan: the flat radar as it drew this one (without the Canadian composite and the model fill), for the map to lay under it
        ground = fr.render(comp, flag, meta_c, types).quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
        doc["ground"] = save_png(ground, f"{tag}.ground.png")
    tmp = OUT / "index.json.tmp"
    tmp.write_text(json.dumps(doc, indent=1))
    os.replace(tmp, OUT / "index.json")
    keep = files_of(doc) | files_of(old)                                     # the previous volume stays for maps that just read its index
    for p in OUT.iterdir():
        if p.is_file() and STAMPED.match(p.name) and p.name not in keep: p.unlink()
    print(f"{datetime.now():%H:%M:%S} radar3d: published {t:%H:%M:%S}Z (type: flag {'yes' if flag is not None else 'no'}, "
          f"HRRR {doc['types']['hrrr'] or 'no'})", flush=True)
    return 1


def run_once() -> int:
    """publish(), unless another run is publishing to the same folder (the radar watcher and a hand run, say): then 0."""
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    with (SCRATCH_DIR / f"radar3d-{OUT.name}.lock").open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"{datetime.now():%H:%M:%S} radar3d: another run is publishing {OUT.name}; skipping", flush=True)
            return 0
        return publish()


if __name__ == "__main__":
    raise SystemExit(0 if run_once() >= 0 else 1)
