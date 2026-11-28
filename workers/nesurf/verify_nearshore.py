"""
Double-check the waveray nearshore step against NDBC buoys that sit in sheltered or refracted water.

    python -m nesurf.verify_nearshore --days 20          # -> public/cache/verify-nearshore/{report.md,metrics.json}
    python -m nesurf.verify_nearshore --no-obs           # model-only dry run (no NDBC access)

For each case a waveray operator is built with the *buoy* as the target and an exposed upstream GFS-Wave output
station as the boundary. Every hour of the hindcast (each 00z/12z cycle, f000-f011, from the AWS mirror of GFS-Wave
station spectra) is scored four ways against the buoy's observed Hs:

  offshore        boundary-station Hs, untransformed         (what you get with no nearshore physics at all)
  gfswave_point   NOAA's own GFS-Wave spectrum at the buoy  (the 1/6-deg global grid, the yardstick to beat or match)
  waveray_full    waveray applied to the full 2D boundary spectrum
  waveray_table   the production path: boundary spectrum -> WW3-style partitions (wavespectra ptm1) -> K² table ->
                  sqrt(Σ Hs² K²), with linear shoaling to the buoy depth added back

If the physics works, both waveray rows beat `offshore` by a wide margin at the sheltered buoys, and land near or better
than `gfswave_point`; and `waveray_table` tracks `waveray_full` (the table shortcut loses little).
"""
from __future__ import annotations

import argparse
import io
import json
import logging
import math
import re
import sys
import tempfile
import warnings
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from .common import CACHE_DIR, make_session
from .nearshore import (DIRS, FREQS, TRAINS, group_speed, k2_table, load_bathy, train_k2)

log = logging.getLogger("nesurf.verify_nearshore")

AWS = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
NDBC = "https://www.ndbc.noaa.gov/data/realtime2/{id}.txt"
OUT = CACHE_DIR / "verify-nearshore"

# Station coordinates as GFS-Wave writes them in its spectral output headers (checked 2026-11-27).
STATIONS = {
    "44005": (43.19, -69.16), "44007": (43.53, -70.14), "44008": (40.50, -69.43), "44013": (42.35, -70.65),
    "44017": (40.70, -72.10), "44018": (41.26, -69.29), "44020": (41.44, -70.19), "44029": (42.52, -70.57),
    "44030": (43.18, -70.43), "44070": (41.38, -71.01), "44090": (41.84, -70.33), "44097": (40.97, -71.13),
    "44098": (42.80, -70.17),
}
# target buoy <- exposed boundary station, and why it is a test
CASES = [
    ("44090", "44018", "Cape Cod Bay: Cape Cod blocks E-SE swell"),
    ("44020", "44018", "Nantucket Sound: shallow, ringed by Cape Cod, Nantucket and the Vineyard"),
    ("44013", "44098", "Boston approach: sheltered from N by Cape Ann, from S by Cape Cod"),
    ("44029", "44098", "Mass Bay: partly sheltered"),
    ("44030", "44098", "Western Maine shelf: open water control, little should change"),
]
CASE_RES = 0.005           # ~450 m ray grid: big domains (100+ km) need to stay cheap
PAD = 0.2


# ----------------------------------------------------------------------------- data

def _cycles(days: int, now: datetime) -> list[datetime]:
    end = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(hours=12)
    out, t = [], end - timedelta(days=days)
    while t <= end:
        out.append(t)
        t += timedelta(hours=12)
    return out


_TS = re.compile(rb"^\d{8} \d{6}\s*$", re.M)


def fetch_station_hours(session, cycle: datetime, station: str, hours: int = 12):
    """First `hours` hourly blocks of one cycle's GFS-Wave spectral file for one station (byte-range GET)."""
    from wavespectra import read_ww3_station
    url = f"{AWS}/gfs.{cycle:%Y%m%d}/{cycle:%H}/wave/station/bulls.t{cycle:%H}z/gfswave.{station}.spec"
    r = session.get(url, headers={"Range": f"bytes=0-{(hours + 2) * 21000}"}, timeout=60)
    if r.status_code not in (200, 206):
        return None
    raw = r.content
    stamps = [m.start() for m in _TS.finditer(raw)]
    if len(stamps) <= hours:
        return None
    raw = raw[:stamps[hours]]
    with tempfile.NamedTemporaryFile(suffix=".spec", delete=False) as fh:
        fh.write(raw)
        path = fh.name
    try:
        ds = read_ww3_station(path)
    finally:
        Path(path).unlink(missing_ok=True)
    return ds


def regrid_dirs(efth):
    """WW3's direction bins come back rounded (264.8, 255.06 ...); snap to the exact 5..355 deg centres."""
    d = efth["dir"].values
    snapped = (np.round((d - 5.0) / 10.0) * 10.0 + 5.0) % 360.0
    efth = efth.assign_coords(dir=snapped).sortby("dir")
    return efth


def fetch_obs(session, buoy: str):
    """NDBC realtime2 standard met file -> {hour (UTC, floored): mean Hs}."""
    r = session.get(NDBC.format(id=buoy), timeout=60)
    if r.status_code != 200:
        return {}
    acc: dict[datetime, list[float]] = {}
    for line in r.text.splitlines():
        if line.startswith("#"):
            continue
        p = line.split()
        if len(p) < 9 or p[8] == "MM":
            continue
        t = datetime(int(p[0]), int(p[1]), int(p[2]), int(p[3]), tzinfo=timezone.utc)
        acc.setdefault(t, []).append(float(p[8]))
    return {t: float(np.mean(v)) for t, v in acc.items()}


# ----------------------------------------------------------------------------- models

def hm0(efth: np.ndarray, freqs: np.ndarray) -> np.ndarray:
    """efth (..., nf, nd) in m²/Hz/deg on 10-deg bins -> Hm0."""
    df = np.gradient(freqs)
    m0 = (efth * 10.0).sum(-1) @ df
    return 4.0 * np.sqrt(np.maximum(m0, 0.0))


def build_case(target: str, boundary: str):
    from waveray import LocalGrid, SiteModel
    (tla, tlo), (bla, blo) = STATIONS[target], STATIONS[boundary]
    s, n = min(tla, bla) - PAD, max(tla, bla) + PAD
    w = min(tlo, blo) - PAD / math.cos(math.radians(tla))
    e = max(tlo, blo) + PAD / math.cos(math.radians(tla))
    bathy, used = load_bathy(s, n, w, e, res=CASE_RES)
    grid = LocalGrid.from_dataarray(bathy, positive="down")
    bx, by = grid.to_local(np.array([blo]), np.array([bla]))
    bdep = float(grid.sample_depth(bx, by)[0]) or 60.0
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        model = SiteModel.build(bathy=grid, target=(tlo, tla), boundary_points=[(blo, bla)],
                                freqs=FREQS, dirs=DIRS, nsub=11)
    return model, bdep, used


def table_prediction(efth_b, wspd, wdir, dpt, tbl, depth_t: float, depth_b: float) -> np.ndarray:
    """Production path on boundary spectra (time, freq, dir): partition, K² per partition, shoal back to the buoy."""
    import xarray as xr
    from wavespectra.core.attributes import set_spec_attributes  # noqa: F401  (registers the accessor)
    da = efth_b
    parts = da.spec.partition.ptm1(wspd=wspd, wdir=wdir, dpt=dpt, swells=3)
    hs = parts.spec.hs().values           # (part, time) or (time, part)
    tp = parts.spec.tp(smooth=True).values
    dp = parts.spec.dpm().values
    pdim = parts.dims.index("part") if "part" in parts.dims else 0
    if pdim != 0:
        hs, tp, dp = np.moveaxis(hs, pdim, 0), np.moveaxis(tp, pdim, 0), np.moveaxis(dp, pdim, 0)
    out = np.zeros(hs.shape[1])
    for i in range(hs.shape[1]):
        e = 0.0
        for p in range(hs.shape[0]):
            h, t, d = hs[p, i], tp[p, i], dp[p, i]
            if not (np.isfinite(h) and np.isfinite(t) and np.isfinite(d)) or h < 0.05 or t <= 0:
                continue
            kind = "windsea" if p == 0 else "swell"
            k2 = train_k2(tbl, FREQS, DIRS, h, t, d, kind)
            ks2 = float(group_speed(np.array([1 / t]), depth_b)[0] / group_speed(np.array([1 / t]), depth_t)[0])
            e += h * h * k2 * ks2
        out[i] = math.sqrt(e)
    return out


def metrics(pred: np.ndarray, obs: np.ndarray) -> dict:
    m = np.isfinite(pred) & np.isfinite(obs)
    p, o = pred[m], obs[m]
    if p.size < 5:
        return {"n": int(p.size)}
    err = p - o
    return {"n": int(p.size), "bias_m": round(float(err.mean()), 3), "rmse_m": round(float(np.sqrt((err ** 2).mean())), 3),
            "si": round(float(np.sqrt((err ** 2).mean()) / max(o.mean(), 1e-6)), 3),
            "r": round(float(np.corrcoef(p, o)[0, 1]), 3), "obs_mean_m": round(float(o.mean()), 3)}


# ----------------------------------------------------------------------------- main

def run(days: int, use_obs: bool, cases=CASES) -> dict:
    import xarray as xr
    session = make_session()
    cycles = _cycles(days, datetime.now(timezone.utc))
    report = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "days": days,
              "cycles": [c.strftime("%Y%m%d%H") for c in cycles], "cases": []}
    for target, boundary, why in cases:
        log.info("case %s <- %s (%s)", target, boundary, why)
        model, bdep, used = build_case(target, boundary)
        op = model.operator
        tbl = {"k2": k2_table(op, bdep)}
        b_parts, t_parts = [], []
        for c in cycles:
            b = fetch_station_hours(session, c, boundary)
            t = fetch_station_hours(session, c, target)
            if b is None or t is None:
                log.warning("  missing spectra for cycle %s", c)
                continue
            b_parts.append(b)
            t_parts.append(t)
        if not b_parts:
            report["cases"].append({"target": target, "boundary": boundary, "why": why, "error": "no spectra"})
            continue
        B = xr.concat(b_parts, "time")
        T = xr.concat(t_parts, "time")
        times = [datetime.fromisoformat(str(np.datetime_as_string(v, unit="s"))).replace(tzinfo=timezone.utc) for v in B.time.values]
        eb = regrid_dirs(B["efth"].isel(site=0) if "site" in B["efth"].dims else B["efth"]).squeeze(drop=True)
        eb = eb.interp(freq=FREQS)                                       # 50 -> surf band (exact grid match)
        et = regrid_dirs(T["efth"].isel(site=0) if "site" in T["efth"].dims else T["efth"]).squeeze(drop=True)
        hs_off = hm0(eb.values, FREQS)
        hs_pt = hm0(et.interp(freq=FREQS).values, FREQS)
        full = op.apply(eb.values[:, None, :, :])                        # (time, nf, nd) at buoy depth
        hs_full = hm0(full, FREQS)
        wspd = B["wspd"].squeeze(drop=True)
        wdir = B["wdir"].squeeze(drop=True)
        dpt = B["dpt"].squeeze(drop=True)
        try:
            hs_tab = table_prediction(regrid_dirs(B["efth"].squeeze(drop=True)), wspd, wdir, dpt, tbl,
                                      op.depth_target, bdep)
        except Exception as e:  # noqa: BLE001
            log.warning("  table path failed: %s", e)
            hs_tab = np.full(len(times), np.nan)
        obs = fetch_obs(session, target) if use_obs else {}
        o = np.array([obs.get(t.replace(minute=0, second=0), np.nan) for t in times])
        rows = {"offshore": hs_off, "gfswave_point": hs_pt, "waveray_full": hs_full, "waveray_table": hs_tab}
        rec = {"target": target, "boundary": boundary, "why": why, "bathy": used,
               "depth_target_m": round(op.depth_target, 1), "depth_boundary_m": round(bdep, 1),
               "hours": len(times), "obs_hours": int(np.isfinite(o).sum()),
               "means_m": {k: round(float(np.nanmean(v)), 3) for k, v in rows.items()},
               "metrics": {k: metrics(v, o) for k, v in rows.items()} if use_obs else {},
               "table_vs_full": metrics(hs_tab, hs_full)}
        log.info("  %s", json.dumps(rec["metrics"] or rec["means_m"]))
        report["cases"].append(rec)
    return report


def to_markdown(rep: dict) -> str:
    L = [f"# Nearshore (waveray) check against buoys", "",
         f"Generated {rep['generated_at']}, {rep['days']} days of GFS-Wave cycles (00z/12z, f000-f011).", ""]
    for c in rep["cases"]:
        L.append(f"## {c['target']} from {c['boundary']}: {c['why']}")
        if "error" in c:
            L += [f"Skipped: {c['error']}", ""]
            continue
        L.append(f"Target depth {c['depth_target_m']} m, boundary depth {c['depth_boundary_m']} m, {c['hours']} model hours, "
                 f"{c['obs_hours']} with buoy obs. Bathymetry: {c['bathy']}.")
        L.append("")
        if c["metrics"]:
            L.append("| prediction | n | bias m | RMSE m | scatter idx | r |")
            L.append("|---|---|---|---|---|---|")
            for k, m in c["metrics"].items():
                L.append(f"| {k} | {m.get('n')} | {m.get('bias_m', '')} | {m.get('rmse_m', '')} | {m.get('si', '')} | {m.get('r', '')} |")
        else:
            L.append("Means (no obs): " + ", ".join(f"{k} {v} m" for k, v in c["means_m"].items()))
        t = c["table_vs_full"]
        L += ["", f"Table shortcut vs full spectrum: bias {t.get('bias_m')} m, RMSE {t.get('rmse_m')} m, r {t.get('r')}.", ""]
    return "\n".join(L)


def main(argv=None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int, default=20)
    ap.add_argument("--no-obs", action="store_true")
    ap.add_argument("--only", default="", help="comma list of target buoys")
    a = ap.parse_args(argv)
    cases = [c for c in CASES if not a.only or c[0] in a.only.split(",")]
    rep = run(a.days, not a.no_obs, cases)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "metrics.json").write_text(json.dumps(rep, indent=1))
    (OUT / "report.md").write_text(to_markdown(rep))
    print(to_markdown(rep))
    return 0


if __name__ == "__main__":
    sys.exit(main())
