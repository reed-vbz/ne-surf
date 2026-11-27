"""
The map's radar overlay: NOAA MRMS (Multi-Radar/Multi-Sensor) on the public noaa-mrms-pds bucket, drawn in NE Surf's
own colours. MergedReflectivityQCComposite_00.50 is every radar merged and quality-controlled (0.01 degree, a new
grid every 2 minutes, posted about a minute after the scan); PrecipFlag_00.00 is the surface precipitation type on
the same grid. Each new pair is cropped to BBOX, resampled onto Web Mercator rows (so the map can lay the image
between its corners without distortion), coloured, and written as one PNG frame. The last HISTORY_MIN minutes are
kept for the animation; older frames are deleted. Each frame also gets a storm-motion estimate (image pixels per
2-minute step, from FFT cross-correlation against the frame MOTION_BASE steps earlier) for the map's motion-matched
loop (lib/radarMotion.ts). Frames are named with RENDER_REV: a palette or extent change re-renders the window.

Colours (Reed, 2026-10-14, later that night: "this exact color format, the Weather Channel's palette"): the four ramps of
The Weather Channel app's radar key, sampled from its key bar, Rain green → yellow → red → dark red, Ice lavender → purple,
Mix pink → magenta, Snow cyan → dark teal, drawn solid like the original except a short fade-in over 5-10 dBZ so edges stay
soft. The MRMS type product knows rain and snow only, so ICE (freezing rain) and MIX (sleet, or rain and snow together) come
from the HRRR analysis's surface categorical type (CSNOW / CICEP / CFRZR / CRAIN, the nearest hour, byte-ranged from the AWS
mirror the way fetch_hrrr.py does, snapped onto a 3 km grid and kept in ptype.npz between passes).

PrecipFlag codes, from NOAA's table (github.com/NOAA-National-Severe-Storms-Laboratory/mrms-support,
GRIB2_TABLES/UserTable_MRMS_PrecipFlags.csv): -3 no coverage, 0 no precipitation, 1 warm stratiform rain, 3 snow,
6 convective rain, 7 rain mixed with hail, 10 cold stratiform rain, 91 tropical/stratiform rain mix,
96 tropical/convective rain mix.

East of the MRMS grid (it ends at 60 W, Reed 2026-10-14: "the radar is still cut off"): Environment Canada's radar
composite (MSC GeoMet WMS, RADAR_1KM_RRAI: every Canadian and American radar, 1 km, a mosaic every 6 minutes, to 50 W),
read from its 14-class discrete style (the WMS serves pictures, not values: each class colour maps back to its rain-rate
bin, and the bin's geometric middle to dBZ by Marshall-Palmer Z = 200 R^1.6). MRMS alone west of EC_SEAM, the composite
alone east of it, a blend between; the composite's slot is the newest at or before the frame's time (EC_MAX_LAG_MIN).
Inside the MRMS grid its own reflectivity is used even where its type product says "no coverage" (-3: it ends a degree
short of the reflectivity grid, which was the straight cut east of Nova Scotia): such echoes draw as rain.

Beyond every radar's range (Reed 2026-10-14: "100 percent coverage for the entire visual screen"): no radar reaches the open
Atlantic more than about 250 km out, so there the frame shows NOAA's RAP model simulated composite reflectivity (REFC; 13 km
grid where it reaches, the 32 km North America grid beyond; the two valid hours around the frame blended), PROBABILITY-MATCHED
each frame to the radar where both overlap (the model's rain area is cut to the radar's rain fraction, and its values are mapped
onto the radar's own distribution: RAP alone drew about twice the radar's rain area on 2026-10-14). Radar coverage is MRMS's
own "no coverage" value (-999) west of the seam and Environment Canada's coverage layer (RADAR_COVERAGE_RRAI.INV, painted where
NO radar reaches) east of it. The hand-off runs INSIDE coverage, over the outer COVER_RAMP_KM of each radar's reach (where its
beam is already above shallow rain): all model at the coverage edge, all radar that far in, so no dry gap or hard arc marks the
edge. The model is interpolated smoothly (Clough-Tocher, not linear triangles) and softened by MODEL_SMOOTH_KM so its 13 and
32 km cells draw as rounded shapes, not facets. GOES-19's satellite rain rate
was measured first and rejected: it caught 7% of the radar's rain (it reads cold cloud tops and misses shallow rain).

    cd workers && python -m nesurf.fetch_radar            # one pass: render any new frames → public/cache/radar/
    cd workers && python -m nesurf.fetch_radar --watch    # keep it current (checks every WATCH_S seconds; the 3D volume every RADAR3D_EVERY_S)
    NESURF_RADAR_OUT=/some/dir python -m nesurf.fetch_radar   # render into another folder (a check before restarting the watcher)
"""
from __future__ import annotations

import fcntl
import io
import json
import math
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.interpolate import CloughTocher2DInterpolator
from scipy.ndimage import distance_transform_edt, gaussian_filter, label, zoom
from scipy.spatial import cKDTree

from .common import BBox, CACHE_DIR
from .fetch_hrrr import AWS_BASE, _parse_idx, cycle_paths, decode_hrrr_messages
from .fetch_storms import BUCKET, SESSION, read_grid, stamp

PRODUCTS = {"dbz": "MergedReflectivityQCComposite_00.50", "flag": "PrecipFlag_00.00"}
BBOX = (-82.0, 35.0, -54.0, 52.0)        # W, S, E, N: everything the map can show; MRMS to 60 W, Environment Canada beyond (EC_SEAM)
HISTORY_MIN = 120
PAIR_TOLERANCE_S = 150                   # a type grid this close in time goes with a reflectivity grid
MIN_DBZ = 5.0                            # weaker echoes are left transparent (mostly clear-air noise); 5-8 dBZ fades in from nothing
SCALE = 1                                # output pixels per grid cell, each way (the 1 km grid itself; the map's linear filter smooths it)
RENDER_REV = 10                           # bump when the palette, extent or scale changes: frames carry it, older ones are re-rendered
WATCH_S = 60
OUT = Path(os.environ.get("NESURF_RADAR_OUT") or CACHE_DIR / "radar")

# Environment Canada's composite (MSC GeoMet) for everything east of the MRMS grid
EC_WMS = "https://geo.weather.gc.ca/geomet"
EC_LAYER, EC_STYLE = "RADAR_1KM_RRAI", "Radar-Rain_Dis-14colors"
EC_BBOX = (-64.0, 38.0, -54.0, 52.0)     # W, S, E, N: the MRMS grid's last degrees (for the seam) and everything east to the map's edge
EC_RES = 0.01                            # the composite's own 1 km, as 0.01 degree pixels of a plain lat/lon picture
EC_STEP_MIN = 6                          # a new mosaic every 6 minutes
EC_MAX_LAG_MIN = 20                      # the newest slot at or before a frame, up to this far back; else nothing east of the seam
EC_SEAM = (-60.3, -60.0)                 # MRMS alone west of the first longitude, the composite alone east of the second, blended between
EC_MAX_RAMP_DEG = 0.5                    # the stronger-echo rule ramps in over this far east of EC_BBOX's west edge
NETWORK_SOFT_KM = 6                      # MRMS ↔ Environment Canada hand-off softening where only one of them reaches
EC_DIR = OUT / "ec"                      # decoded class grids per slot, kept for the window
# the discrete style's classes, bottom of its legend upward: the bin's lower bound (mm/h) and the colour it is drawn in
# (GetLegendGraphic, sampled 2026-10-14; the top class is open-ended)
EC_CLASSES = [(0.1, (153, 204, 255)), (1.0, (0, 153, 255)), (2.0, (0, 255, 102)), (4.0, (0, 204, 0)), (8.0, (0, 153, 0)), (12.0, (0, 102, 0)),
              (16.0, (255, 255, 0)), (24.0, (255, 204, 0)), (32.0, (255, 153, 0)), (50.0, (255, 102, 0)), (64.0, (255, 0, 0)),
              (100.0, (255, 2, 153)), (125.0, (153, 51, 204)), (200.0, (102, 0, 153))]
EC_NONE = 255                            # class value for "nothing drawn"
EC_COVER_LAYER, EC_COVER_STYLE = "RADAR_COVERAGE_RRAI.INV", "Radar-Coverage_Inv-LightGray"   # painted where no radar reaches

# beyond radar range: NOAA RAP's simulated composite reflectivity (hourly, on AWS), probability-matched to the radar
RAP_BASE = "https://noaa-rap-pds.s3.amazonaws.com"
RAP_GRIDS = ("awp130pgrb", "awip32")    # 13 km where it reaches (to about 59.7 W), the 32 km North America grid beyond
MODEL_RES = 0.03                         # the grid the model is interpolated to over BBOX (as the HRRR type masks)
MODEL_DIR = OUT / "model"                # one grid per valid hour, kept for the window
MODEL_MAX_FH = 3                         # the latest cycle's analysis or a 1-3 hour forecast for each valid hour
COVER_RAMP_KM = 60                       # radar → model over the outer this-far of radar coverage (all model at the edge)
COVER_HOLE_KM2 = 2500                    # an uncovered patch smaller than this, enclosed by coverage, counts as covered
MODEL_BLEND_KM = 100                     # the 13 km grid hands over to the 32 km one over this far inside its edge
MODEL_SMOOTH_KM = 6                      # the model's softening (gaussian sigma) so 13/32 km cells draw as rounded shapes
MODEL_CACHE_REV = 2                      # bump when the cached model grid changes meaning (2: Clough-Tocher interpolation)
MODEL_MATCH_MIN = 3000                   # radar rain pixels (a 1-in-16 subsample) needed to match the model to it; else MODEL_FALLBACK_DBZ
MODEL_FALLBACK_DBZ = 25.0                # RAP's composite reflectivity at or above this drew the radar's rain area on 2026-10-14
FILL_NOTE = "Beyond radar range: NOAA RAP model estimate"

# The Weather Channel app's radar key, light → heavy, sampled across each bar of its key (screenshots, 2026-10-14)
TWC_RAIN = ["#65ea67", "#5ce15d", "#4dd152", "#41c44b", "#31b340", "#22a638", "#13972a", "#128322", "#0f6f16", "#005c04", "#084206",
            "#c3ca14", "#f6c307", "#e39c04", "#d87404", "#cc4e04", "#c12201", "#b00b05", "#a50806", "#980704", "#920301", "#7e0807"]
TWC_ICE = ["#b6a1ec", "#b79cec", "#b197e4", "#a994e0", "#a691da", "#a28dd7", "#9b86d2", "#9b82d1", "#947fcd", "#907ac8", "#8c77c4", "#8973c3", "#846ebe",
           "#8068b6", "#8063b3", "#7c5fb1", "#775aab", "#7457a7", "#6e51a2", "#694c9f", "#66499b", "#614499", "#614098", "#5a3c94", "#553b93"]
TWC_MIX = ["#f99bc9", "#f995c9", "#f390c3", "#ec8bbe", "#e685b8", "#e47fb3", "#e179ae", "#dd72ab", "#da6da6", "#d3669f", "#d1639f", "#ca5c96", "#c65690",
           "#c3508b", "#bd4b83", "#b84681", "#b43f7b", "#b13a76", "#ae3474", "#a92d6e", "#a52869", "#a02465", "#9c1d5f", "#961759", "#970d4c"]
TWC_SNOW = ["#8bebf6", "#82e4e7", "#7bd7df", "#72ced4", "#6cc4c8", "#63b9bc", "#60aeb6", "#59a3ac", "#549aa2", "#4a9096", "#45868d", "#3d7c84", "#356f77",
            "#2d646f", "#285a69", "#1f4f5f", "#1a4556", "#163848", "#113041", "#0e3241", "#0c3140", "#0c3140", "#0e2f42", "#0c3042", "#0d2f3d"]


def twc_ramp(hexes: list[str], lo: float, hi: float) -> list:
    """(dBZ, RGB, alpha) stops spread evenly from lo to hi dBZ: the first five fade in from nothing over about 11 dBZ (wide
    enough to span a smoothed echo edge, so edges stay soft), the rest solid like the original."""
    n = len(hexes); alphas = [0, 100, 170, 220, 245] + [255] * (n - 5)
    return [(lo + k * (hi - lo) / (n - 1), tuple(int(h[i:i + 2], 16) for i in (1, 3, 5)), alphas[k]) for k, h in enumerate(hexes)]


RAIN, ICE, MIX, SNOW = twc_ramp(TWC_RAIN, 5, 65), twc_ramp(TWC_ICE, 5, 45), twc_ramp(TWC_MIX, 5, 45), twc_ramp(TWC_SNOW, 5, 45)
RAMPS = {"rain": RAIN, "ice": ICE, "mix": MIX, "snow": SNOW}
LEGEND_WORDS = {"rain": "Rain", "ice": "Ice", "mix": "Mix", "snow": "Snow"}
SNOW_CODES = {3}                         # MRMS PrecipFlag: snow (hail, code 7, is just the red top of the rain ramp, as in the original)

# surface precipitation type from the HRRR analysis, for ice and mix (and a second opinion on snow)
PTYPE_VARS = ("CSNOW", "CICEP", "CFRZR", "CRAIN")
PTYPE_RES = 0.03                         # the grid the HRRR points are snapped to (HRRR's own spacing is 3 km)
PTYPE_SNAP = 0.06                        # a grid point farther than this (in cos-lat degrees, ~6 km) from any HRRR point gets nothing
PTYPE_FILE = OUT / "ptype.npz"           # the newest hour's masks, kept between passes
PTYPE_MAX_AGE_H = 3                      # a cached hour older than this is not used; the MRMS flag alone decides rain vs snow

# storm motion: the shift between a frame and the one MOTION_BASE steps (30 minutes) earlier, on MOTION_DOWN× block-averaged alpha
MOTION_BASE = 15
MOTION_MIN_BASE = 5                      # at least 10 minutes apart, else the estimate is too coarse to publish
MOTION_DOWN = 4
MOTION_MIN_COVER = 400                   # lit cells (after the downscale) each frame needs, else no estimate
MOTION_MAX = 25                          # downscaled pixels over the baseline (100 km in 30 min); beyond it the match is not believed
MOTION_FILE = OUT / "motion.json"        # file name → [dx, dy] per step (or null), kept between passes


def ramp(stops: list, dbz: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Linear colour and alpha along the stops; values below the first stop get alpha 0."""
    xs = np.array([s[0] for s in stops], float)
    rgb = np.stack([np.interp(dbz, xs, [s[1][k] for s in stops]) for k in range(3)], axis=-1)
    a = np.interp(dbz, xs, [s[2] for s in stops])
    return rgb, np.where(dbz < xs[0], 0, a)


def mercator_sample(meta: dict) -> tuple[np.ndarray, np.ndarray, int, int, np.ndarray, np.ndarray]:
    """Fractional source rows and columns for an output image SCALE times finer than the grid, with rows evenly spaced
    in Web Mercator y (so the map can stretch it between its corners without distortion), plus each row's latitude and
    each column's longitude."""
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta["iDirectionIncrementInDegrees"], meta["jDirectionIncrementInDegrees"]
    w, s, e, n = BBOX
    width = int(round((e - w) / di)) * SCALE
    merc = lambda lat: math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    px = math.radians(di) / SCALE                                   # one output pixel, in Mercator radians
    height = int(round((merc(n) - merc(s)) / px))
    ys = merc(n) - (np.arange(height) + 0.5) * px
    lats = np.degrees(2 * np.arctan(np.exp(ys)) - math.pi / 2)
    rows = np.clip((lat0 - lats) / dj, 0, meta["Nj"] - 1.001)        # MRMS rows run north → south
    lons = w + (np.arange(width) + 0.5) * di / SCALE
    cols = np.clip((lons - lon0) / di, 0, meta["Ni"] - 1.001)
    return rows, cols, width, height, lats, lons


def ptype_candidates(now: datetime) -> list[tuple[datetime, int]]:
    """(cycle, forecast hour) pairs whose valid hour is at most 30 minutes ahead of `now`, nearest valid hour first (ties: the
    analysis before the 1-hour forecast), over the last six cycles."""
    top = now.replace(minute=0, second=0, microsecond=0)
    out = []
    for back in range(0, 7):
        cycle = top - timedelta(hours=back)
        for fh in (0, 1):
            valid = cycle + timedelta(hours=fh)
            if valid <= now + timedelta(minutes=30):
                out.append((abs((valid - now).total_seconds()), fh, cycle, fh))
    out.sort(key=lambda x: (x[0], x[1]))
    return [(c, f) for _, _, c, f in out]


def hrrr_ptype_masks(session, now: datetime, cache: Path | None = None) -> dict | None:
    """The nearest HRRR hour's surface type as 0/1 masks on the PTYPE_RES grid over BBOX: {key, valid, lat, lon, csnow, cicep,
    cfrzr, crain}. Read from `cache` (PTYPE_FILE; a past storm's run keeps its own) when it already holds that hour; None when
    nothing recent can be read."""
    cache = cache or PTYPE_FILE
    w, s, e, n = BBOX
    lat = np.arange(s, n + PTYPE_RES / 2, PTYPE_RES); lon = np.arange(w, e + PTYPE_RES / 2, PTYPE_RES)
    cached = None
    if cache.exists():
        try:
            with np.load(cache) as z: cached = {k: z[k] for k in z.files}
        except (OSError, ValueError):
            cached = None
    for cycle, fh in ptype_candidates(now):
        key = f"{cycle:%Y%m%d%H}f{fh:02d}"
        if cached is not None and str(cached["key"]) == key and abs(float(cached["lon"][-1]) - lon[-1]) < PTYPE_RES and abs(float(cached["lon"][0]) - lon[0]) < PTYPE_RES:
            return cached
        d, f = cycle_paths(cycle, fh); base = f"{AWS_BASE}/{d}/{f}"
        try:
            r = session.get(base + ".idx", timeout=30)
            if r.status_code != 200: continue
            rows = _parse_idx(r.text)
            want = [i for i, (_, var, lvl) in enumerate(rows) if var in PTYPE_VARS and lvl == "surface"]
            if len(want) != 4 or want[-1] - want[0] != 3: continue       # the four sit together in the file
            start, last = rows[want[0]][0], want[-1]
            end = rows[last + 1][0] - 1 if last + 1 < len(rows) else None
            g = session.get(base, headers={"Range": f"bytes={start}-" if end is None else f"bytes={start}-{end}"}, timeout=120)
            if g.status_code not in (200, 206): continue
            msgs = decode_hrrr_messages(g.content, BBox(south=s, north=n, west=w, east=e), pad=0.1)
        except Exception as ex:                                        # a missing hour or a bad read: try the next candidate
            print(f"{datetime.now():%H:%M:%S} radar: HRRR type {key} unavailable ({ex})", flush=True)
            continue
        if len(msgs) != 4: continue
        src = msgs[0]
        tree = cKDTree(np.c_[src["lon"] * np.cos(np.radians(src["lat"])), src["lat"]])
        glat, glon = np.meshgrid(lat, lon, indexing="ij")
        dist, idx = tree.query(np.c_[(glon * np.cos(np.radians(glat))).ravel(), glat.ravel()], distance_upper_bound=PTYPE_SNAP)
        ok = idx < len(src["lat"])
        out = {"key": np.array(key), "valid": np.array(src["valid_time"]), "lat": lat, "lon": lon}
        for name, m in zip(("csnow", "cicep", "cfrzr", "crain"), msgs):   # the .idx order: CSNOW, CICEP, CFRZR, CRAIN
            v = np.nan_to_num(np.asarray(m["values"], float), nan=0.0)
            mask = np.zeros(len(ok), np.uint8); mask[ok] = v[idx[ok]] > 0.5
            out[name] = mask.reshape(glat.shape)
        tmp = cache.with_suffix(".tmp.npz"); np.savez(tmp, **out); tmp.replace(cache)
        return out
    if cached is not None:
        valid = datetime.strptime(str(cached["valid"]), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        if now - valid <= timedelta(hours=PTYPE_MAX_AGE_H):
            return cached
    return None


def sample_masks(types: dict, lats: np.ndarray, lons: np.ndarray) -> dict[str, np.ndarray]:
    """Each type mask as a 0..1 share at every output row's latitude and column's longitude: smoothed on its own 3 km grid
    first, then bilinear onto the 1 km pixels, so type edges are gentle at the scale the model resolves (nearest-cell sampling
    drew the 3 km cells as stair-stepped tiles)."""
    gi = np.clip((lats - types["lat"][0]) / PTYPE_RES, 0, len(types["lat"]) - 1.001)
    gj = np.clip((lons - types["lon"][0]) / PTYPE_RES, 0, len(types["lon"]) - 1.001)
    return {k: bilinear(blur(types[k].astype(np.float32)), gi, gj) for k in ("csnow", "cicep", "cfrzr", "crain")}


def bilinear(grid: np.ndarray, rows: np.ndarray, cols: np.ndarray) -> np.ndarray:
    r0, c0 = np.floor(rows).astype(int), np.floor(cols).astype(int)
    fr, fc = (rows - r0)[:, None].astype(np.float32), (cols - c0)[None, :].astype(np.float32)
    g = lambda dr, dc: grid[np.ix_(r0 + dr, c0 + dc)].astype(np.float32)
    return (g(0, 0) * (1 - fr) * (1 - fc) + g(0, 1) * (1 - fr) * fc + g(1, 0) * fr * (1 - fc) + g(1, 1) * fr * fc)


def ec_class_dbz() -> np.ndarray:
    """dBZ for each class (index) by Marshall-Palmer at the geometric middle of its bin; the open top bin runs to 1.25× its floor."""
    lows = [c[0] for c in EC_CLASSES]
    out = []
    for k, lo in enumerate(lows):
        hi = lows[k + 1] if k + 1 < len(lows) else lo * 1.25
        out.append(10 * math.log10(200) + 16 * math.log10(math.sqrt(lo * hi)))
    return np.array(out, np.float32)


def ec_decode(rgba: np.ndarray) -> np.ndarray:
    """The style's picture → a class index per pixel (EC_NONE where transparent or an unknown colour)."""
    rgb = rgba[..., :3].astype(np.int32)
    cols = np.array([c[1] for c in EC_CLASSES], np.int32)
    dist = ((rgb[..., None, :] - cols[None, None, :, :]) ** 2).sum(axis=-1)      # (h, w, classes)
    k = dist.argmin(axis=-1).astype(np.uint8)
    ok = (rgba[..., 3] > 0) & (np.take_along_axis(dist, k[..., None].astype(np.intp), axis=-1)[..., 0] <= 3 * 12 ** 2)
    return np.where(ok, k, EC_NONE).astype(np.uint8)


def ec_slot(t: datetime) -> datetime:
    """The mosaic slot at or before `t` (slots are every EC_STEP_MIN minutes on the hour)."""
    return t.replace(second=0, microsecond=0, minute=t.minute - t.minute % EC_STEP_MIN)


def ec_fetch(session, slot: datetime) -> np.ndarray | None:
    """The composite for one slot as a class grid on EC_BBOX at EC_RES (rows north → south), from EC_DIR or the WMS; None when the
    service has nothing for that slot."""
    EC_DIR.mkdir(parents=True, exist_ok=True)
    path = EC_DIR / f"{slot:%Y%m%dT%H%M}Z.npz"
    if path.exists():
        try:
            with np.load(path) as z: return z["classes"]
        except (OSError, ValueError, KeyError):
            pass
    w, s_, e, n = EC_BBOX
    width, height = int(round((e - w) / EC_RES)), int(round((n - s_) / EC_RES))
    params = {"service": "WMS", "version": "1.3.0", "request": "GetMap", "layers": EC_LAYER, "styles": EC_STYLE, "crs": "EPSG:4326",
              "bbox": f"{s_},{w},{n},{e}", "width": width, "height": height, "format": "image/png", "transparent": "true",
              "time": slot.strftime("%Y-%m-%dT%H:%M:%SZ")}
    r = session.get(EC_WMS, params=params, timeout=120)
    if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/"):
        return None
    classes = ec_decode(np.asarray(Image.open(io.BytesIO(r.content)).convert("RGBA")))
    tmp = path.with_suffix(".tmp.npz"); np.savez_compressed(tmp, classes=classes, slot=np.array(slot.strftime("%Y-%m-%dT%H:%M:%SZ"))); tmp.replace(path)
    return classes


def ec_for(session, t: datetime, memo: dict) -> np.ndarray | None:
    """The newest slot at or before the frame's time within EC_MAX_LAG_MIN, remembered per pass."""
    slot = ec_slot(t)
    for back in range(0, EC_MAX_LAG_MIN // EC_STEP_MIN + 1):
        at = slot - timedelta(minutes=back * EC_STEP_MIN)
        if at not in memo:
            try:
                memo[at] = ec_fetch(session, at)
            except Exception as ex:                                     # the service down: nothing east of the seam this pass
                print(f"{datetime.now():%H:%M:%S} radar: Environment Canada {at:%H:%M} unavailable ({ex})", flush=True)
                memo[at] = None
        if memo[at] is not None:
            return memo[at]
    return None


def ec_sample(classes: np.ndarray, lats: np.ndarray, lons: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The composite's dBZ at every output pixel (no echo counts as -10, as for MRMS) and a 0/1 mask of the pixels EC_BBOX covers."""
    w, s_, e, n = EC_BBOX
    dbz = np.full(classes.shape, -10.0, np.float32)
    lit = classes != EC_NONE
    dbz[lit] = ec_class_dbz()[classes[lit]]
    gi = np.clip((n - lats) / EC_RES - 0.5, 0, classes.shape[0] - 1.001)
    gj = np.clip((lons - w) / EC_RES - 0.5, 0, classes.shape[1] - 1.001)
    inside = ((lats >= s_) & (lats <= n))[:, None] & ((lons >= w) & (lons <= e))[None, :]
    return bilinear(dbz, gi, gj), inside.astype(np.float32)


def ec_cover_sample(covered: np.ndarray, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
    """Environment Canada's coverage (1 = a radar reaches) at every output pixel; 0 outside EC_BBOX."""
    w, s_, e, n = EC_BBOX
    gi = np.clip((n - lats) / EC_RES - 0.5, 0, covered.shape[0] - 1.001)
    gj = np.clip((lons - w) / EC_RES - 0.5, 0, covered.shape[1] - 1.001)
    inside = ((lats >= s_) & (lats <= n))[:, None] & ((lons >= w) & (lons <= e))[None, :]
    return bilinear(covered.astype(np.float32), gi, gj) * inside


def ec_weight(lons: np.ndarray) -> np.ndarray:
    """MRMS's share by longitude: 1 west of the seam, 0 east of it, linear across."""
    a, b = EC_SEAM
    return np.clip((b - lons) / (b - a), 0, 1).astype(np.float32)[None, :]


def ec_cover_fetch(session, slot: datetime) -> np.ndarray | None:
    """Environment Canada's radar coverage for one slot on EC_BBOX at EC_RES (rows north → south): True where a radar reaches.
    The service paints the INVERSE (where no radar reaches), so covered = transparent. None when the service has nothing."""
    EC_DIR.mkdir(parents=True, exist_ok=True)
    path = EC_DIR / f"{slot:%Y%m%dT%H%M}Z.cover.npz"
    if path.exists():
        try:
            with np.load(path) as z: return z["covered"]
        except (OSError, ValueError, KeyError):
            pass
    w, s_, e, n = EC_BBOX
    width, height = int(round((e - w) / EC_RES)), int(round((n - s_) / EC_RES))
    params = {"service": "WMS", "version": "1.3.0", "request": "GetMap", "layers": EC_COVER_LAYER, "styles": EC_COVER_STYLE, "crs": "EPSG:4326",
              "bbox": f"{s_},{w},{n},{e}", "width": width, "height": height, "format": "image/png", "transparent": "true",
              "time": slot.strftime("%Y-%m-%dT%H:%M:%SZ")}
    r = session.get(EC_WMS, params=params, timeout=120)
    if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image/"):
        return None
    covered = np.asarray(Image.open(io.BytesIO(r.content)).convert("RGBA"))[..., 3] == 0
    tmp = path.with_suffix(".tmp.npz"); np.savez_compressed(tmp, covered=covered); tmp.replace(path)
    return covered


def ec_cover_for(session, t: datetime, memo: dict) -> np.ndarray | None:
    """The coverage at the newest slot at or before the frame's time within EC_MAX_LAG_MIN, remembered per pass."""
    slot = ec_slot(t)
    for back in range(0, EC_MAX_LAG_MIN // EC_STEP_MIN + 1):
        at = slot - timedelta(minutes=back * EC_STEP_MIN)
        if at not in memo:
            try:
                memo[at] = ec_cover_fetch(session, at)
            except Exception as ex:
                print(f"{datetime.now():%H:%M:%S} radar: Environment Canada coverage {at:%H:%M} unavailable ({ex})", flush=True)
                memo[at] = None
        if memo[at] is not None:
            return memo[at]
    return None


def model_grid() -> tuple[np.ndarray, np.ndarray]:
    """The model grid's latitudes (south → north) and longitudes over BBOX."""
    w, s_, e, n = BBOX
    return np.arange(s_, n + MODEL_RES / 2, MODEL_RES), np.arange(w, e + MODEL_RES / 2, MODEL_RES)


def to_model_grid(lat: np.ndarray, lon: np.ndarray, values: np.ndarray) -> np.ndarray:
    """Scattered model points → the MODEL_RES grid, a smooth (C1) surface between them, so no 13 or 32 km blocks and no
    triangle facets; clipped to the points' own range (the cubic can overshoot a sharp edge); NaN outside their hull."""
    glat, glon = model_grid()
    ok = np.isfinite(values)
    k = np.cos(np.radians(45.0))                                       # one longitude scale for the whole box: within 1% of true here
    v = values[ok].astype(np.float32)
    f = CloughTocher2DInterpolator(np.c_[lon[ok] * k, lat[ok]], v)
    LA, LO = np.meshgrid(glat, glon, indexing="ij")
    return np.clip(f(LO * k, LA), v.min(), v.max()).astype(np.float32)


def rap_candidates(valid: datetime) -> list[tuple[datetime, int]]:
    """(cycle, forecast hour) pairs valid at `valid`, the shortest forecast first (the analysis when it is out)."""
    return [(valid - timedelta(hours=fh), fh) for fh in range(0, MODEL_MAX_FH + 1)]


def rap_refc(session, cycle: datetime, fh: int, grid: str) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    """RAP's composite reflectivity (dBZ) as points (lat, lon, value) inside BBOX; None when that file is not out yet."""
    base = f"{RAP_BASE}/rap.{cycle:%Y%m%d}/rap.t{cycle:%H}z.{grid}f{fh:02d}.grib2"
    r = session.get(base + ".idx", timeout=30)
    if r.status_code != 200:
        return None
    lines = r.text.strip().splitlines()
    i = next((k for k, l in enumerate(lines) if ":REFC:entire atmosphere:" in l), None)
    if i is None:
        return None
    start = int(lines[i].split(":")[1]); end = int(lines[i + 1].split(":")[1]) - 1 if i + 1 < len(lines) else None
    g = session.get(base, headers={"Range": f"bytes={start}-" if end is None else f"bytes={start}-{end}"}, timeout=120)
    if g.status_code not in (200, 206):
        return None
    w, s_, e, n = BBOX
    m = decode_hrrr_messages(g.content, BBox(south=s_, north=n, west=w, east=e), pad=0.6)
    if not m:
        return None
    v = np.asarray(m[0]["values"], float)
    return np.asarray(m[0]["lat"], float), np.asarray(m[0]["lon"], float), v


def model_hour(session, valid: datetime) -> np.ndarray | None:
    """The model's dBZ for one valid hour on the MODEL_RES grid: the 13 km grid where it reaches, the 32 km grid beyond. Cached in
    MODEL_DIR (a later pass replaces a forecast with the analysis once that is out)."""
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    path = MODEL_DIR / f"{valid:%Y%m%dT%H}Z.npz"
    cached = None
    if path.exists():
        try:
            with np.load(path) as z:
                cached = (int(z["fh"]), z["dbz"]) if int(z["rev"]) == MODEL_CACHE_REV else None
        except (OSError, ValueError, KeyError):
            cached = None
    for cycle, fh in rap_candidates(valid):
        if cached is not None and cached[0] <= fh:
            return cached[1]
        parts = []
        try:
            for grid in RAP_GRIDS:
                pts = rap_refc(session, cycle, fh, grid)
                if pts is None: break
                parts.append(to_model_grid(*pts))
        except Exception as ex:                                          # a bad read: try the next candidate
            print(f"{datetime.now():%H:%M:%S} radar: RAP {cycle:%Y%m%d%H}f{fh:02d} unavailable ({ex})", flush=True)
            continue
        if len(parts) != len(RAP_GRIDS):
            continue
        dbz = blend_grids(parts[0], parts[1])
        tmp = path.with_suffix(".tmp.npz"); np.savez_compressed(tmp, dbz=dbz, fh=np.array(fh), rev=np.array(MODEL_CACHE_REV), cycle=np.array(f"{cycle:%Y%m%d%H}")); tmp.replace(path)
        return dbz
    return cached[1] if cached is not None else None


def blend_grids(fine: np.ndarray, coarse: np.ndarray) -> np.ndarray:
    """The 13 km grid where it reaches, the 32 km grid beyond, handed over across the outer MODEL_BLEND_KM of the 13 km grid (a hard
    switch drew its slanted edge as a line, and the smooth interpolation dips right at a grid's edge)."""
    ok = np.isfinite(fine)
    coarse = np.nan_to_num(coarse, nan=-10.0)
    if not ok.any():
        return coarse.astype(np.float32)
    cell_km = MODEL_RES * 111.32 * math.cos(math.radians(43.5))
    x = np.clip(distance_transform_edt(ok) * cell_km / MODEL_BLEND_KM, 0, 1) if not ok.all() else np.ones(ok.shape)
    w = (x * x * (3 - 2 * x)).astype(np.float32)
    return np.where(ok, w * np.nan_to_num(fine, nan=-10.0) + (1 - w) * coarse, coarse).astype(np.float32)


def model_for(session, t: datetime, memo: dict) -> np.ndarray | None:
    """The model at the frame's time: the valid hours either side, blended linearly (either alone when the other is missing)."""
    h0 = t.replace(minute=0, second=0, microsecond=0); h1 = h0 + timedelta(hours=1)
    for h in (h0, h1):
        if h not in memo:
            try:
                memo[h] = model_hour(session, h)
            except Exception as ex:
                print(f"{datetime.now():%H:%M:%S} radar: RAP {h:%H}Z unavailable ({ex})", flush=True)
                memo[h] = None
    a, b = memo[h0], memo[h1]
    if a is None or b is None:
        return a if b is None else b
    f = (t - h0).total_seconds() / 3600
    return ((1 - f) * a + f * b).astype(np.float32)


def match_to_radar(dm: np.ndarray, dr: np.ndarray, covered: np.ndarray) -> np.ndarray:
    """Probability matching: where the radar covers (covered), take the radar's rain fraction and its distribution of rain values;
    cut the model to the same rain fraction there and map its values onto the radar's, quantile for quantile. Applied
    everywhere (it is the model's bias that is corrected). With too little radar rain to match, a fixed threshold instead."""
    sub = (slice(None, None, 4), slice(None, None, 4))
    m, r = dm[sub], dr[sub]
    sel = covered[sub] & np.isfinite(m)
    mv, rv = m[sel], r[sel]
    rain = rv >= MIN_DBZ
    out = np.full(dm.shape, -10.0, np.float32)
    ok = np.isfinite(dm)
    if rain.sum() < MODEL_MATCH_MIN or mv.size == 0:
        keep = ok & (dm >= MODEL_FALLBACK_DBZ)
        out[keep] = dm[keep]
        return out
    frac = rain.mean()
    thr = float(np.quantile(mv, 1 - frac))
    qs = np.linspace(0, 1, 101)
    mq = np.quantile(mv[mv >= thr], qs) if (mv >= thr).any() else np.array([thr, thr + 1])
    rq = np.quantile(rv[rain], qs)
    mq = np.maximum.accumulate(mq + np.arange(mq.size) * 1e-4)          # strictly increasing for interp
    keep = ok & (dm >= thr)
    out[keep] = np.interp(dm[keep], mq, rq).astype(np.float32)
    return out


def coverage_weight(cover: np.ndarray, px_km: float) -> np.ndarray:
    """The radar's share (0..1) from a 0/1 coverage mask: 0 at and beyond the edge of coverage, rising smoothly to 1 at
    COVER_RAMP_KM inside it, so the hand-off happens where the radar's own beam is thinning out and the model draws in full
    wherever no radar reaches. Small uncovered patches enclosed by coverage are filled first (a ramp around each would open a
    model hole in the radar picture). Computed at a quarter resolution and brought back up linearly."""
    q = 4
    small = cover[::q, ::q].copy()
    lab, n = label(~small)
    if n:
        edge = np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]])
        sizes = np.bincount(lab.ravel(), minlength=n + 1) * (q * px_km) ** 2
        fill = sizes < COVER_HOLE_KM2; fill[0] = False; fill[edge] = False
        small |= fill[lab]
    if small.all():                                                      # covered everywhere (no edge to measure from)
        return np.ones(cover.shape, np.float32)
    km = distance_transform_edt(small) * q * px_km
    x = np.clip(km / COVER_RAMP_KM, 0, 1).astype(np.float32)
    big = zoom(x * x * (3 - 2 * x), q, order=1)                        # smoothstep: no kink where the ramp starts or ends
    out = np.ones(cover.shape, np.float32)
    h, w = min(big.shape[0], cover.shape[0]), min(big.shape[1], cover.shape[1])
    out[:h, :w] = big[:h, :w]
    if h < cover.shape[0]: out[h:, :] = out[h - 1:h, :]
    if w < cover.shape[1]: out[:, w:] = out[:, w - 1:w]
    return np.clip(out, 0, 1)


def soften(x: np.ndarray, sigma_px: float) -> np.ndarray:
    """A gaussian of `sigma_px` output pixels, computed at a quarter resolution and brought back up linearly (for weights)."""
    q = 4
    big = zoom(gaussian_filter(x[::q, ::q].astype(np.float32), sigma_px / q, mode="nearest"), q, order=1)
    out = np.empty(x.shape, np.float32)
    h, w = min(big.shape[0], x.shape[0]), min(big.shape[1], x.shape[1])
    out[:h, :w] = big[:h, :w]
    if h < x.shape[0]: out[h:, :] = out[h - 1:h, :]
    if w < x.shape[1]: out[:, w:] = out[:, w - 1:w]
    return out


BLUR = np.array([1, 4, 6, 4, 1], np.float32) / 16     # a binomial kernel, about one cell of smoothing each way


def blur(x: np.ndarray) -> np.ndarray:
    """Separable 5-tap blur (edges repeated): about a cell's worth, within the radar beam's own width at range."""
    p = np.pad(x, ((0, 0), (2, 2)), mode="edge")
    y = sum(BLUR[i] * p[:, i:i + x.shape[1]] for i in range(5))
    p = np.pad(y, ((2, 2), (0, 0)), mode="edge")
    return sum(BLUR[i] * p[i:i + x.shape[0], :] for i in range(5))


def render(dbz: np.ndarray, flag: np.ndarray | None, meta: dict, types: dict | None = None, ec: np.ndarray | None = None,
           model: np.ndarray | None = None, ec_cover: np.ndarray | None = None) -> Image.Image:
    rows, cols, width, height, lats, lons = mercator_sample(meta)
    # smooth between the 1 km cells: reflectivity is blended (no echo counts as a weak -10 dBZ, so edges fade out instead of
    # darkening), then softened twice (about a cell and a half) so echo edges are curves, not 1 km stair-steps when zoomed in
    d = blur(blur(bilinear(np.where(dbz < -30, -10.0, dbz), rows, cols)))
    if flag is not None:
        # the MRMS type grid is categorical: its "something is falling" and "snow" become smoothed 0..1 shares, so the cut and
        # the rain/snow edge are as soft as the echo edges (nearest-cell masks carved 1 km squares out of the picture).
        # -3 ("no coverage") is where the type product ends, a degree short of the reflectivity grid: an echo there is real
        # (the Canadian radars') and draws as rain, the type unknown
        f = flag[np.ix_(np.round(rows).astype(int), np.round(cols).astype(int))]
        falling = blur((f != 0).astype(np.float32)); snow = blur(np.isin(f, list(SNOW_CODES)).astype(np.float32))
    else:
        falling, snow = np.ones(d.shape, np.float32), np.zeros(d.shape, np.float32)
    # MRMS: -999 = no radar reaches; and nothing beyond its own grid (the clipped sampling repeats the edge column east of 60 W)
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"] - (360 if meta["longitudeOfFirstGridPointInDegrees"] > 180 else 0)
    in_grid = ((lats <= lat0) & (lats >= lat0 - (meta["Nj"] - 1) * meta["jDirectionIncrementInDegrees"]))[:, None] & \
              ((lons >= lon0) & (lons <= lon0 + (meta["Ni"] - 1) * meta["iDirectionIncrementInDegrees"]))[None, :]
    mcover = (bilinear((dbz > -900).astype(np.float32), rows, cols) > 0.5) & in_grid
    if ec is not None:
        # east of the MRMS grid: Environment Canada's composite, blended in across the seam (both see the same radars there)
        de, inside = ec_sample(ec, lats, lons)
        de = blur(blur(de))
        ecover = ec_cover_sample(ec_cover, lats, lons) if ec_cover is not None else inside   # no coverage layer: assume it all
        ec_ok = (ecover > 0.5) & (inside > 0.5)
        # where both networks reach, the stronger echo (as radar mosaics do: each misses what its far beams overshoot, and MRMS
        # reports "covered, no echo" east of 64 W where the Canadian radars see rain), ramped in from the composite's west edge
        r = np.clip((lons - EC_BBOX[0]) / EC_MAX_RAMP_DEG, 0, 1)[None, :] * inside
        took = (de > d) & (de >= MIN_DBZ)
        d_both = d + r * (np.maximum(d, de) - d)
        # by longitude across the seam where both reach; elsewhere whichever one does (MRMS reports "no coverage" over parts
        # of the Gulf of St. Lawrence west of the seam that the Canadian radars cover), softened so the switch is no line
        pref = np.broadcast_to(ec_weight(lons), d.shape)
        wm = np.where(mcover & ~ec_ok, 1.0, np.where(ec_ok & ~mcover, 0.0, pref)).astype(np.float32)
        wm = np.maximum(soften(wm, NETWORK_SOFT_KM / ((lons[1] - lons[0]) * 111.32 * math.cos(math.radians(43.5)))), 1 - inside)
        d = wm * d_both + (1 - wm) * de
        # the MRMS type product's "nothing falling" does not apply to an echo only the Canadian radars see
        falling = np.maximum(falling, np.maximum(1 - wm, blur(took.astype(np.float32)) * r))
        cover = mcover | ec_ok
    else:
        cover = mcover
    dm = wr = None
    if model is not None:
        # beyond radar range: the model, matched to the radar where both overlap; it is drawn as its own layer and handed over to
        # inside the coverage edge (wr = the radar's share), so the radar's "is anything falling" gate never cuts the model
        glat, glon = model_grid()
        cell_y = MODEL_RES * 111.32; cell_x = cell_y * math.cos(math.radians(43.5))
        soft = gaussian_filter(np.nan_to_num(model, nan=-10.0), (MODEL_SMOOTH_KM / cell_y, MODEL_SMOOTH_KM / cell_x), mode="nearest")
        dm = bilinear(soft, np.clip((lats - glat[0]) / MODEL_RES, 0, len(glat) - 1.001),
                      np.clip((lons - glon[0]) / MODEL_RES, 0, len(glon) - 1.001))
        dm = blur(match_to_radar(dm, d, cover))
        px_km = (lons[1] - lons[0]) * 111.32 * math.cos(math.radians(43.5))
        wr = coverage_weight(cover, px_km)
    if types is not None:
        # HRRR's surface type as shares: ice = freezing rain; mix = sleet, or snow and rain together; snow = either source
        t = sample_masks(types, lats, lons)
        ice = t["cfrzr"]; mix = np.maximum(t["cicep"], np.minimum(t["csnow"], t["crain"])); snow = np.maximum(snow, t["csnow"])
    else:
        ice = mix = np.zeros(d.shape, np.float32)
    # one class per cell, the colder or riskier one on top: ice over mix over snow over rain
    mix = mix * (1 - ice); snow = snow * (1 - ice) * (1 - mix)
    rgb, a = colorize(d, snow, mix, ice)
    a = a * np.clip((falling - 0.25) / 0.5, 0, 1)
    if dm is not None:
        rgb_m, a_m = colorize(dm, snow, mix, ice)
        ar, am = wr * a, (1 - wr) * a_m
        a = ar + am
        rgb = (ar[..., None] * rgb + am[..., None] * rgb_m) / np.maximum(a, 1e-6)[..., None]
    img = np.dstack([rgb, a]).round().clip(0, 255).astype(np.uint8)
    return Image.fromarray(img, "RGBA")


def colorize(d: np.ndarray, snow: np.ndarray, mix: np.ndarray, ice: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """dBZ → colour and alpha: the rain ramp, with the snow, mix and ice ramps blended in by their shares."""
    d = np.where(d < MIN_DBZ, -99.0, d)
    rgb, a = ramp(RAIN, d)
    for share, stops in ((snow, SNOW), (mix, MIX), (ice, ICE)):
        if share.max() > 0:
            srgb, sa = ramp(stops, d)
            rgb = rgb * (1 - share[..., None]) + srgb * share[..., None]; a = a * (1 - share) + sa * share
    return rgb, a


def keys_since(product: str, since: datetime) -> list[str]:
    out = []
    day = since.date()
    while day <= datetime.now(timezone.utc).date():
        url = f"{BUCKET}/?list-type=2&prefix=CONUS/{product}/{day:%Y%m%d}/"
        token = None
        while True:
            r = SESSION.get(url + (f"&continuation-token={token}" if token else ""), timeout=30); r.raise_for_status()
            out += [k for k in re.findall(r"<Key>([^<]+)</Key>", r.text) if stamp(k) >= since]
            m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", r.text)
            if not m: break
            token = m.group(1)
        day += timedelta(days=1)
    return sorted(out, key=stamp)


def frame_name(t: datetime) -> str:
    return f"{t:%Y%m%dT%H%M%S}Z.r{RENDER_REV}.png"


def frame_time(name: str) -> datetime:
    return datetime.strptime(name[:15], "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)


def field(path: Path) -> np.ndarray:
    """A frame's alpha, block-averaged MOTION_DOWN× each way, as float32: what the motion match compares."""
    a = np.asarray(Image.open(path).convert("RGBA").getchannel("A"), dtype=np.float32)
    h, w = (a.shape[0] // MOTION_DOWN) * MOTION_DOWN, (a.shape[1] // MOTION_DOWN) * MOTION_DOWN
    return a[:h, :w].reshape(h // MOTION_DOWN, MOTION_DOWN, w // MOTION_DOWN, MOTION_DOWN).mean(axis=(1, 3))


def shift_between(a: np.ndarray, b: np.ndarray) -> tuple[float, float] | None:
    """The (dx, dy) in field pixels that moves `a` onto `b`: the peak of the FFT cross-correlation of the mean-removed fields,
    refined to a fraction of a pixel with a parabola through the peak. None when either field is too empty to trust or the
    match is implausibly far."""
    if (a > 8).sum() < MOTION_MIN_COVER or (b > 8).sum() < MOTION_MIN_COVER:
        return None
    A, B = a - a.mean(), b - b.mean()
    c = np.fft.irfft2(np.fft.rfft2(B) * np.conj(np.fft.rfft2(A)), s=a.shape)
    h, w = c.shape
    iy, ix = (int(v) for v in np.unravel_index(int(np.argmax(c)), c.shape))

    def refine(cm: float, c0: float, cp: float) -> float:
        d = cm - 2 * c0 + cp
        return 0.0 if d >= 0 else float(np.clip(0.5 * (cm - cp) / d, -0.5, 0.5))

    dx = ix + refine(c[iy, (ix - 1) % w], c[iy, ix], c[iy, (ix + 1) % w])
    dy = iy + refine(c[(iy - 1) % h, ix], c[iy, ix], c[(iy + 1) % h, ix])
    if dx > w / 2: dx -= w
    if dy > h / 2: dy -= h
    if abs(dx) > MOTION_MAX or abs(dy) > MOTION_MAX:
        return None
    return float(dx), float(dy)


def motion_per_step(shift: tuple[float, float] | None, t0: datetime, t1: datetime) -> list[float] | None:
    """A field shift between two frames as image pixels per 2-minute step."""
    if shift is None:
        return None
    steps = (t1 - t0).total_seconds() / 120
    if steps <= 0:
        return None
    return [round(shift[0] * MOTION_DOWN / steps, 2), round(shift[1] * MOTION_DOWN / steps, 2)]


def motions(frames: list[dict]) -> dict[str, list[float] | None]:
    """Each frame's motion (per step, from the frame MOTION_BASE steps back), measured once and kept in MOTION_FILE; the first
    frames, with too little behind them, take the earliest measured value."""
    try:
        kept = json.loads(MOTION_FILE.read_text()) if MOTION_FILE.exists() else {}
    except (OSError, ValueError):
        kept = {}
    out: dict[str, list[float] | None] = {}
    for k, fr in enumerate(frames):
        if fr["file"] in kept:
            out[fr["file"]] = kept[fr["file"]]; continue
        j = max(0, k - MOTION_BASE)
        if k - j < MOTION_MIN_BASE:
            continue
        t0, t1 = frame_time(frames[j]["file"]), frame_time(fr["file"])
        out[fr["file"]] = motion_per_step(shift_between(field(OUT / frames[j]["file"]), field(OUT / fr["file"])), t0, t1)
    tmp = MOTION_FILE.with_suffix(".tmp"); tmp.write_text(json.dumps(out, separators=(",", ":"))); tmp.replace(MOTION_FILE)
    first = next((out[fr["file"]] for fr in frames if out.get(fr["file"]) is not None), None)
    return {fr["file"]: out.get(fr["file"], first) if fr["file"] in out else first for fr in frames}


FAILED: dict[str, int] = {}    # MRMS keys that would not read or render, by tries (a watcher gives up on one after FAILED_TRIES)
FAILED_TRIES = 3


def run_once() -> int:
    now = datetime.now(timezone.utc)
    since = now - timedelta(minutes=HISTORY_MIN)
    OUT.mkdir(parents=True, exist_ok=True)
    dbz_keys, flag_keys = keys_since(PRODUCTS["dbz"], since), keys_since(PRODUCTS["flag"], since)
    for k in FAILED.keys() - set(dbz_keys): del FAILED[k]                   # scans that left the window are forgotten
    dbz_keys = [k for k in dbz_keys if FAILED.get(k, 0) < FAILED_TRIES]     # and one given up on no longer triggers a render pass
    flag_times = [(stamp(k), k) for k in flag_keys]
    types = None
    if any(not (OUT / frame_name(stamp(k))).exists() for k in dbz_keys):   # only a pass that renders needs the type masks
        try:
            types = hrrr_ptype_masks(SESSION, now)
        except Exception as ex:                                         # ice and mix are an extra: rain and snow still draw
            print(f"{datetime.now():%H:%M:%S} radar: HRRR type unavailable ({ex}); rain and snow from the MRMS flag only", flush=True)
    new = 0
    ec_memo: dict = {}; cover_memo: dict = {}; model_memo: dict = {}
    for key in dbz_keys:
        t = stamp(key)
        path = OUT / frame_name(t)
        if path.exists():
            continue
        # one scan that will not read or render is skipped, not the pass: it used to abort before the index, freezing the
        # radar until that scan left the 2-hour window
        try:
            dbz, meta = read_grid(key)
            ec = ec_for(SESSION, t, ec_memo)
            ec_cover = ec_cover_for(SESSION, t, cover_memo) if ec is not None else None
            model = model_for(SESSION, t, model_memo)
            pair = min(flag_times, key=lambda x: abs((x[0] - t).total_seconds()), default=None)
            flag = None
            if pair and abs((pair[0] - t).total_seconds()) <= PAIR_TOLERANCE_S:
                flag, _ = read_grid(pair[1])
                if flag.shape != dbz.shape: flag = None
            img = render(dbz, flag, meta, types, ec, model, ec_cover)
            # a 256-colour palette with per-entry alpha: the colours are two one-parameter ramps and their blends, so it loses a mean of
            # about 2/255 per channel and cuts a frame from ~1.3 MB to ~200 KB (a 2-hour window is loaded on phones)
            img = img.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
            tmp = path.with_suffix(".tmp.png"); img.save(tmp, optimize=True); tmp.replace(path)
        except Exception as ex:                                          # noqa: BLE001 - the next scan still renders
            FAILED[key] = FAILED.get(key, 0) + 1
            print(f"{datetime.now():%H:%M:%S} radar: scan {t:%H:%M:%S}Z skipped ({type(ex).__name__}: {ex}); "
                  f"try {FAILED[key]} of {FAILED_TRIES}", flush=True)
            continue
        new += 1
    # keep the window, drop the rest (and any frame from an older palette or extent), and publish the index the map reads
    frames = []
    for p in sorted(OUT.glob("*.png")):
        if p.name.endswith(".tmp.png"): continue
        if not p.name.endswith(f".r{RENDER_REV}.png"): p.unlink(); continue
        t = frame_time(p.name)
        if t < since: p.unlink(); continue
        frames.append({"t": t.isoformat().replace("+00:00", "Z"), "file": p.name})
    for name, m in motions(frames).items():
        next(fr for fr in frames if fr["file"] == name)["motion"] = m
    if EC_DIR.exists():                                                  # the composite slots outside the window go too
        for p in EC_DIR.glob("*.npz"):
            try:
                if datetime.strptime(p.name[:13], "%Y%m%dT%H%M").replace(tzinfo=timezone.utc) < since - timedelta(minutes=EC_MAX_LAG_MIN): p.unlink()
            except ValueError:
                p.unlink()
    if MODEL_DIR.exists():                                               # model hours outside the window go too
        for p in MODEL_DIR.glob("*.npz"):
            try:
                if datetime.strptime(p.name[:11], "%Y%m%dT%H").replace(tzinfo=timezone.utc) < since - timedelta(hours=1): p.unlink()
            except ValueError:
                p.unlink()
    ec_slots = sorted(f"{k:%H:%M}" for k, v in ec_memo.items() if v is not None)
    model_hours = sorted(f"{k:%H}Z" for k, v in model_memo.items() if v is not None)
    idx = OUT / "index.json"
    doc = {
        "source": "NOAA MRMS MergedReflectivityQCComposite (every radar, quality-controlled, 0.01 deg) + PrecipFlag (surface type); east of 60 W: Environment Canada radar composite (MSC GeoMet RADAR_1KM_RRAI, 1 km, every 6 min)",
        "attribution": "Radar: NOAA MRMS · Environment and Climate Change Canada · beyond radar range: NOAA RAP",
        "ec": {"layer": EC_LAYER, "seam": list(EC_SEAM), "slots_used": ec_slots, "dbz": "Marshall-Palmer from the style's rain-rate classes; type unknown beyond the HRRR domain (drawn as rain)"},
        "fill": {"source": "NOAA RAP simulated composite reflectivity (13 km, 32 km beyond), probability-matched to the radar each frame",
                 "where": "beyond radar coverage (MRMS -999; Environment Canada RADAR_COVERAGE_RRAI.INV), handed over across the outer %d km of coverage" % COVER_RAMP_KM,
                 "hours_used": model_hours},
        "generated_at": now.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "bounds": list(BBOX), "projection": "rows evenly spaced in Web Mercator between the bounds",
        "min_dbz": MIN_DBZ, "history_min": HISTORY_MIN, "render_rev": RENDER_REV,
        "legend": {"order": list(RAMPS), "ramps": {k: [[round(s[0], 1), "#%02x%02x%02x" % s[1]] for s in stops] for k, stops in RAMPS.items()},
                   "words": LEGEND_WORDS, "source": "The Weather Channel app's radar key, sampled 2026-10-14",
                   "note": FILL_NOTE if model_hours else None},
        "ptype": {"source": "ice and mix: HRRR surface categorical type (CFRZR freezing rain = ice; CICEP sleet, or snow with rain = mix); snow: MRMS PrecipFlag or HRRR CSNOW",
                  "hour": str(types["key"]) if types is not None else None, "valid": str(types["valid"]) if types is not None else None},
        "motion": "per frame, image pixels per 2-minute step (+x east, +y south), from the frame %d steps earlier; null = not measurable" % MOTION_BASE,
        "frames": frames,
    }
    tmp = idx.with_suffix(".tmp"); tmp.write_text(json.dumps(doc, separators=(",", ":"))); tmp.replace(idx)
    newest = frames[-1]["t"] if frames else "none"
    print(f"{datetime.now():%H:%M:%S} radar: {new} new frame(s), {len(frames)} kept, newest {newest}", flush=True)
    return 0


LOCK = Path(__file__).resolve().parents[1] / ".scratch" / "radar-refresh.lock"


def locked_pass() -> None:
    """One pass, only if no other radar worker is mid-pass (a login job and a dev launcher can both be running)."""
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with LOCK.open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"{datetime.now():%H:%M:%S} radar: another radar worker is active; skipping this pass", flush=True)
            return
        run_once()


RADAR3D_EVERY_S = 360                    # the 3D view's volume (fetch_radar3d.py) is refreshed this often by the watcher


def main() -> int:
    if "--watch" not in sys.argv:
        locked_pass()
        return 0
    last3d = 0.0
    while True:
        try:
            locked_pass()
        except Exception as e:                                      # keep the last good frames; try again next minute
            print(f"{datetime.now():%H:%M:%S} radar: failed ({e}); keeping the previous frames", flush=True)
        if time.monotonic() - last3d >= RADAR3D_EVERY_S:             # the 3D volume: its own folder, its own failures
            last3d = time.monotonic()
            try:
                from . import fetch_radar3d
                fetch_radar3d.run_once()
            except Exception as e:
                print(f"{datetime.now():%H:%M:%S} radar3d: failed ({e}); keeping the previous volume", flush=True)
        time.sleep(WATCH_S)


if __name__ == "__main__":
    raise SystemExit(main())
