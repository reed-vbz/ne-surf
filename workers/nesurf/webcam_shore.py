"""Place each webcam on the waterline of the open-ocean beach it films.

    cd ne-surf-claude/workers && python -m nesurf.webcam_shore

Input  data/webcams.json            each camera's `lookAt` (the waterline point it films, verified from its frames) or else its lat/lon
Output data/webcam-shore.json       {id: {lon, lat, faces, exposure, movedM}} merged into public/data/webcams.json by scripts/check-webcams.mjs

The shoreline is the one the map draws (public/data/terrain/coastal-land.geojson), so a marker sits exactly on the drawn beach.
A camera's own coordinate is often its owner's building, behind a barrier beach with a marsh or harbour on the other side, so the
nearest shoreline is not enough: every shoreline point within SEARCH_M is scored by how open its seaward view is (rays over water,
out to RAY_M), and the camera goes to the nearest point that faces open water. A verified `lookAt` is already on the beach, so it
only snaps onto the drawn line (within LOOKAT_M, any shore that faces water). `faces` is the seaward normal there, or the verified
viewing bearing when one was recorded (kept within 75 degrees of the normal so the view cone always lies over the water).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import Point, box, shape
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parents[2]
LAND = ROOT / "public/data/terrain/coastal-land.geojson"
SRC = ROOT / "data/webcams.json"
OUT = ROOT / "data/webcam-shore.json"

SEARCH_M = 1500      # how far from the given point a beach may be
LOOKAT_M = 300       # a verified lookAt: just snap it onto the drawn shoreline
STEP_M = 12          # shoreline sampling
RAY_M = 15000        # how far a seaward ray looks for land
CELL_M = 30          # land raster for ray marching
TANGENT_M = 150      # shoreline direction is measured over +-150 m
RAYS = np.radians(np.arange(-70, 71, 10))


def main() -> None:
    polys = [shape(f["geometry"]) for f in json.loads(LAND.read_text())["features"]]
    tree = STRtree(polys)
    cams = json.loads(SRC.read_text())["cams"]
    out = {}
    for c in cams:
        at = c.get("lookAt")
        r = (place(float(at["lat"]), float(at["lon"]), c.get("facesDeg"), polys, tree, search=LOOKAT_M, open_water=False) if at
             else place(float(c["lat"]), float(c["lon"]), c.get("facesDeg"), polys, tree))
        if r is None:
            print(f"{c['id']:44s} NO SHORE within {SEARCH_M} m — left where it is")
            continue
        out[c["id"]] = r
        print(f"{c['id']:44s} moved {r['movedM']:6.0f} m  faces {r['faces']:5.1f}  exposure {r['exposure']:.2f}")
    OUT.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {OUT} ({len(out)} of {len(cams)})")


def place(lat: float, lon: float, faces_hint, polys, tree, search: float = SEARCH_M, open_water: bool = True):
    kx, ky = 111320 * math.cos(math.radians(lat)), 110540.0
    to_xy = lambda lo, la: ((np.asarray(lo) - lon) * kx, (np.asarray(la) - lat) * ky)   # metres east/north of the point

    # land raster around the point (for ray marching) and the local shoreline
    half = RAY_M + search + 500
    win = box(lon - half / kx, lat - half / ky, lon + half / kx, lat + half / ky)
    local = [polys[i] for i in tree.query(win)]
    if not local:
        return None
    land = shapely.union_all([p.intersection(win) for p in local])
    shapely.prepare(land)
    n = int(2 * half / CELL_M)
    gx = (np.arange(n) + 0.5) * CELL_M - half
    X, Y = np.meshgrid(gx, gx)
    grid = shapely.contains_xy(land, lon + X / kx, lat + Y / ky)

    def is_land(x, y):
        i = np.clip(((y + half) / CELL_M).astype(int), 0, n - 1)
        j = np.clip(((x + half) / CELL_M).astype(int), 0, n - 1)
        return grid[i, j]

    near = box(lon - search / kx, lat - search / ky, lon + search / kx, lat + search / ky)
    edge = shapely.boundary(land).intersection(near)
    if edge.is_empty:
        return None
    lines = list(edge.geoms) if hasattr(edge, "geoms") else [edge]
    cand = []   # (x, y, nx, ny)
    for ln in lines:
        if ln.geom_type != "LineString" or ln.length == 0:
            continue
        xs, ys = to_xy(*np.asarray(ln.coords).T)
        seg = np.hypot(np.diff(xs), np.diff(ys))
        s = np.concatenate([[0], np.cumsum(seg)])
        if s[-1] < 3 * STEP_M:
            continue
        t = np.arange(STEP_M, s[-1] - STEP_M, STEP_M)
        px, py = np.interp(t, s, xs), np.interp(t, s, ys)
        # tangent over +-TANGENT_M of shoreline (smooths vertex noise), then the normal that points to water
        tx = np.interp(t + TANGENT_M, s, xs) - np.interp(t - TANGENT_M, s, xs)
        ty = np.interp(t + TANGENT_M, s, ys) - np.interp(t - TANGENT_M, s, ys)
        L = np.hypot(tx, ty) + 1e-9
        nx, ny = ty / L, -tx / L
        a_land = is_land(px + 45 * nx, py + 45 * ny)
        b_land = is_land(px - 45 * nx, py - 45 * ny)
        flip = a_land & ~b_land
        nx, ny = np.where(flip, -nx, nx), np.where(flip, -ny, ny)
        ok = ~(a_land & b_land) & (a_land ^ b_land | ~a_land)
        for k in np.nonzero(ok)[0]:
            cand.append((px[k], py[k], nx[k], ny[k]))
    if not cand:
        return None
    C = np.array(cand)
    d0 = np.hypot(C[:, 0], C[:, 1])
    C, d0 = C[d0 <= search], d0[d0 <= search]
    if not len(C):
        return None

    # openness: mean free distance over water along 15 rays fanned around the seaward normal
    steps = np.arange(60, RAY_M + 1, CELL_M)
    base = np.arctan2(C[:, 3], C[:, 2])                       # normal angle (maths convention)
    ang = base[:, None] + RAYS[None, :]                       # (n, rays)
    rx = C[:, 0, None, None] + np.cos(ang)[:, :, None] * steps[None, None, :]
    ry = C[:, 1, None, None] + np.sin(ang)[:, :, None] * steps[None, None, :]
    hit = is_land(rx, ry)
    first = np.where(hit.any(axis=2), hit.argmax(axis=2), len(steps))
    free = np.where(first < len(steps), steps[np.minimum(first, len(steps) - 1)], RAY_M)
    exposure = free.mean(axis=1) / RAY_M

    good = exposure >= (max(0.25, 0.6 * exposure.max()) if open_water else 0.05)
    k = np.argmin(np.where(good, d0, np.inf))
    x, y, nx, ny = C[k]
    normal = (math.degrees(math.atan2(nx, ny)) + 360) % 360   # compass bearing of the seaward normal
    faces = normal
    if faces_hint is not None:
        diff = ((float(faces_hint) - normal + 540) % 360) - 180
        faces = (normal + max(-75, min(75, diff))) % 360
    return {"lon": round(lon + x / kx, 6), "lat": round(lat + y / ky, 6), "faces": round(faces, 1),
            "exposure": round(float(exposure[k]), 2), "movedM": round(float(d0[k]))}


if __name__ == "__main__":
    main()
