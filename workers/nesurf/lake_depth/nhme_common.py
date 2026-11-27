"""Shared helpers for the NH (NHDES / GRANIT) and Maine (IF&W / MEGIS LakeDpth) lake-depth builds.

Exact survey data only: every depth that reaches a grid cell comes from a published sounding or a published contour
vertex (or the lake's own shoreline, depth 0). A lake part with no record stays NaN. Nothing is modelled.

Grid: EPSG:4326, 1/1200 degree (3 arc-seconds), cell centres on exact multiples of 1/1200 deg, row 0 = north.

Gridding (point and contour sources):
  * Delaunay triangulation of the inputs in a local equirectangular plane (x scaled by cos(latitude) so triangles
    are not stretched east-west), linear interpolation (scipy LinearNDInterpolator) at cell centres.
  * A cell keeps a value only if ALL hold:
      - its centre is strictly inside the convex hull of the inputs (find_simplex >= 0),
      - its centre is inside the exact OpenStreetMap lake polygon (islands = inner rings excluded),
      - its Delaunay triangle has at least one SOURCE vertex (a sounding, a contour vertex, or the source's own
        shoreline). The OpenStreetMap shoreline is added as depth 0 so shading reaches the shore, but a triangle made
        only of OSM shoreline points carries no measurement (an unsurveyed cove or arm) and stays NaN.
  * Values are quantized to band floors at the source's native interval (feet):
        band_ft = floor(depth_ft / interval_ft) * interval_ft ;  depth_m = band_ft * 0.3048
"""
from __future__ import annotations

import json
import math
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
PREVIEW = SCRATCH / "preview"

RES = 1.0 / 1200.0            # 3 arc-seconds
FT = 0.3048                   # international foot, exact
M_PER_DEG_LAT = 111_132.0     # only used for the local triangulation plane and densify spacing
_SSL = ssl.create_default_context(cafile=certifi.where())
UA = "ne-surf/0.1 (open-source New England surf map; lake bathymetry build)"
OVERPASS = "https://overpass-api.de/api/interpreter"


# ---------------------------------------------------------------- http

def http_get(url: str, data: bytes | None = None, timeout: int = 300, tries: int = 5) -> bytes:
    """GET (POST when data is given). Waits 30 s and retries on 429 / 5xx / network errors."""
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
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = e
            print(f"  {e} from {url[:90]}; waiting 30 s (try {attempt + 1}/{tries})")
            time.sleep(30)
    raise RuntimeError(f"giving up on {url}: {last}")


def arcgis_query(layer_url: str, params: dict, page: int = 2000) -> list[dict]:
    """Every feature matching `params` (where/outFields/...) as Esri JSON in EPSG:4326, paged with resultOffset.

    ArcGIS answers a transient database overload with HTTP 200 + {"error": ...}; that is retried after 30 s."""
    feats: list[dict] = []
    offset = 0
    while True:
        q = {"returnGeometry": "true", "outSR": "4326", "f": "json", "orderByFields": "OBJECTID",
             "resultOffset": str(offset), "resultRecordCount": str(page)}
        q.update(params)
        body = urllib.parse.urlencode(q).encode()
        for attempt in range(8):
            d = json.loads(http_get(layer_url + "/query", data=body))
            if "error" not in d:
                break
            print(f"  ArcGIS error at offset {offset}: {str(d['error'])[:120]}; waiting 30 s")
            time.sleep(30)
        else:
            raise RuntimeError(f"ArcGIS kept failing at offset {offset}: {d['error']}")
        sr = (d.get("spatialReference") or {}).get("wkid")
        if sr not in (4326, None):
            raise RuntimeError(f"expected outSR 4326, got {sr}")
        got = d.get("features", [])
        feats.extend(got)
        if not got or (not d.get("exceededTransferLimit") and len(got) < page):
            break
        offset += len(got)
        time.sleep(0.3)
    return feats


# ---------------------------------------------------------------- OSM polygon

def overpass_element(slug: str, element: str) -> dict:
    """One Overpass request per lake (`relation(<id>);out geom;` or `way(<id>);out geom;`), cached in src."""
    cache = SRC / f"osm_{slug}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    query = f"[out:json][timeout:300];{element};out geom;"
    raw = http_get(OVERPASS, data=urllib.parse.urlencode({"data": query}).encode(), timeout=600)
    d = json.loads(raw)
    if not d.get("elements"):
        raise RuntimeError(f"Overpass returned no element for {element}")
    cache.write_bytes(raw)
    time.sleep(2)
    return d


def _rings(lines: list[LineString]) -> tuple[list[Polygon], float, float]:
    if not lines:
        return [], 0.0, 0.0
    polys = list(polygonize(linemerge(lines)))
    return polys, sum(ln.length for ln in lines), sum(p.exterior.length for p in polys)


def osm_polygon(osm: dict) -> tuple[int, str, object, dict]:
    """The relation or closed way in the response -> (id, type, shapely geometry, notes)."""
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


def polygon_area_km2(geom) -> float:
    c = geom.centroid
    kx = math.cos(math.radians(c.y)) * M_PER_DEG_LAT
    return geom.area * kx * M_PER_DEG_LAT / 1e6


# ---------------------------------------------------------------- geometry helpers

def densify_coords(coords, lat_ref: float, step_m: float) -> np.ndarray:
    """Vertices of a line with extra points so no gap exceeds step_m (straight-line segments, no smoothing)."""
    c = np.asarray(coords, dtype=float)[:, :2]
    if len(c) < 2:
        return c
    kx = math.cos(math.radians(lat_ref)) * M_PER_DEG_LAT
    out = [c[:1]]
    for a, b in zip(c[:-1], c[1:]):
        dist = math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * M_PER_DEG_LAT)
        n = max(1, int(math.ceil(dist / step_m)))
        t = (np.arange(1, n + 1) / n)[:, None]
        out.append(a + (b - a) * t)
    return np.vstack(out)


def boundary_points(geom, step_m: float) -> np.ndarray:
    """Densified vertices of every ring (outer shore and island shores) of a (multi)polygon."""
    lat_ref = geom.centroid.y
    polys = list(geom.geoms) if isinstance(geom, MultiPolygon) else [geom]
    parts = []
    for p in polys:
        parts.append(densify_coords(p.exterior.coords, lat_ref, step_m))
        for r in p.interiors:
            parts.append(densify_coords(r.coords, lat_ref, step_m))
    return np.vstack(parts) if parts else np.zeros((0, 2))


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
    m = features.rasterize([(mapping(g), 1) for g in geoms if not g.is_empty], out_shape=(ny, nx), transform=tr,
                           fill=0, all_touched=False, dtype="uint8")
    return m.astype(bool)


def dedupe(lon: np.ndarray, lat: np.ndarray, val: np.ndarray, is_src: np.ndarray):
    """Collapse exactly coincident inputs (to 1e-7 deg). A source value wins over an OSM shoreline zero; among
    source values the deeper one is kept (deterministic) and the conflict is counted."""
    key = np.round(lon * 1e7).astype(np.int64) * 4_000_000_000 + np.round(lat * 1e7).astype(np.int64)
    order = np.lexsort((-val, ~is_src, key))
    k = key[order]
    first = np.ones(k.size, dtype=bool)
    first[1:] = k[1:] != k[:-1]
    grp = np.cumsum(first) - 1
    v = np.where(is_src[order], val[order], np.nan)
    vmin = np.full(first.sum(), np.inf)
    vmax = np.full(first.sum(), -np.inf)
    ok = np.isfinite(v)
    np.minimum.at(vmin, grp[ok], v[ok])
    np.maximum.at(vmax, grp[ok], v[ok])
    conflicts = int((np.isfinite(vmin) & (vmax > vmin)).sum())
    return order[first], conflicts


def grid_lake(lon: np.ndarray, lat: np.ndarray, depth_ft: np.ndarray, is_src: np.ndarray, lake_geom,
              interval_ft: float) -> dict:
    """Delaunay-interpolate depth_ft (feet, >= 0) inside hull and lake polygon, then quantize to band floors.

    Returns dict(depth_m grid (NaN = no measurement), lon0, lat0, raw_ft grid (unquantized), stats)."""
    from scipy.interpolate import LinearNDInterpolator
    from scipy.spatial import Delaunay

    keep, conflicts = dedupe(lon, lat, depth_ft, is_src)
    lon, lat, depth_ft, is_src = lon[keep], lat[keep], depth_ft[keep], is_src[keep]

    lon0, lat0, nx, ny = snap_grid(lake_geom.bounds)
    in_poly = polygon_mask(lake_geom, lon0, lat0, nx, ny)

    kx = math.cos(math.radians(float(np.mean(lat))))
    pts = np.column_stack([(lon - lon0) * kx, lat - lat0])
    t0 = time.time()
    tri = Delaunay(pts)
    print(f"  Delaunay: {len(pts):,} points -> {len(tri.simplices):,} triangles ({time.time() - t0:.1f} s)")
    rows, cols = np.nonzero(in_poly)
    q = np.column_stack([(cols * RES) * kx, -rows * RES])       # centre = (lon0 + c*RES, lat0 - r*RES)
    simp = tri.find_simplex(q)
    inside = simp >= 0
    has_src = np.zeros(len(q), dtype=bool)
    has_src[inside] = is_src[tri.simplices[simp[inside]]].any(axis=1)
    use = inside & has_src
    vals = np.full(len(q), np.nan)
    vals[use] = LinearNDInterpolator(tri, depth_ft)(q[use])
    raw = np.full((ny, nx), np.nan)
    raw[rows, cols] = vals
    raw = np.where(raw < 0, 0.0, raw)                            # float noise only; inputs are >= 0
    simp_grid = np.full((ny, nx), -1, dtype=np.int64)            # triangle of each used cell (for contour sources)
    simp_grid[rows[use], cols[use]] = simp[use]
    band_ft = np.floor(raw / interval_ft + 1e-9) * interval_ft
    depth_m = band_ft * FT
    stats = {
        "cells_in_polygon": int(in_poly.sum()),
        "cells_in_hull": int(inside.sum()),
        "cells_dropped_osm_shore_only_triangle": int((inside & ~has_src).sum()),
        "cells_measured": int(np.isfinite(depth_m).sum()),
        "coverage_of_polygon_pct": round(100.0 * np.isfinite(depth_m).sum() / max(1, in_poly.sum()), 2),
        "coincident_input_conflicts": conflicts,
        "n_triangulated": int(len(pts)),
        "n_source_vertices": int(is_src.sum()),
        "n_osm_shore_vertices": int((~is_src).sum()),
        "max_interpolated_ft": round(float(np.nanmax(raw)), 3) if np.isfinite(raw).any() else None,
    }
    return {"depth_m": depth_m, "raw_ft": raw, "lon0": lon0, "lat0": lat0, "stats": stats, "in_poly": in_poly,
            "tri": tri, "simp_grid": simp_grid, "kx": kx, "pts_lon": lon, "pts_lat": lat, "pts_ft": depth_ft}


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


def write_preview(slug: str, depth_m: np.ndarray, in_poly: np.ndarray, pts_lonlat: np.ndarray | None,
                  lon0: float, lat0: float, scale: int = 2) -> Path:
    """Quick-look PNG: grey = lake polygon without measurement, blues = depth bands, red dots = source inputs."""
    from PIL import Image
    PREVIEW.mkdir(parents=True, exist_ok=True)
    ny, nx = depth_m.shape
    img = np.full((ny, nx, 3), 255, dtype=np.uint8)
    img[in_poly] = (200, 200, 200)
    fin = np.isfinite(depth_m)
    if fin.any():
        mx = max(float(np.nanmax(depth_m)), 1.0)
        t = np.clip(depth_m[fin] / mx, 0, 1)
        img[fin] = np.column_stack([(220 * (1 - t)).astype(np.uint8), (235 - 180 * t).astype(np.uint8),
                                    (255 - 120 * t).astype(np.uint8)])
    im = Image.fromarray(img).resize((nx * scale, ny * scale), Image.NEAREST)
    if pts_lonlat is not None and len(pts_lonlat):
        px = im.load()
        for lo, la in pts_lonlat:
            c = int(round((lo - lon0) / RES * scale + scale / 2))
            r = int(round((lat0 - la) / RES * scale + scale / 2))
            if 0 <= c < nx * scale and 0 <= r < ny * scale:
                px[c, r] = (220, 30, 30)
    path = PREVIEW / f"{slug}.png"
    im.save(path)
    return path
