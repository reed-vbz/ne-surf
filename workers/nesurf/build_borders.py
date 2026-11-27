"""
State, province and national borders for the map (public/data/terrain/borders.geojson), from OpenStreetMap.

The former lines were Natural Earth's 1:10 million admin-1 set: fine at the overview, but up to about a kilometre off at
zoom 10, where the NH–VT line cut straight across the Connecticut River valley instead of following the river. These are
OpenStreetMap's boundary ways: every way of every state/province relation (admin_level 4) that touches the map's
window, which includes the US–Canada line. Offshore segments (maritime=yes) and coastline members are dropped (the map
also clips the layer to land). Ways are merged into continuous lines and simplified to SIMPLIFY_DEG (a few metres).

    cd workers && python -m nesurf.build_borders            # uses the cached Overpass response if present
    cd workers && python -m nesurf.build_borders --refresh  # fetch again

Data © OpenStreetMap contributors, ODbL 1.0 (credited in the map's attribution and on /about).
"""
from __future__ import annotations

import json
import sys

from shapely.geometry import LineString, MultiLineString, mapping
from shapely.ops import linemerge

from .common import REPO_ROOT, SCRATCH_DIR, make_session

OVERPASS = "https://overpass-api.de/api/interpreter"
BBOX = (38.5, -78.5, 48.0, -63.5)              # S, W, N, E: a margin around the map's extent (-78..-55, 35..50 is mostly sea)
SIMPLIFY_DEG = 0.00004                          # ~3-4 m: under a pixel at zoom 15
OUT = REPO_ROOT / "public" / "data" / "terrain" / "borders.geojson"
CACHE = SCRATCH_DIR / "osm-borders.json"


def fetch(refresh: bool) -> dict:
    if CACHE.exists() and not refresh:
        return json.loads(CACHE.read_text())
    s, w, n, e = BBOX
    query = (f"[out:json][timeout:300];"
             f"rel[\"boundary\"=\"administrative\"][\"admin_level\"=\"4\"]({s},{w},{n},{e})->.a;"
             f"way(r.a)({s},{w},{n},{e});out geom;")
    r = make_session().post(OVERPASS, data={"data": query}, timeout=600); r.raise_for_status()
    CACHE.parent.mkdir(parents=True, exist_ok=True); CACHE.write_bytes(r.content)
    return r.json()


def build(osm: dict) -> dict:
    national, state = [], []
    for el in osm.get("elements", []):
        if el.get("type") != "way" or len(el.get("geometry", [])) < 2:
            continue
        tags = el.get("tags", {})
        if tags.get("maritime") == "yes" or tags.get("natural") == "coastline":
            continue
        line = LineString([(p["lon"], p["lat"]) for p in el["geometry"]])
        (national if tags.get("admin_level") == "2" else state).append(line)
    feats = []
    for kind, lines in (("national", national), ("state", state)):
        merged = linemerge(lines)
        parts = list(merged.geoms) if isinstance(merged, MultiLineString) else [merged]
        for g in parts:
            g = g.simplify(SIMPLIFY_DEG, preserve_topology=False)
            coords = [[round(x, 5), round(y, 5)] for x, y in g.coords]
            if len(coords) >= 2:
                feats.append({"type": "Feature", "properties": {"kind": kind}, "geometry": {"type": "LineString", "coordinates": coords}})
    return {"type": "FeatureCollection", "attribution": "© OpenStreetMap contributors (ODbL 1.0)", "features": feats}


def main() -> int:
    fc = build(fetch("--refresh" in sys.argv))
    OUT.write_text(json.dumps(fc, separators=(",", ":")))
    pts = sum(len(f["geometry"]["coordinates"]) for f in fc["features"])
    kinds = {k: sum(f["properties"]["kind"] == k for f in fc["features"]) for k in ("national", "state")}
    print(f"borders: {len(fc['features'])} lines ({kinds}), {pts} points, {OUT.stat().st_size / 1e3:.0f} kB → {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
