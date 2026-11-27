"""Measured bathymetry for Lake Champlain (VCGI LKCHDEM chart soundings) and Quabbin Reservoir (DCR DWSP contours).

Exact survey data only. Nothing here is modelled or estimated from terrain: every value comes from a published depth
record (a charted sounding, or a surveyed contour), and a lake part with no record stays NaN.

Sources
  * Lake Champlain: VCGI "VT Lake Champlain Bathymetry" (ElevationDEM_LKCHDEM), ArcGIS FeatureServer, points with
    DEPTH_FT (integer feet, negative = depth). Soundings digitized by UVM (Jeff Laible, 1992) from the RF 40,000 NOAA
    Lake Champlain charts; Mallets Bay north and south of the Crown Point bridge filled by VCGI in 2003 from the LCBP
    LAKEBATH layer; shoreline points (DEPTH_FT = 0) replaced in 2010 with VHDCARTO polygon vertices.
    Depths are NOAA chart soundings: the NOAA Lake Champlain charts' plane of reference is Low Lake Level, 93.0 ft
    NGVD29 (read from the notes block of NOAA chart 14782).
  * Quabbin Reservoir: DCR Division of Water Supply Protection "Quabbin Reservoir Bathymetry Contour Lines"
    (QRBATH_ARC, 10-ft contours), ArcGIS FeatureServer. Built by DCR (2005) from a TIN of elevation points surveyed and
    mapped in the late 1920s before the reservoir was flooded, plus supplemental points on the present shoreline,
    Winsor Dam and Goodnough Dike. Each contour carries ELEV (ft above sea level) and DEPTH_F (ft below reservoir
    surface); the source pairs ELEV 530 with DEPTH_F 0, i.e. depths are below a 530 ft surface.

Gridding (both lakes are point / contour sources)
  Delaunay linear interpolation (scipy LinearNDInterpolator) of the input depths, evaluated at the centres of a
  1/1200-degree (3 arc-second) EPSG:4326 grid whose centres sit on exact multiples of 1/1200 deg. The triangulation
  is built in a local equirectangular plane (x scaled by cos(mean latitude)) so triangles are not stretched E-W.
  A cell keeps a value only when ALL of:
    - its centre is strictly inside the convex hull of the input (find_simplex >= 0),
    - its centre is inside the exact OpenStreetMap lake polygon (islands = inner rings excluded),
    - Champlain: its Delaunay triangle has at least one real sounding vertex (DEPTH_FT < 0). A triangle made only of
      shoreline zeros carries no depth measurement at all (e.g. an unsurveyed cove or bay), so it stays NaN.
    - Quabbin: its centre is inside the source's own shoreline = the union of DCR's depth-band polygons
      (QRBATH_POLY). The 0-ft contour alone is not usable as a shoreline: east of Goodnough Dike it traces low land
      outside the reservoir and it does not close around the main basin.
  Values are then quantized to band floors at the source's native interval, in feet, and converted with 0.3048:
      band_ft = floor(depth_ft / 10) * 10 ;  depth_m = band_ft * 0.3048
  so the map shows honest stepped 10-ft bands and never implies more precision than the chart / contours carry.
  Quabbin only: where the Delaunay band contradicts the DCR depth-band polygon the cell centre falls in (flat
  triangles whose three vertices lie on one contour), the polygon's band is used; counts are in the JSON.

Output (common intermediate format): workers/.scratch/lake-depth/intermediate/<slug>.npz + <slug>.json
Downloads (cached): workers/.scratch/lake-depth/src/

Run (from /Users/vbz/Claude/ne-surf-claude/workers):
    /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.champlain_quabbin [champlain|quabbin]
"""
from __future__ import annotations

import json
import math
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
FT = 0.3048                   # international foot, exact
_SSL = ssl.create_default_context(cafile=certifi.where())
UA = "ne-surf/0.1 (open-source New England surf map; lake bathymetry build)"
OVERPASS = "https://overpass-api.de/api/interpreter"

LKCHDEM_FS = ("https://services1.arcgis.com/BkFxaEFNwHqX3tAw/arcgis/rest/services/"
              "FS_VCGI_OPENDATA_Elevation_LKCHDEM_point_SP_v1/FeatureServer/0")
LKCHDEM_ITEM = "https://www.arcgis.com/home/item.html?id=cb2399a67e2c4cee8a682603f0304862"
LKCHDEM_META = "https://maps.vcgi.vermont.gov/gisdata/metadata/ElevationDEM_LKCHDEM.htm"
QRBATH_FS = ("https://services1.arcgis.com/7iJyYTjCtKsZS1LR/arcgis/rest/services/"
             "Quabbin_Reservoir_Bathymetry_Contour_Lines/FeatureServer/0")
QRBATH_ITEM = "https://www.arcgis.com/home/item.html?id=a2bf233a0c60469fae6ead102afd5e89"


# ---------------------------------------------------------------- http

def http_get(url: str, data: bytes | None = None, timeout: int = 300, tries: int = 4) -> bytes:
    """GET (or POST when data is given); waits 30 s and retries on 429 / 5xx / network errors."""
    last: Exception | None = None
    for attempt in range(tries):
        req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=_SSL) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429 or e.code >= 500:
                print(f"  HTTP {e.code} from {url[:90]}; waiting 30 s (try {attempt + 1}/{tries})")
                time.sleep(30)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
            print(f"  {e} from {url[:90]}; waiting 30 s (try {attempt + 1}/{tries})")
            time.sleep(30)
    raise RuntimeError(f"giving up on {url}: {last}")


def arcgis_all(layer_url: str, out_fields: str, order: str, page: int = 2000, extra: dict | None = None) -> list[dict]:
    """Every feature of an ArcGIS FeatureServer layer as Esri JSON in EPSG:4326, paged with resultOffset."""
    feats: list[dict] = []
    offset = 0
    while True:
        q = {"where": "1=1", "outFields": out_fields, "returnGeometry": "true", "outSR": "4326",
             "orderByFields": order, "resultOffset": str(offset), "resultRecordCount": str(page), "f": "json"}
        if extra:
            q.update(extra)
        d = json.loads(http_get(layer_url + "/query?" + urllib.parse.urlencode(q)))
        if "error" in d:
            raise RuntimeError(f"ArcGIS error at offset {offset}: {d['error']}")
        sr = (d.get("spatialReference") or {}).get("wkid")
        if sr not in (4326, None):
            raise RuntimeError(f"expected outSR 4326, got {sr}")
        got = d.get("features", [])
        feats.extend(got)
        print(f"  offset {offset}: +{len(got)} (total {len(feats)})")
        if not got or (not d.get("exceededTransferLimit") and len(got) < page):
            break
        offset += len(got)
        time.sleep(0.3)
    return feats


# ---------------------------------------------------------------- OSM polygon

def overpass_element(slug: str, element: str) -> dict:
    """One Overpass request per lake (`relation(<id>);out geom;`), cached in src/osm_<slug>.json."""
    cache = SRC / f"osm_{slug}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    query = f"[out:json][timeout:300];{element};out geom;"
    raw = http_get(OVERPASS, data=urllib.parse.urlencode({"data": query}).encode(), timeout=600)
    cache.write_bytes(raw)
    return json.loads(raw)


def _rings(lines: list[LineString]) -> tuple[list[Polygon], float, float]:
    if not lines:
        return [], 0.0, 0.0
    polys = list(polygonize(linemerge(lines)))
    return polys, sum(ln.length for ln in lines), sum(p.exterior.length for p in polys)


def osm_polygon(osm: dict) -> tuple[int, str, object, dict]:
    """The (single) relation or closed way in the response -> (id, type, shapely geometry, notes)."""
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
                raise RuntimeError("relation has no closed outer ring")
            geom = unary_union(op)
            if ip:
                geom = geom.difference(unary_union(ip))
            notes = {"outer_ways": len(outer), "inner_ways": len(inner),
                     "outer_closed_frac": round(ou / ot, 4) if ot else None,
                     "inner_closed_frac": round(iu / it, 4) if it else None,
                     "islands": len(ip), "tags": el.get("tags", {})}
            return el["id"], "relation", geom, notes
        if el["type"] == "way" and "geometry" in el:
            pts = [(p["lon"], p["lat"]) for p in el["geometry"]]
            return el["id"], "way", Polygon(pts), {"islands": 0, "tags": el.get("tags", {})}
    raise RuntimeError("no OSM polygon in response")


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
    """True where the cell centre lies inside the polygon (inner rings excluded)."""
    from rasterio import features
    from rasterio.transform import from_origin
    tr = from_origin(lon0 - RES / 2, lat0 + RES / 2, RES, RES)
    geoms = list(geom.geoms) if isinstance(geom, MultiPolygon) else [geom]
    m = features.rasterize([(mapping(g), 1) for g in geoms], out_shape=(ny, nx), transform=tr,
                           fill=0, all_touched=False, dtype="uint8")
    return m.astype(bool)


def dedupe(lon: np.ndarray, lat: np.ndarray, val: np.ndarray, prefer_deeper: bool = True):
    """Collapse exactly coincident inputs (to 1e-7 deg). Returns arrays and the number of value conflicts.

    Coincident inputs with different depths are rare; the deeper one is kept only so the conflict is deterministic,
    and the count is reported in the metadata."""
    key = np.round(lon * 1e7).astype(np.int64) * 4_000_000_000 + np.round(lat * 1e7).astype(np.int64)
    order = np.lexsort((-val if prefer_deeper else val, key))
    k = key[order]
    first = np.ones(k.size, dtype=bool)
    first[1:] = k[1:] != k[:-1]
    # conflicts: groups whose values differ
    grp = np.cumsum(first) - 1
    v = val[order]
    vmin = np.full(first.sum(), np.inf)
    vmax = np.full(first.sum(), -np.inf)
    np.minimum.at(vmin, grp, v)
    np.maximum.at(vmax, grp, v)
    conflicts = int((vmax > vmin).sum())
    keep = order[first]
    return keep, conflicts


def delaunay_grid(lon: np.ndarray, lat: np.ndarray, depth_ft: np.ndarray, lon0: float, lat0: float,
                  nx: int, ny: int, cell_ok: np.ndarray):
    """Linear (Delaunay) interpolation of depth_ft at cell centres where cell_ok, strictly inside the input hull.

    Returns (depth_ft grid with NaN outside, simplex index grid (-1 = none), Delaunay object)."""
    from scipy.interpolate import LinearNDInterpolator
    from scipy.spatial import Delaunay
    latc = float(np.mean(lat))
    kx = math.cos(math.radians(latc))
    pts = np.column_stack([(lon - lon0) * kx, lat - lat0])
    t0 = time.time()
    tri = Delaunay(pts)
    print(f"  Delaunay: {len(pts):,} points -> {len(tri.simplices):,} triangles ({time.time() - t0:.1f} s)")
    rows, cols = np.nonzero(cell_ok)
    q = np.column_stack([(cols * RES) * kx, -rows * RES])       # cell centre (lon0 + c*RES, lat0 - r*RES)
    simp = tri.find_simplex(q)
    inside = simp >= 0
    interp = LinearNDInterpolator(tri, depth_ft)
    vals = np.full(len(q), np.nan)
    vals[inside] = interp(q[inside])
    out = np.full((ny, nx), np.nan)
    out[rows, cols] = vals
    sgrid = np.full((ny, nx), -1, dtype=np.int64)
    sgrid[rows, cols] = simp
    return out, sgrid, tri


def quantize_ft(depth_ft: np.ndarray, interval_ft: float) -> np.ndarray:
    """Band floor in feet (tiny epsilon so a value exactly on a contour is not pushed into the band below)."""
    return np.floor(depth_ft / interval_ft + 1e-9) * interval_ft


# ---------------------------------------------------------------- writers

def write_lake(slug: str, depth_m: np.ndarray, lon0: float, lat0: float, meta: dict) -> dict:
    OUT.mkdir(parents=True, exist_ok=True)
    depth = depth_m.astype("float32")
    rows = np.where(np.isfinite(depth).any(axis=1))[0]
    cols = np.where(np.isfinite(depth).any(axis=0))[0]
    if rows.size == 0:
        raise RuntimeError(f"{slug}: no measured cell inside the lake polygon")
    depth = depth[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    lon0 = lon0 + cols[0] * RES
    lat0 = lat0 - rows[0] * RES
    np.savez_compressed(OUT / f"{slug}.npz", depth_m=depth, lon0=np.float64(lon0), lat0=np.float64(lat0),
                        dlon=np.float64(RES), dlat=np.float64(RES))
    meta = dict(meta)
    meta["max_depth_m"] = round(float(np.nanmax(depth)), 3)
    meta["grid"] = {"nx": int(depth.shape[1]), "ny": int(depth.shape[0]), "lon0": lon0, "lat0": lat0,
                    "dlon": RES, "dlat": RES, "cell_centres": "exact multiples of 1/1200 deg",
                    "measured_cells": int(np.isfinite(depth).sum())}
    (OUT / f"{slug}.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
    return meta


# ---------------------------------------------------------------- source downloads

def lkchdem_points() -> dict:
    """All LKCHDEM points in EPSG:4326 (cached as src/lkchdem_points_4326.json: oid, depth_ft, lon, lat arrays)."""
    cache = SRC / "lkchdem_points_4326.json"
    if cache.exists():
        return json.loads(cache.read_text())
    feats = arcgis_all(LKCHDEM_FS, "OBJECTID,DEPTH_FT", "OBJECTID")
    d = {"source": LKCHDEM_FS, "fetched": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "outSR": 4326,
         "oid": [], "depth_ft": [], "lon": [], "lat": []}
    for f in feats:
        g = f.get("geometry")
        if not g or g.get("x") is None:
            continue
        d["oid"].append(f["attributes"]["OBJECTID"])
        d["depth_ft"].append(f["attributes"]["DEPTH_FT"])
        d["lon"].append(g["x"])
        d["lat"].append(g["y"])
    cache.write_text(json.dumps(d))
    return d


def qrbath_lines() -> dict:
    """All QRBATH_ARC contour lines in EPSG:4326 (cached as src/qrbath_arc_4326.json)."""
    cache = SRC / "qrbath_arc_4326.json"
    if cache.exists():
        return json.loads(cache.read_text())
    feats = arcgis_all(QRBATH_FS, "OBJECTID_1,ELEV,DEPTH_F,CONTOUR", "OBJECTID_1", page=500)
    d = {"source": QRBATH_FS, "fetched": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "outSR": 4326,
         "features": [{"oid": f["attributes"]["OBJECTID_1"], "elev_ft": f["attributes"]["ELEV"],
                       "depth_ft": f["attributes"]["DEPTH_F"], "contour": f["attributes"]["CONTOUR"],
                       "paths": (f.get("geometry") or {}).get("paths", [])} for f in feats]}
    cache.write_text(json.dumps(d))
    return d


QRBATH_POLY_FS = ("https://services1.arcgis.com/7iJyYTjCtKsZS1LR/arcgis/rest/services/"
                  "Quabbin_Reservoir_Bathymetry_Contour_Polygons/FeatureServer/0")


def qrbath_polys() -> dict:
    """All QRBATH_POLY depth-band polygons in EPSG:4326 (cached as src/qrbath_poly_4326.json).

    geometryPrecision=6 (1e-6 deg, ~0.1 m): the polygons come from a 5 m raster, so this loses nothing real."""
    cache = SRC / "qrbath_poly_4326.json"
    if cache.exists():
        return json.loads(cache.read_text())
    feats = arcgis_all(QRBATH_POLY_FS, "OBJECTID_1,DEPTH,HIGH,LOW", "OBJECTID_1", page=200,
                       extra={"geometryPrecision": "6"})
    d = {"source": QRBATH_POLY_FS, "fetched": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "outSR": 4326,
         "features": [{"oid": f["attributes"]["OBJECTID_1"], "depth": f["attributes"]["DEPTH"],
                       "high": f["attributes"]["HIGH"], "low": f["attributes"]["LOW"],
                       "rings": (f.get("geometry") or {}).get("rings", [])} for f in feats]}
    cache.write_text(json.dumps(d, separators=(",", ":")))
    return d


# ---------------------------------------------------------------- lakes

def _rasterize_rings(features: list[tuple[list, float]], lon0: float, lat0: float, nx: int, ny: int,
                     fill: float = np.nan) -> np.ndarray:
    """Burn (rings, value) features at cell centres; each feature's rings are filled even-odd (GDAL scanline)."""
    from rasterio import features as rfeatures
    from rasterio.transform import from_origin
    tr = from_origin(lon0 - RES / 2, lat0 + RES / 2, RES, RES)
    shapes = [({"type": "Polygon", "coordinates": rings}, float(v)) for rings, v in features if rings]
    return rfeatures.rasterize(shapes, out_shape=(ny, nx), transform=tr, fill=fill, all_touched=False,
                               dtype="float64")


def build_champlain() -> dict:
    slug = "lake-champlain"
    interval_ft = 10.0
    d = lkchdem_points()
    lon = np.asarray(d["lon"], float)
    lat = np.asarray(d["lat"], float)
    raw_ft = np.asarray(d["depth_ft"], float)
    if (raw_ft > 0).any():
        raise RuntimeError("LKCHDEM has positive DEPTH_FT values; sign convention changed")
    depth_ft = -raw_ft
    n_raw = int(lon.size)
    keep, conflicts = dedupe(lon, lat, depth_ft)
    lon, lat, depth_ft = lon[keep], lat[keep], depth_ft[keep]
    is_sounding = depth_ft > 0
    print(f"  LKCHDEM: {n_raw:,} points, {lon.size:,} after exact-duplicate removal "
          f"({conflicts} coincident pairs with different depths); soundings {int(is_sounding.sum()):,}, "
          f"shoreline zeros {int((~is_sounding).sum()):,}")

    osm = overpass_element(slug, "relation(132216)")
    rid, rtype, geom, notes = osm_polygon(osm)
    lon0, lat0, nx, ny = snap_grid(geom.bounds)
    lake = polygon_mask(geom, lon0, lat0, nx, ny)
    grid_ft, simp, tri = delaunay_grid(lon, lat, depth_ft, lon0, lat0, nx, ny, lake)
    in_hull = lake & (simp >= 0)
    # a cell is measured only if its triangle has at least one real sounding vertex
    tri_has_sounding = is_sounding[tri.simplices].any(axis=1)
    has_snd = np.zeros_like(lake)
    has_snd[in_hull] = tri_has_sounding[simp[in_hull]]
    grid_ft[~has_snd] = np.nan
    band_ft = quantize_ft(grid_ft, interval_ft)
    depth_m = band_ft * FT
    # flat triangles (three equal non-zero depths): equal soundings, or runs of the digitized 6-ft / 12-ft
    # depth-curve points. Linear interpolation returns that depth; unlike Quabbin there is no source polygon to say
    # which side of a curve a cell is on, so these are left as interpolated and only counted.
    meas = np.isfinite(band_ft)
    vz = depth_ft[tri.simplices[simp[meas]]]
    flat = vz.max(axis=1) == vz.min(axis=1)
    fv, fc = np.unique(vz[flat, 0], return_counts=True)
    flat_hist = {f"{int(v)} ft": int(c) for v, c in zip(fv, fc)}

    n_lake = int(lake.sum())
    n_hull = int(in_hull.sum())
    n_meas = int(np.isfinite(depth_m).sum())
    # where the dropped (shoreline-only) cells are
    dropped = in_hull & ~has_snd
    rr, cc = np.nonzero(dropped)
    dropped_north = int((lat0 - rr * RES > 44.99).sum())
    imax = int(np.argmax(depth_ft))
    print(f"  cells: lake {n_lake:,}, in hull {n_hull:,}, measured {n_meas:,}; shoreline-only triangles dropped "
          f"{int(dropped.sum()):,} ({dropped_north:,} of them north of 44.99 N); max sounding "
          f"{depth_ft[imax]:.0f} ft at {lon[imax]:.5f}, {lat[imax]:.5f}; max band {np.nanmax(band_ft):.0f} ft")

    meta = {
        "lake": "Lake Champlain",
        "slug": slug,
        "osm_relation": rid if rtype == "relation" else None,
        "osm_element": f"{rtype}/{rid}",
        "osm_polygon_notes": {k: v for k, v in notes.items() if k != "tags"},
        "method": "chart soundings",
        "stepped_interval_m": interval_ft * FT,
        "stepped_interval_ft": interval_ft,
        "value_semantics": "band floor: a cell value v means the interpolated charted depth is in [v, v + 3.048) m",
        "gridding": ("Delaunay linear interpolation (scipy LinearNDInterpolator, local equirectangular plane) of "
                     "all LKCHDEM points, shoreline points (DEPTH_FT = 0) as depth 0; kept only strictly inside the "
                     "input convex hull, inside the OSM lake polygon (islands NaN) and where the cell's triangle "
                     "has at least one real sounding vertex; then floor to 10-ft bands, feet * 0.3048"),
        "reference": ("NOAA chart plane of reference: Low Lake Level, 93.0 ft (28.35 m) NGVD29 - as printed in the "
                      "notes of NOAA chart 14782 ('PLANE OF REFERENCE OF THIS CHART (Low Lake Level) 93.0 ft', "
                      "comparative elevations referred to NGVD 1929). LKCHDEM's own metadata does not name the "
                      "sounding datum; the 2003 LAKEBATH fill (Mallets Bay north, south of Crown Point bridge) "
                      "is assumed to share it (not stated by VCGI)."),
        "year": ("soundings digitized 1992 (UVM, J. Laible) from the RF 40,000 NOAA Lake Champlain charts of that "
                 "time (chart survey years not stated); 2003 LAKEBATH fill (LCBP/UVM, 1996, 1:40,000); "
                 "shoreline points 2010 (VHDCARTO, 1:5,000)"),
        "agency": ("Vermont Center for Geographic Information (VCGI); University of Vermont (Jeff Laible); "
                   "source charts: NOAA; fill: Lake Champlain Basin Program LAKEBATH"),
        "credit": "University of Vermont (JEFF LAIBLE), VCGI",
        "credit_note": ("verbatim 'Credits (Attribution)' of the VCGI ArcGIS item and FGDC Data_Set_Credit; the "
                        "source does not mandate a credit line. Suggested display: 'Lake Champlain bathymetry: VCGI / "
                        "University of Vermont (J. Laible), digitized from NOAA charts - not for navigation'"),
        "licence": ("No licence is published; only these statements, verbatim. ArcGIS item licenseInfo: 'This data "
                    "should not be used to create maps for nautical navigation aid. VCGI and the State of VT make no "
                    "representations of any kind, including but not limited to the warranties of merchantability or "
                    "fitness for a particular use, nor are any such warranties to be implied with respect to the "
                    "data.' FGDC metadata Use_Constraints: 'This data should not be used to create maps for "
                    "nautical navigation aid.' Purpose: 'Lake Champlain Bathymetry points for general mapping "
                    f"purposes only.' ({LKCHDEM_ITEM} ; {LKCHDEM_META})"),
        "licence_url": LKCHDEM_ITEM,
        "source_url": LKCHDEM_FS + "/query (outSR=4326, paged by resultOffset, 2000 per request)",
        "metadata_url": LKCHDEM_META,
        "published_max_depth_m": 122.0,
        "published_max_depth_ft": 400,
        "published_max_depth_citation": ("Lake Champlain Basin Program, 'Facts': 'Greatest Lake Depth: 400 ft. "
                                         "(122 meters).' https://www.lcbp.org/about-the-basin/facts/"),
        "max_input_sounding_ft": float(depth_ft[imax]),
        "max_input_sounding_m": round(float(depth_ft[imax]) * FT, 3),
        "max_input_sounding_lonlat": [round(float(lon[imax]), 6), round(float(lat[imax]), 6)],
        "coverage": ("whole lake incl. Missisquoi Bay (Quebec part included: 1,166 soundings north of 44.95 N, east "
                     "of 73.2 W) and the Quebec reach down to the Route 2 bridge; NaN north of the Route 2 bridge "
                     "(Richelieu outlet, no soundings - VCGI completeness report) and in any cove/bay whose "
                     "triangles contain only shoreline points"),
        "n_input": int(lon.size),
        "n_input_detail": {"points_downloaded": n_raw, "after_exact_duplicates": int(lon.size),
                           "coincident_conflicts": conflicts, "soundings": int(is_sounding.sum()),
                           "shoreline_zeros": int((~is_sounding).sum()),
                           "sounding_values_6ft": int((depth_ft == 6).sum()),
                           "sounding_values_12ft": int((depth_ft == 12).sum())},
        "cells": {"lake_polygon": n_lake, "inside_input_hull": n_hull, "measured": n_meas,
                  "dropped_shoreline_only_triangles": int(dropped.sum()),
                  "measured_fraction_of_lake": round(n_meas / n_lake, 4),
                  "in_flat_triangles_by_depth": flat_hist,
                  "flat_triangle_note": ("cells whose three triangle vertices share one charted depth: equal "
                                         "soundings, or runs of the digitized 6-ft / 12-ft depth-curve points "
                                         "(5,445 and 5,212 of them). The cell gets that depth; next to a depth "
                                         "curve the true depth can lie on the other side of it, i.e. one 10-ft "
                                         "band off. Left as interpolated (no source polygon to resolve it).")},
    }
    return write_lake(slug, depth_m, lon0, lat0, meta)


def build_quabbin() -> dict:
    slug = "quabbin-reservoir"
    interval_ft = 10.0
    surface_ft = 530.0
    d = qrbath_lines()
    feats = d["features"]
    # the source's own pairing of ELEV and DEPTH_F fixes the reference surface; refuse anything else
    pairs = {(f["elev_ft"], f["depth_ft"]) for f in feats}
    bad = [p for p in pairs if p[0] + p[1] != surface_ft]
    if bad:
        raise RuntimeError(f"ELEV + DEPTH_F != {surface_ft} for {bad}")
    lon_l, lat_l, z_l = [], [], []
    for f in feats:
        depth = surface_ft - f["elev_ft"]           # contour ELEVATION -> depth below the 530 ft surface
        for p in f["paths"]:
            a = np.asarray(p, float)
            lon_l.append(a[:, 0])
            lat_l.append(a[:, 1])
            z_l.append(np.full(len(a), depth))
    lon = np.concatenate(lon_l)
    lat = np.concatenate(lat_l)
    depth_ft = np.concatenate(z_l)
    n_raw = int(lon.size)
    keep, conflicts = dedupe(lon, lat, depth_ft)
    lon, lat, depth_ft = lon[keep], lat[keep], depth_ft[keep]
    print(f"  QRBATH_ARC: {len(feats):,} contour lines, {n_raw:,} vertices, {lon.size:,} after exact-duplicate "
          f"removal ({conflicts} coincident vertices on different contours)")

    osm = overpass_element(slug, "relation(280128)")
    rid, rtype, geom, notes = osm_polygon(osm)
    polys = qrbath_polys()
    # source coverage = union of the source's own depth-band polygons; its band floor (ft) = -HIGH
    pf = [(f["rings"], -float(f["high"])) for f in polys["features"]]
    w, s, e, n = geom.bounds
    allx = np.concatenate([np.asarray(r)[:, 0] for rings, _ in pf for r in rings])
    ally = np.concatenate([np.asarray(r)[:, 1] for rings, _ in pf for r in rings])
    lon0, lat0, nx, ny = snap_grid((min(w, allx.min()), min(s, ally.min()), max(e, allx.max()), max(n, ally.max())))
    lake = polygon_mask(geom, lon0, lat0, nx, ny)
    src_band = _rasterize_rings(pf, lon0, lat0, nx, ny)             # NaN outside the source polygons
    in_src = np.isfinite(src_band)
    cell_ok = lake & in_src
    grid_ft, simp, tri = delaunay_grid(lon, lat, depth_ft, lon0, lat0, nx, ny, cell_ok)
    band_ft = quantize_ft(grid_ft, interval_ft)

    # Check against the source's own depth-band polygons. Where a triangle's three vertices all lie on one contour
    # ("flat" triangle, typical where Delaunay spans a bend of a densely digitized contour) linear interpolation
    # returns exactly that contour's depth and cannot tell which side of the contour the cell is on; the DCR band
    # polygon the cell centre falls in can. Where the two disagree, the source polygon's band wins.
    both = np.isfinite(band_ft) & in_src
    diff = band_ft[both] - src_band[both]
    agree = float((diff == 0).mean())
    uniq, cnt = np.unique(diff, return_counts=True)
    diff_hist = {f"{int(u):+d} ft": int(c) for u, c in zip(uniq, cnt)}
    dis = both & (band_ft != src_band)
    vz = depth_ft[tri.simplices[simp[dis]]]
    n_dis_flat = int((vz.max(axis=1) == vz.min(axis=1)).sum())
    band_ft[dis] = src_band[dis]
    depth_m = band_ft * FT

    n_lake = int(lake.sum())
    n_src = int(in_src.sum())
    n_meas = int(np.isfinite(depth_m).sum())
    lake_not_src = int((lake & ~in_src).sum())
    src_not_lake = int((in_src & ~lake).sum())
    print(f"  cells: OSM lake {n_lake:,}, source polygons {n_src:,}, both {int(cell_ok.sum()):,}, measured "
          f"{n_meas:,}; OSM-only {lake_not_src:,}, source-only {src_not_lake:,}; Delaunay band == source polygon "
          f"band in {agree:.2%} of cells ({diff_hist}); {int(dis.sum()):,} resolved by the source polygon "
          f"({n_dis_flat:,} flat triangles); max band {np.nanmax(band_ft):.0f} ft")

    meta = {
        "lake": "Quabbin Reservoir",
        "slug": slug,
        "osm_relation": rid if rtype == "relation" else None,
        "osm_element": f"{rtype}/{rid}",
        "osm_polygon_notes": {k: v for k, v in notes.items() if k != "tags"},
        "method": "pre-flood survey contours",
        "stepped_interval_m": interval_ft * FT,
        "stepped_interval_ft": interval_ft,
        "value_semantics": "band floor: a cell value v means the depth below 530 ft is in [v, v + 3.048) m",
        "gridding": ("Delaunay linear interpolation (scipy LinearNDInterpolator, local equirectangular plane) of all "
                     "QRBATH_ARC contour vertices, depth = 530 - ELEV ft (the 0-ft contour as the shoreline); kept "
                     "only strictly inside the vertex convex hull, inside the OSM reservoir polygon (islands NaN) and "
                     "inside the union of the source's own depth-band polygons (QRBATH_POLY = the source's "
                     "shoreline); then floor to 10-ft bands, feet * 0.3048; cells where that band contradicts the "
                     "DCR depth-band polygon containing the cell centre take the polygon's band (see "
                     "check_vs_source_polygons)"),
        "reference": ("reservoir surface at 530 ft, the level the source measures depth from: every QRBATH_ARC "
                      "contour has ELEV + DEPTH_F = 530 (ELEV 530 <-> DEPTH_F 0) and DCR's 2005 process step adds "
                      "the field 'Depth530_M'. ELEV is described only as 'Elevation above sea level (in feet)'; the "
                      "vertical datum is not named in the source metadata."),
        "year": ("elevation points surveyed and mapped in the late 1920s (before flooding); contours/TIN built by DCR "
                 "DWSP 2005 (published 10/31/2005)"),
        "agency": ("Massachusetts Department of Conservation and Recreation (DCR), Division of Water Supply "
                   "Protection, Office of Watershed Management (also distributed by MassGIS)"),
        "credit": "DCR DWSP",
        "credit_note": ("verbatim 'Credits (Attribution)' of the DCR ArcGIS item; the source does not mandate a "
                        "credit line. Suggested display: 'Quabbin bathymetry: Massachusetts DCR Division of Water "
                        "Supply Protection (1920s pre-flood survey, 10-ft contours)'"),
        "licence": ("Verbatim from the DCR DWSP ArcGIS item: 'General Access/Use Constraint Statement for ALL "
                    "data/maps/apps. The Commonwealth of Massachusetts, Department of Conservation and Recreation "
                    "(DCR), Division of Water Supply Protection (DWSP) makes no representations or warranties, "
                    "express or implied, with respect to the reuse of the data provided herewith, regardless of "
                    "format or means of transmission. There is no guarantee or representation to the user as to the "
                    "accuracy, currency, suitability, or reliability of these data for any purpose. The user accepts "
                    "the data ‘as is’ and acknowledges that the appropriate regulatory agency should be contacted "
                    "regarding regulated areas. The Commonwealth of Massachusetts, DCR, and DWSP assume no "
                    "responsibility for loss or damage incurred as a result of any user’s reliance on this data. All "
                    "maps and other material provided herein are protected by copyright. Permission is granted to "
                    "copy and use the materials herein.' Metadata use note: 'the accuracy of this data is not "
                    f"intended to permit its use for precise navigation.' ({QRBATH_ITEM})"),
        "licence_url": QRBATH_ITEM,
        "source_url": QRBATH_FS + "/query (outSR=4326, paged by resultOffset, 500 per request)",
        "coverage_source_url": QRBATH_POLY_FS + "/query (outSR=4326, geometryPrecision=6, 200 per request)",
        "metadata_url": ("https://s3.us-east-1.amazonaws.com/download.massgis.digital.mass.gov/shapefiles/state/"
                         "qrbath.zip (QRBATH_ARC.shp.xml)"),
        "published_max_depth_m": 46.0,
        "published_max_depth_ft": 151,
        "published_max_depth_citation": ("Wikipedia 'Quabbin Reservoir' infobox: 'Max. depth 151 ft (46 m)' "
                                         "https://en.wikipedia.org/wiki/Quabbin_Reservoir . A web-search snippet "
                                         "attributes 'maximum depth 141 feet' to DCR's 2023 Quabbin Reservoir "
                                         "water quality report (https://www.mass.gov/doc/2023-quabbin-reservoir-and-"
                                         "ware-river-water-quality-report/download); mass.gov returned HTTP 403 so "
                                         "that figure is NOT verified."),
        "max_input_contour_ft": float(depth_ft.max()),
        "max_input_contour_m": round(float(depth_ft.max()) * FT, 3),
        "coverage": ("whole reservoir inside the source's shoreline; NaN where the OSM polygon extends beyond the "
                     "source's depth polygons (thin rim / mapping differences) and on islands"),
        "n_input": int(lon.size),
        "n_input_detail": {"contour_lines": len(feats), "vertices_downloaded": n_raw,
                           "after_exact_duplicates": int(lon.size), "coincident_conflicts": conflicts,
                           "contour_depths_ft": sorted({int(surface_ft - f['elev_ft']) for f in feats}),
                           "source_depth_polygons": len(pf)},
        "cells": {"lake_polygon": n_lake, "source_polygons": n_src, "osm_and_source": int(cell_ok.sum()),
                  "measured": n_meas, "osm_not_source": lake_not_src, "source_not_osm": src_not_lake,
                  "measured_fraction_of_lake": round(n_meas / n_lake, 4)},
        "check_vs_source_polygons": {
            "delaunay_agreement_fraction": round(agree, 4),
            "delaunay_minus_source_band_hist": diff_hist,
            "cells_resolved_by_source_polygon": int(dis.sum()),
            "of_which_flat_triangles": n_dis_flat,
            "note": ("Delaunay band vs the band of the DCR depth polygon (QRBATH_POLY) the cell centre falls in; "
                     "both come from the same DCR raster. Disagreeing cells (almost all in flat triangles whose "
                     "three vertices lie on one contour, where linear interpolation returns the contour value and "
                     "cannot tell which side of it the cell is) take the source polygon's band, so the final grid "
                     "equals the source's published band in every cell.")},
    }
    return write_lake(slug, depth_m, lon0, lat0, meta)


def main(argv: list[str]) -> None:
    which = argv[1:] or ["champlain", "quabbin"]
    for w in which:
        print(w)
        meta = {"champlain": build_champlain, "quabbin": build_quabbin}[w]()
        print(f"  wrote {OUT / (meta['slug'] + '.npz')}  max {meta['max_depth_m']} m "
              f"(published {meta['published_max_depth_m']} m)")


if __name__ == "__main__":
    main(sys.argv)
