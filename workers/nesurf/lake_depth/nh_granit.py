"""Measured bathymetry for Lake Winnipesaukee and Squam Lake from NHDES depth contours (NH GRANIT).

Source: "NH Bathymetry - Lakes (Lines)" (NHDES / NH Fish and Game), NH GRANIT hosted ArcGIS FeatureServer,
layer 0 (contour lines, DEPTH in feet), with layer 1 (contour-interval polygons, DEPTHMIN/DEPTHMAX) used only as a
cross-check. Publisher's terms (item licenseInfo + FGDC metadata): the data are "a rough estimate of a lake's depth
contours", not for navigation; "Reference NHDES as the source of the data is required in any published use";
"distribution is discouraged".

  * Lake Winnipesaukee: 270 lines, DATASOURCE = DIG ("Digitized from an existing map"), 20-ft contours 0..180 ft,
    SOURCE NHDES, AU_ID NHLAK700020110-02-09, UPDATED 2009-12-14 (the map it was digitized from is not identified).
  * Squam Lake: 99 lines, DATASOURCE = GPS ("Line derived by processing GPS/depth information"), 5-ft contours
    5..95 ft + 73 shoreline (depth 0) lines, SOURCE NHDES, AU_ID NHLAK700010501-04-01, YEAR1 2021.

Every contour vertex (densified along the published line, straight segments only, <= 25 m apart) is a depth sample
at the contour's own value; the source's shoreline lines are depth 0. The exact OSM lake polygon's shoreline is added
as depth 0 (see nhme_common for the gridding and honesty rules), then values are quantized to the source's contour
interval, so every cell shows the contour band it lies in.

Flat triangles (all three vertices on the same contour D, typical where Delaunay spans a bend of one contour): linear
interpolation returns exactly D, i.e. band "D and deeper", whichever side of contour D the cell is on. On the shallow
side that overstates the depth by one band (the source's own contours put it in [D - interval, D)). Each such cell is
resolved from the published contour geometry alone: the straight segment from the cell centre to each of its 5
nearest vertices of a different value is tested for crossings of the D contour lines; an even count means the cell is
on that vertex's side, an odd count the other side. If all 5 say "shallow side" the cell takes the band below
(D - interval); if all 5 say "deep side" it keeps D; otherwise it keeps D and is counted as ambiguous. Nothing is
estimated: this only decides which of the two source bands bordering contour D the cell lies in. (The same test run on
Quabbin, where DCR's band polygons give the answer, flagged all 1,838 cells DCR puts one band shallower, and 415 more;
on Squam, 102 of the 107 flagged cells the NHDES polygons cover are one band shallower there too.)

Run (from /Users/vbz/Claude/ne-surf-claude/workers):
    /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.nh_granit [winnipesaukee|squam]
"""
from __future__ import annotations

import json
import sys
import time

import numpy as np
from shapely.geometry import LineString, MultiLineString, Polygon, shape
from shapely.ops import unary_union

from .nhme_common import (FT, RES, SRC, boundary_points, densify_coords, grid_lake, osm_polygon, overpass_element,
                          polygon_area_km2, polygon_mask, write_lake, write_preview, arcgis_query)

GRANIT_FS = "https://nhgeodata.unh.edu/hosting/rest/services/Hosted/EDP_Bathymetry_Lakes/FeatureServer"
LINES_ITEM = "https://www.arcgis.com/home/item.html?id=538a2be3c2bb4e7e87a8ddaafd7ce304"
POLYS_ITEM = "https://www.arcgis.com/home/item.html?id=17e56598f50e48779a87fd4e289c0f68"
GRANIT_FTP = "https://ftp.granit.unh.edu/GRANIT_Data/Vector_Data/Elevation_and_Derived_Products/d-bathymetry/"
LICENCE_TEXT = ("NHDES terms (item licenseInfo / FGDC use constraints): 'The dataset provides a rough estimate of a "
                "lake's depth contours and SHOULD NOT be used for navigational purposes. Reference NHDES as the source "
                "of the data is required in any published use of the data. ... These data are to be used for planning "
                "purposes only; distribution is discouraged.' No open licence is granted.")
CREDIT = ("Depth contours: New Hampshire Department of Environmental Services (NHDES), NH Bathymetry - Lakes, "
          "via NH GRANIT. A rough estimate of depth; not for navigation.")

LAKES = {
    "winnipesaukee": {
        "slug": "lake-winnipesaukee", "name": "Lake Winnipesaukee", "granit_lake": "WINNIPESAUKEE",
        "osm": "relation(63730)", "interval_ft": 20.0,
        "published_max_depth_m": {"value_m": round(180 * FT, 3), "value_ft": 180,
                                  "citation": "https://en.wikipedia.org/wiki/Lake_Winnipesaukee",
                                  "note": "Max. depth 180 ft (55 m); the NHDES contour set itself ends at a 180-ft contour."},
        "year": "digitized into GIS by NHDES (UPDATED 2009-12-14) from an existing, unidentified depth map; survey year not stated",
    },
    "squam": {
        "slug": "squam-lake", "name": "Squam Lake", "granit_lake": "SQUAM LAKE",
        "osm": "relation(421087)", "interval_ft": 5.0,
        "published_max_depth_m": {"value_m": round(99 * FT, 3), "value_ft": 99,
                                  "citation": "https://en.wikipedia.org/wiki/Squam_Lake",
                                  "note": "Max. depth 99 ft (30 m). The NHDES Squam Lakes watershed plan (2020, "
                                          "https://www.des.nh.gov/sites/g/files/ehbemt341/files/documents/2020-01/squamlakes-wbp.pdf) "
                                          "quotes 27 m from Washburn (1962)."},
        "year": "2021 (NHDES GPS/depth-sounder survey, polygon YEAR1 = 2021; lines UPDATED 2024-02-02)",
    },
}


def _cache(name: str, fetch):
    p = SRC / name
    if p.exists():
        return json.loads(p.read_text())
    d = fetch()
    p.write_text(json.dumps(d))
    return d


def granit_lines(lake: str) -> list[dict]:
    slug = lake.lower().replace(" ", "_").replace(",", "")
    return _cache(f"nh_granit_lines_{slug}.json", lambda: arcgis_query(
        GRANIT_FS + "/0", {"where": f"lake = '{lake}'", "outFields": "*", "orderByFields": "fid"}))


def granit_polys(lake: str) -> list[dict]:
    slug = lake.lower().replace(" ", "_").replace(",", "")
    return _cache(f"nh_granit_polys_{slug}.json", lambda: arcgis_query(
        GRANIT_FS + "/1", {"where": f"lake = '{lake}'", "outFields": "*", "orderByFields": "fid"}))


def _esri_polygon(g: dict):
    """Esri rings -> shapely (multi)polygon using ring orientation (clockwise = outer in Esri JSON)."""
    outers, holes = [], []
    for ring in g.get("rings", []):
        if len(ring) < 4:
            continue
        p = Polygon(ring)
        # Esri: outer rings clockwise (negative signed area in x-east/y-north), holes counter-clockwise
        area2 = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(ring[:-1], ring[1:]))
        (outers if area2 < 0 else holes).append(p)
    geom = unary_union(outers) if outers else Polygon()
    if holes:
        geom = geom.difference(unary_union(holes))
    return geom


def polygon_label_test(lines: list[dict], polys: list[dict], interval: float, offset_m: float = 15.0,
                       per_path: int = 20) -> dict:
    """Is the publisher's interval-polygon layer consistent with its own contour lines?

    For sampled segment midpoints of every non-zero contour (value D), look 15 m to each side: the polygons found
    there should carry DEPTHMIN D - interval and D. Returns counts of consistent / inconsistent samples."""
    import math
    from shapely.geometry import Point
    from shapely.strtree import STRtree
    geoms = [_esri_polygon(f.get("geometry") or {}) for f in polys]
    bands = [round(float(f["attributes"]["depthmin"]), 1) for f in polys]
    tree = STRtree(geoms)
    rng = np.random.default_rng(0)
    ok = bad = missing = 0
    for f in lines:
        dv = round(float(f["attributes"]["depth"]), 1)
        if dv == 0:
            continue
        for path in (f.get("geometry") or {}).get("paths", []):
            p = np.asarray(path)
            if len(p) < 2:
                continue
            for i in rng.choice(len(p) - 1, size=min(per_path, len(p) - 1), replace=False):
                a, b = p[i], p[i + 1]
                m = (a + b) / 2
                kx = math.cos(math.radians(m[1]))
                dx, dy = (b[0] - a[0]) * kx, b[1] - a[1]
                length = math.hypot(dx, dy)
                if length == 0:
                    continue
                off = offset_m / 111_132.0
                sides = []
                for s in (1, -1):
                    q = Point(m[0] + s * (-dy / length) * off / kx, m[1] + s * (dx / length) * off)
                    hit = [bands[j] for j in tree.query(q, predicate="within")]
                    sides.append(hit[0] if hit else None)
                if None in sides:
                    missing += 1
                elif set(sides) <= {dv - interval, dv}:
                    ok += 1
                else:
                    bad += 1
    n = ok + bad
    return {"samples_with_polygons_both_sides": n, "consistent": ok, "inconsistent": bad,
            "inconsistent_pct": round(100.0 * bad / max(1, n), 1), "no_polygon_on_a_side": missing,
            "method": f"segment midpoints of every non-zero contour (<= {per_path} per path, seed 0), "
                      f"{offset_m:g} m to each side; expected DEPTHMIN in {{D-{interval:g}, D}}"}


def resolve_flat_triangles(g: dict, lines_by_depth: dict[float, list[LineString]], interval: float,
                           votes: int = 5) -> dict:
    """Put flat-triangle cells on the correct side of their contour (see the module docstring). Edits g['depth_m']."""
    from scipy.spatial import cKDTree
    from shapely.strtree import STRtree
    depth_m, sg, tri = g["depth_m"], g["simp_grid"], g["tri"]
    lon, lat, ft, kx = g["pts_lon"], g["pts_lat"], g["pts_ft"], g["kx"]
    lon0, lat0 = g["lon0"], g["lat0"]
    rr, cc = np.nonzero(np.isfinite(depth_m) & (sg >= 0))
    vz = ft[tri.simplices[sg[rr, cc]]]
    flat = (vz.max(axis=1) == vz.min(axis=1)) & (vz[:, 0] > 0)
    rr, cc, dv = rr[flat], cc[flat], vz[flat, 0]
    xy = np.column_stack([lon * kx, lat])
    trees, other = {}, {}
    for d in np.unique(dv):
        if d not in lines_by_depth:
            raise RuntimeError(f"flat triangle on {d} ft but no {d}-ft contour line")
        ls = lines_by_depth[d]
        idx = np.nonzero(ft != d)[0]
        trees[d] = (STRtree(ls), ls)
        other[d] = (idx, cKDTree(xy[idx]))

    def crossings(seg: LineString, tree, ls) -> int | None:
        n = 0
        for i in tree.query(seg):
            x = ls[i].intersection(seg)
            if x.is_empty:
                continue
            if x.geom_type == "Point":
                n += 1
            elif x.geom_type == "MultiPoint":
                n += len(x.geoms)
            else:                               # segment runs along the contour: no vote
                return None
        return n

    moved = deep = ambiguous = 0
    moved_by: dict[str, int] = {}
    for r, c, d in zip(rr, cc, dv):
        x, y = lon0 + c * RES, lat0 - r * RES
        tree, ls = trees[d]
        idx, kd = other[d]
        _, jj = kd.query([x * kx, y], k=votes)
        shallow = []
        for j in idx[np.atleast_1d(jj)]:
            n = crossings(LineString([(x, y), (lon[j], lat[j])]), tree, ls)
            if n is not None:
                shallow.append((ft[j] < d) == (n % 2 == 0))
        if shallow and all(shallow):
            depth_m[r, c] = (d - interval) * FT
            moved += 1
            moved_by[f"{d:g} ft"] = moved_by.get(f"{d:g} ft", 0) + 1
        elif shallow and not any(shallow):
            deep += 1
        else:
            ambiguous += 1
    return {"flat_triangle_cells": int(flat.sum()), "moved_down_one_band": moved, "kept_deep_side": deep,
            "ambiguous_kept": ambiguous, "moved_by_contour": moved_by,
            "method": (f"cells whose Delaunay triangle has all three vertices on one contour D (> 0): segment from the "
                       f"cell centre to each of its {votes} nearest vertices of another value, crossings of the D "
                       f"contour lines counted; unanimous 'shallow side' -> band D - {interval:g} ft, unanimous "
                       f"'deep side' -> D kept, otherwise D kept (ambiguous)")}


def build(key: str) -> dict:
    cfg = LAKES[key]
    slug, interval = cfg["slug"], cfg["interval_ft"]
    print(f"== {cfg['name']} ({slug})")
    lines = granit_lines(cfg["granit_lake"])
    polys = granit_polys(cfg["granit_lake"])
    print(f"  GRANIT: {len(lines)} contour/shore lines, {len(polys)} interval polygons")

    osm = overpass_element(slug, cfg["osm"])
    osm_id, osm_type, lake_geom, notes = osm_polygon(osm)
    print(f"  OSM {osm_type} {osm_id}: {polygon_area_km2(lake_geom):.1f} km2, islands {notes.get('islands')}")
    lat_ref = lake_geom.centroid.y

    # source vertices: every contour / shoreline line, densified along its own straight segments
    s_lon, s_lat, s_ft = [], [], []
    n_vertices = 0
    depths = set()
    src_lines = []
    lines_by_depth: dict[float, list[LineString]] = {}
    for f in lines:
        a = f["attributes"]
        d = round(float(a["depth"]), 2)           # e.g. 5.00000016 -> 5.0 (float noise in the published field)
        depths.add(d)
        for path in (f.get("geometry") or {}).get("paths", []):
            n_vertices += len(path)
            src_lines.append(LineString(path))
            if len(path) >= 2:
                lines_by_depth.setdefault(d, []).append(LineString(path))
            c = densify_coords(path, lat_ref, 25.0)
            s_lon.append(c[:, 0]); s_lat.append(c[:, 1]); s_ft.append(np.full(len(c), d))
    s_lon, s_lat, s_ft = np.concatenate(s_lon), np.concatenate(s_lat), np.concatenate(s_ft)
    print(f"  contour values (ft): {sorted(depths)}; {n_vertices:,} published vertices -> {len(s_lon):,} densified")
    bad = [d for d in depths if abs(d / interval - round(d / interval)) > 1e-6]
    if bad:
        raise RuntimeError(f"contour values not on the {interval}-ft interval: {bad}")

    shore = boundary_points(lake_geom, 40.0)
    lon = np.concatenate([s_lon, shore[:, 0]])
    lat = np.concatenate([s_lat, shore[:, 1]])
    ft = np.concatenate([s_ft, np.zeros(len(shore))])
    is_src = np.concatenate([np.ones(len(s_lon), bool), np.zeros(len(shore), bool)])

    g = grid_lake(lon, lat, ft, is_src, lake_geom, interval)
    flat_fix = resolve_flat_triangles(g, lines_by_depth, interval)
    print(f"  flat triangles: {flat_fix['flat_triangle_cells']:,} cells, {flat_fix['moved_down_one_band']:,} moved "
          f"one band shallower {flat_fix['moved_by_contour']}, {flat_fix['kept_deep_side']:,} kept, "
          f"{flat_fix['ambiguous_kept']} ambiguous")
    depth_m, lon0, lat0, st = g["depth_m"], g["lon0"], g["lat0"], g["stats"]
    ny, nx = depth_m.shape

    # cross-check against the publisher's own contour-interval polygons (layer 1): band = DEPTHMIN
    band_poly = np.full((ny, nx), np.nan)
    for f in sorted(polys, key=lambda f: f["attributes"]["depthmin"]):
        geom = _esri_polygon(f.get("geometry") or {})
        if geom.is_empty:
            continue
        m = polygon_mask(geom, lon0, lat0, nx, ny)
        band_poly[m] = round(float(f["attributes"]["depthmin"]), 2)
    band_grid = np.round(depth_m / FT, 2)
    both = np.isfinite(band_grid) & np.isfinite(band_poly)
    agree = both & (np.abs(band_grid - band_poly) < 1e-6)
    diff = (band_grid - band_poly)[both]
    xcheck = {
        "cells_compared": int(both.sum()),
        "same_band_pct": round(100.0 * agree.sum() / max(1, both.sum()), 2),
        "one_band_off_pct": round(100.0 * (np.abs(np.abs(diff) - interval) < 1e-6).sum() / max(1, both.sum()), 2),
        "more_than_one_band_off_pct": round(100.0 * (np.abs(diff) > interval + 1e-6).sum() / max(1, both.sum()), 2),
        "note": ("publisher's contour-interval polygons (layer 1, DEPTHMIN) rasterized on the same grid; the grid is "
                 "built from the contour LINES (layer 0), the polygons are only compared"),
    }
    xcheck["polygon_layer_self_consistency"] = polygon_label_test(lines, polys, interval)
    xcheck["interpretation"] = (
        "The self-consistency test asks whether the publisher's polygons agree with the publisher's own contour lines. "
        "It is meaningful where neighbouring contours are more than ~30 m apart (Winnipesaukee's 20-ft contours); for "
        "Squam's dense, wiggly 5-ft GPS contours a 15 m step often crosses the next contour, so there only the "
        "grid-level agreement is informative. Where the polygon layer contradicts its own contour lines, the "
        "disagreement with this grid is the polygon layer's, not the grid's (e.g. Winnipesaukee polygons labelled "
        "20-40 ft on both sides of a 60-ft contour; its band areas are non-monotonic: 60-80 ft 6.2 km2 vs 80-100 ft "
        "23.1 km2).")
    print(f"  cross-check vs NHDES interval polygons: {xcheck}")

    src_max_ft = max(depths)
    pub = cfg["published_max_depth_m"]
    meta = {
        "lake": cfg["name"], "slug": slug,
        "osm_relation": osm_id if osm_type == "relation" else None,
        "osm_way": osm_id if osm_type == "way" else None,
        "method": "digitized contours",
        "stepped_interval_m": round(interval * FT, 4),
        "stepped_interval_ft": interval,
        "reference": ("water surface of the lake at the time of the source survey (depths in feet below the lake "
                      "surface); NHDES states no vertical datum or gauge reading"),
        "year": cfg["year"],
        "agency": "New Hampshire Department of Environmental Services (NHDES); hosted by NH GRANIT (UNH)",
        "credit": CREDIT,
        "licence": LICENCE_TEXT + " " + LINES_ITEM,
        "source_url": GRANIT_FS + "/0",
        "source_item": LINES_ITEM, "crosscheck_item": POLYS_ITEM, "source_download": GRANIT_FTP,
        "source_query": f"lake = '{cfg['granit_lake']}'",
        "source_datasource": sorted({(f['attributes'].get('datasource') or '').strip() for f in lines}),
        "published_max_depth_m": pub["value_m"],
        "published_max_depth": pub,
        "source_max_contour_ft": src_max_ft,
        "coverage": (f"whole lake where the NHDES contours reach ({st['coverage_of_polygon_pct']}% of the OSM polygon's "
                     f"cells); deepest band = inside the {src_max_ft:g}-ft contour (true bottom there is not recorded)"),
        "n_input": n_vertices,
        "n_input_note": (f"{len(lines)} published lines with {n_vertices:,} vertices (densified to {len(s_lon):,} "
                         f"points at <= 25 m along the lines) + {len(shore):,} OSM shoreline points at depth 0"),
        "gridding": ("Delaunay linear interpolation (scipy LinearNDInterpolator) of contour vertices at cell centres, "
                     "strictly inside the input hull and the OSM polygon, triangles with no NHDES vertex dropped; "
                     f"quantized to {interval:g}-ft band floors (depth_m = floor(ft/{interval:g})*{interval:g}*0.3048); "
                     "cells in flat triangles (three vertices on one contour) put on the correct side of that "
                     "contour from the contour lines themselves (see flat_triangle_fix)"),
        "flat_triangle_fix": flat_fix,
        "crosscheck": xcheck,
        "stats": st,
        "osm_notes": {k: v for k, v in notes.items() if k != "tags"},
        "osm_name": notes.get("tags", {}).get("name"),
        "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    meta = write_lake(slug, depth_m, lon0, lat0, meta)
    write_preview(slug, depth_m, g["in_poly"], None, lon0, lat0)
    print(f"  wrote {slug}: max {meta['max_depth_m']} m (band floor), published {pub['value_m']} m; "
          f"cells {meta['grid']['measured_cells']:,}")
    return meta


def main(argv: list[str]) -> None:
    keys = argv or list(LAKES)
    for k in keys:
        build(k)


if __name__ == "__main__":
    main(sys.argv[1:])
