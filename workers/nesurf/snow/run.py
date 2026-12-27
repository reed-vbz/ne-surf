"""Snow engine CLI, watch loop, lock, status.json and provenance guard (DESIGN 3.1, 3.5, 3.6, 4.7; CONTRACTS C4, C5, C9, C15).

    cd W && /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.snow.run                 # one live build
    ... -m nesurf.snow.run --watch                                                              # loop (triggers A/B, O10)
    ... -m nesurf.snow.run --replay E09 [--lead L0] [--cycle 2026012412 --version blendv4.3] [--gfs-cycle ...]
    ... -m nesurf.snow.run --allow-unscored [--config start|<json file>|'{"mode": ...}']        # DEV ONLY
    ... -m nesurf.snow.run --fixture                                                            # public/snow-fixture from replay E09

What production serves (DESIGN 4.7): `method.json` (B5) if it passed AND its provenance checks out (the results file it names
exists and lists its `config_sha256`, and `report.md` next to it hashes to `report_sha256`); otherwise `nbm_raw`. A passed
method.json that fails the provenance check is refused (nbm_raw is served and status.json carries `method_refused`).
`--allow-unscored` runs the DESIGN 1.2 start values (or `--config`) and writes `"unscored": true` into index.json (dev only).

Live builds: origin = first whole UTC hour at/after the build start (`compose.run_origin`), output hours =
`compose.default_out_hours`; the bundle (`nbm.build_bundle`, opened with `nbm.open_bundle`) is rebuilt when the cached one was
built for another origin or GFS pairing (its percentile windows depend on the origin). Replays: origin = the NBM cycle.
Every build streams `compose.compose_run` step by step (O11) into step/lift PNGs, `points.json` (float path) and records
stage timings, sizes and the peak RSS in `status.json` (C5). The lock `W/.scratch/snow-refresh.lock` keeps one build at a time.
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import resource
import sys
import time
import traceback
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path

import numpy as np

from . import compose, config, encode, publish
from .bundle import iso, parse_iso, utc
from .grid import EXTENT, NODES, SOLVE

WORKERS = Path(__file__).resolve().parents[2]
SCRATCH = WORKERS / ".scratch"
LOCK_PATH = SCRATCH / "snow-refresh.lock"
WATCH_LOG = SCRATCH / "snow-watch.log"
STAGE1 = SCRATCH / "snow-stage1"                      # DESIGN "snow2/" (events.json, stations.json, obs extract)
EVENTS_PATH = STAGE1 / "events.json"
STATIONS_PATH = STAGE1 / "stations.json"
GHCN_EXTRACT = STAGE1 / "obs" / "ghcnd_domain_2025_26.csv"   # GHCN-D daily, domain, 2025-10-01..2026-04-30 [V header]
WATCH_POLL_S = 15 * 60                                 # [I] poll for trigger A/B every 15 min
LIVE_BUNDLES_KEEP = 2                                  # live (blendv5.0) bundle stores kept in the cache by --watch
LEAD_KEYS = {"L0": "L0_onset", "L24": "L24", "L48": "L48"}   # events.json cycles_12z keys [V]


def peak_rss_mb() -> float:
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(r / 1e6 if sys.platform == "darwin" else r / 1e3, 1)   # macOS bytes, Linux KiB


def _log_to(path: Path | None):
    def log(msg: str) -> None:
        line = f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ} {msg}"
        print(line, flush=True)
        if path is not None:
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                with open(path, "a") as f:
                    f.write(line + "\n")
            except OSError:
                pass
    return log


# ---------------------------------------------------------------- lock

class LockHeld(RuntimeError):
    pass


class BuildLock:
    """`fcntl.flock` on W/.scratch/snow-refresh.lock (released by the OS if the process dies)."""

    def __init__(self, path: Path = LOCK_PATH):
        self.path = Path(path)
        self.fh = None

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.fh = open(self.path, "a+")
        try:
            fcntl.flock(self.fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.fh.close()
            self.fh = None
            raise LockHeld(f"another snow build holds {self.path}")
        self.fh.seek(0)
        self.fh.truncate()
        self.fh.write(f"{os.getpid()} {iso(datetime.now(timezone.utc))}\n")
        self.fh.flush()
        return self

    def __exit__(self, *exc):
        if self.fh is not None:
            fcntl.flock(self.fh, fcntl.LOCK_UN)
            self.fh.close()
            self.fh = None
        return False


# ---------------------------------------------------------------- method + provenance (DESIGN 4.7)

class ProvenanceError(ValueError):
    pass


def _resolve_w(p: str) -> Path:
    """`W/...` paths of method.json -> absolute."""
    if p.startswith("W/"):
        return WORKERS / p[2:]
    q = Path(p)
    return q if q.is_absolute() else WORKERS / q


def sha256_file(p: Path) -> str:
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def check_provenance(m: config.Method) -> None:
    """Raise ProvenanceError unless the method's results file exists and lists its config_sha256 and the report hashes to
    report_sha256 (DESIGN 4.7: run.py refuses a method.json whose hash is not in a results file)."""
    raw = m.raw or {}
    res = raw.get("results")
    if not res:
        raise ProvenanceError("method.json names no results file")
    rp = _resolve_w(str(res))
    if not rp.is_file():
        raise ProvenanceError(f"results file {rp} missing")
    if m.config_sha256 not in rp.read_text():
        raise ProvenanceError(f"config_sha256 {m.config_sha256[:12]} not in {rp.name}")
    want = raw.get("report_sha256")
    rep = rp.parent / "report.md"
    if not want or not rep.is_file() or sha256_file(rep) != want:
        raise ProvenanceError("report.md missing or its sha256 != report_sha256")


def parse_config_arg(s: str) -> config.SnowConfig:
    """`start` (DESIGN 1.2 start values), a JSON object, or a JSON file holding one (partial dicts allowed)."""
    if s == "start":
        return config.START
    if s.strip().startswith("{"):
        return config.from_dict(json.loads(s))
    return config.from_dict(json.loads(Path(s).read_text()))


def resolve_method(nbm_version: str, allow_unscored: bool = False, config_arg: str | None = None,
                   method_path: Path | None = None) -> dict:
    """-> {"cfg", "index" (C4 method object), "lift_shown", "refused" (str | None), "method"}."""
    if config_arg and not allow_unscored:
        raise SystemExit("--config needs --allow-unscored (dev only): production serves method.json or nbm_raw")
    m = config.load_method(method_path)
    refused = None
    if allow_unscored and (config_arg or not m.passed):
        cfg = parse_config_arg(config_arg) if config_arg else config.START
        return {"cfg": cfg, "index": {"id": config.method_id(cfg), "config_sha256": config.config_sha256(cfg), "unscored": True},
                "lift_shown": True, "refused": None, "method": m}
    if m.passed:
        try:
            check_provenance(m)
            if nbm_version == "blendv5.1" and m.raw.get("nbm_version") != nbm_version:
                raise ProvenanceError("missing blendv5.1 out-of-sample validation")
        except ProvenanceError as e:
            refused = f"method.json refused: {e}"
            m = config.Method(config.SnowConfig(mode="nbm_raw"), config.config_sha256(config.SnowConfig(mode="nbm_raw")),
                              False, "refused", {})
    cfg = m.served_cfg(nbm_version) if m.passed else config.SnowConfig(mode="nbm_raw")
    idx = {"id": m.id_for(nbm_version) if m.passed else config.method_id(cfg), "config_sha256": config.config_sha256(cfg),
           "unscored": False}
    if m.source == "method.json":
        raw = m.raw
        idx["backtest"] = {"report_sha256": str(raw.get("report_sha256") or ""), "passed": bool(raw.get("passed")),
                           "skill_band_balanced": float((raw.get("skill") or {}).get("band_balanced") or 0.0)}
    gate = bool(((m.raw or {}).get("lift_gate") or {}).get("passed")) if m.passed else False
    return {"cfg": cfg, "index": idx, "lift_shown": gate, "refused": refused, "method": m}


# ---------------------------------------------------------------- bundles

def ensure_bundle(cycle: datetime | None, version: str | None, origin: datetime | None, gfs_cycle: datetime | None = None,
                  log=print, replay: bool = False):
    """Open (or build) the bundle for a cycle. Live builds rebuild a cached store built for another origin or GFS pairing.
    Returns (bundle, built_now: bool)."""
    from . import atmos, nbm
    from .bundle import bundle_dir, default_bundle_root
    t = time.time()
    if cycle is None:
        version = version or nbm.LIVE_VERSION
        # Only the most recent three six-hour cycles can still be usable live.
        cycle, _ = nbm.latest_complete(version, max_back_h=12, log=log)
        log(f"newest complete NBM {version} cycle {iso(cycle)} ({time.time() - t:.1f} s)")
    version = version or nbm.version_for(cycle)
    origin = utc(origin) if origin else utc(cycle)
    d = bundle_dir(default_bundle_root(), version, utc(cycle))
    if (d / "inputs.json").is_file() or (d / "bundle.json").is_file():
        b = nbm.open_bundle(d)
        same_origin = (b.meta or {}).get("origin") in (None, iso(origin)) if replay else (b.meta or {}).get("origin") == iso(origin)
        want_g = gfs_cycle
        if want_g is None and not replay:
            want_g = atmos.gfs_cycle_for(utc(cycle), atmos.forcing_valid_times(utc(cycle)))
        same_gfs = want_g is None or utc(b.run.gfs_cycle) == utc(want_g)
        if same_origin and same_gfs:
            log(f"bundle reused: {d}")
            return b, False
        log(f"bundle {d} was built for origin {(b.meta or {}).get('origin')} / GFS {iso(b.run.gfs_cycle)}: rebuilding for "
            f"{iso(origin)} / {iso(want_g) if want_g else 'auto'}")
        gfs_cycle = want_g
        b = nbm.build_bundle(nbm_cycle=utc(cycle), version=version, gfs_cycle=gfs_cycle, origin=origin, overwrite=True, log=log)
        return b, True
    b = nbm.build_bundle(nbm_cycle=utc(cycle), version=version, gfs_cycle=gfs_cycle, origin=origin, log=log)
    return b, True


def prune_live_bundles(keep: int = LIVE_BUNDLES_KEEP, log=print) -> list[str]:
    """--watch only: drop live (blendv5.0) bundle stores beyond the newest `keep` cycles (about 310 MB each; the loop would
    otherwise add about 1.2 GB a day). Regenerable cache of this program; replay/backtest stores (blendv4.3) are never touched."""
    import shutil
    from .bundle import default_bundle_root
    from .nbm import LIVE_VERSION
    root = default_bundle_root() / LIVE_VERSION
    if not root.is_dir():
        return []
    stores = sorted((p for p in root.iterdir() if p.is_dir() and re.fullmatch(r"\d{10}", p.name)), key=lambda p: p.name,
                    reverse=True)
    removed = []
    for p in stores[keep:]:
        if p.resolve().parent != root.resolve():
            continue
        shutil.rmtree(p)
        removed.append(p.name)
    if removed:
        log(f"pruned live bundle stores {removed}")
    return removed


INPUT_CACHES = ("nbm/blendv5.0", "nbm/blendv5.1", "gfs", "ecmwf")
INPUT_CACHE_KEEP = 4                                   # the served cycle, the next, and the percentile look-back (pct_back_h 18 h)


def prune_input_caches(keep: int = INPUT_CACHE_KEEP, log=print) -> list[str]:
    """--watch on a data host (NESURF_PRUNE_SNOW_CACHE=1): keep only the newest `keep` cycle folders of each per-cycle input
    cache. Each holds ~100-200 MB a cycle at four cycles a day, so a server disk fills in weeks. Off by default because on the
    Mac the same folders also hold the replay and backtest inputs (2025-26 winter cycles)."""
    import shutil
    from . import atmos
    removed = []
    for sub in INPUT_CACHES:
        root = atmos.cache_root() / sub
        if not root.is_dir():
            continue
        cycles = sorted((p for p in root.iterdir() if p.is_dir() and re.fullmatch(r"\d{10}", p.name)), key=lambda p: p.name, reverse=True)
        for p in cycles[keep:]:
            shutil.rmtree(p, ignore_errors=True)
            removed.append(f"{sub}/{p.name}")
    if removed:
        log(f"pruned input caches {removed}")
    return removed


# ---------------------------------------------------------------- replay extras (C9)

def load_event(event_id: str) -> dict:
    ev = json.loads(EVENTS_PATH.read_text())["events"]
    for e in ev:
        if e["id"] == event_id:
            return e
    raise KeyError(f"event {event_id} not in {EVENTS_PATH}")


def _iso_min(s: str) -> datetime:
    """events.json times '2026-01-24T12:00Z' -> datetime."""
    return datetime.strptime(s, "%Y-%m-%dT%H:%MZ").replace(tzinfo=timezone.utc)


def event_label(e: dict) -> str:
    """'Major nor'easter, 25-28 Jan 2026' from events.json `why` and `obs_days` [I wording]."""
    a = datetime.strptime(e["obs_days"][0], "%Y-%m-%d")
    b = datetime.strptime(e["obs_days"][-1], "%Y-%m-%d")
    what = str(e.get("why") or e["id"]).split(",")[0].strip()
    if a.month == b.month:
        span = f"{a.day}-{b.day} {b:%b %Y}" if a.day != b.day else f"{b.day} {b:%b %Y}"
    else:
        span = f"{a.day} {a:%b}-{b.day} {b:%b %Y}"
    return f"{what}, {span}"


def replay_doc(e: dict, lead: str, cycle: datetime, origin: datetime, canada_ground: bool = False) -> dict:
    w = e["forecast_window_utc"]
    notes = [] if canada_ground else ["Canadian snow on the ground is not available for winter 2025-26."]
    return {"version": 1, "event": e["id"], "lead": lead, "cycle": iso(cycle), "label": event_label(e), "now": iso(origin),
            "window_utc": [iso(_iso_min(w[0])), iso(_iso_min(w[1]))], "obs": "obs.json", "notes": notes}


def obs_doc(e: dict, extract: Path = GHCN_EXTRACT, stations_path: Path = STATIONS_PATH) -> dict:
    """C9 obs.json: storm totals (cm) of the stations in stations.json with a qflag-blank GHCN-D SNOW value on every obs day
    of the event (inclusive), inside the extent. GHCN-D SNOW is in mm [K, GHCN-D readme]."""
    import pandas as pd
    st = json.loads(Path(stations_path).read_text())
    meta = {}
    for key in ("stations", "high_elevation_supplementary_20_89days"):
        for s in st.get(key) or []:
            if isinstance(s, dict) and s.get("id"):
                meta.setdefault(s["id"], s)
    d0 = datetime.strptime(e["obs_days"][0], "%Y-%m-%d")
    d1 = datetime.strptime(e["obs_days"][-1], "%Y-%m-%d")
    days = [(d0 + timedelta(days=k)).strftime("%Y%m%d") for k in range((d1 - d0).days + 1)]
    want = set(int(x) for x in days)
    rows = []
    for chunk in pd.read_csv(extract, usecols=["id", "date", "element", "value", "qflag"], dtype={"id": str, "qflag": str},
                             chunksize=500_000):
        c = chunk[(chunk["element"] == "SNOW") & chunk["date"].isin(want) & chunk["id"].isin(meta.keys())]
        if len(c):
            rows.append(c)
    df = pd.concat(rows) if rows else pd.DataFrame(columns=["id", "date", "value", "qflag"])
    df = df[df["qflag"].isna() | (df["qflag"].astype(str).str.strip() == "")]
    out = []
    for sid, g in df.groupby("id"):
        if g["date"].nunique() != len(days):
            continue
        s = meta[sid]
        if not EXTENT.contains(float(s["lon"]), float(s["lat"])):
            continue
        tot = float(g.drop_duplicates("date")["value"].sum()) / 10.0
        out.append({"id": sid, "name": str(s.get("name", sid)).title() if str(s.get("name", "")).isupper() else s.get("name", sid),
                    "lon": round(float(s["lon"]), 4), "lat": round(float(s["lat"]), 4), "elev_m": float(s.get("elev_m") or 0.0),
                    "network": s.get("network"), "total_cm": round(tot, 1)})
    out.sort(key=lambda r: -r["total_cm"])
    return {"version": 1, "event": e["id"], "units": "cm", "days": [e["obs_days"][0], e["obs_days"][-1]],
            "source": "NOAA NCEI GHCN-Daily SNOW (qflag blank), complete over the obs days", "stations": out}


# ---------------------------------------------------------------- one build

def _fill_doc(bundle) -> dict:
    run = bundle.run
    info = (bundle.meta or {}).get("fill") or {}
    d = {"source": run.fill_source}
    if run.fill_cycle is not None and run.fill_source != "none":
        d["cycle"] = iso(run.fill_cycle)
    d["tail_from"] = info.get("tail_from")
    return d


def _gfs_via(bundle) -> str:
    g = (bundle.meta or {}).get("gfs") or {}
    via = str(g.get("via") or "")
    counts = g.get("counts") or {}
    if via in ("nomads", "s3"):
        return via
    return "s3" if counts.get("s3") else "nomads"   # C4 allows nomads | s3; mixed pulls report the fallback [I]


def build(*, root: Path | None = None, cycle: datetime | None = None, version: str | None = None,
          gfs_cycle: datetime | None = None, replay: str | None = None, lead: str = "L0", allow_unscored: bool = False,
          config_arg: str | None = None, catalogue: Path | None = None, method_path: Path | None = None,
          with_past: bool = True, served: Path | None = None, log=print) -> dict:
    """One build (live, or a replay when `replay` is an event id). Returns the final status fields."""
    from . import dem, nbm, snowpack
    from .mountains import load_catalogue
    from .products import PointsBuilder, past_is_current, write_past
    from . import synoptic

    t_all = time.time()
    r = publish.snow_root(root)
    tim: dict = {}
    started = datetime.now(timezone.utc)
    if replay:
        e = load_event(replay)
        if cycle is None:
            cycle = _iso_min(e["cycles_12z"][LEAD_KEYS[lead]])
        version = version or nbm.version_for(cycle)
        origin = utc(cycle)
    else:
        origin = compose.run_origin(started)
    if not replay:
        publish.write_status(r, state="building", error=None, building_since=iso(started))
    # bundle
    t = time.time()
    bundle, built = ensure_bundle(cycle, version, origin, gfs_cycle, log=log, replay=bool(replay))
    tim["bundle"] = round(time.time() - t, 1)
    bt = bundle.timings or {}
    tim["nbm"] = round(sum(float(bt.get(k, 0.0)) for k in ("discover", "nbm", "nbm_steps", "pct")), 1) if built else 0.0
    tim["gfs"] = float(bt.get("gfs", 0.0)) if built else 0.0
    tim["fill"] = float(bt.get("fill", 0.0)) if built else 0.0
    nbm_version = bundle.run.nbm_version
    meth = resolve_method(nbm_version, allow_unscored, config_arg, method_path)
    cfg = meth["cfg"]
    log(f"method {meth['index']['id']} (unscored {meth['index']['unscored']}){' ' + meth['refused'] if meth['refused'] else ''}")
    statics = dem.load_statics()
    mountains = load_catalogue(catalogue)
    run_id = publish.new_run_id(bundle.run.nbm_cycle)
    stage = publish.stage_dir(r, ("replay-" + replay + "-" if replay else "") + run_id)
    geom = publish.ensure_geometry(statics, r)
    pb = PointsBuilder(mountains, statics)
    steps_meta: list[dict] = []
    prev_summit = None
    seams: list[float] = []
    lift_any = False
    tim["encode"] = 0.0
    tim["points"] = 0.0
    t_c = time.time()
    last_diag: dict = {}
    pw = compose.pct_windows(bundle, origin)
    log(f"origin {iso(origin)}; pct windows {[(k, iso(a), iso(b)) for k, (a, b) in pw.items()]}")
    try:
        for sf in compose.compose_run(bundle, statics, cfg, origin=origin, lift=True, pct_windows=pw):
            te = time.perf_counter()
            h = int(sf.h)
            q = encode.write_step_png(stage / f"step_{h:03d}.png", sf, ocean_mask=statics.ocean_zero_N)
            st = {"h": h, "valid_time": iso(sf.valid), "file": f"step_{h:03d}.png"}
            if not replay:
                name = f"field_{h:03d}.bin"
                (stage / name).write_bytes(synoptic.summary_frame(sf, q, origin))
                st["field"] = name
                st["line"] = f"line_{h:03d}.bin"
                (stage / st["line"]).write_bytes(synoptic.transition_frame(sf, q, origin))
            if sf.lift_mm_h is not None:
                encode.write_lift_png(stage / f"lift_{h:03d}.png", sf.lift_mm_h, cfg.lift_smax_mm_h)
                st["lift"] = f"lift_{h:03d}.png"
                lift_any = True
            levels = encode.level_bytes(q)
            st["max_in"] = round(float(encode.snow_decode(levels.max())), 2)
            reference = None
            if cfg.mode == "nbm_raw":
                reference = partial(nbm.reference_level_m, bundle, sf.valid, cfg.feather_km)
            sample = publish.snow_level_sample(sf, q, levels[-1], prev_summit, statics.zhi_N, reference=reference)
            if sample is not None:
                st["sl_check"] = sample
                log(f"h {h} snow level above snowing summits (m): {sample}")
            prev_summit = levels[-1].copy()
            del levels
            steps_meta.append(st)
            tim["encode"] += time.perf_counter() - te
            tp = time.perf_counter()
            pb.add_step(sf, q)
            pb.add_percentiles(bundle, sf, statics, cfg)
            tim["points"] += time.perf_counter() - tp
            if sf.diag.get("seam_ratio") is not None:
                seams.append(float(sf.diag["seam_ratio"]))
            last_diag = sf.diag
            del sf, q  # keep the iterator from retaining a full previous map during the next step
        if lift_any and any("lift" not in s for s in steps_meta):
            raise RuntimeError("lift produced for some steps only")
        tim["compose"] = round(time.time() - t_c - tim["encode"] - tim["points"], 1)
        ts = last_diag.get("timing_s") or {}
        tim["lt"] = round(float(ts.get("lt", 0.0)), 1)
        tim["warp"] = round(float(ts.get("step", 0.0)), 1)   # per-step load (decompress + warp to E) + science, compose's "step"
        tim["encode"] = round(tim["encode"], 1)
        # ground (C2 O5)
        t = time.time()
        ground = None
        try:
            g = snowpack.now(day=(origin if replay else started), statics=statics, use_caldas=not replay, log=log)
        except Exception as ex:  # noqa: BLE001 - the ground layer is optional (index.ground = null)
            log(f"ground layer failed: {ex}")
            g = None
        if g is not None and g.sources:
            qg = encode.quantize_ground(g.depth_in, g.source, ocean_mask=statics.ocean_zero_N)
            encode.write_layers_png(stage / "ground.png", qg)
            ground = {"valid_time": iso(g.valid_time), "file": "ground.png", "sources": g.sources}
        tim["snowpack"] = round(time.time() - t, 1)
        # points.json
        t = time.time()
        pb.write(stage / "points.json", run_id, origin)
        tim["points"] = round(tim["points"] + time.time() - t, 1)
        idx = {
            "version": 1, "run": run_id, "origin": iso(origin),
            "end": iso(origin + timedelta(hours=steps_meta[-1]["h"])), "built_at": iso(datetime.now(timezone.utc)),
            "source": f"NOAA NBM v{nbm_version.replace('blendv', '')}"
                      + (", adjusted by ne-surf for terrain" if compose.terrain_adjusted(cfg) else ""),
            "inputs": {"nbm": {"version": nbm_version, "cycle": iso(bundle.run.nbm_cycle),
                               "hourly_end": (bundle.meta or {}).get("snow_hourly_end"),
                               "percentiles": (bundle.meta or {}).get("pct_windows", {})},
                       "gfs": {"cycle": iso(bundle.run.gfs_cycle), "via": _gfs_via(bundle)},
                       "fill": _fill_doc(bundle),
                       "ground": {"snodas": g.meta.get("snodas") if g else None, "caldas": g.meta.get("caldas") if g else None}},
            "method": meth["index"],
            "grid": dict(EXTENT.as_dict(), nx=NODES.nx, ny=NODES.ny),
            "levels": {"kind": "per-node", "n": 9, "geometry": f"../../static/{geom.name}", "dem_hash": statics.dem_hash,
                       "zUnitM": 10},
            "code": dict(encode.CODE),
            "lift": ({"grid": dict(EXTENT.as_dict(), nx=SOLVE.nx, ny=SOLVE.ny), "sMaxMmH": cfg.lift_smax_mm_h,
                      "shown": bool(meth["lift_shown"])} if lift_any else None),
            "steps": steps_meta,
            "ground": ground,
            "points": "points.json",
        }
        if not replay and cycle is None:
            # Any optional layer can be missing without discarding freshly
            # built snow. Never copy a track or a frame from another cycle.
            try:
                met = synoptic.build(stage, bundle.run.gfs_cycle, origin, log)
                if met:
                    idx["atmosphere"] = met
            except Exception as exc:
                log(f"Optional storm charts unavailable: {type(exc).__name__}: {str(exc)[:160]}")
        idx["credits"] = publish.required_credits(idx)
        publish.write_json_atomic(stage / "index.json", idx, indent=1)
        expect = [m["id"] for m in mountains]
        t = time.time()
        if replay:
            e = load_event(replay)
            publish.write_json_atomic(stage / "replay.json", replay_doc(e, lead, utc(bundle.run.nbm_cycle), origin), indent=1)
            publish.write_json_atomic(stage / "obs.json", obs_doc(e))
            target, sizes = publish.publish_replay(stage, replay, r)
        else:
            if cycle is None or served is not None:
                publish.check_live_cycle(bundle.run.nbm_cycle, served or r, datetime.now(timezone.utc))
            target, sizes = publish.publish_run(stage, r, expect_ids=expect, log=log)
        tim["publish"] = round(time.time() - t, 1)
    except BaseException:
        publish.discard_stage(stage)
        raise
    past = None
    if with_past and not replay and not past_is_current(r, mountains):
        try:
            past = write_past(mountains, r, log=log)
        except Exception as ex:  # noqa: BLE001 - pages keep yesterday's file
            past = {"error": str(ex)[:200]}
            log(f"past/ failed: {ex}")
        tim["past"] = (past or {}).get("seconds", 0.0)
    tim["total"] = round(time.time() - t_all, 1)
    out = {"state": "ok", "last_success": iso(datetime.now(timezone.utc)), "nbm_cycle": iso(bundle.run.nbm_cycle),
           "gfs_cycle": iso(bundle.run.gfs_cycle), "timings": tim, "sizes": {k: v for k, v in sizes.items() if k != "n_steps"},
           "seam_ratio_median": round(float(np.median(seams)), 3) if seams else None, "error": None,
           "run": run_id, "path": str(target), "origin": iso(origin), "n_steps": len(steps_meta), "method": meth["index"]["id"],
           "method_refused": meth["refused"], "peak_rss_mb": peak_rss_mb(), "bundle_built": built,
           "nbm_reads": (bundle.meta or {}).get("nbm_reads") if built else None,
           "points_check": {k: (round(v, 3) if isinstance(v, float) else v) for k, v in pb.stats.items()},
           "catalogue": len(mountains), "past": past}
    if replay:
        out["replay"] = replay
    else:
        publish.write_status(r, **out)
    log(f"{'replay ' + replay if replay else 'run'} {run_id} published: {out['n_steps']} steps, {out['sizes']}, "
        f"{tim['total']} s, peak RSS {out['peak_rss_mb']} MB")
    return out


# ---------------------------------------------------------------- watch loop (O10)

def served_inputs(root: Path | None = None) -> tuple[str | None, str | None]:
    run = publish.served_run(root)
    if run is None:
        return None, None
    try:
        idx = json.loads((run / "index.json").read_text())
        return idx["inputs"]["nbm"]["cycle"], idx["inputs"]["gfs"]["cycle"]
    except (OSError, ValueError, KeyError):
        return None, None


def needs_build(root: Path | None = None, log=print) -> tuple[bool, str]:
    """Trigger A: a newer complete NBM cycle than the served run's; trigger B: a newer GFS pairing for it."""
    from . import atmos, nbm
    c, _ = nbm.latest_complete(max_back_h=12, log=None)
    g = atmos.gfs_cycle_for(c, atmos.forcing_valid_times(c))
    s_nbm, s_gfs = served_inputs(root)
    if s_nbm is None:
        return True, "no served run"
    if parse_iso(s_nbm) < c:
        return True, f"trigger A: NBM {iso(c)} > served {s_nbm}"
    if parse_iso(s_nbm) == c and s_gfs and parse_iso(s_gfs) < g:
        return True, f"trigger B: GFS {iso(g)} > served {s_gfs}"
    return False, f"served NBM {s_nbm} / GFS {s_gfs} current"


def watch(args, log) -> int:
    log("snow watch loop started")
    while True:
        try:
            go, why = needs_build(args.root, log)
            log(why)
            if go:
                with BuildLock():
                    build(root=args.root, allow_unscored=args.allow_unscored, config_arg=args.config, log=log)
                    prune_live_bundles(log=log)
                    if os.environ.get("NESURF_PRUNE_SNOW_CACHE") == "1":
                        prune_input_caches(log=log)
        except LockHeld as e:
            log(str(e))
        except KeyboardInterrupt:
            return 0
        except Exception as e:  # noqa: BLE001 - the loop survives a failed build; status.json says why
            log(f"build failed: {e}\n{traceback.format_exc(limit=3)}")
            try:
                publish.write_status(args.root, state="error", error=str(e)[:200])
            except Exception:  # noqa: BLE001
                pass
        time.sleep(WATCH_POLL_S)


FIXTURE_HOURS = [0, 6, 12, 24, 36, 48]                 # CONTRACTS C13


def write_fixture(replay_dir: Path | None = None, out_dir: Path | None = None, hours: list[int] | None = None, log=print) -> dict:
    """public/snow-fixture/ from replay E09 via B1's `fixture.client_fixture` (C13), then two B4 fixes and a validation.

    `client_fixture` copies the replay's `end` unchanged (e.g. h264) while keeping only steps to h48; `validate_run` requires
    `end = origin + last step h`, so the fixture's `end` is rewritten here (deviation recorded in docs/snow-engine.md)."""
    from . import fixture
    app = WORKERS.parent
    replay_dir = Path(replay_dir or app / "public" / "cache" / "snow" / "replay" / "E09")
    out_dir = Path(out_dir or app / "public" / "snow-fixture")
    out = fixture.client_fixture(replay_dir, out_dir, list(hours or FIXTURE_HOURS))
    p = out / "index.json"
    idx = json.loads(p.read_text())
    end = iso(parse_iso(idx["origin"]) + timedelta(hours=int(idx["steps"][-1]["h"])))
    if idx.get("end") != end:
        log(f"fixture: end {idx.get('end')} -> {end} (= origin + last h)")
        idx["end"] = end
        p.write_text(json.dumps(idx, indent=1))
    rep = publish.validate_run(out)
    log(f"fixture: wrote {out} ({rep['n_steps']} steps, {rep['run_mb']} MB), validated")
    return rep


def _cycle_arg(s: str | None) -> datetime | None:
    if not s:
        return None
    return datetime.strptime(s, "%Y%m%d%H").replace(tzinfo=timezone.utc)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="ne-surf snow engine (DESIGN 3; CONTRACTS C4-C9)")
    ap.add_argument("--watch", action="store_true", help="loop: build on a newer NBM cycle (A) or GFS pairing (B)")
    ap.add_argument("--replay", metavar="EVENT", help="replay an event of events.json into public/cache/snow/replay/<EVENT>/")
    ap.add_argument("--lead", default="L0", choices=sorted(LEAD_KEYS), help="replay lead (cycle from events.json)")
    ap.add_argument("--cycle", help="NBM cycle YYYYMMDDHH (replay; live default = newest complete)")
    ap.add_argument("--version", help="NBM version, e.g. blendv4.3 (default from the cycle date)")
    ap.add_argument("--gfs-cycle", help="GFS cycle YYYYMMDDHH (default: the production pairing)")
    ap.add_argument("--allow-unscored", action="store_true", help="DEV ONLY: run the start values / --config, unscored")
    ap.add_argument("--config", help="DEV ONLY (with --allow-unscored): 'start', a JSON object or a JSON file")
    ap.add_argument("--root", type=Path, default=None, help="published snow root (default public/cache/snow)")
    ap.add_argument("--catalogue", type=Path, default=None, help="mountains.json (default public/data/mountains.json)")
    ap.add_argument("--no-past", action="store_true", help="skip the daily past/<id>.json rebuild")
    ap.add_argument("--served", type=Path, help="previously published snow directory on a separate runner")
    ap.add_argument("--past-only", action="store_true", help="update optional history independently of the forecast")
    ap.add_argument("--fixture", action="store_true", help="write public/snow-fixture/ from replay E09 (C13) and exit")
    a = ap.parse_args(argv)
    log = _log_to(WATCH_LOG if a.watch else None)
    if a.fixture:
        write_fixture(log=log)
        return 0
    if a.watch:
        return watch(a, log)
    if a.past_only:
        from .mountains import load_catalogue
        from .products import past_is_current, write_past
        mountains = load_catalogue(a.catalogue)
        if not past_is_current(a.served or publish.snow_root(a.root), mountains):
            log(f"Past snow: {write_past(mountains, publish.snow_root(a.root), log=log)}")
        else:
            log("Past snow already current")
        return 0
    try:
        with BuildLock():
            build(root=a.root, cycle=_cycle_arg(a.cycle), version=a.version, gfs_cycle=_cycle_arg(a.gfs_cycle), replay=a.replay,
                  lead=a.lead, allow_unscored=a.allow_unscored, config_arg=a.config, catalogue=a.catalogue,
                  with_past=not a.no_past, served=a.served, log=log)
    except LockHeld as e:
        log(str(e))
        return 2
    except Exception as e:
        if not a.replay:
            publish.write_status(a.root, state="error", error=str(e)[:200])
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
