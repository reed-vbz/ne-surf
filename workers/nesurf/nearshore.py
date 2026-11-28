"""
Nearshore spectral refraction per break: backward ray-traced transfer tables (waveray).

    python -m nesurf.nearshore build            # -> data/nearshore.json   (static; rerun when spots or bathymetry change)
    python -m nesurf.nearshore build --only rye-rocks-nh,the-wall-nh
    python -m nesurf.nearshore run              # ww3/spots.json + data/nearshore.json -> public/cache/nearshore/spots.json

Method (O'Reilly & Guza spectral refraction, as CDIP runs it for California; implemented by oceanum/waveray):

  build  For every break, a local bathymetry box covering the break and its WW3 offshore sample point is cut from
         NOAA CRM vol. 1. A target point is placed seaward of the break at TARGET_DEPTH_M along the break's facing
         direction. waveray traces sub-rays backward from the target for every (frequency, direction) bin; a ray that
         grounds on land carries no energy (headland / island sheltering), the rest pick up the offshore spectrum where
         they leave the box. The linear operator T[f, dir_t, dir_b] is reduced to an energy transfer table

             K²(f, θ) = Σ_dir_t T[f, dir_t, θ] · cg(h_target, f) / cg(h_boundary, f)

         i.e. the fraction of offshore energy at (f, θ) that reaches the break, with refraction, sheltering and bottom
         friction kept and linear shoaling taken out (Komar-Gaughan downstream already models shoaling-to-breaking
         from an equivalent deep-water height). K² < 1: spread out or blocked; K² > 1: focused (headlands, shoals).

  run    Each WW3 partition (swell 1-3, wind sea) is spread into a JONSWAP x cos^2s spectrum around its (Tp, Dp) and
         weighted over the table, giving one K² per train per forecast step. The score engine uses it in place of the
         hand-set shadow sectors; the equivalent deep-water height is  H0' = sqrt(Σ Hs² · K²).
"""
from __future__ import annotations

import argparse
import base64
import json
import logging
import math
import sys
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .common import CACHE_DIR, DATA_DIR, REPO_ROOT, load_spots, write_json

log = logging.getLogger("nesurf.nearshore")

G = 9.81
CRM_URL = "https://www.ngdc.noaa.gov/thredds/dodsC/crm/crm_vol1.nc"
CRM_RES = 1 / 1200                      # 3 arc-seconds
TABLE_PATH = DATA_DIR / "nearshore.json"
OUT_DIR = CACHE_DIR / "nearshore"

# GFS-Wave's own spectral grid (50 freqs, 1.07 ratio from 0.035 Hz), restricted to 3-22 s: the surfable band.
WW3_FREQS = 0.035 * 1.07 ** np.arange(50)
FREQS = WW3_FREQS[(WW3_FREQS >= 1 / 22.5) & (WW3_FREQS <= 1 / 2.9)]
DIRS = np.arange(5.0, 360.0, 10.0)      # coming-from nautical, 10 deg bins centred like WW3's
TARGET_DEPTH_M = 10.0
PAD_DEG = 0.25                          # box padding around break + offshore point (~25 km: Cape Ann, Block Island)
RES_DEG = 3 * CRM_RES                   # ~230 m ray grid
K2_MAX = 2.5                            # focusing cap (caustics)


# ----------------------------------------------------------------------------- linear wave theory

def wavenumber(f: np.ndarray, h: float) -> np.ndarray:
    w = 2 * np.pi * np.asarray(f, float)
    k = w * w / G
    for _ in range(30):
        th = np.tanh(k * h)
        k = k - (G * k * th - w * w) / (G * th + G * k * h * (1 - th * th))
    return k


def group_speed(f: np.ndarray, h: float) -> np.ndarray:
    f = np.asarray(f, float)
    if h <= 0 or not np.isfinite(h) or h > 5000:
        return G / (4 * np.pi * f)
    k = wavenumber(f, h)
    kh = np.clip(k * h, 1e-9, 50)
    return (2 * np.pi * f / k) * 0.5 * (1 + 2 * kh / np.sinh(2 * kh))


# ----------------------------------------------------------------------------- bathymetry

def _decode_bathy_grid() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """data/bathy-grid.json (~0.02 deg, log-quantised uint8) -> (lat, lon, depth m positive down, 0 = land)."""
    j = json.loads((DATA_DIR / "bathy-grid.json").read_text())
    q = np.frombuffer(base64.b64decode(j["data_b64"]), dtype=np.uint8).reshape(j["nlat"], j["nlon"]).astype(float)
    depth = np.where(q > 0, np.expm1((q - 1) / 254 * math.log1p(300.0)), 0.0)
    lat = j["lat0"] + j["res"] * np.arange(j["nlat"])
    lon = j["lon0"] + j["res"] * np.arange(j["nlon"])
    return lat, lon, depth


def _decode_nh_depth() -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    """public/data/nh/depth.json: full-resolution CRM (3") for the NH sandbox box, decimetres uint16."""
    p = REPO_ROOT / "public" / "data" / "nh" / "depth.json"
    if not p.exists():
        return None
    j = json.loads(p.read_text())
    a = np.frombuffer(base64.b64decode(j["data_b64"]), dtype="<u2").reshape(j["nlat"], j["nlon"]).astype(float) / 10.0
    lat = j["lat0"] + j["res"] * np.arange(j["nlat"])
    lon = j["lon0"] + j["res"] * np.arange(j["nlon"])
    return lat, lon, a


CRM_THREDDS = [CRM_URL, "https://www.ngdc.noaa.gov/thredds/dodsC/crm/crm_vol1_2023.nc"]
CRM_ERDDAP = ["https://coastwatch.pfeg.noaa.gov/erddap/griddap/usgsCeCrm1.nc",
              "https://upwell.pfeg.noaa.gov/erddap/griddap/usgsCeCrm1.nc"]
_crm_ok: str | None = None              # first source that answered; tried first next time


def _crm_thredds(url, south, north, west, east, stride):
    import xarray as xr
    ds = xr.open_dataset(url)
    xn, yn = ("x", "y") if "x" in ds.dims else ("lon", "lat")
    var = "z" if "z" in ds else next(iter(ds.data_vars))
    z = ds[var].sel({xn: slice(west, east), yn: slice(south, north)}).isel(
        {xn: slice(0, None, stride), yn: slice(0, None, stride)}).load()
    return z[yn].values.astype(float), z[xn].values.astype(float), z.values.astype(float)


def _crm_erddap(url, south, north, west, east, stride):
    import tempfile
    import requests
    import xarray as xr
    q = f"{url}?topo[({south:.5f}):{stride}:({north:.5f})][({west:.5f}):{stride}:({east:.5f})]"
    r = requests.get(q, timeout=180)
    r.raise_for_status()
    with tempfile.NamedTemporaryFile(suffix=".nc") as fh:
        fh.write(r.content)
        fh.flush()
        with xr.open_dataset(fh.name) as ds:
            z = ds["topo"].load()
    lat, lon = z["latitude"].values.astype(float), z["longitude"].values.astype(float)
    v = z.values.astype(float)
    if lat[0] > lat[-1]:
        lat, v = lat[::-1], v[::-1]
    return lat, lon, v


def _crm(south: float, north: float, west: float, east: float, res: float):
    """CRM vol. 1 subset from whichever NOAA endpoint answers (THREDDS OPeNDAP, then ERDDAP mirrors)."""
    global _crm_ok
    stride = max(1, int(round(res / CRM_RES)))
    sources = [(u, _crm_thredds) for u in CRM_THREDDS] + [(u, _crm_erddap) for u in CRM_ERDDAP]
    sources.sort(key=lambda s: s[0] != _crm_ok)
    errors = []
    for url, fn in sources:
        try:
            lat, lon, z = fn(url, south, north, west, east, stride)
            _crm_ok = url
            depth = -z
            depth[~np.isfinite(depth) | (depth < 0)] = 0.0
            return lat, lon, depth, url
        except Exception as e:  # noqa: BLE001
            errors.append(f"{url}: {type(e).__name__}: {str(e)[:120]}")
    raise OSError("no CRM endpoint answered:\n  " + "\n  ".join(errors))


def load_bathy(south: float, north: float, west: float, east: float, res: float = RES_DEG, source: str = "auto"):
    """Depth (m, positive down, 0 = land) on a regular lat/lon grid. CRM via OPeNDAP when reachable, else the
    repo's own grids (NH full-res CRM where it covers, the 0.02-deg regional grid elsewhere)."""
    import xarray as xr
    if source in ("auto", "crm"):
        try:
            lat, lon, d, url = _crm(south, north, west, east, res)
            host = url.split("/")[2]
            return xr.DataArray(d, coords={"lat": lat, "lon": lon}, dims=("lat", "lon")), f"NOAA CRM vol1 3\" (stride {int(round(res / CRM_RES))}, {host})"
        except Exception as e:  # noqa: BLE001 - network / OPeNDAP failure falls back to local grids
            if source == "crm":
                raise
            log.warning("CRM unreachable (%s); using the repo's local grids", type(e).__name__)
    from scipy.interpolate import RegularGridInterpolator
    lat = np.arange(south, north + res / 2, res)
    lon = np.arange(west, east + res / 2, res)
    LA, LO = np.meshgrid(lat, lon, indexing="ij")
    clat, clon, cdep = _decode_bathy_grid()
    coarse = RegularGridInterpolator((clat, clon), cdep, bounds_error=False, fill_value=0.0)
    depth = coarse(np.stack([LA, LO], -1))
    # bilinear smears land into water at the coarse edge; keep nearest-cell land as land
    near = RegularGridInterpolator((clat, clon), (cdep > 0).astype(float), method="nearest", bounds_error=False, fill_value=0.0)
    depth = np.where(near(np.stack([LA, LO], -1)) > 0.5, depth, 0.0)
    used = "repo bathy-grid.json (0.02 deg)"
    nh = _decode_nh_depth()
    if nh is not None:
        nlat, nlon, ndep = nh
        inside = (LA >= nlat[0]) & (LA <= nlat[-1]) & (LO >= nlon[0]) & (LO <= nlon[-1])
        if inside.any():
            fine = RegularGridInterpolator((nlat, nlon), ndep, method="nearest")
            depth[inside] = fine(np.stack([LA[inside], LO[inside]], -1))
            used += " + NH CRM 3\" where covered"
    return xr.DataArray(depth, coords={"lat": lat, "lon": lon}, dims=("lat", "lon")), used


# ----------------------------------------------------------------------------- build

def place_target(grid, lon: float, lat: float, facing_deg: float, depth_m: float = TARGET_DEPTH_M):
    """March seaward from the break along its facing bearing until the water is depth_m deep."""
    x0, y0 = grid.to_local(np.array([lon]), np.array([lat]))
    ux, uy = math.sin(math.radians(facing_deg)), math.cos(math.radians(facing_deg))
    best = None
    for s in np.arange(0.0, 8000.0, 30.0):
        x, y = x0[0] + ux * s, y0[0] + uy * s
        d = float(grid.sample_depth(np.array([x]), np.array([y]))[0])
        if best is None or d > best[2]:
            best = (x, y, d)
        if d >= depth_m:
            break
    x, y, d = best
    tlon, tlat = grid.to_lonlat(np.array([x]), np.array([y]))
    return float(tlon[0]), float(tlat[0]), d


def k2_table(op, depth_b: float) -> np.ndarray:
    """Energy transfer per (f, θ_offshore) with linear shoaling removed. Shape (nf, ndir)."""
    G_ = op.T[:, :, 0, :].sum(axis=1)                       # Σ over target directions
    shoal = group_speed(op.freq, op.depth_target) / group_speed(op.freq, depth_b)
    return np.clip(G_ * shoal[:, None], 0.0, K2_MAX)


def build_site(target_lon, target_lat, boundary_lon, boundary_lat, bathy, nsub: int = 11):
    from waveray import SiteModel
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        model = SiteModel.build(bathy=bathy, target=(target_lon, target_lat),
                                boundary_points=[(boundary_lon, boundary_lat)],
                                freqs=FREQS, dirs=DIRS, nsub=nsub)
    return model


def build_spot(spot: dict[str, Any], source: str = "auto") -> dict[str, Any]:
    from waveray import LocalGrid
    loc, off = spot["location"], spot["offshore_sample_point"]
    south = min(loc["lat"], off["lat"]) - PAD_DEG
    north = max(loc["lat"], off["lat"]) + PAD_DEG
    west = min(loc["lon"], off["lon"]) - PAD_DEG / math.cos(math.radians(loc["lat"]))
    east = max(loc["lon"], off["lon"]) + PAD_DEG / math.cos(math.radians(loc["lat"]))
    bathy, used = load_bathy(south, north, west, east, source=source)
    grid = LocalGrid.from_dataarray(bathy, positive="down")
    tlon, tlat, tdep = place_target(grid, loc["lon"], loc["lat"], spot["facing_deg"])
    bx, by = grid.to_local(np.array([off["lon"]]), np.array([off["lat"]]))
    bdep = float(grid.sample_depth(bx, by)[0]) or 60.0
    model = build_site(tlon, tlat, off["lon"], off["lat"], grid)
    k2 = k2_table(model.operator, bdep)
    # direction-integrated summary for humans: swell-band (8-16 s) mean K² per offshore direction
    band = (FREQS >= 1 / 16) & (FREQS <= 1 / 8)
    return {
        "id": spot["id"],
        "target": {"lat": round(tlat, 5), "lon": round(tlon, 5), "depth_m": round(model.operator.depth_target, 1)},
        "boundary": {"lat": off["lat"], "lon": off["lon"], "depth_m": round(bdep, 1)},
        "bathy": {"source": used, "res_m": round(float(np.median(np.diff(grid.x))), 0),
                  "box": [round(west, 3), round(south, 3), round(east, 3), round(north, 3)]},
        "k2": np.round(k2, 3).tolist(),
        "swell_band_k2_by_dir": np.round(k2[band].mean(axis=0), 3).tolist(),
    }


def cmd_build(a) -> int:
    spots = load_spots(validate=False)
    only = set(a.only.split(",")) if a.only else None
    doc: dict[str, Any] = {"spots": {}}
    if TABLE_PATH.exists() and only:
        doc = json.loads(TABLE_PATH.read_text())
    for s in spots:
        if only and s["id"] not in only:
            continue
        t0 = datetime.now()
        rec = None
        if a.bathy == "crm":
            # NOAA's server sheds load with 503s partway through a 29-spot build: retry this spot, never restart the build
            for wait in (0, 20, 60, 180):
                time.sleep(wait)
                try:
                    rec = build_spot(s, source="crm")
                    break
                except OSError as e:
                    log.warning("%s: CRM failed (%s); retrying", s["id"], str(e).splitlines()[0][:120])
            if rec is None:
                if not a.allow_local:
                    raise OSError(f"{s['id']}: NOAA CRM unreachable after retries")
                log.warning("::warning::%s: NOAA CRM unreachable after retries; this spot uses the repo's local grids", s["id"])
                rec = build_spot(s, source="local")
        else:
            rec = build_spot(s, source=a.bathy)
        doc["spots"][s["id"]] = rec
        log.info("%-28s target %.1f m  box %s  %4.0fs  K² 8-16 s: %s", s["id"], rec["target"]["depth_m"], rec["bathy"]["source"],
                 (datetime.now() - t0).total_seconds(),
                 " ".join(f"{int(d)}:{v:.2f}" for d, v in zip(DIRS, rec["swell_band_k2_by_dir"]) if v > 0.02))
    doc.update({
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "method": "waveray backward ray-traced spectral transfer (O'Reilly & Guza), JONSWAP friction 0.038, shoaling removed",
        "freqs_hz": np.round(FREQS, 5).tolist(), "dirs_deg": DIRS.tolist(),
        "target_depth_m": TARGET_DEPTH_M, "k2_max": K2_MAX,
    })
    TABLE_PATH.write_text(json.dumps(doc, separators=(",", ":")))
    log.info("wrote %s (%d spots, %d KB)", TABLE_PATH, len(doc["spots"]), TABLE_PATH.stat().st_size // 1024)
    return 0


# ----------------------------------------------------------------------------- apply

def train_weights(freqs: np.ndarray, dirs: np.ndarray, tp: float, dp: float, kind: str) -> np.ndarray:
    """JONSWAP (γ 3.3) in frequency x cos^2s(θ/2) in direction around one partition; normalised to sum 1."""
    fp = 1.0 / tp
    sigma = np.where(freqs <= fp, 0.07, 0.09)
    S = freqs ** -5 * np.exp(-1.25 * (fp / freqs) ** 4) * 3.3 ** np.exp(-((freqs - fp) ** 2) / (2 * sigma ** 2 * fp ** 2))
    s = 4.0 if kind == "windsea" else 15.0              # cos^2s(θ/2): ~36 deg spread for wind sea, ~20 deg for swell
    dth = np.radians((dirs - dp + 180.0) % 360.0 - 180.0)
    D = np.abs(np.cos(dth / 2)) ** (2 * s)
    df = np.gradient(freqs)
    W = (S * df)[:, None] * D[None, :]
    tot = W.sum()
    return W / tot if tot > 0 else W


def train_k2(table: dict[str, Any], freqs: np.ndarray, dirs: np.ndarray, hs: float, tp: float, dp: float, kind: str) -> float:
    k2 = np.asarray(table["k2"], float)
    return float((train_weights(freqs, dirs, tp, dp, kind) * k2).sum())


def komar_gaughan(h0: float, tp: float) -> float:
    return 0.39 * G ** 0.2 * (tp * h0 * h0) ** 0.4 if h0 > 0 and tp > 0 else 0.0


TRAINS = [("swell1", "swell"), ("swell2", "swell"), ("swell3", "swell"), ("wind", "windsea")]


def cmd_run(a) -> int:
    if not TABLE_PATH.exists():
        log.warning("%s missing; run `python -m nesurf.nearshore build` first. Skipping (the site falls back to shadow sectors).", TABLE_PATH)
        return 0
    table = json.loads(TABLE_PATH.read_text())
    freqs, dirs = np.asarray(table["freqs_hz"]), np.asarray(table["dirs_deg"])
    ww3 = json.loads((CACHE_DIR / "ww3" / "spots.json").read_text())
    out_spots = []
    for sp in ww3["spots"]:
        t = table["spots"].get(sp["id"])
        if t is None:
            continue
        series = []
        for r in sp["series"]:
            trains, e_eq, best = [], 0.0, None
            for key, kind in TRAINS:
                hs, tp, dp = r.get(f"{key}_hs"), r.get(f"{key}_tp"), r.get(f"{key}_dp")
                if hs is None or tp is None or dp is None or hs <= 0.05 or tp <= 0:
                    continue
                k2 = train_k2(t, freqs, dirs, hs, tp, dp, kind)
                trains.append({"kind": kind, "hs": hs, "tp": tp, "dp": dp, "k2": round(k2, 3)})
                e_eq += hs * hs * k2
                if best is None or hs * hs * k2 > best[0]:
                    best = (hs * hs * k2, tp)
            h_eq = math.sqrt(e_eq)
            series.append({"hour": r["hour"], "valid_time": r["valid_time"], "trains": trains,
                           "hs_eq_m": round(h_eq, 2), "face_m": round(komar_gaughan(h_eq, best[1]) if best else 0.0, 2)})
        out_spots.append({"id": sp["id"], "target": t["target"], "series": series})
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    n = write_json(OUT_DIR / "spots.json", {
        "cycle": ww3.get("cycle"), "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "method": table["method"], "table_generated_at": table["generated_at"], "spots": out_spots}, ndigits=3)
    log.info("wrote nearshore/spots.json: %d spots, %d KB", len(out_spots), n // 1024)
    return 0


def main(argv=None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--only", default="")
    b.add_argument("--bathy", choices=["auto", "crm", "local"], default="auto")
    b.add_argument("--allow-local", action="store_true", help="with --bathy crm: a spot CRM never answers for uses the local grids")
    sub.add_parser("run")
    a = ap.parse_args(argv)
    return cmd_build(a) if a.cmd == "build" else cmd_run(a)


if __name__ == "__main__":
    sys.exit(main())
