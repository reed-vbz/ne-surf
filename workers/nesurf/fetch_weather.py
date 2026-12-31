"""
The Weather face's temperature and wind (lib/useWeather.ts draws them; Reed 2026-10-14: "the entire app needs to function like
a little ecosystem that has weather, detailed snow forecast and swell charts"). Every hour of the next five days over the whole
map, land and sea:

* NOAA HRRR (3 km, CONUS), 2 m temperature and 10 m wind, hours 0-48 of the newest synoptic cycle (00/06/12/18Z) whose hour 48
  is out (AWS noaa-hrrr-bdp-pds, .idx + byte ranges, as fetch_hrrr.py). Its winds are grid-relative on the Lambert grid and are
  rotated to east/north (fetch_hrrr.earth_relative) before anything else.
* NOAA GFS (0.25 degree, global), the same fields, from the newest cycle whose hour 120 is out (AWS noaa-gfs-bdp-pds): the
  whole map beyond HRRR's edge, and everything after HRRR's hour 48. A missing intermediate file can be read from
  NOAA's Google Cloud mirror for the identical product, cycle and hour.

HRRR's grid stops short of the map's east edge (measured 2026-10-14: 67.4 W at 35 N, 64.7 W at 41 N, 61.4 W at 47 N, and its
top edge reaches only 50 N near 70 W). There GFS carries the picture, handed over across the outer BLEND_KM of HRRR's grid (a
smoothstep on the distance inside it, as fetch_radar.blend_grids) so no edge is drawn.

Output (OUT, default public/cache/weather):
  index.json                 frames, grid, legend, sources
  {YYYYmmddTHH}Z.t.png       temperature in colour (TEMP_RAMP, 1 F steps, a 256-colour PNG), rows evenly spaced in Web
                             Mercator between BBOX's latitudes (the map lays it over BBOX as it does the radar)
  {YYYYmmddTHH}Z.bin         int8 planes over DATA_RES: temperature (F), then u and v (half m/s, toward east / north),
                             rows south -> north, west -> east; what the wind particles and the place temperatures read

    cd workers && python -m nesurf.fetch_weather            # one pass: any new cycle → public/cache/weather/
    cd workers && python -m nesurf.fetch_weather --watch    # keep it current (checks every WATCH_S seconds)
    NESURF_WEATHER_OUT=/some/dir python -m nesurf.fetch_weather
"""
from __future__ import annotations

import fcntl
import json
import math
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import requests
from PIL import Image
from scipy.interpolate import RegularGridInterpolator
from scipy.ndimage import distance_transform_edt
from scipy.spatial import Delaunay

from .common import BBox, CACHE_DIR, SCRATCH_DIR, decode_grib_messages, make_session
from .fetch_hrrr import AWS_BASE as HRRR_BASE, _parse_idx, cycle_paths, decode_hrrr_messages, earth_relative

BBOX = (-80.0, 34.0, -53.0, 51.0)        # W, S, E, N: the map's reach (-78..-55, 35..50) and a margin for its edges
RES = 0.025                               # the working grid and the temperature picture's column spacing
DATA_RES = 0.1                            # the data planes (every DATA_RES / RES-th working cell)
GFS_BASE = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
GFS_MIRROR = "https://storage.googleapis.com/global-forecast-system"
HRRR_HOURS = 48                           # the synoptic cycles' reach
GFS_HOURS = 120
HOURLY_FOR_H = 48                         # hourly frames this far past the first, then every 3 hours (GFS's own files are hourly)
BACK_H = 2                                # frames from this many hours before now (the radar's own 2-hour window)
BLEND_KM = 150                            # HRRR → GFS hand-over inside HRRR's edge
WANTED = (("TMP", "2 m above ground"), ("UGRD", "10 m above ground"), ("VGRD", "10 m above ground"))
WATCH_S = 600
OUT = Path(os.environ.get("NESURF_WEATHER_OUT") or CACHE_DIR / "weather")
LOCK = SCRATCH_DIR / f"weather-{OUT.name}.lock"   # out of the published tree
SESSION = make_session()

# NE Surf's temperature ramp (F → colour), cold violet through freezing cyan, mild green, warm yellow and orange to hot crimson.
# Not any other app's palette; the bar's key draws these same stops.
TEMP_RAMP: list[tuple[float, tuple[int, int, int]]] = [
    (-30, (242, 230, 255)), (-10, (179, 140, 217)), (0, (123, 92, 196)), (10, (74, 95, 193)), (20, (47, 127, 214)),
    (32, (63, 182, 232)), (40, (76, 201, 176)), (50, (111, 207, 106)), (60, (181, 217, 76)), (70, (242, 214, 75)),
    (80, (245, 168, 60)), (90, (236, 106, 44)), (100, (214, 48, 43)), (110, (160, 29, 77)), (120, (107, 15, 63)),
]
TEMP_MIN, TEMP_MAX = -40, 125             # the 1 F palette's span (anything outside is clamped)


def grid() -> tuple[np.ndarray, np.ndarray]:
    """The working grid's latitudes (south → north) and longitudes."""
    w, s, e, n = BBOX
    return np.arange(s, n + RES / 2, RES), np.arange(w, e + RES / 2, RES)


def data_step() -> int:
    return int(round(DATA_RES / RES))


# ---------------------------------------------------------------- fetching

def ranges_for(idx_text: str, wanted=WANTED) -> list[tuple[int, int | None]]:
    """Byte ranges of the wanted (VAR, level) messages in a wgrib2 .idx, each once (the first listing), neighbours merged."""
    rows = _parse_idx(idx_text)
    spans, seen = [], set()
    for i, (off, var, lvl) in enumerate(rows):
        if (var, lvl) in wanted and (var, lvl) not in seen:
            seen.add((var, lvl))
            spans.append([off, rows[i + 1][0] - 1 if i + 1 < len(rows) else None])
    if len(seen) != len(wanted):
        raise RuntimeError(f"missing {sorted(set(wanted) - seen)} in the .idx")
    spans.sort()
    merged: list[list[int | None]] = []
    for s in spans:
        if merged and merged[-1][1] is not None and merged[-1][1] + 1 == s[0]:
            merged[-1][1] = s[1]
        else:
            merged.append(list(s))
    return [(a, b) for a, b in merged]


def fetch_messages(url: str) -> bytes:
    r = SESSION.get(url + ".idx", timeout=30)
    r.raise_for_status()
    chunks = []
    for a, b in ranges_for(r.text):
        span = f"{a}-" if b is None else f"{a}-{b}"
        with SESSION.get(url, headers={"Range": "bytes=" + span}, timeout=120, stream=True) as g:
            g.raise_for_status()
            # Reject a server ignoring Range before buffering a full global GRIB.
            content_range = g.headers.get("Content-Range", "")
            if g.status_code != 206 or not content_range.startswith("bytes " + span + ("/" if b is not None else "")):
                raise RuntimeError("Weather source returned the wrong byte range")
            end = int(content_range.split("/", 1)[0].split("-")[1])
            if not 0 < end - a + 1 <= 32 * 1024 * 1024 or len(g.content) != end - a + 1:
                raise RuntimeError("Weather source returned the wrong byte count")
            chunks.append(g.content)
    return b"".join(chunks)


def hrrr_url(cycle: datetime, fh: int) -> str:
    d, f = cycle_paths(cycle, fh)
    return f"{HRRR_BASE}/{d}/{f}"


def gfs_url(cycle: datetime, fh: int) -> str:
    return f"{GFS_BASE}/gfs.{cycle:%Y%m%d}/{cycle:%H}/atmos/gfs.t{cycle:%H}z.pgrb2.0p25.f{fh:03d}"


def fetch_gfs(cycle: datetime, valid: datetime) -> dict[str, np.ndarray]:
    # Seeing f120 does not guarantee earlier .idx files have propagated.
    # Read a fresh index on the mirror, never reuse offsets across hosts.
    url = gfs_url(cycle, int((valid - cycle).total_seconds() // 3600))
    try:
        data = fetch_messages(url)
    except requests.HTTPError as error:
        if error.response is None or error.response.status_code != 404:
            raise
        data = fetch_messages(GFS_MIRROR + url.removeprefix(GFS_BASE))
        print(f"weather: GFS {cycle:%Y%m%d%H} for {valid:%Y%m%d%H} read from NOAA mirror", flush=True)
    return decode_gfs(data, cycle, valid)


def newest_cycle(url_for, last_fh: int, now: datetime, step_h: int = 6, tries: int = 6) -> datetime | None:
    """The newest synoptic cycle whose last hour's .idx is out."""
    c = now.replace(minute=0, second=0, microsecond=0)
    c -= timedelta(hours=c.hour % step_h)
    for _ in range(tries):
        if SESSION.head(url_for(c, last_fh) + ".idx", timeout=20).status_code == 200:
            return c
        c -= timedelta(hours=step_h)
    return None


# ---------------------------------------------------------------- decoding onto the working grid

class HrrrGrid:
    """HRRR's native points → the working grid, linear between them (one triangulation and cached barycentric weights, reused for every hour); NaN outside."""

    def __init__(self) -> None:
        self.tri: Delaunay | None = None
        self.n = -1
        self._shape: tuple[int, int] | None = None
        self._valid: np.ndarray | None = None
        self._verts: np.ndarray | None = None
        self._weights: np.ndarray | None = None

    def _prepare(self, lat: np.ndarray, lon: np.ndarray) -> None:
        k = math.cos(math.radians(43.0))
        glat, glon = grid()
        shape = (glat.size, glon.size)
        if self.tri is not None and self.n == lat.size and self._shape == shape:
            return
        tri = Delaunay(np.c_[lon * k, lat])
        LA, LO = np.meshgrid(glat, glon, indexing="ij")
        pts = np.c_[(LO * k).ravel(), LA.ravel()]
        simplices = tri.find_simplex(pts)
        valid = simplices >= 0
        s = simplices[valid]
        T = tri.transform[s, :2, :2]
        r = tri.transform[s, 2, :]
        c = np.einsum("ijk,ik->ij", T, pts[valid] - r)
        w = np.c_[c, 1.0 - c.sum(axis=1)].astype(np.float32)
        self.tri, self.n, self._shape = tri, lat.size, shape
        self._valid = valid
        self._verts = tri.simplices[s]
        self._weights = w

    def put(self, lat: np.ndarray, lon: np.ndarray, values: np.ndarray) -> np.ndarray:
        self._prepare(lat, lon)
        assert self._shape is not None and self._valid is not None and self._verts is not None and self._weights is not None
        vals = values.astype(np.float32, copy=False)
        out = np.full(self._shape[0] * self._shape[1], np.nan, dtype=np.float32)
        out[self._valid] = np.einsum("ij,ij->i", vals[self._verts], self._weights)
        return out.reshape(self._shape)


def surface_fields(msgs: list[dict], cycle: datetime, valid: datetime) -> tuple[dict, dict, dict]:
    """All three decoded messages must describe this exact forecast, including at year rollover."""
    by = {m["shortName"]: m for m in msgs}
    fields = (("2t", 2, "K"), ("10u", 10, "m s**-1"), ("10v", 10, "m s**-1"))
    if len(msgs) != 3 or set(by) != {"2t", "10u", "10v"}:
        raise RuntimeError(f"Unexpected weather fields: {sorted(by)}")
    for field, height, units in fields:
        m = by[field]
        if (m["typeOfLevel"] != "heightAboveGround" or m["level"] != height or m["units"] != units or
                m["valid_time"] != valid.strftime("%Y-%m-%dT%H:%M:%SZ") or
                timedelta(hours=m["forecast_hour"]) != valid - cycle):
            raise RuntimeError(f"Unexpected time, height or units for {field}")
    return by["2t"], by["10u"], by["10v"]


def decode_hrrr(data: bytes, hg: HrrrGrid, cycle: datetime, valid: datetime) -> dict[str, np.ndarray]:
    w, s, e, n = BBOX
    msgs = decode_hrrr_messages(data, BBox(south=s, north=n, west=w, east=e), pad=0.3)
    t, u, v = surface_fields(msgs, cycle, valid)
    uu, vv = u["values"], v["values"]
    if u["uv_relative_to_grid"]:
        if not u["lambert"]:
            raise RuntimeError("grid-relative HRRR winds without a Lambert definition")
        uu, vv = earth_relative(uu, vv, u["lon"], u["lambert"])
    return {"t": hg.put(t["lat"], t["lon"], k_to_f(t["values"])), "u": hg.put(u["lat"], u["lon"], uu), "v": hg.put(v["lat"], v["lon"], vv)}


def decode_gfs(data: bytes, cycle: datetime, valid: datetime) -> dict[str, np.ndarray]:
    w, s, e, n = BBOX
    msgs = decode_grib_messages(data, BBox(south=s - 0.5, north=n + 0.5, west=w - 0.5, east=e + 0.5))
    t, u, v = surface_fields(msgs, cycle, valid)
    glat, glon = grid()
    LA, LO = np.meshgrid(glat, glon, indexing="ij")
    out = {}
    for k, m, f in (("t", t, k_to_f), ("u", u, None), ("v", v, None)):
        vals = m["values"] if f is None else f(m["values"])
        out[k] = RegularGridInterpolator((m["lat"], m["lon"]), vals, bounds_error=False, fill_value=None)((LA, LO)).astype(np.float32)
    return out


def k_to_f(k: np.ndarray) -> np.ndarray:
    return (np.asarray(k, float) - 273.15) * 9 / 5 + 32


def hand_over(fine: np.ndarray, coarse: np.ndarray, cell_km: float, ramp_km: float = BLEND_KM) -> np.ndarray:
    """The fine model where it reaches, the coarse one beyond, handed over across the outer `ramp_km` of the fine grid."""
    ok = np.isfinite(fine)
    if not ok.any():
        return coarse
    x = np.clip(distance_transform_edt(ok) * cell_km / ramp_km, 0, 1) if not ok.all() else np.ones(ok.shape)
    w = (x * x * (3 - 2 * x)).astype(np.float32)
    return np.where(ok, w * np.nan_to_num(fine) + (1 - w) * coarse, coarse).astype(np.float32)


# ---------------------------------------------------------------- writing

def temp_palette() -> list[int]:
    """The PNG palette: index i is TEMP_MIN + i F."""
    xs = np.array([p[0] for p in TEMP_RAMP], float)
    cols = np.array([p[1] for p in TEMP_RAMP], float)
    t = np.arange(TEMP_MIN, TEMP_MAX + 1, dtype=float)
    rgb = np.stack([np.interp(t, xs, cols[:, c]) for c in range(3)], axis=1).round().astype(int)
    return rgb.ravel().tolist() + [0] * (768 - rgb.size)


def mercator_rows(n_cols: int) -> tuple[np.ndarray, int]:
    """Latitudes of the picture's rows (north → south), evenly spaced in Web Mercator, square pixels at the columns' spacing."""
    w, s, e, n = BBOX
    merc = lambda lat: math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    px = math.radians((e - w) / n_cols)
    height = int(round((merc(n) - merc(s)) / px))
    ys = merc(n) - (np.arange(height) + 0.5) * px
    return np.degrees(2 * np.arctan(np.exp(ys)) - math.pi / 2), height


def temp_picture(t_f: np.ndarray) -> Image.Image:
    """The working grid's temperature (rows south → north) as the coloured Mercator picture."""
    glat, glon = grid()
    lats, height = mercator_rows(len(glon))
    rows = np.clip((lats - glat[0]) / RES, 0, len(glat) - 1.001)
    r0 = rows.astype(int); fr = (rows - r0)[:, None]
    img = t_f[r0] * (1 - fr) + t_f[r0 + 1] * fr
    idx = np.clip(np.round(img) - TEMP_MIN, 0, TEMP_MAX - TEMP_MIN).astype(np.uint8)
    p = Image.fromarray(idx, "P")
    p.putpalette(temp_palette())
    return p


def data_planes(f: dict[str, np.ndarray]) -> bytes:
    k = data_step()
    t = np.clip(np.round(f["t"][::k, ::k]), -128, 127).astype(np.int8)
    u = np.clip(np.round(f["u"][::k, ::k] * 2), -127, 127).astype(np.int8)
    v = np.clip(np.round(f["v"][::k, ::k] * 2), -127, 127).astype(np.int8)
    return t.tobytes() + u.tobytes() + v.tobytes()


def frame_times(start: datetime, end: datetime) -> list[datetime]:
    """Hourly for HOURLY_FOR_H from `start`, then every 3 hours on the 3-hour marks (00, 03 ... 21Z), to `end`."""
    out, t = [], start
    hourly_end = start + timedelta(hours=HOURLY_FOR_H)
    while t <= min(end, hourly_end):
        out.append(t)
        t += timedelta(hours=1)
    t = hourly_end + timedelta(hours=1)
    t += timedelta(hours=(3 - t.hour % 3) % 3)                         # up to the next 3-hour mark, never back
    while t <= end:
        out.append(t)
        t += timedelta(hours=3)
    return out


def name(t: datetime, src: dict | None = None) -> str:
    """A frame's file stem: its valid time and, when given, the cycles it was made from ("20261015T21Z-h1512g1506"), so a
    rebuild for newer cycles writes new files beside the ones the live index names instead of overwriting them."""
    if not src:
        return f"{t:%Y%m%dT%H}Z"
    return f"{t:%Y%m%dT%H}Z-h{(src.get('hrrr') or 'xxxxxxxxxx')[6:]}g{src['gfs'][6:]}"


# ---------------------------------------------------------------- a pass

def run_once(now: datetime | None = None) -> int:
    now = now or datetime.now(timezone.utc)
    OUT.mkdir(parents=True, exist_ok=True)
    hc = newest_cycle(hrrr_url, HRRR_HOURS, now)
    gc = newest_cycle(gfs_url, GFS_HOURS, now)
    if gc is None:
        print(f"{datetime.now():%H:%M:%S} weather: no GFS cycle with hour {GFS_HOURS} out; keeping the previous frames", flush=True)
        return 0
    idx_path = OUT / "index.json"
    old = json.loads(idx_path.read_text()) if idx_path.exists() else {}
    start = now.replace(minute=0, second=0, microsecond=0) - timedelta(hours=BACK_H)
    start = max(start, gc)
    times = frame_times(start, gc + timedelta(hours=GFS_HOURS))
    src = {"hrrr": f"{hc:%Y%m%d%H}" if hc else None, "gfs": f"{gc:%Y%m%d%H}"}
    have = {f["t"]: f for f in old.get("frames", []) if old.get("sources_key") == src}
    hg = HrrrGrid()
    glat, glon = grid()
    cell_km = RES * 111.32 * math.cos(math.radians(43.5))
    frames, made = [], 0
    for t in times:
        iso = t.strftime("%Y-%m-%dT%H:%M:%SZ")
        if iso in have and (OUT / have[iso]["pic"]).exists() and (OUT / have[iso]["data"]).exists():
            frames.append(have[iso]); continue
        try:
            g = fetch_gfs(gc, t)
            used = "gfs"
            if hc is not None and timedelta(0) <= t - hc <= timedelta(hours=HRRR_HOURS):
                h = decode_hrrr(fetch_messages(hrrr_url(hc, int((t - hc).total_seconds() // 3600))), hg, hc, t)
                g = {k: hand_over(h[k], g[k], cell_km) for k in ("t", "u", "v")}
                used = "hrrr+gfs"
            if not all(np.isfinite(values).all() for values in g.values()):
                raise RuntimeError("Weather grid has missing cells")
        except Exception as ex:                                          # a missing hour: the frames either side still draw
            print(f"{datetime.now():%H:%M:%S} weather: {iso} skipped ({ex})", flush=True)
            continue
        n = name(t, src)
        tmp = OUT / f"{n}.t.tmp.png"; temp_picture(g["t"]).save(tmp, optimize=True); tmp.replace(OUT / f"{n}.t.png")
        tmp = OUT / f"{n}.bin.tmp"; tmp.write_bytes(data_planes(g)); tmp.replace(OUT / f"{n}.bin")
        frames.append({"t": iso, "pic": f"{n}.t.png", "data": f"{n}.bin", "src": used})
        made += 1
    if not frames:
        return 0
    k = data_step()
    doc = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "source": "NOAA HRRR (3 km; hours 0-48 of its synoptic cycle) blended into NOAA GFS (0.25 deg; the whole map beyond HRRR's grid, and after hour 48)",
        "attribution": "Temperature and wind: NOAA HRRR · NOAA GFS",
        "sources": {"hrrr": {"cycle": hc.strftime("%Y-%m-%dT%H:%M:%SZ") if hc else None, "hours": HRRR_HOURS},
                    "gfs": {"cycle": gc.strftime("%Y-%m-%dT%H:%M:%SZ"), "hours": GFS_HOURS}},
        "sources_key": src,
        "bounds": list(BBOX), "projection": "picture rows evenly spaced in Web Mercator between the bounds",
        "grid": {"west": BBOX[0], "south": BBOX[1], "res": DATA_RES, "nlat": len(glat[::k]), "nlon": len(glon[::k]),
                 "planes": ["temp_f", "u_half_ms", "v_half_ms"], "order": "int8 planes; rows south to north, columns west to east",
                 "scale": {"temp_f": 1, "u_half_ms": 0.5, "v_half_ms": 0.5}},
        "legend": {"units": "F", "ramp": [[x, "#%02x%02x%02x" % c] for x, c in TEMP_RAMP]},
        "frames": frames,
    }
    tmp = idx_path.with_suffix(".tmp"); tmp.write_text(json.dumps(doc, separators=(",", ":"))); tmp.replace(idx_path)
    # only now that the new index is live: files no frame of it names (the previous cycles' set, hours past the window)
    keep = {f["pic"] for f in frames} | {f["data"] for f in frames}
    for p in list(OUT.glob("*.t.png")) + list(OUT.glob("*.bin")):
        if p.name not in keep:
            p.unlink()
    print(f"{datetime.now():%H:%M:%S} weather: {made} new frame(s), {len(frames)} kept, HRRR {src['hrrr']}, GFS {src['gfs']}", flush=True)
    return made


def locked_pass() -> None:
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with LOCK.open("w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(f"{datetime.now():%H:%M:%S} weather: another weather worker is active; skipping this pass", flush=True)
            return
        run_once()


def main() -> int:
    if "--watch" not in sys.argv:
        locked_pass()
        return 0
    while True:
        try:
            locked_pass()
        except Exception as e:
            print(f"{datetime.now():%H:%M:%S} weather: failed ({e}); keeping the previous frames", flush=True)
        time.sleep(WATCH_S)


if __name__ == "__main__":
    raise SystemExit(main())
