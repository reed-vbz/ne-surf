"""
The map's radar overlay: NOAA MRMS (Multi-Radar/Multi-Sensor) on the public noaa-mrms-pds bucket, drawn in NE Surf's
own colours. MergedReflectivityQCComposite_00.50 is every radar merged and quality-controlled (0.01 degree, a new
grid every 2 minutes, posted about a minute after the scan); PrecipFlag_00.00 is the surface precipitation type on
the same grid. Each new pair is cropped to BBOX, resampled onto Web Mercator rows (so the map can lay the image
between its corners without distortion), coloured, and written as one PNG frame. The last HISTORY_MIN minutes are
kept for the animation; older frames are deleted.

PrecipFlag codes, from NOAA's table (github.com/NOAA-National-Severe-Storms-Laboratory/mrms-support,
GRIB2_TABLES/UserTable_MRMS_PrecipFlags.csv): -3 no coverage, 0 no precipitation, 1 warm stratiform rain, 3 snow,
6 convective rain, 7 rain mixed with hail, 10 cold stratiform rain, 91 tropical/stratiform rain mix,
96 tropical/convective rain mix.

    cd workers && python -m nesurf.fetch_radar            # one pass: render any new frames → public/cache/radar/
    cd workers && python -m nesurf.fetch_radar --watch    # keep it current (checks every WATCH_S seconds)
"""
from __future__ import annotations

import fcntl
import json
import math
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image

from .fetch_storms import BUCKET, SESSION, read_grid, stamp

PRODUCTS = {"dbz": "MergedReflectivityQCComposite_00.50", "flag": "PrecipFlag_00.00"}
BBOX = (-76.0, 39.0, -64.0, 47.6)        # W, S, E, N: New England, the Gulf of Maine and the approaches
HISTORY_MIN = 120
PAIR_TOLERANCE_S = 150                   # a type grid this close in time goes with a reflectivity grid
MIN_DBZ = 8.0                            # weaker echoes are left transparent (mostly clear-air noise)
SCALE = 2                                # output pixels per grid cell, each way: smooth edges when zoomed in
WATCH_S = 60
OUT = Path(__file__).resolve().parents[2] / "public" / "cache" / "radar"

# NE Surf's radar colours (dBZ, RGB, alpha): quiet teal through green and yellow to red and magenta, for the dark map
RAIN = [(8, (31, 95, 120), 70), (15, (38, 150, 160), 150), (20, (46, 190, 160), 205), (25, (90, 214, 110), 225), (30, (160, 226, 70), 235),
        (35, (244, 224, 77), 240), (40, (247, 165, 65), 245), (45, (239, 90, 60), 250), (50, (216, 31, 90), 255), (55, (180, 31, 214), 255), (65, (255, 255, 255), 255)]
SNOW = [(8, (70, 100, 150), 90), (15, (110, 150, 205), 170), (22, (165, 200, 240), 215), (30, (220, 235, 255), 235), (40, (255, 255, 255), 250)]
HAIL = (255, 79, 216)                    # rain mixed with hail, at 40 dBZ and up
SNOW_CODES, HAIL_CODES = {3}, {7}


def ramp(stops: list, dbz: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Linear colour and alpha along the stops; values below the first stop get alpha 0."""
    xs = np.array([s[0] for s in stops], float)
    rgb = np.stack([np.interp(dbz, xs, [s[1][k] for s in stops]) for k in range(3)], axis=-1)
    a = np.interp(dbz, xs, [s[2] for s in stops])
    return rgb, np.where(dbz < xs[0], 0, a)


def mercator_sample(meta: dict) -> tuple[np.ndarray, np.ndarray, int, int]:
    """Fractional source rows and columns for an output image SCALE times finer than the grid, with rows evenly spaced
    in Web Mercator y (so the map can stretch it between its corners without distortion)."""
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
    cols = np.clip((w + (np.arange(width) + 0.5) * di / SCALE - lon0) / di, 0, meta["Ni"] - 1.001)
    return rows, cols, width, height


def bilinear(grid: np.ndarray, rows: np.ndarray, cols: np.ndarray) -> np.ndarray:
    r0, c0 = np.floor(rows).astype(int), np.floor(cols).astype(int)
    fr, fc = (rows - r0)[:, None], (cols - c0)[None, :]
    g = lambda dr, dc: grid[np.ix_(r0 + dr, c0 + dc)]
    return (g(0, 0) * (1 - fr) * (1 - fc) + g(0, 1) * (1 - fr) * fc + g(1, 0) * fr * (1 - fc) + g(1, 1) * fr * fc)


def render(dbz: np.ndarray, flag: np.ndarray | None, meta: dict) -> Image.Image:
    rows, cols, width, height = mercator_sample(meta)
    # smooth between the 1 km cells: reflectivity is blended (no echo counts as a weak -10 dBZ, so edges fade out
    # instead of darkening); the precipitation type, a category, takes the nearest cell
    d = bilinear(np.where(dbz < -30, -10.0, dbz), rows, cols)
    near = np.ix_(np.round(rows).astype(int), np.round(cols).astype(int))
    f = flag[near] if flag is not None else np.ones_like(d)
    d = np.where((d < MIN_DBZ) | (f == 0) | (f == -3), -99.0, d)     # no echo, no precipitation, or no coverage
    rgb, a = ramp(RAIN, d)
    snow = np.isin(f, list(SNOW_CODES))
    if snow.any():
        srgb, sa = ramp(SNOW, d)
        rgb = np.where(snow[..., None], srgb, rgb); a = np.where(snow, sa, a)
    hail = np.isin(f, list(HAIL_CODES)) & (d >= 40)
    rgb = np.where(hail[..., None], np.array(HAIL, float), rgb)
    img = np.dstack([rgb, a]).round().clip(0, 255).astype(np.uint8)
    return Image.fromarray(img, "RGBA")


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
    return f"{t:%Y%m%dT%H%M%S}Z.png"


def run_once() -> int:
    now = datetime.now(timezone.utc)
    since = now - timedelta(minutes=HISTORY_MIN)
    OUT.mkdir(parents=True, exist_ok=True)
    dbz_keys, flag_keys = keys_since(PRODUCTS["dbz"], since), keys_since(PRODUCTS["flag"], since)
    flag_times = [(stamp(k), k) for k in flag_keys]
    new = 0
    for key in dbz_keys:
        t = stamp(key)
        path = OUT / frame_name(t)
        if path.exists():
            continue
        dbz, meta = read_grid(key)
        pair = min(flag_times, key=lambda x: abs((x[0] - t).total_seconds()), default=None)
        flag = None
        if pair and abs((pair[0] - t).total_seconds()) <= PAIR_TOLERANCE_S:
            flag, _ = read_grid(pair[1])
            if flag.shape != dbz.shape: flag = None
        img = render(dbz, flag, meta)
        tmp = path.with_suffix(".tmp.png"); img.save(tmp, optimize=True); tmp.replace(path)
        new += 1
    # keep the window, drop the rest, and publish the index the map reads
    frames = []
    for p in sorted(OUT.glob("*Z.png")):
        t = datetime.strptime(p.name[:-5], "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)
        if t < since: p.unlink(); continue
        frames.append({"t": t.isoformat().replace("+00:00", "Z"), "file": p.name})
    idx = OUT / "index.json"
    doc = {
        "source": "NOAA MRMS MergedReflectivityQCComposite (every radar, quality-controlled, 0.01 deg) + PrecipFlag (surface type)",
        "attribution": "Radar: NOAA MRMS",
        "generated_at": now.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "bounds": list(BBOX), "projection": "rows evenly spaced in Web Mercator between the bounds",
        "min_dbz": MIN_DBZ, "history_min": HISTORY_MIN,
        "legend": {"rain": [[s[0], "#%02x%02x%02x" % s[1]] for s in RAIN], "snow": [[s[0], "#%02x%02x%02x" % s[1]] for s in SNOW], "hail": "#%02x%02x%02x" % HAIL},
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


def main() -> int:
    if "--watch" not in sys.argv:
        locked_pass()
        return 0
    while True:
        try:
            locked_pass()
        except Exception as e:                                      # keep the last good frames; try again next minute
            print(f"{datetime.now():%H:%M:%S} radar: failed ({e}); keeping the previous frames", flush=True)
        time.sleep(WATCH_S)


if __name__ == "__main__":
    raise SystemExit(main())
