"""Backtest harness on the shipped code path (DESIGN 4, 4.4; CONTRACTS C10-C12). Owned by B5.

What it calls (the production function objects, never re-implemented; `PRODUCTION` below, identity-checked against `run.py` by
`tests/test_snow_backtest.py` with call-count spies):
  nbm.build_bundle / nbm.open_bundle   inputs (same NBM/GFS/ECMWF fetchers and raw caches as live builds and replays)
  compose.compose_run                  the per-step science (`windows=compose.windows_covering(stations)`)
  compose.window_percentiles           e1 percentiles (the function products.py calls)
  sample.points                        station values, float path (primary) and paint path (`encode.quantize_step` bytes)

Two deliberate, documented departures from a live build (both verified to leave station values unchanged, see the pilot log):
1. **Horizon-truncated bundles.** A full bundle holds 108 steps and 77 GFS leads (318 MB on disk, ~55 MB of GFS downloads per
   lead); 42 event-cycles of full bundles would be ~19 GB of downloads beyond what any score needs. `build_cycle_bundle` calls
   `nbm.build_bundle` UNCHANGED while `nbm.plan_steps` and `atmos.forcing_valid_times` are wrapped to stop at the cycle's horizon
   H (the latest window end of the cycle's (event, lead) uses, at least 72 h for the e1 windows). The steps it writes are the
   first steps of the full schedule, built by the same functions (test: `HorizonPatchTest`).
   Bundles are written into reusable slot folders (`slots/<name>/`, files overwritten in place): the disk had ~12 GB free and
   moving files to the Trash does not free space. The raw caches (`W/.scratch/snow/cache/{nbm,gfs,ecmwf}`) are shared with live
   builds and replays.
2. **Origin = window start** (the C12 `origin` keyword, the same mechanism a live build uses when its origin is not the cycle
   time): storm total = cumulative snow since origin at the window end. Steps before the window start are not composed (they
   change nothing inside the window: every per-step quantity depends only on the step inputs and the forcing). For L0 the
   origin is the cycle time, exactly the replay convention.

Run order (DESIGN 4.8): ndfd check -> pilot E09 -> full cache -> all families -> QC/scoring/hold-outs/bar -> gates -> outputs.

CLI (`cd W && python -m nesurf.snow.backtest <cmd>`):
  inputs                 copy events.json, stations.json, backtest-protocol.md into inputs/ with sha256 (idempotent)
  prereg                 write the pre-registration hashes (refuses to overwrite; must precede the first scoring run)
  plan                   unique cycles, horizons and (event, lead) uses
  prefetch               build every cycle's bundle once (fills the raw caches); resumable, logs to logs/prefetch.jsonl
  predict                compose + sample candidate configs per cycle into preds/; resumable at (cycle, config);
                         --phase A (a, b, f1, p0, L, clim) first, then --phase B --taus <L in-fold winners> (L+X families)
  extras                 per cycle: direct (honesty run a), pct (e1 percentiles), lift (lift-gate inputs) of one config
  status                 prefetch / prediction coverage
  clim                   build the PRISM climatology C on E (family clim)
  (scoring, hold-outs, bar, gates and the outputs: `backtest_score`)
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import re
import shutil
import sys
import time
import traceback
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Iterable, Sequence

import numpy as np

from . import atmos, compose, encode, nbm, sample
from . import config as C
from .bundle import parse_iso, utc

# ---------------------------------------------------------------- paths


def _scratch() -> Path:
    from ..common import SCRATCH_DIR
    return SCRATCH_DIR


BT_ROOT = _scratch() / "snow-backtest"
INPUTS = BT_ROOT / "inputs"
SLOTS = BT_ROOT / "slots"
PREDS = BT_ROOT / "preds"
RESULTS = BT_ROOT / "results"
LOGS = BT_ROOT / "logs"
STAGE1 = _scratch() / "snow-stage1"           # DESIGN "snow2/..." = this folder
DESIGN_MD = Path(__file__).resolve().parents[3] / "docs" / "snow-design.md"
INPUT_FILES = ("events.json", "stations.json", "backtest-protocol.md")
GHCND_CSV = STAGE1 / "obs" / "ghcnd_domain_2025_26.csv"   # filtered GHCN-D extract (protocol 2: 1.47 M rows) [V]

LEADS = ("L0", "L24", "L48")
LEAD_KEYS = {"L0": "L0_onset", "L24": "L24", "L48": "L48"}   # events.json cycles_12z keys [V]
MIN_HORIZON_H = 24          # bundles end at the latest window end of the cycle's uses (the e1 72 h window is scored only
#                             where it fits inside the event window; attempt 4 decision, saves ~40 GFS leads)

# The production function objects (DESIGN 4.4). The harness only ever calls these names through this table, so the
# identity test can compare them with run.py's and spy on the calls.
PRODUCTION: dict[str, Callable] = {
    "build_bundle": nbm.build_bundle,
    "open_bundle": nbm.open_bundle,
    "compose_run": compose.compose_run,
    "window_percentiles": compose.window_percentiles,
    "windows_covering": compose.windows_covering,
    "points": sample.points,
    "quantize_step": encode.quantize_step,
}


def prod(name: str) -> Callable:
    """Look up a production function at call time (module attribute), so a call-count spy installed on the module is seen."""
    mod = {"build_bundle": nbm, "open_bundle": nbm, "compose_run": compose, "window_percentiles": compose,
           "windows_covering": compose, "points": sample, "quantize_step": encode}[name]
    return getattr(mod, name)


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_text(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def iso(t: datetime) -> str:
    return utc(t).strftime("%Y-%m-%dT%H:%M:%SZ")


def ckey(t: datetime) -> str:
    return utc(t).strftime("%Y%m%d%H")


def _log(msg: str, path: Path | None = None) -> None:
    line = f"{datetime.now().strftime('%H:%M:%S')} {msg}"
    print(line, flush=True)
    if path is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a") as f:
            f.write(line + "\n")


def append_jsonl(path: Path, rec: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a") as f:
        f.write(json.dumps(rec, default=str) + "\n")


# ---------------------------------------------------------------- inputs and pre-registration (DESIGN 4.5, 6.1)

def copy_inputs(src: Path = STAGE1, dst: Path = INPUTS) -> dict:
    """Copy the protocol inputs into the backtest folder with their sha256 (idempotent: an existing copy must match)."""
    dst.mkdir(parents=True, exist_ok=True)
    man = {}
    for name in INPUT_FILES:
        s, d = src / name, dst / name
        hs = sha256_file(s)
        if d.exists():
            if sha256_file(d) != hs:
                raise RuntimeError(f"{d} differs from {s}: inputs changed after the copy")
        else:
            shutil.copy2(s, d)
        man[name] = {"sha256": hs, "source": str(s), "bytes": s.stat().st_size}
    (dst / "inputs-sha256.json").write_text(json.dumps(man, indent=1))
    return man


def design_section4(text: str) -> str:
    """The exact text of DESIGN section 4 (from '## 4.' up to, not including, '## 5.')."""
    m = re.search(r"^## 4\. .*?(?=^## 5\. )", text, flags=re.S | re.M)
    if not m:
        raise ValueError("DESIGN section 4 not found")
    return m.group(0)


def prereg(path: Path | None = None, design: Path = DESIGN_MD, protocol: Path | None = None) -> dict:
    """Write the pre-registration record (sha256 of backtest-protocol.md and of DESIGN section 4) BEFORE the first scoring run
    (DESIGN 4.5). Refuses to overwrite an existing record; returns it."""
    path = path or (BT_ROOT / "prereg.json")
    if path.exists():
        return json.loads(path.read_text())
    protocol = protocol or (INPUTS / "backtest-protocol.md")
    sec4 = design_section4(design.read_text())
    rec = {"written_at": iso(datetime.now(timezone.utc)), "protocol_sha256": sha256_file(protocol),
           "design_s4_sha256": sha256_text(sec4), "design_path": str(design), "protocol_path": str(protocol),
           "design_s4_chars": len(sec4),
           "note": "metrics and bars of backtest-protocol.md 5 and DESIGN 4.5/4.6 are fixed from here on"}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(rec, indent=1))
    _log(f"PRE-REGISTRATION protocol {rec['protocol_sha256']} design-s4 {rec['design_s4_sha256']}", LOGS / "run.log")
    return rec


# ---------------------------------------------------------------- events, cycles, horizons (DESIGN 4.1)

@dataclass(frozen=True)
class Event:
    id: str
    obs_days: tuple                  # (first, last) obs day, ISO dates, inclusive
    start: datetime                  # forecast window start (12Z the day before the first obs day)
    end: datetime
    hours: int
    cycles: dict                     # "L0" | "L24" | "L48" -> datetime
    regions: tuple

    def days(self) -> list[str]:
        d0 = datetime.fromisoformat(self.obs_days[0])
        d1 = datetime.fromisoformat(self.obs_days[1])
        return [(d0 + timedelta(days=k)).strftime("%Y-%m-%d") for k in range((d1 - d0).days + 1)]


def _pt(s: str) -> datetime:
    return parse_iso(s.replace("Z", ":00Z") if re.fullmatch(r".*T\d\d:\d\dZ", s) else s)


def load_events(path: Path | None = None) -> list[Event]:
    path = path or (INPUTS / "events.json")
    if not path.exists():
        path = STAGE1 / "events.json"
    raw = json.loads(path.read_text())["events"]
    out = []
    for e in raw:
        s, t = (_pt(x) for x in e["forecast_window_utc"])
        cyc = {k: _pt(e["cycles_12z"][v]) for k, v in LEAD_KEYS.items()}
        ev = Event(e["id"], tuple(e["obs_days"]), s, t, int(e["window_hours"]), cyc, tuple(e.get("regions", ())))
        if int(round((t - s).total_seconds() / 3600)) != ev.hours:
            raise ValueError(f"{ev.id}: window hours mismatch")
        if len(ev.days()) * 24 != ev.hours:
            raise ValueError(f"{ev.id}: obs days {ev.obs_days} do not tile the {ev.hours} h window")
        out.append(ev)
    return out


@dataclass(frozen=True)
class Use:
    """One scored (event, lead): the window [start, end] as hours since the cycle."""
    event: str
    lead: str
    cycle: datetime
    start: datetime
    end: datetime

    @property
    def h_start(self) -> int:
        return int(round((self.start - self.cycle).total_seconds() / 3600))

    @property
    def h_end(self) -> int:
        return int(round((self.end - self.cycle).total_seconds() / 3600))

    @property
    def hours(self) -> int:
        return self.h_end - self.h_start

    @property
    def key(self) -> str:
        return f"{self.event}-{self.lead}"


def uses(events: Sequence[Event] | None = None) -> list[Use]:
    events = events if events is not None else load_events()
    return [Use(e.id, L, e.cycles[L], e.start, e.end) for e in events for L in LEADS]


def cycle_plan(events: Sequence[Event] | None = None) -> dict[datetime, dict]:
    """Unique NBM cycles -> {"horizon": H, "origin_h": O, "min_forcing": F, "uses": [Use]}. H = max(window end over the
    cycle's uses) on the step schedule; O = the earliest window start (the bundle origin, which sets the C6 percentile
    windows: the 24 h window is then obs day 1 of the event at every lead); F = max(0, O - 6 h) (first forcing lead needed)."""
    out: dict[datetime, dict] = {}
    for u in uses(events):
        d = out.setdefault(u.cycle, {"uses": [], "horizon": MIN_HORIZON_H})
        d["uses"].append(u)
        d["horizon"] = max(d["horizon"], u.h_end)
        d["origin_h"] = min(d.get("origin_h", 10 ** 6), u.h_start)
        d["min_forcing"] = min(d.get("min_forcing", 10 ** 6), max(0, u.h_start - 6))
    from .bundle import internal_step_ends
    ends = set(internal_step_ends(264))
    for c, d in out.items():
        if d["horizon"] not in ends:
            raise ValueError(f"{ckey(c)}: horizon f{d['horizon']} is not an internal step end")
    return dict(sorted(out.items()))


# ---------------------------------------------------------------- horizon-truncated bundles

@contextlib.contextmanager
def horizon(max_lead_h: int, min_forcing_lead_h: int = 0):
    """Within the block, `nbm.plan_steps` and `atmos.forcing_valid_times` stop at `max_lead_h` (module attributes; one build
    per process at a time), and forcing times before `min_forcing_lead_h` are left out. Everything else in `nbm.build_bundle`
    runs unchanged.

    Forcing before a cycle's earliest window start minus 6 h is never touched by `compose_run` with origin = window start
    (it brackets only the steps from the one ending at the origin), so L24/L48-only cycles skip ~20% of the GFS downloads
    (the link measured ~2-3 MB/s on 2026-10-02 against ~55 MB per GFS lead)."""
    orig_plan, orig_vt = nbm.plan_steps, atmos.forcing_valid_times

    def plan_steps(lst, max_lead=nbm.MAX_LEAD_H, cycle=None, with_snowamt=True):
        return orig_plan(lst, min(int(max_lead), int(max_lead_h)), cycle=cycle, with_snowamt=with_snowamt)

    def forcing_valid_times(nbm_cycle, max_lead_h_=264):
        vt = orig_vt(nbm_cycle, min(int(max_lead_h_), int(max_lead_h)))
        t_min = utc(nbm_cycle) + timedelta(hours=int(min_forcing_lead_h))
        return [t for t in vt if t >= t_min]

    nbm.plan_steps, atmos.forcing_valid_times = plan_steps, forcing_valid_times
    try:
        yield
    finally:
        nbm.plan_steps, atmos.forcing_valid_times = orig_plan, orig_vt


def slot_dir(name: str) -> Path:
    return SLOTS / name


def build_cycle_bundle(cycle: datetime, horizon_h: int, slot: str, pairing: str = "production", fill_source: str = "ecmwf",
                       log=print, min_forcing_lead_h: int = 0, origin_h: int = 0):
    """Bundle of one archived cycle to `horizon_h`, written into slot folder `slot` (files overwritten in place; the previous
    bundle's inputs.json is renamed inputs.prev.json so build_bundle does not reuse it). `origin_h` = bundle origin in hours
    after the cycle (sets the C6 percentile windows). Returns the opened InputBundle."""
    c = utc(cycle)
    root = slot_dir(slot)
    root.mkdir(parents=True, exist_ok=True)
    cur = root / "inputs.json"
    if cur.exists():
        doc = json.loads(cur.read_text())
        m = doc.get("meta", {})
        same = (doc.get("run", {}).get("nbm_cycle") == iso(c) and m.get("bt_horizon_h") == horizon_h
                and m.get("bt_min_forcing_lead_h", 0) == min_forcing_lead_h and m.get("bt_origin_h", 0) == origin_h
                and m.get("bt_pairing") == pairing and doc.get("run", {}).get("fill_source") == fill_source)
        if same:
            return prod("open_bundle")(root)
        os.replace(cur, root / "inputs.prev.json")
    gfs_cycle = None
    if pairing == "same":
        gfs_cycle = c.replace(hour=(c.hour // 6) * 6)
    elif pairing != "production":
        raise ValueError(pairing)
    with horizon(horizon_h, min_forcing_lead_h):
        b = prod("build_bundle")(nbm_cycle=c, version=nbm.version_for(c), gfs_cycle=gfs_cycle, fill_source=fill_source,
                                 origin=c + timedelta(hours=int(origin_h)), root=root, overwrite=False, log=log)
    # stamp the horizon/pairing into inputs.json meta (provenance of the slot)
    doc = json.loads(cur.read_text())
    doc.setdefault("meta", {}).update({"bt_horizon_h": int(horizon_h), "bt_pairing": pairing,
                                       "bt_min_forcing_lead_h": int(min_forcing_lead_h), "bt_origin_h": int(origin_h)})
    tmp = root / "inputs.json.tmp"
    tmp.write_text(json.dumps(doc, indent=1))
    os.replace(tmp, cur)
    last = utc(b.steps[-1].t1)
    if int(round((last - c).total_seconds() / 3600)) != horizon_h:
        raise RuntimeError(f"{ckey(c)}: bundle ends at {iso(last)}, wanted f{horizon_h}")
    return prod("open_bundle")(root)


def bundle_record(cycle: datetime, slot: str) -> dict:
    doc = json.loads((slot_dir(slot) / "inputs.json").read_text())
    return {"cycle": iso(cycle), "run": doc.get("run"), "timings": doc.get("timings"),
            "meta": {k: doc.get("meta", {}).get(k) for k in ("nbm_reads", "nbm_reads_total", "gfs", "fill", "peak_rss_mb",
                                                              "steps", "forcing_times", "bt_horizon_h", "bt_pairing",
                                                              "pct_windows")},
            "pct": doc.get("pct")}


def _retry(fn, tries: int = 6, pause_s: float = 20.0, what: str = "", log=print):
    """Call fn() until it succeeds (network throttling: ECMWF S3 answers 503 Slow Down under load [V prefetch log])."""
    for k in range(tries):
        try:
            return fn()
        except Exception as ex:  # noqa: BLE001
            if k == tries - 1:
                raise
            log(f"retry {what} ({type(ex).__name__}: {str(ex)[:120]}) in {pause_s * (k + 1):.0f} s")
            time.sleep(pause_s * (k + 1))


def warm_ecmwf(cycle: datetime, horizon_h: int, log=print) -> dict:
    """Fetch (into the shared raw cache, through the production `atmos.fetch_ecmwf_step`) every IFS step the ECMWF fill of
    this cycle's bundle will read, serially and with retries, so `build_bundle`'s 4-thread fill finds them cached. The step
    selection mirrors `canada.fill_inputs` (fill cycle from `canada.ecmwf_fill_cycle`; steps from the one at or before the
    cycle to the first one at or after the bundle end). A wrong guess here costs nothing: build_bundle fetches what is
    missing itself. Returns {"fill_cycle", "steps", "fetched", "seconds"}."""
    from . import canada
    t0 = time.time()
    c = utc(cycle)
    run_end = c + timedelta(hours=int(horizon_h))
    fc = _retry(lambda: canada.ecmwf_fill_cycle(c, run_end, log=None), what=f"ecmwf cycle {ckey(c)}", log=log)
    need_end = (run_end - fc).total_seconds() / 3600
    lo = (c - fc).total_seconds() / 3600
    want = [s for s in atmos.ecmwf_steps(fc) if s <= need_end + 6]
    lo_idx = max(0, int(np.searchsorted(want, lo, side="right")) - 1)
    want = want[lo_idx:]
    hi = next((i for i, s in enumerate(want) if s >= need_end), len(want) - 1)
    want = want[:hi + 1]
    fetched = 0
    for s in want:
        p = atmos.cache_root() / "ecmwf" / f"{utc(fc):%Y%m%d%H}" / f"s{s:03d}.npz"
        if p.exists():
            continue
        _retry(lambda: atmos.fetch_ecmwf_step(fc, s, mirror="auto"), what=f"ecmwf {ckey(fc)} s{s}", log=log)
        fetched += 1
    return {"fill_cycle": iso(fc), "steps": len(want), "fetched": fetched, "seconds": round(time.time() - t0, 1)}


def _prefetch_one(args) -> dict:
    cyc_s, H, F, O, slot, pairing, fill_source = args
    c = parse_iso(cyc_s)
    t = time.time()
    lines = []
    try:
        warm = warm_ecmwf(c, H, log=lambda m: lines.append(str(m))) if fill_source == "ecmwf" else None
        build_cycle_bundle(c, H, slot, pairing=pairing, fill_source=fill_source, log=lambda m: lines.append(str(m)),
                           min_forcing_lead_h=F, origin_h=O)
        rec = bundle_record(c, slot)
        rec.update({"ok": True, "seconds": round(time.time() - t, 1), "slot": slot, "horizon_h": H, "origin_h": O,
                    "pairing": pairing, "fill_source": fill_source, "warm_ecmwf": warm, "log_tail": lines[-6:]})
        fill = (rec.get("meta") or {}).get("fill") or {}
        if fill_source == "ecmwf" and not fill.get("reaches_end", True):
            # a GFS tail means some IFS steps were not readable: not a finished prefetch (retried on the next attempt)
            rec["ok"] = False
            rec["error"] = f"ECMWF fill ends at +{fill.get('last_step_h')} h (GFS tail); retry"
    except Exception as ex:  # noqa: BLE001 - recorded and retried by the caller
        rec = {"cycle": cyc_s, "ok": False, "error": f"{type(ex).__name__}: {ex}", "trace": traceback.format_exc()[-2000:],
               "seconds": round(time.time() - t, 1), "slot": slot, "horizon_h": H, "pairing": pairing,
               "fill_source": fill_source, "log_tail": lines[-10:]}
    return rec


def slot_pool(fn, args: list, workers: int, slot_index: int):
    """Run fn(arg) in `workers` processes, each running job owning one slot folder: arg[slot_index] is rewritten to the
    free slot name (prefix + "-" + k) at submission, so no two running jobs share a slot. Yields results as they finish."""
    from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
    pending = list(args)
    free = list(range(workers))
    with ProcessPoolExecutor(workers) as ex:
        running = {}
        while pending or running:
            while pending and free:
                a = list(pending.pop(0))
                k = free.pop(0)
                base = str(a[slot_index]).rsplit("-", 1)[0]
                a[slot_index] = f"{base}-{k}"
                running[ex.submit(fn, tuple(a))] = k
            done, _ = wait(list(running), return_when=FIRST_COMPLETED)
            for fu in done:
                free.append(running.pop(fu))
                yield fu.result()


def prefetch_done(path: Path, pairing: str, fill_source: str) -> set[str]:
    done = set()
    if path.exists():
        for ln in path.read_text().splitlines():
            try:
                r = json.loads(ln)
            except json.JSONDecodeError:
                continue
            fill = (r.get("meta") or {}).get("fill") or {}
            if (r.get("ok") and r.get("pairing", "production") == pairing and r.get("fill_source", "ecmwf") == fill_source
                    and fill.get("reaches_end", True)):
                done.add(r["cycle"])
    return done


def prefetch(workers: int = 3, pairing: str = "production", fill_source: str = "ecmwf", only: Sequence[str] | None = None,
             retries: int = 4) -> list[dict]:
    """Build every planned cycle once (fills the shared raw caches). Resumable via logs/prefetch[-<pairing>-<fill>].jsonl."""
    from concurrent.futures import ProcessPoolExecutor
    plan = cycle_plan()
    tag = "" if (pairing, fill_source) == ("production", "ecmwf") else f"-{pairing}-{fill_source}"
    path = LOGS / f"prefetch{tag}.jsonl"
    # L0 cycles first, then L24, then L48 (a partial cache still scores whole leads)
    rank = {L: k for k, L in enumerate(LEADS)}
    todo = [(iso(c), d["horizon"], d["min_forcing"], d["origin_h"])
            for c, d in sorted(plan.items(), key=lambda kv: (min(rank[u.lead] for u in kv[1]["uses"]), kv[0]))
            if only is None or ckey(c) in only]
    out = []
    for attempt in range(retries + 1):
        done = prefetch_done(path, pairing, fill_source)
        jobs = [(cs, H, F, O) for cs, H, F, O in todo if cs not in done]
        if not jobs:
            break
        if attempt:
            time.sleep(60)
        _log(f"prefetch{tag} attempt {attempt}: {len(jobs)} cycles, {workers} workers", LOGS / "run.log")
        args = [(cs, H, F, O, f"pf{tag}-{k % workers}", pairing, fill_source) for k, (cs, H, F, O) in enumerate(jobs)]
        for rec in slot_pool(_prefetch_one, args, workers, slot_index=4):
            append_jsonl(path, rec)
            out.append(rec)
            _log(f"prefetch{tag} {rec['cycle']} H{rec['horizon_h']} ok={rec['ok']} {rec['seconds']} s "
                 f"{rec.get('timings') or rec.get('error')}", LOGS / "run.log")
    return out


# ---------------------------------------------------------------- stations (truth points)

@dataclass(frozen=True)
class Stations:
    ids: tuple
    lon: np.ndarray
    lat: np.ndarray
    elev: np.ndarray
    band: tuple
    region: tuple
    country: tuple
    in_nbm: np.ndarray
    network: tuple
    name: tuple

    @property
    def core(self) -> np.ndarray:
        """The 2,276 core stations (>= 90 daily SNOW values); False for the supplementary 20-89-day stations."""
        return np.array([n != "supplementary" for n in self.network])

    def __len__(self) -> int:
        return len(self.ids)

    def pts(self) -> list[tuple[float, float, float]]:
        return [(float(a), float(b), float(c)) for a, b, c in zip(self.lon, self.lat, self.elev)]

    def index(self) -> dict[str, int]:
        return {s: i for i, s in enumerate(self.ids)}


def load_stations(path: Path | None = None, extra: bool = True) -> Stations:
    """The 2,276 core stations of stations.json (+ the supplementary Harvard Cabin / Summit stations when `extra`, which have
    20-89 days and are used only where named: bar part 6 lists Harvard Cabin) [V stations.json]."""
    path = path or (INPUTS / "stations.json")
    if not path.exists():
        path = STAGE1 / "stations.json"
    raw = json.loads(path.read_text())
    rows = list(raw["stations"])
    if extra:
        have = {r["id"] for r in rows}
        for r in raw.get("high_elevation_supplementary_20_89days", []):
            if r["id"] not in have:
                rows.append({"id": r["id"], "name": r["name"], "lat": r["lat"], "lon": r["lon"], "elev_m": r["elev"],
                             "band": band_of(r["elev"]), "region": None, "country": "US", "in_nbm_conus": True,
                             "network": "supplementary"})
    return Stations(tuple(r["id"] for r in rows), np.array([r["lon"] for r in rows], float),
                    np.array([r["lat"] for r in rows], float), np.array([r["elev_m"] for r in rows], float),
                    tuple(r.get("band") or band_of(r["elev_m"]) for r in rows), tuple(r.get("region") for r in rows),
                    tuple(r.get("country", "US") for r in rows), np.array([bool(r.get("in_nbm_conus", True)) for r in rows]),
                    tuple(r.get("network", "") for r in rows), tuple(r.get("name", "") for r in rows))


def band_of(elev_m: float) -> str:
    e = float(elev_m)
    return "<300" if e < 300 else "300-600" if e < 600 else "600-900" if e < 900 else "900-1200" if e < 1200 else ">=1200"


# ---------------------------------------------------------------- prediction (compose + sample on the production path)

def solve_group(cfg: C.SnowConfig) -> tuple:
    """Configs with the same group share the LT solves of `compose_run(lt_cache=...)` (its solve key ignores alpha, the Froude
    handling, the open-water variant, kcap and phase parameters)."""
    if not cfg.is_lt or cfg.alpha == 0.0:
        return ("nolt",)
    return ("lt", cfg.tau_c, cfg.tau_f, cfg.nm, cfg.steer, cfg.heff_short_km, cfg.heff_long_km, cfg.heff_fill_km,
            cfg.window_px, cfg.mode == "lt_ratio")


def cfg_tag(cfg: C.SnowConfig) -> str:
    """Stable file tag of a config: method id + the first 10 hex of its config_sha256."""
    return f"{C.method_id(cfg)}-{C.config_sha256(cfg)[:10]}"


def preds_path(cycle: datetime, cfg: C.SnowConfig, pairing: str = "production", fill_source: str = "ecmwf") -> Path:
    tag = "" if (pairing, fill_source) == ("production", "ecmwf") else f"-{pairing}-{fill_source}"
    return PREDS / f"{ckey(cycle)}{tag}" / f"{cfg_tag(cfg)}.npz"


def predict_bundle(bundle, statics, cfgs: Sequence[C.SnowConfig], cyc_uses: Sequence[Use], st: Stations, *,
                   paint: bool = True, lt_cache: bool = True, out_path: Callable[[C.SnowConfig], Path] | None = None,
                   log=print) -> dict:
    """Compose every config on one bundle and sample the stations at each use's window (origin = window start, out hours =
    every 24 h of the window). Returns {cfg_tag: {use_key: {"float": (n, ndays) in, "paint": ..., "has": bool (n,),
    "flag": uint8 (n,)}}} and writes one npz per config when `out_path` is given (skipping configs already written)."""
    pts = st.pts()
    res = {}
    order = sorted(range(len(cfgs)), key=lambda k: (str(solve_group(cfgs[k])), k))
    cache: dict = {}
    group = None
    for k in order:
        cfg = cfgs[k]
        p = out_path(cfg) if out_path else None
        if p is not None and p.exists():
            continue
        g = solve_group(cfg)
        if g != group:
            cache = {}
            group = g
        t = time.perf_counter()
        win = prod("windows_covering")(pts, cfg=cfg)
        per = {}
        for u in cyc_uses:
            hours = list(range(24, u.hours + 1, 24))
            sfs = prod("compose_run")(bundle, statics, cfg, windows=win, out_hours=hours, pct_windows={}, origin=u.start,
                                      lift=False, lt_cache=(cache if (lt_cache and g[0] == "lt") else None))
            fl, pa, flag, has = [], [], None, None
            for sf in sfs:
                fs = prod("points")(sf, pts, [sf.h], "float", geometry=statics)
                fl.append(fs.inches[:, 0])
                has = fs.has[:, 0].astype(bool)
                flag = fs.flag[:, 0]
                if paint:
                    ps = prod("points")(sf, pts, [sf.h], "paint", geometry=statics)
                    pa.append(ps.inches[:, 0])
            per[u.key] = {"float": np.stack(fl, 1).astype(np.float32),
                          "paint": (np.stack(pa, 1).astype(np.float32) if paint else None), "has": has, "flag": flag,
                          "hours": np.array(hours, np.int16)}
        secs = round(time.perf_counter() - t, 1)
        res[cfg_tag(cfg)] = per
        if p is not None:
            save_preds(p, cfg, per, secs)
        log(f"  {cfg_tag(cfg)} {secs} s")
    return res


def save_preds(p: Path, cfg: C.SnowConfig, per: dict, secs: float) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    arrs = {}
    for uk, d in per.items():
        for k, v in d.items():
            if v is not None:
                arrs[f"{uk}|{k}"] = v
    meta = {"config": cfg.to_dict(), "config_sha256": C.config_sha256(cfg), "method_id": C.method_id(cfg), "seconds": secs,
            "uses": sorted(per)}
    tmp = p.with_name(p.name + ".tmp.npz")
    np.savez_compressed(tmp, meta=np.array(json.dumps(meta)), **arrs)
    os.replace(tmp, p)


def load_preds(p: Path) -> tuple[dict, dict]:
    with np.load(p, allow_pickle=False) as z:
        meta = json.loads(str(z["meta"]))
        per: dict = {}
        for k in z.files:
            if k == "meta":
                continue
            uk, f = k.split("|")
            per.setdefault(uk, {})[f] = z[k]
    return meta, per


# ---------------------------------------------------------------- honesty run, e1 percentiles, lift-gate inputs

def direct_nbm(bundle_root: Path, cyc_uses: Sequence[Use], st: Stations) -> dict:
    """Honesty run (a) (DESIGN 4.4): NBM `snowamt` summed over each window directly on the native LCC grid (the bundle's native
    step files, file units in) and bilinear at the stations, bypassing the warp to E, the E->N area mean and the levels.
    Returns {use_key: (n,) inches}."""
    from .dem import NBM_GRID
    root = Path(bundle_root)
    doc = json.loads((root / "inputs.json").read_text())
    col, row = NBM_GRID.to_colrow(st.lon, st.lat)
    x = np.asarray(col) - nbm.WIN_C0
    y = np.asarray(row) - nbm.WIN_R0
    out = {}
    for u in cyc_uses:
        tot = None
        for sdoc in doc["steps"]:
            t0, t1 = parse_iso(sdoc["t0"]), parse_iso(sdoc["t1"])
            if t0 >= u.start and t1 <= u.end:
                with np.load(root / sdoc["file"]) as z:
                    a = np.asarray(z["nbm_snowamt_in"], np.float64)
                tot = a if tot is None else tot + a
        h, w = tot.shape
        i0 = np.clip(np.floor(x).astype(int), 0, w - 2)
        j0 = np.clip(np.floor(y).astype(int), 0, h - 2)
        ax, ay = np.clip(x - i0, 0, 1), np.clip(y - j0, 0, 1)
        v = ((1 - ay) * ((1 - ax) * tot[j0, i0] + ax * tot[j0, i0 + 1]) + ay * ((1 - ax) * tot[j0 + 1, i0] + ax * tot[j0 + 1, i0 + 1]))
        inside = (x >= 0) & (y >= 0) & (x <= w - 1) & (y <= h - 1)
        out[u.key] = np.where(inside, v, np.nan).astype(np.float32)
    return out


def predict_pct(bundle, statics, cfg: C.SnowConfig, st: Stations, origin: datetime | None = None) -> dict:
    """e1 (DESIGN 1.6, 4.6): the C6 percentile windows of a run with origin = the bundle origin (= the event window start for
    the cycle's earliest use, so the 24 h window is obs day 1 and the 72 h window obs days 1-3) through
    `compose.window_percentiles` (the function products.py calls) at every station, un-widened (cfg.widen must be 1; the factor
    is fitted LOEO in scoring with the same formula). Returns {"24h"|"72h": {"start", "end", "p": (n, 3) inches,
    "det": (n,) inches deterministic window snow}}."""
    if cfg.widen != 1.0:
        raise ValueError("predict_pct needs widen = 1 (the factor is fitted LOEO afterwards)")
    pts = st.pts()
    win = prod("windows_covering")(pts, cfg=cfg)
    org = utc(origin) if origin is not None else compose.bundle_origin(bundle)
    pw = compose.pct_windows(bundle, org)
    out = {}
    for sf in prod("compose_run")(bundle, statics, cfg, windows=win, out_hours=[], pct_windows=pw, origin=org,
                                  lift=False):
        if not sf.window_sums:
            continue
        ids = [f"s{k}" for k in range(len(pts))]
        res = prod("window_percentiles")(bundle, sf, statics, cfg, [(i, p[0], p[1], p[2]) for i, p in zip(ids, pts)])
        from .encode import eval_levels
        for key, sums in sf.window_sums.items():
            det, _ = eval_levels(st.lon, st.lat, st.elev, sums["ds_in"], sf.flag, statics.zlo_N, statics.zhi_N)
            out[key] = {"start": iso(sums["start"]), "end": iso(sums["end"]),
                        "p": np.array([res[i].get(key, [np.nan] * 3) for i in ids], np.float32),
                        "det": np.asarray(det, np.float32)}
    return out


def lift_inputs(bundle, statics, cfg: C.SnowConfig, st: Stations, u: Use) -> dict:
    """Lift gate inputs (DESIGN 4.6) for one (event, lead): per obs day of the window, at each station the daily mean of the
    advected lift S_up(x) = S_lt(x - U (tau_c + tau_f)) over the window's 3-hourly output hours (U = the day's mean steering
    wind at the station from the bundle's GFS forcing), and the local S_lt. NaN where the lift is not estimated."""
    from . import orographic as oro
    from .grid import SOLVE
    pts = st.pts()
    hours = list(range(3, u.hours + 1, 3))
    win = prod("windows_covering")(pts, cfg=cfg)
    lon, lat = st.lon, st.lat
    forc = sorted(bundle.forcing, key=lambda f: utc(f.valid))
    grid = oro.ForcingGrid.of(forc[0])
    tau = cfg.tau_c + cfg.tau_f
    ndays = u.hours // 24
    s_up = np.zeros((len(st), ndays))
    s_loc = np.zeros((len(st), ndays))
    cnt = np.zeros((len(st), ndays))
    # daily-mean steering wind at the stations
    Ud = np.zeros((len(st), ndays))
    Vd = np.zeros((len(st), ndays))
    nd = np.zeros(ndays)
    for f in forc:
        h = (utc(f.valid) - u.start).total_seconds() / 3600
        if 0 < h <= u.hours:
            k = int((h - 1e-6) // 24)
            uu, vv, _, _ = oro.steering_fields(f, cfg.steer)
            Ud[:, k] += grid.sample(uu, lon, lat)
            Vd[:, k] += grid.sample(vv, lon, lat)
            nd[k] += 1
    Ud /= np.maximum(nd, 1)[None]
    Vd /= np.maximum(nd, 1)[None]
    R = 6371000.0
    for sf in prod("compose_run")(bundle, statics, cfg, windows=win, out_hours=hours, pct_windows={}, origin=u.start, lift=True):
        k = int((sf.h - 1e-6) // 24)
        L = sf.lift_mm_h
        dlat = -Vd[:, k] * tau / R * 180 / np.pi                      # upwind = -(u, v) * tau (wind is a toward-vector)
        dlon = -Ud[:, k] * tau / (R * np.cos(np.radians(lat))) * 180 / np.pi
        s_up[:, k] += _bilinear_nan(L, lon + dlon, lat + dlat)
        s_loc[:, k] += _bilinear_nan(L, lon, lat)
        cnt[:, k] += 1
    del SOLVE
    return {"s_up": (s_up / np.maximum(cnt, 1)).astype(np.float32), "s_loc": (s_loc / np.maximum(cnt, 1)).astype(np.float32),
            "u": Ud.astype(np.float32), "v": Vd.astype(np.float32)}


def _bilinear_nan(field, lon, lat) -> np.ndarray:
    """Bilinear on E; NaN if any of the 4 corners is NaN (not estimated) or the point is outside E."""
    from .grid import SOLVE
    fx, fy = SOLVE.to_index(lon, lat)
    fx, fy = np.asarray(fx, float), np.asarray(fy, float)
    inside = (fx >= 0) & (fy >= 0) & (fx <= SOLVE.nx - 1) & (fy <= SOLVE.ny - 1)
    i0 = np.clip(np.floor(fx).astype(int), 0, SOLVE.nx - 2)
    j0 = np.clip(np.floor(fy).astype(int), 0, SOLVE.ny - 2)
    ax, ay = np.clip(fx - i0, 0, 1), np.clip(fy - j0, 0, 1)
    a = np.asarray(field, np.float64)
    v = ((1 - ay) * ((1 - ax) * a[j0, i0] + ax * a[j0, i0 + 1]) + ay * ((1 - ax) * a[j0 + 1, i0] + ax * a[j0 + 1, i0 + 1]))
    return np.where(inside, v, np.nan)


# ---------------------------------------------------------------- clim climatology C (DESIGN 1.3b)

PRISM_URL = "https://data.prism.oregonstate.edu/normals/us/800m/ppt/monthly/prism_ppt_us_30s_2020{mm}_avg_30y.zip"
# [V directory listing 2026-10-02: 800 m (30 arc-second) 1991-2020 monthly ppt normals, COG inside a zip, EPSG:4269, mm]
PRISM_MONTHS = ("11", "12", "01", "02", "03")     # cool season Nov-Mar (DESIGN 1.3b)
CLIM_FILL_SIGMAS_KM = (50.0, 200.0)               # [I] normalised-Gaussian fill outside PRISM (ratio ~1 there)


def clim_dir() -> Path:
    return compose._clim_default_path().parent


def build_clim(force: bool = False, log=print) -> dict:
    """C = PRISM 1991-2020 Nov-Mar mean precipitation (sum of the 5 monthly normals, mm) on E, bilinear at E pixel centres.
    Outside PRISM (Canada, ocean) C is a smooth normalised-Gaussian extension of the PRISM values, so the clim ratio
    C / G(C, heff) is ~1 there: Daymet V4 (the DESIGN's Canada source) sits behind NASA Earthdata Login (302 to
    urs.earthdata.nasa.gov, checked 2026-10-02) and Claude cannot create accounts. Writes clim_E.npy + clim_meta.json."""
    import rasterio
    from rasterio.windows import from_bounds
    from scipy import ndimage
    from .grid import SOLVE
    out = compose._clim_default_path()
    meta_p = out.with_name("clim_meta.json")
    if out.exists() and meta_p.exists() and not force:
        return json.loads(meta_p.read_text())
    d = clim_dir() / "prism"
    d.mkdir(parents=True, exist_ok=True)
    tot = None
    srcs = []
    for mm in PRISM_MONTHS:
        url = PRISM_URL.format(mm=mm)
        z = d / url.rsplit("/", 1)[1]
        if not z.exists():
            import requests
            r = requests.get(url, headers={"User-Agent": atmos.USER_AGENT}, timeout=900)
            r.raise_for_status()
            tmp = z.with_suffix(".part")
            tmp.write_bytes(r.content)
            os.replace(tmp, z)
        member = z.name.replace(".zip", ".tif")
        with rasterio.open(f"/vsizip/{z}/{member}") as r:
            if str(r.crs) != "EPSG:4269":
                raise ValueError(f"{member}: CRS {r.crs}")
            w = from_bounds(-78.2, 34.8, -54.8, 50.2, r.transform).round_offsets().round_lengths()
            a = r.read(1, window=w, boundless=True, fill_value=r.nodata).astype(np.float64)
            tr = r.window_transform(w)
            a[a == r.nodata] = np.nan
        if np.nanmedian(a) <= 0 or np.nanmedian(a) > 1000:
            raise ValueError(f"{member}: median {np.nanmedian(a)} mm is not a monthly precipitation")
        tot = a if tot is None else tot + a
        srcs.append({"url": url, "zip_sha256": sha256_file(z), "member": member})
    # bilinear at E centres (PRISM cell centres at transform + 0.5 cell)
    lon = -78.0 + 0.0125 * np.arange(SOLVE.nx)
    lat = 50.0 - 0.008 * np.arange(SOLVE.ny)
    col = (lon - tr.c) / tr.a - 0.5
    row = (lat - tr.f) / tr.e - 0.5
    R, Cc = np.meshgrid(row, col, indexing="ij")
    valid = np.isfinite(tot)
    v = ndimage.map_coordinates(np.where(valid, tot, 0.0), [R, Cc], order=1, mode="constant", cval=0.0)
    wv = ndimage.map_coordinates(valid.astype(np.float64), [R, Cc], order=1, mode="constant", cval=0.0)
    ok = wv > 0.999
    c_e = np.where(ok, v / np.where(ok, wv, 1.0), np.nan)
    filled = c_e.copy()
    dy_km = 0.008 * 111.195
    dx_km = 0.0125 * 111.195 * np.cos(np.radians(42.5))
    for sk in CLIM_FILL_SIGMAS_KM:
        m = np.isfinite(c_e)
        num = ndimage.gaussian_filter(np.where(m, c_e, 0.0), (sk / dy_km, sk / dx_km), mode="nearest")
        den = ndimage.gaussian_filter(m.astype(np.float64), (sk / dy_km, sk / dx_km), mode="nearest")
        fill = np.where(den > 1e-3, num / np.maximum(den, 1e-12), np.nan)
        need = ~np.isfinite(filled) & np.isfinite(fill)
        filled[need] = fill[need]
    filled[~np.isfinite(filled)] = float(np.nanmedian(c_e))
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name("clim_E.tmp.npy")
    np.save(tmp, filled.astype(np.float32))
    os.replace(tmp, out)
    meta = {"built_at": iso(datetime.now(timezone.utc)), "units": "mm per Nov-Mar season (sum of 5 monthly normals)",
            "source": "PRISM 1991-2020 normals, 800 m (PRISM Group, Oregon State University, https://prism.oregonstate.edu)",
            "files": srcs, "prism_valid_frac_E": round(float(ok.mean()), 4),
            "outside_prism": f"normalised Gaussian extension, sigmas {CLIM_FILL_SIGMAS_KM} km (ratio ~1); Daymet not used "
                             "(NASA Earthdata Login required, checked 2026-10-02)",
            "clim_E_sha256": sha256_file(out), "median_mm": round(float(np.nanmedian(c_e)), 1)}
    meta_p.write_text(json.dumps(meta, indent=1))
    log(f"clim_E built: PRISM valid {meta['prism_valid_frac_E']:.3f} of E, median {meta['median_mm']} mm")
    return meta


# ---------------------------------------------------------------- candidate sets and the per-cycle driver

def family_configs(families: Sequence[str] | None = None, taus: Sequence[float] | None = None,
                   clim_ok: bool | None = None) -> dict[str, list[C.SnowConfig]]:
    """{family: [configs]} of `config.presets`, with the L+X families expanded for every L tau in `taus` (their tau is fixed at
    L's in-fold winner, DESIGN 4.3; default: the base tau only). `clim` is dropped when its climatology file is missing."""
    taus = list(taus) if taus else [C.START.tau_c]
    fams = list(families) if families else list(C.FAMILIES)
    out: dict[str, list[C.SnowConfig]] = {}
    for t in taus:
        pre = C.presets(replace(C.START, tau_c=float(t), tau_f=float(t)))
        for f in fams:
            if f not in pre:
                raise KeyError(f)
            cur = out.setdefault(f, [])
            for c in pre[f]:
                if c not in cur:
                    cur.append(c)
    if clim_ok is None:
        clim_ok = compose._clim_default_path().exists()
    if not clim_ok:
        out.pop("clim", None)
    return out


def unique_configs(fam: dict[str, list[C.SnowConfig]]) -> list[C.SnowConfig]:
    seen, out = set(), []
    for cs in fam.values():
        for c in cs:
            if c not in seen:
                seen.add(c)
                out.append(c)
    return out


def peak_rss_mb() -> float:
    return nbm.peak_rss_mb()


def run_cycle(cycle: datetime, cfgs: Sequence[C.SnowConfig], slot: str, pairing: str = "production",
              fill_source: str = "ecmwf", paint: bool = True, bundle_root: Path | None = None, log=print) -> dict:
    """Build (warm caches) the cycle's truncated bundle in `slot` (or open `bundle_root`) and predict every config not yet in
    preds/. Returns a timing record."""
    from .dem import load_statics
    plan = cycle_plan()
    c = utc(cycle)
    d = plan[c]
    t0 = time.time()
    todo = [cfg for cfg in cfgs if not preds_path(c, cfg, pairing, fill_source).exists()]
    if not todo:
        return {"cycle": iso(c), "configs": 0, "seconds": 0.0}
    if bundle_root is not None:
        b = prod("open_bundle")(bundle_root)
    else:
        b = build_cycle_bundle(c, d["horizon"], slot, pairing=pairing, fill_source=fill_source, log=lambda m: None,
                               min_forcing_lead_h=d["min_forcing"], origin_h=d["origin_h"])
    tb = round(time.time() - t0, 1)
    statics = load_statics()
    t1 = time.time()
    predict_bundle(b, statics, todo, d["uses"], load_stations(), paint=paint,
                   out_path=lambda cfg: preds_path(c, cfg, pairing, fill_source), log=log)
    return {"cycle": iso(c), "configs": len(todo), "bundle_s": tb, "predict_s": round(time.time() - t1, 1),
            "s_per_config": round((time.time() - t1) / max(len(todo), 1), 1), "peak_rss_mb": round(peak_rss_mb(), 0),
            "pairing": pairing, "fill_source": fill_source}


def _run_cycle_job(args) -> dict:
    cyc_s, tags, slot, pairing, fill_source, paint = args
    try:
        cfgs = [C.from_dict(json.loads(t)) for t in tags]
        lines = []
        rec = run_cycle(parse_iso(cyc_s), cfgs, slot, pairing, fill_source, paint, log=lambda m: lines.append(m))
        rec["ok"] = True
        return rec
    except Exception as ex:  # noqa: BLE001
        return {"cycle": cyc_s, "ok": False, "error": f"{type(ex).__name__}: {ex}", "trace": traceback.format_exc()[-3000:]}


def predict_all(cfgs: Sequence[C.SnowConfig], workers: int = 3, pairing: str = "production", fill_source: str = "ecmwf",
                only: Sequence[str] | None = None, paint: bool = True, tag: str = "main") -> list[dict]:
    """Every planned cycle x `cfgs` (resumable). One slot per worker process; cycles not yet prefetched are skipped."""
    from concurrent.futures import ProcessPoolExecutor, as_completed
    plan = cycle_plan()
    ptag = "" if (pairing, fill_source) == ("production", "ecmwf") else f"-{pairing}-{fill_source}"
    ready = prefetch_done(LOGS / f"prefetch{ptag}.jsonl", pairing, fill_source)
    cyc = [c for c in plan if (only is None or ckey(c) in only)]
    jobs = []
    for c in cyc:
        if iso(c) not in ready:
            continue
        need = [cfg for cfg in cfgs if not preds_path(c, cfg, pairing, fill_source).exists()]
        if need:
            jobs.append((iso(c), [json.dumps(x.to_dict()) for x in need]))
    _log(f"predict[{tag}]{ptag}: {len(jobs)} cycles x up to {len(cfgs)} configs, {workers} workers", LOGS / "run.log")
    out = []
    with ProcessPoolExecutor(workers) as ex:
        for w0 in range(0, len(jobs), workers):
            wave = [(cs, tags, f"pr{ptag}-{k}", pairing, fill_source, paint) for k, (cs, tags) in enumerate(jobs[w0:w0 + workers])]
            for rec in ex.map(_run_cycle_job, wave):
                append_jsonl(LOGS / f"predict{ptag}.jsonl", dict(rec, tag=tag))
                out.append(rec)
                _log(f"predict[{tag}]{ptag} {rec['cycle']} ok={rec['ok']} {rec.get('configs')} cfgs "
                     f"{rec.get('s_per_config')} s/cfg rss {rec.get('peak_rss_mb')} {rec.get('error', '')}", LOGS / "run.log")
    return out


# ---------------------------------------------------------------- extras per cycle: honesty run (a), e1 percentiles, lift inputs

def extras_path(cycle: datetime, kind: str, cfg: C.SnowConfig | None = None, pairing: str = "production",
                fill_source: str = "ecmwf") -> Path:
    tag = "" if (pairing, fill_source) == ("production", "ecmwf") else f"-{pairing}-{fill_source}"
    name = f"_{kind}" + (f"-{cfg_tag(cfg)}" if cfg is not None else "") + ".npz"
    return PREDS / f"{ckey(cycle)}{tag}" / name


def save_npz(p: Path, meta: dict, arrs: dict) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp.npz")
    np.savez_compressed(tmp, meta=np.array(json.dumps(meta, default=str)), **arrs)
    os.replace(tmp, p)


def load_npz(p: Path) -> tuple[dict, dict]:
    with np.load(p, allow_pickle=False) as z:
        return json.loads(str(z["meta"])), {k: z[k] for k in z.files if k != "meta"}


def run_extras(cycle: datetime, kinds: Sequence[str], cfg: C.SnowConfig | None, slot: str, pairing: str = "production",
               fill_source: str = "ecmwf", log=print) -> dict:
    """Per cycle: "direct" (honesty run a: NBM snowamt bilinear on the native grid, no config), "pct" (e1 percentiles of
    `cfg` through window_percentiles) and "lift" (lift-gate inputs of `cfg`, L0 uses only). Resumable per file."""
    from .dem import load_statics
    plan = cycle_plan()
    c = utc(cycle)
    d = plan[c]
    want = [k for k in kinds if not extras_path(c, k, None if k == "direct" else cfg, pairing, fill_source).exists()]
    if "lift" in want and not any(u.lead == "L0" for u in d["uses"]):
        want.remove("lift")
    if not want:
        return {"cycle": iso(c), "extras": []}
    t0 = time.time()
    b = build_cycle_bundle(c, d["horizon"], slot, pairing=pairing, fill_source=fill_source, log=lambda m: None,
                           min_forcing_lead_h=d["min_forcing"], origin_h=d["origin_h"])
    st = load_stations()
    statics = load_statics() if any(k != "direct" for k in want) else None
    for k in want:
        t = time.time()
        if k == "direct":
            res = direct_nbm(slot_dir(slot), d["uses"], st)
            save_npz(extras_path(c, k, None, pairing, fill_source), {"kind": k, "uses": sorted(res)},
                     {u: v for u, v in res.items()})
        elif k == "pct":
            res = predict_pct(b, statics, cfg, st)
            arrs = {}
            for key, v in res.items():
                arrs[f"{key}|p"] = v["p"]
                arrs[f"{key}|det"] = v["det"]
            save_npz(extras_path(c, k, cfg, pairing, fill_source),
                     {"kind": k, "config": cfg.to_dict(), "windows": {key: [v["start"], v["end"]] for key, v in res.items()}},
                     arrs)
        elif k == "lift":
            arrs = {}
            for u in d["uses"]:
                if u.lead != "L0":
                    continue
                r = lift_inputs(b, statics, cfg, st, u)
                for kk, vv in r.items():
                    arrs[f"{u.key}|{kk}"] = vv
            save_npz(extras_path(c, k, cfg, pairing, fill_source), {"kind": k, "config": cfg.to_dict()}, arrs)
        log(f"  extras {k} {ckey(c)} {time.time() - t:.1f} s")
    return {"cycle": iso(c), "extras": want, "seconds": round(time.time() - t0, 1), "peak_rss_mb": round(peak_rss_mb(), 0)}


def _run_extras_job(args) -> dict:
    cyc_s, kinds, cfg_json, slot, pairing, fill_source = args
    try:
        cfg = C.from_dict(json.loads(cfg_json)) if cfg_json else None
        rec = run_extras(parse_iso(cyc_s), kinds, cfg, slot, pairing, fill_source, log=lambda m: None)
        rec["ok"] = True
        return rec
    except Exception as ex:  # noqa: BLE001
        return {"cycle": cyc_s, "ok": False, "error": f"{type(ex).__name__}: {ex}", "trace": traceback.format_exc()[-3000:]}


def extras_all(kinds: Sequence[str], cfg: C.SnowConfig | None, workers: int = 2, pairing: str = "production",
               fill_source: str = "ecmwf", only: Sequence[str] | None = None) -> list[dict]:
    plan = cycle_plan()
    ptag = "" if (pairing, fill_source) == ("production", "ecmwf") else f"-{pairing}-{fill_source}"
    ready = prefetch_done(LOGS / f"prefetch{ptag}.jsonl", pairing, fill_source)
    jobs = [(iso(c), list(kinds), json.dumps(cfg.to_dict()) if cfg else "", f"ex{ptag}-0", pairing, fill_source)
            for c in plan if iso(c) in ready and (only is None or ckey(c) in only)]
    _log(f"extras {kinds}{ptag}: {len(jobs)} cycles, {workers} workers", LOGS / "run.log")
    out = []
    for rec in slot_pool(_run_extras_job, jobs, workers, slot_index=3):
        append_jsonl(LOGS / f"extras{ptag}.jsonl", rec)
        out.append(rec)
        _log(f"extras{ptag} {rec['cycle']} ok={rec['ok']} {rec.get('extras')} {rec.get('error', '')}", LOGS / "run.log")
    return out


# ---------------------------------------------------------------- phases (DESIGN 4.3 order: L first, then L+X at L's taus)

PHASE_A = ("a", "b", "f1", "p0", "L", "clim")
PHASE_B = ("L+heff", "L+steer", "L+Nm", "L+Fr", "L+mode", "L+win", "L+W", "L+ku", "L+ow")


def phase_configs(phase: str, taus: Sequence[float] | None = None) -> list[C.SnowConfig]:
    """Phase A: the families whose candidates do not depend on L's winner; phase B: the L+X families at each L tau in `taus`
    (the in-fold L winners found by `backtest_score.needed_taus`)."""
    fams = PHASE_A if phase == "A" else PHASE_B if phase == "B" else tuple(C.FAMILIES)
    return unique_configs(family_configs(fams, taus=taus))


def predict_cmd(phase: str, workers: int, taus: Sequence[float] | None, pairing: str, fill_source: str,
                only: Sequence[str] | None, paint: bool = True) -> list[dict]:
    cfgs = phase_configs(phase, taus)
    return predict_all(cfgs, workers=workers, pairing=pairing, fill_source=fill_source, only=only, paint=paint,
                       tag=f"phase{phase}")


def status() -> dict:
    """Prefetch and prediction coverage (for the build log)."""
    plan = cycle_plan()
    done = prefetch_done(LOGS / "prefetch.jsonl", "production", "ecmwf")
    a = phase_configs("A")
    rows = {}
    for c in plan:
        n = sum(preds_path(c, cfg).exists() for cfg in a)
        allp = len(list((PREDS / ckey(c)).glob("*.npz"))) if (PREDS / ckey(c)).exists() else 0
        rows[ckey(c)] = {"prefetched": iso(c) in done, "phaseA": f"{n}/{len(a)}", "files": allp}
    return {"cycles": len(plan), "prefetched": len(done), "rows": rows}


# ---------------------------------------------------------------- CLI

def _pid_alive(pid_file: Path) -> bool:
    try:
        pid = int(pid_file.read_text().strip())
        os.kill(pid, 0)
        return True
    except (OSError, ValueError):
        return False


def _cmd_plan() -> int:
    plan = cycle_plan()
    tot = 0
    for c, d in plan.items():
        tot += (d["horizon"] - d["min_forcing"]) // 3 + 1
        print(ckey(c), f"H{d['horizon']:3d} F{d['min_forcing']:3d}", " ".join(f"{u.key}[{u.h_start}-{u.h_end}]" for u in d["uses"]))
    print(f"{len(plan)} cycles, {len(uses())} uses, ~{tot} GFS forcing leads")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m nesurf.snow.backtest")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("inputs")
    sub.add_parser("prereg")
    sub.add_parser("plan")
    sub.add_parser("status")
    p = sub.add_parser("prefetch")
    p.add_argument("--workers", type=int, default=3)
    p.add_argument("--pairing", default="production", choices=("production", "same"))
    p.add_argument("--fill", default="ecmwf", choices=("ecmwf", "gfs"))
    p.add_argument("--cycles", nargs="*")
    p = sub.add_parser("predict")
    p.add_argument("--phase", default="A", choices=("A", "B", "all"))
    p.add_argument("--taus", nargs="*", type=float)
    p.add_argument("--workers", type=int, default=3)
    p.add_argument("--pairing", default="production", choices=("production", "same"))
    p.add_argument("--fill", default="ecmwf", choices=("ecmwf", "gfs"))
    p.add_argument("--cycles", nargs="*")
    p.add_argument("--no-paint", action="store_true")
    p.add_argument("--loop", action="store_true", help="repeat until every prefetched cycle is predicted and prefetch stopped")
    p = sub.add_parser("extras")
    p.add_argument("--kinds", nargs="+", default=["direct"], choices=("direct", "pct", "lift"))
    p.add_argument("--config", help="JSON SnowConfig dict (pct/lift)")
    p.add_argument("--workers", type=int, default=2)
    p.add_argument("--pairing", default="production", choices=("production", "same"))
    p.add_argument("--fill", default="ecmwf", choices=("ecmwf", "gfs"))
    p.add_argument("--cycles", nargs="*")
    p = sub.add_parser("clim")
    a = ap.parse_args(argv)
    if a.cmd == "status":
        print(json.dumps(status(), indent=1))
        return 0
    if a.cmd == "clim":
        print(json.dumps(build_clim(), indent=1))
        return 0
    if a.cmd == "predict":
        while True:
            recs = predict_cmd(a.phase, a.workers, a.taus, a.pairing, a.fill, a.cycles, paint=not a.no_paint)
            if not a.loop:
                break
            pf_alive = _pid_alive(LOGS / "prefetch.pid")
            if not recs and not pf_alive:
                break
            if not recs:
                time.sleep(120)
        return 0
    if a.cmd == "extras":
        cfg = C.from_dict(json.loads(a.config)) if a.config else None
        recs = extras_all(a.kinds, cfg, a.workers, a.pairing, a.fill, a.cycles)
        return 1 if any(not r["ok"] for r in recs) else 0
    if a.cmd == "inputs":
        print(json.dumps(copy_inputs(), indent=1))
        return 0
    if a.cmd == "prereg":
        print(json.dumps(prereg(), indent=1))
        return 0
    if a.cmd == "plan":
        return _cmd_plan()
    if a.cmd == "prefetch":
        recs = prefetch(a.workers, a.pairing, a.fill, a.cycles)
        bad = [r["cycle"] for r in recs if not r["ok"]]
        print(f"prefetch done: {len(recs)} records, failed: {bad}")
        return 1 if bad else 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
