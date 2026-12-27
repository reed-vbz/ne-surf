"""Publish snow runs (DESIGN 3.1/3.3, CONTRACTS C4-C6, C9): stage -> `validate_run` -> atomic rename -> `manifest.json` -> prune.

Layout (C15, DESIGN 3.3), root = `public/cache/snow/` (`common.CACHE_DIR / "snow"`):

    manifest.json   status.json   static/geometry-<dem_hash>.png
    runs/<YYYYMMDDHH-xxxxxxxx>/   (keep 3)       index.json step_HHH.png lift_HHH.png ground.png points.json
    replay/<event_id>/            (never pruned, never in the manifest)   same + replay.json + obs.json
    .staging/<name>/              build area on the same filesystem (so the publish is one rename)

Rules enforced here:
- a run reaches `runs/` only through `publish_run`, which validates the staged folder first; the manifest is written (atomically:
  tmp file + os.replace) only after the folder has been renamed into place and validated, and it never points at `replay/`;
- `prune` only considers `runs/<RUN_RE>` folders, keeps the newest `keep` and always the one the manifest serves; it never looks
  inside `replay/`, `static/` or `.staging/`;
- the stage sits two levels below the root (like `runs/<rev>/` and `replay/<id>/`), so the index's relative geometry path
  `../../static/geometry-<hash>.png` resolves the same way before and after the rename.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import shutil
import struct
import uuid
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from . import encode
from .bundle import iso, parse_iso, utc
from .grid import EXTENT, LEVELS, NODES, SOLVE

RUN_RE = re.compile(r"^\d{10}-[0-9a-f]{8}$")      # C4 (same shape as the wave runs, refresh_forecast.REVISION)
EVENT_RE = re.compile(r"^E\d{2}$")                 # replay ids (events.json)
ISO_Z_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
KEEP_RUNS = 3
# validate_run size limits (DESIGN 3.3), MB = 1e6 bytes [I: decimal MB, as status.json sizes].
# DEVIATION (B4, measured): DESIGN 3.3 budgets lifts at 20 MB / run 80 MB from a [G] 50-200 KB per lift PNG. The real E09 replay
# (blendv4.3 2026012412, 77 steps) wrote lift PNGs of 0.39-0.72 MB each = 36.6 MB (run 65 MB); a dead zone of |S| <= 0.2 mm/h or
# zlib level 9 saves under 45% (.scratch/snow/b4/lift_size_probe.py), because LT lift over real terrain is high-entropy.
# The budget only guards a pathological encode (an incompressible lift is 3.45 MB per step = 265 MB per run), so it is set
# from the measurement with headroom for a moister storm than E09 (0.78 MB/step mean) [I].
# 2026-11-27 (blendv5.0 2026112700, live NBM on the free runner): lifts came to 64.4 MB, about 0.84 MB per step or more, over
# the 60 MB set from E09 alone. That is ordinary weather, a quarter of an incompressible encode, so lifts get 1.2 MB per step
# (92 MB at 77 steps) and the run total moves up by the same 32 MB.
# The Dec 20 2026 18Z run took 45.1039 MB for 77 time steps. Widespread snow
# increases PNG entropy. Allow 1 MB per step, retaining a finite cap for bad
# encodes and room for lift, points, ground and metadata in the aggregate.
LIMITS_MB = {"steps": 77.0, "lifts": 92.0, "points": 3.0, "run": 175.0}
BUDGET_STEPS = 77     # the run length those limits were measured on; validate_run scales them for longer runs
# C4 short credit names (the long strings are C14's; F-D copies those)
CREDIT_NBM = "NOAA NBM"
CREDIT_GFS = "NOAA GFS"
CREDIT_ECMWF = "ECMWF IFS open data (CC BY 4.0)"
CREDIT_CALDAS = "ECCC CaLDAS"
CREDIT_SNODAS = "NOAA NOHRSC SNODAS"
CREDIT_NAMES = (CREDIT_NBM, CREDIT_GFS, CREDIT_ECMWF, CREDIT_CALDAS, CREDIT_SNODAS)
# Snow-level-in-feet guard: test the median height above snowing summits.
# Raw ASNOW is an interval total. A suspect endpoint must agree with the
# original GRIB metres or pass the legacy six-hour warming check.
SL_ABOVE_SUMMIT_MAX_M = 1500.0
SL_CLAMP_FRAC_MAX = 0.5        # share of precipitating land nodes at the code clamp (>= 5100 m) [G]
SL_MIN_NODES = 1000            # apply the median rule only with at least this many snowing nodes [G]
WINDOW_SPANS_H = {"24h": 24, "72h": 72}
MAX_LIVE_AGE = timedelta(hours=18)  # same cutoff as lib/useSnowExpiry.ts


class ValidationError(ValueError):
    def __init__(self, errors: list[str]):
        self.errors = list(errors)
        super().__init__("; ".join(self.errors[:8]) + (f" (+{len(self.errors) - 8} more)" if len(self.errors) > 8 else ""))


# ---------------------------------------------------------------- paths and small helpers

def snow_root(root: str | Path | None = None) -> Path:
    if root is not None:
        return Path(root)
    from ..common import CACHE_DIR
    return Path(CACHE_DIR) / "snow"


def new_run_id(nbm_cycle: datetime) -> str:
    """`YYYYMMDDHH-xxxxxxxx` (C4): NBM cycle + publication id."""
    return f"{utc(nbm_cycle):%Y%m%d%H}-{uuid.uuid4().hex[:8]}"


def stage_dir(root: str | Path | None = None, name: str | None = None) -> Path:
    """A fresh empty build folder `root/.staging/<name>` (same filesystem as `runs/`, two levels below the root)."""
    r = snow_root(root)
    d = r / ".staging" / (name or uuid.uuid4().hex)
    if d.exists():
        raise FileExistsError(d)
    d.mkdir(parents=True)
    return d


def write_json_atomic(path: str | Path, obj, indent: int | None = None) -> int:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(obj, indent=indent, separators=None if indent else (",", ":"), allow_nan=False)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(data)
    os.replace(tmp, path)
    return len(data)


def read_manifest(root: str | Path | None = None) -> dict | None:
    p = snow_root(root) / "manifest.json"
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return None


def check_live_cycle(cycle: datetime, served: Path, now: datetime) -> None:
    """Reject stale or regressing model cycles, regardless of the new publication time."""
    age = utc(now) - utc(cycle)
    if age < timedelta(0) or age >= MAX_LIVE_AGE:
        raise ValidationError([f"NBM {iso(cycle)} outside the live 18-hour window at {iso(now)}"])
    prior = read_manifest(served)
    if prior and _iso_ok(prior.get("nbm_cycle")):
        previous = parse_iso(prior["nbm_cycle"])
        if utc(cycle) < previous <= utc(now):
            raise ValidationError([f"NBM {iso(cycle)} is older than the served {iso(previous)}"])


def served_run(root: str | Path | None = None) -> Path | None:
    m = read_manifest(root)
    if not m:
        return None
    rev = m.get("revision", "")
    if not RUN_RE.fullmatch(str(rev)):
        return None
    d = snow_root(root) / "runs" / rev
    return d if d.is_dir() else None


def _mb(n: int) -> float:
    return round(n / 1e6, 4)


def _iso_ok(s) -> bool:
    return isinstance(s, str) and bool(ISO_Z_RE.fullmatch(s))


# ---------------------------------------------------------------- credits (C4 short names, C14)

def required_credits(index: dict) -> list[str]:
    """The credits a run must list, from what its `inputs`, `lift` and `ground` say it used (C4: only sources used)."""
    inp = index.get("inputs") or {}
    out = [CREDIT_NBM]
    fill = inp.get("fill") or {}
    if "gfs" in inp or fill.get("source") == "gfs" or fill.get("tail_from"):
        out.append(CREDIT_GFS)
    if fill.get("source") == "ecmwf" and fill.get("cycle"):
        out.append(CREDIT_ECMWF)
    ground = index.get("ground")
    if ground:
        srcs = set(ground.get("sources") or [])
        if "CaLDAS" in srcs:
            out.append(CREDIT_CALDAS)
        if "SNODAS" in srcs:
            out.append(CREDIT_SNODAS)
    return [c for c in CREDIT_NAMES if c in out]


# ---------------------------------------------------------------- validation

def _check_index_shape(idx: dict, errs: list[str], replay: bool) -> None:
    if idx.get("version") != 1:
        errs.append(f"index version {idx.get('version')!r} != 1")
    if not RUN_RE.fullmatch(str(idx.get("run", ""))):
        errs.append(f"run {idx.get('run')!r} does not match {RUN_RE.pattern}")
    for k in ("origin", "end", "built_at"):
        if not _iso_ok(idx.get(k)):
            errs.append(f"{k} {idx.get(k)!r} is not ISO 8601 UTC with Z")
    g = idx.get("grid") or {}
    want = dict(EXTENT.as_dict(), nx=NODES.nx, ny=NODES.ny)
    if {k: g.get(k) for k in want} != want:
        errs.append(f"grid {g} != {want}")
    lv = idx.get("levels") or {}
    if lv.get("kind") != "per-node" or lv.get("n") != LEVELS or lv.get("zUnitM") != 10:
        errs.append(f"levels {lv} (want per-node, n {LEVELS}, zUnitM 10)")
    if not HEX64_RE.fullmatch(str(lv.get("dem_hash", ""))):
        errs.append("levels.dem_hash is not 64 hex")
    if idx.get("code") != encode.CODE:
        errs.append(f"code {idx.get('code')} != {encode.CODE}")
    m = idx.get("method") or {}
    if not isinstance(m.get("id"), str) or not HEX64_RE.fullmatch(str(m.get("config_sha256", ""))):
        errs.append("method.id / method.config_sha256 missing or malformed")
    if not isinstance(m.get("unscored"), bool):
        errs.append("method.unscored must be a bool")
    elif m["unscored"] and "backtest" in m:
        errs.append("method.unscored = true but method.backtest present (C4)")
    if idx.get("points") != "points.json":
        errs.append("points must be 'points.json'")
    cr = idx.get("credits")
    if not isinstance(cr, list) or not cr:
        errs.append("credits missing or empty")
    else:
        bad = [c for c in cr if c not in CREDIT_NAMES]
        if bad:
            errs.append(f"unknown credit names {bad} (C4 short names only)")
        if len(set(cr)) != len(cr):
            errs.append("duplicate credits")
        need = required_credits(idx)
        if sorted(cr) != sorted(need):
            errs.append(f"credits {cr} != sources used {need}")


def _check_fields(run_dir: Path, idx: dict, errs: list[str]) -> None:
    """Verify each advertised regional field, including its gzip checksum.

    A missing optional feed is OK. An advertised chart for the wrong run
    or a partial set of snow fields must never pass the release gate.
    Previous archives without the new chart keys still validate.
    """
    def check(item, key, prefix, magic, stride, cycle, grid):
        try:
            h = item["h"]
            name = f"{prefix}_{h:03d}.bin"
            if h < 0 or item.get(key) != name or (run_dir / name).is_symlink():
                raise ValueError(f"expected {name}")
            t0 = parse_iso(cycle)
            valid = t0 + timedelta(hours=h)
            if parse_iso(item["valid_time"]) != valid:
                raise ValueError("valid time does not match lead")
            nx, ny = grid["nx"], grid["ny"]
            if not (0 < nx <= NODES.nx and 0 < ny <= NODES.ny):
                raise ValueError("invalid grid size")
            length = 16 + nx * ny * stride
            with gzip.open(run_dir / name, "rb") as fp:
                raw = fp.read(length + 1)
            if len(raw) != length:
                raise ValueError(f"decoded {len(raw)} bytes, expected {length}")
            header = (magic, int(t0.timestamp()), int(valid.timestamp()), nx, ny)
            if struct.unpack_from("<4sIIHH", raw) != header:
                raise ValueError("wrong field, cycle, time or grid")
        except (OSError, EOFError, zlib.error, ValueError, TypeError, KeyError, OverflowError) as exc:
            errs.append(f"{prefix} at h={item.get('h')}: {exc}")

    steps = idx.get("steps") or []
    if any("field" in s or "line" in s for s in steps):
        for s in steps:
            check(s, "field", "field", b"NES1", 2, idx.get("origin"), idx.get("grid"))
            check(s, "line", "line", b"NSL1", 1, idx.get("origin"), idx.get("grid"))
    atm = idx.get("atmosphere")
    if atm is None:
        return
    cycle = (idx.get("inputs", {}).get("gfs") or {}).get("cycle")
    if atm.get("cycle") != cycle or not cycle or atm.get("version") != 1:
        errs.append("atmosphere: invalid GFS cycle or version")
        return
    if atm.get("grid") != dict(west=-88, north=55, step=.25, nx=153, ny=97):
        errs.append("atmosphere: unexpected GFS grid")
        return
    frames = atm.get("frames") or []
    leads = [f.get("h") for f in frames]
    if not leads or any(type(h) is not int for h in leads) or sorted(set(leads)) != leads:
        errs.append("atmosphere: expected increasing GFS leads")
        return
    for f in frames:
        check(f, "file", "met", b"NEA1", 10, cycle, atm["grid"])


def _check_points(run_dir: Path, idx: dict, hours: list[int], errs: list[str], expect_ids) -> int:
    p = run_dir / "points.json"
    if not p.is_file():
        errs.append("points.json missing")
        return 0
    size = p.stat().st_size
    try:
        pts = json.loads(p.read_text())
    except ValueError as e:
        errs.append(f"points.json unreadable: {e}")
        return size
    if pts.get("version") != 1 or pts.get("run") != idx.get("run") or pts.get("origin") != idx.get("origin"):
        errs.append("points.json version/run/origin do not match index.json")
    if pts.get("hours") != hours:
        errs.append("points.json hours != index steps h")
    if pts.get("scale") not in (0.1, 0.01):
        errs.append("points.json scale must be 0.1 (legacy) or 0.01")
    origin = parse_iso(idx.get("origin")) if _iso_ok(idx.get("origin")) else None
    wins = pts.get("windows") or {}
    for key, span in WINDOW_SPANS_H.items():
        w = wins.get(key)
        if w is None:
            continue
        if not (_iso_ok(w.get("start")) and _iso_ok(w.get("end"))):
            errs.append(f"window {key} times malformed")
            continue
        a, b = parse_iso(w["start"]), parse_iso(w["end"])
        if b - a != timedelta(hours=span):
            errs.append(f"window {key} spans {b - a}, not {span} h")
        if origin is not None and a < origin:
            errs.append(f"window {key} starts {w['start']} before origin {idx['origin']}")
        if w.get("source") is not None:
            src = w["source"]
            if (not isinstance(src, dict) or src.get("product") != f"qpf{span}"
                    or not _iso_ok(src.get("cycle")) or parse_iso(src["cycle"]) > a
                    or (origin and b > origin + timedelta(hours=hours[-1]))):
                errs.append(f"window {key} has inconsistent source times or product")
    nh = len(hours)
    allp = pts.get("points") or {}
    if expect_ids is not None:
        missing = sorted(set(expect_ids) - set(allp))
        if missing:
            errs.append(f"points.json misses {len(missing)} catalogue ids (e.g. {missing[:3]})")
    nbad = 0
    for pid, v in allp.items():
        e = []
        z = v.get("z")
        cum = v.get("cum")
        if not (isinstance(z, list) and len(z) == 3 and z[0] >= z[1] >= z[2]):
            e.append("z not [summit >= mid >= base]")
        if not (isinstance(cum, list) and len(cum) == 3 and all(isinstance(r, list) and len(r) == nh for r in cum)):
            e.append("cum shape")
        else:
            a = np.asarray(cum, dtype=np.float64)
            if (a < 0).any() or (np.diff(a, axis=1) < 0).any() or not np.all(a == np.round(a)):
                e.append("cum not non-decreasing non-negative integers")
        sl = v.get("sl")
        if not (isinstance(sl, list) and len(sl) == nh and all(isinstance(x, int) and x >= -1 for x in sl)):
            e.append("sl")
        pct = v.get("pct") or {}
        if "pctMask" in v:
            for key in WINDOW_SPANS_H:
                mask = v["pctMask"].get(key) if isinstance(v["pctMask"], dict) else None
                if (type(mask) is not int or not 0 <= mask <= 7
                        or (mask and not (wins.get(key) or {}).get("source")) or key not in pct):
                    e.append(f"pct {key} invalid coverage")
        for key in pct:
            if key not in wins:
                e.append(f"pct {key} without a window")
            rows = pct[key]
            if not (isinstance(rows, list) and len(rows) == 3):
                e.append(f"pct {key} shape")
                continue
            for r in rows:
                if not (isinstance(r, list) and len(r) == 3 and all(isinstance(x, int) and x >= 0 for x in r)
                        and r[0] <= r[1] <= r[2]):
                    e.append(f"pct {key} not 0 <= p10 <= p50 <= p90 integers: {r}")
                    break
        if v.get("flag") not in encode.STEP_FLAGS:
            e.append(f"flag {v.get('flag')}")
        if e:
            nbad += 1
            if nbad <= 5:
                errs.append(f"points.json {pid}: {', '.join(e)}")
    if nbad > 5:
        errs.append(f"points.json: {nbad} points invalid in total")
    return size


def _snowing(summit, prev_summit, q):
    return (summit > prev_summit) & (q[3, ..., 1] > 0)


def _level_digest(q, valid_time: str, *, counts: tuple[int, int] | None = None) -> str:
    # Bind a worker-only reference check to this exact time and encoded frame
    # so both passes of validate_run can verify it with no network or cache.
    digest = hashlib.sha256(valid_time.encode("ascii"))
    if counts is not None:
        digest.update(f":{counts[0]}:{counts[1]}:".encode("ascii"))
    digest.update(np.ascontiguousarray(q))
    return digest.hexdigest()


def snow_level_sample(sf, q, summit, prev_summit, zhi, *, reference=None) -> dict | None:
    """Collect evidence only for frames at risk of tripping the feet guard."""
    if prev_summit is None or (sf.mid_snowlevel_m is None and reference is None):
        return None
    snowed = _snowing(summit, prev_summit, q)
    count = int(snowed.sum())
    if count < SL_MIN_NODES:
        return None
    z = zhi[snowed]
    end = sf.snowlevel_m[snowed]
    end_gap = float(np.median(end - z))
    if end_gap <= SL_ABOVE_SUMMIT_MAX_M - encode.SL_STEP_M / 2 or not np.isfinite(end).all():
        return None
    # A broad region can get a little accumulated snow even when the NBM's
    # instantaneous snow level is high throughout. Check the units directly,
    # without making a second guess about precipitation type or timing.
    original = reference() if reference is not None else None
    if original is not None:
        direct = np.isfinite(original) & (q[3, ..., 2] == encode.FLAG_NBM)
        matched = int((direct & snowed).sum())
        # A small storm can cross the 1,000-node trigger partly in the fill
        # region. Require a strict majority of the snowing nodes AND at least
        # 1,000 independent comparisons over active precipitation. Rain cells
        # carry the same SNOWLVL field, but never count toward the majority.
        wet = int((direct & (q[3, ..., 1] > 0)).sum())
        if wet >= SL_MIN_NODES and matched > count / 2:
            # Compare every unblended NBM node, not just a regional median.
            # Encoded snow levels have 20 m resolution and saturate at 5100 m.
            src = original[direct]
            if not np.allclose(sf.snowlevel_m[direct], src, rtol=0, atol=0.01):
                raise ValidationError(["snow level differs from NOAA GRIB2 metres"])
            decoded = encode.sl_decode(q[3, ..., 0][direct])
            if not np.allclose(decoded, np.clip(src, 0, encode.SL_MAX_M), rtol=0, atol=encode.SL_STEP_M / 2 + 0.01):
                raise ValidationError(["encoded snow level differs from NOAA GRIB2 metres"])
            return {"nodes": count, "end_m": end_gap, "grib_nodes": matched, "grib_wet_nodes": wet,
                    "frame_sha256": _level_digest(q, iso(sf.valid), counts=(matched, wet))}
    if sf.mid_snowlevel_m is None:
        return None
    mid = sf.mid_snowlevel_m[snowed]
    # Do not turn missing/fill data into a low snow level or drop those nodes
    # from the denominator. Only an NBM majority can corroborate warming.
    supported = np.isfinite(mid) & (q[3, ..., 2][snowed] == encode.FLAG_NBM)
    n_supported = int(supported.sum())
    if n_supported < SL_MIN_NODES or n_supported <= count / 2:
        return None
    return {"nodes": count, "mid_m": float(np.median(np.where(supported, mid - z, np.inf))),
            "end_m": end_gap}


def _confirmed_level(step, prev_h, method, prev_aux, snowed, zhi, end_gap, q) -> bool:
    """Check the saved NOAA comparison, or a six-hour interval's earlier readings."""
    sample = step.get("sl_check")
    if method != "nbm_raw" or not isinstance(sample, dict) or sample.get("nodes") != int(snowed.sum()):
        return False
    mid, end = sample.get("mid_m"), sample.get("end_m")
    if type(end) not in (float, int) or not abs(end) <= encode.SL_MAX_M:
        return False
    # The pre-encoding end measurement must agree to half a PNG code.
    if abs(end_gap - end) > encode.SL_STEP_M / 2 + 1e-3:
        return False
    if "frame_sha256" in sample or "grib_nodes" in sample or "grib_wet_nodes" in sample:
        n = sample.get("grib_nodes")
        nbm = q[3, ..., 2] == encode.FLAG_NBM
        if (type(n) is not int or not sample["nodes"] / 2 < n <= int((snowed & nbm).sum())
                or not _iso_ok(step.get("valid_time"))):
            return False
        if "grib_wet_nodes" not in sample:
            # Older runs recorded only matches at snowing nodes.
            return n >= SL_MIN_NODES and sample.get("frame_sha256") == _level_digest(q, step["valid_time"])
        wet = sample["grib_wet_nodes"]
        other = int((nbm & ~snowed & (q[3, ..., 1] > 0)).sum())
        return (type(wet) is int and max(n, SL_MIN_NODES) <= wet <= n + other
                and sample.get("frame_sha256") == _level_digest(q, step["valid_time"], counts=(n, wet)))
    if (not isinstance(prev_h, int) or step.get("h") != prev_h + 6
            or type(mid) not in (float, int) or not abs(mid) <= encode.SL_MAX_M):
        return False
    valid = prev_aux[..., 2][snowed] == encode.FLAG_NBM
    if valid.sum() < SL_MIN_NODES:
        return False
    start = float(np.median(np.where(valid, encode.sl_decode(prev_aux[..., 0][snowed]) - zhi[snowed], np.inf)))
    # Require a rise through the midpoint and retain the 1.5 km guard on both
    # that reading and the time-weighted average of the two three-hour spans.
    return start < mid <= SL_ABOVE_SUMMIT_MAX_M < end_gap and (start + 2 * mid + end) / 4 <= SL_ABOVE_SUMMIT_MAX_M


def validate_run(run_dir: str | Path, *, replay: bool = False, expect_ids=None, limits: dict | None = None) -> dict:
    """Check a staged or published run folder against C2-C6 (and C9 for `replay=True`). Raises ValidationError listing every
    problem; returns {"steps_mb", "lifts_mb", "points_mb", "run_mb", "n_steps"} on success.

    Rejects: missing/unreadable index or files, wrong version/run/grid/levels/code, steps not sorted or not starting at 0 or
    valid_time != origin + h, PNG dims or mode wrong, A != 255, unknown flags, cumulative bytes decreasing at any node/level,
    snow level apparently in feet (median of decoded snow level - zhi above SL_ABOVE_SUMMIT_MAX_M where the summit level
    snowed without verified source metres or corroborating six-hour warming, or most precipitating land nodes at the 5100 m clamp), lift files missing
    or wrong shape/mode, ground wrong, points.json invalid (C6 rules incl. 24/72 h windows starting at/after origin and
    p10 <= p50 <= p90), credits not exactly the sources used (C4 short names), a size over the DESIGN 3.3 budget, and
    (replay) a missing or malformed replay.json/obs.json.
    """
    run_dir = Path(run_dir)
    lim = dict(LIMITS_MB, **(limits or {}))
    errs: list[str] = []
    ip = run_dir / "index.json"
    if not ip.is_file():
        raise ValidationError([f"{ip} missing"])
    try:
        idx = json.loads(ip.read_text())
    except ValueError as e:
        raise ValidationError([f"index.json unreadable: {e}"])
    _check_index_shape(idx, errs, replay)
    _check_fields(run_dir, idx, errs)
    steps = idx.get("steps") or []
    hours = [s.get("h") for s in steps]
    if not steps:
        errs.append("no steps")
    elif hours[0] != 0 or any(not isinstance(h, int) for h in hours) or any(b <= a for a, b in zip(hours, hours[1:])):
        errs.append(f"steps h must be integers, strictly increasing from 0: {hours[:6]}...")
    origin = parse_iso(idx["origin"]) if _iso_ok(idx.get("origin")) else None
    # geometry
    zlo = zhi = land = None
    lv = idx.get("levels") or {}
    gpath = (run_dir / str(lv.get("geometry", ""))).resolve()
    if not gpath.is_file():
        errs.append(f"geometry {lv.get('geometry')} not found")
    else:
        if gpath.name != f"geometry-{lv.get('dem_hash')}.png":
            errs.append("geometry file name does not carry levels.dem_hash")
        try:
            geom = encode.read_geometry_png(gpath)
            if not (geom[..., 3] == 255).all():
                errs.append("geometry alpha != 255")
            zlo, zhi, _ = encode.decode_geometry(geom)
            land = geom[..., 2] > 0
        except Exception as e:  # noqa: BLE001 - every problem is reported
            errs.append(f"geometry unreadable: {e}")
    lift = idx.get("lift")
    if lift is not None:
        want_e = dict(EXTENT.as_dict(), nx=SOLVE.nx, ny=SOLVE.ny)
        if {k: (lift.get("grid") or {}).get(k) for k in want_e} != want_e:
            errs.append("lift.grid != E")
        if not isinstance(lift.get("shown"), bool) or not (lift.get("sMaxMmH", 0) > 0):
            errs.append("lift.shown / lift.sMaxMmH malformed")
    sizes = {"steps": 0, "lifts": 0, "points": 0, "other": 0}
    prev = prev_aux = prev_h = None
    method = (idx.get("method") or {}).get("id")
    sl_bad = []
    clamp_bad = []
    for n, s in enumerate(steps):
        f = run_dir / str(s.get("file", ""))
        if origin is not None and isinstance(s.get("h"), int):
            if s.get("valid_time") != iso(origin + timedelta(hours=s["h"])):
                errs.append(f"step h {s.get('h')}: valid_time {s.get('valid_time')} != origin + h")
        if not isinstance(s.get("h"), int) or s.get("file") != f"step_{s['h']:03d}.png":
            errs.append(f"step file name {s.get('file')!r} != step_HHH.png")
        if not f.is_file():
            errs.append(f"step file {s.get('file')} missing")
            continue
        sizes["steps"] += f.stat().st_size
        try:
            rgba = encode.read_png(f)
        except Exception as e:  # noqa: BLE001
            errs.append(f"{f.name} unreadable: {e}")
            continue
        if rgba.shape != (*encode.STEP_PNG_SHAPE, 4) or rgba.dtype != np.uint8:
            errs.append(f"{f.name}: shape {rgba.shape} != {(*encode.STEP_PNG_SHAPE, 4)} RGBA8")
            continue
        if not (rgba[..., 3] == 255).all():
            errs.append(f"{f.name}: alpha != 255")
        q = encode.rgba_to_layers(rgba)
        flag = q[3, ..., 2]
        badf = ~np.isin(flag, encode.STEP_FLAGS)
        if badf.any():
            errs.append(f"{f.name}: unknown flags {np.unique(flag[badf])[:4].tolist()}")
        lev = encode.level_bytes(q)
        if prev is not None:
            dec = lev < prev
            if dec.any():
                errs.append(f"{f.name}: cumulative snow decreases at {int(dec.sum())} node-levels")
        if isinstance(s.get("max_in"), (int, float)):
            mx = float(encode.snow_decode(lev.max()))
            if abs(mx - float(s["max_in"])) > max(float(encode.snow_code_step(lev.max())), 0.05) + 1e-6:
                errs.append(f"{f.name}: max_in {s['max_in']} != decoded max {mx:.2f}")
        else:
            errs.append(f"step h {s.get('h')}: max_in missing")
        # snow level sanity (feet guard)
        prec = (q[3, ..., 1] > 0) & ((land if land is not None else True))
        if prec.sum() >= SL_MIN_NODES:
            frac = float((q[3, ..., 0][prec] == 255).mean())
            if frac > SL_CLAMP_FRAC_MAX:
                clamp_bad.append((s.get("h"), frac))
        if prev is not None and zhi is not None:
            snowed = _snowing(lev[LEVELS - 1], prev[LEVELS - 1], q)
            if snowed.sum() >= SL_MIN_NODES:
                d = float(np.median(encode.sl_decode(q[3, ..., 0][snowed]) - zhi[snowed]))
                if d > SL_ABOVE_SUMMIT_MAX_M and not _confirmed_level(s, prev_h, method, prev_aux, snowed, zhi, d, q):
                    sl_bad.append((s.get("h"), d))
        prev, prev_aux, prev_h = lev, q[3].copy(), s.get("h")
        if lift is not None:
            lf = run_dir / str(s.get("lift", ""))
            if not s.get("lift") or not lf.is_file():
                errs.append(f"step h {s.get('h')}: lift file missing")
            else:
                sizes["lifts"] += lf.stat().st_size
                try:
                    encode.read_lift_png(lf)
                except Exception as e:  # noqa: BLE001
                    errs.append(f"{lf.name}: {e}")
        elif s.get("lift"):
            errs.append(f"step h {s.get('h')}: lift file listed but index.lift is null")
    if sl_bad:
        errs.append(f"snow level looks like feet: median (SL - zhi) where the summit snowed {sl_bad[0][1]:.0f} m at h "
                    f"{sl_bad[0][0]} ({len(sl_bad)} steps)")
    if clamp_bad:
        errs.append(f"snow level at the 5100 m clamp on {clamp_bad[0][1]:.0%} of precipitating land nodes at h {clamp_bad[0][0]}")
    if steps and origin is not None and _iso_ok(idx.get("end")):
        if iso(origin + timedelta(hours=hours[-1])) != idx["end"]:
            errs.append("end != origin + last step h")
    # ground
    gr = idx.get("ground")
    if gr is not None:
        gf = run_dir / str(gr.get("file", ""))
        if not gf.is_file():
            errs.append("ground file missing")
        else:
            sizes["other"] += gf.stat().st_size
            try:
                rgba = encode.read_png(gf)
                if rgba.shape != (*encode.STEP_PNG_SHAPE, 4) or not (rgba[..., 3] == 255).all():
                    errs.append("ground.png shape or alpha wrong")
                else:
                    src = rgba[3 * NODES.ny:, :, 2]
                    if (~np.isin(src, encode.GROUND_FLAGS)).any():
                        errs.append("ground.png unknown source flags")
            except Exception as e:  # noqa: BLE001
                errs.append(f"ground.png unreadable: {e}")
        if not set(gr.get("sources") or []) <= {"SNODAS", "CaLDAS"} or not gr.get("sources"):
            errs.append(f"ground.sources {gr.get('sources')}")
    sizes["points"] = _check_points(run_dir, idx, hours, errs, expect_ids)
    # replay extras (C9)
    if replay:
        for name in ("replay.json", "obs.json"):
            p = run_dir / name
            if not p.is_file():
                errs.append(f"{name} missing")
                continue
            sizes["other"] += p.stat().st_size
            try:
                d = json.loads(p.read_text())
            except ValueError as e:
                errs.append(f"{name} unreadable: {e}")
                continue
            if d.get("version") != 1 or not EVENT_RE.fullmatch(str(d.get("event", ""))):
                errs.append(f"{name}: version/event malformed")
            if name == "replay.json":
                if d.get("now") != idx.get("origin") or d.get("obs") != "obs.json":
                    errs.append("replay.json now != index origin, or obs != 'obs.json'")
            elif d.get("units") != "cm" or not isinstance(d.get("stations"), list):
                errs.append("obs.json units/stations malformed")
    total = sum(f.stat().st_size for f in run_dir.iterdir() if f.is_file())
    out = {"steps_mb": _mb(sizes["steps"]), "lifts_mb": _mb(sizes["lifts"]), "points_mb": _mb(sizes["points"]),
           "run_mb": _mb(total), "n_steps": len(steps)}
    raw = {"steps": sizes["steps"], "lifts": sizes["lifts"], "points": sizes["points"], "run": total}
    # the step, lift and run budgets were measured on a 77-step run; a longer run gets the same room per step
    scale = max(1.0, len(steps) / BUDGET_STEPS)
    lim = {k: v * (1.0 if k == "points" else scale) for k, v in lim.items()}
    for k, key in (("steps", "steps_mb"), ("lifts", "lifts_mb"), ("points", "points_mb"), ("run", "run_mb")):
        if raw[k] > lim[k] * 1e6:          # bytes, not the rounded MB figure (a tiny limit must still bite)
            errs.append(f"{k} {raw[k] / 1e6:.4f} MB over the {lim[k]} MB budget")
    if errs:
        raise ValidationError(errs)
    return out


# ---------------------------------------------------------------- publish, prune, replay

def ensure_geometry(statics, root: str | Path | None = None) -> Path:
    """Copy the static geometry PNG into `root/static/` (content-addressed by dem_hash; written once)."""
    r = snow_root(root)
    dst = r / "static" / f"geometry-{statics.dem_hash}.png"
    if not dst.is_file():
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_name(dst.name + ".tmp")
        shutil.copyfile(statics.geometry_png, tmp)
        os.replace(tmp, dst)
    return dst


def publish_run(stage: str | Path, root: str | Path | None = None, *, keep: int = KEEP_RUNS, expect_ids=None,
                nbm_cycle: str | None = None, log=print) -> tuple[Path, dict]:
    """Validate the staged run, rename it into `runs/<run>` (one rename on one filesystem), validate again in place, then write
    `manifest.json` atomically and prune. Nothing is written to the manifest if either validation fails (the staged folder
    stays for inspection). Returns (published path, sizes)."""
    stage = Path(stage)
    r = snow_root(root)
    sizes = validate_run(stage, expect_ids=expect_ids)
    idx = json.loads((stage / "index.json").read_text())
    run = idx["run"]
    target = r / "runs" / run
    if target.exists():
        raise FileExistsError(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    os.rename(stage, target)
    try:
        sizes = validate_run(target, expect_ids=expect_ids)   # relative paths still resolve after the move
    except ValidationError:
        os.rename(target, stage)   # back to the stage: a run that fails in place is never left in runs/
        raise
    write_json_atomic(r / "manifest.json", {
        "version": 1, "revision": run, "index": f"runs/{run}/index.json",
        "generated_at": iso(datetime.now(timezone.utc)),
        "nbm_cycle": nbm_cycle or (idx.get("inputs") or {}).get("nbm", {}).get("cycle")})
    removed = prune(r, keep=keep)
    if removed:
        log(f"pruned {len(removed)} old snow runs: {', '.join(removed)}")
    return target, sizes


def prune(root: str | Path | None = None, keep: int = KEEP_RUNS) -> list[str]:
    """Remove superseded `runs/<RUN_RE>` folders beyond the newest `keep` (cycle, then publish time), never the served one.
    Only `runs/` is listed: `replay/`, `static/` and `.staging/` are never touched. Run folders are the program's own
    regenerable output (as in refresh_forecast.prune_runs)."""
    r = snow_root(root)
    rd = r / "runs"
    if not rd.is_dir():
        return []
    runs = sorted((p for p in rd.iterdir() if p.is_dir() and RUN_RE.fullmatch(p.name)),
                  key=lambda p: (p.name[:10], p.stat().st_mtime), reverse=True)
    active = served_run(r)
    removed = []
    for p in runs[keep:]:
        if active is not None and p.resolve() == active.resolve():
            continue
        if p.resolve().parent != rd.resolve():   # paranoia: never follow a link out of runs/
            continue
        shutil.rmtree(p)
        removed.append(p.name)
    return removed


def publish_replay(stage: str | Path, event_id: str, root: str | Path | None = None) -> tuple[Path, dict]:
    """Validate a staged replay (C9) and put it at `replay/<event_id>/` (an existing replay of that event is swapped out in one
    rename and moved to the user's Trash). Never touches `manifest.json` or `runs/`."""
    if not EVENT_RE.fullmatch(event_id):
        raise ValueError(f"replay id {event_id!r}")
    stage = Path(stage)
    r = snow_root(root)
    sizes = validate_run(stage, replay=True)
    target = r / "replay" / event_id
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        old = r / ".staging" / f"replay-{event_id}-old-{uuid.uuid4().hex[:6]}"
        old.parent.mkdir(parents=True, exist_ok=True)
        os.rename(target, old)
        os.rename(stage, target)
        _to_trash(old)
    else:
        os.rename(stage, target)
    return target, validate_run(target, replay=True)


def _to_trash(p: Path) -> None:
    dest = Path.home() / ".Trash" / f"snow-{p.name}-{datetime.now().strftime('%Y%m%d%H%M%S%f')}"
    try:
        shutil.move(str(p), str(dest))
    except OSError:
        shutil.rmtree(p, ignore_errors=True)


FAILED_KEEP = 1   # failed stages kept for inspection under .staging/failed-* (newest first) [I]


def discard_stage(stage: str | Path) -> Path | None:
    """A failed build's stage is never published: it is renamed to `.staging/failed-<name>` so the next person can see what
    validation refused (B4 change: the Trash is not writable for this account, so the old move-to-Trash fell back to deleting
    the evidence). Only the newest FAILED_KEEP failed stages are kept (program-owned, regenerable output)."""
    p = Path(stage)
    if not p.exists():
        return None
    if p.name.startswith("failed-"):
        return p
    dst = p.with_name(f"failed-{p.name}")
    if dst.exists():
        dst = p.with_name(f"failed-{p.name}-{uuid.uuid4().hex[:6]}")
    os.rename(p, dst)
    olds = sorted((q for q in p.parent.iterdir() if q.is_dir() and q.name.startswith("failed-") and q != dst),
                  key=lambda q: q.stat().st_mtime, reverse=True)
    for q in olds[max(FAILED_KEEP - 1, 0):]:
        if q.resolve().parent == p.parent.resolve():
            shutil.rmtree(q, ignore_errors=True)
    return dst


def write_status(root: str | Path | None = None, **fields) -> dict:
    """Merge `fields` into status.json (C5) and write it atomically."""
    r = snow_root(root)
    p = r / "status.json"
    try:
        cur = json.loads(p.read_text())
    except (OSError, ValueError):
        cur = {"version": 1, "state": "building", "checked_at": None, "last_success": None, "nbm_cycle": None,
               "gfs_cycle": None, "timings": {}, "sizes": {}, "seam_ratio_median": None, "error": None}
    cur.update(fields)
    cur["version"] = 1
    cur["checked_at"] = iso(datetime.now(timezone.utc))
    write_json_atomic(p, cur, indent=1)
    return cur


__all__ = ["RUN_RE", "KEEP_RUNS", "LIMITS_MB", "CREDIT_NAMES", "ValidationError", "snow_root", "new_run_id", "stage_dir",
           "write_json_atomic", "read_manifest", "served_run", "required_credits", "validate_run", "ensure_geometry",
           "publish_run", "prune", "publish_replay", "discard_stage", "write_status"]
