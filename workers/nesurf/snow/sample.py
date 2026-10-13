"""Point sampling on the shipped code path (DESIGN 3.1 `sample.py`, CONTRACTS C3/C6).

``points(source, [(lon, lat, z)], hours, path="float"|"paint")``

- path "float" (`points.json`, backtest primary): C3 on the unquantised `StepFields.cum_in` with the DECODED geometry; snow level
  and rate are the bilinear of the unquantised node fields.
- path "paint": C3 on the exact step bytes. From `StepFields` the bytes come from `encode.quantize_step` (the function the PNG
  writer calls); from a run folder they are read from the PNGs listed in `index.json`.

Sources: one `StepFields`, an iterable of them (consumed in order), or a run/replay folder (paint only).
`geometry`: a `dem.Statics`, a geometry RGBA (1001, 1151, 4) array, or a (zlo_m, zhi_m[, land]) tuple. A run folder brings its own
geometry. The paint path's default `ocean_mask` is the C2 rule applied to that same geometry's land flag (`ocean_zero_mask`; for a
Statics this is its `ocean_zero_N`), so the bytes sampled are the bytes the PNG writer stores for that geometry; pass an explicit
array to override it.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence

import numpy as np

from . import encode
from .bundle import StepFields
from .grid import NODES


@dataclass
class PointSamples:
    hours: list[int]
    inches: np.ndarray        # (npts, nh) cumulative new snow since origin, inches
    has: np.ndarray           # (npts, nh) C3 hasData
    snowlevel_m: np.ndarray   # (npts, nh)
    rate_mm_h: np.ndarray     # (npts, nh)
    flag: np.ndarray          # (npts, nh) uint8 source flag of the nearest node
    path: str

    def column(self, h: int) -> int:
        return self.hours.index(h)


def _geometry(geometry):
    """-> (geom_rgba, zlo_m, zhi_m, default_ocean_mask)."""
    if geometry is None:
        raise ValueError("geometry is required for StepFields sources")
    if hasattr(geometry, "zlo_N") and hasattr(geometry, "zhi_N"):
        rgba = encode.geometry_rgba(geometry.zlo_N, geometry.zhi_N, geometry.land_N)
    elif isinstance(geometry, np.ndarray) and geometry.shape == (NODES.ny, NODES.nx, 4):
        rgba = geometry
    elif isinstance(geometry, (tuple, list)):
        zlo, zhi = geometry[0], geometry[1]
        land = geometry[2] if len(geometry) > 2 else np.ones(np.shape(zlo), bool)
        rgba = encode.geometry_rgba(zlo, zhi, land)
    else:
        raise TypeError(f"unsupported geometry {type(geometry)}")
    zlo, zhi, land = encode.decode_geometry(rgba)
    # C2 ocean zeroing is a function of the geometry's land flag: derive it from the geometry actually used (review fix: an
    # RGBA/tuple geometry used to give unzeroed bytes that differ from what the PNG writer stores for that geometry)
    return rgba, zlo, zhi, encode.ocean_zero_mask(land)


def _pts(pts) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    a = np.asarray(pts, dtype=np.float64).reshape(-1, 3)
    return a[:, 0], a[:, 1], a[:, 2]


def _nearest_flag(lon, lat, flag2d) -> np.ndarray:
    """Source flag of the nearest node; 0 for points outside the grid or with non-finite lon/lat (C3 `has` = 0 there too)."""
    lon = np.asarray(lon, dtype=np.float64)
    lat = np.asarray(lat, dtype=np.float64)
    gx = (lon + 78.0) / 0.02
    gy = (50.0 - lat) / 0.015
    inside = (gx >= 0) & (gy >= 0) & (gx <= NODES.nx - 1) & (gy <= NODES.ny - 1)  # False for NaN
    i, j = NODES.nearest(np.where(inside, lon, NODES.west), np.where(inside, lat, NODES.north))
    return np.where(inside, np.asarray(flag2d)[j, i], 0).astype(np.uint8)


def sample_step(sf: StepFields, pts, path: str, geom_rgba, zlo, zhi, ocean_mask=None):
    """One step -> (inches, has, snowlevel_m, rate_mm_h, flag), each (npts,). Paint path: `ocean_mask` None = the C2 mask of
    `geom_rgba` (pass an all-False array for no zeroing)."""
    lon, lat, z = _pts(pts)
    if path == "float":
        v, has = encode.eval_float(lon, lat, z, sf, zlo, zhi)
        sl = encode.bilinear_nodes(lon, lat, sf.snowlevel_m)
        rate = encode.bilinear_nodes(lon, lat, sf.rate_mm_h)
        flag = _nearest_flag(lon, lat, sf.flag)
    elif path == "paint":
        if ocean_mask is None:
            ocean_mask = encode.ocean_zero_mask(np.asarray(geom_rgba)[..., 2] > 0)
        q = encode.quantize_step(sf, ocean_mask)
        return sample_bytes(q, pts, geom_rgba)
    else:
        raise ValueError(f"path must be 'float' or 'paint', got {path!r}")
    return v, has, sl, rate, flag


def sample_bytes(q_step: np.ndarray, pts, geom_rgba: np.ndarray, code: dict | None = None):
    """Paint path on stored step bytes (4, 1001, 1151, 3). `code` = index.json `code` (C4); default `encode.CODE`."""
    code = encode.CODE if code is None else code
    lon, lat, z = _pts(pts)
    v, has = encode.eval_paint(lon, lat, z, q_step, geom_rgba, max_in=float(code["maxIn"]))
    sl, rate = encode.eval_aux(lon, lat, q_step, rate_max=float(code["rateMaxMmH"]), sl_step=float(code["snowLevelStepM"]))
    flag = _nearest_flag(lon, lat, q_step[3, ..., 2])
    return v, has, sl, rate, flag


def _stack(hours, cols, path) -> PointSamples:
    if not cols:
        n = 0
        empty = np.zeros((n, 0))
        return PointSamples([], empty, empty, empty, empty, np.zeros((0, 0), np.uint8), path)
    parts = list(zip(*cols))
    return PointSamples(list(hours), *(np.stack(p, axis=1) for p in parts[:4]),
                        np.stack(parts[4], axis=1).astype(np.uint8), path)


def points(source, pts: Sequence[tuple[float, float, float]], hours: Iterable[int] | None = None, path: str = "float",
           *, geometry=None, ocean_mask: np.ndarray | None = None) -> PointSamples:
    """Sample cumulative snow (inches), hasData, snow level, rate and flag at (lon, lat, z) points for the requested hours."""
    want = None if hours is None else [int(h) for h in hours]
    if isinstance(source, (str, Path)):
        if path != "paint":
            raise ValueError("a run folder holds bytes only: use path='paint'")
        return _points_from_dir(Path(source), pts, want)
    if isinstance(source, StepFields):
        source = [source]
    rgba, zlo, zhi, ocean_default = _geometry(geometry)
    if ocean_mask is None:
        ocean_mask = ocean_default
    got_h, cols = [], []
    for sf in source:
        if want is not None and int(sf.h) not in want:
            continue
        got_h.append(int(sf.h))
        cols.append(sample_step(sf, pts, path, rgba, zlo, zhi, ocean_mask))
    if want is not None:
        missing = sorted(set(want) - set(got_h))
        if missing:
            raise KeyError(f"hours not in source: {missing}")
        order = [got_h.index(h) for h in want]
        got_h = [got_h[i] for i in order]
        cols = [cols[i] for i in order]
    return _stack(got_h, cols, path)


def _points_from_dir(run_dir: Path, pts, want) -> PointSamples:
    idx = json.loads((run_dir / "index.json").read_text())
    geom = encode.read_geometry_png((run_dir / idx["levels"]["geometry"]).resolve())
    steps = {int(s["h"]): s for s in idx["steps"]}
    hours = sorted(steps) if want is None else want
    missing = [h for h in hours if h not in steps]
    if missing:
        raise KeyError(f"hours not in {run_dir / 'index.json'}: {missing}")
    code = idx.get("code") or encode.CODE  # the run's own byte codes (C4), not the module defaults
    cols = [sample_bytes(encode.read_step_png(run_dir / steps[h]["file"]), pts, geom, code) for h in hours]
    return _stack(hours, cols, "paint")
