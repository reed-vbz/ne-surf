"""Snow-engine grids (CONTRACTS C1). Pure numpy, no I/O.

EXTENT  west -78, south 35, east -55, north 50 (deg, WGS84 lon/lat)
N       snow nodes, node-centred, lon_i = -78 + 0.02*i (i 0..1150), lat_j = 50 - 0.015*j (j 0..1000), row 0 = north
E       solve / lift grid, node-centred, lon_i = -78 + 0.0125*i (i 0..1840), lat_j = 50 - 0.008*j (j 0..1875), row 0 = north

Coordinates are always computed as ``origin + step * index`` in float64 (never by accumulation).
Arrays on a grid have shape ``(ny, nx)`` (row = latitude index, north first).

E -> N area mean (C1): node (i, j) owns ``[lon_i - 0.01, lon_i + 0.01) x (lat_j - 0.0075, lat_j + 0.0075]`` clipped to EXTENT and
takes the mean of the E pixels whose centres fall inside. The membership is computed in exact integer arithmetic (units of
0.0025 deg in lon and 0.0005 deg in lat), so pixels that sit exactly on a cell edge are assigned without float ambiguity.

Windows on E (C1): size 512 stride 384 (5 x 5 = 25) or size 256 stride 192 (10 x 10 = 100); the last window is flush with the far
edge; weights are separable raised cosines over each overlap, normalised so the weights at every E pixel sum to 1.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from functools import lru_cache

import numpy as np

EARTH_R_M = 6371000.0  # sphere of the distance rule (C1) [K]
DEG_M = math.pi / 180.0 * EARTH_R_M  # 111,194.9 m per degree on that sphere
LEVELS = 9


@dataclass(frozen=True)
class Extent:
    west: float = -78.0
    south: float = 35.0
    east: float = -55.0
    north: float = 50.0

    def as_dict(self) -> dict:
        return {"west": self.west, "south": self.south, "east": self.east, "north": self.north}

    def contains(self, lon, lat):
        lon = np.asarray(lon, dtype=float)
        lat = np.asarray(lat, dtype=float)
        return (lon >= self.west) & (lon <= self.east) & (lat >= self.south) & (lat <= self.north)


EXTENT = Extent()


@dataclass(frozen=True)
class Grid:
    """A node-centred lon/lat grid whose node (0, 0) is the north-west corner of EXTENT."""

    name: str
    dlon: float
    dlat: float
    nx: int
    ny: int
    west: float = EXTENT.west
    north: float = EXTENT.north

    @property
    def shape(self) -> tuple[int, int]:
        return (self.ny, self.nx)

    @property
    def lons(self) -> np.ndarray:
        return self.west + self.dlon * np.arange(self.nx, dtype=np.float64)

    @property
    def lats(self) -> np.ndarray:
        return self.north - self.dlat * np.arange(self.ny, dtype=np.float64)

    def lon(self, i):
        return self.west + self.dlon * np.asarray(i, dtype=np.float64)

    def lat(self, j):
        return self.north - self.dlat * np.asarray(j, dtype=np.float64)

    def to_index(self, lon, lat):
        """Fractional (fx, fy) index of a lon/lat (fx along columns, fy along rows; row 0 = north)."""
        fx = (np.asarray(lon, dtype=np.float64) - self.west) / self.dlon
        fy = (self.north - np.asarray(lat, dtype=np.float64)) / self.dlat
        return fx, fy

    def from_index(self, fx, fy):
        return self.lon(fx), self.lat(fy)

    def nearest(self, lon, lat):
        """Nearest node (i, j), clipped into the grid."""
        fx, fy = self.to_index(lon, lat)
        i = np.clip(np.floor(fx + 0.5), 0, self.nx - 1).astype(np.int64)
        j = np.clip(np.floor(fy + 0.5), 0, self.ny - 1).astype(np.int64)
        return i, j

    def grid_dict(self) -> dict:
        """The `grid` object of index.json (C4)."""
        return {"west": EXTENT.west, "south": EXTENT.south, "east": EXTENT.east, "north": EXTENT.north,
                "nx": self.nx, "ny": self.ny}

    def mesh(self):
        """(lon2d, lat2d) float64 arrays of shape (ny, nx)."""
        return np.meshgrid(self.lons, self.lats)


SOLVE = Grid("E", 0.0125, 0.008, 1841, 1876)
NODES = Grid("N", 0.02, 0.015, 1151, 1001)
E = SOLVE
N = NODES

# integer steps used for exact cell membership (E -> N)
_LON_UNIT = 0.0025  # E step 0.0125 = 5 units, N step 0.02 = 8 units, half node cell 0.01 = 4 units
_LAT_UNIT = 0.0005  # E step 0.008 = 16 units, N step 0.015 = 30 units, half node cell 0.0075 = 15 units


def level_heights(zlo, zhi) -> np.ndarray:
    """`z_k = zlo + (zhi - zlo) * k / 8`, k = 0..8 (C1); returns shape (9,) + zlo.shape, float64.

    zlo/zhi must be the DECODED geometry values (multiples of 10 m), so engine and shader agree to the bit.
    """
    zlo = np.asarray(zlo, dtype=np.float64)
    zhi = np.asarray(zhi, dtype=np.float64)
    k = np.arange(LEVELS, dtype=np.float64).reshape((LEVELS,) + (1,) * zlo.ndim)
    return zlo[None] + (zhi - zlo)[None] * k / (LEVELS - 1)


# ---------------------------------------------------------------- E -> N area mean

@lru_cache(maxsize=1)
def _en_groups():
    e_cols = np.arange(SOLVE.nx, dtype=np.int64)
    e_rows = np.arange(SOLVE.ny, dtype=np.int64)
    node_of_col = (5 * e_cols + 4) // 8      # node i owns lon units [8i-4, 8i+4)
    node_of_row = (16 * e_rows + 15) // 30   # node j owns south-distance units [30j-15, 30j+15)
    assert node_of_col[0] == 0 and node_of_col[-1] == NODES.nx - 1
    assert node_of_row[0] == 0 and node_of_row[-1] == NODES.ny - 1
    col_starts = np.searchsorted(node_of_col, np.arange(NODES.nx), side="left")
    row_starts = np.searchsorted(node_of_row, np.arange(NODES.ny), side="left")
    col_counts = np.diff(np.append(col_starts, SOLVE.nx))
    row_counts = np.diff(np.append(row_starts, SOLVE.ny))
    assert (col_counts > 0).all() and (row_counts > 0).all()
    return node_of_col, node_of_row, col_starts, row_starts, col_counts, row_counts


def e_to_n_membership():
    """(node_of_col (1841,), node_of_row (1876,)): the node column/row that owns each E column/row (C1 rule)."""
    a, b, *_ = _en_groups()
    return a.copy(), b.copy()


def area_mean_e_to_n(field_e: np.ndarray, nan: str = "propagate") -> np.ndarray:
    """Area mean of an E field (..., 1876, 1841) onto N (..., 1001, 1151), float32 (C1).

    nan="propagate": any NaN pixel in a node cell makes that node NaN.
    nan="ignore": mean of the finite pixels; NaN where a node cell has none.
    """
    f = np.asarray(field_e)
    if f.shape[-2:] != SOLVE.shape:
        raise ValueError(f"expected (..., {SOLVE.ny}, {SOLVE.nx}), got {f.shape}")
    _, _, cs, rs, cc, rc = _en_groups()
    f64 = f.astype(np.float64, copy=False)
    if nan == "ignore":
        good = np.isfinite(f64)
        s = np.add.reduceat(np.add.reduceat(np.where(good, f64, 0.0), cs, axis=-1), rs, axis=-2)
        n = np.add.reduceat(np.add.reduceat(good.astype(np.float64), cs, axis=-1), rs, axis=-2)
        with np.errstate(invalid="ignore", divide="ignore"):
            out = np.where(n > 0, s / np.maximum(n, 1), np.nan)
    elif nan == "propagate":
        s = np.add.reduceat(np.add.reduceat(f64, cs, axis=-1), rs, axis=-2)
        out = s / (rc[:, None] * cc[None, :])
    else:
        raise ValueError(nan)
    return out.astype(np.float32)


# ---------------------------------------------------------------- windows on E

@dataclass(frozen=True)
class Window:
    """One LT window on E. `wy`/`wx` are the normalised 1-D blend weights; `weight()` = outer(wy, wx)."""

    iy: int          # window index along rows
    ix: int          # window index along columns
    j0: int          # first E row
    i0: int          # first E column
    size: int
    wy: np.ndarray   # (size,) float64
    wx: np.ndarray   # (size,) float64

    @property
    def rows(self) -> slice:
        return slice(self.j0, self.j0 + self.size)

    @property
    def cols(self) -> slice:
        return slice(self.i0, self.i0 + self.size)

    @property
    def slices(self) -> tuple[slice, slice]:
        return (self.rows, self.cols)

    def weight(self) -> np.ndarray:
        return np.outer(self.wy, self.wx)

    @property
    def lat_c(self) -> float:
        """Latitude of the window centre (deg)."""
        return float(SOLVE.lat(self.j0 + (self.size - 1) / 2.0))

    @property
    def lon_c(self) -> float:
        return float(SOLVE.lon(self.i0 + (self.size - 1) / 2.0))

    def dxdy(self) -> tuple[float, float]:
        """(dx, dy) in metres for LT at the window's centre latitude (C1)."""
        return window_dxdy(self.lat_c)


def window_dxdy(lat_c: float) -> tuple[float, float]:
    dx = SOLVE.dlon * DEG_M * math.cos(math.radians(lat_c))
    dy = SOLVE.dlat * DEG_M
    return dx, dy


def window_starts(n: int, size: int, stride: int) -> list[int]:
    if size >= n:
        return [0]
    starts = []
    s = 0
    while s + size < n:
        starts.append(s)
        s += stride
    last = n - size
    if starts[-1] != last:
        starts.append(last)
    return starts


def _axis_weights(n: int, size: int, starts: list[int]) -> list[np.ndarray]:
    raw = []
    for k, s in enumerate(starts):
        e = s + size
        w = np.ones(size, dtype=np.float64)
        x = np.arange(size, dtype=np.float64) + 0.5  # pixel centres relative to s
        if k > 0:
            lo = starts[k - 1] + size - s  # overlap with the previous window
            if lo > 0:
                m = x < lo
                w[m] *= 0.5 * (1.0 - np.cos(np.pi * x[m] / lo))
        if k < len(starts) - 1:
            ro = e - starts[k + 1]  # overlap with the next window
            if ro > 0:
                xr = size - x  # distance from the far edge
                m = xr < ro
                w[m] *= 0.5 * (1.0 - np.cos(np.pi * xr[m] / ro))
        raw.append(w)
    total = np.zeros(n, dtype=np.float64)
    for s, w in zip(starts, raw):
        total[s:s + size] += w
    if (total <= 0).any():
        raise AssertionError("windows do not cover the axis")
    return [w / total[s:s + size] for s, w in zip(starts, raw)]


def stride_for(size: int) -> int:
    if size == 512:
        return 384
    if size == 256:
        return 192
    return size * 3 // 4


@lru_cache(maxsize=4)
def windows(size: int = 512, stride: int | None = None) -> tuple[Window, ...]:
    """LT windows covering E (C1). 512/384 -> 25 windows; 256/192 -> 100 windows."""
    stride = stride_for(size) if stride is None else stride
    ys = window_starts(SOLVE.ny, size, stride)
    xs = window_starts(SOLVE.nx, size, stride)
    wys = _axis_weights(SOLVE.ny, size, ys)
    wxs = _axis_weights(SOLVE.nx, size, xs)
    out = []
    for iy, (j0, wy) in enumerate(zip(ys, wys)):
        for ix, (i0, wx) in enumerate(zip(xs, wxs)):
            wy.setflags(write=False)
            wx.setflags(write=False)
            out.append(Window(iy, ix, j0, i0, size, wy, wx))
    return tuple(out)


def blend_windows(parts, size: int = 512, stride: int | None = None, out: np.ndarray | None = None) -> np.ndarray:
    """Cosine-blend per-window fields (iterable aligned with `windows(size, stride)`) into one E field (float32)."""
    ws = windows(size, stride)
    acc = np.zeros(SOLVE.shape, dtype=np.float64) if out is None else out
    for w, p in zip(ws, parts):
        if p is None:
            continue
        acc[w.slices] += w.weight() * p
    return acc.astype(np.float32) if out is None else acc


# ---------------------------------------------------------------- distances and areas

def haversine_km(lon1, lat1, lon2, lat2):
    """Great-circle distance on the R = 6371 km sphere (C1)."""
    lon1, lat1, lon2, lat2 = (np.radians(np.asarray(a, dtype=np.float64)) for a in (lon1, lat1, lon2, lat2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_R_M / 1000.0 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def pixel_area_km2(grid: Grid = SOLVE) -> np.ndarray:
    """Area of each grid cell (ny,) in km^2 on the sphere (dx varies with latitude)."""
    lat = grid.lats
    return (grid.dlon * DEG_M / 1000.0 * np.cos(np.radians(lat))) * (grid.dlat * DEG_M / 1000.0)


TEXTURE_MAX_SIDE = 2048
