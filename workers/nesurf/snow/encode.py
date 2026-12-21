"""PNG byte codes (CONTRACTS C2) and the shader mirror `eval_levels()` (CONTRACTS C3).

Shader formula (CONTRACTS C3, verbatim):

```text
h' = max(h, 0)
gx = (lon + 78) / 0.02            gy = (50 - lat) / 0.015
if gx < 0 or gy < 0 or gx > nx-1 or gy > ny-1:  value = 0, has = 0, stop
i0 = min(floor(gx), nx-2)         j0 = min(floor(gy), ny-2)
fx = gx - i0                      fy = gy - j0
value = 0; has = 0
for (di, dj, w) in ((0,0,(1-fx)(1-fy)), (1,0,fx(1-fy)), (0,1,(1-fx)fy), (1,1,fx fy)):
    n    = (i0+di, j0+dj)
    zlo  = 10 * geomR[n];  zhi = 10 * geomG[n]
    t    = clamp((h' - zlo) / max(zhi - zlo, 1), 0, 1) * 8
    k    = min(floor(t), 7);  f = t - k
    v    = (1-f) * dec(code[n, level k]) + f * dec(code[n, level k+1])
    on   = (flag[n] > 0) ? 1 : 0          # flag = aux B of that node
    value += w * v * on;  has += w * on
result inches = value;  hasData = has (0..1, multiplies the paint alpha)
time blend: S(t) = (1 - m) * S_A + m * S_B,  m = (t - tA) / (tB - tA), A = last step <= t, B = next step
```

- Paint path: `dec` = the snow-code decode of C2 on the stored bytes (`eval_paint`).
- Float path: the same formula with unquantised cumulative inches per node and level (`dec` = identity) and the same DECODED
  geometry (`eval_float`).
- Snow level at a point = bilinear of decoded aux R; rate = bilinear of decoded aux G (`eval_aux`), no flag weighting.
- Time blend: every per-step result (inches, has, snow level, rate) is blended with the same m (`blend`).

Byte codes (C2). All rounding is half-up (``floor(x + 0.5)``) so Python, TS and GLSL agree on ties.
- snow: ``b = round(255 * sqrt(min(max(in, 0), maxIn) / maxIn))``, maxIn = 150; decode ``maxIn * (b/255)^2``.
- aux R snow level: ``round(min(max(SL_m, 0), 5100) / 20)``, decode ``20 * R``; NaN -> 0.
- aux G rate: ``round(255 * sqrt(min(r, rateMax) / rateMax))``, rateMax = 25 mm/h; NaN or negative -> 0.
- aux B source flag: 0 none, 85 NBM, 170 NBM + LT, 255 fill (step); 0 none, 64 SNODAS, 128 blend, 192 CaLDAS (ground).
- lift: 0 not estimated (NaN), 128 no lift, else ``clamp(128 + sign(S) * round(127 * sqrt(min(|S|, Smax) / Smax)), 1, 255)``.
- geometry: R = floor(zlo / 10), G = ceil(zhi / 10) (zhi already includes the +25 m pad), B = 255 land / 0 ocean-only, A = 255.
- step layout: 4 layers of (1001, 1151) stacked vertically (1151 x 4004 RGBA); level k in layer k // 3, channel k % 3;
  layer 3 = aux. Ocean zeroing: nodes with geometry B = 0 and no land node within one node (3 x 3) get R = G = B = 0 in all
  4 layers (`ocean_zero_mask`). A is always 255. Row 0 = north.
"""
from __future__ import annotations

import io
from pathlib import Path

import numpy as np

from .grid import LEVELS, NODES, SOLVE

MAX_IN = 150.0
SL_STEP_M = 20.0
SL_MAX_M = 5100.0
RATE_MAX_MM_H = 25.0   # [G] C2
LIFT_SMAX_MM_H = 20.0  # [G] C2 default; the run's value goes to index.lift.sMaxMmH
CODE = {"maxIn": 150, "snowLevelStepM": 20, "rateMaxMmH": 25}  # index.json `code` (C4)

FLAG_NONE, FLAG_NBM, FLAG_LT, FLAG_FILL = 0, 85, 170, 255
GROUND_NONE, GROUND_SNODAS, GROUND_BLEND, GROUND_CALDAS = 0, 64, 128, 192
STEP_FLAGS = (FLAG_NONE, FLAG_NBM, FLAG_LT, FLAG_FILL)
GROUND_FLAGS = (GROUND_NONE, GROUND_SNODAS, GROUND_BLEND, GROUND_CALDAS)

NY, NX = NODES.ny, NODES.nx
N_LAYERS = 4
STEP_PNG_SHAPE = (N_LAYERS * NY, NX)  # (4004, 1151) rows x cols
LIFT_SHAPE = SOLVE.shape              # (1876, 1841)


def _rhu(x):
    """Round half up."""
    return np.floor(np.asarray(x, dtype=np.float64) + 0.5)


# ---------------------------------------------------------------- scalar codes

def snow_code(inches, max_in: float = MAX_IN) -> np.ndarray:
    x = np.nan_to_num(np.asarray(inches, dtype=np.float64), nan=0.0, posinf=max_in, neginf=0.0)
    x = np.minimum(np.maximum(x, 0.0), max_in)
    return _rhu(255.0 * np.sqrt(x / max_in)).astype(np.uint8)


def snow_decode(b, max_in: float = MAX_IN) -> np.ndarray:
    return max_in * (np.asarray(b, dtype=np.float64) / 255.0) ** 2


def snow_code_step(b, max_in: float = MAX_IN) -> np.ndarray:
    """Width of the decode step just above byte b (the quantisation resolution at that value; at 255 the step below)."""
    b = np.minimum(np.asarray(b, dtype=np.float64), 254.0)
    return snow_decode(b + 1, max_in) - snow_decode(b, max_in)


def sl_code(sl_m) -> np.ndarray:
    x = np.nan_to_num(np.asarray(sl_m, dtype=np.float64), nan=0.0, posinf=SL_MAX_M, neginf=0.0)
    return _rhu(np.minimum(np.maximum(x, 0.0), SL_MAX_M) / SL_STEP_M).astype(np.uint8)


def sl_decode(r) -> np.ndarray:
    return SL_STEP_M * np.asarray(r, dtype=np.float64)


def rate_code(r_mm_h, rate_max: float = RATE_MAX_MM_H) -> np.ndarray:
    x = np.nan_to_num(np.asarray(r_mm_h, dtype=np.float64), nan=0.0, posinf=rate_max, neginf=0.0)
    x = np.minimum(np.maximum(x, 0.0), rate_max)
    return _rhu(255.0 * np.sqrt(x / rate_max)).astype(np.uint8)


def rate_decode(g, rate_max: float = RATE_MAX_MM_H) -> np.ndarray:
    return rate_max * (np.asarray(g, dtype=np.float64) / 255.0) ** 2


def lift_code(s_mm_h, smax: float = LIFT_SMAX_MM_H) -> np.ndarray:
    """NaN -> 0 (not estimated); 0 -> 128 (no lift); else 128 +/- sqrt code, clamped to 1..255."""
    s = np.asarray(s_mm_h, dtype=np.float64)
    nan = np.isnan(s)
    s0 = np.where(nan, 0.0, s)
    mag = _rhu(127.0 * np.sqrt(np.minimum(np.abs(s0), smax) / smax))
    out = np.clip(128.0 + np.sign(s0) * mag, 1, 255)
    out = np.where(nan, 0, out)
    return out.astype(np.uint8)


def lift_decode(L, smax: float = LIFT_SMAX_MM_H) -> np.ndarray:
    """Inverse of lift_code; 0 (not estimated) decodes to NaN."""
    L = np.asarray(L, dtype=np.float64)
    d = L - 128.0
    s = np.sign(d) * smax * (np.abs(d) / 127.0) ** 2
    return np.where(L == 0, np.nan, s)


# ---------------------------------------------------------------- geometry (C2, C5)

def geometry_rgba(zlo_m, zhi_m, land) -> np.ndarray:
    """(1001, 1151, 4) uint8. zlo_m/zhi_m in metres (raw or already decoded; zhi must include the +25 m pad)."""
    zlo = np.asarray(zlo_m, dtype=np.float64)
    zhi = np.asarray(zhi_m, dtype=np.float64)
    if zlo.shape != (NY, NX) or zhi.shape != (NY, NX):
        raise ValueError(f"geometry arrays must be {(NY, NX)}")
    r = np.clip(np.floor(zlo / 10.0), 0, 255)
    g = np.clip(np.ceil(zhi / 10.0), 0, 255)
    g = np.maximum(g, r)
    out = np.empty((NY, NX, 4), dtype=np.uint8)
    out[..., 0] = r
    out[..., 1] = g
    out[..., 2] = np.where(np.asarray(land, dtype=bool), 255, 0)
    out[..., 3] = 255
    return out


def decode_geometry(rgba: np.ndarray):
    """-> (zlo_m, zhi_m, land) with zlo/zhi float64 metres (multiples of 10) and land bool."""
    rgba = np.asarray(rgba)
    return 10.0 * rgba[..., 0].astype(np.float64), 10.0 * rgba[..., 1].astype(np.float64), rgba[..., 2] > 0


def ocean_zero_mask(land) -> np.ndarray:
    """True where a node is ocean-only (geometry B = 0) and no land node lies within one node (3 x 3 neighbourhood)."""
    land = np.asarray(land, dtype=bool)
    p = np.pad(land, 1, mode="constant", constant_values=False)
    near = np.zeros_like(land)
    for dj in (0, 1, 2):
        for di in (0, 1, 2):
            near |= p[dj:dj + land.shape[0], di:di + land.shape[1]]
    return ~near


# ---------------------------------------------------------------- step / ground quantisation

OCEAN_FROM_STATICS = "statics"  # default `ocean_mask`: the C2 mask of the production geometry (dem.load_statics())


def resolve_ocean_mask(ocean_mask) -> np.ndarray | None:
    """`OCEAN_FROM_STATICS` -> the cached statics' `ocean_zero_N` (C2 rule on the production geometry); None -> no zeroing
    (synthetic data only); else a bool (1001, 1151) array."""
    if isinstance(ocean_mask, str):
        if ocean_mask != OCEAN_FROM_STATICS:
            raise ValueError(f"ocean_mask must be an array, None or {OCEAN_FROM_STATICS!r}, got {ocean_mask!r}")
        from .dem import load_statics
        return load_statics().ocean_zero_N
    if ocean_mask is None:
        return None
    m = np.asarray(ocean_mask, dtype=bool)
    if m.shape != (NY, NX):
        raise ValueError(f"ocean_mask shape {m.shape} != {(NY, NX)}")
    return m


def _level_codes(values: np.ndarray, max_in: float) -> np.ndarray:
    """Limit float64 conversion and rounding buffers to a single elevation at a time."""
    codes = np.empty(values.shape, dtype=np.uint8)
    for k in range(LEVELS):
        codes[k] = snow_code(values[k], max_in)
    return codes


def _pack(levels_q: np.ndarray, aux_r, aux_g, aux_b, ocean_mask) -> np.ndarray:
    q = np.zeros((N_LAYERS, NY, NX, 3), dtype=np.uint8)
    for k in range(LEVELS):
        q[k // 3, :, :, k % 3] = levels_q[k]
    q[3, :, :, 0] = aux_r
    q[3, :, :, 1] = aux_g
    q[3, :, :, 2] = aux_b
    mask = resolve_ocean_mask(ocean_mask)
    if mask is not None:
        q[:, mask, :] = 0
    return q


def quantize_step(sf, ocean_mask: np.ndarray | str | None = OCEAN_FROM_STATICS, max_in: float = MAX_IN,
                  rate_max: float = RATE_MAX_MM_H) -> np.ndarray:
    """StepFields -> uint8 (4, 1001, 1151, 3): the ONLY path to step bytes (C12). The PNG writer calls it; the backtest scores it.

    `ocean_mask` applies the C2 ocean zeroing. Default (`OCEAN_FROM_STATICS`): the mask of the production geometry from the DEM
    cache (`dem.load_statics().ocean_zero_N`), so `quantize_step(sf)` as written in C12 yields exactly the C2 bytes (raises
    FileNotFoundError until `python -m nesurf.snow.dem --build` has run). An explicit bool (1001, 1151) array overrides it;
    None = no zeroing (synthetic tests only; such bytes are not the published ones).
    """
    cum = np.asarray(sf.cum_in)
    if cum.shape != (LEVELS, NY, NX):
        raise ValueError(f"cum_in shape {cum.shape}")
    flag = np.asarray(sf.flag)
    if flag.shape != (NY, NX):
        raise ValueError(f"flag shape {flag.shape}")
    bad = ~np.isin(flag, STEP_FLAGS)
    if bad.any():
        raise ValueError(f"unknown step flag values {np.unique(flag[bad])[:5]}")
    return _pack(_level_codes(cum, max_in), sl_code(sf.snowlevel_m), rate_code(sf.rate_mm_h, rate_max),
                 flag.astype(np.uint8), ocean_mask)


def quantize_ground(depth_in: np.ndarray, source: np.ndarray, ocean_mask: np.ndarray | str | None = OCEAN_FROM_STATICS,
                    max_in: float = MAX_IN) -> np.ndarray:
    """Ground PNG bytes (C2 O5): levels = estimated snow depth (inches, same code); aux R = G = 0, B = ground source flag.
    `ocean_mask` as in `quantize_step` (default: the production geometry's C2 mask)."""
    depth = np.asarray(depth_in)
    if depth.shape != (LEVELS, NY, NX):
        raise ValueError(f"depth shape {depth.shape}")
    src = np.asarray(source)
    bad = ~np.isin(src, GROUND_FLAGS)
    if bad.any():
        raise ValueError(f"unknown ground source values {np.unique(src[bad])[:5]}")
    z = np.zeros((NY, NX), dtype=np.uint8)
    return _pack(_level_codes(depth, max_in), z, z, src.astype(np.uint8), ocean_mask)


def layers_to_rgba(q: np.ndarray) -> np.ndarray:
    """(4, 1001, 1151, 3) -> (4004, 1151, 4) with A = 255."""
    q = np.asarray(q, dtype=np.uint8)
    if q.shape != (N_LAYERS, NY, NX, 3):
        raise ValueError(f"layer array shape {q.shape}")
    out = np.empty((N_LAYERS * NY, NX, 4), dtype=np.uint8)
    out[..., :3] = q.reshape(N_LAYERS * NY, NX, 3)
    out[..., 3] = 255
    return out


def rgba_to_layers(rgba: np.ndarray) -> np.ndarray:
    rgba = np.asarray(rgba)
    if rgba.shape != (N_LAYERS * NY, NX, 4):
        raise ValueError(f"step RGBA shape {rgba.shape}")
    return np.ascontiguousarray(rgba[..., :3].reshape(N_LAYERS, NY, NX, 3))


def level_bytes(q: np.ndarray) -> np.ndarray:
    """(4, ny, nx, 3) step bytes -> (9, ny, nx) level codes."""
    return np.stack([q[k // 3, ..., k % 3] for k in range(LEVELS)])


# ---------------------------------------------------------------- PNG I/O

def png_bytes(arr: np.ndarray, mode: str, compress_level: int = 6) -> bytes:
    """Deterministic PNG bytes (Pillow writes no gAMA/cHRM/sRGB/iCCP chunks for a plain fromarray image)."""
    from PIL import Image
    a = np.ascontiguousarray(arr, dtype=np.uint8)
    im = Image.fromarray(a)  # (H, W, 4) uint8 -> RGBA, (H, W) uint8 -> L (the `mode` argument of fromarray is deprecated)
    if im.mode != mode:
        raise ValueError(f"array gives PNG mode {im.mode}, expected {mode}")
    buf = io.BytesIO()
    im.save(buf, format="PNG", compress_level=compress_level)
    return buf.getvalue()


def _write(path: str | Path, data: bytes) -> int:
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)
    return len(data)


def read_png(path: str | Path) -> np.ndarray:
    from PIL import Image
    with Image.open(path) as im:
        im.load()
        return np.asarray(im)


def write_step_png(path: str | Path, sf, ocean_mask: np.ndarray | str | None = OCEAN_FROM_STATICS,
                   compress_level: int = 6) -> np.ndarray:
    """Quantise (via `quantize_step`) and write `step_HHH.png`; returns the (4, 1001, 1151, 3) bytes written."""
    q = quantize_step(sf, ocean_mask)
    _write(path, png_bytes(layers_to_rgba(q), "RGBA", compress_level))
    return q


def write_layers_png(path: str | Path, q: np.ndarray, compress_level: int = 6) -> int:
    return _write(path, png_bytes(layers_to_rgba(q), "RGBA", compress_level))


def read_step_png(path: str | Path) -> np.ndarray:
    a = read_png(path)
    if a.ndim != 3 or a.shape[2] != 4:
        raise ValueError(f"{path}: not RGBA ({a.shape})")
    if not (a[..., 3] == 255).all():
        raise ValueError(f"{path}: alpha != 255")
    return rgba_to_layers(a)


def write_geometry_png(path: str | Path, rgba: np.ndarray, compress_level: int = 9) -> int:
    rgba = np.asarray(rgba, dtype=np.uint8)
    if rgba.shape != (NY, NX, 4) or not (rgba[..., 3] == 255).all():
        raise ValueError("geometry must be (1001, 1151, 4) with A = 255")
    return _write(path, png_bytes(rgba, "RGBA", compress_level))


def read_geometry_png(path: str | Path) -> np.ndarray:
    a = read_png(path)
    if a.shape != (NY, NX, 4):
        raise ValueError(f"{path}: geometry shape {a.shape}")
    return a


def quantize_lift(lift_mm_h: np.ndarray, smax: float = LIFT_SMAX_MM_H) -> np.ndarray:
    lift = np.asarray(lift_mm_h)
    if lift.shape != LIFT_SHAPE:
        raise ValueError(f"lift shape {lift.shape}")
    return lift_code(lift, smax)


def write_lift_png(path: str | Path, lift_mm_h: np.ndarray, smax: float = LIFT_SMAX_MM_H,
                   compress_level: int = 6) -> np.ndarray:
    """8-bit greyscale (PNG colour type 0), 1841 x 1876."""
    q = quantize_lift(lift_mm_h, smax)
    _write(path, png_bytes(q, "L", compress_level))
    return q


def read_lift_png(path: str | Path) -> np.ndarray:
    a = read_png(path)
    if a.shape != LIFT_SHAPE or a.dtype != np.uint8:
        raise ValueError(f"{path}: lift shape {a.shape} {a.dtype}")
    return a


# ---------------------------------------------------------------- the shader mirror (C3)

def _corners(lon, lat):
    lon = np.asarray(lon, dtype=np.float64)
    lat = np.asarray(lat, dtype=np.float64)
    gx = (lon + 78.0) / 0.02
    gy = (50.0 - lat) / 0.015
    inside = (gx >= 0) & (gy >= 0) & (gx <= NX - 1) & (gy <= NY - 1)
    gxc = np.where(inside, gx, 0.0)
    gyc = np.where(inside, gy, 0.0)
    i0 = np.minimum(np.floor(gxc), NX - 2).astype(np.int64)
    j0 = np.minimum(np.floor(gyc), NY - 2).astype(np.int64)
    fx = gxc - i0
    fy = gyc - j0
    taps = ((0, 0, (1 - fx) * (1 - fy)), (1, 0, fx * (1 - fy)), (0, 1, (1 - fx) * fy), (1, 1, fx * fy))
    return inside, i0, j0, taps


def eval_core(lon, lat, h, level_at, flag_at, zlo_at, zhi_at):
    """C3 with accessor callbacks (j, i) -> arrays; `level_at(j, i, k)` returns decoded inches. Returns (inches, has).

    Non-finite inputs (review fix, B1 review 2026-10-02): a NaN height gives value NaN (has unchanged) instead of casting NaN to an
    integer level index (undefined; an IndexError on x86); +inf clamps to the top level as the formula says. A node with flag 0
    contributes exactly 0 even if its level values are NaN (float path: `cum_in` may be NaN where nothing was computed), which
    is what the shader does with its never-NaN decoded bytes. For finite values the result is bit-identical to `w * v * on`.
    """
    inside, i0, j0, taps = _corners(lon, lat)
    h64 = np.asarray(h, dtype=np.float64)
    h_nan = np.isnan(h64)
    hp = np.maximum(np.where(h_nan, 0.0, h64), 0.0)
    value = np.zeros(inside.shape, dtype=np.float64)
    has = np.zeros(inside.shape, dtype=np.float64)
    for di, dj, w in taps:
        ii = i0 + di
        jj = j0 + dj
        zlo = zlo_at(jj, ii)
        zhi = zhi_at(jj, ii)
        t = np.clip((hp - zlo) / np.maximum(zhi - zlo, 1.0), 0.0, 1.0) * 8.0
        k = np.minimum(np.floor(t), 7).astype(np.int64)
        f = t - k
        v = (1 - f) * level_at(jj, ii, k) + f * level_at(jj, ii, k + 1)
        on = flag_at(jj, ii) > 0
        value += np.where(on, w * v, 0.0)
        has += np.where(on, w, 0.0)
    value = np.where(inside, np.where(h_nan, np.nan, value), 0.0)
    has = np.where(inside, has, 0.0)
    return value, has


def eval_levels(lon, lat, h, levels_in, flag, zlo_m, zhi_m):
    """C3 on full-grid arrays: levels_in (9, 1001, 1151) inches (decoded bytes = paint path, raw = float path), flag (1001, 1151),
    zlo_m/zhi_m DECODED geometry (metres). Returns (inches, has) float64 arrays shaped like lon."""
    levels_in = np.asarray(levels_in)
    flag = np.asarray(flag)
    zlo_m = np.asarray(zlo_m, dtype=np.float64)
    zhi_m = np.asarray(zhi_m, dtype=np.float64)
    return eval_core(lon, lat, h,
                     lambda j, i, k: levels_in[k, j, i].astype(np.float64),
                     lambda j, i: flag[j, i], lambda j, i: zlo_m[j, i], lambda j, i: zhi_m[j, i])


def eval_paint(lon, lat, h, q_step: np.ndarray, geom_rgba: np.ndarray, max_in: float = MAX_IN):
    """Paint path: C3 on stored step bytes (4, 1001, 1151, 3) and geometry RGBA (1001, 1151, 4). Returns (inches, has)."""
    q = np.asarray(q_step)
    g = np.asarray(geom_rgba)

    def level_at(j, i, k):
        return snow_decode(q[k // 3, j, i, k % 3], max_in)

    return eval_core(lon, lat, h, level_at, lambda j, i: q[3, j, i, 2],
                     lambda j, i: 10.0 * g[j, i, 0].astype(np.float64), lambda j, i: 10.0 * g[j, i, 1].astype(np.float64))


def eval_float(lon, lat, h, sf, zlo_m, zhi_m):
    """Float path: C3 on unquantised `sf.cum_in` with the DECODED geometry. Returns (inches, has)."""
    return eval_levels(lon, lat, h, sf.cum_in, sf.flag, zlo_m, zhi_m)


def bilinear_nodes(lon, lat, field: np.ndarray):
    """Plain bilinear of a node field (1001, 1151) at points (C3 taps); NaN outside the grid."""
    inside, i0, j0, taps = _corners(lon, lat)
    f = np.asarray(field, dtype=np.float64)
    out = np.zeros(inside.shape, dtype=np.float64)
    for di, dj, w in taps:
        out += w * f[j0 + dj, i0 + di]
    return np.where(inside, out, np.nan)


def eval_aux(lon, lat, q_step: np.ndarray, rate_max: float = RATE_MAX_MM_H, sl_step: float = SL_STEP_M):
    """(snow level m, rate mm/h) at points: bilinear of decoded aux R and aux G (C3)."""
    q = np.asarray(q_step)
    sl = sl_step * q[3, ..., 0].astype(np.float64)
    return bilinear_nodes(lon, lat, sl), bilinear_nodes(lon, lat, rate_decode(q[3, ..., 1], rate_max))


def blend(a, b, m):
    """Time blend (1 - m) * A + m * B."""
    return (1.0 - m) * np.asarray(a, dtype=np.float64) + m * np.asarray(b, dtype=np.float64)
