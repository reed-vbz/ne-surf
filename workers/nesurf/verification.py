"""
S0 verification archive: keep every served forecast run and every buoy reading, so a correction can be scored
walk-forward (runs/ keeps only 3 runs, ndbc/latest.json 24 h, NDBC realtime2 about 45 days).

    verification.archive(current_root(), CACHE_DIR / "ndbc/latest.json", ARCHIVE_DIR)   # refresh_forecast, every loop

ARCHIVE_DIR (NESURF_ARCHIVE_DIR, default workers/.verification) is never pruned, and nothing here deletes a file.
  runs/<GFS cycle YYYYMMDDHH>/ww3-spots.json.gz    the served run's ww3/spots.json bytes, gzipped as they are
                             /ecmwf-spots.json.gz  the ecmwf/spots.json served with that GFS run (only one the app
                                                   blends: within 12 h of it, fetch_ecmwf.served_with); a newer ECMWF
                                                   run swapped in while it is still served replaces it
                             /meta.json            {gfs_cycle, ecmwf_cycle|null, revision, archived_at}, written last
  obs/ndbc-YYYY-MM.jsonl   append-only {buoy, t (NDBC report time), hs m, tp s (DPD), dp deg from (MWD)}, unique on (buoy, t)
  index.jsonl              one line per archived item
A run seeded from the 2026-09-30 study (meta "seeded": true, nesurf.seed_verification) is replaced by the real run of
the same cycle; its files move to runs/<cycle>/seeded/. stdlib only; readers for nesurf.calibrate at the bottom.
"""
from __future__ import annotations

import gzip
import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .common import ARCHIVE_DIR
from .fetch_ecmwf import served_with

OBS_KEYS = ("buoy", "t", "hs", "tp", "dp")
RUN_FILES = ("ww3-spots.json.gz", "ecmwf-spots.json.gz", "meta.json")


def _utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _t(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def cycle_key(cycle: str) -> str:
    """'2026-09-30T12:00:00Z' -> '2026093012', the runs/ folder name."""
    return _t(cycle).strftime("%Y%m%d%H")


def put_bytes(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + ".tmp"); tmp.write_bytes(data); os.replace(tmp, path)


def put_json(path: Path, obj: dict) -> None:
    put_bytes(path, json.dumps(obj, separators=(",", ":")).encode())


def gz(raw: bytes) -> bytes:
    return gzip.compress(raw, mtime=0)   # same bytes -> same file (the seeder compares them)


def read_meta(folder: Path) -> dict | None:
    try: return json.loads((folder / "meta.json").read_text())
    except (OSError, ValueError): return None


def log_item(archive_dir: Path, item: dict) -> None:
    with (archive_dir / "index.jsonl").open("a") as f: f.write(json.dumps(item, separators=(",", ":")) + "\n")


def _retire_seeded(folder: Path) -> None:
    keep = folder / "seeded"; keep.mkdir(exist_ok=True)
    for name in RUN_FILES:
        if (folder / name).exists(): os.replace(folder / name, keep / name)


def archive_run(run_root: Path, archive_dir: Path = ARCHIVE_DIR) -> dict:
    """Archive the served run once per GFS cycle; its ECMWF again only when a newer ECMWF run was swapped in.
    A repeat call reads ww3/index.json and meta.json and stats ecmwf/spots.json, nothing more."""
    src = run_root / "ww3" / "spots.json"
    if not src.is_file(): return {"ww3": "missing"}
    try: cycle = json.loads((run_root / "ww3" / "index.json").read_text())["cycle"]
    except (OSError, ValueError, KeyError): cycle = json.loads(src.read_bytes())["cycle"]
    folder = archive_dir / "runs" / cycle_key(cycle); meta = read_meta(folder)
    revision = run_root.name if run_root.parent.name == "runs" else None
    out = {"gfs_cycle": cycle, "ww3": "kept", "ecmwf": "none"}
    if meta is None or meta.get("seeded"):
        raw = src.read_bytes()
        if json.loads(raw).get("cycle") != cycle: raise ValueError(f"ww3 index and spots cycles differ in {run_root}")
        folder.mkdir(parents=True, exist_ok=True)
        if meta: _retire_seeded(folder)
        put_bytes(folder / "ww3-spots.json.gz", gz(raw))
        meta = {"gfs_cycle": cycle, "ecmwf_cycle": None, "revision": revision, "archived_at": _utc()}
        put_json(folder / "meta.json", meta)
        log_item(archive_dir, {"kind": "ww3", "gfs_cycle": cycle, "revision": revision, "archived_at": meta["archived_at"]})
        out["ww3"] = "archived"
    ec = run_root / "ecmwf" / "spots.json"
    if ec.is_file():
        st = ec.stat(); sig = [st.st_size, st.st_mtime_ns]   # an unchanged file is never parsed again
        if meta.get("ecmwf_sig") != sig:
            raw = ec.read_bytes(); ec_cycle = json.loads(raw)["cycle"]
            # One the app does not blend (> 12 h from this GFS cycle) was not served with it: never archived as if it were,
            # so it can never replace the ECMWF that was.
            if served_with(ec_cycle, cycle) and (meta.get("ecmwf_cycle") is None or ec_cycle > meta["ecmwf_cycle"]):
                put_bytes(folder / "ecmwf-spots.json.gz", gz(raw))
                meta.update(ecmwf_cycle=ec_cycle, ecmwf_archived_at=_utc())
                log_item(archive_dir, {"kind": "ecmwf", "gfs_cycle": cycle, "ecmwf_cycle": ec_cycle, "revision": revision, "archived_at": meta["ecmwf_archived_at"]})
                out["ecmwf"] = "archived"
            meta["ecmwf_sig"] = sig; put_json(folder / "meta.json", meta)
    out["ecmwf_cycle"] = meta.get("ecmwf_cycle")
    return out


def obs_rows(ndbc: dict) -> list[dict]:
    """ndbc/latest.json -> {buoy,t,hs,tp,dp} rows: history plus the latest wave reading of every status=="ok" buoy."""
    rows = []
    for bid, b in sorted((ndbc.get("buoys") or {}).items()):
        if not isinstance(b, dict) or b.get("status") != "ok": continue
        hist = list(b.get("history") or [])
        if b.get("wave_time") and b.get("wvht_m") is not None:
            hist.append({"t": b["wave_time"], "wvht_m": b["wvht_m"], "dpd_s": b.get("dpd_s"), "mwd_deg": b.get("mwd_deg")})
        rows += [{"buoy": bid, "t": r["t"], "hs": r["wvht_m"], "tp": r.get("dpd_s"), "dp": r.get("mwd_deg")} for r in hist if r.get("t") and r.get("wvht_m") is not None]
    return rows


def _jsonl(text: str) -> list[dict]:
    out = []
    for line in text.splitlines():
        try: r = json.loads(line)
        except ValueError: continue   # a torn line from an interrupted append
        if isinstance(r, dict): out.append(r)
    return out


def append_obs(rows: list[dict], archive_dir: Path = ARCHIVE_DIR, **item) -> int:
    """Append the rows not archived yet, unique on (buoy, t), one file per UTC month. Returns rows written."""
    by_month, written = {}, 0
    for r in rows: by_month.setdefault(r["t"][:7], []).append(r)
    for month, rs in sorted(by_month.items()):
        path = archive_dir / "obs" / f"ndbc-{month}.jsonl"
        text = path.read_text() if path.is_file() else ""
        seen = {(r.get("buoy"), r.get("t")) for r in _jsonl(text)}; new = []
        for r in sorted(rs, key=lambda r: (r["t"], r["buoy"])):
            if (r["buoy"], r["t"]) not in seen: seen.add((r["buoy"], r["t"])); new.append(r)
        if not new: continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a") as f:
            f.write(("\n" if text and not text.endswith("\n") else "") + "".join(json.dumps({k: r.get(k) for k in OBS_KEYS}, separators=(",", ":")) + "\n" for r in new))
        log_item(archive_dir, {"kind": "obs", "file": f"obs/{path.name}", "rows": len(new), "archived_at": _utc(), **item})
        written += len(new)
    return written


def archive(run_root: Path, ndbc_latest: Path, archive_dir: Path = ARCHIVE_DIR) -> dict:
    """Idempotent and cheap when nothing is new. Runs and observations are archived independently: a failure in one
    still archives the other, then re-raises for the caller to log."""
    archive_dir.mkdir(parents=True, exist_ok=True)
    out, err = {}, None
    try: out.update(archive_run(Path(run_root), archive_dir))
    except Exception as e: err = e
    try: out["obs_rows"] = append_obs(obs_rows(json.loads(Path(ndbc_latest).read_text())), archive_dir) if Path(ndbc_latest).is_file() else 0
    except Exception as e: err = err or e
    if err is not None: raise err
    return out


# ---------------------------------------------------------------- readers (nesurf.calibrate)

def _buoy_hs(path: Path, buoys) -> dict[str, dict[str, float]]:
    doc = json.loads(gzip.decompress(path.read_bytes()))
    return {b["id"]: {r["valid_time"]: float(r["hs"]) for r in b.get("series") or [] if isinstance(r.get("hs"), (int, float)) and math.isfinite(r["hs"])}
            for b in doc.get("buoys") or [] if b.get("id") in buoys}


def load_runs(since: datetime, until: datetime, buoys, archive_dir: Path = ARCHIVE_DIR) -> list[dict]:
    """Complete archived runs with since <= GFS cycle <= until, buoy Hs only:
    [{cycle, seeded, ecmwf_cycle, gfs: {buoy: {valid_time: hs}}, ecmwf: {...}}], oldest first."""
    runs, root = [], archive_dir / "runs"
    for folder in sorted(root.iterdir()) if root.is_dir() else []:
        if not (folder.is_dir() and len(folder.name) == 10 and folder.name.isdigit()): continue
        cycle = datetime.strptime(folder.name, "%Y%m%d%H").replace(tzinfo=timezone.utc)
        meta = read_meta(folder) if since <= cycle <= until else None
        if meta is None: continue
        try: gfs = _buoy_hs(folder / "ww3-spots.json.gz", buoys)
        except (OSError, ValueError, KeyError, TypeError): continue
        try: ec = _buoy_hs(folder / "ecmwf-spots.json.gz", buoys) if meta.get("ecmwf_cycle") else {}
        except (OSError, ValueError, KeyError, TypeError): ec = {}
        runs.append({"cycle": cycle, "seeded": bool(meta.get("seeded")), "ecmwf_cycle": meta.get("ecmwf_cycle") if ec else None, "gfs": gfs, "ecmwf": ec})
    return runs


def hourly_obs(rows: list[dict]) -> dict[str, dict[str, dict]]:
    """Reports -> {buoy: {'YYYY-MM-DDTHH:00:00Z': row}}: the report nearest each hour within +-30 min, a tie going to the
    later report (the 2026-09-30 study's rule, swell-sources/evalcommon.py load_obs, which reads newest rows first)."""
    best = {}
    for r in rows:
        t = _t(r["t"]); h = (t + timedelta(minutes=30)).replace(minute=0, second=0, microsecond=0)
        k = (r["buoy"], h.strftime("%Y-%m-%dT%H:00:00Z")); rank = (abs((t - h).total_seconds()), -t.timestamp())
        if k not in best or rank < best[k][0]: best[k] = (rank, r)
    out = {}
    for (bid, hour), (_, r) in best.items(): out.setdefault(bid, {})[hour] = r
    return out


def load_obs(since: datetime, until: datetime, archive_dir: Path = ARCHIVE_DIR) -> dict[str, dict[str, dict]]:
    """Archived observations reported in [since - 30 min, until + 30 min], paired to hours by hourly_obs."""
    lo, hi = since - timedelta(minutes=30), until + timedelta(minutes=30)
    months = sorted({(lo + timedelta(days=d)).strftime("%Y-%m") for d in range((hi - lo).days + 1)} | {hi.strftime("%Y-%m")})
    rows = []
    for month in months:
        path = archive_dir / "obs" / f"ndbc-{month}.jsonl"
        if not path.is_file(): continue
        for r in _jsonl(path.read_text()):
            try: ok = isinstance(r.get("hs"), (int, float)) and math.isfinite(r["hs"]) and r["hs"] >= 0 and lo <= _t(r["t"]) <= hi
            except (KeyError, TypeError, ValueError): ok = False
            if ok: rows.append(r)
    return hourly_obs(rows)
