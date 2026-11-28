"""
Fetch the National Weather Service's own nearshore wave model (NWPS, SWAN-based) for the two New
England coastal offices and sample it at every surf spot.

    python -m nesurf.fetch_nwps

Why: GFS-Wave runs on a ~15 km grid, too coarse to see islands, capes and the local wind sea that
decide New England surf. NWPS is run by NWS Boston/Norton (BOX: RI, MA, NH coast) and NWS Gray (GYX:
NH, ME) on kilometre-scale nests, and already publishes hourly shoreline tables we can read as text:

  <base>/er.YYYYMMDD/<office>/HH/CG1/nwps.tHHz.5m_cg1_ripprob.<office>.txt   Hs, Tp, direction and
        rip-current probability at points on the 5 m depth contour (~0.5 km apart)
  <base>/er.YYYYMMDD/<office>/HH/CG1/nwps.tHHz.20m_cg1_runup.<office>.txt    Hs, Tp, setup, runup and
        total water level, from the 20 m contour projected to the shoreline

Each table holds every point's full run (145 hourly steps, 6 days) as consecutive rows:
  DATE (YYYYMMDD.HHMM, UTC)  Xp (lon, 0..360)  Yp (lat)  values...

No GRIB decoding is needed. Writes public/cache/nwps/spots.json. A spot gets the nearest point on
each contour within --max-km, choosing whichever office has the closer point; spots with no point
(currently the Narragansett Bay and Buzzards Bay breaks) are listed under "missing" and keep using
GFS-Wave.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import re
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

from .common import CACHE_DIR, head_ok, load_spots, make_session, write_json

log = logging.getLogger("nesurf.fetch_nwps")

BASE = "https://nomads.ncep.noaa.gov/pub/data/nccf/com/nwps/prod"
OFFICES = ("box", "gyx")
TABLES = {
    # key: (file stem, column names after DATE Xp Yp)
    "5m": ("5m_cg1_ripprob", ("rip_prob", "hs", "tp", "dir_sn", "tide", "event")),
    "20m": ("20m_cg1_runup", ("hs", "tp", "slope", "twl", "twl95", "twl05", "runup", "runup95", "runup05", "setup")),
}
# fields kept in the merged per-spot series (prefixed by contour)
KEEP = {"5m": ("hs", "tp", "dir_sn", "rip_prob"), "20m": ("hs", "tp", "setup", "runup", "twl")}


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = math.pi / 180
    x = (lon2 - lon1) * r * math.cos((lat1 + lat2) / 2 * r)
    y = (lat2 - lat1) * r
    return 6371.0 * math.hypot(x, y)


def parse_time(s: str) -> str:
    """'20261126.0100' -> '2026-11-26T01:00:00Z'."""
    d, hm = s.split(".")
    return datetime.strptime(d + hm.ljust(4, "0"), "%Y%m%d%H%M").replace(tzinfo=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _num(v: str) -> float | None:
    try:
        x = float(v)
    except ValueError:
        return None
    if not math.isfinite(x) or x <= -90 or x >= 9000:  # SWAN exception values
        return None
    return x


@dataclass
class Point:
    lat: float
    lon: float
    rows: list[dict[str, Any]] = field(default_factory=list)


def parse_table(lines: Iterable[str], columns: tuple[str, ...], keep_point=lambda lat, lon: True) -> dict[tuple[float, float], Point]:
    """Parse an NWPS shoreline table. Only points for which keep_point(lat, lon) is true keep their rows."""
    points: dict[tuple[float, float], Point] = {}
    wanted: dict[tuple[float, float], bool] = {}
    for line in lines:
        if not line or line.startswith("%"):
            continue
        c = line.split()
        if len(c) < 3 + len(columns):
            continue
        key = (round(float(c[2]), 4), round(float(c[1]) - 360.0 if float(c[1]) > 180 else float(c[1]), 4))
        if key not in wanted:
            wanted[key] = bool(keep_point(*key))
            if wanted[key]:
                points[key] = Point(lat=key[0], lon=key[1])
        if not wanted[key]:
            continue
        row: dict[str, Any] = {"t": parse_time(c[0])}
        for name, v in zip(columns, c[3:3 + len(columns)]):
            row[name] = _num(v)
        points[key].rows.append(row)
    for key in wanted:  # keep coordinates of every point so nearest-point search sees them all
        points.setdefault(key, Point(lat=key[0], lon=key[1]))
    return points


def nearest(points: dict[tuple[float, float], Point], lat: float, lon: float) -> tuple[Point, float] | None:
    best = None
    for p in points.values():
        d = km(lat, lon, p.lat, p.lon)
        if best is None or d < best[1]:
            best = (p, d)
    return best


# ---------------------------------------------------------------- discovery

_DIR = re.compile(r'href="([^"?/][^"]*)/"')
_FILE = re.compile(r'href="([^"?/][^"]*[^/])"')


def latest_cycle(session, office: str, now: datetime) -> tuple[str, str] | None:
    """Newest (YYYYMMDD, HH) for which both shoreline tables exist.

    Reads the NOMADS directory listings first. Listings have come back empty from some hosts (forecast-accuracy-plan
    S5), so when a day's listing is empty or refused, it falls back to building the file names for 18/12/06/00z and
    asking for each with HEAD."""
    for back in range(0, 3):
        day = (now - timedelta(days=back)).strftime("%Y%m%d")
        r = session.get(f"{BASE}/er.{day}/{office}/", timeout=30)
        hours = sorted((h for h in _DIR.findall(r.text) if h.isdigit()), reverse=True) if r.status_code == 200 else []
        for hh in hours:
            cg = session.get(f"{BASE}/er.{day}/{office}/{hh}/CG1/", timeout=30)
            if cg.status_code != 200:
                continue
            files = set(_FILE.findall(cg.text))
            if all(f"nwps.t{hh}z.{stem}.{office}.txt" in files for stem, _ in TABLES.values()):
                return day, hh
        if not hours:
            for hh in ("18", "12", "06", "00"):
                if (now - timedelta(days=back)).date() == now.date() and int(hh) > now.hour:
                    continue
                if all(head_ok(session, table_url(day, hh, office, c)) for c in TABLES):
                    return day, hh
    return None


def table_url(day: str, hh: str, office: str, contour: str) -> str:
    stem = TABLES[contour][0]
    return f"{BASE}/er.{day}/{office}/{hh}/CG1/nwps.t{hh}z.{stem}.{office}.txt"


# ---------------------------------------------------------------- assembly

def build(spots: list[dict[str, Any]], tables: dict[str, dict[str, dict[tuple[float, float], Point]]],
          cycles: dict[str, str], max_km: float) -> dict[str, Any]:
    """tables[office][contour] -> points. Returns the spots.json payload body."""
    out_spots: dict[str, Any] = {}
    missing: list[str] = []
    for s in spots:
        lat, lon = s["location"]["lat"], s["location"]["lon"]
        chosen: dict[str, tuple[str, Point, float]] = {}
        for contour in TABLES:
            best = None
            for office, by_contour in tables.items():
                pts = by_contour.get(contour)
                if not pts:
                    continue
                hit = nearest(pts, lat, lon)
                if hit and hit[1] <= max_km and hit[0].rows and (best is None or hit[1] < best[2]):
                    best = (office, hit[0], hit[1])
            if best:
                chosen[contour] = best
        if not chosen:
            missing.append(s["id"])
            continue
        series: dict[str, dict[str, Any]] = {}
        for contour, (office, p, _) in chosen.items():
            for r in p.rows:
                row = series.setdefault(r["t"], {"t": r["t"]})
                for k in KEEP[contour]:
                    row[f"{k}_{contour}"] = r.get(k)
        out_spots[s["id"]] = {
            "points": {c: {"office": o, "cycle": cycles[o], "lat": p.lat, "lon": p.lon, "dist_km": round(d, 2)}
                       for c, (o, p, d) in chosen.items()},
            "series": [series[t] for t in sorted(series)],
        }
    return {"spots": out_spots, "missing": missing}


def keep_near(spots: list[dict[str, Any]], max_km: float):
    locs = [(s["location"]["lat"], s["location"]["lon"]) for s in spots]
    return lambda lat, lon: any(km(lat, lon, a, b) <= max_km for a, b in locs)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(CACHE_DIR / "nwps" / "spots.json"))
    ap.add_argument("--max-km", type=float, default=2.5, help="farthest contour point a spot may use")
    ap.add_argument("--force", action="store_true", help="rebuild even when every office's cycle is unchanged")
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    spots = load_spots()
    session = make_session()
    now = datetime.now(timezone.utc)
    keep = keep_near(spots, a.max_km)
    tables: dict[str, dict[str, dict]] = {}
    cycles: dict[str, str] = {}
    sources: dict[str, Any] = {}
    out_path = Path(a.out)
    try:
        have = {o: v["cycle"] for o, v in json.loads(out_path.read_text())["offices"].items()}
    except (OSError, ValueError, KeyError, TypeError):
        have = {}
    found: dict[str, tuple[str, str]] = {}
    for office in OFFICES:
        cyc = latest_cycle(session, office, now)
        if not cyc:
            log.warning("%s: no complete NWPS cycle in the last 3 days", office)
            continue
        found[office] = cyc
    latest = {o: datetime.strptime(d + h, "%Y%m%d%H").replace(tzinfo=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") for o, (d, h) in found.items()}
    if latest and latest == have and not a.force:
        log.info("NWPS unchanged (%s); nothing to do", latest)
        return 0
    for office, (day, hh) in found.items():
        cycles[office] = latest[office]
        tables[office] = {}
        sources[office] = {"cycle": cycles[office], "files": {}}
        for contour, (_, cols) in TABLES.items():
            url = table_url(day, hh, office, contour)
            r = session.get(url, timeout=120, stream=True)
            if r.status_code != 200:
                log.warning("%s %s: HTTP %s", office, contour, r.status_code)
                continue
            pts = parse_table((l.decode("ascii", "replace") for l in r.iter_lines()), cols, keep)
            tables[office][contour] = pts
            sources[office]["files"][contour] = url
            log.info("%s %s %s: %d points, %d near a spot", office, cycles[office], contour, len(pts), sum(1 for p in pts.values() if p.rows))
    if not tables:
        log.error("no NWPS data fetched; leaving any previous cache in place")
        return 1

    body = build(spots, tables, cycles, a.max_km)
    payload = {
        "generated_at": now.isoformat(timespec="seconds"),
        "source": "NWS Nearshore Wave Prediction System (SWAN), shoreline tables, NOMADS",
        "units": {"hs": "m", "tp": "s", "dir_sn": "deg from shore-normal", "rip_prob": "%", "setup": "m", "runup": "m", "twl": "m above MSL"},
        "contours": {"5m": "5 m depth contour (rip-current table)", "20m": "20 m contour projected to shore (runup table)"},
        "offices": sources,
        **body,
    }
    n = write_json(out_path, payload, ndigits=3)
    log.info("wrote %s (%d spots, %d missing: %s; %d bytes)", a.out, len(body["spots"]), len(body["missing"]), ", ".join(body["missing"]), n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
