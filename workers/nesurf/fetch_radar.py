"""
The map's radar overlay: NOAA MRMS (Multi-Radar/Multi-Sensor) on the public noaa-mrms-pds bucket, drawn in NE Surf's
own colours. MergedReflectivityQCComposite_00.50 is every radar merged and quality-controlled (0.01 degree, a new
grid every 2 minutes, posted about a minute after the scan); PrecipFlag_00.00 is the surface precipitation type on
the same grid. Each new pair is cropped to BBOX, resampled onto Web Mercator rows (so the map can lay the image
between its corners without distortion), coloured, and written as one PNG frame. The last HISTORY_MIN minutes are
kept for the animation; older frames are deleted. Each frame also gets a storm-motion estimate (image pixels per
2-minute step, from FFT cross-correlation against the frame MOTION_BASE steps earlier) for the map's motion-matched
loop (lib/radarMotion.ts). Frames are named with RENDER_REV: a palette or extent change re-renders the window.

Look B ("quiet rain, white snow", Reed 2026-10-14): rain runs muted teal → green → yellow → red → magenta with low
alpha at the weak end, snow is a pale blue-white, translucent when light and solid when heavy, mixed/hail is a pink.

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
BBOX = (-82.0, 35.0, -60.0, 52.0)        # W, S, E, N: everything the map can show that MRMS covers (its grid ends at 60 W)
HISTORY_MIN = 120
PAIR_TOLERANCE_S = 150                   # a type grid this close in time goes with a reflectivity grid
MIN_DBZ = 5.0                            # weaker echoes are left transparent (mostly clear-air noise); 5-8 dBZ fades in from nothing
SCALE = 1                                # output pixels per grid cell, each way (the 1 km grid itself; the map's linear filter smooths it)
RENDER_REV = 3                           # bump when the palette, extent or scale changes: frames carry it, older ones are re-rendered
WATCH_S = 60
OUT = Path(__file__).resolve().parents[2] / "public" / "cache" / "radar"

# NE Surf's radar colours (dBZ, RGB, alpha), look B: quiet at the weak end so drizzle never shouts, then green, yellow, red, magenta
RAIN = [(5, (34, 100, 118), 0), (8, (34, 100, 118), 30), (15, (40, 150, 150), 90), (20, (55, 185, 140), 150), (25, (110, 205, 95), 195), (30, (180, 222, 70), 215),
        (35, (244, 224, 77), 232), (40, (247, 165, 65), 242), (45, (239, 90, 60), 250), (50, (216, 31, 90), 255), (55, (180, 31, 214), 255), (65, (255, 255, 255), 255)]
SNOW = [(5, (200, 222, 245), 0), (8, (200, 222, 245), 110), (15, (222, 236, 250), 180), (22, (238, 245, 252), 215), (30, (248, 250, 254), 235), (40, (255, 255, 255), 245)]
HAIL = (255, 120, 210)                   # rain mixed with hail, at 40 dBZ and up
# (a dot lattice over the snow was tried on 2026-10-14 and dropped the same night: zoomed in it read as a polka-dot screen)
SNOW_CODES, HAIL_CODES = {3}, {7}
LEGEND_WORDS = {"rain": "rain, light → heavy", "snow": "snow (estimated)", "hail": "mixed / hail"}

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
    fr, fc = (rows - r0)[:, None].astype(np.float32), (cols - c0)[None, :].astype(np.float32)
    g = lambda dr, dc: grid[np.ix_(r0 + dr, c0 + dc)].astype(np.float32)
    return (g(0, 0) * (1 - fr) * (1 - fc) + g(0, 1) * (1 - fr) * fc + g(1, 0) * fr * (1 - fc) + g(1, 1) * fr * fc)


BLUR = np.array([1, 4, 6, 4, 1], np.float32) / 16     # a binomial kernel, about one cell of smoothing each way


def blur(x: np.ndarray) -> np.ndarray:
    """Separable 5-tap blur (edges repeated): about a cell's worth, within the radar beam's own width at range."""
    p = np.pad(x, ((0, 0), (2, 2)), mode="edge")
    y = sum(BLUR[i] * p[:, i:i + x.shape[1]] for i in range(5))
    p = np.pad(y, ((2, 2), (0, 0)), mode="edge")
    return sum(BLUR[i] * p[i:i + x.shape[0], :] for i in range(5))


def render(dbz: np.ndarray, flag: np.ndarray | None, meta: dict) -> Image.Image:
    rows, cols, width, height = mercator_sample(meta)
    # smooth between the 1 km cells: reflectivity is blended (no echo counts as a weak -10 dBZ, so edges fade out instead of
    # darkening), then softened by about a cell so echo edges are curves, not 1 km stair-steps when the map is zoomed in
    d = blur(bilinear(np.where(dbz < -30, -10.0, dbz), rows, cols))
    if flag is not None:
        # the type grid is categorical: each category becomes a smoothed 0..1 share, so the rain/snow edge and the "nothing is
        # falling" cut are soft too (nearest-cell masks carved 1 km squares out of the picture)
        f = flag[np.ix_(np.round(rows).astype(int), np.round(cols).astype(int))]
        falling = blur(((f != 0) & (f != -3)).astype(np.float32))
        snow = blur(np.isin(f, list(SNOW_CODES)).astype(np.float32))
        hail = blur(np.isin(f, list(HAIL_CODES)).astype(np.float32))
    else:
        falling, snow, hail = np.ones_like(d), np.zeros_like(d), np.zeros_like(d)
    d = np.where(d < MIN_DBZ, -99.0, d)
    rgb, a = ramp(RAIN, d)
    srgb, sa = ramp(SNOW, d)
    rgb = rgb * (1 - snow[..., None]) + srgb * snow[..., None]
    a = (a * (1 - snow) + sa * snow) * np.clip((falling - 0.25) / 0.5, 0, 1)
    rgb = np.where(((hail > 0.5) & (d >= 40))[..., None], np.array(HAIL, float), rgb)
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
        # a 256-colour palette with per-entry alpha: the colours are two one-parameter ramps and their blends, so it loses a mean of
        # about 2/255 per channel and cuts a frame from ~1.3 MB to ~200 KB (a 2-hour window is loaded on phones)
        img = img.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
        tmp = path.with_suffix(".tmp.png"); img.save(tmp, optimize=True); tmp.replace(path)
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
    idx = OUT / "index.json"
    doc = {
        "source": "NOAA MRMS MergedReflectivityQCComposite (every radar, quality-controlled, 0.01 deg) + PrecipFlag (surface type)",
        "attribution": "Radar: NOAA MRMS",
        "generated_at": now.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "bounds": list(BBOX), "projection": "rows evenly spaced in Web Mercator between the bounds",
        "min_dbz": MIN_DBZ, "history_min": HISTORY_MIN, "render_rev": RENDER_REV,
        "legend": {"rain": [[s[0], "#%02x%02x%02x" % s[1]] for s in RAIN], "snow": [[s[0], "#%02x%02x%02x" % s[1]] for s in SNOW], "hail": "#%02x%02x%02x" % HAIL,
                   "words": LEGEND_WORDS},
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
