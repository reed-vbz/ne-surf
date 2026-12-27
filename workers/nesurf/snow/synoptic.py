"""Lightweight display fields for the interactive forecast, independent of snow physics.

All times are UTC. Each payload includes the source time and valid time so
a stale CDN response cannot paint a different forecast. Pressure minima are
features in model output, not warnings or tropical cyclone forecasts.
"""
from __future__ import annotations

import gzip
import math
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import requests
from rasterio.io import MemoryFile
from rasterio.windows import Window
from scipy.ndimage import minimum_filter

from . import atmos
from .bundle import iso, utc

GFS_FIELDS = (
    ("PRMSL", "mean sea level", "[Pa]"),
    ("UGRD", "10 m above ground", "[m/s]"),
    ("VGRD", "10 m above ground", "[m/s]"),
    ("CSNOW", "surface", "[0=no; 1=yes]"),
    ("CICEP", "surface", "[0=no; 1=yes]"),
    ("CFRZR", "surface", "[0=no; 1=yes]"),
    ("CRAIN", "surface", "[0=no; 1=yes]"),
    ("HGT", "0C isotherm", "[gpm]"),
)
# Include an upstream margin so a storm approaching from the Great Lakes
# can be associated before it reaches the forecast domain.
WEST, NORTH, EAST, SOUTH = -88, 55, -50, 31
_local = threading.local()


def packet(magic: bytes, cycle: datetime, valid: datetime, data: np.ndarray) -> bytes:
    ny, nx = data.shape[-2:]
    header = struct.pack("<4sIIHH", magic, int(utc(cycle).timestamp()), int(utc(valid).timestamp()), nx, ny)
    return gzip.compress(header + data.tobytes(), compresslevel=3, mtime=0)


def summary_frame(sf, q, origin: datetime) -> bytes:
    # Same central elevation plane as the nine-layer field, at native
    # resolution. Point labels always use the individual locations instead.
    # Keep a finer 0.02-inch code for differences of two large accumulations.
    a = sf.cum_in[4]
    mask = (q[3, :, :, 2] != 0) & np.isfinite(a) & (a >= 0)
    valid = np.where(mask, a, 0)
    if valid.max() * 50 >= 65535:
        raise ValueError("snow display range exceeded")
    amounts = np.where(mask, np.rint(valid * 50), 65535).astype("<u2")
    return packet(b"NES1", origin, sf.valid, amounts)


def transition_frame(sf, q, origin: datetime) -> bytes:
    # The encoded snow/rain boundary and the free-air freezing height
    # are separate products. Do not infer one by offsetting the other.
    from .products import SL_RATE_MIN_MM_H
    # 0 m is a valid transition. Reserve 255 for missing, dry or off-scale.
    code = q[3, :, :, 0]
    valid = ((q[3, :, :, 2] > 0) & (sf.rate_mm_h >= SL_RATE_MIN_MM_H)
             & np.isfinite(sf.snowlevel_m) & (code < 255))
    return packet(b"NSL1", origin, sf.valid, np.where(valid, code, 255).astype("u1"))


def _read(url, deadline, byte_range=None):
    if not hasattr(_local, "session"):
        _local.session = requests.Session()
        _local.session.headers["User-Agent"] = atmos.USER_AGENT
    headers = {}
    if byte_range:
        a, b = byte_range
        headers["Range"] = f"bytes={a}-{b if b is not None else ''}"
    for attempt in range(2):
        if time.monotonic() > deadline:
            raise TimeoutError("display data time budget reached")
        try:
            with _local.session.get(url, timeout=(4, 12), headers=headers, stream=True) as r:
                r.raise_for_status()
                if byte_range and r.status_code != 206:
                    raise ValueError("ignored range")
                size = int(r.headers.get("Content-Length", 0))
                if not 0 < size < 8_000_000:
                    raise ValueError("bad content size")
                payload = r.content
                if byte_range and (len(payload) != size or (b is not None and size != b - a + 1)):
                    raise ValueError("incomplete field")
                return payload
        except requests.RequestException as error:
            if attempt or (error.response is not None and error.response.status_code == 404):
                raise
    raise IOError(url)


def records(cycle, lead, member, deadline):
    if member is None:
        url = atmos.gfs_s3_url(cycle, lead)
    else:
        key = "gec00" if member == 0 else f"gep{member:02d}"
        url = (f"https://noaa-gefs-pds.s3.amazonaws.com/gefs.{cycle:%Y%m%d}/{cycle:%H}/atmos/pgrb2ap5/"
               f"{key}.t{cycle:%H}z.pgrb2a.0p50.f{lead:03d}")
    rows = atmos.parse_idx(_read(url+".idx", deadline).decode())
    items = GFS_FIELDS if member is None else GFS_FIELDS[:1]
    forecast = atmos.gfs_fcst_label(lead)
    if member is not None:
        rows = [row for row in rows if row.extra == ("ENS=low-res ctl" if member == 0 else f"ENS=+{member}")]
        if len([r for r in rows if r.var == "PRMSL" and r.level == "mean sea level" and r.fcst == forecast]) != 1:
            raise ValueError("wrong pressure member")
        wanted = [r for r in rows if r.var == "PRMSL" and r.level == "mean sea level" and r.fcst == forecast]
    else:
        wanted = atmos.select(rows, [(v, level, forecast) for v, level, _ in items])
    if any(r.date != f"d={cycle:%Y%m%d%H}" for r in wanted):
        raise ValueError("wrong index date")
    payload = b"".join(_read(url, deadline, part) for part in atmos.merge_ranges(wanted))
    return decode(payload, items, cycle, lead, .25 if member is None else .5)


def decode(payload, items, cycle, lead, step):
    valid = cycle + timedelta(hours=lead)
    with MemoryFile(payload) as mem, mem.open() as ds:
        if ds.res != (step, step) or ds.count != len(items):
            raise ValueError("unexpected grid")
        for band, (var, _, units) in enumerate(items, 1):
            meta = ds.tags(band)
            if (meta["GRIB_ELEMENT"] != var or meta["GRIB_UNIT"] != units or
                    int(meta["GRIB_REF_TIME"].split()[0]) != int(cycle.timestamp()) or
                    int(meta["GRIB_VALID_TIME"].split()[0]) != int(valid.timestamp())):
                raise ValueError(f"unexpected {var} field time or unit")
        row, col = ds.index(WEST, NORTH)
        if not np.allclose(ds.xy(row, col), (WEST, NORTH)):
            raise ValueError("grid registration")
        data = ds.read(window=Window(col, row, int((EAST-WEST)/step)+1, int((NORTH-SOUTH)/step)+1))
        if not np.isfinite(data).all() or np.min(data[0]) < 80000 or np.max(data[0]) > 110000:
            raise ValueError("bad regional field")
        return data


def pack_weather(a):
    p, u, v, snow, ice, frzr, rain, height = a
    if (not np.isin(a[3:7], (0, 1)).all() or abs(a[1:3]).max() > 125
            or height.max() > 18000 or height.min() < -1000):
        raise ValueError("invalid GFS surface data")
    phase = np.select([frzr == 1, (ice == 1) | ((rain == 1) & (snow == 1)), snow == 1, rain == 1],
                      [3, 2, 1, 4], default=0)
    # North to south, row major. Pressure in tenths of hPa, 10 m wind in
    # tenths of m/s, 0 C isotherm in gpm. The last plane is categorical.
    return np.stack([p/10, u*10, v*10, height, phase]).round().astype("<i2")


def distance(a, b):
    return math.hypot((a[0]-b[0])*111.2*math.cos(math.radians((a[1]+b[1])/2)), (a[1]-b[1])*111.2)


def centres(pa, step=.25):
    """Require an interior minimum with a closed higher-pressure ring.
    Flooding the connected sublevel set rejects open troughs and edges."""
    from scipy.ndimage import label, find_objects
    p = pa/100
    xy = np.argwhere((p == minimum_filter(p, size=5)) & (p < 1015))
    out = []
    for y, x in sorted(xy, key=lambda yx: p[tuple(yx)])[:60]:
        centre = [float(WEST + x*step), float(NORTH - y*step), round(float(p[y, x]), 1)]
        if any(distance(centre, o) < 240 for o in out):
            continue
        n = round(5/step)
        if min(y,x,p.shape[0]-1-y,p.shape[1]-1-x) < 2:
            continue
        top, left = max(y-n, 0), max(x-n, 0)
        local = p[top:y+n+1, left:x+n+1]
        if local.max()-p[y,x] < 1.5:
            continue
        labels, _ = label(local < p[y,x]+1.5, np.ones((3,3)))
        group = labels[y-top, x-left]
        sy, sx = find_objects(labels)[group-1]
        if sy.start and sx.start and sy.stop < local.shape[0] and sx.stop < local.shape[1]:
            if p[y,x] <= local[labels == group].min():
                out.append(centre)
        if len(out) == 5:
            break
    return out


def tracks(frames):
    # One-to-one nearest neighbourhood, bounded displacement and pressure
    # change. Do not bridge an absent frame or join unrelated depressions.
    chains = []
    for h, lows in sorted(frames.items()):
        pairs = []
        for i, line in enumerate(chains):
            last = line[-1]
            dt = h-last[0]
            if dt not in (3, 6) or (dt == 6 and h-3 in frames):
                continue
            if dt == 6 and h <= 84:
                continue
            for j, low in enumerate(lows):
                km = distance(last[1:], low)
                if km <= 140*dt and abs(last[3]-low[2]) < 3*dt+2:
                    pairs.append((km + 15*abs(last[3]-low[2]), i, j))
        used = set()
        for _, i, j in sorted(pairs):
            if j not in used and chains[i][-1][0] < h:
                chains[i].append([h]+lows[j])
                used.add(j)
        chains.extend([[h]+v] for j, v in enumerate(lows) if j not in used)
    return [line for line in chains if len(line) >= 3 and min(v[3] for v in line) < 1012]


def build(stage: Path, cycle: datetime, origin: datetime, log=print) -> dict | None:
    """GFS chart frames and optional member fixes. This has a hard work
    budget and can never trigger a fallback to a previous analysis."""
    cycle = utc(cycle)
    t0 = time.monotonic()
    deadline = t0 + 145
    first = max(0, int((origin-cycle).total_seconds()//10800)*3-3)
    end = first + 198
    leads = sorted(set(range(first, 85, 3)) | set(range(90, end+1, 6)))
    failures = []

    def weather(lead):
        try:
            data = records(cycle, lead, None, deadline)
            valid = cycle + timedelta(hours=lead)
            name = f"met_{lead:03d}.bin"
            payload = packet(b"NEA1", cycle, valid, pack_weather(data))
            lows = centres(data[0])
            (stage/name).write_bytes(payload)
            return dict(h=lead, file=name, valid_time=iso(valid)), lows
        except Exception as exc:
            failures.append(f"f{lead} {type(exc).__name__}: {str(exc)[:120]}")
            return None

    with ThreadPoolExecutor(4) as ex:
        results = [s for s in ex.map(weather, leads) if s]
    if failures:
        log(f"Storm fields: {len(failures)} missing, first {failures[0]}")
    if not results:
        return None

    pts = {f["h"]: low for f, low in results}
    lines = tracks(pts)
    # Query the full 31-member GEFS cycle only near relevant lows and on
    # the native six-hour ladder. Never show a spread for a partial fetch.
    near = sorted((v for line in lines for v in line if v[0] % 6 == 0 and v[0] <= 168
                   and distance(v[1:], (-71,44)) < 1300),
                  key=lambda v: (v[3] + .01*distance(v[1:], (-71,44)), v[0]))
    targets = list(dict.fromkeys(v[0] for v in near))[:6]
    deadline = min(t0+245, time.monotonic()+105)

    def members_at(job):
        h, m = job
        try:
            data = records(cycle, h, m, deadline)
            return centres(data[0], .5)
        except Exception:
            return None

    with ThreadPoolExecutor(5) as ex:
        jobs = [(h,m) for h in targets for m in range(31)]
        fixes = dict(zip(jobs, ex.map(members_at, jobs)))
    track_data = []
    for line in lines:
        points = []
        for h, lon, lat, pressure in line:
            point = dict(h=h, lon=lon, lat=lat, pressure=pressure)
            if h in targets:
                samples = [fixes[h,m] for m in range(31)]
                if all(sample is not None for sample in samples):
                    adjacent = []
                    for m, sample in enumerate(samples):
                        best = min(sample, key=lambda v: distance(v,(lon,lat)), default=None)
                        if best and distance(best,(lon,lat)) <= 400:
                            adjacent.append([m]+best)
                    point.update(checked=len(samples), members=adjacent)
            points.append(point)
        track_data.append(points)
    log(f"Storm fields: {len(results)}/{len(leads)} GFS, {len(lines)} tracks, "
        f"{sum(v is not None for v in fixes.values())}/{len(jobs)} GEFS in {time.monotonic()-t0:.1f}s")
    return dict(version=1, cycle=iso(cycle), frames=[r[0] for r in results], tracks=track_data,
                grid=dict(west=WEST, north=NORTH, step=.25, nx=153, ny=97))

