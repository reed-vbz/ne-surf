"""Assemble the per-lake measured-depth grids into map tiles.

Input: ONLY the Sources stage's intermediates in workers/.scratch/lake-depth/intermediate/<slug>.npz + .json
(depth_m in metres below each survey's own reference, NaN = no measurement, 1/1200-degree EPSG:4326 cells whose
centres are exact multiples of 1/1200 degree). No depth value is created, estimated or smoothed here. A tile pixel
is either a value read from one survey grid or transparent.

The one other input is the OSM lake polygon each Sources agent already cached (src/osm_<slug>.json, same element
id as its json). It gives the lake-cell mask, which is the denominator of the 50 % coverage rule at z <= 9
("NaN outside the lake" and "NaN inside the lake, not surveyed" look the same in the npz). No depth comes from it.

Output: public/data/lake-depth/{z}/{x}/{y}.png for z = 6..12 plus public/data/lake-depth/index.json
  * standard XYZ Web-Mercator tiles, 256 x 256, same scheme and pixel alignment as the AWS terrarium tiles
    (tile (x, y) pixel (i, j) is global pixel (256 x + i, 256 y + j); y grows southward from 85.0511 N)
  * RGBA PNG: dm = round(depth_m * 10) clamped 0..65535, R = dm >> 8, G = dm & 255,
    B = source index into index.json "sources", A = 255 where measured, 0 elsewhere (then R = G = B = 0)
  * z >= 10: coverage = the nearest 1/1200-degree cell to the pixel centre is measured (a pixel is never filled from a
    neighbour); value = bilinear between the surrounding measured cells of the same survey (renormalised), and for a
    stepped survey put back on its band (nearest band floor), so band edges run between cells instead of as 3-pixel
    staircases (the 1/1200-degree grid is ~65-90 m, z12 pixels ~28 m). Previously (lakes tried in source-priority order; measured
    cells of different lakes never coincide, which the build asserts)
  * z <= 9: the pixel footprint covers many cells. For each lake, take the cells whose centres fall inside the
    footprint; that lake qualifies if at least 50 % of its lake cells there are measured. The pixel takes the
    qualifying lake with the most measured cells (ties -> source priority) and shows the LOWER median of those
    measured cells, so the value is always one real cell value (stepped sources stay on their band floors).
    Values from two lakes (different datums) are never mixed in a pixel.
  * only tiles with at least one measured pixel are written

Source priority (= B index order): survey method (multibeam, gridded soundings, chart soundings, digitized
contours, pre-flood survey contours, map-traced points), then more measured cells first, then slug.

Run from workers/:
  /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.assemble            # build + self-check
  /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.lake_depth.assemble --check     # self-check only
"""
from __future__ import annotations

import json
import math
import random
import re
import shutil
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image
from shapely.geometry import LineString, MultiPolygon, Polygon, mapping
from shapely.ops import linemerge, polygonize, unary_union

ROOT = Path(__file__).resolve().parents[3]
SCRATCH = ROOT / "workers" / ".scratch" / "lake-depth"
INTER = SCRATCH / "intermediate"
SRC = SCRATCH / "src"
OUT = ROOT / "public" / "data" / "lake-depth"

ZMIN, ZMAX = 6, 12
MEDIAN_MAX_Z = 9              # z <= 9: footprint median; z >= 10: smoothed value where the nearest cell is measured
TILE = 256
CELLS_PER_DEG = 1200          # all intermediates are on the 1/1200-degree lattice (asserted)
RES = 1.0 / CELLS_PER_DEG
LON_OFFSET_CELLS = 180 * CELLS_PER_DEG    # 216000: cell index of lon = -180
DEG360_CELLS = 360 * CELLS_PER_DEG        # 432000

METHOD_RANK = {
    "multibeam": 0,
    "gridded soundings": 1,
    "chart soundings": 2,
    "digitized contours": 3,
    "pre-flood survey contours": 4,
    "map-traced points": 5,
}
REQUIRED = ["lake", "slug", "method", "stepped_interval_m", "reference", "year", "agency", "credit", "licence",
            "source_url", "max_depth_m", "published_max_depth_m", "coverage"]


# ---------------------------------------------------------------- lakes

@dataclass
class Lake:
    slug: str
    meta: dict
    depth: np.ndarray            # float32 (ny, nx), NaN = not measured
    lake: np.ndarray             # bool (ny, nx), cell centre inside the OSM lake polygon (islands excluded)
    gi0: int                     # global column index of cell [.., 0]  (lon = gi / 1200)
    gj0: int                     # global row index of cell [0, ..]     (lat = gj / 1200), rows run south
    i: int = -1                  # source index (B channel)
    notes: dict = field(default_factory=dict)

    @property
    def ny(self) -> int:
        return self.depth.shape[0]

    @property
    def nx(self) -> int:
        return self.depth.shape[1]

    def measured_bbox_cells(self) -> tuple[int, int, int, int]:
        """(gi_min, gi_max, gj_min, gj_max) of measured cells."""
        r, c = np.nonzero(np.isfinite(self.depth))
        return self.gi0 + int(c.min()), self.gi0 + int(c.max()), self.gj0 - int(r.max()), self.gj0 - int(r.min())


def _rings(lines: list[LineString]) -> list[Polygon]:
    return list(polygonize(linemerge(lines))) if lines else []


def osm_geometry(slug: str, meta: dict):
    """The exact OSM element the Sources agent used (by id), as a shapely (Multi)Polygon with islands removed."""
    if meta.get("osm_element"):
        etype, eid = meta["osm_element"].split("/")
        eid = int(eid)
    elif meta.get("osm_relation"):
        etype, eid = "relation", int(meta["osm_relation"])
    elif meta.get("osm_way"):
        etype, eid = "way", int(meta["osm_way"])
    else:
        raise RuntimeError(f"{slug}: no OSM element id in its json")
    osm = json.loads((SRC / f"osm_{slug}.json").read_text())
    for el in osm.get("elements", []):
        if el["type"] != etype or el["id"] != eid:
            continue
        if etype == "way":
            return Polygon([(p["lon"], p["lat"]) for p in el["geometry"]]), f"way/{eid}"
        outer, inner = [], []
        for m in el.get("members", []):
            if m.get("type") != "way" or "geometry" not in m:
                continue
            ls = LineString([(p["lon"], p["lat"]) for p in m["geometry"]])
            (inner if m.get("role") == "inner" else outer).append(ls)
        op, ip = _rings(outer), _rings(inner)
        if not op:
            raise RuntimeError(f"{slug}: relation {eid} has no closed outer ring")
        geom = unary_union(op)
        if ip:
            geom = geom.difference(unary_union(ip))
        return geom, f"relation/{eid}"
    raise RuntimeError(f"{slug}: {etype}/{eid} not in src/osm_{slug}.json")


def polygon_mask(geom, lon0: float, lat0: float, nx: int, ny: int) -> np.ndarray:
    """True where the cell centre is inside the polygon (same rule as the Sources modules)."""
    from rasterio import features
    from rasterio.transform import from_origin
    tr = from_origin(lon0 - RES / 2, lat0 + RES / 2, RES, RES)
    geoms = [g for g in (geom.geoms if isinstance(geom, MultiPolygon) else [geom]) if not g.is_empty]
    m = features.rasterize([(mapping(g), 1) for g in geoms], out_shape=(ny, nx), transform=tr,
                           fill=0, all_touched=False, dtype="uint8")
    return m.astype(bool)


def recorded_lake_cells(meta: dict) -> int | None:
    for path in (("n_input_detail", "lake_cells"), ("n_input_detail", "lake_cells_1200"),
                 ("stats", "cells_in_polygon"), ("cells", "lake_polygon")):
        d = meta
        for k in path:
            d = d.get(k) if isinstance(d, dict) else None
        if isinstance(d, (int, float)):
            return int(d)
    return None


def published_url(meta: dict) -> str | None:
    if meta.get("published_max_depth_url"):
        return meta["published_max_depth_url"]
    pm = meta.get("published_max_depth")
    if isinstance(pm, dict) and pm.get("citation"):
        return pm["citation"]
    cit = meta.get("published_max_depth_citation")
    if isinstance(cit, str):
        m = re.search(r"https?://\S+", cit)
        if m:
            return m.group(0).rstrip(".,;)")
    return None


def load_lakes() -> list[Lake]:
    lakes = []
    for jf in sorted(INTER.glob("*.json")):
        meta = json.loads(jf.read_text())
        slug = meta["slug"]
        if slug != jf.stem:
            raise RuntimeError(f"{jf.name}: slug {slug!r} does not match the file name")
        missing = [k for k in REQUIRED if k not in meta]
        if missing:
            raise RuntimeError(f"{slug}: json lacks {missing}")
        z = np.load(jf.with_suffix(".npz"))
        depth = np.asarray(z["depth_m"], dtype=np.float32)
        lon0, lat0, dlon, dlat = (float(z[k]) for k in ("lon0", "lat0", "dlon", "dlat"))
        if depth.ndim != 2:
            raise RuntimeError(f"{slug}: depth_m is not 2-D")
        if abs(dlon * CELLS_PER_DEG - 1) > 1e-9 or abs(dlat * CELLS_PER_DEG - 1) > 1e-9:
            raise RuntimeError(f"{slug}: grid spacing is not 1/1200 degree ({dlon}, {dlat})")
        a, b = lon0 * CELLS_PER_DEG, lat0 * CELLS_PER_DEG
        if abs(a - round(a)) > 1e-6 or abs(b - round(b)) > 1e-6:
            raise RuntimeError(f"{slug}: cell centres are not on the 1/1200-degree lattice")
        fin = np.isfinite(depth)
        if not fin.any():
            raise RuntimeError(f"{slug}: no measured cell")
        if float(depth[fin].min()) < 0:
            raise RuntimeError(f"{slug}: negative depth")
        if abs(float(depth[fin].max()) - float(meta["max_depth_m"])) > 0.01:
            raise RuntimeError(f"{slug}: json max_depth_m {meta['max_depth_m']} != grid max {depth[fin].max()}")
        geom, element = osm_geometry(slug, meta)
        # Some intermediates are cropped to their measured cells; the lake mask must cover the whole polygon so
        # unsurveyed lake cells beyond the crop still count in the 50 % rule. Work on the union of both extents.
        gi0, gj0 = int(round(a)), int(round(b))
        w, s, e, n = geom.bounds
        pi0, pi1 = math.floor(w * CELLS_PER_DEG) - 1, math.ceil(e * CELLS_PER_DEG) + 1
        pj0, pj1 = math.floor(s * CELLS_PER_DEG) - 1, math.ceil(n * CELLS_PER_DEG) + 1
        clip = re.fullmatch(r"\s*lon\s*>=\s*(-?[\d.]+)\s*", str(meta.get("map_clip", "")))
        if clip:                        # the source's own map-extent clip (Lake Ontario: lon >= -78.05)
            pi0 = max(pi0, round(float(clip.group(1)) * CELLS_PER_DEG))
        ei0, ei1 = min(gi0, pi0), max(gi0 + depth.shape[1] - 1, pi1)
        ej1, ej0 = max(gj0, pj1), min(gj0 - depth.shape[0] + 1, pj0)
        nx, ny = ei1 - ei0 + 1, ej1 - ej0 + 1
        full = np.full((ny, nx), np.nan, dtype=np.float32)
        r0, c0 = ej1 - gj0, gi0 - ei0
        full[r0:r0 + depth.shape[0], c0:c0 + depth.shape[1]] = depth
        mask = polygon_mask(geom, ei0 / CELLS_PER_DEG, ej1 / CELLS_PER_DEG, nx, ny)
        if clip:
            mask[:, : max(0, pi0 - ei0)] = False
        ffin = np.isfinite(full)
        outside = ffin & ~mask
        notes = {"osm_element": element, "lake_cells_rebuilt": int(mask.sum()),
                 "lake_cells_recorded": recorded_lake_cells(meta),
                 "measured_cells": int(ffin.sum()), "measured_outside_rebuilt_mask": int(outside.sum()),
                 "lake_cells_outside_saved_grid": int(mask.sum() - mask[r0:r0 + depth.shape[0],
                                                                        c0:c0 + depth.shape[1]].sum())}
        if outside.any():               # never drop a measured cell; widen the mask to hold it
            mask |= ffin
        lakes.append(Lake(slug=slug, meta=meta, depth=full, lake=mask, gi0=ei0, gj0=ej1, notes=notes))
    if not lakes:
        raise RuntimeError(f"no intermediates in {INTER}")
    lakes.sort(key=lambda L: (METHOD_RANK.get(L.meta["method"], 99), -L.notes["measured_cells"], L.slug))
    if len(lakes) > 255:
        raise RuntimeError("more than 255 sources; B channel cannot index them")
    for i, L in enumerate(lakes):
        L.i = i
    _assert_no_measured_overlap(lakes)
    return lakes


def _assert_no_measured_overlap(lakes: list[Lake]) -> None:
    keys = []
    for L in lakes:
        r, c = np.nonzero(np.isfinite(L.depth))
        keys.append((L.gj0 - r).astype(np.int64) * 10_000_000 + (L.gi0 + c + LON_OFFSET_CELLS))
    allk = np.concatenate(keys)
    if np.unique(allk).size != allk.size:
        raise RuntimeError("measured cells of two lakes coincide; the build expects none")


# ---------------------------------------------------------------- Web-Mercator pixel math

def world_px(z: int) -> int:
    return TILE << z


def cell_col_to_px(gi: np.ndarray, z: int) -> np.ndarray:
    """Global pixel column containing the cell centre lon = gi/1200 (exact integer arithmetic, half-open [W, E))."""
    return ((gi.astype(np.int64) + LON_OFFSET_CELLS) << (8 + z)) // DEG360_CELLS


def lat_to_py(lat: np.ndarray, z: int) -> np.ndarray:
    s = np.sin(np.radians(lat))
    return (0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * world_px(z)


def py_to_lat(py: np.ndarray, z: int) -> np.ndarray:
    return np.degrees(np.arctan(np.sinh(math.pi * (1 - 2 * np.asarray(py, dtype=np.float64) / world_px(z)))))


def px_centre_to_gi(px: np.ndarray, z: int) -> np.ndarray:
    """Nearest cell column to the centre of global pixel column px (exact: no ties exist for z >= 0)."""
    px = px.astype(np.int64)
    # (lon + 180) * 1200 + 0.5 = ((2 px + 1) * 216000 + 2^(7+z)) / 2^(8+z)
    num = (2 * px + 1) * (DEG360_CELLS // 2) + (1 << (7 + z))
    return num // (1 << (8 + z)) - LON_OFFSET_CELLS


def py_centre_to_gj(py: np.ndarray, z: int) -> np.ndarray:
    return np.rint(py_to_lat(py.astype(np.float64) + 0.5, z) * CELLS_PER_DEG).astype(np.int64)


# ---------------------------------------------------------------- encoding

def encode(depth: np.ndarray, src: np.ndarray) -> np.ndarray:
    """(256, 256) depth (NaN = none) + source index -> RGBA uint8."""
    rgba = np.zeros(depth.shape + (4,), dtype=np.uint8)
    m = np.isfinite(depth)
    dm = np.clip(np.rint(depth[m].astype(np.float64) * 10), 0, 65535).astype(np.uint16)
    rgba[..., 0][m] = (dm >> 8).astype(np.uint8)
    rgba[..., 1][m] = (dm & 255).astype(np.uint8)
    rgba[..., 2][m] = src[m].astype(np.uint8)
    rgba[..., 3][m] = 255
    return rgba


def write_png(z: int, x: int, y: int, rgba: np.ndarray) -> int:
    p = OUT / str(z) / str(x) / f"{y}.png"
    p.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(rgba, "RGBA").save(p, format="PNG", optimize=True)
    return p.stat().st_size


# ---------------------------------------------------------------- z <= 9: footprint median

def aggregate_lake(L: Lake, z: int):
    """Per global pixel touched by this lake's cells: (pid, lake cells, measured cells, lower median depth)."""
    W = world_px(z)
    rows, cols = np.nonzero(L.lake)
    pxc = cell_col_to_px(L.gi0 + np.arange(L.nx, dtype=np.int64), z)
    pyr = np.floor(lat_to_py((L.gj0 - np.arange(L.ny, dtype=np.float64)) / CELLS_PER_DEG, z)).astype(np.int64)
    pid = pyr[rows] * W + pxc[cols]
    d = L.depth[rows, cols]
    meas = np.isfinite(d)
    upid, inv, n_lake = np.unique(pid, return_inverse=True, return_counts=True)
    n_meas = np.bincount(inv[meas], minlength=upid.size)
    med = np.full(upid.size, np.nan, dtype=np.float64)
    g, v = inv[meas], d[meas].astype(np.float64)
    order = np.lexsort((v, g))
    g, v = g[order], v[order]
    starts = np.searchsorted(g, np.arange(upid.size))
    has = n_meas > 0
    med[has] = v[starts[has] + (n_meas[has] - 1) // 2]            # lower median = a real cell value
    return upid, n_lake, n_meas, med


def build_low_zoom(lakes: list[Lake], z: int) -> dict[tuple[int, int], np.ndarray]:
    W = world_px(z)
    recs = []
    for L in lakes:
        upid, n_lake, n_meas, med = aggregate_lake(L, z)
        ok = (n_meas >= 1) & (2 * n_meas >= n_lake)
        recs.append((upid[ok], n_meas[ok], np.full(int(ok.sum()), L.i, dtype=np.int64), med[ok]))
    pid = np.concatenate([r[0] for r in recs])
    nm = np.concatenate([r[1] for r in recs])
    si = np.concatenate([r[2] for r in recs])
    md = np.concatenate([r[3] for r in recs])
    order = np.lexsort((si, -nm, pid))                              # per pixel: most measured, then priority
    pid, nm, si, md = pid[order], nm[order], si[order], md[order]
    first = np.ones(pid.size, dtype=bool)
    first[1:] = pid[1:] != pid[:-1]
    pid, si, md = pid[first], si[first], md[first]
    px, py = pid % W, pid // W
    tx, ty = px >> 8, py >> 8
    tiles: dict[tuple[int, int], np.ndarray] = {}
    tkey = tx * (1 << 30) + ty
    for k in np.unique(tkey):
        sel = tkey == k
        x, y = int(k >> 30), int(k & ((1 << 30) - 1))
        depth = np.full((TILE, TILE), np.nan, dtype=np.float64)
        src = np.zeros((TILE, TILE), dtype=np.int64)
        jj, ii = py[sel] - y * TILE, px[sel] - x * TILE
        depth[jj, ii] = md[sel]
        src[jj, ii] = si[sel]
        tiles[(x, y)] = encode(depth, src)
    return tiles


# ---------------------------------------------------------------- z >= 10: nearest cell at the pixel centre

def candidate_tiles(lakes: list[Lake], z: int) -> dict[tuple[int, int], list[Lake]]:
    cand: dict[tuple[int, int], list[Lake]] = {}
    for L in lakes:
        gi_min, gi_max, gj_min, gj_max = L.measured_bbox_cells()
        w, e = (gi_min - 0.5) * RES, (gi_max + 0.5) * RES
        s, n = (gj_min - 0.5) * RES, (gj_max + 0.5) * RES
        x0 = int(math.floor((w + 180) / 360 * world_px(z))) // TILE
        x1 = int(math.floor((e + 180) / 360 * world_px(z))) // TILE
        y0 = int(math.floor(float(lat_to_py(np.array(n), z)))) // TILE
        y1 = int(math.floor(float(lat_to_py(np.array(s), z)))) // TILE
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                cand.setdefault((x, y), []).append(L)
    return cand


def _band(v: np.ndarray, st: float | None) -> np.ndarray:
    return np.floor((v + st / 2) / st) * st if st else v


def render_smooth(z: int, x: int, y: int, lakes: list[Lake]) -> np.ndarray | None:
    """Coverage exactly as render_nearest; value interpolated between measured cells of the same lake (see module doc)."""
    cols, rows = x * TILE + np.arange(TILE, dtype=np.int64), y * TILE + np.arange(TILE, dtype=np.int64)
    gi_n, gj_n = px_centre_to_gi(cols, z), py_centre_to_gj(rows, z)          # nearest cell (the coverage gate)
    lon = (cols + 0.5) / world_px(z) * 360.0 - 180.0
    lat = py_to_lat(rows.astype(np.float64) + 0.5, z)
    depth = np.full((TILE, TILE), np.nan, dtype=np.float64)
    src = np.zeros((TILE, TILE), dtype=np.int64)
    for L in sorted(lakes, key=lambda L: L.i):                               # source priority
        C, R = np.meshgrid(gi_n - L.gi0, L.gj0 - gj_n)
        okn = (C >= 0) & (C < L.nx) & (R >= 0) & (R < L.ny)
        near = np.full((TILE, TILE), np.nan)
        near[okn] = L.depth[R[okn], C[okn]]
        put = np.isfinite(near) & np.isnan(depth)
        if not put.any():
            continue
        FI, FJ = np.meshgrid(lon * CELLS_PER_DEG - L.gi0, L.gj0 - lat * CELLS_PER_DEG)
        i0, j0 = np.floor(FI).astype(np.int64), np.floor(FJ).astype(np.int64)
        tx, ty = FI - i0, FJ - j0
        acc, ws = np.zeros((TILE, TILE)), np.zeros((TILE, TILE))
        for di, dj, w in ((0, 0, (1 - tx) * (1 - ty)), (1, 0, tx * (1 - ty)), (0, 1, (1 - tx) * ty), (1, 1, tx * ty)):
            ci, rj = i0 + di, j0 + dj
            ok = (ci >= 0) & (ci < L.nx) & (rj >= 0) & (rj < L.ny)
            v = np.full((TILE, TILE), np.nan)
            v[ok] = L.depth[rj[ok], ci[ok]]
            m = np.isfinite(v)
            acc[m] += w[m] * v[m]
            ws[m] += w[m]
        val = np.where(ws > 1e-12, acc / np.where(ws > 1e-12, ws, 1), near)
        val = _band(val, L.meta.get("stepped_interval_m"))
        depth[put] = val[put]
        src[put] = L.i
    if not np.isfinite(depth).any():
        return None
    return encode(depth, src)


def render_nearest(z: int, x: int, y: int, lakes: list[Lake]) -> np.ndarray | None:
    gi = px_centre_to_gi(x * TILE + np.arange(TILE, dtype=np.int64), z)      # per pixel column
    gj = py_centre_to_gj(y * TILE + np.arange(TILE, dtype=np.int64), z)      # per pixel row
    depth = np.full((TILE, TILE), np.nan, dtype=np.float64)
    src = np.zeros((TILE, TILE), dtype=np.int64)
    for L in sorted(lakes, key=lambda L: L.i):                               # source priority
        c, r = gi - L.gi0, L.gj0 - gj
        okc = np.nonzero((c >= 0) & (c < L.nx))[0]
        okr = np.nonzero((r >= 0) & (r < L.ny))[0]
        if okc.size == 0 or okr.size == 0:
            continue
        sub = L.depth[np.ix_(r[okr], c[okc])].astype(np.float64)
        cur = depth[np.ix_(okr, okc)]
        put = np.isnan(cur) & np.isfinite(sub)
        if not put.any():
            continue
        cur[put] = sub[put]
        depth[np.ix_(okr, okc)] = cur
        s = src[np.ix_(okr, okc)]
        s[put] = L.i
        src[np.ix_(okr, okc)] = s
    if not np.isfinite(depth).any():
        return None
    return encode(depth, src)


# ---------------------------------------------------------------- index

def source_entry(L: Lake) -> dict:
    m = L.meta
    gi_min, gi_max, gj_min, gj_max = L.measured_bbox_cells()
    e = {"i": L.i}
    for k in REQUIRED:
        e[k] = m[k]
    e["published_max_depth_url"] = published_url(m)
    if m.get("credit_note"):
        e["credit_note"] = m["credit_note"]
    if m.get("licence_url"):
        e["licence_url"] = m["licence_url"]
    if m.get("licence_flag"):
        e["licence_flag"] = True
    e["osm"] = L.notes["osm_element"]
    iv = m["stepped_interval_m"]
    e["value_semantics"] = (f"band floor: the surveyed depth lies in [v, v + {iv} m)" if iv else
                            "survey depth of the 1/1200-degree cell")
    e["bbox"] = [round((gi_min - 0.5) * RES, 6), round((gj_min - 0.5) * RES, 6),
                 round((gi_max + 0.5) * RES, 6), round((gj_max + 0.5) * RES, 6)]
    return e


# ---------------------------------------------------------------- build

def clear_output() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for z in range(ZMIN, ZMAX + 1):
        d = OUT / str(z)
        if d.is_dir():
            shutil.rmtree(d)
    idx = OUT / "index.json"
    if idx.exists():
        idx.unlink()


def build() -> dict:
    t0 = time.time()
    lakes = load_lakes()
    print(f"{len(lakes)} lakes loaded ({time.time() - t0:.1f}s)")
    for L in lakes:
        n = L.notes
        flag = "" if n["lake_cells_recorded"] in (None, n["lake_cells_rebuilt"]) else "  <-- differs from json"
        print(f"  [{L.i:2d}] {L.slug:26s} {L.meta['method']:26s} measured {n['measured_cells']:>9,}  lake cells "
              f"{n['lake_cells_rebuilt']:>9,} (json {n['lake_cells_recorded']}, "
              f"{n['lake_cells_outside_saved_grid']} beyond the saved grid){flag}"
              + (f"  measured outside mask {n['measured_outside_rebuilt_mask']}" if n['measured_outside_rebuilt_mask'] else ""))
    clear_output()
    tiles: list[tuple[int, int, int]] = []
    stats = {}
    for z in range(ZMIN, ZMAX + 1):
        tz = time.time()
        nbytes = 0
        ntile = 0
        if z <= MEDIAN_MAX_Z:
            for (x, y), rgba in build_low_zoom(lakes, z).items():
                nbytes += write_png(z, x, y, rgba)
                tiles.append((z, x, y))
                ntile += 1
        else:
            for (x, y), ls in sorted(candidate_tiles(lakes, z).items()):
                rgba = render_smooth(z, x, y, ls)
                if rgba is None:
                    continue
                nbytes += write_png(z, x, y, rgba)
                tiles.append((z, x, y))
                ntile += 1
        stats[z] = {"tiles": ntile, "bytes": nbytes}
        print(f"z{z}: {ntile} tiles, {nbytes / 1e6:.2f} MB ({time.time() - tz:.1f}s)")
    tiles.sort()
    index = {
        "version": 1,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "zooms": [ZMIN, ZMAX],
        "tile_size": TILE,
        "encoding": "dm = R*256+G (decimetres below survey reference); B = source index; A = 255 measured",
        "sampling": {
            f"z{MEDIAN_MAX_Z + 1}-{ZMAX}": "measured where the nearest 1/1200-degree survey cell to the pixel centre is measured; value bilinear between that survey's measured cells, stepped surveys returned to their nearest band floor",
            f"z{ZMIN}-{MEDIAN_MAX_Z}": ("lower median of one lake's measured cells whose centres fall in the pixel "
                                        "footprint; drawn only when >= 50% of that lake's cells in the footprint "
                                        "are measured; a pixel never mixes lakes"),
        },
        "attribution": {
            "lake_outlines": ("Lake outlines: © OpenStreetMap contributors, ODbL 1.0 "
                              "(https://www.openstreetmap.org/copyright). Every grid is clipped to its lake's "
                              "OpenStreetMap polygon (element id in sources[].osm); islands are its inner rings."),
            "depths": "each source's 'credit' below; CHS NONNA sources require their notice in a prominent location",
        },
        "tiles": [f"{z}/{x}/{y}" for z, x, y in tiles],
        "sources": [source_entry(L) for L in lakes],
    }
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, allow_nan=False, indent=1))
    print(f"index.json: {len(tiles)} tiles, {len(lakes)} sources ({time.time() - t0:.1f}s total)")
    return stats


# ---------------------------------------------------------------- self-check (reads the written PNGs back)

def _grids() -> dict[int, dict]:
    idx = json.loads((OUT / "index.json").read_text())
    out = {}
    for s in idx["sources"]:
        z = np.load(INTER / f"{s['slug']}.npz")
        out[s["i"]] = {"slug": s["slug"], "d": np.asarray(z["depth_m"], dtype=np.float64), "st": s.get("stepped_interval_m"),
                       "lon0": float(z["lon0"]), "lat0": float(z["lat0"]),
                       "dlon": float(z["dlon"]), "dlat": float(z["dlat"])}
    return out


def _cell_value(g: dict, lon: float, lat: float) -> float:
    """Value of the grid cell whose area contains (lon, lat) = nearest cell centre; NaN outside the grid."""
    c = math.floor((lon - (g["lon0"] - g["dlon"] / 2)) / g["dlon"])
    r = math.floor(((g["lat0"] + g["dlat"] / 2) - lat) / g["dlat"])
    ny, nx = g["d"].shape
    if 0 <= r < ny and 0 <= c < nx:
        return float(g["d"][r, c])
    return float("nan")


def _smooth_value(g: dict, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Independent float re-derivation of render_smooth's value at (lon, lat) points (NaN where the containing cell is not measured)."""
    ny, nx = g["d"].shape
    fi, fj = (lon - g["lon0"]) / g["dlon"], (g["lat0"] - lat) / g["dlat"]      # cell centres at integers
    cn, rn = np.floor(fi + 0.5).astype(np.int64), np.floor(fj + 0.5).astype(np.int64)
    ok = (cn >= 0) & (cn < nx) & (rn >= 0) & (rn < ny)
    near = np.full(lon.shape, np.nan)
    near[ok] = g["d"][rn[ok], cn[ok]]
    i0, j0 = np.floor(fi).astype(np.int64), np.floor(fj).astype(np.int64)
    tx, ty = fi - i0, fj - j0
    acc, ws = np.zeros(lon.shape), np.zeros(lon.shape)
    for di, dj, w in ((0, 0, (1 - tx) * (1 - ty)), (1, 0, tx * (1 - ty)), (0, 1, (1 - tx) * ty), (1, 1, tx * ty)):
        ci, rj = i0 + di, j0 + dj
        okk = (ci >= 0) & (ci < nx) & (rj >= 0) & (rj < ny)
        v = np.full(lon.shape, np.nan)
        v[okk] = g["d"][rj[okk], ci[okk]]
        m = np.isfinite(v)
        acc[m] += w[m] * v[m]
        ws[m] += w[m]
    val = np.where(ws > 1e-12, acc / np.where(ws > 1e-12, ws, 1), near)
    if g["st"]:
        val = np.floor((val + g["st"] / 2) / g["st"]) * g["st"]
    return np.where(np.isfinite(near), val, np.nan)


def _px_lonlat(z: int, X: float, Y: float) -> tuple[float, float]:
    n = 2.0 ** z * TILE
    lon = X / n * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * Y / n))))
    return lon, lat


def _decode(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    a = np.asarray(Image.open(path).convert("RGBA"))
    dm = a[..., 0].astype(np.int64) * 256 + a[..., 1]
    return dm / 10.0, a[..., 2].astype(np.int64), a[..., 3] == 255


def self_check(n_samples: int = 20, seed: int = 20260929) -> dict:
    idx = json.loads((OUT / "index.json").read_text())
    grids = _grids()
    tiles = [tuple(int(v) for v in t.split("/")) for t in idx["tiles"]]
    rng = random.Random(seed)
    per_zoom = {z: {"tiles": 0, "bytes": 0, "measured_px": 0} for z in range(ZMIN, ZMAX + 1)}
    measured_where: list[tuple[int, int, int, int]] = []     # (z, x, y, n_measured) for sampling
    sweep = {"pixels": 0, "max_abs_err_m": 0.0, "wrong_source_or_nan": 0, "missed_measured_cells": 0}
    for z, x, y in tiles:
        p = OUT / str(z) / str(x) / f"{y}.png"
        per_zoom[z]["tiles"] += 1
        per_zoom[z]["bytes"] += p.stat().st_size
        dep, src, msk = _decode(p)
        nm = int(msk.sum())
        if nm == 0:
            raise RuntimeError(f"tile {z}/{x}/{y} has no measured pixel")
        per_zoom[z]["measured_px"] += nm
        measured_where.append((z, x, y, nm))
        if z <= MEDIAN_MAX_Z:
            continue
        # full sweep at z >= 10: every pixel against the intermediates, independently of the builder's lattice math
        lons = [_px_lonlat(z, x * TILE + i + 0.5, 0)[0] for i in range(TILE)]
        lats = [_px_lonlat(z, 0, y * TILE + j + 0.5)[1] for j in range(TILE)]
        tw, te = lons[0], lons[-1]
        ts, tn = lats[-1], lats[0]
        near = [g for g in grids.values()
                if g["lon0"] - 1e-3 <= te and g["lon0"] + g["d"].shape[1] * g["dlon"] + 1e-3 >= tw
                and g["lat0"] + 1e-3 >= ts and g["lat0"] - g["d"].shape[0] * g["dlat"] - 1e-3 <= tn]
        lon_a, lat_a = np.array(lons), np.array(lats)
        any_val = np.zeros((TILE, TILE), dtype=bool)
        for g in near:
            c = np.floor((lon_a - (g["lon0"] - g["dlon"] / 2)) / g["dlon"]).astype(np.int64)
            r = np.floor(((g["lat0"] + g["dlat"] / 2) - lat_a) / g["dlat"]).astype(np.int64)
            okc, okr = (c >= 0) & (c < g["d"].shape[1]), (r >= 0) & (r < g["d"].shape[0])
            if okc.any() and okr.any():
                sub = g["d"][np.ix_(r[okr], c[okc])]
                any_val[np.ix_(np.nonzero(okr)[0], np.nonzero(okc)[0])] |= np.isfinite(sub)
        sweep["missed_measured_cells"] += int((any_val & ~msk).sum())
        jj, ii = np.nonzero(msk)
        for s_i in np.unique(src[msk]):
            g = grids[int(s_i)]
            sel = src[jj, ii] == s_i
            c = np.floor((lon_a[ii[sel]] - (g["lon0"] - g["dlon"] / 2)) / g["dlon"]).astype(np.int64)
            r = np.floor(((g["lat0"] + g["dlat"] / 2) - lat_a[jj[sel]]) / g["dlat"]).astype(np.int64)
            inside = (c >= 0) & (c < g["d"].shape[1]) & (r >= 0) & (r < g["d"].shape[0])
            gv = np.full(sel.sum(), np.nan)
            gv[inside] = g["d"][r[inside], c[inside]]
            # the coverage gate is the nearest cell; the value is the smoothed one, re-derived independently
            sv = _smooth_value(g, lon_a[ii[sel]], lat_a[jj[sel]])
            gv = np.where(np.isfinite(gv), sv, np.nan)
            bad = ~np.isfinite(gv)
            sweep["wrong_source_or_nan"] += int(bad.sum())
            if (~bad).any():
                err = np.abs(dep[jj[sel], ii[sel]][~bad] - gv[~bad])
                sweep["max_abs_err_m"] = max(sweep["max_abs_err_m"], float(err.max()))
            sweep["pixels"] += int(sel.sum())

    def sample(zs: range) -> list[dict]:
        pool = [t for t in measured_where if t[0] in zs]
        weights = [t[3] for t in pool]
        rows = []
        for z, x, y, _ in rng.choices(pool, weights=weights, k=n_samples):
            dep, src, msk = _decode(OUT / str(z) / str(x) / f"{y}.png")
            jj, ii = np.nonzero(msk)
            k = rng.randrange(jj.size)
            j, i = int(jj[k]), int(ii[k])
            g = grids[int(src[j, i])]
            X, Y = x * TILE + i, y * TILE + j
            lon, lat = _px_lonlat(z, X + 0.5, Y + 0.5)
            row = {"tile": f"{z}/{x}/{y}", "px": [i, j], "lon": round(lon, 5), "lat": round(lat, 5),
                   "lake": g["slug"], "tile_m": float(dep[j, i])}
            if z > MEDIAN_MAX_Z:
                row["grid_m"] = float(_smooth_value(g, np.array([lon]), np.array([lat]))[0])
                row["rule"] = "smoothed (bilinear, band)" if g["st"] else "smoothed (bilinear)"
            else:
                # recompute the lower median of the source's measured cells inside the pixel footprint
                lon_w, lat_n = _px_lonlat(z, X, Y)
                lon_e, lat_s = _px_lonlat(z, X + 1, Y + 1)
                ny, nx = g["d"].shape
                clon = g["lon0"] + np.arange(nx) * g["dlon"]
                clat = g["lat0"] - np.arange(ny) * g["dlat"]
                cs = np.nonzero((clon >= lon_w) & (clon < lon_e))[0]
                rs = np.nonzero((clat > lat_s) & (clat <= lat_n))[0]
                v = g["d"][np.ix_(rs, cs)].ravel()
                v = np.sort(v[np.isfinite(v)])
                row["grid_m"] = float(v[(v.size - 1) // 2]) if v.size else float("nan")
                row["rule"] = f"lower median of {v.size} cells"
            row["err_m"] = abs(row["tile_m"] - row["grid_m"])
            rows.append(row)
        return rows

    hi = sample(range(MEDIAN_MAX_Z + 1, ZMAX + 1))
    lo = sample(range(ZMIN, MEDIAN_MAX_Z + 1))
    total = sum(v["bytes"] for v in per_zoom.values())
    res = {"per_zoom": per_zoom, "total_tiles": len(tiles), "total_bytes": total,
           "index_bytes": (OUT / "index.json").stat().st_size, "sweep_z10_12": sweep,
           "samples_z10_12": hi, "samples_z6_9": lo,
           "max_err_samples_z10_12": max(r["err_m"] for r in hi), "max_err_samples_z6_9": max(r["err_m"] for r in lo)}
    return res


def print_check(res: dict) -> None:
    print("\nper zoom:")
    for z, v in res["per_zoom"].items():
        print(f"  z{z:<2d} {v['tiles']:5d} tiles  {v['bytes'] / 1e6:7.2f} MB  {v['measured_px']:>11,} measured px")
    print(f"  total {res['total_tiles']} tiles, {res['total_bytes'] / 1e6:.2f} MB (+ index.json "
          f"{res['index_bytes'] / 1e3:.1f} kB)")
    s = res["sweep_z10_12"]
    print(f"\nfull sweep z10-12: {s['pixels']:,} measured px, max |tile - grid| = {s['max_abs_err_m']:.4f} m, "
          f"px with wrong source/NaN grid = {s['wrong_source_or_nan']}, measured cells missing from tiles = "
          f"{s['missed_measured_cells']}")
    for name in ("samples_z10_12", "samples_z6_9"):
        print(f"\n{name}:")
        print(f"  {'tile':16s} {'px':10s} {'lon':>10s} {'lat':>9s} {'lake':24s} {'tile m':>8s} {'grid m':>8s} {'err':>6s}  rule")
        for r in res[name]:
            print(f"  {r['tile']:16s} {str(r['px']):10s} {r['lon']:10.5f} {r['lat']:9.5f} {r['lake']:24s} "
                  f"{r['tile_m']:8.1f} {r['grid_m']:8.3f} {r['err_m']:6.3f}  {r['rule']}")
    print(f"\nmax error: samples z10-12 {res['max_err_samples_z10_12']:.4f} m, samples z6-9 "
          f"{res['max_err_samples_z6_9']:.4f} m (encoding step 0.1 m -> max rounding 0.05 m)")


def main(argv: list[str]) -> None:
    if "--check" not in argv:
        build()
    res = self_check()
    print_check(res)
    (SCRATCH / "assemble_check.json").write_text(json.dumps(res, indent=1, default=float))


if __name__ == "__main__":
    main(sys.argv[1:])
