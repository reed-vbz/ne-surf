"""Phase and snow-to-liquid ratio at height (DESIGN 1.5; DESIGN 3.1 `phase.py`). Pure numpy, no I/O.

Snow level  NBM `snowlvl` (converted to metres by B2) inside NBM; outside NBM `snow_level_from_profile()` on the fill model's
            column: the height where the wet-bulb temperature first exceeds 0.5 degC searched top-down, floored at 0 (NBM's own
            definition, "the altitude where the wet-bulb temperature first crosses above 0.5 C", searched top-down, floored at 0
            [V science.md section 1, Blend_Winter_v5.0 snow-level section]; here on the model's coarse levels [I]).
Ramp        f(z) = smoothstep(SL + off - W/2, SL + off + W/2, z); start W 300 m, off -50 m = the prototype's
            smoothstep(SL - 200, SL + 100, z) [V proto/build_snow.py].
Delta rule  Psnow(z) = clip(Pcell + f(z) - f(z_cell), 0, 1 - Psleet) [I]: NBM's own P(snow) at the NBM-cell height, shifted by the
            ramp difference between the level and the cell height.
SLR         SLR(z) = snowlr_cell + kappa * [Ku(Tmax above z) - Ku(Tmax above z_cell)]; where snowlr_cell == 0 and Psnow(z) > 0 the
            fallback SLR = Ku(Tmax above z) clipped to the range of non-zero NBM snowlr within 50 km, else to [5, 20] [G]; then
            clipped to [slr_min, slr_max] (3, 30 [G]).
Kuchera     Ku(T) = 12 + (271.16 - T) for T <= 271.16 K, else 12 + 2 (271.16 - T); T = warmest temperature in the column above the
            height [V VLab "NWP Snow Accumulation Products" via DESIGN 1.5].

Units: metres, kelvin (columns), degC (wet bulb), 0..1 probabilities.
"""
from __future__ import annotations


import numpy as np

KU_T0 = 271.16                  # K, Kuchera pivot [V DESIGN 1.5]
SLR_FALLBACK_LO, SLR_FALLBACK_HI = 5.0, 20.0   # [G] DESIGN 1.5 fallback clip when no non-zero NBM snowlr within 50 km
SLR_FALLBACK_RADIUS_KM = 50.0   # DESIGN 1.5
SL_TW_C = 0.5                   # wet-bulb threshold of the NBM snow level, degC [V Blend_Winter snow-level section]
SL_EXTRAP_K_PER_M = 0.0065      # [G] wet-bulb lapse used only to extrapolate a snow level below the lowest model level
PROTO_W_M, PROTO_OFF_M = 300.0, -50.0           # smoothstep(SL - 200, SL + 100) [V proto/build_snow.py l.31-32]

CP, LV, EPS = 1004.0, 2.5e6, 0.622


# ---------------------------------------------------------------- ramp and the delta rule

def smoothstep(e0, e1, x):
    """Hermite smoothstep (the prototype's `sstep`): 0 below e0, 1 above e1, t^2 (3 - 2t) between."""
    e0 = np.asarray(e0, dtype=np.float64)
    e1 = np.asarray(e1, dtype=np.float64)
    t = np.clip((np.asarray(x, dtype=np.float64) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def ramp(z, sl, w: float = PROTO_W_M, off: float = PROTO_OFF_M):
    """Snow fraction ramp f(z) about the snow level (DESIGN 1.5). NaN in -> NaN out."""
    sl = np.asarray(sl, dtype=np.float64)
    return smoothstep(sl + off - 0.5 * w, sl + off + 0.5 * w, z)


def psnow_at(z, z_cell, pcell, psleet, sl, w: float = PROTO_W_M, off: float = PROTO_OFF_M):
    """Delta rule (DESIGN 1.5): clip(Pcell + f(z) - f(z_cell), 0, 1 - Psleet). At z == z_cell it returns clip(Pcell, 0, 1-Psleet),
    i.e. NBM's own value (NBM normalises its four ptype probabilities to sum to at most 100% [V Blend_Winter_v5.0:720-723]).

    Floored snow level (B2/B3 review deviation from DESIGN 1.5, reported): NBM's snow level is "constrained to be no less than
    zero" [V Blend_Winter_v5.0:607-608], so SL == 0 means the wet-bulb 0.5 degC crossing lies at or below sea level, not a melting
    layer at 0 m. Taken literally, the ramp (1 only above SL + 100 m) put 26% rain at sea level and cut the snow of every level
    below 100 m whose NBM cell is higher (E09 L0 lead 43: 159k of 190k snowy land nodes floored; at 55k of them the lowest level
    lost 5.5% on average, up to 34%). Where SL <= 0 the shift is 0 and NBM's cell value holds at every height."""
    pcell = np.asarray(pcell, dtype=np.float64)
    psleet = np.asarray(psleet, dtype=np.float64)
    sl = np.asarray(sl, dtype=np.float64)
    d = ramp(z, sl, w, off) - ramp(z_cell, sl, w, off)
    d = np.where(sl <= 0.0, 0.0, d)      # NaN snow level stays NaN (NaN <= 0 is False)
    hi = np.maximum(1.0 - psleet, 0.0)
    return np.minimum(np.maximum(pcell + d, 0.0), hi)


# ---------------------------------------------------------------- Kuchera and the column

def kuchera(tmax_k):
    """Kuchera SLR from the warmest temperature (K) in the column above the height [V VLab via DESIGN 1.5]."""
    t = np.asarray(tmax_k, dtype=np.float64)
    return np.where(t <= KU_T0, 12.0 + (KU_T0 - t), 12.0 + 2.0 * (KU_T0 - t))


def _sorted_column(t_levels, gh_levels):
    """Columns sorted by height (ascending) along axis 0."""
    t = np.asarray(t_levels, dtype=np.float64)
    gh = np.asarray(gh_levels, dtype=np.float64)
    order = np.argsort(gh, axis=0, kind="stable")
    return np.take_along_axis(t, order, 0), np.take_along_axis(gh, order, 0)


def _bcast(z, t, gh):
    z = np.asarray(z, dtype=np.float64)
    shape = np.broadcast_shapes(z.shape, t.shape[1:])
    L = t.shape[0]
    return (np.broadcast_to(t, (L,) + shape), np.broadcast_to(gh, (L,) + shape), np.broadcast_to(z, shape))


def _t_at_sorted(z, t, gh):
    L = t.shape[0]
    out = np.where(z <= gh[0], t[0], t[-1])
    for k in range(L - 1):
        lo, hi = gh[k], gh[k + 1]
        inside = (z > lo) & (z <= hi)
        f = (z - lo) / np.maximum(hi - lo, 1e-6)
        out = np.where(inside, t[k] + f * (t[k + 1] - t[k]), out)
    return out


def _tmax_sorted(z, t, gh):
    out = _t_at_sorted(z, t, gh)
    for k in range(t.shape[0]):
        out = np.where(gh[k] > z, np.maximum(out, t[k]), out)
    return out


def t_at_height(z, t_levels, gh_levels):
    """Column temperature at height z: linear in height between levels, constant beyond the lowest/highest level [I].
    t_levels/gh_levels (L, ...) ; z broadcastable to (...)."""
    t, gh, z = _bcast(z, *_sorted_column(t_levels, gh_levels))
    return _t_at_sorted(z, t, gh)


def tmax_above(z, t_levels, gh_levels):
    """Warmest temperature in the column at or above height z (DESIGN 1.5). The profile is piecewise linear in height, so the
    maximum over [z, top] is attained at z itself or at a level above z."""
    t, gh, z = _bcast(z, *_sorted_column(t_levels, gh_levels))
    return _tmax_sorted(z, t, gh)


class TmaxTable:
    """Tmax-above-z precomputed on a horizontal grid (e.g. the GFS forcing subgrid) for heights `z_grid`; `at()` interpolates
    bilinearly in space and linearly in height. Used for the Kuchera delta and the SLR fallback at node levels."""

    def __init__(self, t_levels, gh_levels, lat, lon, z_grid=None):
        self.lat = np.asarray(lat, dtype=np.float64)   # descending
        self.lon = np.asarray(lon, dtype=np.float64)   # ascending
        self.z = np.arange(-200.0, 3201.0, 50.0) if z_grid is None else np.asarray(z_grid, dtype=np.float64)
        t, gh = _sorted_column(t_levels, gh_levels)
        tab = np.empty((len(self.z),) + t.shape[1:], dtype=np.float64)
        for i, zz in enumerate(self.z):
            tab[i] = _tmax_sorted(np.full(t.shape[1:], zz), t, gh)
        self.table = tab

    def at(self, lon, lat, z):
        lon = np.asarray(lon, dtype=np.float64)
        lat = np.asarray(lat, dtype=np.float64)
        z = np.asarray(z, dtype=np.float64)
        fx = np.clip((lon - self.lon[0]) / (self.lon[1] - self.lon[0]), 0, len(self.lon) - 1)
        fy = np.clip((self.lat[0] - lat) / (self.lat[0] - self.lat[1]), 0, len(self.lat) - 1)
        fz = np.clip((z - self.z[0]) / (self.z[1] - self.z[0]), 0, len(self.z) - 1)
        i0 = np.minimum(np.floor(fx).astype(np.int64), len(self.lon) - 2)
        j0 = np.minimum(np.floor(fy).astype(np.int64), len(self.lat) - 2)
        k0 = np.minimum(np.floor(fz).astype(np.int64), len(self.z) - 2)
        ax, ay, az = fx - i0, fy - j0, fz - k0
        out = np.zeros(np.broadcast(lon, lat, z).shape, dtype=np.float64)
        for dk, wk in ((0, 1 - az), (1, az)):
            for dj, wj in ((0, 1 - ay), (1, ay)):
                for di, wi in ((0, 1 - ax), (1, ax)):
                    out += wk * wj * wi * self.table[k0 + dk, j0 + dj, i0 + di]
        return out


# ---------------------------------------------------------------- snow-to-liquid ratio

def slr_at(psnow_z, snowlr_cell, ku_z=None, ku_c=None, kappa: float = 0.0, fb_lo=None, fb_hi=None,
           slr_min: float = 3.0, slr_max: float = 30.0):
    """SLR at a level (DESIGN 1.5).

    psnow_z      Psnow at the level (selects where the fallback applies)
    snowlr_cell  NBM snowlr at the cell (0 where NBM sees no snow)
    ku_z/ku_c    Kuchera SLR of Tmax above the level / above the NBM-cell height (None: no column available)
    kappa        0 or 1 (Kuchera height delta switch)
    fb_lo/fb_hi  range of non-zero NBM snowlr within 50 km (NaN/None where there is none -> [5, 20])
    """
    s = np.nan_to_num(np.asarray(snowlr_cell, dtype=np.float64), nan=0.0)
    psnow_z = np.asarray(psnow_z, dtype=np.float64)
    if kappa and ku_z is not None and ku_c is not None:
        base = s + kappa * (np.asarray(ku_z, dtype=np.float64) - np.asarray(ku_c, dtype=np.float64))
    else:
        base = s
    fb_need = (s <= 0.0) & (psnow_z > 0.0)
    if np.any(fb_need):
        ku = np.full(np.broadcast(s, psnow_z).shape, 10.0) if ku_z is None else np.asarray(ku_z, dtype=np.float64)
        lo = np.full(ku.shape, np.nan) if fb_lo is None else np.broadcast_to(np.asarray(fb_lo, dtype=np.float64), ku.shape)
        hi = np.full(ku.shape, np.nan) if fb_hi is None else np.broadcast_to(np.asarray(fb_hi, dtype=np.float64), ku.shape)
        ok = np.isfinite(lo) & np.isfinite(hi) & (hi >= lo)
        fb = np.where(ok, np.clip(ku, np.where(ok, lo, 0.0), np.where(ok, hi, 0.0)),
                      np.clip(ku, SLR_FALLBACK_LO, SLR_FALLBACK_HI))
        base = np.where(fb_need, fb, base)
    return np.clip(base, slr_min, slr_max)


def fallback_bounds(snowlr_n: np.ndarray, block: int = 6, radius_blocks: int = 5):
    """Range (min, max) of the non-zero NBM snowlr within about 50 km of each node (DESIGN 1.5 fallback) [I approximation]:
    min/max over `block` x `block` node blocks (about 10 km), then a (2 r + 1)-block square min/max filter (about +-50 km).
    Returns (lo, hi) on the node grid, NaN where no non-zero snowlr is near."""
    from scipy import ndimage
    s = np.asarray(snowlr_n, dtype=np.float64)
    ny, nx = s.shape
    py, px = (-ny) % block, (-nx) % block
    sp = np.pad(s, ((0, py), (0, px)), constant_values=0.0)
    nz = np.isfinite(sp) & (sp > 0)
    b_lo = np.where(nz, sp, np.inf).reshape(sp.shape[0] // block, block, sp.shape[1] // block, block).min(axis=(1, 3))
    b_hi = np.where(nz, sp, -np.inf).reshape(sp.shape[0] // block, block, sp.shape[1] // block, block).max(axis=(1, 3))
    size = 2 * radius_blocks + 1
    f_lo = ndimage.minimum_filter(b_lo, size=size, mode="nearest")
    f_hi = ndimage.maximum_filter(b_hi, size=size, mode="nearest")
    lo = np.repeat(np.repeat(f_lo, block, 0), block, 1)[:ny, :nx]
    hi = np.repeat(np.repeat(f_hi, block, 0), block, 1)[:ny, :nx]
    lo = np.where(np.isfinite(lo), lo, np.nan)
    hi = np.where(np.isfinite(hi), hi, np.nan)
    return lo, hi


# ---------------------------------------------------------------- wet bulb and the snow level from a profile

def esat_pa(t_c):
    """Saturation vapour pressure over water (Pa), Bolton (1980) [K]."""
    t_c = np.asarray(t_c, dtype=np.float64)
    return 611.2 * np.exp(17.67 * t_c / (t_c + 243.5))


def wet_bulb_c(t_k, rh_pct, p_pa, iters: int = 48):
    """Isobaric wet-bulb temperature (degC) from the psychrometric equation e = es(Tw) - (cp p / (eps L)) (T - Tw), solved by
    bisection (vectorised) [K]."""
    t = np.asarray(t_k, dtype=np.float64) - 273.15
    rh = np.clip(np.asarray(rh_pct, dtype=np.float64), 0.0, 100.0)
    p = np.asarray(p_pa, dtype=np.float64)
    t, rh, p = np.broadcast_arrays(t, rh, p)
    e = rh / 100.0 * esat_pa(t)
    a = CP / (EPS * LV) * p
    lo = t - 60.0
    hi = t.copy()
    for _ in range(iters):
        mid = 0.5 * (lo + hi)
        f = esat_pa(mid) - e - a * (t - mid)
        pos = f > 0
        hi = np.where(pos, mid, hi)
        lo = np.where(pos, lo, mid)
    return 0.5 * (lo + hi)


def snow_level_from_profile(t_k, rh_pct, gh_m, levels_hpa, threshold_c: float = SL_TW_C, floor: float | None = 0.0):
    """Snow level (m) from a model column (DESIGN 1.5, outside NBM): wet bulb at each pressure level, searched top-down for the
    first level warmer than `threshold_c`; the snow level is the height where Tw crosses the threshold between that level and the
    level above (linear in height). A column with no level above the threshold gets a level extrapolated below the lowest level
    at SL_EXTRAP_K_PER_M [G]; one whose top level is already warmer gets the top level's height. `floor` = 0 reproduces NBM's
    floor at 0 [V science.md section 1]; None leaves the extrapolated value.

    t_k, rh_pct, gh_m: (L, ...) in the order of `levels_hpa` (any order; sorted here by pressure, top = lowest pressure)."""
    lev = np.asarray(levels_hpa, dtype=np.float64)
    order = np.argsort(lev)  # ascending pressure = top first
    t = np.asarray(t_k, dtype=np.float64)[order]
    rh = np.asarray(rh_pct, dtype=np.float64)[order]
    gh = np.asarray(gh_m, dtype=np.float64)[order]
    p = lev[order].reshape((-1,) + (1,) * (t.ndim - 1)) * 100.0
    tw = wet_bulb_c(t, rh, p)
    L = t.shape[0]
    shape = t.shape[1:]
    sl = np.full(shape, np.nan)
    found = np.zeros(shape, dtype=bool)
    # top level warm: snow level at (or above) the top
    top_warm = tw[0] > threshold_c
    sl = np.where(top_warm, gh[0], sl)
    found |= top_warm
    for k in range(1, L):  # walk down
        hit = (~found) & (tw[k] > threshold_c)
        if np.any(hit):
            dtw = tw[k - 1] - tw[k]
            frac = np.where(np.abs(dtw) > 1e-9, (threshold_c - tw[k]) / np.where(np.abs(dtw) > 1e-9, dtw, 1.0), 0.0)
            frac = np.clip(frac, 0.0, 1.0)
            z = gh[k] + frac * (gh[k - 1] - gh[k])
            sl = np.where(hit, z, sl)
            found |= hit
    cold = ~found
    if np.any(cold):
        z = gh[-1] - (threshold_c - tw[-1]) / SL_EXTRAP_K_PER_M
        sl = np.where(cold, z, sl)
    if floor is not None:
        sl = np.maximum(sl, floor)
    return sl


# ---------------------------------------------------------------- the prototype heuristic (mode `proto`, protocol 4 b)

def proto_factor(z, z_cell, sl):
    """min(1.5, phi(z, SL) / max(phi(z_ref, SL), 0.25)), phi = smoothstep(SL - 200, SL + 100, z) [V proto/build_snow.py l.39-41,
    backtest-protocol 4 b]."""
    fz = ramp(z, sl, PROTO_W_M, PROTO_OFF_M)
    fr = np.maximum(ramp(z_cell, sl, PROTO_W_M, PROTO_OFF_M), 0.25)
    return np.minimum(1.5, fz / fr)


def lapse_factor(z, z_cell, beta_per_100m: float):
    """`lapse` mode (protocol f1, DESIGN 1.1): 1 + beta * max(dz, 0) / 100 m, dz = level height - NBM-cell height."""
    dz = np.asarray(z, dtype=np.float64) - np.asarray(z_cell, dtype=np.float64)
    return 1.0 + beta_per_100m * np.maximum(dz, 0.0) / 100.0


__all__ = [
    "smoothstep", "ramp", "psnow_at", "kuchera", "t_at_height", "tmax_above", "TmaxTable", "slr_at", "fallback_bounds",
    "esat_pa", "wet_bulb_c", "snow_level_from_profile", "proto_factor", "lapse_factor", "KU_T0",
]
