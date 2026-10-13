"""
Compare GFS-Wave at each NDBC buoy with what the buoy actually measured, and write per-buoy
bias diagnostics. The flat ratio stays diagnostics only ("validated": false); the fading correction
(taper, below) is what the app applies, and only where its own walk-forward holdout enables it.

    python -m nesurf.calibrate

Reads  <served run>/ww3/spots.json  (buoys[] = model sampled at buoy positions, written by fetch_ww3); the served run
       is public/cache/runs/<manifest revision> (local publisher), else the flat public/cache (CI)
       public/cache/ndbc/latest.json (obs + 24 h history, written by fetch_ndbc)
       public/cache/calibration/history.jsonl (previous model/obs pairs, appended to every run)
       workers/.verification (S0 archive, nesurf.verification: every served run's buoy series + archived obs)
Writes public/cache/calibration/latest.json

Method: for every buoy observation within the model window (analysis + first 6 h of the run), pair it
with the model value interpolated to the observation time. Keep a rolling 14-day history of pairs so the
ratio is not one noisy sample. ratio_hs = mean(obs Hs) / mean(model Hs), clamped to 0.6..1.6, plus period
bias and a direction bias. Confidence requires enough pairs, seven independent days and improved
chronological holdout skill; these bulk diagnostics alone do not validate nearshore transfer.

Fading correction (buoys[id].taper, what the app applies): for the served GFS cycle C, f = clip(sum obs / sum model,
0.6, 1.6) over archived pairs valid in [C-72h, C) at leads <= 24 h (n >= 6), model = the Hs that archived run served
(0.5*(GFS+ECMWF) where it had an ECMWF series at that hour and that ECMWF run was within 12 h of its GFS cycle, as the app
blends (fetch_ecmwf.served_with), else GFS). The app multiplies the served spot Hs by
f ** w(lead), w = 1 to 12 h then linear to 0 at 48 h. Enabled per buoy only by a 21-day walk-forward: each archived
cycle's f from pairs strictly before it, applied to its own leads 0-48 h; >= 7 UTC valid days and day-averaged MAE
< 0.95 x raw. Rule as tested in the 2026-09-30 study (swell-sources/taper.py), where it hurt 44008 and 44098.
Trained and gated only on the basis the served run shows (blend when it carries an ECMWF the app blends, else GFS): a
correction learned on GFS errors is never applied to the blend (the offline check found it net harmful there). The gate
looks only at days before today (UTC), and the archive window is anchored to that boundary, so a buoy switches on or off
at most once a day.

This compares offshore model Hs with buoy Hs. It does not validate shoaling or local face height.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from .buoys import BUOY_POSITIONS
from .common import ARCHIVE_DIR, CACHE_DIR, write_json
from .fetch_ecmwf import served_with
from .verification import load_obs, load_runs

log = logging.getLogger("nesurf.calibrate")
REVISION = re.compile(r"\d{10}-[0-9a-f]{8}")   # refresh_forecast.REVISION: runs/<cycle YYYYMMDDHH>-<publication id>
TAPER = {"full_h": 12, "zero_h": 48}
TRAIN_H, TRAIN_LEAD_H, MIN_TRAIN, CLIP = 72, 24, 6, (0.6, 1.6)
GATE_WINDOW_D, GATE_DAYS, GATE_GAIN = 21, 7, 0.95
TAPER_METHOD = ("per buoy f = clip(sum obs / sum served Hs, 0.6..1.6) over archived pairs valid in [cycle-72h, cycle) at leads "
                "<= 24 h (n >= 6); served Hs = 0.5*(GFS+ECMWF) where that run had ECMWF within 12 h of its GFS cycle, else GFS; applied as f ** w(lead), "
                "w = 1 to 12 h, linear to 0 at 48 h; enabled by a 21-day walk-forward (>= 7 UTC days, day-averaged MAE at leads "
                "0-48 h < 0.95 x raw), trained and gated only on the served basis (blend or GFS), decided on days before today (UTC)")


def _t(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def interp_model(series: list[dict], when: datetime, key: str) -> float | None:
    pts = sorted([(_t(r["valid_time"]), r.get(key)) for r in series if r.get(key) is not None and np.isfinite(r[key])])
    pts = [(t, v) for t, v in pts if abs((t - when).total_seconds()) <= 3 * 3600 + 1]
    if not pts: return None
    before = [p for p in pts if p[0] <= when]; after = [p for p in pts if p[0] >= when]
    if before and after:
        (t0, v0), (t1, v1) = before[-1], after[0]
        if t1 == t0: return float(v0)
        f = (when - t0).total_seconds() / (t1 - t0).total_seconds()
        return float((v0 + ((v1 - v0 + 180) % 360 - 180) * f) % 360) if key.endswith("dp") or key == "dp" else float(v0 + (v1 - v0) * f)
    t, v = min(pts, key=lambda p: abs((p[0] - when).total_seconds()))
    return float(v) if abs((t - when).total_seconds()) <= 1.5 * 3600 else None


def heldout_skill(pairs: list[dict]) -> dict:
    """Chronological day-block holdout; never count autocorrelated rows as independent days."""
    days = sorted({p["t"][:10] for p in pairs})
    if len(days) < 7: return {"bulk_skill_improved": False, "holdout_days": 0}
    train_days = set(days[:-2]); test_days = set(days[-2:])
    train = [p for p in pairs if p["t"][:10] in train_days]
    test = [p for p in pairs if p["t"][:10] in test_days]
    ratios = [np.mean([p["obs_hs"] for p in train if p["t"][:10] == d]) / max(0.1,np.mean([p["model_hs"] for p in train if p["t"][:10] == d])) for d in train_days]
    ratio = float(np.clip(np.median(ratios),0.6,1.6))
    raw = float(np.mean([np.mean([abs(p["obs_hs"]-p["model_hs"]) for p in test if p["t"][:10] == d]) for d in test_days]))
    corrected = float(np.mean([np.mean([abs(p["obs_hs"]-p["model_hs"]*ratio) for p in test if p["t"][:10] == d]) for d in test_days]))
    return {"bulk_skill_improved": corrected < raw * 0.95, "holdout_days": len(test_days),
            "holdout_raw_mae_m": raw, "holdout_corrected_mae_m": corrected, "validated_ratio_hs": ratio}


def served_root(cache: Path) -> Path:
    """The served run: runs/<manifest revision> when the local publisher made it, else the flat cache (CI)."""
    try:
        rev = json.loads((cache / "manifest.json").read_text())["revision"]
        if REVISION.fullmatch(rev) and (cache / "runs" / rev / "ww3" / "spots.json").is_file(): return cache / "runs" / rev
    except (OSError, ValueError, KeyError, TypeError): pass
    return cache


def served_basis(root: Path, gfs_cycle: str) -> str:
    """'blend' when the app blends this run's ECMWF (lib/cache.ts acceptEcmwf: spots a list, cycle within 12 h of the GFS
    cycle, fetch_ecmwf.served_with), else 'gfs': the file merely existing is not enough."""
    try: doc = json.loads((root / "ecmwf" / "spots.json").read_text())
    except (OSError, ValueError): return "gfs"
    return "blend" if isinstance(doc, dict) and isinstance(doc.get("spots"), list) and served_with(doc.get("cycle"), gfs_cycle) else "gfs"


def read_history(path: Path) -> list[dict]:
    """history.jsonl pairs. calibrate runs every 10 min, so a torn or malformed line is skipped (logged once), never fatal."""
    rows, bad = [], 0
    for line in path.read_text().splitlines() if path.exists() else []:
        try:
            p = json.loads(line)
            ok = _t(p["t"]).tzinfo is not None and isinstance(p["buoy"], str) and all(isinstance(p[k], (int, float)) for k in ("obs_hs", "model_hs"))
        except (ValueError, KeyError, TypeError, AttributeError): ok = False
        if ok: rows.append(p)
        else: bad += 1
    if bad: log.warning("%s: skipped %d unreadable lines", path, bad)
    return rows


def taper_weight(lead_h: float) -> float:
    return 1.0 if lead_h <= TAPER["full_h"] else max(0.0, (TAPER["zero_h"] - lead_h) / (TAPER["zero_h"] - TAPER["full_h"]))


def served_pairs(runs: list[dict], obs: dict, buoys) -> dict[str, list[dict]]:
    """Every archived run x buoy x valid hour with an observation, leads 0-48 h from that run's GFS cycle. model = the Hs
    the run served: 0.5*(GFS+ECMWF) where its archived ECMWF series has that hour, else GFS. An archived ECMWF more than
    12 h from the run's GFS cycle was never blended by the app (served_with), so that run's pairs are GFS."""
    out = {b: [] for b in buoys}
    for run in runs:
        blend = served_with(run.get("ecmwf_cycle"), run["cycle"])
        for bid in buoys:
            ob = obs.get(bid) or {}; ec = (run["ecmwf"].get(bid) or {}) if blend else {}
            for vt, g in (run["gfs"].get(bid) or {}).items():
                o = ob.get(vt)
                if o is None: continue
                t = _t(vt); lead = (t - run["cycle"]).total_seconds() / 3600
                if not 0 <= lead <= TAPER["zero_h"]: continue
                e = ec.get(vt)
                out[bid].append({"run": run["cycle"], "lead": lead, "t": t, "obs": float(o["hs"]),
                                 "model": g if e is None else 0.5 * (g + e), "basis": "gfs" if e is None else "blend"})
    return out


def taper_factor(ps: list[dict], cycle: datetime, basis: str | None = None) -> dict:
    """Pairs valid in [cycle-72h, cycle) at leads <= 24 h (of that basis, when given); factor None below MIN_TRAIN pairs."""
    tr = [p for p in ps if cycle - timedelta(hours=TRAIN_H) <= p["t"] < cycle and p["lead"] <= TRAIN_LEAD_H and basis in (None, p["basis"])]
    raw = sum(p["obs"] for p in tr) / max(1e-6, sum(p["model"] for p in tr)) if tr else None
    basis = {p["basis"] for p in tr}
    return {"factor": float(np.clip(raw, *CLIP)) if len(tr) >= MIN_TRAIN else None, "factor_raw": raw, "n_train": len(tr),
            "basis": basis.pop() if len(basis) == 1 else "mixed" if basis else "gfs"}


def taper_holdout(ps: list[dict], cycles: list[datetime], served: datetime, basis: str | None = None, until: datetime | None = None) -> dict | None:
    """Causal walk-forward over the archived GFS cycles of the last 21 days: each cycle's factor from pairs strictly
    before it, applied as f ** w(lead) to that cycle's own leads 0-48 h. MAE averaged per UTC valid day. With basis, only
    pairs of that basis count (training and scoring); with until, only pairs valid before it (the gate's day boundary)."""
    end = until or served
    ps = [p for p in ps if basis in (None, p["basis"]) and (until is None or p["t"] < until)]
    train = [p for p in ps if p["lead"] <= TRAIN_LEAD_H]; raw, cor = {}, {}
    for c in cycles:
        if not end - timedelta(days=GATE_WINDOW_D) <= c <= end: continue
        f = taper_factor(train, c)["factor"]
        if f is None: continue
        for p in ps:
            if p["run"] != c: continue
            d = p["t"].date()
            raw.setdefault(d, []).append(abs(p["obs"] - p["model"]))
            cor.setdefault(d, []).append(abs(p["obs"] - p["model"] * f ** taper_weight(p["lead"])))
    if not raw: return None
    return {"days": len(raw), "n": sum(map(len, raw.values())), "raw_mae_m": float(np.mean([np.mean(v) for v in raw.values()])),
            "corrected_mae_m": float(np.mean([np.mean(v) for v in cor.values()]))}


def taper(ps: list[dict], served: datetime, cycles: list[datetime], basis: str | None = None, until: datetime | None = None) -> dict:
    fit = taper_factor(ps, served, basis); hold = taper_holdout(ps, cycles, served, basis, until)
    enabled = fit["factor"] is not None and hold is not None and hold["days"] >= GATE_DAYS and hold["corrected_mae_m"] < GATE_GAIN * hold["raw_mae_m"]
    return {"factor": fit["factor"] if fit["factor"] is not None else 1.0, "factor_raw": fit["factor_raw"] if fit["factor_raw"] is not None else 1.0,
            "n_train": fit["n_train"], "basis": basis or fit["basis"], "enabled": bool(enabled), **TAPER, "holdout": hold}


def tapers(cycle: datetime, basis: str, today: datetime, archive: Path) -> dict[str, dict]:
    """Every buoy's taper for served GFS cycle `cycle`. The archive window starts where the gate's first cycle
    (today - 21 d) needs its training pairs, not at the served cycle: every GFS cycle served in one UTC day then loads the
    same history before today, so the verdict cannot change within the day."""
    since = min(cycle, today) - timedelta(days=GATE_WINDOW_D, hours=TRAIN_H + TRAIN_LEAD_H)
    runs = load_runs(since, cycle, set(BUOY_POSITIONS), archive)
    by = served_pairs(runs, load_obs(since, cycle + timedelta(hours=TAPER["zero_h"]), archive), BUOY_POSITIONS)
    cycles = sorted({r["cycle"] for r in runs})
    return {bid: taper(by[bid], cycle, cycles, basis, today) for bid in BUOY_POSITIONS}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(CACHE_DIR / "calibration"))
    ap.add_argument("--keep-days", type=int, default=14)
    ap.add_argument("--min-pairs", type=int, default=24, help="minimum pairs for bulk diagnostics, in addition to day-block holdout requirements")
    ap.add_argument("--archive", default=str(ARCHIVE_DIR), help="S0 verification archive (nesurf.verification) for the fading correction")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    root = served_root(CACHE_DIR)   # once: the manifest may move on while this runs
    ww3 = json.loads((root / "ww3" / "spots.json").read_text())
    ndbc = json.loads((CACHE_DIR / "ndbc" / "latest.json").read_text())
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    hist_path = out / "history.jsonl"
    history = read_history(hist_path)

    cycle = _t(ww3["cycle"]); window_end = cycle + timedelta(hours=6)
    new_pairs = []
    for b in ww3.get("buoys", []):
        obs = ndbc["buoys"].get(b["id"])
        if not obs or obs.get("status") != "ok": continue
        rows = list(obs.get("history") or [])
        if obs.get("wave_time") and obs.get("wvht_m") is not None:
            rows.append({"t": obs["wave_time"], "wvht_m": obs["wvht_m"], "dpd_s": obs.get("dpd_s"), "mwd_deg": obs.get("mwd_deg")})
        seen = set()
        for r in rows:
            if r.get("wvht_m") is None or r["t"] in seen: continue
            seen.add(r["t"]); when = _t(r["t"])
            if not (cycle <= when <= window_end): continue
            m_hs = interp_model(b["series"], when, "hs")
            if m_hs is None: continue
            new_pairs.append({"buoy": b["id"], "t": r["t"], "cycle": ww3["cycle"], "obs_hs": r["wvht_m"], "model_hs": m_hs,
                              "obs_tp": r.get("dpd_s"), "model_tp": interp_model(b["series"], when, "tp"),
                              "obs_dir": r.get("mwd_deg"), "model_dir": interp_model(b["series"], when, "dp")})
    # Count each observation once, even when it overlaps multiple model cycles.
    key = lambda p: (p["buoy"], p["t"])
    merged = {key(p): p for p in history}; merged.update({key(p): p for p in new_pairs})
    cutoff = datetime.now(timezone.utc) - timedelta(days=a.keep_days)
    pairs = [p for p in merged.values() if cutoff <= _t(p["t"]) <= datetime.now(timezone.utc) + timedelta(minutes=5) and np.isfinite(p["obs_hs"]) and np.isfinite(p["model_hs"]) and p["obs_hs"] >= 0 and p["model_hs"] > 0.1]
    tmp = hist_path.with_name(hist_path.name + ".tmp")   # atomic: a killed run never leaves a torn history behind
    tmp.write_text("".join(json.dumps(p, separators=(",", ":")) + "\n" for p in sorted(pairs, key=lambda p: p["t"]))); os.replace(tmp, hist_path)

    buoys = {}
    for bid in sorted({p["buoy"] for p in pairs}):
        ps = [p for p in pairs if p["buoy"] == bid]
        oh = np.array([p["obs_hs"] for p in ps]); mh = np.array([p["model_hs"] for p in ps])
        ratio = float(oh.mean() / mh.mean()) if mh.mean() > 0 else 1.0
        tp = [(p["obs_tp"], p["model_tp"]) for p in ps if p["obs_tp"] is not None and p["model_tp"] is not None]
        dr = [(p["obs_dir"], p["model_dir"]) for p in ps if p["obs_dir"] is not None and p["model_dir"] is not None]
        dir_bias = float(np.degrees(np.arctan2(np.mean([np.sin(np.radians(o - m)) for o, m in dr]), np.mean([np.cos(np.radians(o - m)) for o, m in dr])))) if dr else None
        days = sorted({p["t"][:10] for p in ps})
        validation = heldout_skill(ps)
        buoys[bid] = {
            "independent_days": len(days), **validation,
            # A bulk buoy correction has not validated the per-partition/nearshore transfer.
            "validated": False, "validation_scope": "bulk_hs_only",
            "n_pairs": len(ps), "low_confidence": len(ps) < a.min_pairs or len(days) < 7 or not validation["bulk_skill_improved"],
            "ratio_hs": round(min(1.6, max(0.6, ratio)), 3), "ratio_hs_raw": round(ratio, 3),
            "obs_hs_mean": round(float(oh.mean()), 2), "model_hs_mean": round(float(mh.mean()), 2),
            "mae_hs": round(float(np.abs(oh - mh).mean()), 2),
            "period_bias_s": round(float(np.mean([o - m for o, m in tp])), 2) if tp else None,
            "dir_bias_deg": round(dir_bias) if dir_bias is not None else None,
            "first": min(p["t"] for p in ps), "last": max(p["t"] for p in ps),
        }
        log.info("%s n=%d obs %.2f m model %.2f m ratio %.2f (%s; transfer unvalidated)", bid, len(ps), oh.mean(), mh.mean(), ratio, "low confidence" if buoys[bid]["low_confidence"] else "bulk holdout improved")

    # Fading correction from the S0 archive (every archived run's buoy series against archived obs), bound to cycle C.
    # What the app shows for this run decides the basis: the blend when it blends the served ECMWF, else GFS alone.
    basis = served_basis(root, ww3["cycle"])
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    for bid, tp in tapers(cycle, basis, today, Path(a.archive)).items():
        buoys.setdefault(bid, {"validated": False, "n_pairs": 0, "low_confidence": True})["taper"] = tp
        h = tp["holdout"] or {}
        log.info("%s taper f=%.3f (raw %.3f, n=%d, %s) holdout %s days n=%s MAE %s -> %s: %s", bid, tp["factor"], tp["factor_raw"], tp["n_train"], tp["basis"],
                 h.get("days", 0), h.get("n", 0), "%.3f" % h["raw_mae_m"] if h else "-", "%.3f" % h["corrected_mae_m"] if h else "-", "enabled" if tp["enabled"] else "off")
    write_json(out / "latest.json", {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "cycle": ww3["cycle"],
        "method": "obs/model Hs ratio over rolling %d-day history of analysis+0-6h pairs, clamped 0.6..1.6" % a.keep_days,
        "taper_method": TAPER_METHOD, "new_pairs_this_run": len(new_pairs), "buoys": buoys,
    }, ndigits=3)
    log.info("wrote %s (%d buoys, %d pairs on file)", out / "latest.json", len(buoys), len(pairs))
    return 0


if __name__ == "__main__":
    sys.exit(main())
