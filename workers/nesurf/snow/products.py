"""Point products (DESIGN 3.1 `products.py`; CONTRACTS C6 `points.json`, C7 `past/<id>.json`).

`PointsBuilder` is fed one `StepFields` at a time by `run.py` (streaming, DESIGN O11):
- `cum` = C3 **float path** (`sample.sample_step(..., "float")`) at each catalogue mountain's own summit / mid / base point
  (C8 coordinates and heights), integer hundredths of an inch; the paint path of the same bytes the PNG writer stored is sampled too
  and the largest |float - paint| beyond max(0.5 in, 10%) is recorded (`check`), so a run reports how far its chips can sit
  from the paint (C3 tolerance; DESIGN 6.1 B4 test).
- `sl` = snow level at the summit point (bilinear of the unquantised node field), integer decametres, -1 where the rate < 0.02 mm/h.
- `flag` = source flag of the summit point's nearest node, the most frequent non-zero flag over the run's steps [I: one value per
  point in C6; LT-off-by-place steps make 85/170 alternate].
- `pct` = `compose.window_percentiles` (the only percentile code, C12) on the step that carries `window_sums`; hundredths, after
  widening. Where NBM has no percentile grid (outside NBM: Cape Breton / western Newfoundland; window_percentiles returns NaN)
  or the bundle holds no percentile for a window, the three values are the deterministic window total at that point
  (`encode.eval_levels` on `window_sums.ds_in`), i.e. no spread [I; recorded in `stats["pct_fallback"]`]. F-B's parser requires
  both windows with integer triples for every point. Only the elevation bits set in pctMask are estimates from a
  distribution. A zero bit means deterministic-only and clients must not display those compatibility values as quantiles.

`write_past` writes C7 files for `page: true` mountains: NOHRSC sfav2 24-h snowfall (US; Canada masked -> null) and SNODAS
(US) / CaLDAS (Canada) snow depth at the three points for the 7 days through the latest completed 12Z window.
"""
from __future__ import annotations

import json
import time
from collections import Counter
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from . import encode
from . import sample as smp
from .bundle import StepFields, iso, utc
from .grid import NODES

ELEV_KEYS = ("summit", "mid", "base")
SCALE = 0.01        # keep precision through interval subtraction. Display rounds the result.
SL_RATE_MIN_MM_H = 0.02         # sl = -1 below this aux rate (C6)
WINDOW_KEYS = ("24h", "72h")


def catalogue_points(mountains: list[dict]) -> list[tuple[str, int, float, float, float]]:
    """[(id, elevation index 0 summit / 1 mid / 2 base, lon, lat, z_m)] in catalogue order."""
    out = []
    for m in mountains:
        for e, k in enumerate(ELEV_KEYS):
            lon, lat, z = m[k]
            out.append((m["id"], e, float(lon), float(lat), float(z)))
    return out


def _hundredths(x) -> np.ndarray:
    a = np.asarray(x, dtype=np.float64)
    return np.rint(np.where(np.isfinite(a), np.maximum(a, 0.0), 0.0) / SCALE).astype(np.int64)


class PointsBuilder:
    """Accumulates C6 values step by step. `geometry` = a `dem.Statics` (or anything `sample.points` accepts)."""

    def __init__(self, mountains: list[dict], geometry, ocean_mask: np.ndarray | None = None):
        self.ids = [m["id"] for m in mountains]
        if len(set(self.ids)) != len(self.ids):
            raise ValueError("duplicate mountain ids")
        self.z = {m["id"]: [int(round(m[k][2])) for k in ELEV_KEYS] for m in mountains}
        self.cat = catalogue_points(mountains)
        self.pts = np.array([[p[2], p[3], p[4]] for p in self.cat], dtype=np.float64).reshape(-1, 3)
        self.statics = geometry
        self.rgba, self.zlo, self.zhi, ocean_default = smp._geometry(geometry)
        self.ocean = ocean_default if ocean_mask is None else ocean_mask
        self.hours: list[int] = []
        self.cum: list[np.ndarray] = []        # per step (npts,) hundredths
        self.sl: list[np.ndarray] = []         # per step (nmount,) dam / -1
        self.flags: list[np.ndarray] = []      # per step (nmount,) uint8
        self.pct: dict[str, np.ndarray] = {}   # window -> (nmount, 3 elevations, 3 quantiles) hundredths
        self.pct_mask: dict[str, np.ndarray] = {}
        self.pct_source: dict[str, dict] = {}
        self.windows: dict[str, tuple[datetime, datetime]] = {}
        self.stats = {"paint_checked": 0, "paint_violations": 0, "paint_max_excess_in": 0.0, "paint_max_abs_in": 0.0,
                      "pct_fallback": {}, "pct_seconds": 0.0, "sample_seconds": 0.0}

    # -- per step
    def add_step(self, sf: StepFields, q_step: np.ndarray | None = None) -> None:
        t = time.perf_counter()
        h = int(sf.h)
        if self.hours and h <= self.hours[-1]:
            raise ValueError(f"steps must arrive in increasing h ({h} after {self.hours[-1]})")
        v, has, sl, rate, flag = smp.sample_step(sf, self.pts, "float", self.rgba, self.zlo, self.zhi)
        c = _hundredths(v)
        if self.cum:
            c = np.maximum(c, self.cum[-1])   # float path is non-decreasing; guard the rounding of float32 noise
        self.hours.append(h)
        self.cum.append(c)
        s_idx = np.arange(0, len(self.pts), 3)
        sl_s = np.where(np.isfinite(sl[s_idx]) & (rate[s_idx] >= SL_RATE_MIN_MM_H), np.rint(sl[s_idx] / 10.0), -1)
        self.sl.append(np.maximum(sl_s, -1).astype(np.int64))
        self.flags.append(flag[s_idx].astype(np.uint8))
        if q_step is not None:
            pv, _, _, _, _ = smp.sample_bytes(q_step, self.pts, self.rgba)
            fv = np.where(np.isfinite(v), v, 0.0)
            d = np.abs(np.asarray(pv) - fv)
            excess = d - np.maximum(0.5, 0.1 * np.maximum(fv, np.asarray(pv)))
            self.stats["paint_checked"] += int(d.size)
            self.stats["paint_violations"] += int((excess > 1e-6).sum())
            self.stats["paint_max_abs_in"] = max(self.stats["paint_max_abs_in"], float(d.max(initial=0.0)))
            self.stats["paint_max_excess_in"] = max(self.stats["paint_max_excess_in"], float(excess.max(initial=-1.0)))
        self.stats["sample_seconds"] += time.perf_counter() - t

    def add_percentiles(self, bundle, sf: StepFields, statics, cfg) -> None:
        """Call on every step; acts only where `sf.window_sums` is set (window end steps)."""
        if not sf.window_sums:
            return
        from . import compose
        t = time.perf_counter()
        pts = [(f"{mid}|{e}", lon, lat, z) for (mid, e, lon, lat, z) in self.cat]
        for key, sums in sf.window_sums.items():
            if key not in WINDOW_KEYS:
                continue
            # Fail closed on mismatched dates. A missing product affects this
            # interval only, including when two windows share their end.
            pkey = f"qpf{key[:-1]}"
            src = bundle.pct.get(pkey)
            res, err = {}, None
            if src is not None:
                end = sums.get("end", sf.valid)
                start = sums.get("start") or end - timedelta(hours=int(key[:-1]))
                if end - start != timedelta(hours=int(key[:-1])):
                    raise ValueError(f"wrong denominator for {key}")
                res = compose.window_percentiles(bundle, replace(sf, window_sums={key: sums}), statics, cfg, pts)
                self.pct_source[key] = {"product": pkey, "cycle": iso(src.get("cycle") or bundle.run.nbm_cycle)}
            else:
                err = f"no {pkey} distribution"
            ds, _ = encode.eval_levels(self.pts[:, 0], self.pts[:, 1], self.pts[:, 2], sums["ds_in"], sf.flag,
                                       np.asarray(self.zlo, np.float64), np.asarray(self.zhi, np.float64))
            arr = np.zeros((len(self.cat), 3), dtype=np.float64)
            nfb = 0
            mask = np.zeros(len(self.ids), dtype=np.uint8)
            for n, p in enumerate(pts):
                trip = res.get(p[0], {}).get(key)
                if trip is None or not np.all(np.isfinite(trip)):
                    d = float(ds[n]) if np.isfinite(ds[n]) else 0.0
                    trip = [d, d, d]
                    nfb += 1
                else:
                    mask[n // 3] |= 1 << (n % 3)
                arr[n] = trip
            self.pct_mask[key] = mask
            q = _hundredths(arr)
            q.sort(axis=1)          # p10 <= p50 <= p90 already (widening keeps the order); sort only guards float noise
            self.pct[key] = q.reshape(len(self.ids), 3, 3)
            start = sums.get("start")
            end = sums.get("end", sf.valid)
            self.windows[key] = (utc(start) if start is not None else utc(end) - timedelta(hours=int(key[:-1])), utc(end))
            self.stats["pct_fallback"][key] = {"points": nfb, "of": len(pts), "error": err}
        self.stats["pct_seconds"] += time.perf_counter() - t

    # -- output
    def summit_flags(self) -> np.ndarray:
        if not self.flags:
            return np.zeros(len(self.ids), np.uint8)
        f = np.stack(self.flags, axis=1)
        out = np.zeros(len(self.ids), np.uint8)
        for n in range(len(self.ids)):
            nz = f[n][f[n] > 0]
            if nz.size:
                c = Counter(nz.tolist()).most_common()
                top = max(k for k, v in c if v == c[0][1])
                out[n] = top
        return out

    def document(self, run: str, origin: datetime) -> dict:
        missing = [k for k in WINDOW_KEYS if k not in self.windows]
        if missing:
            raise ValueError(f"no percentile window {missing}: compose yielded no window_sums for them (run too short?)")
        cum = np.stack(self.cum, axis=1)            # (npts, nh)
        sl = np.stack(self.sl, axis=1)              # (nmount, nh)
        flags = self.summit_flags()
        pts = {}
        for n, mid in enumerate(self.ids):
            pts[mid] = {
                "z": self.z[mid],
                "cum": [cum[3 * n + e].tolist() for e in range(3)],
                "sl": sl[n].tolist(),
                "pct": {k: self.pct[k][n].tolist() for k in WINDOW_KEYS},
                "pctMask": {k: int(self.pct_mask[k][n]) for k in WINDOW_KEYS},
                "flag": int(flags[n]),
            }
        return {"version": 1, "run": run, "origin": iso(origin), "hours": list(self.hours), "scale": SCALE,
                "windows": {k: {"start": iso(self.windows[k][0]), "end": iso(self.windows[k][1]),
                                "source": self.pct_source.get(k)} for k in WINDOW_KEYS},
                "points": pts}

    def write(self, path: str | Path, run: str, origin: datetime) -> int:
        from .publish import write_json_atomic
        return write_json_atomic(path, self.document(run, origin))


# ---------------------------------------------------------------- past/<id>.json (C7)

def _canada(m: dict) -> bool:
    return m.get("tz") not in (None, "America/New_York")


def _depth_at(day: datetime, pts: np.ndarray, log=print):
    """(depth inches per point or None, source) for one UTC day: SNODAS (nearest cell), else CaLDAS (nearest cell)."""
    from . import canada, snowpack
    out: list = [None] * len(pts)
    src: list = [None] * len(pts)
    try:
        sn = snowpack.snodas_depth(day)
    except Exception as e:  # noqa: BLE001 - a missing day is reported as null, never fatal
        log(f"past: SNODAS {day:%Y-%m-%d}: {e}")
        sn = None
    if sn is not None:
        a, g = sn
        i = np.floor((pts[:, 0] - g.lon0) / g.dx + 0.5).astype(np.int64)
        j = np.floor((g.lat0 - pts[:, 1]) / g.dy + 0.5).astype(np.int64)
        for n in range(len(pts)):
            if 0 <= i[n] < g.ncols and 0 <= j[n] < g.nrows and np.isfinite(a[j[n], i[n]]):
                out[n] = round(float(a[j[n], i[n]]) * snowpack.M_TO_IN, 1)
                src[n] = "SNODAS"
    if any(v is None for v in out):
        try:
            cal = canada.caldas_now(day, hours=(12, 6, 18, 0))
        except Exception as e:  # noqa: BLE001
            log(f"past: CaLDAS {day:%Y-%m-%d}: {e}")
            cal = None
        if cal is not None:
            a, g, _ = canada.load_crop(cal[0])
            ii, jj, ok = g.nearest(pts[:, 0], pts[:, 1])
            for n in range(len(pts)):
                if out[n] is None and ok[n] and np.isfinite(a[jj[n], ii[n]]):
                    out[n] = round(float(a[jj[n], ii[n]]) * snowpack.M_TO_IN, 1)
                    src[n] = "CaLDAS"
    return out, src


def past_documents(mountains: list[dict], end_day: datetime | None = None, days: int = 7, log=print,
                   with_depth: bool = True) -> dict[str, dict]:
    """C7 documents {id: doc} for `page: true` mountains (7 days, oldest first, 24 h ending 12Z)."""
    from . import snowpack
    pages = [m for m in mountains if m.get("page")]
    end = utc(end_day or datetime.now(timezone.utc)).replace(hour=0, minute=0, second=0, microsecond=0)
    pts = np.array([[m[k][0], m[k][1]] for m in pages for k in ELEV_KEYS], dtype=np.float64).reshape(-1, 2)
    if not pages:
        return {}
    new = snowpack.past([tuple(p) for p in pts], end_day=end, days=days)
    depth_cols = []
    for k in range(days):
        d = end - timedelta(days=days - 1 - k)
        depth_cols.append(_depth_at(d, pts, log) if with_depth else ([None] * len(pts), [None] * len(pts)))
    gen = iso(datetime.now(timezone.utc))
    out = {}
    for n, m in enumerate(pages):
        rows = []
        for k, day in enumerate(new["days"]):
            vals = [new["values"][3 * n + e][k] for e in range(3)]
            dep, dsrc = depth_cols[k]
            dv = [dep[3 * n + e] for e in range(3)]
            ds = {dsrc[3 * n + e] for e in range(3)} - {None}
            rows.append({"date": day, "window": f"24 h ending {day}T12:00Z",
                         "new_in": None if all(v is None for v in vals) else vals,
                         "new_source": None if (_canada(m) or all(v is None for v in vals)) else "NOHRSC sfav2",
                         "depth_in": None if all(v is None for v in dv) else dv,
                         "depth_source": (ds.pop() if len(ds) == 1 else ("blend" if ds else None))})
        out[m["id"]] = {"version": 1, "id": m["id"], "tz": m["tz"], "generated_at": gen, "days": rows}
    return out


def summit_history(docs: dict[str, dict]) -> dict:
    """One index for the browser. Keep gaps explicit and never substitute pack depth or model predictions."""
    dates = sorted({r["date"] for doc in docs.values() for r in doc["days"]})
    readings = {}
    for mid, doc in docs.items():
        by_day = {r["date"]: r["new_in"][0] for r in doc["days"]
                  if r["new_source"] == "NOHRSC sfav2" and r["new_in"]}
        if any(v is not None for v in by_day.values()):
            readings[mid] = [by_day.get(day) for day in dates]
    return {"dates": dates, "summit_in": readings}


def write_past(mountains: list[dict], root: str | Path, end_day: datetime | None = None, log=print, with_depth: bool = True) -> dict:
    """Write `root/past/<id>.json` for every page mountain; returns {"files", "seconds", "bytes"}."""
    from .publish import write_json_atomic
    t = time.time()
    # Before noon UTC today's analysis is still in the future.
    end = end_day or (datetime.now(timezone.utc) - timedelta(hours=12))
    docs = past_documents(mountains, end, log=log, with_depth=with_depth)
    d = Path(root) / "past"
    nbytes = 0
    for mid, doc in docs.items():
        nbytes += write_json_atomic(d / f"{mid}.json", doc)
    history = summit_history(docs)
    if history["summit_in"]:
        nbytes += write_json_atomic(Path(root) / "recent.json", history)
    return {"files": len(docs), "seconds": round(time.time() - t, 1), "bytes": nbytes}


def past_is_current(root: str | Path, mountains: list[dict], now: datetime | None = None) -> bool:
    """True when the first page mountain's past file was generated this 12Z cycle: C7 is rebuilt once a day."""
    now = utc(now or datetime.now(timezone.utc))
    pages = [m for m in mountains if m.get("page")]
    if not pages:
        return True
    p = Path(root) / "past" / f"{pages[0]['id']}.json"
    try:
        g = json.loads(p.read_text()).get("generated_at", "")
    except (OSError, ValueError):
        return False
    try:
        generated = datetime.fromisoformat(g.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return False
    return (generated - timedelta(hours=12)).date() == (now - timedelta(hours=12)).date()


__all__ = ["PointsBuilder", "catalogue_points", "past_documents", "write_past", "past_is_current", "ELEV_KEYS", "SCALE"]
