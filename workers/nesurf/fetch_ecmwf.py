"""
Fetch ECMWF WAM 9 km wave forecasts (Open-Meteo model ecmwf_wam) at every spot's offshore_sample_point and at the
verification buoys (buoys.VERIFY_BUOYS), one model run per file.

    python -m nesurf.fetch_ecmwf                    # newest settled 00/12z run
    python -m nesurf.fetch_ecmwf --run 2026093012   # pin a run (UTC, YYYYMMDDHH; the single-runs archive starts 2026-04-02)

Open-Meteo free tier: non-commercial use only, under 10,000 calls/day. Data are CC BY 4.0: credit "Weather data by
Open-Meteo.com" with a link wherever they are shown, link the licence, and say they were changed (the app blends them
with GFS-Wave). Upstream: ECMWF open data, CC BY 4.0.

  run       https://marine-api.open-meteo.com/data/ecmwf_wam/static/meta.json  (metadata; not counted as an API call)
            last_run_initialisation_time / last_run_availability_time. Open-Meteo's servers are eventually consistent
            and it asks for 10 minutes after availability before relying on a run. Runs are 6-hourly; only 00/12z are
            used (the runs the 2026-09-30 study scored; the 06/18z horizon on Open-Meteo is unverified).
  primary   https://single-runs-api.open-meteo.com/v1/forecast?models=ecmwf_wam&run=YYYY-MM-DDTHH:MM&forecast_days=8
            One fixed run; the time axis starts at the run (lead 0), 192 hourly steps (live 2026-09-30).
            A run it does not hold yet comes back as HTTP 200 with a plain-text "modelRunUnavailable" stream, so the
            body must parse as JSON before anything else is trusted.
  fallback  https://marine-api.open-meteo.com/v1/marine?models=ecmwf_wam&forecast_days=9&past_days=1
            Documented, but stitched from the latest runs and silent about which one: accepted only when meta.json
            names the requested run both before and after the request. Hours before the run are dropped (the axis
            starts at 00z the day before, so a 12z run is still whole just after midnight UTC). Live 2026-09-30 for the
            12z run: 240 steps from 09-29 00z, same cells as the single run, Hs within 0.01 m of it.

Both: hourly=wave_height,wave_peak_period,wave_period,wave_direction; cell_selection=sea (nearest sea cell of the O1280
reduced Gaussian grid: 1.4-6.1 km from the spot/buoy points, live 2026-09-30); timeformat=unixtime (UTC epoch s); every
point in ONE request (a JSON list in request order; 41 locations, ~740 KB file, ~72 KB gzipped). The swell/wind-sea
partitions are always null for ecmwf_wam, so they are not requested.

Output (CACHE_DIR/ecmwf/spots.json): per spot and per verification buoy the snapped cell and hourly records
{hour: lead from the ECMWF run, valid_time, hs, tp (peak), tm (mean), dp (mean, FROM)}, lead 0..MAX_LEAD, null = no data.
"""
from __future__ import annotations

import argparse
import logging
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests
from requests.adapters import HTTPAdapter

from .buoys import VERIFY_BUOYS
from .common import CACHE_DIR, USER_AGENT, haversine_km, load_spots, make_session, write_json

log = logging.getLogger("nesurf.ecmwf")

MODEL = "ecmwf_wam"
META_URL = f"https://marine-api.open-meteo.com/data/{MODEL}/static/meta.json"
SINGLE_RUN_URL = "https://single-runs-api.open-meteo.com/v1/forecast"
MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"
VARS = {"wave_height": "hs", "wave_peak_period": "tp", "wave_period": "tm", "wave_direction": "dp"}
FIELDS = {"hs": {"units": "m"}, "tp": {"units": "s", "long_name": "peak period"},
          "tm": {"units": "s", "long_name": "mean period"}, "dp": {"units": "deg", "long_name": "mean direction, from"}}
COMMON = {"hourly": ",".join(VARS), "models": MODEL, "cell_selection": "sea", "timeformat": "unixtime"}
SINGLE_RUN_PARAMS = {**COMMON, "forecast_days": 8}
MARINE_PARAMS = {**COMMON, "forecast_days": 9, "past_days": 1}
ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0); ECMWF WAM"
RUN_HOURS = (0, 12)
SETTLE_S = 600      # Open-Meteo: wait 10 min after last_run_availability_time
MAX_CYCLE_GAP_H = 12   # the app blends ECMWF only within 12 h of the GFS-Wave cycle (lib/cache.ts acceptEcmwf); every worker uses served_with
MIN_LEAD = 180      # a run MAX_CYCLE_GAP_H older than the GFS-Wave cycle must still reach its f168
MAX_LEAD = 191      # forecast_days=8 from the run = 192 hourly steps; the fallback is trimmed to the same axis
HS_MAX_M = 25.0     # beyond this a value is a bad decode, not a storm


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:00:00Z")


def served_with(ecmwf_cycle: str | datetime | None, gfs_cycle: str | datetime | None) -> bool:
    """True when the app blends this ECMWF run with this GFS-Wave cycle: |ECMWF - GFS| <= MAX_CYCLE_GAP_H (lib/cache.ts
    acceptEcmwf). Outside it, or with a cycle missing or unreadable, the app shows GFS-Wave alone."""
    try:
        e, g = (c if isinstance(c, datetime) else datetime.fromisoformat(c.replace("Z", "+00:00")) for c in (ecmwf_cycle, gfs_cycle))
        return abs(e - g) <= timedelta(hours=MAX_CYCLE_GAP_H)
    except (AttributeError, TypeError, ValueError):
        return False


def meta_session() -> requests.Session:
    """For a meta.json read inside a long-lived process (the --watch loop): no urllib3 retries, so a 429/503 with
    Retry-After fails at once instead of sleeping (urllib3 honours up to 6 h). The read's 20 s timeout bounds it; the
    caller's own backoff decides when to ask again."""
    s = requests.Session()
    for prefix in ("https://", "http://"):
        s.mount(prefix, HTTPAdapter(max_retries=0))
    s.headers["User-Agent"] = USER_AGENT
    return s


def read_meta(session: requests.Session) -> dict[str, Any]:
    r = session.get(META_URL, timeout=20)
    r.raise_for_status()
    return r.json()


def latest_run(session: requests.Session, now: datetime | None = None) -> datetime:
    """Newest settled 00/12z run: the newest run once SETTLE_S past its availability, else the one before; then back
    6 h at a time to 00z or 12z."""
    now = now or datetime.now(timezone.utc)
    meta = read_meta(session)
    run = datetime.fromtimestamp(meta["last_run_initialisation_time"], timezone.utc)
    if run.minute or run.second or run.hour % 6:
        raise RuntimeError(f"unexpected ECMWF run time {run.isoformat()} in meta.json")
    if now.timestamp() < meta["last_run_availability_time"] + SETTLE_S:
        run -= timedelta(hours=6)   # the newest run is still propagating; the one before it has been out for hours
    while run.hour not in RUN_HOURS:
        run -= timedelta(hours=6)
    return run


def request(session: requests.Session, url: str, params: dict[str, Any], n: int) -> list[dict[str, Any]]:
    r = session.get(url, params=params, timeout=120)
    if r.status_code != 200:
        raise RuntimeError(f"HTTP {r.status_code} from {url}: {r.text[:200]!r}")
    try:
        items = r.json()
    except ValueError:   # e.g. "Unexpected error while streaming data: modelRunUnavailable(...)" with HTTP 200
        raise RuntimeError(f"not JSON from {url}: {r.text[:200]!r}") from None
    if isinstance(items, dict):
        if items.get("error"):
            raise RuntimeError(f"{url}: {items.get('reason')}")
        items = [items]   # a single location comes back as one object
    if not isinstance(items, list) or len(items) != n:
        raise RuntimeError(f"expected {n} locations from {url}, got {len(items) if isinstance(items, list) else type(items).__name__}")
    return items


def fetch_single_run(session: requests.Session, run: datetime, points: list[tuple[float, float]]) -> list[dict[str, Any]]:
    params = {**point_params(points), **SINGLE_RUN_PARAMS, "run": run.strftime("%Y-%m-%dT%H:%M")}
    items = request(session, SINGLE_RUN_URL, params, len(points))
    t0 = int(run.timestamp())
    for k, item in enumerate(items):
        first = ((item.get("hourly") or {}).get("time") or [None])[0]
        if first != t0:
            raise RuntimeError(f"location {k}: axis starts at {first}, not at the {iso(run)} run ({t0})")
    return items


def fetch_marine(session: requests.Session, run: datetime, points: list[tuple[float, float]]) -> list[dict[str, Any]]:
    """The stitched marine API names no run: trust it only while meta.json names `run` before and after the request."""
    t0 = int(run.timestamp())
    before = read_meta(session)["last_run_initialisation_time"]
    if before != t0:
        raise RuntimeError(f"marine API serves the {datetime.fromtimestamp(before, timezone.utc):%Y%m%d%H} run, not {run:%Y%m%d%H}")
    items = request(session, MARINE_URL, {**point_params(points), **MARINE_PARAMS}, len(points))
    after = read_meta(session)["last_run_initialisation_time"]
    if after != t0:
        raise RuntimeError(f"ECMWF run changed during the marine request ({before} -> {after})")
    return items


def point_params(points: list[tuple[float, float]]) -> dict[str, str]:
    return {"latitude": ",".join(str(la) for la, _ in points), "longitude": ",".join(str(lo) for _, lo in points)}


def records(item: dict[str, Any], run: datetime) -> list[dict[str, Any]]:
    """Hourly records lead 0..MAX_LEAD. Raises unless the axis steps hour by hour from the run to at least MIN_LEAD."""
    h = item["hourly"]
    times = h["time"]
    if any(len(h[v]) != len(times) for v in VARS):
        raise RuntimeError("ragged hourly arrays")
    t0 = int(run.timestamp())
    out: list[dict[str, Any]] = []
    for k, ts in enumerate(times):
        lead, rest = divmod(ts - t0, 3600)
        if lead < 0 or lead > MAX_LEAD:
            continue
        if rest or lead != len(out):
            raise RuntimeError(f"time axis not hourly from the {iso(run)} run at {ts}")
        out.append({"hour": lead, "valid_time": iso(datetime.fromtimestamp(ts, timezone.utc)), **{VARS[v]: h[v][k] for v in VARS}})
    if not out or out[-1]["hour"] < MIN_LEAD:
        raise RuntimeError(f"{len(out)} hourly steps from the {iso(run)} run; need lead 0..{MIN_LEAD}")
    return out


def parse(items: list[dict[str, Any]], points: list[tuple[float, float]], run: datetime) -> dict[tuple[float, float], dict[str, Any]]:
    """{requested point: {cell, series}}, with a plausibility check on the whole response."""
    out = {}
    for (lat, lon), item in zip(points, items):
        clat, clon = float(item["latitude"]), float(item["longitude"])
        out[(lat, lon)] = {"cell": {"lat": clat, "lon": clon, "snap_km": round(haversine_km(lat, lon, clat, clon), 2)},
                           "series": records(item, run)}
    hs = [r["hs"] for p in out.values() for r in p["series"] if r["hs"] is not None]
    if not hs:
        raise RuntimeError("no wave heights in the response")
    if not 0 <= min(hs) <= max(hs) <= HS_MAX_M:
        raise RuntimeError(f"implausible wave heights {min(hs)}..{max(hs)} m")
    return out


def source_of(url: str, params: dict[str, Any]) -> str:
    query = "&".join(f"{k}={v}" for k, v in params.items())
    return f"{url}?{query} (latitude/longitude: each spot's offshore_sample_point and the verification buoys)"


def run_fetch(run: datetime | None, out_dir: Path) -> Path:
    session = make_session(total_retries=1)
    run = run or latest_run(session)
    spots = load_spots()
    targets = [s["offshore_sample_point"] for s in spots] + [{"lat": la, "lon": lo} for la, lo in VERIFY_BUOYS.values()]
    points = list(dict.fromkeys((p["lat"], p["lon"]) for p in targets))   # co-located spots share one location
    log.info("ECMWF WAM run %s: %d spots + %d buoys as %d locations in one request", iso(run), len(spots), len(VERIFY_BUOYS), len(points))
    try:
        cells = parse(fetch_single_run(session, run, points), points, run)
        source = source_of(SINGLE_RUN_URL, {**SINGLE_RUN_PARAMS, "run": run.strftime("%Y-%m-%dT%H:%M")})
    except (requests.RequestException, RuntimeError, ValueError, KeyError, TypeError) as error:
        log.warning("single-runs API has no usable %s run (%s); trying the marine API", iso(run), error)
        cells = parse(fetch_marine(session, run, points), points, run)
        source = source_of(MARINE_URL, MARINE_PARAMS)

    steps = {len(p["series"]) for p in cells.values()}
    nulls = {f: sum(r[f] is None for p in cells.values() for r in p["series"]) for f in FIELDS}
    snap = max(p["cell"]["snap_km"] for p in cells.values())
    write_json(out_dir / "spots.json", {
        "model": "ECMWF WAM 9 km", "provider": "Open-Meteo", "attribution": ATTRIBUTION, "source": source,
        "cycle": iso(run), "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "fields": FIELDS,
        "spots": [{"id": s["id"], "name": s["name"], "offshore_sample_point": s["offshore_sample_point"],
                   **cells[(s["offshore_sample_point"]["lat"], s["offshore_sample_point"]["lon"])]} for s in spots],
        "buoys": [{"id": b, "position": {"lat": la, "lon": lo}, **cells[(la, lo)]} for b, (la, lo) in VERIFY_BUOYS.items()],
    }, ndigits=3)   # values arrive with <= 2 decimals; 3 keeps the sample points exact
    log.info("wrote %s: run %s, %s hourly steps per point, max cell snap %.1f km, nulls %s",
             out_dir / "spots.json", iso(run), "/".join(map(str, sorted(steps))), snap, nulls)
    return out_dir


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run", help="UTC run YYYYMMDDHH (default: newest settled 00/12z)")
    ap.add_argument("--out", default=str(CACHE_DIR / "ecmwf"))
    ap.add_argument("-v", "--verbose", action="store_true")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    run = datetime.strptime(a.run, "%Y%m%d%H").replace(tzinfo=timezone.utc) if a.run else None
    if run and run.hour % 6:
        ap.error("ECMWF WAM runs at 00/06/12/18z")
    run_fetch(run, Path(a.out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
