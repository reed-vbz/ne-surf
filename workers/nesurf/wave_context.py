"""Chart-only continuation past the eastern edge of NOAA's Atlantic wave grid.

The global run is already decoded for the swell chart. Save just its Northeast
window alongside the staged files. No extra download on the phone, no second
decode of full global grids and no cross-cycle lookups.
"""
import base64
import gzip
import json
import logging
import struct
import zlib
from datetime import timedelta

import numpy as np

from .common import BBox, NE_BBOX

CHART = BBox(south=35, north=50, west=-78, east=-55)
CHART_SHAPE = (91, 139)  # 1/6°, south to north until chart_frame serializes
_Y = np.arange(CHART.south, CHART.north + .125, .25)
_X = np.arange(CHART.west, CHART.east + .125, .25)
_HEADER = struct.Struct("<4sII")
_LOG = logging.getLogger("nesurf.waves")


def _header(cycle, hour):
    return _HEADER.pack(b"NEC1", int(cycle.timestamp()), int((cycle + timedelta(hours=hour)).timestamp()))


def region_sample(cycle, hour, lat, lon, fields):
    """Extract exact quarter-degree centers after the GRIB time/grid checks."""
    iy = np.searchsorted(lat, _Y - .0001)
    ix = np.searchsorted(lon, _X - .0001)
    if (iy[-1] >= len(lat) or ix[-1] >= len(lon)
            or not np.allclose(lat[iy], _Y, rtol=0, atol=.0001)
            or not np.allclose(lon[ix], _X, rtol=0, atol=.0001)):
        return None
    data = bytearray(_header(cycle, hour))
    for name in ("hs", "tp"):
        a = fields.get(name)
        if a is None or a.shape != (len(lat), len(lon)):
            return None
        a = a[np.ix_(iy, ix)]
        good = np.isfinite(a) & (a >= 0) & (a < 655.345)
        if not good.any():
            return None
        data.extend(np.where(good, np.rint(a * 100), 65535).astype("<u2").tobytes())
    return base64.b64encode(gzip.compress(data, compresslevel=3, mtime=0)).decode("ascii")


def _bracket(hour):
    return hour - hour % 3, hour + (-hour % 3)


def load_region(ocean, cycle, hours):
    """A missing, old, partial or corrupt optional set falls back to the Atlantic chart as a whole."""
    path = ocean / cycle.strftime("%Y%m%d%H") / "regional.json"
    frames = {}
    try:
        samples = json.loads(path.read_bytes())
        for hour in {h for t in hours for h in _bracket(t)}:
            raw = gzip.decompress(base64.b64decode(samples[str(hour)], validate=True))
            if (len(raw) != _HEADER.size + len(_Y) * len(_X) * 4 or
                    not raw.startswith(_header(cycle, hour))):
                raise ValueError("Wrong wave context header")
            planes = np.frombuffer(raw, dtype="<u2", offset=_HEADER.size).reshape(2, len(_Y), len(_X))
            frames[hour] = np.where(planes == 65535, np.nan, planes / 100)
    except FileNotFoundError:
        return None
    except (KeyError, ValueError, TypeError, OSError, EOFError, zlib.error):
        _LOG.warning("Optional 0.25 degree chart incomplete, using Atlantic coverage only")
        return None
    return frames


def _neighbors(size):
    # Native chart cells are exactly 2/3 of a global cell apart. A zero
    # weight must not pull a missing land neighbor into an exact sample.
    lo, rem = np.divmod(2 * np.arange(size), 3)
    return lo, lo + (rem != 0), rem / 3, lo + (rem == 2)


def extend_chart(fields, frames, hour):
    """Use global water only beyond the last Atlantic sample in each row.

    Blend variance (proportional to Hs²) in space/time. Take the closest
    actual spectral peak, since averaging distinct peaks invents periods.
    Require wet support on both sides of a time gap. No changes in place.
    """
    if not frames or any(k not in fields or fields[k].shape != CHART_SHAPE for k in ("hs", "tp")):
        return fields
    h, w = CHART_SHAPE
    native = np.isfinite(fields["hs"]) | np.isfinite(fields["tp"])
    last = np.where(native, np.arange(w), -1).max(axis=1)
    y = np.linspace(CHART.south, CHART.north, h)[:, None]
    x = np.linspace(CHART.west, CHART.east, w)
    outside = (np.arange(w) > last[:, None]) & ((x > NE_BBOX.east) | (y < NE_BBOX.south))
    y0, y1, fy, yn = _neighbors(h)
    x0, x1, fx, xn = _neighbors(w)

    def variance(frame):
        a = frame[0] ** 2
        rows = a[:, x0] * (1 - fx) + a[:, x1] * fx
        return rows[y0] * (1 - fy[:, None]) + rows[y1] * fy[:, None]

    a, b = _bracket(hour)
    t = (hour - a) / 3
    v = variance(frames[a])
    if a != b:
        v = (1 - t) * v + t * variance(frames[b])
    p0, p1 = (frames[k][1][np.ix_(yn, xn)] for k in (a, b))
    tp = p0 if t < .5 else p1
    fill = outside & np.isfinite(v) & np.isfinite(p0) & np.isfinite(p1)
    return {"hs": np.where(fill, np.sqrt(v), fields["hs"]),
            "tp": np.where(fill, tp, fields["tp"])}
