"""Snow on the ground now, and past snowfall for pages (DESIGN 0 #10, 2, O5; CONTRACTS C2 ``ground.png``, C4 ``inputs.ground``).

Sources (all labelled *Estimated* on the map)
---------------------------------------------
* **US: SNODAS masked** (NOHRSC via NSIDC G02158), daily tar
  ``https://noaadata.apps.nsidc.org/NOAA/G02158/masked/YYYY/MM_Mon/SNODAS_YYYYMMDD.tar`` [V HEAD 2026-10-02]. Snow depth is the
  product-1036 member ``us_ssmv11036tS__T0001TTNATS<YYYYMMDD>05HP001.dat.gz`` with its ``.txt.gz`` header [V 2026-01-24 tar]:
  int16 big-endian [K; values checked plausible], 6935 x 3351, 0.008333 deg, pixel centre (0, 0) at -124.729167 / 52.870833,
  "Data units: Meters / 1000", nodata -9999. Every geometry number is parsed from the header, not assumed.
* **Canada: ECCC CaLDAS** 2.5 km ``SnowDepth`` analysis (m, rotated pole), newest 3-hourly file of the day via
  `canada.caldas_now` (cropped to the extent and kept in the archive-forward store).
* **Border blend** (40 km): on E, ``w = smoothstep(0, 40 km, d)`` with d = great-circle distance from a US (SNODAS-valid) pixel to
  the nearest Canadian land pixel (`canada_mask`: CaLDAS land farther than 5 px from SNODAS land, components >= 100 px);
  depth = ``w * SNODAS + (1 - w) * CaLDAS`` where both exist.
  Source flags (C2): 64 SNODAS (w = 1), 128 blend (0 < w < 1), 192 CaLDAS, 0 none. Without CaLDAS (replays of 2025-26), only
  SNODAS is used and Canada has no ground layer (DESIGN 2).
* **Per-node levels** (O5): on every node, a least-squares line depth = a + b z over the valid E pixels of the 3 x 3 node block
  around it (about 5 km; E pixel heights from the engine DEM), evaluated at the node's 9 level heights (C1, decoded geometry).
  Fewer than 5 pixels or an elevation spread under 50 m gives the block mean. Results are clipped to [0, block max] so the fit
  never extrapolates beyond what the analysis shows [I].

Past snowfall (`past`): NOHRSC National Snowfall Analysis ``sfav2_CONUS_24h_YYYYMMDD12.nc`` (24 h ending 12Z) [V HEAD and file
2026-01-26: variable ``Data`` (lat, lon) in m, lat 54.98..21.02 descending, lon -125.98..-66.02, 0.04 deg, _FillValue -99999;
masked over Canada], nearest cell, inches; ``None`` where masked.
"""
from __future__ import annotations

import argparse
import gzip
import io
import json
import os
import tarfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Sequence

import numpy as np
from requests.exceptions import RequestException

from . import atmos, canada
from .bundle import iso, utc
from .grid import EXTENT, LEVELS, NODES, SOLVE, level_heights

SNODAS_URL = "https://noaadata.apps.nsidc.org/NOAA/G02158/masked/{d:%Y}/{d:%m}_{d:%b}/SNODAS_{d:%Y%m%d}.tar"
SFAV2_URL = "https://www.nohrsc.noaa.gov/snowfall/data/{d:%Y%m}/sfav2_CONUS_24h_{d:%Y%m%d}12.nc"
DEPTH_PRODUCT = "1036"
BLEND_KM = 40.0
MIN_FIT_PX = 5
MIN_FIT_SPREAD_M = 50.0
M_TO_IN = 1.0 / 0.0254


def cache_dir() -> Path:
    return atmos.cache_root() / "snodas"


# ---------------------------------------------------------------- SNODAS tar members

def parse_snodas_header(text: str) -> dict:
    """Key/value pairs of a NOHRSC GIS/RS raster header (``Name: value`` lines)."""
    out = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        out[k.strip()] = v.strip()
    return out


@dataclass
class SnodasGrid:
    ncols: int
    nrows: int
    lon0: float      # centre of column 0
    lat0: float      # centre of row 0 (north)
    dx: float
    dy: float
    scale: float     # data units -> m
    nodata: float

    @classmethod
    def from_header(cls, h: dict) -> "SnodasGrid":
        units = h["Data units"]
        if not units.startswith("Meters"):
            raise ValueError(f"SNODAS units {units!r}")
        denom = float(units.split("/")[1]) if "/" in units else 1.0
        if h.get("Data bytes per pixel", "2") != "2" or h.get("Data type", "integer") != "integer":
            raise ValueError("SNODAS: expected 2-byte integers")
        if float(h.get("Data slope", "1")) != 1.0 or float(h.get("Data intercept", "0")) != 0.0:
            raise ValueError("SNODAS: unexpected slope/intercept")
        return cls(int(h["Number of columns"]), int(h["Number of rows"]), float(h["Benchmark x-axis coordinate"]),
                   float(h["Benchmark y-axis coordinate"]), float(h["X-axis resolution"]), float(h["Y-axis resolution"]),
                   1.0 / denom, float(h["No data value"]))

    def lons(self) -> np.ndarray:
        return self.lon0 + self.dx * np.arange(self.ncols)

    def lats(self) -> np.ndarray:
        return self.lat0 - self.dy * np.arange(self.nrows)


def read_snodas_tar(src, product: str = DEPTH_PRODUCT) -> tuple[np.ndarray, SnodasGrid, dict]:
    """(depth m float32 with NaN nodata (nrows, ncols), grid, header) from a SNODAS daily tar (path, bytes or file object)."""
    if isinstance(src, (bytes, bytearray)):
        tf = tarfile.open(fileobj=io.BytesIO(src))
    elif hasattr(src, "read"):
        tf = tarfile.open(fileobj=src)
    else:
        tf = tarfile.open(str(src))
    with tf:
        names = tf.getnames()
        stem = [n for n in names if n.startswith(f"us_ssmv1{product}") and n.endswith(".dat.gz")]
        if len(stem) != 1:
            raise KeyError(f"SNODAS product {product}: members {stem}")
        dat = stem[0]
        hdr_name = dat[:-len(".dat.gz")] + ".txt.gz"
        if hdr_name not in names:
            raise KeyError(f"SNODAS header {hdr_name} missing")
        header = parse_snodas_header(gzip.decompress(tf.extractfile(hdr_name).read()).decode("latin-1"))
        raw = gzip.decompress(tf.extractfile(dat).read())
    g = SnodasGrid.from_header(header)
    if len(raw) != g.nrows * g.ncols * 2:
        raise ValueError(f"SNODAS data {len(raw)} bytes != {g.nrows} x {g.ncols} x 2")
    a = np.frombuffer(raw, dtype=">i2").reshape(g.nrows, g.ncols).astype(np.float32)
    a[a == g.nodata] = np.nan
    a *= np.float32(g.scale)
    v = a[np.isfinite(a)]
    # depth in m: little-endian reading gives a median of -3.6 m; glaciers (Mt Baker, Rockies) legitimately reach the int16
    # ceiling 32.767 m [V 2026-01-24: 81 of 12.0 M cells > 10 m, all western glaciers], so bound percentiles, not the max
    if v.size and (float(v.min()) < 0 or float(np.percentile(v, 99.9)) > 15.0):
        raise ValueError(f"SNODAS depth min {v.min()} / p99.9 {np.percentile(v, 99.9)} m: byte order / units?")
    return a, g, header


def snodas_url(day: datetime) -> str:
    return SNODAS_URL.format(d=utc(day))


def snodas_depth(day: datetime, refresh: bool = False) -> tuple[np.ndarray, SnodasGrid] | None:
    """SNODAS depth (m) cropped to the extent, cached as npz. None if the day's tar is not published."""
    d = utc(day)
    p = cache_dir() / f"snodas_depth_{d:%Y%m%d}.npz"
    if p.exists() and not refresh:
        with np.load(p) as z:
            return z["a"], SnodasGrid(**json.loads(str(z["grid"])))
    r = atmos.analysis_session().get(snodas_url(d), timeout=(6, 90))
    if r.status_code == 404:
        return None
    r.raise_for_status()
    a, g, _h = read_snodas_tar(r.content)
    lons, lats = g.lons(), g.lats()
    c0 = int(np.searchsorted(lons, EXTENT.west - 0.05))
    c1 = int(np.searchsorted(lons, EXTENT.east + 0.05))
    r0 = int(np.searchsorted(-lats, -(EXTENT.north + 0.05)))
    r1 = int(np.searchsorted(-lats, -(EXTENT.south - 0.05)))
    sub = a[r0:r1, c0:c1]
    sg = SnodasGrid(c1 - c0, r1 - r0, float(lons[c0]), float(lats[r0]), g.dx, g.dy, g.scale, g.nodata)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp.npz")
    np.savez_compressed(tmp, a=sub, grid=np.str_(json.dumps(sg.__dict__)))
    os.replace(tmp, p)
    return sub, sg


def snodas_latest(now: datetime | None = None, back_days: int = 4):
    """Newest available SNODAS day (tar posted about 14 UTC [V coverage 5]). Returns (day, depth, grid) or None."""
    now = utc(now or datetime.now(timezone.utc))
    for k in range(back_days + 1):
        d = (now - timedelta(days=k)).replace(hour=0, minute=0, second=0, microsecond=0)
        res = snodas_depth(d)
        if res is not None:
            return d, res[0], res[1]
    return None


# ---------------------------------------------------------------- resampling to E

def snodas_to_e(depth: np.ndarray, g: SnodasGrid) -> np.ndarray:
    """Nearest SNODAS cell for every E pixel (NaN outside the SNODAS crop)."""
    lon, lat = SOLVE.mesh()
    i = np.floor((lon - g.lon0) / g.dx + 0.5).astype(np.int64)
    j = np.floor((g.lat0 - lat) / g.dy + 0.5).astype(np.int64)
    ok = (i >= 0) & (i < g.ncols) & (j >= 0) & (j < g.nrows)
    out = np.full(SOLVE.shape, np.nan, np.float32)
    out[ok] = depth[j[ok], i[ok]]
    return out


def rotated_to_e(a: np.ndarray, g: "canada.RotatedGrid") -> np.ndarray:
    """Nearest rotated-grid cell for every E pixel (NaN outside)."""
    lon, lat = SOLVE.mesh()
    i, j, ok = g.nearest(lon, lat)
    out = np.full(SOLVE.shape, np.nan, np.float32)
    out[ok] = a[j[ok], i[ok]]
    return out


def smoothstep(e0: float, e1: float, x):
    t = np.clip((np.asarray(x, dtype=np.float64) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


US_PAD_PX = 5          # [I] about 5 km on E: absorbs the 1 km SNODAS vs 2.5 km CaLDAS coastline/lakeshore mismatch
MIN_CANADA_PX = 100    # [I] about 90 km2: drops stray CaLDAS-land pixels in US waters


def canada_mask(snodas_valid: np.ndarray, caldas_valid: np.ndarray) -> np.ndarray:
    """Canadian land on E for the border blend: CaLDAS land that is not within ``US_PAD_PX`` of SNODAS land, without tiny
    components. Defining it as "CaLDAS but not SNODAS" alone flags every US coast and lakeshore (the two land masks differ by
    a pixel or two there), which blended Boston and the Whites [V 2026-10-02 live run, fixed]."""
    from scipy.ndimage import binary_dilation, label
    us = binary_dilation(snodas_valid, iterations=US_PAD_PX) if snodas_valid.any() else snodas_valid
    can = caldas_valid & ~us
    lab, n = label(can, structure=np.ones((3, 3), bool))
    if n:
        sizes = np.bincount(lab.ravel())
        keep = sizes >= MIN_CANADA_PX
        keep[0] = False
        can = keep[lab]
    return can


def blend_sources(snodas_e: np.ndarray | None, caldas_e: np.ndarray | None, blend_km: float = BLEND_KM):
    """(depth_m on E, source flag on E uint8) per the module docstring."""
    from .encode import GROUND_BLEND, GROUND_CALDAS, GROUND_NONE, GROUND_SNODAS
    from .nbm import edge_distance_km
    shape = SOLVE.shape
    s = snodas_e if snodas_e is not None else np.full(shape, np.nan, np.float32)
    c = caldas_e if caldas_e is not None else np.full(shape, np.nan, np.float32)
    sv, cv = np.isfinite(s), np.isfinite(c)
    canada_land = canada_mask(sv, cv)
    if canada_land.any() and sv.any():
        d = edge_distance_km(~canada_land)   # distance from every non-Canada pixel to the nearest Canadian land pixel
        w = np.where(sv, smoothstep(0.0, blend_km, d), 0.0)
    else:
        w = np.where(sv, 1.0, 0.0)
    w = np.where(sv & ~cv, 1.0, w)          # SNODAS only: no partner to blend with
    depth = np.where(sv & cv, w * s + (1 - w) * c, np.where(sv, s, np.where(cv, c, np.nan))).astype(np.float32)
    src = np.full(shape, GROUND_NONE, np.uint8)
    src[sv & (w >= 1.0)] = GROUND_SNODAS
    src[sv & cv & (w > 0) & (w < 1.0)] = GROUND_BLEND
    src[cv & ~(sv & (w > 0))] = GROUND_CALDAS
    return depth, src


# ---------------------------------------------------------------- per-node depth-vs-elevation fit

def _node_index_of_e():
    lon, lat = SOLVE.mesh()
    i, j = NODES.nearest(lon, lat)
    return (j * NODES.nx + i).ravel()


def fit_levels(depth_e: np.ndarray, h_e: np.ndarray, zlo_n: np.ndarray, zhi_n: np.ndarray, block: int = 3) -> np.ndarray:
    """Depth (m) at the 9 level heights of every node, from a per-node line depth = a + b z over the valid E pixels of the
    ``block`` x ``block`` node neighbourhood; NaN where no valid pixel."""
    from scipy.ndimage import maximum_filter, uniform_filter
    nn = NODES.nx * NODES.ny
    idx = _node_index_of_e()
    d = np.asarray(depth_e, np.float64).ravel()
    z = np.asarray(h_e, np.float64).ravel()
    ok = np.isfinite(d) & np.isfinite(z)
    idx, d, z = idx[ok], d[ok], z[ok]

    def sums(wt):
        return np.bincount(idx, weights=wt, minlength=nn).reshape(NODES.shape)

    n = sums(np.ones_like(d))
    sz, sd, szz, szd = sums(z), sums(d), sums(z * z), sums(z * d)
    dmax = np.full(nn, -np.inf)
    np.maximum.at(dmax, idx, d)
    zmin = np.full(nn, np.inf)
    zmax = np.full(nn, -np.inf)
    np.minimum.at(zmin, idx, z)
    np.maximum.at(zmax, idx, z)
    box = lambda a: uniform_filter(a, size=block, mode="constant") * block * block  # noqa: E731 (box sums)
    n, sz, sd, szz, szd = box(n), box(sz), box(sd), box(szz), box(szd)
    dmax = maximum_filter(dmax.reshape(NODES.shape), size=block, mode="constant", cval=-np.inf)
    spread = (maximum_filter(zmax.reshape(NODES.shape), size=block, mode="constant", cval=-np.inf)
              + maximum_filter(-zmin.reshape(NODES.shape), size=block, mode="constant", cval=-np.inf))
    with np.errstate(invalid="ignore", divide="ignore"):
        mean_d = sd / n
        mean_z = sz / n
        var = szz / n - mean_z ** 2
        cov = szd / n - mean_z * mean_d
        b = np.where((n >= MIN_FIT_PX) & (spread >= MIN_FIT_SPREAD_M) & (var > 1e-6), cov / var, 0.0)
        a = mean_d - b * mean_z
    zk = level_heights(zlo_n, zhi_n)                 # (9, ny, nx)
    out = a[None] + b[None] * zk
    out = np.clip(out, 0.0, np.where(np.isfinite(dmax), np.maximum(dmax, 0.0), 0.0)[None])
    out[:, n < 0.5] = np.nan
    return out.astype(np.float32)


# ---------------------------------------------------------------- the ground layer

@dataclass
class Ground:
    depth_in: np.ndarray        # (9, 1001, 1151) float32 inches (0 where no source)
    source: np.ndarray          # (1001, 1151) uint8 C2 ground flag
    valid_time: datetime | None  # newest analysis time used
    meta: dict = field(default_factory=dict)   # {"snodas": "YYYY-MM-DD" | None, "caldas": iso | None, ...} (C4 inputs.ground)

    @property
    def sources(self) -> list[str]:
        return [n for n, k in (("SNODAS", "snodas"), ("CaLDAS", "caldas")) if self.meta.get(k)]


def _ground_inputs(day, use_caldas, log):
    """A provider outage must not discard the other analysis. Keep unit and format errors visible."""
    sn = cal = None
    try:
        sn = snodas_latest(day)
    except RequestException as exc:
        log(f"SNODAS unavailable ({type(exc).__name__})")
    if use_caldas:
        try:
            cal = canada.caldas_now(day)
            if cal is None:
                cal = canada.caldas_now(day - timedelta(days=1))
        except RequestException as exc:
            log(f"CaLDAS unavailable ({type(exc).__name__})")
    return sn, cal


def now(day: datetime | None = None, statics=None, use_caldas: bool = True, log=print) -> Ground | None:
    """The ground layer for B4's ``ground.png`` (C2, O5). ``day`` = the run day (default: today UTC). None if no source."""
    t0 = time.time()
    if statics is None:
        from .dem import load_statics
        statics = load_statics()
    d = utc(day or datetime.now(timezone.utc))
    sn, cal = _ground_inputs(d, use_caldas, log)
    if sn is None and cal is None:
        return None
    s_e = snodas_to_e(sn[1], sn[2]) if sn else None
    c_e = None
    if cal:
        a, g, _m = canada.load_crop(cal[0])
        c_e = rotated_to_e(a, g)
    depth_e, src_e = blend_sources(s_e, c_e)
    lev_m = fit_levels(depth_e, statics.h_E, statics.zlo_N, statics.zhi_N)
    lev_in = np.where(np.isfinite(lev_m), lev_m * M_TO_IN, 0.0).astype(np.float32)
    nlon, nlat = NODES.mesh()
    ei, ej = SOLVE.nearest(nlon, nlat)
    src_n = src_e[ej, ei].astype(np.uint8)
    times = []
    if sn:
        times.append(sn[0] + timedelta(hours=6))   # SNODAS analysis time 06 UTC [V header Start hour 6]
    if cal:
        times.append(cal[1])
    meta = {"snodas": f"{sn[0]:%Y-%m-%d}" if sn else None, "caldas": iso(cal[1]) if cal else None,
            "seconds": round(time.time() - t0, 1), "max_depth_in": float(np.nanmax(lev_in)) if lev_in.size else 0.0}
    return Ground(lev_in, src_n, max(times) if times else None, meta)


# ---------------------------------------------------------------- past snowfall (pages)

def sfav2_path(day: datetime) -> Path:
    return atmos.cache_root() / "sfav2" / f"sfav2_CONUS_24h_{utc(day):%Y%m%d}12.nc"


def read_sfav2(path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(lat descending, lon ascending, data m with NaN fill) of an sfav2 NetCDF."""
    import netCDF4
    with netCDF4.Dataset(str(path)) as ds:
        v = ds.variables["Data"]
        if v.units != "m":
            raise ValueError(f"sfav2 units {v.units!r}")
        a = np.ma.filled(v[:].astype(np.float32), np.nan)
        return np.asarray(ds.variables["lat"][:], np.float64), np.asarray(ds.variables["lon"][:], np.float64), a


def sample_sfav2(path, pts) -> list:
    """Nearest-cell 24-h snowfall (inches, 0.1 in) at (lon, lat) points of one sfav2 file; None where masked or outside."""
    lat, lon, a = read_sfav2(path)
    pts = np.asarray(pts, dtype=np.float64).reshape(-1, 2)
    j = np.rint((lat[0] - pts[:, 1]) / (lat[0] - lat[1])).astype(np.int64)
    i = np.rint((pts[:, 0] - lon[0]) / (lon[1] - lon[0])).astype(np.int64)
    vals = []
    for jj, ii in zip(j, i):
        if 0 <= jj < len(lat) and 0 <= ii < len(lon) and np.isfinite(a[jj, ii]):
            vals.append(round(float(a[jj, ii]) * M_TO_IN, 1))
        else:
            vals.append(None)
    return vals


def past(points: Sequence[tuple[float, float]], end_day: datetime | None = None, days: int = 7) -> dict:
    """Past 24-h snowfall (inches, 24 h ending 12Z) at points for the ``days`` days ending ``end_day`` (default today UTC).
    Returns {"days": [YYYY-MM-DD...], "values": [[in or None per day] per point], "source": ...}; Canada is masked (None)."""
    end = utc(end_day or datetime.now(timezone.utc)).replace(hour=0, minute=0, second=0, microsecond=0)
    out_days, cols = [], []
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 2)
    for k in range(days - 1, -1, -1):
        d = end - timedelta(days=k)
        p = sfav2_path(d)
        if not p.exists():
            r = atmos.analysis_session().get(SFAV2_URL.format(d=d), timeout=(6, 60))
            if r.status_code == 404:
                out_days.append(f"{d:%Y-%m-%d}")
                cols.append([None] * len(pts))
                continue
            r.raise_for_status()
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_name(p.name + ".tmp")
            tmp.write_bytes(r.content)
            os.replace(tmp, p)
        out_days.append(f"{d:%Y-%m-%d}")
        cols.append(sample_sfav2(p, pts))
    values = [[cols[c][p] for c in range(len(cols))] for p in range(len(pts))]
    return {"days": out_days, "values": values, "units": "in", "window": "24 h ending 12Z",
            "source": "NOAA NOHRSC National Snowfall Analysis (sfav2)"}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Snow on the ground now (SNODAS + CaLDAS) summary.")
    ap.add_argument("--day", help="YYYYMMDD")
    a = ap.parse_args(argv)
    day = datetime.strptime(a.day, "%Y%m%d").replace(tzinfo=timezone.utc) if a.day else None
    g = now(day)
    if g is None:
        print("no ground source")
        return 1
    print(json.dumps({"meta": g.meta, "valid": iso(g.valid_time), "sources": g.sources,
                      "flags": {int(k): int(v) for k, v in zip(*np.unique(g.source, return_counts=True))}}, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
