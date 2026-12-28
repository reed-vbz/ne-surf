"""NOAA NBM inputs for the snow engine, and the `InputBundle` builder (DESIGN 1.1 steps 1 and 5, 3.1, O9-O12; CONTRACTS C11).

What it does
------------
* **Run discovery** (`list_cycle`, `check_complete`, `latest_complete`): S3 ListObjectsV2 of
  ``noaa-nbm-pds/<version>/conus/YYYY/MM/DD/HH00/<product>/``. Only synoptic cycles (00/06/12/18z) are served: off-synoptic
  cycles have UTC-aligned 3-/6-hourly leads (f050, f053 ... f263 for 01z) and no QPF percentiles [V S3 listings 2026-10-02], so the
  internal step schedule of `bundle.internal_step_ends` (cycle-aligned) and the C6 percentile windows exist only for them.
* **Windowed COG reads** (`read_cog_window`) of the extent window of the 2345 x 1597 LCC grid (cols 1818..2344, rows 224..1015,
  527 x 792 cells; transform asserted against `dem.NBM_GRID` on every read), 16 threads, cached raw (file units) as compressed
  ``.npz`` under ``W/.scratch/snow/cache/nbm/<version>/<YYYYMMDDHH>/<product>/fHHH.npz`` so the backtest, replays and live builds
  share downloads (backend-design 4.1). A missing COG falls back to the NBM GRIB2 core file (`core_fallback`).
* **Unit table** (asserted once per downloaded file, `check_units`; converted on every load, `to_si`) [V backend-design 4.1]:

  | product | file unit | to SI | assertion |
  |---|---|---|---|
  | snowlvl | ft | x 0.3048 m | median < 6000 m and p99 < 7000 m after conversion |
  | qpf01 / qpf06 / qpf24pNN / qpf72pNN | in | x 25.4 mm | >= 0; p99 < 2 / 4 / 8 / 15 in |
  | temp | degF | (F - 32) / 1.8 degC | p1 > -50 F, p99 < 120 F |
  | prbsnow / prbsleet | % | / 100 | 0..100 |
  | snowlr | ratio | 1 | >= 0, p99 <= 40 (0 where NBM has no snow) |
  | snowamt01 / snowamt06 | in | 1 (output unit) | >= 0, p99 < 40 in |

* **Steps** (DESIGN 1.1 step 1, O9): internal steps end at `bundle.internal_step_ends(264)` leads (1 h to f048, 3 h to f192, 6 h
  to f264; 108 steps). QPF over a step = sum of hourly amounts, hour k from ``qpf01`` while k <= its last lead (f100), after that
  ``qpf06`` split evenly over its 6 h; the one 6-h window that straddles the last ``qpf01`` hour gives its remainder
  ``max(0, qpf06 - sum(qpf01 inside it))`` to its remaining hours [I: keeps NBM's 6-h total; the two products are calibrated
  separately, so the remainder is clipped at 0]. The same rule turns ``snowamt01``/``snowamt06`` into ``nbm_snowamt_in``.
  Phase fields (snowlvl, prbsnow, prbsleet, snowlr, temp) are taken at the step end t1; where NBM has no file at t1 (v4.3 is
  hourly only to f036, then 3-hourly [V 2026-01-24 12z listing]) they are linearly interpolated in time between the
  bracketing leads [I].
* **Warp to E** (`Warp`): bilinear from the LCC cell centres (sphere ``+R=6371200`` identified with WGS84 lon/lat, backend-design
  4.1) through `dem.NBM_GRID.to_colrow`; E pixels outside the LCC grid are NaN (C11 "NaN outside NBM"). NaN neighbours are dropped
  and the weights renormalised.
* **Statics**: ``nbm_mask`` (E pixels inside the grid with data) and ``edge_dist_km`` (great-circle distance, R 6371 km, from each
  inside pixel to the nearest outside pixel; 0 outside), cached once under ``cache/nbm/static/``.

Storage (deviation from the C11 storage text, reported): a bundle is written under
``W/.scratch/snow/cache/bundle/<version>/<YYYYMMDDHH>/`` as ``inputs.json`` + per-step native-grid ``.npz`` (SI units, 527 x 792)
that `NativeStepLoader.load()` warps to E on demand (0.11-0.13 s per step measured); forcing, ``pct`` and the statics use B1's ``.npy``
layout and are memory-mapped. A materialised C11 E-grid ``.npy`` store would be 10.4-11.9 GB per bundle and this disk had 15 GB
free (2026-10-02). `build_bundle(store="npy")` still writes B1's layout through `bundle.BundleWriter` when disk allows.
`open_bundle(root)` opens either store; `bundle.open_bundle` opens only the ``npy`` one.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import resource
import shutil
import sys
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np

from . import atmos
from .bundle import (E_SHAPE, FILL_LEVELS_HPA, Forcing, InputBundle, RunId, StepInputs, bundle_dir, default_bundle_root,
                     hours_between, internal_step_ends, iso, parse_iso, utc)
from .dem import NBM_GRID
from .grid import EARTH_R_M, SOLVE

NBM_BUCKET = "https://noaa-nbm-pds.s3.amazonaws.com"
CORE_BUCKET = "https://noaa-nbm-grib2-pds.s3.amazonaws.com"
VERSIONS = ("blendv4.3", "blendv5.0", "blendv5.1")
LIVE_VERSION = VERSIONS[-1]
# Earliest CONUS folder in noaa-nbm-pds/blendv5.1, not a model training cutoff.
V51_ARCHIVE = datetime(2026, 11, 9, 12, tzinfo=timezone.utc)
V50_LIVE = datetime(2026, 4, 30, tzinfo=timezone.utc)  # "On or about Thursday, April 30, 2026" [V refs/scn26-24_Updated...:22-24]
MAX_LEAD_H = 264

PHASE_PRODUCTS = ("snowlvl", "prbsnow", "prbsleet", "snowlr", "temp")
QPF_PRODUCTS = ("qpf01", "qpf06")
SNOWAMT_PRODUCTS = ("snowamt01", "snowamt06")
PCT_PRODUCTS = tuple(f"qpf{s}p{p}" for s in ("24", "72") for p in ("10", "50", "90"))
REQUIRED = PHASE_PRODUCTS + QPF_PRODUCTS + SNOWAMT_PRODUCTS
STORE_VERSION = 1

# ---------------------------------------------------------------- the extent window of the LCC grid

def _window() -> tuple[int, int, int, int]:
    """(row0, row1, col0, col1) of the LCC cells whose bilinear support covers every E pixel inside the grid (+1 cell)."""
    lon, lat = SOLVE.mesh()
    cf, rf = NBM_GRID.to_colrow(lon, lat)
    inside = (cf >= -0.5) & (cf <= NBM_GRID.nx - 0.5) & (rf >= -0.5) & (rf <= NBM_GRID.ny - 0.5)
    c0 = max(0, int(np.floor(cf[inside].min())) - 1)
    c1 = min(NBM_GRID.nx, int(np.ceil(cf[inside].max())) + 2)
    r0 = max(0, int(np.floor(rf[inside].min())) - 1)
    r1 = min(NBM_GRID.ny, int(np.ceil(rf[inside].max())) + 2)
    return r0, r1, c0, c1


WIN_R0, WIN_R1, WIN_C0, WIN_C1 = 224, 1016, 1818, 2345  # [V computed by _window() 2026-10-02; asserted in tests]
WIN_SHAPE = (WIN_R1 - WIN_R0, WIN_C1 - WIN_C0)          # (792, 527)


# ---------------------------------------------------------------- units

UNITS = {
    "snowlvl": ("ft", "m"), "temp": ("degF", "degC"), "prbsnow": ("%", "1"), "prbsleet": ("%", "1"), "snowlr": ("ratio", "ratio"),
    "qpf01": ("in", "mm"), "qpf06": ("in", "mm"), "snowamt01": ("in", "in"), "snowamt06": ("in", "in"),
    **{p: ("in", "mm") for p in PCT_PRODUCTS},
}
QPF_P99_MAX_IN = {"qpf01": 2.0, "qpf06": 4.0, "qpf24": 8.0, "qpf72": 15.0}  # [G] loose sanity bounds on the window p99


def base_product(product: str) -> str:
    return product[:5] if product.startswith("qpf") and len(product) > 5 else product


def to_si(product: str, raw: np.ndarray) -> np.ndarray:
    """File units -> SI (C11) as float32. NaN stays NaN."""
    a = np.asarray(raw, dtype=np.float32)
    b = base_product(product)
    if b == "snowlvl":
        return a * np.float32(0.3048)
    if b == "temp":
        return (a - np.float32(32.0)) / np.float32(1.8)
    if b in ("prbsnow", "prbsleet"):
        return a / np.float32(100.0)
    if b.startswith("qpf"):
        return a * np.float32(25.4)
    if b in ("snowlr", "snowamt01", "snowamt06"):
        return a
    raise KeyError(product)


class UnitError(ValueError):
    pass


def check_units(product: str, raw: np.ndarray) -> dict:
    """Assert the file-unit domain of one window (DESIGN 1.5, backend-design 4.1). Returns summary stats; raises UnitError."""
    a = np.asarray(raw, dtype=np.float64)
    a = a[np.isfinite(a)]
    if a.size == 0:
        raise UnitError(f"{product}: no finite values")
    p1, med, p99 = (float(x) for x in np.percentile(a, [1, 50, 99]))
    mn, mx = float(a.min()), float(a.max())
    b = base_product(product)
    stats = {"min": mn, "p1": p1, "median": med, "p99": p99, "max": mx}
    if b == "snowlvl":
        m_med, m_p99 = med * 0.3048, p99 * 0.3048
        if not m_med < 6000.0:
            raise UnitError(f"snowlvl median {m_med:.0f} m after ft->m: unconverted feet? (PLAN trap)")
        if not m_p99 < 7000.0:
            raise UnitError(f"snowlvl p99 {m_p99:.0f} m after ft->m")
        if m_med < -1000.0:
            raise UnitError(f"snowlvl median {m_med:.0f} m")
    elif b == "temp":
        if not (p1 > -50.0 and p99 < 120.0):
            raise UnitError(f"temp p1/p99 {p1:.1f}/{p99:.1f} not degF")
    elif b in ("prbsnow", "prbsleet"):
        if mn < -1e-3 or mx > 100.001:
            raise UnitError(f"{product} outside 0..100 %: {mn}..{mx}")
    elif b == "snowlr":
        if mn < -1e-3 or p99 > 40.0:
            raise UnitError(f"snowlr min {mn} / p99 {p99} outside 0..40")
    elif b.startswith("qpf"):
        if mn < -1e-4:
            raise UnitError(f"{product} negative ({mn})")
        lim = QPF_P99_MAX_IN.get(b, 4.0)
        if p99 >= lim:
            raise UnitError(f"{product} p99 {p99:.3f} in >= {lim} in: not inches?")
    elif b in ("snowamt01", "snowamt06"):
        if mn < -1e-4 or p99 >= 40.0:
            raise UnitError(f"{product} min {mn} / p99 {p99} outside 0..40 in")
    else:
        raise KeyError(product)
    return stats


SI_BOUNDS = {"qpf_mm": (0.0, None), "snowlr": (0.0, 40.0), "psnow": (0.0, 1.0), "psleet": (0.0, 1.0),
             "nbm_snowamt_in": (0.0, None)}


def assert_si(name: str, a: np.ndarray) -> None:
    """Assertions on a converted (SI) StepInputs field; catches a conversion that was skipped (DESIGN 1.5 trap: snow level
    left in feet has a median near 3,000-11,000, above the 6,000 m bound in all but the coldest windows)."""
    v = np.asarray(a, dtype=np.float64)
    v = v[np.isfinite(v)]
    if v.size == 0:
        return
    if name == "snowlvl_m":
        med, p99 = float(np.median(v)), float(np.percentile(v, 99))
        if not med < 6000.0 or not p99 < 7000.0:
            raise UnitError(f"snowlvl_m median {med:.0f} / p99 {p99:.0f}: still in feet?")
        return
    if name == "t2m_c":
        if float(v.min()) < -60.0 or float(v.max()) > 50.0:
            raise UnitError(f"t2m_c outside -60..50 degC ({v.min()}..{v.max()}): degF or K?")
        return
    if name == "snowlr":
        # a ratio has no unit to get wrong: bound the p99 like `check_units` does on the raw file, not the max, so one extreme
        # (legitimate) NBM snowlr pixel cannot abort a build; the phase code clips SLR to [slr_min, slr_max] anyway (B2/B3 review)
        if float(v.min()) < -1e-4 or float(np.percentile(v, 99)) > 40.0:
            raise UnitError(f"snowlr min {v.min()} / p99 {np.percentile(v, 99)} outside 0..40")
        return
    lo, hi = SI_BOUNDS[name]
    if float(v.min()) < lo - 1e-4 or (hi is not None and float(v.max()) > hi + 1e-4):
        raise UnitError(f"{name} outside {lo}..{hi}: {v.min()}..{v.max()}")


def read_tif_band(path: str | Path) -> tuple[np.ndarray, object]:
    """A whole local GeoTIFF band as float32 with nodata -> NaN, plus its transform (fixtures, diagnostics)."""
    import rasterio
    with rasterio.open(str(path)) as ds:
        a = ds.read(1).astype(np.float32)
        nod, tr = ds.nodata, ds.transform
    if nod is not None:
        a[a == np.float32(nod)] = np.nan
    a[a <= -9000] = np.nan
    return a, tr


# ---------------------------------------------------------------- keys, listings, completeness

def version_for(cycle: datetime) -> str:
    if utc(cycle) >= V51_ARCHIVE:
        return "blendv5.1"
    return "blendv5.0" if utc(cycle) >= V50_LIVE else "blendv4.3"


def cycle_prefix(version: str, cycle: datetime) -> str:
    c = utc(cycle)
    return f"{version}/conus/{c:%Y/%m/%d/%H}00/"


def cog_key(version: str, cycle: datetime, product: str, valid: datetime) -> str:
    """[V e.g. blendv5.0/conus/2026/10/02/0600/qpf01/blendv5.0_conus_qpf01_2026-10-02T06:00_2026-10-02T07:00.tif]"""
    c, v = utc(cycle), utc(valid)
    return f"{cycle_prefix(version, c)}{product}/{version}_conus_{product}_{c:%Y-%m-%dT%H:%M}_{v:%Y-%m-%dT%H:%M}.tif"


def _parse_valid(name: str) -> datetime:
    stem = name.rsplit("/", 1)[-1]
    if not stem.endswith(".tif"):
        raise ValueError(stem)
    return datetime.strptime(stem[:-4].rsplit("_", 1)[-1], "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)


def _s3_list(prefix: str, sess=None) -> list[str]:
    sess = sess or atmos._sess()
    keys, token = [], None
    ns = "{http://s3.amazonaws.com/doc/2006-03-01/}"
    while True:
        params = {"list-type": "2", "prefix": prefix}
        if token:
            params["continuation-token"] = token
        r = sess.get(NBM_BUCKET + "/", params=params, timeout=60)
        r.raise_for_status()
        root = ET.fromstring(r.content)
        keys += [e.text for e in root.iter(ns + "Key")]
        trunc = root.find(ns + "IsTruncated")
        if trunc is not None and trunc.text == "true":
            token = root.find(ns + "NextContinuationToken").text
        else:
            return keys


def list_product(version: str, cycle: datetime, product: str, sess=None) -> dict[int, str]:
    """{lead hours: key} of one product folder."""
    c = utc(cycle)
    out = {}
    for k in _s3_list(f"{cycle_prefix(version, c)}{product}/", sess):
        if not k.endswith(".tif"):
            continue
        valid = _parse_valid(k)
        if version == "blendv5.1" and k != cog_key(version, c, product, valid):
            continue  # a misplaced file must never change a cycle's time axis
        h = hours_between(c, valid)
        if abs(h - round(h)) < 1e-9:
            out[int(round(h))] = k
    return dict(sorted(out.items()))


def list_cycle(version: str, cycle: datetime, products: Sequence[str] = REQUIRED + PCT_PRODUCTS, workers: int = 8) -> dict:
    with ThreadPoolExecutor(workers) as ex:
        res = list(ex.map(lambda p: (p, list_product(version, cycle, p)), products))
    return dict(res)


def phase_ok(leads: Sequence[int], max_lead: int = MAX_LEAD_H) -> list[str]:
    """Phase product schedule rule: hourly from f001 to at least f036, gaps <= 6 h after, last lead == run end."""
    s = sorted(set(leads))
    errs = []
    if not s or s[-1] != max_lead:
        errs.append(f"last lead {s[-1] if s else None} != f{max_lead}")
    if any(h not in s for h in range(1, 37)):
        errs.append("not hourly f001-f036")
    if any(b - a > 6 for a, b in zip(s, s[1:])):
        errs.append("gap > 6 h")
    return errs


def check_complete(lst: dict, max_lead: int = MAX_LEAD_H, prev: dict | None = None, need_pct: bool = True) -> list[str]:
    """Problems that make a cycle incomplete (empty = complete). ``lst`` = `list_cycle` output. Rules (backend-design 4.1):
    every required product present with its last lead; QPF hours 1..run end covered (``qpf01`` contiguous from f001, ``qpf06``
    every 6 h to the end); phase products per `phase_ok`; percentiles present (synoptic cycles) when ``need_pct``; and, when the
    previous day's listing of the same cycle hour is given, no product has fewer files than it had (self-calibrating)."""
    probs = []
    for p in PHASE_PRODUCTS:
        for e in phase_ok(lst.get(p, {}).keys(), max_lead):
            probs.append(f"{p}: {e}")
    for acc, hourly, six in (("qpf", "qpf01", "qpf06"), ("snowamt", "snowamt01", "snowamt06")):
        h1 = sorted(lst.get(hourly, {}))
        if not h1 or h1 != list(range(1, h1[-1] + 1)) or h1[-1] < 36:
            probs.append(f"{hourly}: not contiguous from f001 to >= f036 ({len(h1)} files)")
            continue
        l1 = h1[-1]
        need6 = [w for w in range(6, max_lead + 1, 6) if w > l1]
        have6 = set(lst.get(six, {}))
        miss = [w for w in need6 if w not in have6]
        if miss:
            probs.append(f"{six}: missing f{miss[0]:03d}..({len(miss)} windows)")
    if need_pct:
        for p in PCT_PRODUCTS:
            if not lst.get(p):
                probs.append(f"{p}: absent")
        for s in ("24", "72"):
            sets = [tuple(sorted(lst.get(f"qpf{s}p{q}", {}))) for q in ("10", "50", "90")]
            if len(set(sets)) > 1:
                probs.append(f"qpf{s} percentiles: lead sets differ")
    if prev:
        for p, leads in prev.items():
            if len(lst.get(p, {})) < len(leads):
                probs.append(f"{p}: {len(lst.get(p, {}))} files < {len(leads)} the day before")
    return probs


def latest_complete(version: str = LIVE_VERSION, now: datetime | None = None, max_back_h: int = 48, need_pct: bool = False,
                    log=print) -> tuple[datetime, dict]:
    """Newest complete synoptic cycle (00/06/12/18z) not later than ``now``. Returns (cycle, listing).

    Percentiles are not required by default: the deterministic COGs land about 50 min after the cycle but ``qpf24pNN`` /
    ``qpf72pNN`` about 7.4 h after it [V S3 Last-Modified: 06z 2026-10-02 snowlvl 06:53, qpf24p10 13:24; 12z 2026-10-01
    snowlvl 12:47, qpf24p10 19:23 UTC], so `fetch` takes them from the newest earlier cycle that has them (``pct_back_h``)."""
    now = utc(now or datetime.now(timezone.utc))
    c = now.replace(hour=(now.hour // 6) * 6, minute=0, second=0, microsecond=0)
    tried = []
    for k in range(max_back_h // 6 + 1):
        cyc = c - timedelta(hours=6 * k)
        if version == "blendv5.1" and not need_pct:
            # The reference gate needs unrounded, parameter-checked GRIB
            # snow levels. Do not wait for optional, later COG publications.
            core = core_problems(cyc)
            if not core:
                return cyc, operational_listing(cyc, log)
            tried.append(f"{iso(cyc)}: {core[0]}")
            continue
        lst = list_cycle(version, cyc)
        probs = check_complete(lst, need_pct=need_pct)
        if not probs:
            prev = list_cycle(version, cyc - timedelta(days=1))
            probs = check_complete(lst, prev={p: v for p, v in prev.items() if need_pct or p not in PCT_PRODUCTS},
                                   need_pct=need_pct)
        if not probs:
            return cyc, lst
        if not need_pct and not any(lst.get(p) for p in REQUIRED):
            # a whole cycle missing from the COG bucket (none at all after 2026-10-13 11Z while the GRIB2 core kept posting
            # [V listings 2026-10-15]): `fetch` reads every window from the GRIB2 core instead (`with_core_schedule`), so the
            # cycle is usable once the core has posted its last lead
            core = core_problems(cyc)
            if not core:
                if log:
                    log(f"nbm {version} {iso(cyc)}: no COGs posted; the GRIB2 core is complete and stands in")
                return cyc, lst
            probs = ["no COGs posted"] + core
        tried.append(f"{iso(cyc)}: {'; '.join(probs[:2])}")
        if log:
            log(f"nbm {version} {iso(cyc)} incomplete: {probs[:3]}")
    # the newest two cycles' reasons ride on the error, so a watcher that logs only the exception still says why
    raise FileNotFoundError(f"no complete {version} cycle in the last {max_back_h} h ({' | '.join(tried[:2])})")


def core_problems(cycle: datetime) -> list[str]:
    """What keeps the GRIB2 core from standing in for a whole cycle (empty = usable): the core posts lead by lead, so its last
    lead's .idx must be there and list every record `core_fallback` reads at that lead."""
    url = core_url(cycle, MAX_LEAD_H) + ".idx"
    try:
        text = atmos.get_text(url)
    except Exception as e:  # noqa: BLE001 - a network failure is a reason, not a crash of the cycle search
        return [f"core f{MAX_LEAD_H:03d} .idx: {e}"]
    if text is None:
        return [f"core f{MAX_LEAD_H:03d} .idx not posted"]
    try:
        atmos.select(atmos.parse_idx(text), [core_key(p, MAX_LEAD_H) for p in PHASE_PRODUCTS + ("qpf06", "snowamt06")])
    except (KeyError, ValueError) as e:
        return [f"core f{MAX_LEAD_H:03d}: {e}"]
    return []


# ---------------------------------------------------------------- COG reads + cache

GDAL_ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_MULTIRANGE="YES",
                GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES", GDAL_HTTP_USERAGENT=atmos.USER_AGENT, GDAL_HTTP_MAX_RETRY="4",
                GDAL_HTTP_RETRY_DELAY="1.5", GDAL_HTTP_TIMEOUT="60")  # [V backend-design 4.1]


def nbm_cache_root() -> Path:
    return atmos.cache_root() / "nbm"


def native_path(version: str, cycle: datetime, product: str, lead: int, root: Path | None = None) -> Path:
    return (root or nbm_cache_root()) / version / f"{utc(cycle):%Y%m%d%H}" / product / f"f{lead:03d}.npz"


def check_transform(transform, shape) -> None:
    """The COG grid must be dem.NBM_GRID (else every warp is wrong)."""
    if tuple(shape) != (NBM_GRID.ny, NBM_GRID.nx):
        raise ValueError(f"NBM COG shape {shape} != ({NBM_GRID.ny}, {NBM_GRID.nx})")
    if (abs(transform.c - NBM_GRID.x_left) > 1.0 or abs(transform.f - NBM_GRID.y_top) > 1.0
            or abs(transform.a - NBM_GRID.dx) > 0.01 or abs(transform.e + NBM_GRID.dx) > 0.01):
        raise ValueError(f"NBM COG transform {transform} != dem.NBM_GRID")


def read_cog_window(path_or_url: str) -> np.ndarray:
    """Raw window (file units) as float32 with nodata (-9999 or below -9000) -> NaN. Local paths or https URLs."""
    import rasterio
    from rasterio.windows import Window
    src = path_or_url if not path_or_url.startswith("http") else "/vsicurl/" + path_or_url
    with rasterio.Env(**GDAL_ENV):
        with rasterio.open(src) as ds:
            check_transform(ds.transform, ds.shape)
            a = ds.read(1, window=Window(WIN_C0, WIN_R0, WIN_C1 - WIN_C0, WIN_R1 - WIN_R0)).astype(np.float32)
            nod = ds.nodata
    if nod is not None:
        a[a == np.float32(nod)] = np.nan
    a[a <= -9000] = np.nan
    if a.shape != WIN_SHAPE:
        raise ValueError(f"window shape {a.shape}")
    return a


def save_native(path: Path, raw: np.ndarray, meta: dict, *, level_m: np.ndarray | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.npz")
    # Keep the original, parameter-checked GRIB metre window independently of
    # the shared feet cache. It stays on the worker, never in the web payload.
    reference = {} if level_m is None else {"grib_level_m": level_m}
    np.savez_compressed(tmp, a=raw.astype(np.float32), meta=np.str_(json.dumps(meta)), **reference)
    os.replace(tmp, path)


def load_native(path: Path) -> np.ndarray:
    with np.load(path) as z:
        return z["a"]


def _fetch_one(version: str, cycle: datetime, product: str, lead: int, key: str | None, root: Path | None) -> dict:
    p = native_path(version, cycle, product, lead, root)
    if p.exists():
        return {"product": product, "lead": lead, "cached": True, "source": "cache"}
    if key is None:
        raise FileNotFoundError(f"{product} f{lead:03d} not listed")
    t = time.time()
    raw = read_cog_window(f"{NBM_BUCKET}/{key}")
    stats = check_units(product, raw)
    save_native(p, raw, {"source": "cog", "key": key, "stats": stats})
    return {"product": product, "lead": lead, "cached": False, "source": "cog", "s": round(time.time() - t, 2)}


# ---------------------------------------------------------------- GRIB2 core fallback (COG gaps)

def core_url(cycle: datetime, lead: int) -> str:
    """[V protocol 2: blend.YYYYMMDD/HH/core/blend.tHHz.core.fFFF.co.grib2 (+ .idx), 181/181 for 2025-26; v5.0 path answered too]"""
    c = utc(cycle)
    return f"{CORE_BUCKET}/blend.{c:%Y%m%d}/{c:%H}/core/blend.t{c:%H}z.core.f{lead:03d}.co.grib2"


def core_key(product: str, lead: int) -> tuple[str, str, str, str]:
    """idx key of the core record that stands in for a COG product [V names in core f024/f072 .idx of 2026-01-24 12z]."""
    fc = f"{lead} hour fcst"
    if product == "qpf01":
        return ("APCP", "surface", f"{lead - 1}-{lead} hour acc fcst", "")
    if product == "qpf06":
        return ("APCP", "surface", f"{lead - 6}-{lead} hour acc fcst", "")
    if product == "snowamt01":
        return ("ASNOW", "surface", f"{lead - 1}-{lead} hour acc fcst", "")
    if product == "snowamt06":
        return ("ASNOW", "surface", f"{lead - 6}-{lead} hour acc fcst", "")
    if product == "snowlvl":
        return ("SNOWLVL", "0 m above mean sea level", fc, "")
    if product == "snowlr":
        return ("SNOWLR", "surface", fc, "")
    if product == "temp":
        return ("TMP", "2 m above ground", fc, "")
    if product == "prbsnow":
        return ("PTYPE", "surface", fc, "prob >=5 <7:prob fcst 1/1")  # GRIB2 table 4.201 codes 5-6 = snow [K]
    if product == "prbsleet":
        return ("PTYPE", "surface", fc, "prob >=8 <9:prob fcst 1/1")  # code 8 = ice pellets [K]
    raise KeyError(f"{product}: no GRIB2 core equivalent")


CORE_PHASE_LEADS = tuple(range(1, 37)) + tuple(range(39, 193, 3)) + tuple(range(198, 265, 6))  # core file leads [V 2026-01-24 12z]


def core_leads(product: str) -> tuple[int, ...]:
    """Leads a GRIB2-core cycle can supply per COG product: core files are hourly to f036, 3-hourly to f192, 6-hourly to f264
    [V listing blend.20260124/12/core]; 1-h APCP/ASNOW exist hourly only to f036 (f051 has just 50-51, f054 48-54 [V idx]), so
    hourly QPF/snow come from the core to f036 and 6-h windows after."""
    if product in PHASE_PRODUCTS:
        return CORE_PHASE_LEADS
    if product in ("qpf01", "snowamt01"):
        return tuple(range(1, 37))
    if product in ("qpf06", "snowamt06"):
        return tuple(range(6, MAX_LEAD_H + 1, 6))
    raise KeyError(product)


def with_core_schedule(lst: dict) -> tuple[dict, list[str]]:
    """A listing where every required product absent from the COG bucket (a whole-cycle gap such as 2025-12-01 [V 0 keys])
    is replaced by the core schedule with key None (= fetch from the GRIB2 core)."""
    out = {p: dict(v) for p, v in lst.items()}
    swapped = []
    for p in REQUIRED:
        if not out.get(p):
            out[p] = {h: None for h in core_leads(p)}
            swapped.append(p)
    return out, swapped


def operational_listing(cycle: datetime, log=print) -> dict:
    """Retain core precision and add the verified hourly accumulation extension.

    5.1 COG temperature, probability and snow level are rounded. Core supplies
    these and all common leads. Use full hourly QPF + ASNOW pairs through f048
    where posted, never a mix of hourly snowfall and a uniform six-hour QPF.
    """
    listing, _ = with_core_schedule({})
    try:
        hourly = list_cycle("blendv5.1", cycle, ("qpf01", "snowamt01"))
        extra = range(37, 49)
        if all(hourly[p].get(h) for p in ("qpf01", "snowamt01") for h in extra):
            for p in ("qpf01", "snowamt01"):
                listing[p].update({h: hourly[p][h] for h in extra})
    except (OSError, ValueError, ET.ParseError) as exc:
        if log:
            log(f"NBM hourly extension unavailable: {exc}")
    return listing


def core_to_file_units(product: str, si: np.ndarray) -> np.ndarray:
    """eccodes SI values -> the COG file units, so core and COG windows share one cache format [I: kg m-2 = mm, m, K]."""
    if product in ("qpf01", "qpf06"):
        return si / 25.4
    if product in ("snowamt01", "snowamt06"):
        return si / 0.0254
    if product == "snowlvl":
        return si / 0.3048
    if product == "temp":
        return (si - 273.15) * 1.8 + 32.0
    return si  # snowlr ratio; PTYPE probability in %


def _check_snow_level_parameter(centre: int, discipline: int, category: int, number: int) -> None:
    # NOAA GRIB2 table 4.2-0-19: both the standard and NCEP-local SNOWLVL are metres.
    # Some ecCodes tables call local 236 "unknown", so verify the numeric identity.
    if (discipline, category) != (0, 19) or not (number == 40 or (centre == 7 and number == 236)):
        raise UnitError(f"expected SNOWLVL in metres, got GRIB2 {discipline}/{category}/{number} from centre {centre}")


def _decode_core_window(data: bytes, *, product: str | None = None, cycle: datetime | None = None,
                        lead: int | None = None) -> list[np.ndarray]:
    import eccodes as ec
    import tempfile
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
                    if product == "snowlvl":
                        keys = ("centre", "discipline", "parameterCategory", "parameterNumber")
                        _check_snow_level_parameter(*(ec.codes_get_long(gid, key) for key in keys))
                        if cycle is not None and lead is not None:
                            valid = utc(cycle) + timedelta(hours=lead)
                            times = ("dataDate", "dataTime", "validityDate", "validityTime")
                            expected = (int(utc(cycle).strftime("%Y%m%d")), utc(cycle).hour * 100,
                                        int(valid.strftime("%Y%m%d")), valid.hour * 100)
                            if (tuple(ec.codes_get_long(gid, key) for key in times) != expected
                                    or ec.codes_get(gid, "stepType") != "instant"):
                                raise UnitError(f"SNOWLVL: unexpected GRIB2 time for {iso(cycle)} f{lead:03d}")
                    nx, ny = ec.codes_get(gid, "Nx"), ec.codes_get(gid, "Ny")
                    if (ny, nx) != (NBM_GRID.ny, NBM_GRID.nx):
                        raise ValueError(f"core grid {ny} x {nx}")
                    v = np.array(ec.codes_get_values(gid), dtype=np.float64).reshape(ny, nx)
                    miss = ec.codes_get(gid, "missingValue")
                    v[v == miss] = np.nan
                    if ec.codes_get(gid, "alternativeRowScanning") == 1:
                        v[1::2] = v[1::2, ::-1].copy()  # boustrophedon rows (scanningMode 80) [V core f024 2026-01-24]
                    if ec.codes_get(gid, "iScansNegatively") == 1:
                        v = v[:, ::-1]
                    if ec.codes_get(gid, "jScansPositively") == 1:
                        v = v[::-1]  # rows south->north in the file; COG row 0 = north
                    out.append(v[WIN_R0:WIN_R1, WIN_C0:WIN_C1].astype(np.float32))
                finally:
                    ec.codes_release(gid)
    finally:
        os.unlink(path)
    return out


def core_fallback(version: str, cycle: datetime, items: Sequence[tuple[str, int]], root: Path | None = None,
                  workers: int = 8) -> list[dict]:
    """Fill (product, lead) gaps from the GRIB2 core file of each lead (leads in parallel); caches them like COG windows
    (source "core"). The core grid scans boustrophedon rows (handled in `_decode_core_window`)."""
    by_lead: dict[int, list[str]] = {}
    for prod, lead in items:
        by_lead.setdefault(lead, []).append(prod)

    def one(lead_prods):
        lead, prods = lead_prods
        url = core_url(cycle, lead)
        text = atmos.get_text(url + ".idx")
        if text is None:
            raise FileNotFoundError(url + ".idx")
        rows = atmos.select(atmos.parse_idx(text), [core_key(p, lead) for p in prods])
        done = []
        for prod, row in zip(prods, rows):
            data = atmos.fetch_ranges(url, [(row.offset, row.end)])
            (si,) = _decode_core_window(data, product=prod, cycle=cycle, lead=lead)
            raw = core_to_file_units(prod, si).astype(np.float32)
            if prod == "snowlvl" and not np.allclose(to_si(prod, raw), si, rtol=0, atol=0.001, equal_nan=True):
                raise UnitError("SNOWLVL: cached feet do not decode back to GRIB2 metres")
            stats = check_units(prod, raw)
            save_native(native_path(version, cycle, prod, lead, root), raw,
                        {"source": "core", "url": url, "n": row.n, "stats": stats},
                        level_m=si if prod == "snowlvl" else None)
            done.append({"product": prod, "lead": lead, "cached": False, "source": "core"})
        return done

    with ThreadPoolExecutor(max(1, min(workers, len(by_lead) or 1))) as ex:
        return [d for res in ex.map(one, sorted(by_lead.items())) for d in res]


def _grib_level_m(version: str, cycle: datetime, lead: int) -> np.ndarray | None:
    """Read a parameter- and time-checked GRIB source in metres, independently of the feet cache."""
    path = native_path(version, cycle, "snowlvl", lead)
    if not path.is_file():
        return None
    with np.load(path) as f:
        if "grib_level_m" not in f:
            return None
        meta = json.loads(str(f["meta"]))
        if meta.get("source") != "core" or meta.get("url") != core_url(cycle, lead):
            return None
        metres = f["grib_level_m"]
        raw = f["a"]
        if (metres.shape != WIN_SHAPE or raw.shape != WIN_SHAPE
                or not np.allclose(raw * 0.3048, metres, rtol=0, atol=0.001, equal_nan=True)):
            raise UnitError("SNOWLVL cache differs from original GRIB2 metres")
        return metres


def reference_level_m(bundle: InputBundle, valid: datetime, feather_km: float) -> np.ndarray | None:
    """Project the actual NOAA sources in metres, excluding the blended edge and fill.

    Forecast hours 37-48 can fall between core files. Only reconstruct such
    hours when the bundle records both adjacent source leads from plan_steps.
    Never infer an interpolation from an absent or damaged exact-time file.
    """
    from .grid import area_mean_e_to_n
    cycle, version = bundle.run.nbm_cycle, bundle.run.nbm_version
    h = hours_between(cycle, valid)
    if not 0 < h <= MAX_LEAD_H or h != int(h):
        return None
    h = int(h)
    brackets = (getattr(bundle, "meta", None) or {}).get("snowlvl_brackets", {})
    if not isinstance(brackets, dict):
        return None
    if str(h) in brackets:
        pair = brackets[str(h)]
        if not (isinstance(pair, list) and len(pair) == 2 and all(type(i) is int for i in pair)):
            return None
        lo, hi = pair
        if not lo < h < hi or (lo, hi) not in zip(CORE_PHASE_LEADS, CORE_PHASE_LEADS[1:]):
            return None
        a = _grib_level_m(version, cycle, lo)
        b = _grib_level_m(version, cycle, hi)
        if a is None or b is None:
            return None
        w = (h - lo) / (hi - lo)
        metres = a * np.float32(1 - w) + b * np.float32(w)
    else:
        metres = _grib_level_m(version, cycle, h)
        if metres is None:
            return None
    projected = warp()(metres)
    interior = bundle.nbm_mask & (bundle.edge_dist_km >= feather_km)
    # Propagating NaNs also removes nodes straddling the edge of coverage.
    return area_mean_e_to_n(np.where(interior, projected, np.nan))


# ---------------------------------------------------------------- the step plan

@dataclass
class StepPlan:
    t0: datetime
    t1: datetime
    h0: int
    h1: int
    qpf: list            # [(product, lead, weight)] in file units (in); weight 1 or a fraction of a 6-h window
    qpf_rem: list        # remainder terms [(sign, product, lead, weight)] for the straddling window
    snow: list
    snow_rem: list
    phase: dict          # product -> [(lead, weight)] (1 entry = exact, 2 = linear in time)


def _hourly_terms(h0: int, h1: int, hourly: Sequence[int], six: Sequence[int]):
    """Terms giving the amount over hours (h0, h1] from an hourly product (leads ``hourly``) and a 6-hourly one (``six``)."""
    l1 = max(hourly) if hourly else 0
    terms, rem = [], []
    for k in range(h0 + 1, h1 + 1):
        if k <= l1:
            terms.append(("h", k, 1.0))
            continue
        w = 6 * math.ceil(k / 6)
        if w not in six:
            raise FileNotFoundError(f"6-h window ending f{w:03d} missing")
        if w - 6 < l1:  # straddles the last hourly lead: remainder over the hours after l1
            nrem = w - l1
            rem.append(("6", w, 1.0 / nrem, tuple(range(w - 5, l1 + 1))))
        else:
            terms.append(("6", w, 1.0 / 6.0))
    return terms, rem


def plan_steps(lst: dict, max_lead: int = MAX_LEAD_H, cycle: datetime | None = None, with_snowamt: bool = True) -> list[StepPlan]:
    """One StepPlan per internal step (C11 schedule) from a cycle listing."""
    ends = internal_step_ends(max_lead)
    plans = []
    h0 = 0
    qh, q6 = sorted(lst["qpf01"]), set(lst["qpf06"])
    sh, s6 = (sorted(lst.get("snowamt01", {})), set(lst.get("snowamt06", {}))) if with_snowamt else ([], set())
    for h1 in ends:
        qt, qr = _hourly_terms(h0, h1, qh, q6)
        st, sr = _hourly_terms(h0, h1, sh, s6) if with_snowamt and sh else ([], [])
        phase = {}
        for p in PHASE_PRODUCTS:
            leads = sorted(lst[p])
            if h1 in lst[p]:
                phase[p] = [(h1, 1.0)]
            else:
                lo = max((x for x in leads if x < h1), default=None)
                hi = min((x for x in leads if x > h1), default=None)
                if lo is None or hi is None or hi - lo > 6:
                    raise FileNotFoundError(f"{p}: no bracketing leads for f{h1:03d}")
                w = (h1 - lo) / (hi - lo)
                phase[p] = [(lo, 1.0 - w), (hi, w)]
        c = utc(cycle) if cycle else datetime(2000, 1, 1, tzinfo=timezone.utc)
        plans.append(StepPlan(c + timedelta(hours=h0), c + timedelta(hours=h1), h0, h1, qt, qr, st, sr, phase))
        h0 = h1
    return plans


def needed_reads(plans: Sequence[StepPlan], with_snowamt: bool = True) -> set[tuple[str, int]]:
    need = set()
    for pl in plans:
        for kind, lead, _w in pl.qpf:
            need.add(("qpf01" if kind == "h" else "qpf06", lead))
        for _k, w, _wt, hrs in pl.qpf_rem:
            need.add(("qpf06", w))
            need.update(("qpf01", h) for h in hrs)
        if with_snowamt:
            for kind, lead, _w in pl.snow:
                need.add(("snowamt01" if kind == "h" else "snowamt06", lead))
            for _k, w, _wt, hrs in pl.snow_rem:
                need.add(("snowamt06", w))
                need.update(("snowamt01", h) for h in hrs)
        for p, terms in pl.phase.items():
            need.update((p, lead) for lead, _w in terms)
    return need


def _accum(get, terms, rem, hourly_name, six_name):
    tot = None
    for kind, lead, w in terms:
        a = get(hourly_name if kind == "h" else six_name, lead) * np.float32(w)
        tot = a if tot is None else tot + a
    for _k, w6, wt, hrs in rem:
        inside = sum((get(hourly_name, h) for h in hrs), np.zeros(WIN_SHAPE, np.float32))
        a = np.maximum(get(six_name, w6) - inside, 0.0) * np.float32(wt)
        tot = a if tot is None else tot + a
    return tot


def native_step(plan: StepPlan, get, with_snowamt: bool = True) -> dict:
    """SI native-window arrays for one step; ``get(product, lead)`` returns the raw file-unit window."""
    q_in = _accum(get, plan.qpf, plan.qpf_rem, "qpf01", "qpf06")
    out = {"qpf_mm": (q_in * np.float32(25.4)).astype(np.float32)}
    for p, name in (("snowlvl", "snowlvl_m"), ("prbsnow", "psnow"), ("prbsleet", "psleet"), ("snowlr", "snowlr"),
                    ("temp", "t2m_c")):
        raw = sum((get(p, lead) * np.float32(w) for lead, w in plan.phase[p]), np.zeros(WIN_SHAPE, np.float32))
        out[name] = to_si(p, raw)
    if with_snowamt and (plan.snow or plan.snow_rem):
        out["nbm_snowamt_in"] = _accum(get, plan.snow, plan.snow_rem, "snowamt01", "snowamt06").astype(np.float32)
    for k, v in out.items():
        assert_si(k, v)
    return out


# ---------------------------------------------------------------- warp to E

def _bilinear_chunk(x, y, h, w):
    """Corner indices (4, n) int32 and weights (4, n) float32 of fractional (x, y) on an h x w grid (clamped to the grid)."""
    x = np.clip(x, 0, w - 1)
    y = np.clip(y, 0, h - 1)
    i0 = np.minimum(np.floor(x).astype(np.int32), w - 2)
    j0 = np.minimum(np.floor(y).astype(np.int32), h - 2)
    fx = (x - i0).astype(np.float32)
    fy = (y - j0).astype(np.float32)
    base = j0 * np.int32(w) + i0
    idx = np.stack([base, base + 1, base + w, base + w + 1]).astype(np.int32)
    wts = np.stack([(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy]).astype(np.float32)
    return idx, wts


def _apply(a: np.ndarray, idx: np.ndarray, wts: np.ndarray) -> np.ndarray:
    """Weighted 4-corner gather, corner by corner (small temporaries); NaN corners are dropped and the weights renormalised."""
    flat = np.asarray(a, dtype=np.float32).ravel()
    num = np.zeros(idx.shape[1], np.float32)
    den = np.zeros(idx.shape[1], np.float32)
    nan_seen = False
    for k in range(4):
        v = flat[idx[k]]
        ok = np.isfinite(v)
        if not ok.all():
            nan_seen = True
            v = np.where(ok, v, np.float32(0.0))
            den += np.where(ok, wts[k], np.float32(0.0))
        else:
            den += wts[k]
        num += v * wts[k]
    if not nan_seen:
        return num
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 1e-6, num / den, np.float32(np.nan)).astype(np.float32)


class Warp:
    """Bilinear LCC (native window) -> E; outside the LCC grid -> NaN. Built in row chunks so the set-up stays near 100 MB."""

    def __init__(self, chunk_rows: int = 128):
        h, w = WIN_SHAPE
        lons = SOLVE.lons
        idx_parts, wts_parts, flat_parts = [], [], []
        inside = np.zeros(E_SHAPE, bool)
        for r0 in range(0, SOLVE.ny, chunk_rows):
            r1 = min(SOLVE.ny, r0 + chunk_rows)
            lon, lat = np.meshgrid(lons, SOLVE.lats[r0:r1])
            cf, rf = NBM_GRID.to_colrow(lon, lat)
            ins = (cf >= -0.5) & (cf <= NBM_GRID.nx - 0.5) & (rf >= -0.5) & (rf <= NBM_GRID.ny - 0.5)
            inside[r0:r1] = ins
            idx, wts = _bilinear_chunk((cf - WIN_C0)[ins], (rf - WIN_R0)[ins], h, w)
            idx_parts.append(idx)
            wts_parts.append(wts)
            flat_parts.append((np.flatnonzero(ins.ravel()) + r0 * SOLVE.nx).astype(np.int32))
        self.idx = np.concatenate(idx_parts, axis=1)
        self.wts = np.concatenate(wts_parts, axis=1)
        self.flat_inside = np.concatenate(flat_parts)
        self.inside = inside

    def __call__(self, native: np.ndarray) -> np.ndarray:
        out = np.full(E_SHAPE[0] * E_SHAPE[1], np.nan, dtype=np.float32)
        out[self.flat_inside] = _apply(native, self.idx, self.wts)
        return out.reshape(E_SHAPE)


@lru_cache(maxsize=1)
def warp() -> Warp:
    return Warp()


class SubgridWarp:
    """Bilinear from a regular lat (descending) / lon (ascending) grid (GFS / ECMWF subgrid) to E. Both grids are regular
    lon/lat, so the bilinear weights are separable: interpolate along lon per source row, then along lat (no per-pixel tables)."""

    def __init__(self, lat: np.ndarray, lon: np.ndarray):
        dlat = float(lat[0] - lat[1])
        dlon = float(lon[1] - lon[0])
        ny, nx = len(lat), len(lon)
        x = (SOLVE.lons - float(lon[0])) / dlon
        y = (float(lat[0]) - SOLVE.lats) / dlat
        if x.min() < 0 or x.max() > nx - 1 or y.min() < 0 or y.max() > ny - 1:
            raise ValueError("subgrid does not cover E")
        self.i0 = np.minimum(np.floor(x).astype(np.int64), nx - 2)
        self.fx = (x - self.i0).astype(np.float32)
        self.j0 = np.minimum(np.floor(y).astype(np.int64), ny - 2)
        self.fy = (y - self.j0).astype(np.float32)[:, None]
        self.key = (float(lat[0]), float(lat[-1]), ny, float(lon[0]), float(lon[-1]), nx)

    def __call__(self, a: np.ndarray) -> np.ndarray:
        a = np.asarray(a, dtype=np.float32)
        rows = a[:, self.i0] * (1 - self.fx) + a[:, self.i0 + 1] * self.fx          # (ny_src, 1841)
        return (rows[self.j0] * (1 - self.fy) + rows[self.j0 + 1] * self.fy).astype(np.float32)


_SUBWARPS: dict = {}


def subgrid_warp(lat: np.ndarray, lon: np.ndarray) -> SubgridWarp:
    key = (float(lat[0]), float(lat[-1]), len(lat), float(lon[0]), float(lon[-1]), len(lon))
    if key not in _SUBWARPS:
        _SUBWARPS[key] = SubgridWarp(lat, lon)
    return _SUBWARPS[key]


# ---------------------------------------------------------------- statics: NBM mask and distance inside the edge

def edge_distance_km(mask: np.ndarray) -> np.ndarray:
    """Great-circle distance (km, R 6371 km, C1) from every True pixel of an E mask to the nearest False pixel; 0 where False."""
    from scipy.ndimage import binary_dilation
    from scipy.spatial import cKDTree
    mask = np.asarray(mask, bool)
    outside = ~mask
    border = outside & binary_dilation(mask, structure=np.ones((3, 3), bool))
    out = np.zeros(mask.shape, np.float32)
    if not border.any() or not mask.any():
        out[mask] = np.inf if not border.any() else 0.0
        return out
    lon, lat = SOLVE.mesh()

    def xyz(lo, la):
        lo, la = np.radians(lo), np.radians(la)
        return np.column_stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)])

    tree = cKDTree(xyz(lon[border], lat[border]))
    d, _ = tree.query(xyz(lon[mask], lat[mask]), k=1, workers=-1)
    out[mask] = (2.0 * EARTH_R_M / 1000.0 * np.arcsin(np.clip(d / 2.0, 0, 1))).astype(np.float32)
    return out


def static_dir() -> Path:
    return nbm_cache_root() / "static"


def nbm_statics(ref_native: np.ndarray | None = None, refresh: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """(nbm_mask, edge_dist_km) on E, cached. The mask = inside the LCC grid with finite data in ``ref_native`` (any NBM
    window, e.g. the first snowlvl); small interior holes (< 50 px) are filled before the edge distance."""
    d = static_dir()
    pm, pe = d / "nbm_mask.npy", d / "edge_dist_km.npy"
    if pm.exists() and pe.exists() and not refresh:
        return np.load(pm, mmap_mode="r"), np.load(pe, mmap_mode="r")
    if ref_native is None:
        raise FileNotFoundError("NBM statics not cached yet: pass a reference window")
    from scipy.ndimage import binary_fill_holes, label
    w = warp()
    e = w(ref_native)
    mask = np.isfinite(e)
    holes = binary_fill_holes(mask) & ~mask
    lab, n = label(holes)
    if n:
        sizes = np.bincount(lab.ravel())
        small_ids = np.flatnonzero(sizes < 50)
        # label 0 (everything that is not a hole) is never small, so `[1:]` dropped the first small HOLE instead (it then kept
        # an interior edge and a 75 km fill feather around it) (B2/B3 review; the 2026 masks have no holes [V])
        small = np.isin(lab, small_ids[small_ids > 0])
        mask = mask | (small & w.inside)
    dist = edge_distance_km(mask)
    d.mkdir(parents=True, exist_ok=True)
    np.save(pm, mask)
    np.save(pe, dist)
    (d / "statics.json").write_text(json.dumps({"window": [WIN_R0, WIN_R1, WIN_C0, WIN_C1], "inside_frac": float(mask.mean()),
                                                "edge_dist_max_km": float(dist.max()), "built_at": iso(datetime.now(timezone.utc))}))
    return np.load(pm, mmap_mode="r"), np.load(pe, mmap_mode="r")


# ---------------------------------------------------------------- percentile windows (C6, DESIGN 1.6)

def pct_window_end(leads: Sequence[int], cycle: datetime, origin: datetime, span_h: int) -> datetime | None:
    """End of the first full NBM window after the origin: the first valid time V with V - span >= origin (C6)."""
    c = utc(cycle)
    for h in sorted(leads):
        v = c + timedelta(hours=h)
        if v - timedelta(hours=span_h) >= utc(origin):
            return v
    return None


# ---------------------------------------------------------------- fetch (downloads only)

def peak_rss_mb() -> float:
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return r / 1e6 if sys.platform == "darwin" else r / 1e3  # macOS bytes, Linux KiB


@dataclass
class NbmFetch:
    version: str
    cycle: datetime
    listing: dict
    plans: list
    pct: dict              # key -> {"valid": datetime, "lead": int} or absent
    reads: dict            # {"cog": n, "core": n, "cached": n}
    seconds: float
    with_snowamt: bool
    root: Path


def fetch(cycle: datetime, version: str | None = None, origin: datetime | None = None, with_snowamt: bool = True,
          workers: int = 16, root: Path | None = None, listing: dict | None = None, pct_back_h: int = 18,
          log=print) -> NbmFetch:
    """Download (or reuse) every NBM window the cycle's 108 steps and the two C6 percentile windows need. The percentile
    windows come from this cycle when it has them, else from the newest earlier synoptic cycle (up to ``pct_back_h``) whose
    first full window after the origin exists; ``pct[key]["cycle"]`` records which."""
    t0 = time.time()
    c = utc(cycle)
    if c.hour % 6:
        raise ValueError(f"{iso(c)}: only synoptic cycles (00/06/12/18z) are supported (see module docstring)")
    version = version or version_for(c)
    live = version == "blendv5.1"
    lst = listing or (operational_listing(c, log) if live else list_cycle(version, c))
    reads = {"cog": 0, "core": 0, "cached": 0}
    if live and lst.get("snowamt01", {}).get(48):
        # Probe the WHOLE extension before selecting the accumulation schedule.
        # A late or interrupted upload must not cost a fresh deterministic run.
        extra = [(p, h, lst[p][h]) for p in ("qpf01", "snowamt01") for h in range(37, 49)]
        try:
            with ThreadPoolExecutor(min(8, workers)) as ex:
                for r in ex.map(lambda j: _fetch_one(version, c, *j, root), extra):
                    reads["cached" if r["cached"] else "cog"] += 1
        except (OSError, ValueError, RuntimeError) as exc:
            log(f"NBM hourly extension unavailable, retaining the complete core schedule: {exc}")
            lst, _ = with_core_schedule({})
    probs = check_complete(lst, need_pct=False)
    lst, swapped = with_core_schedule(lst)
    if swapped:
        log(f"nbm {version} {iso(c)}: no COGs for {swapped}: GRIB2 core schedule")
    plans = plan_steps(lst, cycle=c, with_snowamt=with_snowamt)
    need = needed_reads(plans, with_snowamt=with_snowamt)
    origin = utc(origin) if origin else c
    pct: dict = {}
    for s in ("24", "72"):
        key = f"qpf{s}"
        products = tuple(f"{key}p{q}" for q in ("10", "50", "90"))
        for k in range(pct_back_h // 6 + 1):
            pc = c - timedelta(hours=6 * k)
            try:
                plst = lst if k == 0 and all(p in lst for p in products) else list_cycle(version, pc, products)
                leads = set.intersection(*(set(plst.get(p, {})) for p in products))
                end = pct_window_end(sorted(leads), pc, origin, int(s))
                if end is None:
                    continue
                lead = int(round(hours_between(pc, end)))
                # The three members must be a complete, co-issued set. Keep
                # archive failures separate from deterministic availability.
                for p in products:
                    r = _fetch_one(version, pc, p, lead, plst[p][lead], root)
                    reads["cached" if r["cached"] else "cog"] += 1
                low, mid, high = (load_native(native_path(version, pc, p, lead, root)) for p in products)
                if not np.any(np.isfinite(low + mid + high)) or np.any((low > mid) | (mid > high)):
                    raise UnitError(f"{key} invalid percentile order or coverage")
            except (OSError, ValueError, RuntimeError, ET.ParseError) as exc:
                log(f"NBM {iso(pc)} {key} range unavailable: {exc}")
                continue
            pct[key] = {"valid": end, "lead": lead, "cycle": pc}
            if k:
                log(f"nbm {version} {iso(c)}: {key} percentiles from the {iso(pc)} cycle (not yet published for this one)")
            break
        else:
            log(f"nbm {version} {iso(c)}: no {key} percentile window after origin {iso(origin)} within {pct_back_h} h")
    missing = sorted((p, h) for p, h in need
                     if lst.get(p, {}).get(h) is None and not native_path(version, c, p, h, root).exists())
    cog = sorted(need.difference(missing))
    if live:
        cog = [(p, h) for p, h in cog if not (p in ("qpf01", "snowamt01") and 37 <= h <= 48)]

    def job(item):
        p, h = item
        return _fetch_one(version, c, p, h, lst.get(p, {}).get(h), root)

    with ThreadPoolExecutor(workers) as ex:
        for r in ex.map(job, cog):
            reads["cached" if r["cached"] else "cog"] += 1
    if missing:
        log(f"nbm {version} {iso(c)}: {len(missing)} windows not on the COG bucket -> GRIB2 core ({missing[:4]}...)")
        for r in core_fallback(version, c, missing, root):
            reads["core"] += 1
    if probs:
        log(f"nbm {version} {iso(c)} listing problems (cycle may be incomplete): {probs[:4]}")
    return NbmFetch(version, c, lst, plans, pct, reads, round(time.time() - t0, 1), with_snowamt, root or nbm_cache_root())


# ---------------------------------------------------------------- the lazy store

@dataclass
class NativeStepLoader:
    """Lazy step of the native store: `load()` decompresses one native ``.npz`` and warps it (and the fill) to E."""

    t0: datetime
    t1: datetime
    path: Path
    fill_path: Path | None = None
    fill_index: int | None = None

    def load(self) -> StepInputs:
        w = warp()
        with np.load(self.path) as z:
            arrs = {k: w(z[k]) for k in ("qpf_mm", "snowlvl_m", "psnow", "psleet", "snowlr", "t2m_c")}
            snow = w(z["nbm_snowamt_in"]) if "nbm_snowamt_in" in z.files else None
        fill = None
        if self.fill_path is not None:
            fz = np.load(self.fill_path, mmap_mode="r")
            lat = np.load(self.fill_path.with_name("fill_lat.npy"))
            lon = np.load(self.fill_path.with_name("fill_lon.npy"))
            fill = subgrid_warp(lat, lon)(np.asarray(fz[self.fill_index]))
            fill = np.where(np.isfinite(fill), np.maximum(fill, 0.0), np.nan).astype(np.float32)
        for a in list(arrs.values()) + [snow, fill]:
            if a is not None:
                a.setflags(write=False)
        return StepInputs(self.t0, self.t1, qpf_fill_mm=fill, nbm_snowamt_in=snow, **arrs)


def _save_npy(path: Path, a: np.ndarray, dtype) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp.npy")
    np.save(tmp, np.ascontiguousarray(a, dtype=dtype), allow_pickle=False)
    os.replace(tmp, path)


def _write_forcing(root: Path, cycle: datetime, f: Forcing) -> dict:
    d = root / f"forcing_{int(round(hours_between(cycle, f.valid))):03d}"
    d.mkdir(parents=True, exist_ok=True)
    _save_npy(d / "lat.npy", f.lat, np.float64)
    _save_npy(d / "lon.npy", f.lon, np.float64)
    for n in ("u", "v", "t_k", "rh_pct", "gh_m", "t_sfc_k", "land", "icec"):
        _save_npy(d / f"{n}.npy", getattr(f, n), np.float32)
    has_fill = f.fill_levels_hpa is not None
    if has_fill:
        for n in ("fill_t_k", "fill_rh_pct", "fill_gh_m"):
            _save_npy(d / f"{n}.npy", getattr(f, n), np.float32)
    return {"valid": iso(f.valid), "dir": d.name, "levels_hpa": list(f.levels_hpa),
            "fill_levels_hpa": list(f.fill_levels_hpa) if has_fill else None}


def _read_forcing(d: Path, e: dict) -> Forcing:
    mm = lambda n: np.load(d / f"{n}.npy", mmap_mode="r")  # noqa: E731
    fill = e.get("fill_levels_hpa")
    return Forcing(valid=parse_iso(e["valid"]), lat=np.load(d / "lat.npy"), lon=np.load(d / "lon.npy"),
                   levels_hpa=tuple(e["levels_hpa"]), u=mm("u"), v=mm("v"), t_k=mm("t_k"), rh_pct=mm("rh_pct"),
                   gh_m=mm("gh_m"), t_sfc_k=mm("t_sfc_k"), land=mm("land"), icec=mm("icec"),
                   fill_levels_hpa=tuple(fill) if fill else None,
                   fill_t_k=mm("fill_t_k") if fill else None, fill_rh_pct=mm("fill_rh_pct") if fill else None,
                   fill_gh_m=mm("fill_gh_m") if fill else None)


def open_bundle(root: str | Path) -> InputBundle:
    """Open a bundle of either store lazily (``inputs.json`` = native store, ``bundle.json`` = B1's E-grid ``.npy`` store)."""
    root = Path(root)
    if (root / "bundle.json").exists():
        from .bundle import open_bundle as open_npy
        return open_npy(root)
    doc = json.loads((root / "inputs.json").read_text())
    if doc.get("version") != STORE_VERSION or doc.get("store") != "native":
        raise ValueError(f"{root}: inputs.json version/store {doc.get('version')}/{doc.get('store')}")
    run = RunId.from_json(doc["run"])
    fill = root / "fill" / "fill_mm.npy"
    steps = [NativeStepLoader(parse_iso(s["t0"]), parse_iso(s["t1"]), root / s["file"],
                              fill if fill.exists() else None, i if fill.exists() else None)
             for i, s in enumerate(doc["steps"])]
    forcing = [_read_forcing(root / e["dir"], e) for e in doc["forcing"]]
    pct = {}
    for key, ent in doc.get("pct", {}).items():
        pct[key] = {p: np.load(root / "pct" / f"{key}_p{p}.npy", mmap_mode="r") for p in (10, 50, 90)}
        pct[key]["valid"] = parse_iso(ent["valid"])
        if ent.get("cycle"):
            pct[key]["cycle"] = parse_iso(ent["cycle"])   # NBM cycle the percentiles came from (may precede run.nbm_cycle)
    return InputBundle(run=run, steps=steps, forcing=forcing, pct=pct,
                       nbm_mask=np.load(root / "static" / "nbm_mask.npy", mmap_mode="r"),
                       edge_dist_km=np.load(root / "static" / "edge_dist_km.npy", mmap_mode="r"),
                       timings=doc.get("timings", {}), root=root, meta=doc.get("meta", {}))


def _cache_getter(nf: NbmFetch):
    cache: dict = {}

    def get(product: str, lead: int) -> np.ndarray:
        k = (product, lead)
        if k not in cache:
            cache[k] = load_native(native_path(nf.version, nf.cycle, product, lead, nf.root))
        return cache[k]

    def drop_before(h: int) -> None:
        for k in [k for k in cache if k[1] < h - 7]:
            del cache[k]

    return get, drop_before


def build_bundle(nbm_cycle: datetime | None = None, version: str | None = None, gfs_cycle: datetime | None = None,
                 fill_source: str = "ecmwf", fill_cycle: datetime | None = None, origin: datetime | None = None,
                 root: str | Path | None = None, store: str = "native", via: str = "auto", nomads_base: str = atmos.NOMADS,
                 with_snowamt: bool = True, overwrite: bool = False, log=print) -> InputBundle:
    """Fetch every input of one NBM cycle and write a bundle (C11). Live: ``nbm_cycle=None`` picks the newest complete
    synoptic cycle; ``origin`` (default: the NBM cycle, the replay convention of DESIGN O9) sets the C6 percentile windows.

    Returns the opened (lazy) InputBundle. Timings, read counts, transports and peak RSS go into ``inputs.json`` ``timings`` /
    ``meta``."""
    from . import canada
    t_all = time.time()
    timings: dict = {}
    meta: dict = {}
    version = version or (version_for(nbm_cycle) if nbm_cycle else LIVE_VERSION)
    listing = None
    if nbm_cycle is None:
        t = time.time()
        nbm_cycle, listing = latest_complete(version, log=log)
        timings["discover"] = round(time.time() - t, 1)
    c = utc(nbm_cycle)
    origin = utc(origin) if origin else c
    out = Path(root) if root else bundle_dir(default_bundle_root(), version, c)
    if out.exists() and ((out / "inputs.json").exists() or (out / "bundle.json").exists()) and not overwrite:
        log(f"bundle exists: {out}")
        return open_bundle(out)
    if out.exists() and overwrite:
        from .bundle import remove_store
        remove_store(out)
    out.mkdir(parents=True, exist_ok=True)

    # 1. NBM downloads
    nf = fetch(c, version, origin=origin, with_snowamt=with_snowamt, listing=listing, log=log)
    timings["nbm"] = nf.seconds
    meta["nbm_reads"] = nf.reads
    meta["nbm_reads_total"] = sum(nf.reads.values())
    meta["snow_hourly_end"] = max(nf.listing.get("snowamt01", {}), default=0)
    # Preserve the worker's actual interpolation schedule. This stays in the
    # input bundle and never adds source grids to the public payload.
    meta["snowlvl_brackets"] = {
        str(pl.h1): [lead for lead, _ in pl.phase["snowlvl"]]
        for pl in nf.plans if len(pl.phase["snowlvl"]) == 2
    }
    log(f"nbm {version} {iso(c)}: reads {nf.reads} in {nf.seconds} s")

    # 2. native steps (SI) + statics
    t = time.time()
    get, drop = _cache_getter(nf)
    ref = to_si("snowlvl", get("snowlvl", nf.plans[0].h1))
    mask, edge = nbm_statics(ref)
    steps_doc = []
    ndir = out / "native"
    ndir.mkdir(exist_ok=True)
    for pl in nf.plans:
        arrs = native_step(pl, get, with_snowamt)
        f = ndir / f"step_{pl.h1:03d}.npz"
        np.savez_compressed(f, **arrs)
        steps_doc.append({"t0": iso(pl.t0), "t1": iso(pl.t1), "file": f"native/{f.name}"})
        drop(pl.h1)
    timings["nbm_steps"] = round(time.time() - t, 1)

    # 3. percentiles on E (mm)
    t = time.time()
    pct_doc = {}
    w = warp()
    for key, ent in nf.pct.items():
        for q in (10, 50, 90):
            prod = f"{key}p{q}"
            raw = load_native(native_path(nf.version, ent["cycle"], prod, ent["lead"], nf.root))
            _save_npy(out / "pct" / f"{key}_p{q}.npy", w(to_si(prod, raw)), np.float32)
        span = int(key[3:])
        pct_doc[key] = {"valid": iso(ent["valid"]), "start": iso(ent["valid"] - timedelta(hours=span)),
                        "cycle": iso(ent["cycle"]), "lead": ent["lead"]}
    timings["pct"] = round(time.time() - t, 1)

    # 4. GFS forcing
    t = time.time()
    vt = atmos.forcing_valid_times(c)
    if gfs_cycle is None:
        gfs_cycle = atmos.gfs_cycle_for(c, vt)
    forcing, finfo = atmos.fetch_forcing(gfs_cycle, vt, via=via, nomads_base=nomads_base, log=log)
    timings["gfs"] = round(time.time() - t, 1)
    meta["gfs"] = finfo
    log(f"gfs {iso(gfs_cycle)}: {len(forcing)} times via {finfo['via']} {finfo['counts']} in {timings['gfs']} s")

    # 5. fill model (QPF per step on the subgrid + column per forcing time)
    t = time.time()
    fill = canada.fill_inputs(c, [(pl.t0, pl.t1) for pl in nf.plans], vt, source=fill_source, fill_cycle=fill_cycle,
                              gfs_cycle=gfs_cycle, log=log)
    timings["fill"] = round(time.time() - t, 1)
    meta["fill"] = fill.info
    if fill.step_mm is not None:
        _save_npy(out / "fill" / "fill_mm.npy", fill.step_mm, np.float32)
        _save_npy(out / "fill" / "fill_lat.npy", fill.lat, np.float64)
        _save_npy(out / "fill" / "fill_lon.npy", fill.lon, np.float64)
    if fill.columns is not None:
        forcing = [Forcing(valid=f.valid, lat=f.lat, lon=f.lon, levels_hpa=f.levels_hpa, u=f.u, v=f.v, t_k=f.t_k,
                           rh_pct=f.rh_pct, gh_m=f.gh_m, t_sfc_k=f.t_sfc_k, land=f.land, icec=f.icec,
                           fill_levels_hpa=tuple(FILL_LEVELS_HPA), fill_t_k=col["t_k"], fill_rh_pct=col["rh_pct"],
                           fill_gh_m=col["gh_m"])
                   for f, col in zip(forcing, fill.columns)]

    # 6. write the store
    t = time.time()
    _save_npy(out / "static" / "nbm_mask.npy", mask, np.bool_)
    _save_npy(out / "static" / "edge_dist_km.npy", edge, np.float32)
    fdoc = [_write_forcing(out, c, f) for f in forcing]
    run = RunId(version, c, utc(gfs_cycle), fill.source, fill.cycle)
    timings["write"] = round(time.time() - t, 1)
    timings["total"] = round(time.time() - t_all, 1)
    meta.update({"origin": iso(origin), "pct_windows": pct_doc, "peak_rss_mb": round(peak_rss_mb(), 1),
                 "steps": len(steps_doc), "forcing_times": len(fdoc), "built_at": iso(datetime.now(timezone.utc)),
                 "listing_counts": {p: len(v) for p, v in nf.listing.items()}})
    doc = {"version": STORE_VERSION, "store": "native", "run": run.to_json(), "steps": steps_doc, "forcing": fdoc,
           "pct": pct_doc, "timings": timings, "meta": meta}
    tmp = out / "inputs.json.tmp"
    tmp.write_text(json.dumps(doc, indent=1))
    os.replace(tmp, out / "inputs.json")
    b = open_bundle(out)
    if store == "npy":
        b = materialise(b, out.with_name(out.name + "-npy"), log=log)
    log(f"bundle {out}: {len(steps_doc)} steps, {len(fdoc)} forcing, pct {list(pct_doc)}, {timings['total']} s, "
        f"peak RSS {meta['peak_rss_mb']} MB")
    return b


def materialise(b: InputBundle, root: Path, log=print) -> InputBundle:
    """Write B1's E-grid .npy store (C11 storage text) from any bundle; about 11 GB per full bundle."""
    from .bundle import BundleWriter, open_bundle as open_npy
    need = len(b.steps) * 8 * E_SHAPE[0] * E_SHAPE[1] * 4
    free = shutil.disk_usage(root.parent if root.parent.exists() else Path.home()).free
    if free < need * 1.2:
        raise OSError(f"materialise needs about {need / 1e9:.1f} GB, {free / 1e9:.1f} GB free")
    w = BundleWriter(root, b.run, overwrite=True)
    for s in b.steps:
        w.write_step(s.load())
    for f in b.forcing:
        w.write_forcing(f)
    for key, ent in b.pct.items():
        w.write_pct(key, {p: ent[p] for p in (10, 50, 90)}, ent["valid"])
    w.write_static(b.nbm_mask, b.edge_dist_km)
    w.finish(b.timings, **b.meta)
    return open_npy(root)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Fetch one NBM cycle (+ GFS forcing + fill) into a snow InputBundle.")
    ap.add_argument("--cycle", help="NBM cycle YYYYMMDDHH (default: newest complete synoptic v5.0 cycle)")
    ap.add_argument("--version", choices=VERSIONS)
    ap.add_argument("--gfs-cycle", help="YYYYMMDDHH (default: production pairing)")
    ap.add_argument("--fill", default="ecmwf", choices=("ecmwf", "gfs", "none"))
    ap.add_argument("--origin", help="ISO origin for the percentile windows (default: the NBM cycle)")
    ap.add_argument("--via", default="auto", choices=("auto", "nomads", "s3"))
    ap.add_argument("--nomads-base", default=atmos.NOMADS, help="override (e.g. an unreachable host to test the S3 fallback)")
    ap.add_argument("--overwrite", action="store_true")
    ap.add_argument("--list", action="store_true", help="only list the cycle and print completeness")
    a = ap.parse_args(argv)
    cyc = datetime.strptime(a.cycle, "%Y%m%d%H").replace(tzinfo=timezone.utc) if a.cycle else None
    if a.list:
        cyc = cyc or latest_complete(a.version or LIVE_VERSION)[0]
        v = a.version or version_for(cyc)
        lst = list_cycle(v, cyc)
        print(json.dumps({"cycle": iso(cyc), "version": v, "counts": {p: len(x) for p, x in lst.items()},
                          "problems": check_complete(lst)}, indent=1))
        return 0
    gfs = datetime.strptime(a.gfs_cycle, "%Y%m%d%H").replace(tzinfo=timezone.utc) if a.gfs_cycle else None
    origin = datetime.fromisoformat(a.origin.replace("Z", "+00:00")) if a.origin else None
    b = build_bundle(cyc, a.version, gfs, fill_source=a.fill, origin=origin, via=a.via, nomads_base=a.nomads_base,
                     overwrite=a.overwrite)
    print(json.dumps({"root": str(b.root), "timings": b.timings, "meta": {k: b.meta[k] for k in
                      ("nbm_reads", "peak_rss_mb", "steps", "forcing_times", "pct_windows") if k in b.meta}}, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
