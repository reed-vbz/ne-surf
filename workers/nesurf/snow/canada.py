"""Beyond the NBM edge (DESIGN 2, O6; CONTRACTS C4 ``inputs.fill``, C11 ``qpf_fill_mm`` and the ``Forcing.fill_*`` column):
the fill QPF and fill column, rotated-pole grids (ECCC HRDPS / CaLDAS), and the HRDPS + CaLDAS archive-forward job.

Fill QPF (`fill_inputs`)
------------------------
* ``source="ecmwf"`` (default, DESIGN 0 #8): IFS 0.25 open data ``tp`` (run total, m) from the newest 00/12z cycle not newer than
  the NBM cycle whose files reach the NBM run end (00/12z runs reach 360 h [V coverage 3], so a reused run covers NBM f264 of an
  18z cycle). The run total is interpolated linearly in time to every internal step boundary and differenced (each IFS interval
  split evenly), on the C11 forcing subgrid (0.25 deg, lat 34.5..50.5, lon -80.5..-54.5); the bundle loader warps it to E.
* **Last-step assertion** (DESIGN 2 "Fill horizon and tail"): the fill must reach the NBM run end. If IFS files are missing, GFS
  ``APCP`` (paired GFS cycle, run total) takes over with a 12 h linear time feather ending at the last IFS time;
  ``info["tail_from"]`` = the feather start (C4 ``inputs.fill.tail_from``).
* ``source="gfs"``: GFS ``APCP`` for the whole run (backtest family f2 / fill gate); the column is GFS's own at the 6 fill levels.
* The fill column (``t_k``, ``rh_pct``, ``gh_m`` on 1000/925/850/700/600/500 hPa [V work/ec_f24.index]) is interpolated linearly
  in time to every forcing time.

Rotated-pole grids
------------------
ECCC HRDPS (GRIB2 ``rotated_ll``, southern pole -36.08852 / 245.305142 [V coverage 4]) and CaLDAS (NetCDF ``rotated_pole``,
``grid_north_pole_latitude`` 36.0885204, ``grid_north_pole_longitude`` 65.3051420, ``north_pole_grid_longitude`` 0 [V
20261002T12Z SnowDepth file]) share one rotation. `geo_to_rotated` is the analytic CF rotation (checked against the file's own
2-D lat/lon); `RotatedGrid.index_map(lon, lat)` gives fractional (col, row) indices for any points, e.g. the E grid.

Archive-forward job (`archive_forward`, DESIGN 2 HRDPS bullet)
--------------------------------------------------------------
HRDPS 00z ``WEASN-Accum6h``, ``APCP-Accum6h``, ``HRDPS-WEonG_HGTSNLVL_Sfc`` and 850/700 hPa ``UGRD``/``VGRD`` at 0-48 h every 6 h,
plus the CaLDAS ``SnowDepth`` 12Z analysis, cropped to the rotated-index box that covers the extent and saved compressed under
``W/.scratch/snow/archive/`` so both can be scored next winter (Datamart keeps about a month [V coverage 4]). Datamart URLs
[V listings 2026-10-02]: ``https://dd.weather.gc.ca/YYYYMMDD/WXO-DD/model_hrdps/continental/2.5km/HH/hhh/
YYYYMMDDTHHZ_MSC_HRDPS_<VAR>_<LEVEL>_RLatLon0.0225_PThhhH.grib2`` and ``.../model_nsrps-caldas/2.5km/HH/
YYYYMMDDTHHZ_MSC_NSRPS-CaLDAS_SnowDepth_Sfc_RLatLon0.0225_PT0H.nc``. HGTSNLVL units are unconfirmed (GRIB local table; values
suggest m [I coverage 4]): stored as read.
"""
from __future__ import annotations

import argparse
import json
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Sequence

import numpy as np

from . import atmos
from .bundle import FILL_LEVELS_HPA, iso, utc
from .grid import EXTENT, SOLVE

DATAMART = "https://dd.weather.gc.ca"
CALDAS_POLE = (36.08852040966241, 65.30514195843372)  # grid north pole lat, lon [V CaLDAS NetCDF rotated_pole attrs]
FEATHER_TAIL_H = 12.0


# ---------------------------------------------------------------- time interpolation of run totals

def interp_cum(leads_h: Sequence[float], cum: np.ndarray, at_h: float) -> np.ndarray:
    """Linear interpolation in time of a run-total field stack ``cum`` (len(leads), ...) at ``at_h`` (hours from the run).
    Before the first lead the total is scaled from 0 at lead 0; after the last lead raises."""
    leads = np.asarray(leads_h, dtype=np.float64)
    if at_h > leads[-1] + 1e-9:
        raise ValueError(f"time {at_h} h beyond the last lead {leads[-1]} h")
    if at_h <= leads[0]:
        if leads[0] <= 0:
            return np.asarray(cum[0], dtype=np.float32)
        return (np.asarray(cum[0], dtype=np.float32) * np.float32(max(at_h, 0.0) / leads[0])).astype(np.float32)
    k = int(np.searchsorted(leads, at_h, side="left"))
    if abs(leads[k] - at_h) < 1e-9:
        return np.asarray(cum[k], dtype=np.float32)
    a, b = leads[k - 1], leads[k]
    w = (at_h - a) / (b - a)
    return ((1 - w) * np.asarray(cum[k - 1], np.float32) + w * np.asarray(cum[k], np.float32)).astype(np.float32)


def step_amounts(leads_h: Sequence[float], cum: np.ndarray, bounds_h: Sequence[tuple[float, float]]) -> np.ndarray:
    """Per-step amounts (n_steps, ...) = differences of the interpolated run total, clipped at 0."""
    out = []
    for h0, h1 in bounds_h:
        out.append(np.maximum(interp_cum(leads_h, cum, h1) - interp_cum(leads_h, cum, h0), 0.0))
    return np.asarray(out, dtype=np.float32)


def tail_weight(t_mid_h: float, last_h: float, feather_h: float = FEATHER_TAIL_H) -> float:
    """GFS weight of the tail feather: 0 before ``last_h - feather_h``, 1 at/after ``last_h`` (linear between)."""
    return float(np.clip((t_mid_h - (last_h - feather_h)) / feather_h, 0.0, 1.0))


def tail_amounts(bounds_h, leads_h, cum, gfs_bounds_h, gfs_leads_h, gfs_cum, last_h: float,
                 feather_h: float = FEATHER_TAIL_H) -> np.ndarray:
    """Per-step fill amounts when the primary fill run ends at ``last_h`` (hours from its cycle) before the run end: the GFS
    tail (its own step bounds/leads, hours from the GFS cycle) blended in with `tail_weight` at each step's mid-time."""
    out = []
    for (h0, h1), (g0, g1) in zip(bounds_h, gfs_bounds_h):
        w = tail_weight(0.5 * (h0 + h1), last_h, feather_h)
        e = step_amounts(leads_h, cum, [(h0, min(h1, last_h))])[0] if w < 1.0 else 0.0
        g = step_amounts(gfs_leads_h, gfs_cum, [(g0, g1)])[0] if w > 0.0 else 0.0
        out.append((1 - w) * e + w * g)
    return np.asarray(out, dtype=np.float32)


# ---------------------------------------------------------------- fill

@dataclass
class FillInputs:
    source: str                         # "ecmwf" | "gfs" | "none"
    cycle: datetime | None              # fill model cycle
    lat: np.ndarray | None              # subgrid lat (descending)
    lon: np.ndarray | None
    step_mm: np.ndarray | None          # (n_steps, nlat, nlon) float32 liquid precipitation per internal step, mm
    columns: list | None                # per forcing time {"t_k", "rh_pct", "gh_m"} (6, nlat, nlon) on FILL_LEVELS_HPA
    info: dict = field(default_factory=dict)


def ecmwf_fill_cycle(nbm_cycle: datetime, run_end: datetime, max_back_h: int = 48, now: datetime | None = None,
                     log=print) -> datetime:
    """Newest 00/12z IFS cycle whose step reaching ``run_end`` exists (data.ecmwf.int, then the S3 mirror): live, not newer
    than the NBM cycle; archive (NBM cycle older than 24 h), not newer than C - 6 h, the cycle a live build would have had
    (IFS open data land about 6-7 h after the cycle [K], NBM about 1 h [V])."""
    c = utc(nbm_cycle)
    now = utc(now or datetime.now(timezone.utc))
    ref = c - timedelta(hours=6) if now - c > timedelta(hours=24) else c
    start = ref.replace(hour=(ref.hour // 12) * 12, minute=0, second=0, microsecond=0)
    for k in range(max_back_h // 12 + 1):
        fc = start - timedelta(hours=12 * k)
        need = int(np.ceil((run_end - fc).total_seconds() / 3600))
        if need > 360:
            break
        for mirror in ("data", "s3"):
            try:
                if atmos.ecmwf_cycle_complete(fc, need, mirror):
                    return fc
            except Exception as e:  # network trouble on one mirror
                if log:
                    log(f"ecmwf {iso(fc)} {mirror}: {type(e).__name__}")
    raise FileNotFoundError(f"no IFS 00/12z cycle reaching {iso(run_end)}")


def _gfs_apcp_stack(gfs_cycle: datetime, first_h: float, last_h: float) -> tuple[list[int], np.ndarray, np.ndarray, np.ndarray]:
    """GFS run-total APCP leads covering [first_h, last_h] hours from the GFS cycle: 3-hourly (hourly exists to f120, 3-hourly
    after [V coverage 3])."""
    lo = max(3, int(np.floor(first_h / 3.0)) * 3)
    hi = int(np.ceil(last_h / 3.0)) * 3
    leads = list(range(lo, hi + 1, 3))
    with ThreadPoolExecutor(4) as ex:
        res = list(ex.map(lambda h: atmos.fetch_gfs_apcp(gfs_cycle, h), leads))
    cum = np.asarray([r["apcp_mm"] for r in res], dtype=np.float32)
    return leads, cum, res[0]["lat"], res[0]["lon"]


def fill_inputs(nbm_cycle: datetime, steps: Sequence[tuple[datetime, datetime]], forcing_times: Sequence[datetime],
                source: str = "ecmwf", fill_cycle: datetime | None = None, gfs_cycle: datetime | None = None,
                workers: int = 4, log=print) -> FillInputs:
    """Fill QPF per internal step and fill column per forcing time (see module docstring)."""
    t0 = time.time()
    c = utc(nbm_cycle)
    if source == "none":
        return FillInputs("none", None, None, None, None, None, {"source": "none"})
    run_start, run_end = utc(steps[0][0]), utc(steps[-1][1])
    if source == "gfs":
        g = utc(gfs_cycle) if gfs_cycle else atmos.gfs_cycle_for(c, [run_end])
        off = (c - g).total_seconds() / 3600
        bounds = [((utc(a) - g).total_seconds() / 3600, (utc(b) - g).total_seconds() / 3600) for a, b in steps]
        leads, cum, lat, lon = _gfs_apcp_stack(g, bounds[0][0], bounds[-1][1])
        if bounds[0][0] < leads[0]:
            leads = [0] + leads
            cum = np.concatenate([np.zeros((1,) + cum.shape[1:], np.float32), cum])
        amounts = step_amounts(leads, cum, bounds)
        cols = _gfs_columns(g, forcing_times)
        info = {"source": "gfs", "cycle": iso(g), "tail_from": None, "apcp_leads": len(leads), "offset_h": off,
                "seconds": round(time.time() - t0, 1)}
        return FillInputs("gfs", g, lat, lon, amounts, cols, info)
    if source != "ecmwf":
        raise ValueError(f"fill source {source!r} (hrdps needs CaSPAr access, DESIGN 2)")

    fc = utc(fill_cycle) if fill_cycle else ecmwf_fill_cycle(c, run_end, log=log)
    first_h = (run_start - fc).total_seconds() / 3600
    need_end_h = (run_end - fc).total_seconds() / 3600
    times_h = [(utc(v) - fc).total_seconds() / 3600 for v in forcing_times]
    lo_h = min(first_h, min(times_h))
    all_steps = atmos.ecmwf_steps(fc)
    want = [s for s in all_steps if s <= need_end_h + 6]
    lo_idx = max(0, int(np.searchsorted(want, lo_h, side="right")) - 1)
    want = want[lo_idx:]
    hi = next((i for i, s in enumerate(want) if s >= need_end_h), len(want) - 1)
    want = want[:hi + 1]

    mirror = "data"
    try:
        if atmos.get_text(atmos.ecmwf_base(fc, want[0], "data") + ".index") is None:
            mirror = "s3"
    except Exception:
        mirror = "s3"

    def get(step):
        try:
            return step, atmos.fetch_ecmwf_step(fc, step, mirror=mirror)
        except FileNotFoundError as e:
            if log:
                log(f"ecmwf {iso(fc)} step {step}: missing ({str(e)[:100]})")
            return step, None

    with ThreadPoolExecutor(workers) as ex:
        res = list(ex.map(get, want))
    have = []
    for s, d in res:  # contiguous prefix only
        if d is None:
            break
        have.append((s, d))
    if not have:
        raise FileNotFoundError(f"IFS {iso(fc)}: no step files")
    leads = [s for s, _ in have]
    lat, lon = have[0][1]["lat"], have[0][1]["lon"]
    cum = np.asarray([d["tp_mm"] for _, d in have], dtype=np.float32)
    last_h = float(leads[-1])
    bounds = [((utc(a) - fc).total_seconds() / 3600, (utc(b) - fc).total_seconds() / 3600) for a, b in steps]
    tail_from = None
    if last_h + 1e-9 >= need_end_h:
        amounts = step_amounts(leads, cum, bounds)
    else:
        # last-step assertion failed: GFS APCP tail with a 12 h linear feather ending at the last IFS time
        g = utc(gfs_cycle) if gfs_cycle else atmos.gfs_cycle_for(c, [run_end])
        tail_from = fc + timedelta(hours=last_h - FEATHER_TAIL_H)
        if log:
            log(f"ecmwf {iso(fc)} ends at +{last_h:.0f} h < +{need_end_h:.0f} h: GFS APCP tail from {iso(tail_from)}")
        gb = [((utc(a) - g).total_seconds() / 3600, (utc(b) - g).total_seconds() / 3600) for a, b in steps]
        gl, gcum, glat, glon = _gfs_apcp_stack(g, max(0.0, (tail_from - g).total_seconds() / 3600), gb[-1][1])
        if not (np.allclose(glat, lat) and np.allclose(glon, lon)):
            raise ValueError("GFS and IFS subgrids differ")
        amounts = tail_amounts(bounds, leads, cum, gb, gl, gcum, last_h)
    # columns at forcing times (time-linear between IFS steps; clamp to the last available step)
    cols = []
    tk = np.asarray([d["t_k"] for _, d in have], np.float32)
    rh = np.asarray([d["rh_pct"] for _, d in have], np.float32)
    gh = np.asarray([d["gh_m"] for _, d in have], np.float32)
    for th in times_h:
        th_c = min(max(th, leads[0]), last_h)
        cols.append({"t_k": interp_cum(leads, tk, th_c), "rh_pct": interp_cum(leads, rh, th_c),
                     "gh_m": interp_cum(leads, gh, th_c)})
    info = {"source": "ecmwf", "cycle": iso(fc), "mirror": mirror, "tail_from": iso(tail_from), "steps_read": len(leads),
            "last_step_h": last_h, "need_end_h": need_end_h, "reaches_end": tail_from is None,
            "seconds": round(time.time() - t0, 1)}
    return FillInputs("ecmwf", fc, lat, lon, amounts, cols, info)


fill_qpf = fill_inputs  # the name DESIGN 4.4 uses ("canada.fill_qpf")


def _gfs_columns(g: datetime, forcing_times: Sequence[datetime]) -> list[dict]:
    """GFS column at the 6 fill levels (subset of the 13 forcing levels) from the forcing cache."""
    from .bundle import GFS_LEVELS_HPA
    idx = [GFS_LEVELS_HPA.index(p) for p in FILL_LEVELS_HPA]
    cols = []
    for v in forcing_times:
        lead = int(round((utc(v) - g).total_seconds() / 3600))
        arrs, _ = atmos.fetch_forcing_lead(g, lead)
        cols.append({"t_k": arrs["t_k"][idx], "rh_pct": arrs["rh_pct"][idx], "gh_m": arrs["gh_m"][idx]})
    return cols


# ---------------------------------------------------------------- rotated-pole grids

def geo_to_rotated(lon, lat, pole_lat: float = CALDAS_POLE[0], pole_lon: float = CALDAS_POLE[1]):
    """Geographic (deg) -> rotated (rlon, rlat) for a CF ``rotated_latitude_longitude`` grid with north_pole_grid_longitude 0.
    Verified against the CaLDAS file's own 2-D lat/lon (rlat exact; rlon needs the +180 deg term) [V 2026-10-02]."""
    lo = np.radians(np.asarray(lon, dtype=np.float64) - pole_lon)
    la = np.radians(np.asarray(lat, dtype=np.float64))
    pp = np.radians(pole_lat)
    x = np.cos(la) * np.cos(lo)
    y = np.cos(la) * np.sin(lo)
    z = np.sin(la)
    x2 = np.sin(pp) * x - np.cos(pp) * z
    z2 = np.cos(pp) * x + np.sin(pp) * z
    rlat = np.degrees(np.arcsin(np.clip(z2, -1.0, 1.0)))
    rlon = np.degrees(np.arctan2(y, x2)) + 180.0
    rlon = (rlon + 180.0) % 360.0 - 180.0
    return rlon, rlat


@dataclass(frozen=True)
class RotatedGrid:
    """Regular rotated lon/lat grid: index (i, j) at rlon0 + i * drlon, rlat0 + j * drlat (rows in file order)."""

    rlon0: float
    rlat0: float
    drlon: float
    drlat: float
    nx: int
    ny: int
    pole_lat: float = CALDAS_POLE[0]
    pole_lon: float = CALDAS_POLE[1]

    def index_map(self, lon, lat):
        """Fractional (fx, fy) grid indices of geographic points (outside the grid where < 0 or > n - 1)."""
        rlon, rlat = geo_to_rotated(lon, lat, self.pole_lat, self.pole_lon)
        return (rlon - self.rlon0) / self.drlon, (rlat - self.rlat0) / self.drlat

    def nearest(self, lon, lat):
        """Nearest (i, j) and an inside mask."""
        fx, fy = self.index_map(lon, lat)
        i = np.floor(fx + 0.5).astype(np.int64)
        j = np.floor(fy + 0.5).astype(np.int64)
        ok = (i >= 0) & (i < self.nx) & (j >= 0) & (j < self.ny)
        return np.clip(i, 0, self.nx - 1), np.clip(j, 0, self.ny - 1), ok

    def box_for(self, lon, lat, pad: int = 2) -> tuple[int, int, int, int]:
        """(j0, j1, i0, i1) index box (end exclusive) covering the points."""
        fx, fy = self.index_map(lon, lat)
        i0 = max(0, int(np.floor(np.nanmin(fx))) - pad)
        i1 = min(self.nx, int(np.ceil(np.nanmax(fx))) + pad + 1)
        j0 = max(0, int(np.floor(np.nanmin(fy))) - pad)
        j1 = min(self.ny, int(np.ceil(np.nanmax(fy))) + pad + 1)
        return j0, j1, i0, i1

    def to_json(self) -> dict:
        return {"rlon0": self.rlon0, "rlat0": self.rlat0, "drlon": self.drlon, "drlat": self.drlat, "nx": self.nx, "ny": self.ny,
                "pole_lat": self.pole_lat, "pole_lon": self.pole_lon}

    @classmethod
    def from_json(cls, d: dict) -> "RotatedGrid":
        return cls(**d)


def caldas_grid(rlon: np.ndarray, rlat: np.ndarray, pole=(CALDAS_POLE[0], CALDAS_POLE[1])) -> RotatedGrid:
    """RotatedGrid from the NetCDF 1-D rlon/rlat (stored float32: spacing is 0.0225 to float32 precision [V])."""
    rlon = np.asarray(rlon, np.float64)
    rlat = np.asarray(rlat, np.float64)
    d_lon = (rlon[-1] - rlon[0]) / (len(rlon) - 1)
    d_lat = (rlat[-1] - rlat[0]) / (len(rlat) - 1)
    return RotatedGrid(float(rlon[0]), float(rlat[0]), float(d_lon), float(d_lat), len(rlon), len(rlat), pole[0], pole[1])


def extent_points(step_deg: float = 0.05):
    """A lattice over EXTENT (for index boxes)."""
    lons = np.arange(EXTENT.west, EXTENT.east + 1e-9, step_deg)
    lats = np.arange(EXTENT.south, EXTENT.north + 1e-9, step_deg)
    return np.meshgrid(lons, lats)


def e_index_map(grid: RotatedGrid):
    """Nearest-cell (i, j) of every E pixel on a rotated grid, plus the inside mask (CONTRACTS C1 E grid)."""
    lon, lat = SOLVE.mesh()
    return grid.nearest(lon, lat)


# ---------------------------------------------------------------- GRIB rotated_ll decode (HRDPS)

def decode_rotated(data: bytes) -> list[dict]:
    """Decode rotated_ll GRIB2 messages: values (Nj, Ni) in rotated-row order (j increasing = rlat increasing) + grid."""
    import eccodes as ec
    out = []
    with tempfile.NamedTemporaryFile(suffix=".grib2", delete=False) as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        with open(path, "rb") as fh:
            while True:
                gid = ec.codes_grib_new_from_file(fh)
                if gid is None:
                    break
                try:
                    if ec.codes_get(gid, "gridType") != "rotated_ll":
                        raise ValueError("not rotated_ll")
                    ni, nj = ec.codes_get(gid, "Ni"), ec.codes_get(gid, "Nj")
                    v = np.array(ec.codes_get_values(gid), dtype=np.float32).reshape(nj, ni)
                    miss = ec.codes_get(gid, "missingValue")
                    v[v == miss] = np.nan
                    la1 = ec.codes_get(gid, "latitudeOfFirstGridPointInDegrees")
                    lo1 = ec.codes_get(gid, "longitudeOfFirstGridPointInDegrees")
                    di = ec.codes_get(gid, "iDirectionIncrementInDegrees")
                    dj = ec.codes_get(gid, "jDirectionIncrementInDegrees")
                    if ec.codes_get(gid, "jScansPositively") == 0:
                        v = v[::-1]
                        la1 = la1 - dj * (nj - 1)
                    sp_lat = ec.codes_get(gid, "latitudeOfSouthernPoleInDegrees")
                    sp_lon = ec.codes_get(gid, "longitudeOfSouthernPoleInDegrees")
                    lo1 = (lo1 + 180.0) % 360.0 - 180.0
                    # grid north pole = antipode of the GRIB southern pole (-36.08852, 245.305142 -> 36.08852, 65.305142)
                    g = RotatedGrid(float(lo1), float(la1), float(di), float(dj), ni, nj, -float(sp_lat),
                                    float((sp_lon - 180.0 + 540.0) % 360.0 - 180.0))
                    out.append({"values": v, "grid": g, "shortName": ec.codes_get(gid, "shortName"),
                                "units": ec.codes_get(gid, "units"), "step": ec.codes_get(gid, "stepRange")})
                finally:
                    ec.codes_release(gid)
    finally:
        os.unlink(path)
    return out


# ---------------------------------------------------------------- archive-forward job

HRDPS_FILES = (("WEASN-Accum6h", "Sfc", "HRDPS"), ("APCP-Accum6h", "Sfc", "HRDPS"), ("HGTSNLVL", "Sfc", "HRDPS-WEonG"),
               ("UGRD", "ISBL_0850", "HRDPS"), ("VGRD", "ISBL_0850", "HRDPS"), ("UGRD", "ISBL_0700", "HRDPS"),
               ("VGRD", "ISBL_0700", "HRDPS"))


def hrdps_url(day: datetime, hh: int, lead: int, var: str, level: str, model: str = "HRDPS") -> str:
    d = utc(day)
    return (f"{DATAMART}/{d:%Y%m%d}/WXO-DD/model_hrdps/continental/2.5km/{hh:02d}/{lead:03d}/"
            f"{d:%Y%m%d}T{hh:02d}Z_MSC_{model}_{var}_{level}_RLatLon0.0225_PT{lead:03d}H.grib2")


def caldas_url(day: datetime, hh: int, var: str = "SnowDepth") -> str:
    d = utc(day)
    return (f"{DATAMART}/{d:%Y%m%d}/WXO-DD/model_nsrps-caldas/2.5km/{hh:02d}/"
            f"{d:%Y%m%d}T{hh:02d}Z_MSC_NSRPS-CaLDAS_{var}_Sfc_RLatLon0.0225_PT0H.nc")


def archive_root() -> Path:
    return atmos.SCRATCH_DIR / "snow" / "archive"


def _download(url: str, timeout: float | tuple[float, float] = 180, *, session=None) -> bytes | None:
    r = (session or atmos._sess()).get(url, timeout=timeout)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.content


def read_caldas(path_or_bytes, var: str = "sd") -> tuple[np.ndarray, RotatedGrid, datetime]:
    """CaLDAS NetCDF -> (field (rlat, rlon) float32 with NaN for _FillValue, RotatedGrid, valid time)."""
    import netCDF4
    if isinstance(path_or_bytes, (bytes, bytearray)):
        ds = netCDF4.Dataset("inmem.nc", memory=bytes(path_or_bytes))
    else:
        ds = netCDF4.Dataset(str(path_or_bytes))
    try:
        v = ds.variables[var]
        units = v.units
        a = np.ma.filled(v[:].astype(np.float32), np.nan).reshape(len(ds.variables["rlat"]), len(ds.variables["rlon"]))
        rp = ds.variables["rotated_pole"]
        g = caldas_grid(ds.variables["rlon"][:], ds.variables["rlat"][:],
                        (float(rp.getncattr("grid_north_pole_latitude")), float(rp.getncattr("grid_north_pole_longitude"))))
        t = ds.variables["time"]
        base = datetime.strptime(t.units.split("since ")[1].strip()[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        valid = base + timedelta(hours=float(t[0]))
    finally:
        ds.close()
    if units != "m":
        raise ValueError(f"CaLDAS {var} units {units!r} != 'm'")
    return a, g, valid


def crop_to_extent(a: np.ndarray, g: RotatedGrid, pad: int = 2) -> tuple[np.ndarray, RotatedGrid]:
    lon, lat = extent_points()
    j0, j1, i0, i1 = g.box_for(lon, lat, pad)
    sub = RotatedGrid(g.rlon0 + i0 * g.drlon, g.rlat0 + j0 * g.drlat, g.drlon, g.drlat, i1 - i0, j1 - j0, g.pole_lat, g.pole_lon)
    return a[j0:j1, i0:i1], sub


# archive quanta [I]: well below what scoring can resolve; int16 + deflate keeps a day near the DESIGN's 12-15 MB
# (float32 crops measured 55.6 MB/day on 2026-10-02)
QUANTUM = {"WEASN": 0.1, "APCP": 0.1, "HGTSNLVL": 10.0, "UGRD": 0.2, "VGRD": 0.2, "SnowDepth": 0.005}
I16_NAN = -32768


def quantum_for(var: str) -> float | None:
    return QUANTUM.get(var.split("-")[0])


def save_crop(path: Path, a: np.ndarray, g: RotatedGrid, meta: dict, quantum: float | None = None) -> int:
    """Compressed crop; with ``quantum`` the values are stored as int16 multiples of it (NaN = -32768)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.npz")
    extra = {}
    if quantum:
        q = np.round(np.asarray(a, np.float64) / quantum)
        q = np.where(np.isfinite(q), np.clip(q, -32767, 32767), I16_NAN).astype(np.int16)
        extra = {"q": q, "quantum": np.float64(quantum)}
    else:
        extra = {"a": np.asarray(a, np.float32)}
    np.savez_compressed(tmp, grid=np.str_(json.dumps(g.to_json())), meta=np.str_(json.dumps(meta)), **extra)
    os.replace(tmp, path)
    return path.stat().st_size


def load_crop(path: Path) -> tuple[np.ndarray, RotatedGrid, dict]:
    with np.load(path) as z:
        if "q" in z.files:
            q = z["q"]
            a = np.where(q == I16_NAN, np.nan, q.astype(np.float32) * np.float32(z["quantum"])).astype(np.float32)
        else:
            a = z["a"]
        return a, RotatedGrid.from_json(json.loads(str(z["grid"]))), json.loads(str(z["meta"]))


def caldas_now(day: datetime | None = None, hours=(21, 18, 15, 12, 9, 6, 3, 0), refresh: bool = False, log=print):
    """Newest CaLDAS SnowDepth analysis of a UTC day (cached crop). Returns (path, valid) or None."""
    d = utc(day or datetime.now(timezone.utc))
    for hh in hours:
        p = archive_root() / "caldas" / f"{d:%Y%m%d}{hh:02d}_SnowDepth.npz"
        if p.exists() and not refresh:
            return p, d.replace(hour=hh, minute=0, second=0, microsecond=0)
        if d.replace(hour=hh) > datetime.now(timezone.utc):
            continue
        # A slow file transfer is fine. A dead host must not use 180 s per connection attempt.
        data = _download(caldas_url(d, hh), timeout=(6, 60), session=atmos.analysis_session())
        if data is None:
            continue
        a, g, valid = read_caldas(data)
        sub, sg = crop_to_extent(a, g)
        save_crop(p, sub, sg, {"url": caldas_url(d, hh), "valid": iso(valid), "units": "m", "bytes_src": len(data)},
                  quantum_for("SnowDepth"))
        return p, valid
    return None


def archive_forward(day: datetime | None = None, hh: int = 0, leads=range(0, 49, 6), workers: int = 4, log=print) -> dict:
    """One run of the HRDPS + CaLDAS archive-forward job (DESIGN 2). Returns a summary (files, bytes, seconds)."""
    t0 = time.time()
    d = utc(day or datetime.now(timezone.utc)).replace(hour=0, minute=0, second=0, microsecond=0)
    root = archive_root()
    jobs = [(lead, var, lev, model) for lead in leads for var, lev, model in HRDPS_FILES]
    box_cache: dict = {}

    def one(job):
        lead, var, lev, model = job
        p = root / "hrdps" / f"{d:%Y%m%d}{hh:02d}" / f"f{lead:03d}_{var}_{lev}.npz"
        if p.exists():
            return job, p.stat().st_size, "cached"
        url = hrdps_url(d, hh, lead, var, lev, model)
        data = _download(url)
        if data is None:
            return job, 0, "absent"
        (m,) = decode_rotated(data)
        sub, sg = crop_to_extent(m["values"], m["grid"])
        n = save_crop(p, sub, sg, {"url": url, "shortName": m["shortName"], "units": m["units"], "step": m["step"],
                                   "bytes_src": len(data)}, quantum_for(var))
        return job, n, "new"

    with ThreadPoolExecutor(workers) as ex:
        res = list(ex.map(one, jobs))
    files = {"new": 0, "cached": 0, "absent": 0}
    total = 0
    for _job, n, st in res:
        files[st] += 1
        total += n
    cal = caldas_now(d, hours=(12, 9, 6, 3, 0))
    cal_bytes = cal[0].stat().st_size if cal else 0
    summary = {"day": f"{d:%Y-%m-%d}", "hrdps_cycle": f"{hh:02d}z", "hrdps_files": files, "hrdps_mb": round(total / 1e6, 2),
               "caldas": iso(cal[1]) if cal else None, "caldas_mb": round(cal_bytes / 1e6, 2),
               "total_mb": round((total + cal_bytes) / 1e6, 2), "seconds": round(time.time() - t0, 1)}
    log_p = root / "archive-log.jsonl"
    log_p.parent.mkdir(parents=True, exist_ok=True)
    with open(log_p, "a") as fh:
        fh.write(json.dumps(summary) + "\n")
    return summary


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="HRDPS + CaLDAS archive-forward job (one run).")
    ap.add_argument("--archive", action="store_true")
    ap.add_argument("--day", help="YYYYMMDD (default today UTC)")
    a = ap.parse_args(argv)
    if a.archive:
        day = datetime.strptime(a.day, "%Y%m%d").replace(tzinfo=timezone.utc) if a.day else None
        print(json.dumps(archive_forward(day), indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
