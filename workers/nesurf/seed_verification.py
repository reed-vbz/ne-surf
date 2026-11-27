"""
One-off: seed the S0 verification archive (nesurf.verification) with the 2026-09-30 forecast-accuracy study's
reconstructed history, so the fading buoy correction's walk-forward gate (nesurf.calibrate) can be judged before weeks
of real runs have been archived.

    python -m nesurf.seed_verification --study <scratchpad>/forecast-accuracy

  GFS-Wave  swell-skill/model_hist.csv: atlocn 0.16 deg rebuilt from the NOAA AWS archive, nearest wet cell (the app's
            sampling); 00/12z cycles, leads 0-12 h 3-hourly then 6-hourly to 168 h
            -> runs/<cycle>/ww3-spots.json.gz, a minimal ww3/spots.json: the 6 production buoys, spots []
  ECMWF WAM swell-sources/data/openmeteo/single_ecmwf_wam_<cycle>.json: Open-Meteo single-runs API, one fixed run,
            cell_selection=sea, hourly leads 0-143 h -> runs/<same cycle>/ecmwf-spots.json.gz
  NDBC      swell-skill/ndbc/<buoy>.txt (realtime2 WVHT, DPD, MWD) -> obs/ndbc-YYYY-MM.jsonl at report times;
            calibrate pairs them to hours with the study's rule (verification.hourly_obs)
Seeded runs carry meta "seeded": true and give way to the real run of the same cycle. A real run is never touched.
"""
from __future__ import annotations

import argparse
import csv
import json
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

from .buoys import BUOY_POSITIONS
from .common import ARCHIVE_DIR, haversine_km
from .verification import _t, _utc, append_obs, cycle_key, gz, log_item, put_bytes, put_json, read_meta

log = logging.getLogger("nesurf.seed_verification")
# Location order of the study's Open-Meteo requests (swell-sources/evalcommon.py BUOYS); every item is checked below.
ECMWF_ORDER = ["44013", "44098", "44029", "44030", "44027", "44020", "44097", "44008", "44007", "44090", "44011", "44065", "44025"]
MAX_SNAP_KM = 15


def _num(v: str) -> float | None:
    return float(v) if v not in ("", None) else None


def gfs_docs(path: Path) -> dict[str, dict]:
    """model_hist.csv -> {cycle: minimal ww3/spots.json doc with the production buoys' series}."""
    by = {}
    with path.open(newline="") as f:
        for r in csv.DictReader(f):
            if r["buoy"] in BUOY_POSITIONS:
                by.setdefault(r["cycle"], {}).setdefault(r["buoy"], []).append({"hour": int(r["lead"]), "valid_time": r["valid"], "hs": _num(r["hs"]), "tp": _num(r["tp"]), "dp": _num(r["dp"])})
    return {c: {"cycle": c, "seeded_from": f"{path.name} (GFS-Wave atlocn 0.16 deg, NOAA AWS archive, 2026-09-30 study)", "spots": [],
                "buoys": [{"id": b, "position": {"lat": la, "lon": lo}, "series": sorted(s[b], key=lambda r: r["hour"])} for b, (la, lo) in BUOY_POSITIONS.items() if b in s]}
            for c, s in by.items()}


def ecmwf_doc(path: Path, cycle: str) -> dict | None:
    """One study Open-Meteo ECMWF WAM run file -> an ecmwf/spots.json-shaped doc for the production buoys (spots [])."""
    try: items = json.loads(path.read_text())
    except (OSError, ValueError): return None   # an unavailable run was saved as an error text
    if not isinstance(items, list) or len(items) != len(ECMWF_ORDER): return None
    run, buoys = _t(cycle), []
    for bid, it in zip(ECMWF_ORDER, items):
        if bid not in BUOY_POSITIONS: continue
        la, lo = BUOY_POSITIONS[bid]; snap = haversine_km(la, lo, it["latitude"], it["longitude"])
        if snap > MAX_SNAP_KM: raise ValueError(f"{path.name}: the {bid} item is {snap:.0f} km from the buoy; location order changed?")
        h = it["hourly"]; series = []
        for k, ts in enumerate(h["time"]):
            vt = datetime.fromtimestamp(ts, timezone.utc); lead = int((vt - run).total_seconds() // 3600)
            if lead >= 0: series.append({"hour": lead, "valid_time": vt.strftime("%Y-%m-%dT%H:00:00Z"), "hs": h["wave_height"][k], "tp": h["wave_peak_period"][k], "tm": h["wave_period"][k], "dp": h["wave_direction"][k]})
        buoys.append({"id": bid, "position": {"lat": la, "lon": lo}, "cell": {"lat": it["latitude"], "lon": it["longitude"], "snap_km": round(snap, 1)}, "series": series})
    return {"model": "ECMWF WAM 9 km", "provider": "Open-Meteo", "attribution": "Weather data by Open-Meteo.com (CC BY 4.0); ECMWF WAM",
            "source": "https://single-runs-api.open-meteo.com/v1/forecast models=ecmwf_wam cell_selection=sea forecast_days=6",
            "cycle": cycle, "generated_at": datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(timespec="seconds"),
            "fields": {"hs": {"units": "m"}, "tp": {"units": "s", "long_name": "peak period"}, "tm": {"units": "s", "long_name": "mean period"}, "dp": {"units": "deg", "long_name": "mean direction, from"}},
            "spots": [], "buoys": buoys, "seeded_from": f"{path.name} (2026-09-30 study)"}


def ndbc_rows(path: Path, bid: str) -> list[dict]:
    """NDBC realtime2 standard met .txt -> archive obs rows (WVHT col 8, DPD 9, MWD 11); rows without WVHT skipped."""
    rows = []
    for line in path.read_text().splitlines():
        f = line.split()
        if line.startswith("#") or len(f) < 12 or f[8] == "MM": continue
        t = datetime(int(f[0]), int(f[1]), int(f[2]), int(f[3]), int(f[4]), tzinfo=timezone.utc)
        rows.append({"buoy": bid, "t": t.strftime("%Y-%m-%dT%H:%M:00Z"), "hs": float(f[8]), "tp": None if f[9] == "MM" else float(f[9]), "dp": None if f[11] == "MM" else float(f[11])})
    return rows


def seed_run(cycle: str, doc: dict, ec: dict | None, archive_dir: Path = ARCHIVE_DIR) -> str:
    """'real' (left alone), 'unchanged' or 'seeded'. Only an absent folder or one holding a seeded run is written."""
    folder = archive_dir / "runs" / cycle_key(cycle); meta = read_meta(folder)
    if folder.exists() and not (meta and meta.get("seeded")): return "real"   # a real run, or one mid-write
    files = {"ww3-spots.json.gz": gz(json.dumps(doc, separators=(",", ":")).encode())}
    if ec: files["ecmwf-spots.json.gz"] = gz(json.dumps(ec, separators=(",", ":")).encode())
    if meta and meta.get("ecmwf_cycle") == (ec or {}).get("cycle") and all((folder / n).is_file() and (folder / n).read_bytes() == b for n, b in files.items()): return "unchanged"
    folder.mkdir(parents=True, exist_ok=True)
    for name, data in files.items(): put_bytes(folder / name, data)
    meta = {"gfs_cycle": cycle, "ecmwf_cycle": ec["cycle"] if ec else None, "revision": None, "archived_at": _utc(), "seeded": True,
            "seeded_from": [doc["seeded_from"]] + ([ec["seeded_from"]] if ec else [])}
    put_json(folder / "meta.json", meta)
    log_item(archive_dir, {"kind": "ww3", "gfs_cycle": cycle, "revision": None, "archived_at": meta["archived_at"], "seeded": True})
    if ec: log_item(archive_dir, {"kind": "ecmwf", "gfs_cycle": cycle, "ecmwf_cycle": ec["cycle"], "revision": None, "archived_at": meta["archived_at"], "seeded": True})
    return "seeded"


def seed(study: Path, archive_dir: Path = ARCHIVE_DIR) -> dict:
    skill, sources = study / "swell-skill", study / "swell-sources"
    archive_dir.mkdir(parents=True, exist_ok=True)
    out = {"seeded": [], "unchanged": [], "real": [], "ecmwf": [], "obs_rows": 0}
    for cycle, doc in sorted(gfs_docs(skill / "model_hist.csv").items()):
        ec_path = sources / "data" / "openmeteo" / f"single_ecmwf_wam_{cycle_key(cycle)}.json"
        ec = ecmwf_doc(ec_path, cycle) if ec_path.is_file() else None
        state = seed_run(cycle, doc, ec, archive_dir); out[state].append(cycle)
        if ec and state != "real": out["ecmwf"].append(cycle)
    rows = [r for b in BUOY_POSITIONS if (skill / "ndbc" / f"{b}.txt").is_file() for r in ndbc_rows(skill / "ndbc" / f"{b}.txt", b)]
    out["obs_rows"] = append_obs(rows, archive_dir, seeded=True)
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--study", required=True, help="the study folder holding swell-skill/ and swell-sources/")
    ap.add_argument("--archive", default=str(ARCHIVE_DIR))
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    out = seed(Path(a.study), Path(a.archive))
    log.info("seeded %d runs (%d with ECMWF), %d unchanged, %d real runs left alone %s; %d new obs rows", len(out["seeded"]), len(out["ecmwf"]),
             len(out["unchanged"]), len(out["real"]), out["real"], out["obs_rows"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
