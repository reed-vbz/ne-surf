"""Smooth the staircase out of the land outline where it was traced from the 90 m relief grid.

Outside the OpenStreetMap shoreline, public/data/terrain/coastal-land.geojson follows the CRM 3 arc-second grid (see
workers/.scratch/rebuild_coastal_land.py): its corners sit on that grid, so a straight beach is a 90 m staircase. At beach
zoom that reads as jagged land, and the surf zone drawn along it (components/map/surfZone.ts) traces the stairs.

Each run of on-grid vertices (a vertex and both neighbours on the grid) is smoothed with a [1, 2, 1] / 4 kernel, twice:
stair corners pull in to the line through the step midpoints. Off-grid vertices (OSM) and the joins between the two stay
exactly where they are, and so does every vertex two pieces of land share (they meet on straight seams, which must not
open); rings under MIN_EXTENT_M across are left alone (tiny islets would shrink). A smoothed polygon is made valid
(buffer 0); every other feature is written back exactly as it was. The mask LODs are rebuilt from the result.

    python3 workers/smooth_coastal_land.py          # backs up the source to workers/.scratch/coastal-land.pre-smooth.geojson once
"""
import json
import math
import shutil
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon, mapping, shape

import build_mask_lods

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "public" / "data" / "terrain" / "coastal-land.geojson"
BACKUP = ROOT / "workers" / ".scratch" / "coastal-land.pre-smooth.geojson"
GRID = 2400               # the 3 arc-second grid (1/1200 degree): its cell centres and the cell edges between them
MIN_EXTENT_M = 300


def on_grid(v: np.ndarray) -> np.ndarray:
    return np.all(np.abs(v * GRID - np.round(v * GRID)) < 0.02, axis=1)


def key(q) -> tuple:
    return (round(q[0], 7), round(q[1], 7))


def smooth_ring(coords: list, shared: set) -> list:
    p = np.asarray(coords[:-1] if coords[0] == coords[-1] else coords, float)
    n = len(p)
    if n < 8:
        return coords
    lat = p[:, 1].mean()
    ext = math.hypot((p[:, 0].max() - p[:, 0].min()) * 111320 * math.cos(math.radians(lat)), (p[:, 1].max() - p[:, 1].min()) * 110540)
    if ext < MIN_EXTENT_M:
        return coords
    g = on_grid(p)
    pinned = np.array([key(q) in shared for q in p])   # a vertex another piece of land also has (a seam): never moves
    inner = g & np.roll(g, 1) & np.roll(g, -1) & ~pinned   # a stair vertex: it and both neighbours on the grid
    if not inner.any():
        return coords
    for _ in range(2):
        q = (np.roll(p, 1, axis=0) + 2 * p + np.roll(p, -1, axis=0)) / 4
        p = np.where(inner[:, None], q, p)
    out = p.tolist()
    return out + [out[0]]


def main() -> None:
    if not BACKUP.exists():
        BACKUP.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(SRC, BACKUP)
    fc = json.loads(BACKUP.read_text())   # always smooth the original, never a smoothed copy
    # vertices two pieces of land share (they meet along straight seams): pinned, so both sides of a seam stay identical
    seen, shared = set(), set()
    for f in fc["features"]:
        geom = shape(f["geometry"])
        for poly in ([geom] if geom.geom_type == "Polygon" else list(geom.geoms)):
            for ring in [poly.exterior, *poly.interiors]:
                for q in {key(q) for q in ring.coords}:
                    (shared if q in seen else seen).add(q)
    feats, touched = [], 0
    for f in fc["features"]:
        geom = shape(f["geometry"])
        polys = [geom] if geom.geom_type == "Polygon" else list(geom.geoms)
        parts, changed = [], False
        for poly in polys:
            ring0 = list(map(list, poly.exterior.coords)); ext = smooth_ring(ring0, shared)
            holes0 = [list(map(list, h.coords)) for h in poly.interiors]; holes = [smooth_ring(h, shared) for h in holes0]
            if ext == ring0 and holes == holes0:
                parts.append(poly); continue          # untouched (OSM, islets): kept exactly as it was
            changed = True; touched += 1
            q = Polygon(ext, holes).buffer(0)          # valid again; no simplification (it would move seam ends)
            parts += [q] if q.geom_type == "Polygon" else [x for x in getattr(q, "geoms", []) if x.geom_type == "Polygon"]
        if not changed:
            feats.append(f); continue                 # the feature exactly as it was, coordinates untouched
        parts = [x for x in parts if not x.is_empty and x.area > 0]
        if not parts:
            continue
        out = parts[0] if len(parts) == 1 else shape({"type": "MultiPolygon", "coordinates": [mapping(x)["coordinates"] for x in parts]})
        feats.append({"type": "Feature", "properties": f.get("properties") or {}, "geometry": {"type": mapping(out)["type"], "coordinates": mapping(out)["coordinates"]}})
    SRC.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, separators=(",", ":")))
    print(f"{SRC.relative_to(ROOT)}: {len(feats)} features, {touched} outlines smoothed, {SRC.stat().st_size / 1e6:.2f} MB")
    for name, tol in build_mask_lods.LODS.items():
        build_mask_lods.build(SRC, name, tol)


if __name__ == "__main__":
    main()
