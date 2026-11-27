"""Measured bathymetry for Lake Ontario (NOAA NCEI) and CHS NONNA-100 lakes (Lac Saint-Jean, Grand Lake NB).

Exact survey data only. Every output cell is a value read from a published survey grid (nearest node, no
interpolation between nodes) or NaN. Nothing is modelled, estimated or extrapolated; a lake part with no survey
cell stays NaN.

Sources
  * Lake Ontario: NOAA NCEI "Bathymetry of Lake America (formerly Lake Ontario)" 3 arc-second grid
    (ontario_lld.grd, netCDF; heights in metres relative to Low Water Datum 74.2 m IGLD85, negative = below datum).
    Its nodes sit on exact multiples of 1/1200 degree, so the output grid is the NCEI grid itself (identity read).
  * Canadian Hydrographic Service NONNA-100 through its public WCS (Depth, metres positive down, Chart Datum).
    The WCS serves a Web-Mercator mosaic (EPSG:3857, 152.79 m pixel, ~100 m on the ground at these latitudes);
    each 1/1200-degree output cell takes the NONNA pixel its centre falls in (nearest neighbour).
    The WCS band is called "Depth" but is signed as an elevation (negative below Chart Datum); depth = -value, and
    positive values (CHS drying heights: measured bed above datum) become depth 0.
    Lake Ontario uses NONNA only in lake cells where NCEI has no bathymetric value (no node north of 44.25 N / east
    of 76.05 W, NaN embayments, or NCEI's own land topography inside the OSM water polygon); a cell is always
    exactly one source, the two datums are never averaged or blended. NCEI heights above LWD are never turned
    into depths.

Clipping: the exact OpenStreetMap lake polygon (Overpass `out geom`, one request per lake, cached in
workers/.scratch/lake-depth/src/osm_<slug>.json). Cells whose centre is outside the polygon, or on an island
(inner ring), are NaN.

Output (common intermediate format): workers/.scratch/lake-depth/intermediate/<slug>.npz + <slug>.json

Run:  /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.ncei_nonna [ontario|lac-saint-jean|grand-lake-nb]
      (from /Users/vbz/Claude/ne-surf-claude/workers)
"""
from __future__ import annotations

import gzip
import json
import math
import shutil
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import certifi
import numpy as np
from shapely.geometry import LineString, MultiPolygon, Polygon, mapping
from shapely.ops import linemerge, polygonize, unary_union

ROOT = Path(__file__).resolve().parents[3]
SCRATCH = ROOT / "workers" / ".scratch" / "lake-depth"
SRC = SCRATCH / "src"
OUT = SCRATCH / "intermediate"

RES = 1.0 / 1200.0            # 3 arc-seconds
_SSL = ssl.create_default_context(cafile=certifi.where())
UA = "ne-surf/0.1 (open-source New England surf map; lake bathymetry build)"

OVERPASS = "https://overpass-api.de/api/interpreter"
NCEI_URL = "https://www.ngdc.noaa.gov/mgg/greatlakes/ontario/data/netcdf/ontario_lld.grd.gz"
NONNA_WCS = "https://nonna-geoserver.data.chs-shc.ca/geoserver/wcs"
NONNA_COVERAGE = "nonna__NONNA 100 Coverage"
NONNA_NIL = 3.0e38            # WCS nilValue is 3.4028234663852886E38 (float32 max)
R_MERC = 6378137.0

NONNA_LICENCE = (
    "Open Government Licence - Canada (https://open.canada.ca/en/open-government-licence-canada) as listed on the "
    "open.canada.ca record d3881c4c-650d-4070-bf9b-1e00aabf0a1d, AND the CHS NONNA Licence "
    "(https://api-proxy.edh-cde.dfo-mpo.gc.ca/catalogue/records/d3881c4c-650d-4070-bf9b-1e00aabf0a1d/attachments/"
    "CHS_NONNA_LICENCE-LICENCE_NONNA_DU_SHC.pdf): NOT FOR NAVIGATION; clause 7 requires the notice in 'credit' "
    "in a prominent location on any derivative product; clause 2: CHS copyright must not be sold, licensed, leased, "
    "assigned or given to a third party."
)
NONNA_CREDIT = (
    "This product was made by ne-surf and contains intellectual property of the Canadian Hydrographic Service (CHS) "
    "of the Department of Fisheries and Oceans. This product does not meet the requirements of the Navigation Safety "
    "Regulations, 2020 under the Canada Shipping Act, 2001. Charts and publications issued by or on the authority of "
    "CHS must be used to meet the requirements of those regulations. The copyright in the data are and remain the "
    "property of His Majesty the King in Right of Canada and shall not be sold, licensed, leased, assigned or given "
    "to a third party. The incorporation of CHS data in this product does not constitute an endorsement or an "
    "approval of this product by the Canadian Hydrographic Service, the Department of Fisheries and Oceans or His "
    "Majesty the King in Right of Canada. FOR NON-NAVIGATIONAL USE ONLY."
)
NCEI_CREDIT = (
    "National Geophysical Data Center, 1999. Bathymetry of Lake America (formerly Lake Ontario). "
    "National Geophysical Data Center, NOAA. doi:10.7289/V56H4FBH"
)
NCEI_LICENCE = (
    "US Government work, not subject to copyright in the United States; NCEI asks to be acknowledged as the source "
    "using its citation and DOI (https://www.ncei.noaa.gov/products/great-lakes-bathymetry, FAQ 'Are there data "
    "usage restrictions?')"
)


# ---------------------------------------------------------------- http

def http_get(url: str, data: bytes | None = None, timeout: int = 300, tries: int = 4) -> bytes:
    """GET (or POST when data is given); waits 30 s and retries on 429 / 5xx."""
    last: Exception | None = None
    for attempt in range(tries):
        req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=_SSL) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429 or e.code >= 500:
                print(f"  HTTP {e.code} from {url[:80]}; waiting 30 s (try {attempt + 1}/{tries})")
                time.sleep(30)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
            print(f"  {e} from {url[:80]}; waiting 30 s (try {attempt + 1}/{tries})")
            time.sleep(30)
    raise RuntimeError(f"giving up on {url}: {last}")


# ---------------------------------------------------------------- OSM polygon

def overpass_lake(slug: str, query: str) -> dict:
    """One Overpass request per lake, cached."""
    cache = SRC / f"osm_{slug}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    body = urllib.parse.urlencode({"data": query}).encode()
    raw = http_get(OVERPASS, data=body, timeout=600)
    cache.write_bytes(raw)
    return json.loads(raw)


def _rings(lines: list[LineString]) -> tuple[list[Polygon], float, float]:
    """Close way fragments into rings. Returns polygons and (input length, length used in rings)."""
    if not lines:
        return [], 0.0, 0.0
    merged = linemerge(lines)
    polys = list(polygonize(merged))
    total = sum(ln.length for ln in lines)
    used = sum(p.exterior.length for p in polys)
    return polys, total, used


def lake_polygon(osm: dict, name_hint: str) -> tuple[int | None, str, object, dict]:
    """Largest natural=water element in the response -> (osm id, type, shapely (Multi)Polygon, notes)."""
    best = None
    for el in osm.get("elements", []):
        if el["type"] == "relation":
            outer, inner = [], []
            for m in el.get("members", []):
                if m.get("type") != "way" or "geometry" not in m:
                    continue
                ls = LineString([(p["lon"], p["lat"]) for p in m["geometry"]])
                (inner if m.get("role") == "inner" else outer).append(ls)
            op, ot, ou = _rings(outer)
            ip, it, iu = _rings(inner)
            if not op:
                continue
            # polygonize() also returns the holes' fill as separate faces when outer rings nest; union is fine for
            # lakes (outer rings never nest), holes come from the inner ways.
            geom = unary_union(op)
            if ip:
                geom = geom.difference(unary_union(ip))
            notes = {"outer_ways": len(outer), "inner_ways": len(inner),
                     "outer_closed_frac": round(ou / ot, 4) if ot else None,
                     "inner_closed_frac": round(iu / it, 4) if it else None,
                     "islands": len(ip)}
            cand = (el["id"], "relation", geom, notes)
        elif el["type"] == "way" and "geometry" in el:
            pts = [(p["lon"], p["lat"]) for p in el["geometry"]]
            if len(pts) < 4 or pts[0] != pts[-1]:
                continue
            cand = (el["id"], "way", Polygon(pts), {"islands": 0})
        else:
            continue
        if best is None or cand[2].area > best[2].area:
            best = cand
    if best is None:
        raise RuntimeError(f"no closed OSM water polygon for {name_hint}")
    return best


# ---------------------------------------------------------------- grid helpers

def snap_grid(bounds: tuple[float, float, float, float]) -> tuple[float, float, int, int]:
    """Cell centres on exact multiples of 1/1200 deg covering bounds -> lon0 (west centre), lat0 (north centre), nx, ny."""
    w, s, e, n = bounds
    i0 = math.floor(w * 1200) - 1
    i1 = math.ceil(e * 1200) + 1
    j0 = math.floor(s * 1200) - 1
    j1 = math.ceil(n * 1200) + 1
    return i0 / 1200.0, j1 / 1200.0, i1 - i0 + 1, j1 - j0 + 1


def polygon_mask(geom, lon0: float, lat0: float, nx: int, ny: int) -> np.ndarray:
    """True where the cell centre lies inside the lake polygon (islands excluded)."""
    from rasterio import features
    from rasterio.transform import from_origin
    tr = from_origin(lon0 - RES / 2, lat0 + RES / 2, RES, RES)
    geoms = list(geom.geoms) if isinstance(geom, MultiPolygon) else [geom]
    m = features.rasterize([(mapping(g), 1) for g in geoms], out_shape=(ny, nx), transform=tr,
                           fill=0, all_touched=False, dtype="uint8")
    return m.astype(bool)


# ---------------------------------------------------------------- NONNA-100 WCS

def merc_xy(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    x = R_MERC * np.radians(lon)
    y = R_MERC * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))
    return x, y


def nonna_fetch(slug: str, bounds: tuple[float, float, float, float]) -> tuple[np.ndarray, object, str]:
    """GetCoverage (native EPSG:3857 subset, GeoTIFF) around bounds, cached.

    Returns (elevation relative to Chart Datum in metres, NEGATIVE below datum; NaN = no data), affine, url.
    The WCS band is named "Depth" but its values are signed as elevations: over Lac Saint-Jean it spans
    -63.94 .. +1.40 m against a published 63.1 m maximum depth, and the positives are CHS drying heights.
    """
    import rasterio
    w, s, e, n = bounds
    pad = 0.01
    (x0, x1), (y0, y1) = [tuple(v) for v in merc_xy(np.array([w - pad, e + pad]), np.array([s - pad, n + pad]))]
    q = [("service", "WCS"), ("version", "2.0.1"), ("request", "GetCoverage"), ("coverageId", NONNA_COVERAGE),
         ("format", "image/tiff"), ("subset", f"X({x0:.2f},{x1:.2f})"), ("subset", f"Y({y0:.2f},{y1:.2f})")]
    url = NONNA_WCS + "?" + urllib.parse.urlencode(q)
    cache = SRC / f"nonna100_{slug}.tif"
    if not cache.exists():
        raw = http_get(url, timeout=600)
        if not raw.startswith((b"II*\x00", b"MM\x00*")):
            raise RuntimeError(f"NONNA WCS did not return a GeoTIFF: {raw[:400]!r}")
        cache.write_bytes(raw)
    with rasterio.open(cache) as ds:
        arr = ds.read(1).astype("float64")
        tr = ds.transform
        nod = ds.nodata
        crs = ds.crs
    if crs is None or crs.to_epsg() != 3857:
        raise RuntimeError(f"unexpected NONNA CRS {crs}")
    bad = ~np.isfinite(arr) | (np.abs(arr) > NONNA_NIL)
    if nod is not None and np.isfinite(nod):
        bad |= arr == nod
    arr[bad] = np.nan
    return arr, tr, url


def nonna_sample(arr: np.ndarray, tr, lon0: float, lat0: float, nx: int, ny: int
                 ) -> tuple[np.ndarray, np.ndarray]:
    """Nearest NONNA pixel for every output cell centre -> (value, flat source index or -1)."""
    lons = lon0 + np.arange(nx) * RES
    lats = lat0 - np.arange(ny) * RES
    X, _ = merc_xy(lons, np.zeros_like(lons))
    _, Y = merc_xy(np.zeros_like(lats), lats)
    # affine: x = c + a*col, y = f + e*row (e < 0), pixel-corner registration -> the pixel containing the point
    cols = np.floor((X - tr.c) / tr.a).astype(np.int64)
    rows = np.floor((Y - tr.f) / tr.e).astype(np.int64)
    C, Rr = np.meshgrid(cols, rows)
    ok = (C >= 0) & (C < arr.shape[1]) & (Rr >= 0) & (Rr < arr.shape[0])
    out = np.full((ny, nx), np.nan)
    idx = np.full((ny, nx), -1, dtype=np.int64)
    out[ok] = arr[Rr[ok], C[ok]]
    idx[ok] = Rr[ok] * arr.shape[1] + C[ok]
    idx[~np.isfinite(out)] = -1
    return out, idx


def nonna_depth(elev: np.ndarray) -> np.ndarray:
    """Chart-Datum elevation -> depth below Chart Datum (>= 0). Drying heights (measured bed above CD) -> 0."""
    return np.where(elev > 0, 0.0, -elev)


# ---------------------------------------------------------------- writers

def coverage_ascii(depth: np.ndarray, mask: np.ndarray, step: int = 12) -> list[str]:
    """Coarse picture of survey coverage for eyeballing: '#' >=90 % measured, '+' partial, '.' none."""
    out = []
    for r in range(0, depth.shape[0], step):
        line = ""
        for c in range(0, depth.shape[1], step):
            bm = mask[r:r + step, c:c + step]
            bk = np.isfinite(depth[r:r + step, c:c + step]) & bm
            line += " " if not bm.any() else "." if not bk.any() else "#" if bk.sum() >= 0.9 * bm.sum() else "+"
        out.append(line.rstrip())
    return out


def write_lake(slug: str, depth: np.ndarray, lon0: float, lat0: float, meta: dict) -> dict:
    OUT.mkdir(parents=True, exist_ok=True)
    depth = depth.astype("float32") + np.float32(0.0)     # -0.0 (from -z at z == 0) -> 0.0
    rows = np.where(np.isfinite(depth).any(axis=1))[0]
    cols = np.where(np.isfinite(depth).any(axis=0))[0]
    if rows.size == 0:
        raise RuntimeError(f"{slug}: no measured cell inside the lake polygon")
    depth = depth[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    lon0 = lon0 + cols[0] * RES
    lat0 = lat0 - rows[0] * RES
    assert np.nanmin(depth) >= 0
    np.savez_compressed(OUT / f"{slug}.npz", depth_m=depth, lon0=np.float64(lon0), lat0=np.float64(lat0),
                        dlon=np.float64(RES), dlat=np.float64(RES))
    meta = dict(meta)
    meta["max_depth_m"] = round(float(np.nanmax(depth)), 2)
    meta["grid"] = {"nx": int(depth.shape[1]), "ny": int(depth.shape[0]), "lon0": lon0, "lat0": lat0,
                    "dlon": RES, "dlat": RES, "measured_cells": int(np.isfinite(depth).sum()),
                    "registration": "lon0/lat0 = centre of cell [0,0] (north-west); rows run south"}
    (OUT / f"{slug}.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
    return meta


# ---------------------------------------------------------------- lakes

def _osm(slug: str, name_regex: str, bbox: tuple[float, float, float, float]) -> tuple[int | None, str, object, dict]:
    s, w, n, e = bbox
    q = (f'[out:json][timeout:300];('
         f'relation["natural"="water"]["name"~"{name_regex}"]({s},{w},{n},{e});'
         f'way["natural"="water"]["name"~"{name_regex}"]({s},{w},{n},{e});'
         f');out geom;')
    return lake_polygon(overpass_lake(slug, q), slug)


def ncei_ontario() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """NCEI ontario_lld.grd -> (x lon nodes, y lat nodes ascending, z metres relative to LWD, negative = below)."""
    import netCDF4
    grd = SRC / "ontario_lld.grd"
    if not grd.exists():
        gz = SRC / "ontario_lld.grd.gz"
        if not gz.exists():
            gz.write_bytes(http_get(NCEI_URL, timeout=600))
        with gzip.open(gz) as g, open(grd, "wb") as f:
            shutil.copyfileobj(g, f)
    d = netCDF4.Dataset(grd)
    x = np.asarray(d.variables["x"][:], dtype="float64")
    y = np.asarray(d.variables["y"][:], dtype="float64")
    z = np.ma.filled(d.variables["z"][:], np.nan).astype("float64")
    d.close()
    return x, y, z


def build_ontario() -> dict:
    slug = "lake-ontario"
    rid, rtype, geom, notes = _osm(slug, "^(Lake Ontario|Lac Ontario|Lake America)$", (43.1, -80.0, 44.45, -75.8))
    w, s, e, n = geom.bounds
    i0 = max(math.floor(w * 1200) - 1, round(-78.05 * 1200))    # map extent is lon >= -78; one strip of margin
    i1 = math.ceil(e * 1200) + 1
    j0 = math.floor(s * 1200) - 1
    j1 = math.ceil(n * 1200) + 1
    lon0, lat0, nx, ny = i0 / 1200.0, j1 / 1200.0, i1 - i0 + 1, j1 - j0 + 1
    mask = polygon_mask(geom, lon0, lat0, nx, ny)

    # ---- NCEI: identity read of the nodes (they sit on exact multiples of 1/1200 degree; no resampling)
    x, y, z = ncei_ontario()
    ix = np.round(x * 1200).astype(np.int64)
    iy = np.round(y * 1200).astype(np.int64)
    assert np.allclose(ix / 1200.0, x, atol=1e-9) and np.allclose(iy / 1200.0, y, atol=1e-9)
    colmap = {v: k for k, v in enumerate(ix)}
    rowmap = {v: k for k, v in enumerate(iy)}
    ci = np.array([colmap.get(v, -1) for v in i0 + np.arange(nx)])
    cj = np.array([rowmap.get(v, -1) for v in j1 - np.arange(ny)])
    zz = np.full((ny, nx), np.nan)
    R = np.where(cj >= 0)[0]
    C = np.where(ci >= 0)[0]
    zz[np.ix_(R, C)] = z[np.ix_(cj[R], ci[C])]

    depth = np.full((ny, nx), np.nan)
    ncei_wet = mask & (zz <= 0)                 # NCEI bathymetric domain: at or below Low Water Datum
    depth[ncei_wet] = -zz[ncei_wet]
    ncei_dry = mask & (zz > 0)                  # NCEI's own land/shore topography inside the OSM water polygon
    ncei_none = mask & ~np.isfinite(zz)         # no NCEI node: north of 44.25 N, east of 76.05 W, NaN embayments
    n_ncei = int(ncei_wet.sum())

    # ---- CHS NONNA-100 only where NCEI has no bathymetric value; never averaged with NCEI
    need = ncei_dry | ncei_none
    rows = np.where(mask.any(axis=1))[0]
    cols = np.where(mask.any(axis=0))[0]
    fb = (lon0 + cols[0] * RES, lat0 - rows[-1] * RES, lon0 + cols[-1] * RES, lat0 - rows[0] * RES)
    arr, tr, nonna_url = nonna_fetch(slug, fb)
    elev, idx = nonna_sample(arr, tr, lon0, lat0, nx, ny)
    fill = need & np.isfinite(elev)
    depth[fill] = nonna_depth(elev[fill])
    n_nonna = int(np.unique(idx[fill]).size)

    # diagnostic only (not used for any value): NONNA vs NCEI where both measured the same cell
    both = ncei_wet & np.isfinite(elev) & (elev <= 0)
    diff = (-elev[both]) - (-zz[both])
    diag = {"cells_with_both": int(both.sum()),
            "median_nonna_minus_ncei_m": round(float(np.median(diff)), 3) if diff.size else None,
            "p05_p95_nonna_minus_ncei_m": [round(float(v), 2) for v in np.percentile(diff, [5, 95])] if diff.size else None,
            "note": "NONNA depth below CHS Chart Datum minus NCEI depth below LWD 74.2 m, on cells both cover; "
                    "diagnostic only, no cell mixes the two"}
    fill_rows = np.where(fill.any(axis=1))[0]
    fill_lat = [round(lat0 - fill_rows[-1] * RES, 4), round(lat0 - fill_rows[0] * RES, 4)] if fill_rows.size else None
    extra = [{
        "agency": "Canadian Hydrographic Service (Fisheries and Oceans Canada)",
        "product": "CHS NONNA-100 (WCS coverage 'NONNA 100', EPSG:3857 mosaic, 152.79 m pixel)",
        "method": "gridded soundings",
        "reference": "Chart Datum (CHS). NOAA lists Lake Ontario Chart Datum/LWD as 74.2 m IGLD85 "
                     "(https://tidesandcurrents.noaa.gov/gldatums.html); the CHS value was not independently "
                     "checked. Used ONLY in lake cells where NCEI has no bathymetric value; never blended.",
        "resampling": "nearest (output cell takes the NONNA pixel its centre falls in)",
        "source_url": nonna_url,
        "credit": NONNA_CREDIT,
        "licence": NONNA_LICENCE,
        "cells_filled": int(fill.sum()),
        "cells_filled_where_ncei_has_no_node": int((fill & ncei_none).sum()),
        "cells_filled_where_ncei_is_above_LWD": int((fill & ncei_dry).sum()),
        "fill_lat_range": fill_lat,
        "n_input": n_nonna,
        "max_depth_m": round(float(np.nanmax(depth[fill])), 2) if fill.any() else None,
        "agreement_with_ncei": diag,
    }]
    left_nan = mask & ~np.isfinite(depth)
    meta = {
        "lake": "Lake Ontario",
        "slug": slug,
        "osm_relation": rid if rtype == "relation" else None,
        "osm_element": f"{rtype}/{rid}",
        "osm_polygon_notes": notes,
        "method": "gridded soundings",
        "method_detail": ("NCEI 3 arc-second grid, interpolated by NGDC/GLERL from hand-drawn contours of historic "
                          "soundings plus UNB-OMG/GSC/CHS multibeam; read node-for-node"),
        "resampling": "none (NCEI nodes coincide with the 1/1200-degree output cell centres)",
        "stepped_interval_m": None,
        "reference": "Low Water Datum 74.2 m IGLD85 (grid history: 'grdmath ontario_igld85.grd 74.2 SUB')",
        "year": "compiled 1999 from historic soundings (pre-1990s) plus 1990s UNB-OMG multibeam",
        "agency": "NOAA National Centers for Environmental Information (formerly NGDC), with NOAA GLERL, CHS, CIRES",
        "credit": NCEI_CREDIT + "  |  NONNA-filled cells: " + NONNA_CREDIT,
        "licence": NCEI_LICENCE + "  |  NONNA-filled cells: " + NONNA_LICENCE,
        "source_url": NCEI_URL,
        "published_max_depth_m": 244,
        "published_max_depth_url": "https://www.epa.gov/greatlakes/physical-features-great-lakes",
        "published_max_depth_note": "EPA: maximum depth measured at low water, 802 ft / 244 m",
        "coverage": (f"lon >= -78.05 only (map extent); NCEI covers the open lake to 44.25 N / 76.05 W; "
                     f"{int(fill.sum())} cells filled from CHS NONNA-100 (embayments NCEI leaves blank, the "
                     f"strip north of 44.25 N and east of 76.05 W, and OSM-water cells NCEI grids as land); "
                     f"{int(left_nan.sum())} of {int(mask.sum())} lake cells ({100 * left_nan.sum() / mask.sum():.2f} %) "
                     f"left NaN (no survey value in either source)"),
        "n_input": n_ncei + n_nonna,
        "n_input_detail": {"ncei_nodes": n_ncei, "nonna_cells": n_nonna,
                           "lake_cells": int(mask.sum()),
                           "ncei_above_LWD_inside_polygon": int(ncei_dry.sum()),
                           "ncei_missing_inside_polygon": int(ncei_none.sum()),
                           "left_nan": int(left_nan.sum())},
        "extra_sources": extra,
        "map_clip": "lon >= -78.05",
        "name_note": "NOAA now titles this product 'Lake America (formerly Lake Ontario)' (Executive Order 14422).",
    }
    meta = write_lake(slug, depth, lon0, lat0, meta)
    meta["_ascii"] = coverage_ascii(depth, mask, 24)
    return meta


def build_nonna_lake(slug: str, lake: str, name_regex: str, bbox_swne, extra_meta: dict) -> dict:
    rid, rtype, geom, notes = _osm(slug, name_regex, bbox_swne)
    lon0, lat0, nx, ny = snap_grid(geom.bounds)
    mask = polygon_mask(geom, lon0, lat0, nx, ny)
    arr, tr, url = nonna_fetch(slug, geom.bounds)
    elev, idx = nonna_sample(arr, tr, lon0, lat0, nx, ny)
    keep = mask & np.isfinite(elev)
    depth = np.full((ny, nx), np.nan)
    depth[keep] = nonna_depth(elev[keep])
    n_src = int(np.unique(idx[keep]).size)
    meta = {
        "lake": lake,
        "slug": slug,
        "osm_relation": rid if rtype == "relation" else None,
        "osm_element": f"{rtype}/{rid}",
        "osm_polygon_notes": notes,
        "method": "gridded soundings",
        "method_detail": ("CHS NONNA-100 bathymetric surface: CHS soundings/surveys binned to ~100 m cells. Cells "
                          "without a sounding are empty in NONNA and stay NaN here (no gap filling)"),
        "resampling": "nearest (output cell takes the NONNA pixel its centre falls in)",
        "stepped_interval_m": None,
        "reference": "Chart Datum (CHS); numeric elevation of this lake's chart datum not given by the WCS",
        "year": "not stated by the WCS (per-source survey dates SURSTA/SUREND are only in the portal's CSAR downloads)",
        "agency": "Canadian Hydrographic Service (Fisheries and Oceans Canada)",
        "credit": NONNA_CREDIT,
        "licence": NONNA_LICENCE,
        "source_url": url,
        "n_input": n_src,
        "n_input_detail": {"nonna_cells": n_src, "lake_cells": int(mask.sum()), "measured_cells": int(keep.sum()),
                           "drying_cells_set_to_0": int((keep & (elev > 0)).sum()),
                           "nonna_cells_outside_polygon_dropped": int((~mask & np.isfinite(elev)).sum())},
    }
    meta.update(extra_meta)
    frac = keep.sum() / mask.sum()
    meta["coverage"] = meta.get("coverage", "") + f" {100 * frac:.1f} % of lake cells measured; the rest NaN."
    meta = write_lake(slug, depth, lon0, lat0, meta)
    meta["_ascii"] = coverage_ascii(depth, mask, 8)
    return meta


LAKES = {
    "ontario": build_ontario,
    "lac-saint-jean": lambda: build_nonna_lake(
        "lac-saint-jean", "Lac Saint-Jean", "^[Ll]ac Saint-Jean$", (48.3, -72.5, 48.9, -71.7), {
            "published_max_depth_m": 63.1,
            "published_max_depth_url": "https://web.archive.org/web/20120306015739/http://www.ilec.or.jp/database/nam/nam-10.html",
            "published_max_depth_note": "ILEC World Lake Database NAM-10 (cited by en.wikipedia); fr.wikipedia gives 63 m",
            "coverage": ("Full-coverage blocks in the NW, N-centre and E parts and along the deep trough; the "
                         "central/south lake is individual sounding cells ~100-300 m apart with NaN between."),
        }),
    "grand-lake-nb": lambda: build_nonna_lake(
        "grand-lake-nb", "Grand Lake (New Brunswick)", "^Grand Lake$", (45.7, -66.35, 46.1, -65.85), {
            "published_max_depth_m": 30.5,
            "published_max_depth_url": "https://en.wikipedia.org/wiki/Grand_Lake_(New_Brunswick)",
            "published_max_depth_note": "Wikipedia infobox value (30.5 m / 100 ft), uncited on that page",
            "coverage": ("Dense sounding lines (~100-200 m spacing) over the main basin and arms, full coverage "
                         "in some shallow margins; NaN between lines."),
        }),
}


if __name__ == "__main__":
    for key in sys.argv[1:] or list(LAKES):
        meta = LAKES[key]()
        pic = meta.pop("_ascii")
        print(json.dumps(meta, indent=1, ensure_ascii=False))
        print("\n".join(pic))
