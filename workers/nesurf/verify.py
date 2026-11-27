"""
Forecast scoreboard: how close was GFS-Wave to what the NDBC buoys measured, by buoy and by lead time.

    python -m nesurf.verify                      # archive this run's forecast, score everything that has verified
    python -m nesurf.verify --backfill-days 14   # also pull past cycles from the AWS mirror so the board is not empty on day one
    python -m nesurf.verify --obs-dir some/dir   # read <ID>.txt from disk instead of ndbc.noaa.gov (tests, offline)

`calibrate` only looks at the analysis + first 6 h. That says whether the model is right *now*; it says nothing
about whether Thursday's forecast for Sunday was any good. This worker keeps every forecast the site published
(sampled at the buoy positions), waits for the buoys to report, and scores the pairs.

Reads   public/cache/ww3/spots.json          this cycle's model series at each buoy (written by fetch_ww3)
        public/cache/verify/forecasts.jsonl  archive of earlier cycles (restored from the data branch in CI)
        https://www.ndbc.noaa.gov/data/realtime2/<ID>.txt   ~45 days of observations per buoy
Writes  public/cache/verify/forecasts.jsonl  archive, one line per (cycle, buoy), trimmed to --keep-days
        public/cache/verify/scoreboard.json  metrics per buoy x lead bucket, plus the all-buoy rollup
        public/cache/verify/scoreboard.md    the same as a table (also appended to $GITHUB_STEP_SUMMARY)

Metrics (obs minus nothing fancy):
  bias      mean(model - obs)                 > 0 = model too big
  mae/rmse  absolute / root-mean-square error
  si        scatter index = rmse / mean(obs)  the wave-modelling community's standard "percent error"
  ratio     mean(obs) / mean(model)           the multiplicative correction that removes the bias
  dir_mae   circular, only where obs Hs >= 0.5 m (direction of a flat sea is noise)
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np

from .buoys import BUOY_POSITIONS
from .common import CACHE_DIR, NE_BBOX, make_session, write_json

log = logging.getLogger("nesurf.verify")

REALTIME2 = "https://www.ndbc.noaa.gov/data/realtime2"
LEAD_BUCKETS = [(0, 24, "day 1"), (24, 48, "day 2"), (48, 72, "day 3"), (72, 120, "days 4-5"), (120, 169, "days 6-7")]
MATCH_WINDOW_S = 35 * 60          # an obs counts for a model valid time if it is within 35 min
MIN_HS_FOR_DIR = 0.5
BACKFILL_VARS = {"HTSGW", "PERPW", "DIRPW"}
M_TO_FT = 3.28084


def _t(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def _iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- observations

def parse_realtime2(text: str) -> list[dict[str, Any]]:
    """NDBC standard met file -> [{t, hs, tp, dir}] oldest first; rows without a wave height are dropped."""
    cols: list[str] | None = None
    rows = []
    for line in text.splitlines():
        if line.startswith("#"):
            if cols is None:
                cols = line.lstrip("#").split()
            continue
        p = line.split()
        if cols is None or len(p) < len(cols):
            continue
        r = dict(zip(cols, p))

        def num(k: str) -> float | None:
            v = r.get(k)
            if v is None or v == "MM":
                return None
            try:
                return float(v)
            except ValueError:
                return None

        hs = num("WVHT")
        if hs is None:
            continue
        try:
            t = datetime(int(r["YY"]), int(r["MM"]), int(r["DD"]), int(r["hh"]), int(r["mm"]), tzinfo=timezone.utc)
        except (KeyError, ValueError):
            continue
        rows.append({"t": t, "hs": hs, "tp": num("DPD"), "dir": num("MWD")})
    rows.sort(key=lambda r: r["t"])
    return rows


def load_obs(buoys: Iterable[str], obs_dir: Path | None) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    session = None if obs_dir else make_session()
    for b in buoys:
        try:
            if obs_dir:
                text = (obs_dir / f"{b}.txt").read_text()
            else:
                r = session.get(f"{REALTIME2}/{b}.txt", timeout=60)
                r.raise_for_status()
                text = r.text
            out[b] = parse_realtime2(text)
            log.info("obs %s: %d wave rows %s", b, len(out[b]), f"{_iso(out[b][0]['t'])} .. {_iso(out[b][-1]['t'])}" if out[b] else "")
        except Exception as e:  # noqa: BLE001 — one dead buoy must not sink the board
            log.warning("obs %s unavailable: %s", b, e)
            out[b] = []
    return out


def nearest_obs(obs: list[dict[str, Any]], times: np.ndarray, when: datetime) -> dict[str, Any] | None:
    if not obs:
        return None
    ts = when.timestamp()
    i = int(np.searchsorted(times, ts))
    best = None
    for j in (i - 1, i):
        if 0 <= j < len(obs) and (best is None or abs(times[j] - ts) < abs(times[best] - ts)):
            best = j
    return obs[best] if best is not None and abs(times[best] - ts) <= MATCH_WINDOW_S else None


# ---------------------------------------------------------------- forecast archive

def rows_from_spots_json(ww3: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for b in ww3.get("buoys", []):
        s = [r for r in b["series"] if r.get("hs") is not None]
        if not s:
            continue
        out.append({"cycle": ww3["cycle"], "buoy": b["id"], "h": [r["hour"] for r in s],
                    "hs": [r["hs"] for r in s], "tp": [r.get("tp") for r in s], "dp": [r.get("dp") for r in s]})
    return out


def sample_cycle(cycle: datetime, hours: list[int]) -> list[dict[str, Any]]:
    """One past cycle from the AWS mirror, sampled at every buoy. Hours that are missing are skipped."""
    from .common import decode_grib_messages
    from .fetch_ww3 import fetch_aws_ranges, messages_to_fields, sample_spots

    session = make_session(total_retries=2)
    targets = [{"id": b, "offshore_sample_point": {"lat": la, "lon": lo}} for b, (la, lo) in BUOY_POSITIONS.items()]
    acc: dict[str, dict[str, list]] = {b: {"h": [], "hs": [], "tp": [], "dp": []} for b in BUOY_POSITIONS}
    for fh in hours:
        try:
            raw = fetch_aws_ranges(session, cycle, fh, wanted=BACKFILL_VARS)
            lat, lon, _valid, fields = messages_to_fields(decode_grib_messages(raw, bbox=NE_BBOX))
        except Exception as e:  # noqa: BLE001
            log.debug("backfill %s f%03d skipped: %s", cycle.isoformat(), fh, e)
            continue
        for bid, s in sample_spots(targets, lat, lon, fields).items():
            if not s or s.get("hs") is None or not math.isfinite(s["hs"]):
                continue
            a = acc[bid]
            a["h"].append(fh); a["hs"].append(round(s["hs"], 2))
            a["tp"].append(round(s["tp"], 2) if s.get("tp") is not None and math.isfinite(s["tp"]) else None)
            a["dp"].append(round(s["dp"], 1) if s.get("dp") is not None and math.isfinite(s["dp"]) else None)
    cyc = cycle.strftime("%Y-%m-%dT%H:00:00Z")
    return [{"cycle": cyc, "buoy": b, **a} for b, a in acc.items() if a["h"]]


def backfill(have: set[str], days: int, cycle_hours: list[int], step: int, now: datetime, workers: int) -> list[dict[str, Any]]:
    start = (now - timedelta(days=days)).replace(minute=0, second=0, microsecond=0)
    wanted = []
    t = start.replace(hour=0)
    while t <= now - timedelta(hours=6):          # a cycle needs ~5 h to finish posting
        if t.hour in cycle_hours and t >= start and t.strftime("%Y-%m-%dT%H:00:00Z") not in have:
            wanted.append(t)
        t += timedelta(hours=1)
    if not wanted:
        return []
    hours = list(range(0, 169, step))
    log.info("backfill: %d cycles x %d lead times from the AWS mirror", len(wanted), len(hours))
    rows: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for cyc, res in zip(wanted, ex.map(lambda c: sample_cycle(c, hours), wanted)):
            log.info("backfill %s: %d buoys", cyc.strftime("%Y%m%d %Hz"), len(res))
            rows.extend(res)
    return rows


# ---------------------------------------------------------------- scoring

def circ_diff(a: float, b: float) -> float:
    return (a - b + 180.0) % 360.0 - 180.0


def make_pairs(archive: list[dict[str, Any]], obs: dict[str, list[dict[str, Any]]], now: datetime) -> list[dict[str, Any]]:
    times = {b: np.array([r["t"].timestamp() for r in rows]) for b, rows in obs.items()}
    pairs = []
    for row in archive:
        b = row["buoy"]
        if not obs.get(b):
            continue
        cyc = _t(row["cycle"])
        for h, hs, tp, dp in zip(row["h"], row["hs"], row["tp"], row["dp"]):
            when = cyc + timedelta(hours=h)
            if when > now or hs is None:
                continue
            o = nearest_obs(obs[b], times[b], when)
            if o is None:
                continue
            pairs.append({"buoy": b, "cycle": row["cycle"], "lead": h, "m_hs": hs, "o_hs": o["hs"],
                          "m_tp": tp, "o_tp": o["tp"], "m_dp": dp, "o_dp": o["dir"]})
    return pairs


def metrics(pairs: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not pairs:
        return None
    m = np.array([p["m_hs"] for p in pairs]); o = np.array([p["o_hs"] for p in pairs])
    err = m - o
    rmse = float(np.sqrt(np.mean(err ** 2)))
    out: dict[str, Any] = {
        "n": len(pairs), "obs_hs_mean": float(o.mean()), "model_hs_mean": float(m.mean()),
        "hs_bias": float(err.mean()), "hs_mae": float(np.abs(err).mean()), "hs_rmse": rmse,
        "hs_mae_ft": float(np.abs(err).mean() * M_TO_FT),
        "hs_si": float(rmse / o.mean()) if o.mean() > 0 else None,
        "hs_ratio": float(o.mean() / m.mean()) if m.mean() > 0 else None,
        "hs_within_1ft": float(np.mean(np.abs(err) * M_TO_FT <= 1.0)),
    }
    tp = [(p["m_tp"], p["o_tp"]) for p in pairs if p["m_tp"] is not None and p["o_tp"] is not None]
    if tp:
        d = np.array([a - b for a, b in tp])
        out.update(tp_n=len(tp), tp_bias=float(d.mean()), tp_mae=float(np.abs(d).mean()))
    dr = [circ_diff(p["m_dp"], p["o_dp"]) for p in pairs
          if p["m_dp"] is not None and p["o_dp"] is not None and p["o_hs"] >= MIN_HS_FOR_DIR]
    if dr:
        d = np.array(dr)
        out.update(dir_n=len(dr), dir_mae=float(np.abs(d).mean()),
                   dir_bias=float(np.degrees(np.arctan2(np.sin(np.radians(d)).mean(), np.cos(np.radians(d)).mean()))))
    return out


def bucket_of(lead: int) -> str | None:
    for lo, hi, name in LEAD_BUCKETS:
        if lo <= lead < hi:
            return name
    return None


def scoreboard(pairs: list[dict[str, Any]]) -> dict[str, Any]:
    names = [n for _, _, n in LEAD_BUCKETS]
    by_lead = {n: metrics([p for p in pairs if bucket_of(p["lead"]) == n]) for n in names}
    buoys = {}
    for b in sorted({p["buoy"] for p in pairs}):
        ps = [p for p in pairs if p["buoy"] == b]
        buoys[b] = {"all": metrics(ps), "by_lead": {n: metrics([p for p in ps if bucket_of(p["lead"]) == n]) for n in names}}
    return {"all": metrics(pairs), "by_lead": by_lead, "buoys": buoys}


def to_markdown(board: dict[str, Any], meta: dict[str, Any]) -> str:
    def row(label: str, m: dict[str, Any] | None) -> str:
        if not m:
            return f"| {label} | 0 | | | | | | |"
        f = lambda k, fmt: (fmt % m[k]) if m.get(k) is not None else ""
        return (f"| {label} | {m['n']} | {f('hs_mae_ft', '%.2f')} | {f('hs_bias', '%+.2f')} | {f('hs_si', '%.2f')} | "
                f"{100 * m['hs_within_1ft']:.0f}% | {f('tp_mae', '%.1f')} | {f('dir_mae', '%.0f')} |")
    head = "| | pairs | height error (ft) | bias (m) | scatter index | within 1 ft | period error (s) | direction error (deg) |\n|---|---|---|---|---|---|---|---|"
    out = [f"## Forecast scoreboard\n\n{meta['cycles']} forecast cycles, {meta['first_cycle']} to {meta['last_cycle']}, "
           f"scored against {len(board['buoys'])} NDBC buoys. Bias > 0 means the model was too big.\n",
           "### By lead time (all buoys)\n", head]
    out += [row(n, board["by_lead"][n]) for _, _, n in LEAD_BUCKETS] + [row("**all**", board["all"])]
    out += ["\n### By buoy (all lead times)\n", head] + [row(b, v["all"]) for b, v in board["buoys"].items()]
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------- main

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(CACHE_DIR / "verify"))
    ap.add_argument("--keep-days", type=int, default=45, help="archive depth (NDBC realtime2 holds ~45 days of obs)")
    ap.add_argument("--backfill-days", type=int, default=0, help="pull past cycles from the AWS mirror for this many days")
    ap.add_argument("--backfill-cycles", default="0,12", help="which UTC cycles to backfill")
    ap.add_argument("--backfill-step", type=int, default=6, help="lead-time spacing for backfilled cycles (h)")
    ap.add_argument("--backfill-workers", type=int, default=6)
    ap.add_argument("--obs-dir", help="read <ID>.txt from this directory instead of ndbc.noaa.gov")
    ap.add_argument("--no-archive", action="store_true", help="do not add the current ww3/spots.json to the archive")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    now = datetime.now(timezone.utc)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    arch_path = out / "forecasts.jsonl"
    archive = [json.loads(l) for l in arch_path.read_text().splitlines() if l.strip()] if arch_path.exists() else []
    merged = {(r["cycle"], r["buoy"]): r for r in archive}

    ww3_path = CACHE_DIR / "ww3" / "spots.json"
    if not a.no_archive and ww3_path.exists():
        for r in rows_from_spots_json(json.loads(ww3_path.read_text())):
            merged[(r["cycle"], r["buoy"])] = r          # the full 3-hourly run replaces a 6-hourly backfill row
    if a.backfill_days > 0:
        cyc_hours = [int(x) for x in a.backfill_cycles.split(",")]
        for r in backfill({c for c, _ in merged}, a.backfill_days, cyc_hours, a.backfill_step, now, a.backfill_workers):
            merged.setdefault((r["cycle"], r["buoy"]), r)

    cutoff = now - timedelta(days=a.keep_days)
    rows = sorted((r for r in merged.values() if _t(r["cycle"]) >= cutoff), key=lambda r: (r["cycle"], r["buoy"]))
    arch_path.write_text("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
    log.info("archive: %d rows, %d cycles", len(rows), len({r["cycle"] for r in rows}))

    obs = load_obs(BUOY_POSITIONS, Path(a.obs_dir) if a.obs_dir else None)
    pairs = make_pairs(rows, obs, now)
    if not pairs:
        log.warning("no forecast/observation pairs yet; scoreboard not written")
        return 0
    board = scoreboard(pairs)
    cycles = sorted({p["cycle"] for p in pairs})
    meta = {"generated_at": now.isoformat(timespec="seconds"), "cycles": len(cycles), "first_cycle": cycles[0], "last_cycle": cycles[-1],
            "model": "GFS-Wave atlocn 0p16, raw (no bias correction)", "match_window_min": MATCH_WINDOW_S // 60,
            "lead_buckets_h": [[lo, hi, n] for lo, hi, n in LEAD_BUCKETS]}
    write_json(out / "scoreboard.json", {**meta, **board}, ndigits=3)
    md = to_markdown(board, meta)
    (out / "scoreboard.md").write_text(md)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as f:
            f.write(md)
    print(md)
    return 0


if __name__ == "__main__":
    sys.exit(main())
