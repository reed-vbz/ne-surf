"""Measured bathymetry for large Maine lakes from the LakeDpth depth points (Maine IF&W depth maps, Maine Office of GIS).

Source: Maine DEP "MaineDEP_Lakes_Data" MapServer, layer 2 "Depth Points" (147,755 points, EPSG:26919, queried in
EPSG:4326). Its schema (DEPTHM/DEPTHF, SURFELVM/SURFELVF, FMSRC/FMSRCORG/FMPROCSS, ZFMSRC...) is the MEGIS LakeDpth
layer, whose own description (IF&W KML https://www.maine.gov/ifw/fishing/kml/Lake_Depths.kml) reads: "LakeDpth
consolidates several sources of lake depth sample information ... Data sources include points digitized off Dept. of
Inland Fisheries and Wildlife lake depth maps and elevations determined by combination GPS/depthfinder equipment."
Every point on the lakes built here is FMSRC = depthmap, FMSRCORG = meifw (a sounding traced from an IF&W depth map,
FMPROCSS dig / screendig). The digitizing date is not recorded (FMSRCDAT = 0).

Points are selected by LOCATION (inside the exact OSM lake polygon), not by the MIDAS attribute: ~18,000 points
across the state carry MIDAS 870 (a 59-acre North Pond) although they lie in Mooselookmeguntic, the Richardson lakes
and others, so the MIDAS field cannot be trusted to pick a lake.

Depth units, per point (all checks exact to 1e-3 ft):
  * DEPTHM / 0.3048 is a whole number of feet (109,300 of 109,365 screen-digitized points; Moosehead, Chesuncook,
    Chamberlain ...): depth_ft = that integer.
  * DEPTHM * 3.3 is a whole number (e.g. 23.63636 = 78 / 3.3): the digitizer entered integer feet and divided by 3.3
    instead of 3.2808. The integer feet are recovered exactly (depth_ft = DEPTHM * 3.3); DEPTHF (= DEPTHM * 3.28084)
    would understate every such depth by 0.6 %. Affects Pemadumcook chain, East/West Grand, Rangeley ...
  * A lake whose points are mostly 0.1 m decimals is tested for "integer feet / 3.3, rounded to 0.1 m": if every
    point is within 0.165 ft of a whole foot after * 3.3 (chance: 33 % per point), the integer feet are recovered
    (Sebago: all 466 points; its deepest 95.8 m = 316 ft, not 314.3 ft). Otherwise DEPTHM is kept as published metres.
Gridding and honesty rules: see nhme_common. Quantized to 10-ft band floors (the IF&W sounding maps these points were
traced from print soundings, not contours; the current IF&W lake maps draw 10-ft major contours).

Extra rule for these sparse sounding lines: a cell more than MAX_DIST_M from every sounding (OSM shoreline points do
not count) is left NaN, so an unsurveyed bay or arm is not filled from a sounding at its mouth.

Run (from /Users/vbz/Claude/ne-surf-claude/workers):
    /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.maine_lakedpth [slug ...]
"""
from __future__ import annotations

import gzip
import json
import sys
import time
import urllib.parse
from collections import Counter

import numpy as np
import shapely

from .nhme_common import (FT, M_PER_DEG_LAT, RES, SRC, boundary_points, grid_lake, http_get, osm_polygon,
                          overpass_element, polygon_area_km2, write_lake, write_preview)

DEP_LAYER = "https://gis.maine.gov/mapservices/rest/services/dep/MaineDEP_Lakes_Data/MapServer/2"
LAKEDPTH_KML = "https://www.maine.gov/ifw/fishing/kml/Lake_Depths.kml"
IFW_MAPS = "https://www.maine.gov/ifw/docs/lake-survey-maps/"
IFW_INDEX = "https://www.maine.gov/ifw/fishing-boating/fishing/lake-survey-maps/index.html"
POINTS_CACHE = SRC / "maine_dep_lake_depth_points.json.gz"
INTERVAL_FT = 10.0
MAX_DIST_M = 1000.0
MIN_POINTS = 50

CREDIT = ("Lake depths: Maine Department of Inland Fisheries and Wildlife depth maps, digitized as LakeDpth by the "
          "Maine Office of GIS; served by Maine DEP. Not for navigation.")
LICENCE = ("No licence text on the Maine DEP service or the MEGIS LakeDpth KML (public State of Maine GIS data, "
           "published without stated restrictions); IF&W maps: 'intended to provide only general information for "
           "biological and fishing purposes only and should not be used solely for navigation'. "
           f"{DEP_LAYER} ; {LAKEDPTH_KML}")


def _pub(ft, pdf, note):
    return {"value_ft": ft, "value_m": round(ft * FT, 3) if ft is not None else None,
            "citation": IFW_MAPS + pdf if pdf else None, "note": note}


# slug -> config.  pub = the lake's current Maine IF&W lake survey map.
LAKES = {
    "moosehead-lake": dict(name="Moosehead Lake", osm="relation(1625203)", midas=[390],
        pub=_pub(246, "piscataquis/moosehead_lake.pdf", "IF&W map: 'Maximum depth - 246 feet'; soundings June 14-28 "
                 "1944 with the East Outlet dam gauge at 1.15-1.50 ft; revised 1953, 1967, 2003"),
        survey="IF&W sounding survey (map: surveyed August 1944, revised 1953, 1967, 2003)",
        ref_note=("IF&W map legend: 'soundings June 14 to 28 1944 with the water level on the gauge at East Outlet "
                  "dam reading 1.15 to 1.50 feet'")),
    "sebago-lake": dict(name="Sebago Lake", osm="relation(270349)", midas=[5786],
        pub=_pub(310, "Sebago-Lake-5786.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 310'"),
        survey=("IF&W depth map (vintage not recorded); LakeDpth stores these soundings as integer feet / 3.3 rounded "
                "to 0.1 m (DEPTHM), recovered here as whole feet")),
    "flagstaff-lake": dict(name="Flagstaff Lake", osm="relation(1801786)", midas=[38],
        pub=_pub(50, "Flagstaff-Lake-0038.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 50'"),
        survey="IF&W depth map (vintage not recorded)"),
    "chesuncook-lake": dict(name="Chesuncook Lake", osm="relation(1738573)", midas=[662],
        pub=_pub(163, "Chesuncook-Lake-0662.pdf", "current IF&W lake map for Ripogenus, Chesuncook and Caribou Lakes and "
                 "Moose Pond together: 'Maximum Depth Recorded (feet): 163'"),
        survey="IF&W depth map (vintage not recorded)"),
    "caribou-lake-chesuncook": dict(name="Caribou Lake (Chesuncook)", osm="relation(1738572)", midas=[662],
        pub=_pub(163, "Chesuncook-Lake-0662.pdf", "value is for the whole Chesuncook map (Ripogenus, Chesuncook, "
                 "Caribou, Moose Pond); no separate Caribou Lake figure"),
        survey="IF&W depth map (vintage not recorded)"),
    "mooselookmeguntic-lake": dict(name="Mooselookmeguntic Lake", osm="relation(576360)", midas=[3302],
        pub=_pub(139, "Mooselookmeguntic-Lake-3302.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 139'"),
        survey="IF&W depth map (vintage not recorded); LakeDpth tags these points MIDAS 870 (wrong)"),
    "upper-richardson-lake": dict(name="Upper Richardson Lake", osm="relation(571501)", midas=[3308],
        pub=_pub(89, "Upper-Richardson-Lake-3308.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 89'"),
        survey="IF&W depth map (vintage not recorded); LakeDpth tags these points MIDAS 870 (wrong)"),
    "lower-richardson-lake": dict(name="Lower Richardson Lake", osm="relation(5407670)", midas=[3309],
        pub=_pub(101, "Lower-Richardson-Lake-3309.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 101'"),
        survey="IF&W depth map (vintage not recorded); LakeDpth tags these points MIDAS 870 (wrong)"),
    "west-grand-lake": dict(name="West Grand Lake", osm="relation(1465607)", midas=[1150],
        pub=_pub(128, "West-Grand-Lake-1150.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 128'"),
        survey="IF&W depth map (vintage not recorded)"),
    "pemadumcook-lake": dict(name="Pemadumcook Lake", osm="relation(2851500)", midas=[982],
        pub=_pub(101, "Pemadumcook-Chain-Lake-0982.pdf", "current IF&W lake map for the whole Pemadumcook Chain of Lakes: "
                 "'Maximum Depth Recorded (feet): 101'"),
        survey="IF&W depth map (vintage not recorded)"),
    "north-twin-lake": dict(name="North Twin Lake", osm="relation(2851499)", midas=[982],
        pub=_pub(101, "Pemadumcook-Chain-Lake-0982.pdf", "value is for the whole Pemadumcook Chain of Lakes"),
        survey="IF&W depth map (vintage not recorded)"),
    "south-twin-lake": dict(name="South Twin Lake", osm="relation(3317930)", midas=[982],
        pub=_pub(101, "Pemadumcook-Chain-Lake-0982.pdf", "value is for the whole Pemadumcook Chain of Lakes"),
        survey="IF&W depth map (vintage not recorded)"),
    "elbow-lake-pemadumcook": dict(name="Elbow Lake (Pemadumcook chain)", osm="relation(1050226)", midas=[982],
        pub=_pub(101, "Pemadumcook-Chain-Lake-0982.pdf", "value is for the whole Pemadumcook Chain of Lakes"),
        survey="IF&W depth map (vintage not recorded)"),
    "chamberlain-lake": dict(name="Chamberlain Lake", osm="relation(1878720)", midas=[2882],
        pub=_pub(153, "Chamberlain-Lake-2882.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 153'"),
        survey="IF&W depth map (vintage not recorded)"),
    "eagle-lake-piscataquis": dict(name="Eagle Lake (Allagash, Piscataquis Co.)", osm="relation(1872741)", midas=[2858],
        pub=_pub(122, "Big-Eagle-Lake-2858.pdf", "current IF&W lake map 'Big Eagle Lake': 'Maximum Depth Recorded (feet): 122'"),
        survey="IF&W depth map (vintage not recorded)"),
    "eagle-lake-aroostook": dict(name="Eagle Lake (Fish River, Aroostook Co.)", osm="relation(5479304)", midas=[1634],
        pub=_pub(137, "Eagle-Lake-1634.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 137'"),
        survey="IF&W depth map (vintage not recorded)"),
    "millinocket-lake": dict(name="Millinocket Lake", osm="relation(2851498)", midas=[2020],
        pub=_pub(86, "penobscot/millinocket_lake.pdf", "IF&W map: 'Maximum depth - 86 feet' (surveyed August 1954, "
                 "revised January 1979)"),
        survey="IF&W sounding survey (map: surveyed August 1954, revised January 1979)"),
    "square-lake": dict(name="Square Lake", osm="way(174245898)", midas=[1672],
        pub=_pub(123, "Square-Lake-1672.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 123'"),
        survey="IF&W depth map (vintage not recorded)"),
    "long-lake-aroostook": dict(name="Long Lake (St. Agatha, Aroostook Co.)", osm="relation(5479305)", midas=[1682],
        pub=_pub(163, "Long-Lake-1682.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 163'"),
        survey="IF&W depth map (vintage not recorded)"),
    "big-lake": dict(name="Big Lake", osm="relation(1527906)", midas=[1288],
        pub=_pub(92, "Big-Lake-1288.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 92'"),
        survey="IF&W depth map (vintage not recorded)"),
    "east-grand-lake": dict(name="East Grand Lake (Chiputneticook Lakes)", osm="relation(6376123)", midas=[1070],
        pub=_pub(128, "East-Grand-Lake-1070.pdf", "current IF&W lake map: 'Maximum Depth Recorded (feet): 128'"),
        survey="IF&W depth map (vintage not recorded)"),
    "north-lake-chiputneticook": dict(name="North Lake (Chiputneticook Lakes)", osm="relation(14334727)", midas=[],
        pub=_pub(None, None, "no IF&W map found for North Lake in the IF&W index"),
        survey="IF&W depth map (vintage not recorded)"),
    "spednic-lake": dict(name="Spednic Lake (Chiputneticook Lakes)", osm="relation(6376044)", midas=[121],
        pub=_pub(54, "washington/spednik_lake.pdf", "IF&W map: 'Maximum depth - 54 feet' (surveyed August 1954, "
                 "revised 1972)"),
        survey="IF&W sounding survey (map: surveyed August 1954, revised 1972)"),
}


# ---------------------------------------------------------------- source points

def all_points() -> list[dict]:
    """Every Depth Points feature (selected attributes + lon/lat in EPSG:4326), cached gzip JSON."""
    if POINTS_CACHE.exists():
        return json.load(gzip.open(POINTS_CACHE, "rt"))
    ids = json.loads(http_get(DEP_LAYER + "/query?" + urllib.parse.urlencode(
        {"where": "1=1", "returnIdsOnly": "true", "f": "json"})))["objectIds"]
    ids.sort()
    flds = ("OBJECTID,DEPTHM,DEPTHF,MIDAS,SURFELVM,SURFELVF,SURFOFFM,FMSRC,FMSRCORG,FMSRCDAT,FMPROCSS,ZFMSRC,ZFMSRCORG,"
            "ZFMSRCDAT,ZFMPROCSS,ZFMNOTE")
    out = []
    for i in range(0, len(ids), 2000):
        body = urllib.parse.urlencode({"objectIds": ",".join(map(str, ids[i:i + 2000])), "outFields": flds,
                                       "returnGeometry": "true", "outSR": "4326", "f": "json"}).encode()
        for _ in range(6):
            d = json.loads(http_get(DEP_LAYER + "/query", data=body))
            if "error" not in d:
                break
            time.sleep(15)
        out += [dict(f["attributes"], lon=f["geometry"]["x"], lat=f["geometry"]["y"]) for f in d["features"]]
        time.sleep(0.5)
    with gzip.open(POINTS_CACHE, "wt") as fh:
        json.dump(out, fh)
    return out


def depth_feet(depthm: np.ndarray, metric_lake: bool) -> tuple[np.ndarray, np.ndarray]:
    """-> (depth in feet, conversion class) per point. Classes: 'ft' exact feet*0.3048, 'ft/3.3' recovered integer
    feet, 'm' published metres kept, 'other' published metres kept (neither rule exact)."""
    a = depthm / FT
    b = depthm * 3.3
    is_ft = np.abs(a - np.round(a)) < 1e-3
    is_33 = (np.abs(b - np.round(b)) < 1e-3) & ~is_ft
    ft = np.where(is_ft, np.round(a), a)
    cls = np.where(is_ft, "ft", "other").astype(object)
    if metric_lake:
        # A lake of 0.1 m values can still be integer feet divided by 3.3 and then ROUNDED to 0.1 m (Sebago: every one
        # of its 466 points lies within 0.05 m * 3.3 = 0.165 ft of a whole foot after * 3.3; genuine 0.1 m metric
        # values do so only 33 % of the time, so 50+ points all passing cannot be chance). Integer feet are then
        # recovered uniquely (whole feet are 1 ft apart, the rounding error is at most 0.165 ft).
        rest = ~is_ft
        near33 = np.abs(b - np.round(b)) <= 0.05 * 3.3 + 1e-6
        if rest.sum() >= 50 and near33[rest].all():
            ft = np.where(rest, np.round(b), ft)
            cls[rest] = "ft/3.3 rounded to 0.1 m"
        else:
            cls[rest] = "m"
    else:
        ft = np.where(is_33, np.round(b), ft)
        cls[is_33] = "ft/3.3"
    return ft, cls


# ---------------------------------------------------------------- build

def build(slug: str, P: list[dict], lon_all: np.ndarray, lat_all: np.ndarray) -> dict | None:
    cfg = LAKES[slug]
    print(f"== {cfg['name']} ({slug})")
    osm = overpass_element(slug, cfg["osm"])
    osm_id, osm_type, lake_geom, notes = osm_polygon(osm)
    area = polygon_area_km2(lake_geom)
    print(f"  OSM {osm_type} {osm_id}: {area:.1f} km2, islands {notes.get('islands')}")

    inside = shapely.contains_xy(lake_geom, lon_all, lat_all)
    idx = np.nonzero(inside)[0]
    pts = [P[i] for i in idx]
    n = len(pts)
    midas = Counter(p["MIDAS"] for p in pts)
    srcs = Counter(f"{p['FMSRC']}/{p['FMSRCORG']}/{p['FMPROCSS']}" for p in pts)
    print(f"  {n} LakeDpth points inside; MIDAS {dict(midas.most_common(6))}; sources {dict(srcs)}")
    if n < MIN_POINTS:
        print(f"  SKIP: fewer than {MIN_POINTS} points")
        return {"slug": slug, "skipped": True, "n_points": n, "midas": dict(midas)}
    non_map = [p for p in pts if p["FMSRC"] != "depthmap"]
    if non_map:
        raise RuntimeError(f"{slug}: {len(non_map)} points are not IF&W depth-map soundings; review the method")

    dm = np.array([p["DEPTHM"] for p in pts], dtype=float)
    if np.any(~np.isfinite(dm)) or np.any(dm < 0):
        raise RuntimeError(f"{slug}: missing or negative DEPTHM")
    decimals_m = np.abs(dm * 10 - np.round(dm * 10)) < 1e-6
    a = dm / FT
    exact_ft = np.abs(a - np.round(a)) < 1e-3
    metric_lake = bool((decimals_m & ~exact_ft).sum() > 0.5 * n)
    ft, cls = depth_feet(dm, metric_lake)
    conv = dict(Counter(cls.tolist()))
    print(f"  depth classes {conv}; metric lake: {metric_lake}; max {ft.max():.1f} ft")

    plon = lon_all[idx]
    plat = lat_all[idx]
    shore = boundary_points(lake_geom, 40.0)
    lon = np.concatenate([plon, shore[:, 0]])
    lat = np.concatenate([plat, shore[:, 1]])
    val = np.concatenate([ft, np.zeros(len(shore))])
    is_src = np.concatenate([np.ones(n, bool), np.zeros(len(shore), bool)])
    g = grid_lake(lon, lat, val, is_src, lake_geom, INTERVAL_FT)
    depth_m, lon0, lat0, st = g["depth_m"], g["lon0"], g["lat0"], g["stats"]

    # distance from each measured cell centre to the nearest sounding (local metres)
    from scipy.spatial import cKDTree
    kx = np.cos(np.radians(float(np.mean(plat)))) * M_PER_DEG_LAT
    tree = cKDTree(np.column_stack([plon * kx, plat * M_PER_DEG_LAT]))
    rr, cc = np.nonzero(np.isfinite(depth_m))
    clon = lon0 + cc * RES
    clat = lat0 - rr * RES
    dist, _ = tree.query(np.column_stack([clon * kx, clat * M_PER_DEG_LAT]))
    far = dist > MAX_DIST_M
    depth_m[rr[far], cc[far]] = np.nan
    st["cells_dropped_far_from_sounding"] = int(far.sum())
    st["max_dist_m"] = MAX_DIST_M
    st["dist_to_nearest_sounding_m_p50_p90_p99"] = [round(float(np.percentile(dist[~far], q)), 0) for q in (50, 90, 99)]
    st["cells_measured"] = int(np.isfinite(depth_m).sum())
    st["coverage_of_polygon_pct"] = round(100.0 * st["cells_measured"] / max(1, st["cells_in_polygon"]), 2)
    print(f"  cells: {st['cells_measured']:,} measured of {st['cells_in_polygon']:,} in polygon "
          f"({st['coverage_of_polygon_pct']}%); dropped {far.sum()} > {MAX_DIST_M:g} m from a sounding, "
          f"{st['cells_dropped_osm_shore_only_triangle']} in shore-only triangles")

    surf_ft = Counter(round(p["SURFELVF"]) for p in pts if (p.get("SURFELVF") or 0) > 0)
    surf_txt = (", ".join(f"{k} ft ({v} pts)" for k, v in surf_ft.most_common(3)) if surf_ft
                else "not recorded on these points (SURFELVF = 0)")
    pub = cfg["pub"]
    meta = {
        "lake": cfg["name"], "slug": slug,
        "osm_relation": osm_id if osm_type == "relation" else None,
        "osm_way": osm_id if osm_type == "way" else None,
        "method": "map-traced points",
        "stepped_interval_m": round(INTERVAL_FT * FT, 4),
        "stepped_interval_ft": INTERVAL_FT,
        "stepped_interval_note": ("10 ft default: the traced points are soundings printed on IF&W depth maps, which "
                                  "state no contour interval for them; the current IF&W lake maps draw 10-ft major "
                                  "contours (plus 2.5-ft or 5-ft minor)"),
        "reference": ("lake surface on the day(s) of the IF&W sounding survey (depths below that water level, no "
                      "datum or gauge correction applied); LakeDpth lake-surface elevation SURFELVF (USGS 1:24k): "
                      + surf_txt + (("; " + cfg["ref_note"]) if cfg.get("ref_note") else "")),
        "year": cfg["survey"] + "; LakeDpth digitizing date not recorded (FMSRCDAT = 0)",
        "agency": ("Maine Department of Inland Fisheries and Wildlife (depth maps); Maine Office of GIS (LakeDpth "
                   "compilation); Maine DEP (map service)"),
        "credit": CREDIT,
        "licence": LICENCE,
        "source_url": DEP_LAYER,
        "source_selection": "points whose location is inside the OSM lake polygon (not by MIDAS attribute)",
        "source_midas_codes_inside": {str(k): v for k, v in midas.most_common()},
        "source_kinds": dict(srcs),
        "ifw_map": pub["citation"], "ifw_map_index": IFW_INDEX,
        "published_max_depth_m": pub["value_m"],
        "published_max_depth": pub,
        "source_max_depth_ft": float(ft.max()),
        "depth_unit_handling": {"classes": conv, "metric_lake": metric_lake,
                                "rule": ("'ft' = DEPTHM/0.3048 whole feet; 'ft/3.3' = integer feet recovered as "
                                         "DEPTHM*3.3 (source divided feet by 3.3); 'ft/3.3 rounded to 0.1 m' = "
                                         "round(DEPTHM*3.3) (every point of the lake within 0.165 ft of a whole "
                                         "foot); 'm'/'other' = DEPTHM kept")},
        "coverage": (f"{st['coverage_of_polygon_pct']}% of the OSM polygon's cells; soundings lie along IF&W "
                     f"transects, cells > {MAX_DIST_M:g} m from any sounding and triangles of shoreline only are NaN"),
        "n_input": n,
        "n_input_note": f"{n} LakeDpth soundings + {len(shore):,} OSM shoreline points (depth 0, 40 m spacing)",
        "gridding": ("Delaunay linear interpolation (scipy LinearNDInterpolator) of soundings + OSM shoreline zeros at "
                     "cell centres, strictly inside the input hull and the OSM polygon; triangles without a sounding "
                     f"dropped; cells > {MAX_DIST_M:g} m from a sounding dropped; quantized to {INTERVAL_FT:g}-ft band "
                     "floors (depth_m = floor(ft/10)*10*0.3048)"),
        "stats": st,
        "osm_area_km2": round(area, 2),
        "osm_notes": {k: v for k, v in notes.items() if k != "tags"},
        "osm_name": notes.get("tags", {}).get("name"),
        "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    meta = write_lake(slug, depth_m, lon0, lat0, meta)
    write_preview(slug, depth_m, g["in_poly"], np.column_stack([plon, plat]), lon0, lat0)
    pm = pub["value_m"]
    print(f"  wrote {slug}: max {meta['max_depth_m']} m (band floor; soundings max {ft.max():.0f} ft = "
          f"{ft.max() * FT:.2f} m), published {pm} m")
    return meta


def main(argv: list[str]) -> None:
    slugs = argv or list(LAKES)
    P = all_points()
    lon_all = np.array([p["lon"] for p in P])
    lat_all = np.array([p["lat"] for p in P])
    summary = []
    for s in slugs:
        try:
            m = build(s, P, lon_all, lat_all)
        except Exception as e:                      # keep going; report at the end
            print(f"  FAILED {s}: {e}")
            m = {"slug": s, "failed": str(e)}
        summary.append(m)
    print("\nSUMMARY")
    for m in summary:
        if m.get("skipped") or m.get("failed"):
            print(f"  {m['slug']}: {'skipped (' + str(m.get('n_points')) + ' pts)' if m.get('skipped') else 'FAILED ' + m['failed']}")
        else:
            print(f"  {m['slug']}: n={m['n_input']} max {m['max_depth_m']} m vs published {m['published_max_depth_m']} m,"
                  f" coverage {m['stats']['coverage_of_polygon_pct']}%")


if __name__ == "__main__":
    main(sys.argv[1:])
