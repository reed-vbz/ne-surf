"""Measured bathymetry for Seneca Lake (NY): NYSDEC / Middlebury College multibeam survey, 2019 + 2022.

Exact survey data only. Every output value is read from the published 10 m x 10 m multibeam grid; nothing is
modelled, estimated or extrapolated. The survey mapped bottom "deeper than approximately 30ft of water", so the
shallow margin has no survey node and stays NaN.

Source
  NYS GIS Clearinghouse item c2146ffc00b04c1a942d9d8f3226926a ("NYS DEC Seneca Lake Bathymetry Data", a PDF whose
  text lists the data URLs). Used: the XYZ text grid
    https://gisdata.ny.gov/GISData/State/NYSDEC/SenecaLake_Bathymetry/10mx10m_FINAL_SENECA_PUBLIC_RELEASE_BATHY.txt
  columns  Lon  Lat  UTM_X  UTM_Y  Z_m   (UTM zone 18N, nodes on exact 10 m multiples; Z_m = depth in metres,
  positive down, below the Barge Canal Datum of 446 ft = 135.941 m). The file's own Lon/Lat columns are the plain
  UTM-18N inverse of UTM_X/UTM_Y (checked to < 1 mm), so EPSG:32618 <-> EPSG:4326 reproduces them exactly.
  (The companion .tif is an 846 MB 8-bit colour rendering, not depth values, and is not used.)

Resampling to the common 1/1200-degree grid (cell centres on exact multiples of 1/1200 deg, as in ncei_nonna.py):
  each output cell centre is projected to UTM 18N and takes the BILINEAR value of the 4 surrounding survey nodes
  (nodes 10 m apart, so the blend spans at most 10 m). Where one of those 4 nodes is missing (edge of survey
  coverage) the cell takes the NEAREST node only if the centre lies inside that node's own 10 m cell; otherwise NaN.
  No value is produced outside the survey's own node footprint.

Clipping: exact OpenStreetMap lake polygon (relation 4500007, Overpass `out geom`, one request, cached at
  workers/.scratch/lake-depth/src/osm_seneca-lake.json). Cells whose centre is outside it (or on an island) are NaN.

Output (common intermediate format):
  workers/.scratch/lake-depth/intermediate/seneca-lake.npz + seneca-lake.json

Run (from /Users/vbz/Claude/ne-surf-claude/workers):
  /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.seneca_multibeam
"""
from __future__ import annotations

import json
import math
import shutil
import ssl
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

SLUG = "seneca-lake"
LAKE = "Seneca Lake"
RES = 1.0 / 1200.0                 # 3 arc-seconds
FT = 0.3048                        # international foot, exact

ITEM_ID = "c2146ffc00b04c1a942d9d8f3226926a"
ITEM_URL = f"https://www.arcgis.com/home/item.html?id={ITEM_ID}"
ITEM_JSON = f"https://www.arcgis.com/sharing/rest/content/items/{ITEM_ID}?f=json"
DATA_URL = ("https://gisdata.ny.gov/GISData/State/NYSDEC/SenecaLake_Bathymetry/"
            "10mx10m_FINAL_SENECA_PUBLIC_RELEASE_BATHY.txt")
XYZ = SRC / "seneca_10mx10m_FINAL_SENECA_PUBLIC_RELEASE_BATHY.txt"
NODE = 10.0                        # survey node spacing, metres

OVERPASS = "https://overpass-api.de/api/interpreter"
OSM_CACHE = SRC / "osm_seneca-lake.json"
OSM_QUERY = ('[out:json][timeout:180];(relation["natural"="water"]["name"="Seneca Lake"](42.30,-77.10,42.95,-76.75);'
             'way["natural"="water"]["name"="Seneca Lake"](42.30,-77.10,42.95,-76.75););out geom;')

PUBLISHED_MAX_FT = 618.0
PUBLISHED_MAX_URL = "https://dec.ny.gov/places/seneca-lake"

_SSL = ssl.create_default_context(cafile=certifi.where())
UA = "ne-surf/0.1 (open-source New England surf map; lake bathymetry build)"


# ---------------------------------------------------------------- http

def http_get(url: str, data: bytes | None = None, timeout: int = 600, tries: int = 4) -> bytes:
    last: Exception | None = None
    for _ in range(tries):
        req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=_SSL) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429 or e.code >= 500:
                time.sleep(30)
                continue
            raise
        except urllib.error.URLError as e:
            last = e
            time.sleep(30)
    raise RuntimeError(f"GET failed after {tries} tries: {url}: {last}")


def ensure_xyz() -> Path:
    if not XYZ.exists():
        SRC.mkdir(parents=True, exist_ok=True)
        tmp = XYZ.with_suffix(".part")
        req = urllib.request.Request(DATA_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=1800, context=_SSL) as r, open(tmp, "wb") as o:
            shutil.copyfileobj(r, o, 1 << 20)
        tmp.rename(XYZ)
    return XYZ


def osm_response() -> dict:
    if OSM_CACHE.exists():
        return json.loads(OSM_CACHE.read_text())
    raw = http_get(OVERPASS, data=urllib.parse.urlencode({"data": OSM_QUERY}).encode())
    OSM_CACHE.write_bytes(raw)
    return json.loads(raw)


def lake_polygon(osm: dict) -> tuple[int, str, object, dict]:
    """Largest natural=water relation/way named Seneca Lake -> (id, type, shapely geometry, notes)."""
    best = None
    for el in osm.get("elements", []):
        if el["type"] == "relation":
            outer, inner = [], []
            for m in el.get("members", []):
                if m.get("type") == "way" and "geometry" in m:
                    ls = LineString([(p["lon"], p["lat"]) for p in m["geometry"]])
                    (inner if m.get("role") == "inner" else outer).append(ls)
            op = list(polygonize(linemerge(outer))) if outer else []
            ip = list(polygonize(linemerge(inner))) if inner else []
            if not op:
                continue
            geom = unary_union(op)
            if ip:
                geom = geom.difference(unary_union(ip))
            used = sum(p.exterior.length for p in op)
            total = sum(l.length for l in outer)
            notes = {"outer_ways": len(outer), "inner_ways": len(inner), "islands": len(ip),
                     "outer_closed_frac": round(used / total, 4) if total else None}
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
        raise RuntimeError("no closed OSM polygon for Seneca Lake")
    return best


# ---------------------------------------------------------------- grids

def survey_grid() -> tuple[np.ndarray, float, float, np.ndarray]:
    """XYZ text -> (depth[row, col] with row 0 = northmost UTM_Y, x_min, y_max, raw array)."""
    a = np.loadtxt(ensure_xyz(), skiprows=1, dtype=np.float64)
    x, y, z = a[:, 2], a[:, 3], a[:, 4]
    if not (np.all(np.mod(x, NODE) == 0) and np.all(np.mod(y, NODE) == 0)):
        raise RuntimeError("survey nodes are not on exact 10 m multiples")
    xmin, ymax = x.min(), y.max()
    c = np.rint((x - xmin) / NODE).astype(np.int64)
    r = np.rint((ymax - y) / NODE).astype(np.int64)
    g = np.full((r.max() + 1, c.max() + 1), np.nan, dtype=np.float64)
    if np.unique(r * g.shape[1] + c).size != r.size:
        raise RuntimeError("duplicate survey nodes")
    g[r, c] = z
    return g, xmin, ymax, a


def snap_grid(bounds: tuple[float, float, float, float]) -> tuple[float, float, int, int]:
    w, s, e, n = bounds
    i0, i1 = math.floor(w * 1200) - 1, math.ceil(e * 1200) + 1
    j0, j1 = math.floor(s * 1200) - 1, math.ceil(n * 1200) + 1
    return i0 / 1200.0, j1 / 1200.0, i1 - i0 + 1, j1 - j0 + 1


def polygon_mask(geom, lon0: float, lat0: float, nx: int, ny: int) -> np.ndarray:
    from rasterio import features
    from rasterio.transform import from_origin
    tr = from_origin(lon0 - RES / 2, lat0 + RES / 2, RES, RES)
    geoms = list(geom.geoms) if isinstance(geom, MultiPolygon) else [geom]
    m = features.rasterize([(mapping(g), 1) for g in geoms], out_shape=(ny, nx), transform=tr,
                           fill=0, all_touched=False, dtype="uint8")
    return m.astype(bool)


def to_utm18(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    from rasterio.crs import CRS
    from rasterio.warp import transform
    xs, ys = transform(CRS.from_epsg(4326), CRS.from_epsg(32618), lon.ravel().tolist(), lat.ravel().tolist())
    return np.asarray(xs).reshape(lon.shape), np.asarray(ys).reshape(lat.shape)


def sample(g: np.ndarray, xmin: float, ymax: float, X: np.ndarray, Y: np.ndarray) -> tuple[np.ndarray, dict]:
    """Bilinear from the 4 surrounding nodes; nearest node (centre inside its 10 m cell) where one is missing."""
    ny, nx = g.shape
    fx = (X - xmin) / NODE
    fy = (ymax - Y) / NODE
    out = np.full(X.shape, np.nan)

    c0 = np.floor(fx).astype(np.int64)
    r0 = np.floor(fy).astype(np.int64)
    inb = (c0 >= 0) & (r0 >= 0) & (c0 + 1 < nx) & (r0 + 1 < ny)
    cc, rr = np.where(inb, c0, 0), np.where(inb, r0, 0)
    tx, ty = fx - c0, fy - r0
    v00, v01 = g[rr, cc], g[rr, cc + 1]
    v10, v11 = g[rr + 1, cc], g[rr + 1, cc + 1]
    bil = (v00 * (1 - tx) * (1 - ty) + v01 * tx * (1 - ty) + v10 * (1 - tx) * ty + v11 * tx * ty)
    ok_bil = inb & np.isfinite(bil)
    out[ok_bil] = bil[ok_bil]

    cn = np.rint(fx).astype(np.int64)
    rn = np.rint(fy).astype(np.int64)
    inn = (cn >= 0) & (rn >= 0) & (cn < nx) & (rn < ny)
    near = g[np.where(inn, rn, 0), np.where(inn, cn, 0)]
    ok_near = (~ok_bil) & inn & np.isfinite(near)
    out[ok_near] = near[ok_near]
    return out, {"bilinear_cells": int(ok_bil.sum()), "nearest_edge_cells": int(ok_near.sum())}


# ---------------------------------------------------------------- build

def build() -> dict:
    item = json.loads(http_get(ITEM_JSON))
    osm_id, osm_type, geom, osm_notes = lake_polygon(osm_response())
    g, xmin, ymax, raw = survey_grid()

    lon0, lat0, nx, ny = snap_grid(geom.bounds)
    mask = polygon_mask(geom, lon0, lat0, nx, ny)
    lons = lon0 + np.arange(nx) * RES
    lats = lat0 - np.arange(ny) * RES
    LON, LAT = np.meshgrid(lons, lats)
    X, Y = to_utm18(LON, LAT)
    vals, how = sample(g, xmin, ymax, X, Y)

    depth = np.where(mask, vals, np.nan)
    if np.nanmin(depth) < 0:
        raise RuntimeError("negative depth in survey")

    # survey nodes that fall outside the OSM polygon (sanity; they are dropped by the clip)
    from shapely import contains_xy
    inside_nodes = contains_xy(geom, raw[:, 0], raw[:, 1])
    n_nodes = int(raw.shape[0])
    n_nodes_in = int(inside_nodes.sum())

    rows = np.where(np.isfinite(depth).any(axis=1))[0]
    cols = np.where(np.isfinite(depth).any(axis=0))[0]
    lake_cells = int(mask.sum())
    measured = int(np.isfinite(depth).sum())
    depth = depth[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1].astype("float32")
    lon0 = lon0 + cols[0] * RES
    lat0 = lat0 - rows[0] * RES

    OUT.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(OUT / f"{SLUG}.npz", depth_m=depth, lon0=np.float64(lon0), lat0=np.float64(lat0),
                        dlon=np.float64(RES), dlat=np.float64(RES))

    src_max = float(raw[:, 4].max())
    src_min = float(raw[:, 4].min())
    lic = item.get("licenseInfo")
    meta = {
        "lake": LAKE,
        "slug": SLUG,
        "osm_relation": osm_id if osm_type == "relation" else None,
        "osm_way": osm_id if osm_type == "way" else None,
        "osm_polygon_notes": osm_notes,
        "method": "multibeam",
        "method_detail": ("Middlebury College R/V David Folger, 512-beam multibeam echosounder + differential GPS, "
                          "CTD sound-speed profiles at least daily; ~3.28 billion soundings reduced by the survey to a "
                          "10 m x 10 m grid (shipwreck traces removed). Resampled here to 1/1200 deg: BILINEAR from "
                          "the 4 surrounding 10 m nodes; where one is missing (coverage edge) the NEAREST node, only "
                          "when the cell centre lies inside that node's 10 m cell; else NaN. No extrapolation."),
        "resampling": "bilinear (nearest at coverage edge, within the node's own 10 m cell)",
        "stepped_interval_m": None,
        "reference": ("Barge Canal Datum 446 ft (135.941 m) above sea level; NYSDEC: 'equivalent to NAVD88 + 1.9 "
                      "feet, or NGVD29 + 1.3 feet'. Seiche corrected to 446 ft using the north-end (Hobart & William "
                      "Smith boat house) water-level gauge only."),
        "year": "2019 and 2022",
        "agency": ("NYSDEC Finger Lakes Watershed Program (PI Tom Manley, Middlebury College); published by NYS GIS "
                   "Clearinghouse (ArcGIS owner NYSGIS_GPO)"),
        "credit": ("Seneca Lake bathymetry: NYSDEC Finger Lakes Watershed Program / Middlebury College multibeam "
                   "survey 2019 & 2022 (PI Tom Manley), 10 m grid, via NYS GIS Clearinghouse."),
        "credit_note": "No credit line is prescribed by the source; the wording in 'credit' is ours.",
        "licence": (f"NO LICENCE STATED - ArcGIS item {ITEM_ID} has licenseInfo={json.dumps(lic)} and "
                    f"accessInformation={json.dumps(item.get('accessInformation'))}; the item PDF names no licence "
                    f"or terms. FLAG: reuse permission not confirmed. {ITEM_URL}"),
        "licence_flag": True,
        "source_url": DATA_URL,
        "source_item": ITEM_URL,
        "horizontal_crs": ("UTM zone 18N (file ships its own Lon/Lat = plain UTM-18N inverse; NAD83 vs WGS84 "
                           "realisation not stated, ~1 m, below grid resolution)"),
        "vertical_accuracy": "< 3 cm (stated)",
        "max_depth_m": round(float(np.nanmax(depth)), 2),
        "source_max_depth_m": round(src_max, 2),
        "source_min_depth_m": round(src_min, 2),
        "published_max_depth_m": round(PUBLISHED_MAX_FT * FT, 2),
        "published_max_depth_url": PUBLISHED_MAX_URL,
        "published_max_depth_note": "NYSDEC 'Maximum depth: 618 feet'",
        "coverage": (f"deeper than ~9 m only (survey mapped bottom 'deeper than approximately 30ft'; "
                     f"{int((raw[:, 4] < 30 * FT).sum())} edge nodes shallower, min {src_min:.2f} m); shallow margin "
                     f"and the north-end shallows beyond {raw[:, 1].max():.4f} N are NaN; "
                     f"{measured}/{lake_cells} lake cells measured"),
        "n_input": n_nodes,
        "n_input_detail": {"survey_nodes_in_file": n_nodes, "survey_nodes_inside_osm_polygon": n_nodes_in,
                           "lake_cells_1200": lake_cells, "measured_cells_1200": measured,
                           "measured_fraction_of_lake_cells": round(measured / lake_cells, 4), **how},
        "grid": {"nx": int(depth.shape[1]), "ny": int(depth.shape[0]), "lon0": lon0, "lat0": lat0,
                 "dlon": RES, "dlat": RES},
    }
    (OUT / f"{SLUG}.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n")
    return meta


if __name__ == "__main__":
    print(json.dumps(build(), indent=2, ensure_ascii=False))
