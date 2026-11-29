"""
GEFS-Wave ensemble spread (31 members) at every spot's offshore_sample_point: forecast-accuracy-plan step S6.

    python -m nesurf.fetch_gefs                 # newest complete cycle, 0-240 h every 6 h
    python -m nesurf.fetch_gefs --hours 0:384:6

Why: RMSE roughly doubles from 48 h to 120 h, and storm peaks at 96-168 h arrived 15-20 h off. The ensemble spread
says when a day is uncertain. Only the spread is fetched: the ensemble MEAN ran 0.19-0.21 m high at every lead in the
2026-09-30 study, so it is never shown and never used as a centre (lib/secondOpinions.ts centres on the served Hs).

Source: AWS open data, s3://noaa-gefs-pds/gefs.YYYYMMDD/HH/wave/gridded/gefs.wave.tHHz.spread.global.0p25.fFFF.grib2,
byte-ranged through its .idx so only HTSGW (Hs) and PERPW (peak period) are read (~0.7 MB per step). Cycles 00/06/12/18.

Writes <cache>/gefs/spots.json  {cycle, generated_at, spots: {id: [{t, lead_h, hs_spread, tp_spread}]}}.
Skips the download when that file already holds the newest complete cycle.
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .common import CACHE_DIR, NE_BBOX, decode_grib_messages, head_ok, load_spots, make_session, nearest_wet_cell, parse_hours, write_json

log = logging.getLogger("nesurf.fetch_gefs")

BASE = "https://noaa-gefs-pds.s3.amazonaws.com"
IDX_FIELDS = ("HTSGW", "PERPW")                          # names in the NCEP .idx
SHORT = {"swh": "hs_spread", "perpw": "tp_spread"}      # the same fields as eccodes names them


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def spread_url(cycle: datetime, fh: int) -> str:
    d, hh = cycle.strftime("%Y%m%d"), cycle.strftime("%H")
    return f"{BASE}/gefs.{d}/{hh}/wave/gridded/gefs.wave.t{hh}z.spread.global.0p25.f{fh:03d}.grib2"


def parse_ncep_idx(text: str) -> list[tuple[int, int | None, str]]:
    """NCEP .idx -> [(offset, length or None for the last message, variable)]."""
    rows = []
    for line in text.strip().splitlines():
        p = line.split(":")
        if len(p) >= 4:
            rows.append((int(p[1]), p[3]))
    return [(off, (rows[i + 1][0] - off) if i + 1 < len(rows) else None, var) for i, (off, var) in enumerate(rows)]


def latest_cycle(now: datetime, probe, every_h: int = 6, back_h: int = 48) -> datetime | None:
    t = now.replace(minute=0, second=0, microsecond=0)
    t -= timedelta(hours=t.hour % every_h)
    for _ in range(back_h // every_h + 1):
        if probe(t):
            return t
        t -= timedelta(hours=every_h)
    return None


def ranged(session, url: str, spans: list[tuple[int, int | None]]) -> bytes:
    data = b""
    for off, length in spans:
        rng = f"bytes={off}-" if length is None else f"bytes={off}-{off + length - 1}"
        r = session.get(url, headers={"Range": rng}, timeout=90)
        r.raise_for_status()
        data += r.content
    return data


def sample(spots: list[dict[str, Any]], msgs: list[dict[str, Any]]) -> dict[str, dict[str, float | None]]:
    out: dict[str, dict[str, float | None]] = {s["id"]: {} for s in spots}
    for m in msgs:
        name = SHORT.get(m["shortName"])
        if not name:
            continue
        wet = np.isfinite(m["values"])
        for s in spots:
            p = s["offshore_sample_point"]
            hit = nearest_wet_cell(p["lat"], p["lon"], m["lat"], m["lon"], wet)
            out[s["id"]][name] = None if hit is None else float(m["values"][hit[0], hit[1]])
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(CACHE_DIR / "gefs" / "spots.json"))
    ap.add_argument("--hours", default="0:240:6")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    hours = parse_hours(a.hours)
    session = make_session()
    now = datetime.now(timezone.utc)
    cycle = latest_cycle(now, lambda c: head_ok(session, spread_url(c, hours[-1]) + ".idx"))
    if cycle is None:
        log.error("no complete GEFS-Wave cycle in the last 48 h")
        return 1
    out = Path(a.out)
    try:
        if json.loads(out.read_text())["cycle"] == iso(cycle) and not a.force:
            log.info("GEFS-Wave %s already fetched", iso(cycle))
            return 0
    except (OSError, ValueError, KeyError, TypeError):
        pass

    spots = load_spots()
    rows: dict[str, list[dict[str, Any]]] = {s["id"]: [] for s in spots}
    for fh in hours:
        url = spread_url(cycle, fh)
        try:
            idx = session.get(url + ".idx", timeout=30)
            idx.raise_for_status()
            spans = [(o, l) for o, l, v in parse_ncep_idx(idx.text) if v in IDX_FIELDS]
            vals = sample(spots, decode_grib_messages(ranged(session, url, spans), NE_BBOX))
        except Exception as e:  # one missing step must not lose the rest
            log.warning("f%03d: %s", fh, e)
            continue
        t = iso(cycle + timedelta(hours=fh))
        for sid, d in vals.items():
            rows[sid].append({"t": t, "lead_h": fh, **d})
    if not any(rows.values()):
        log.error("no GEFS-Wave steps decoded; previous file kept")
        return 1
    n = write_json(out, {
        "cycle": iso(cycle), "generated_at": now.isoformat(timespec="seconds"),
        "source": "NOAA GEFS-Wave 31-member ensemble spread (standard deviation), AWS open data",
        "units": {"hs_spread": "m", "tp_spread": "s"},
        "note": "spread only; the ensemble mean runs ~0.2 m high and is deliberately not stored",
        "spots": rows,
    }, ndigits=2)
    log.info("wrote %s (%s, %d steps, %d bytes)", out, iso(cycle), len(hours), n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
