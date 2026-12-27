"""The per-step science pipeline (DESIGN 1.1; the only place science is applied) and the percentile function (DESIGN 1.6).

    compose_run(bundle, statics, cfg, windows=None, out_hours=None, pct_windows=None, *, origin=None, lift=True, lt_cache=None)
        -> Iterator[StepFields]                                                          (CONTRACTS C12)
    pct_windows(bundle, origin) -> {"24h": (start, end), "72h": (start, end)}             (CONTRACTS C6 rule)
    window_percentiles(bundle, sf_end, statics, cfg, points) -> {point_id: {"24h"|"72h": [p10, p50, p90]}} inches  (C12)
    default_out_hours(bundle, origin), run_origin(build_start), windows_covering(points, window_px)

Per internal step (dt 1/3/6 h), all internal units SI (mm, m, K, m/s), inches only at the node snow step:
 1. Q_nbm (mm over dt) on E from the bundle (NaN outside NBM).
 2. QPF adjustment by mode:
    lt_additive      inc = alpha * steady * wet * LE * F_fr * dP * dt per window, capped per window
                     (inc_w = min(inc_w, max(0, kcap * P95_w - Q_nbm)); no increment in a window with < min_wet_px wet pixels),
                     cosine-blended, Q = max(0, Q_nbm + inc). dP = LT(h - G(h, heff)) (unclipped P_orog of the residual).
    lt_ratio         R = max(P_bg + a P_LT(h), 0) / (P_bg + a P_LT(G h)), a = alpha * steady * LE * F_fr; R = 1 where not wet
                     or where P_bg + a P_LT(G h) < 0.25 P_bg; R clipped to [r_min, r_max]; blended; Q = Q_nbm * R.
                     (alpha enters as a multiplier on the LT term [I, B3 decision]: alpha = 0 gives Q = Q_nbm, so the alpha
                     sweep of the L+mode family is meaningful.)
    lt_redistribute  additive, then rescaled per heff block (block side = heff, fixed block grid on E) so each block keeps
                     NBM's mean over its finite pixels.
    clim             where wet, Q = Q_nbm * clip((C / G(C, heff))^gamma, r_min, r_max) (DESIGN 1.3b); C = cool-season mean
                     precipitation on E from `statics.clim_E` or W/.scratch/snow/clim/clim_E.npy (built by B5).
    phys0, lapse, proto, nbm_raw   Q = Q_nbm (lapse scales it per node level, proto/nbm_raw use NBM snowamt).
    wet = Q_nbm / dt > wet_qpf_mm_h and steering-level RH >= wet_rh_pct (GFS, bilinear to E, linear in time).
    LT is solved only at forcing times; the per-window LT fields (already multiplied by steady, LE, F_fr) are linearly
    interpolated in time to each internal step's midpoint (DESIGN O2).
 3. Fill outside NBM: the fill QPF gets the same adjustment on h - G(h, heff_fill) (LT modes; windows touching the feather
    band only); feather w = smoothstep(0, feather_km, edge_dist) on per-step amounts: Q = w Q_A + (1 - w) Q_B.
 4. Node QPF: area mean E -> N (C1) of w Q_A and (1 - w) Q_B over valid pixels.
 5. Snow per node level k, z_k from the DECODED geometry (C1):
      NBM side:  dS_k = Q_A,N * [Psnow(z_k) SLR(z_k) + 2 Psleet] / 25.4 (phase.psnow_at delta rule, phase.slr_at)
      fill side: dS_k = Q_B,N * f(z_k; SL_fill) * clip(Ku(Tmax above z_k), 5, 20) / 25.4, no sleet (DESIGN section 2)
      nbm_raw:   dS_k = NBM snowamt (all 9 levels equal); proto: snowamt * min(1.5, phi(z)/max(phi(z_cell), .25)), <= 12 x QPF.
 6. cum += dS (float64 accumulator; the yielded float32 is non-decreasing per node and level).
 7. At each output hour: StepFields(h, valid, cum_in, snowlevel_m, rate_mm_h, flag, lift_mm_h, window_sums, diag).

Flags (C2): 85 NBM, 170 NBM + terrain adjustment (lt_* with alpha > 0, clim, lapse with beta > 0; in lt_* modes not where LT is
off by place: open-water mask or a zero Froude factor, majority of the node's E pixels at the nearest forcing time), 255 fill
(node feather weight < 0.5), 0 no data. Nodes blanked by the C2 ocean zeroing (`statics.ocean_zero_N`) get no snow computation (cum_in 0).
`window_sums[k]` carries, besides the C12 arrays, its "start" and "end" datetimes (used by `window_percentiles`). Lift (DESIGN 1.7): S_lt of the full terrain (blended windows, linear in time), 0 where steering RH <
lift_rh_pct, NaN ("not estimated") inside the open-water mask or a range (dilated 40 km) with Fr < froude_crit / 2.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Iterable, Iterator, Sequence

import numpy as np

from . import orographic as oro
from . import phase as ph
from .bundle import InputBundle, StepFields, parse_iso, utc
from .config import LT_MODES, SnowConfig
from .grid import DEG_M, LEVELS, NODES, SOLVE, e_to_n_membership
from .grid import windows as grid_windows

FLAG_NONE, FLAG_NBM, FLAG_LT, FLAG_FILL = 0, 85, 170, 255   # C2 (same values as encode.FLAG_*)
MM_PER_IN = 25.4
SLEET_SLR = 2.0                 # NBM: sleet at a fixed 2:1 ratio [V Blend_Winter_v5.0:646-650]
PROTO_CAP_SLR = 12.0            # prototype cap: snow <= 12 x liquid [V proto/build_snow.py]
FILL_SLR = (5.0, 20.0)          # fill-side Kuchera clip (DESIGN section 2) [I]
PCT_KEYS = {"24h": ("qpf24", 24), "72h": ("qpf72", 72)}
SEAM_MIN_MM = 0.1               # [I] band pixels need >= 0.1 mm of both fill and NBM QPF for the seam ratio
NO_FORCING_LAPSE = 0.0065       # [G] K/m, Tmax-above-z stand-in from NBM t2m when a bundle has no forcing (synthetic only)


def _clim_default_path() -> Path:
    from ..common import SCRATCH_DIR
    return SCRATCH_DIR / "snow" / "clim" / "clim_E.npy"


# ---------------------------------------------------------------- time rules (DESIGN O9, CONTRACTS C4/C6)

def run_origin(build_start: datetime) -> datetime:
    """First whole UTC hour at or after the build start (DESIGN O9)."""
    t = utc(build_start)
    floor = t.replace(minute=0, second=0, microsecond=0)
    return floor if floor == t else floor + timedelta(hours=1)


def _boundaries(bundle: InputBundle) -> list[datetime]:
    if not bundle.steps:
        return []
    return [utc(bundle.steps[0].t0)] + [utc(s.t1) for s in bundle.steps]


def bundle_origin(bundle: InputBundle) -> datetime:
    """`bundle.meta["origin"]` (ISO) if B2 recorded it, else the NBM cycle time (replay rule, DESIGN 3.5)."""
    o = (bundle.meta or {}).get("origin")
    if o:
        return parse_iso(o) if isinstance(o, str) else utc(o)
    return utc(bundle.run.nbm_cycle)


def default_out_hours(bundle: InputBundle, origin: datetime) -> list[int]:
    """Output hours (DESIGN O9): hourly to origin + 36 h or the end of genuine hourly ASNOW, then 3-hourly to the first internal
    boundary >= origin + 48 h, then every NBM 6-hourly boundary to the run end; only internal step boundaries."""
    origin = utc(origin)
    cyc = utc(bundle.run.nbm_cycle)
    bset = [b for b in _boundaries(bundle) if b >= origin]
    if not bset:
        return []

    def hrs(t):
        return int(round((t - origin).total_seconds() / 3600.0))

    def lead(t):
        return int(round((t - cyc).total_seconds() / 3600.0))

    out = []
    native_end = (getattr(bundle, "meta", None) or {}).get("snow_hourly_end", 0)
    t48 = next((b for b in bset if b >= origin + timedelta(hours=48)), None)
    for b in bset:
        h = hrs(b)
        if h <= 36 or lead(b) <= native_end:
            out.append(h)
        elif t48 is not None and b <= t48:
            if lead(b) % 3 == 0:
                out.append(h)
        elif lead(b) % 6 == 0:
            out.append(h)
    return sorted(set(out))


def pct_windows(bundle: InputBundle, origin: datetime) -> dict:
    """C6: for span 24 h and 72 h, end = the first NBM percentile valid time V with V - span >= origin, start = end - span.
    Windows that end after the bundle's last step are left out.

    V is the valid time of the percentile grids the bundle actually holds (``bundle.pct[key]["valid"]``, chosen by B2 from the
    S3 listing for the same origin): NBM ``qpf72pNN`` is valid only at 00/12Z (06z cycle: f078, f090, f102 ...; 12z cycle: f072,
    f084, f096 ...) [V S3 listings 2026-10-02, B2/B3 review], so C6's "6-hourly from the NBM cycle" wording gives an end with no
    NBM 72 h percentile whenever the origin is not a 00/12Z-aligned cycle hour (every live build: 12z cycle, origin 14Z -> rule
    18Z, NBM 00Z) and `window_percentiles` then refused the window. A bundle percentile whose window does not start at/after
    the origin (bundle built for another origin) or does not end on a step boundary within the run is left out (no sums).
    Bundles without that percentile (synthetic) keep the 6-hourly rule."""
    origin = utc(origin)
    cyc = utc(bundle.run.nbm_cycle)
    last = utc(bundle.steps[-1].t1) if bundle.steps else cyc
    bset = set(_boundaries(bundle))
    held = getattr(bundle, "pct", None) or {}
    out = {}
    for key, (pkey, span) in PCT_KEYS.items():
        ent = held.get(pkey)
        if isinstance(ent, dict) and ent.get("valid") is not None:
            end = utc(ent["valid"]) if not isinstance(ent["valid"], str) else parse_iso(ent["valid"])
            if end - timedelta(hours=span) >= origin and end <= last and end in bset:
                out[key] = (end - timedelta(hours=span), end)
            continue
        k = max(0, math.ceil(((origin - cyc).total_seconds() / 3600.0 + span) / 6.0))
        end = cyc + timedelta(hours=6 * k)
        while end - timedelta(hours=span) < origin:
            end += timedelta(hours=6)
        if end <= last:
            out[key] = (end - timedelta(hours=span), end)
    return out


def feather_weight(edge_dist_km, feather_km: float = 75.0) -> np.ndarray:
    """w = smoothstep(0, feather_km, d), d = distance inside the NBM edge (0 outside): 1 deep inside NBM, 0 outside (DESIGN 1.1
    step 3)."""
    t = np.nan_to_num(np.asarray(edge_dist_km, dtype=np.float32), nan=0.0) / np.float32(feather_km)
    np.clip(t, 0.0, 1.0, out=t)
    return (t * t * (np.float32(3.0) - np.float32(2.0) * t)).astype(np.float32, copy=False)   # smoothstep(0, feather_km, d)


def windows_covering(points: Iterable[Sequence[float]], window_px: int = 512, cfg: SnowConfig | None = None) -> list[int]:
    """Indices (into grid.windows(window_px)) of every LT window holding an E pixel that can reach a point's value: the E pixels
    of the node cells of the point's 4 bilinear nodes (C1/C3) plus a 2-pixel margin. Pass the result as `compose_run(windows=)`
    and the values at those points equal a full run's (B5 backtest).

    `cfg` (keyword extension, B2/B3 review): takes `window_px` from the config and, for `lt_redistribute`, widens the margin by
    one redistribution block (the largest heff block of the config): that mode rescales whole heff blocks, so a block reaching
    into a window that does not cover the point itself changed the point's value when that window was left unsolved."""
    if cfg is not None:
        window_px = cfg.window_px
    ws = grid_windows(window_px)
    mj = mi = 0
    if cfg is not None and cfg.mode == "lt_redistribute":
        mj, mi = block_shape(max(cfg.heff_short_km, cfg.heff_long_km, cfg.heff_fill_km))
    keep = set()
    for p in points:
        lon, lat = float(p[0]), float(p[1])
        fx, fy = SOLVE.to_index([lon - 0.05, lon + 0.05], [lat + 0.04, lat - 0.04])
        i0, i1 = int(max(math.floor(fx[0]) - 2 - mi, 0)), int(min(math.ceil(fx[1]) + 2 + mi, SOLVE.nx - 1))
        j0, j1 = int(max(math.floor(fy[0]) - 2 - mj, 0)), int(min(math.ceil(fy[1]) + 2 + mj, SOLVE.ny - 1))
        for n, w in enumerate(ws):
            if w.i0 <= i1 and w.i0 + w.size - 1 >= i0 and w.j0 <= j1 and w.j0 + w.size - 1 >= j0:
                keep.add(n)
    return sorted(keep)


# ---------------------------------------------------------------- QPF adjustments (testable pieces)

def additive_increment(q_nbm_w, wet_w, a_w, alpha: float, dt_h: float, kcap: float, min_wet_px: int):
    """Capped LT increment of one window (DESIGN 1.1). a_w = steady * LE * F_fr * dP (mm/h). Returns (inc_w or None, n_wet,
    n_capped).
    None = no increment in this window (fewer than min_wet_px wet pixels, so P95 is undefined)."""
    n_wet = int(np.count_nonzero(wet_w))
    if n_wet < min_wet_px or alpha == 0.0:
        return None, n_wet, 0
    q = np.asarray(q_nbm_w, dtype=np.float32)
    p95 = float(np.percentile(q[wet_w], 95))
    inc = np.where(wet_w, np.float32(alpha * dt_h) * a_w, np.float32(0.0)).astype(np.float32)
    bound = np.maximum(np.float32(kcap * p95) - np.nan_to_num(q, nan=0.0), np.float32(0.0))
    out = np.minimum(inc, bound)
    return out, n_wet, int(np.count_nonzero(out < inc))


def ratio_factor(q_nbm_w, wet_w, ah_w, ag_w, alpha: float, dt_h: float, r_min: float, r_max: float, min_wet_px: int):
    """Guarded LT ratio R of one window (DESIGN 1.1 `lt_ratio`). ah_w / ag_w = steady * LE * F_fr * P_LT(h) / P_LT(G h) (mm/h).
    Returns (R_w or None, n_wet); None = R = 1 everywhere in the window."""
    n_wet = int(np.count_nonzero(wet_w))
    if n_wet < min_wet_px or alpha == 0.0:
        return None, n_wet
    pbg = np.nan_to_num(np.asarray(q_nbm_w, dtype=np.float64), nan=0.0) / dt_h
    num = np.maximum(pbg + alpha * ah_w, 0.0)
    den = pbg + alpha * ag_w
    guard = wet_w & (pbg >= 0.05) & (den >= 0.25 * pbg)
    r = np.where(guard, num / np.where(guard, den, 1.0), 1.0)
    r = np.where(guard, np.clip(r, r_min, r_max), 1.0)
    return r.astype(np.float32), n_wet


def ratio_unguarded(q_bg_rate, p_h, p_g, r_min: float = 0.5, r_max: float = 2.0):
    """The reference's ratio (lt_reference.py:163-165, 1e-3 mm/h denominator floor) -- kept ONLY to test that the guard fixes it."""
    pinf = np.asarray(q_bg_rate, dtype=np.float64)
    r = np.maximum(pinf + p_h, 0.0) / np.maximum(pinf + p_g, 1e-3)
    return np.clip(r, r_min, r_max)


def block_shape(heff_km: float) -> tuple[int, int]:
    """Redistribution block (rows, cols) on E: heff km on a side (E pixel size at 42.5 N for columns) [I]."""
    dy = SOLVE.dlat * DEG_M / 1000.0
    dx = SOLVE.dlon * DEG_M / 1000.0 * math.cos(math.radians(42.5))
    return max(1, int(round(heff_km / dy))), max(1, int(round(heff_km / dx)))


def block_rescale(q_adj, q_ref, by: int, bx: int) -> np.ndarray:
    """Rescale q_adj per (by x bx) block of a fixed grid anchored at (0, 0) so that each block's sum over finite pixels equals
    q_ref's (DESIGN 1.1 `lt_redistribute`); a block whose adjusted sum is 0 takes q_ref."""
    q_adj = np.asarray(q_adj, dtype=np.float64)
    q_ref = np.asarray(q_ref, dtype=np.float64)
    ny, nx = q_adj.shape
    py, px = (-ny) % by, (-nx) % bx
    valid = np.isfinite(q_adj) & np.isfinite(q_ref)
    a = np.pad(np.where(valid, q_adj, 0.0), ((0, py), (0, px)))
    r = np.pad(np.where(valid, q_ref, 0.0), ((0, py), (0, px)))
    shp = (a.shape[0] // by, by, a.shape[1] // bx, bx)
    sa = a.reshape(shp).sum(axis=(1, 3))
    sr = r.reshape(shp).sum(axis=(1, 3))
    fac = np.where(sa > 0, sr / np.where(sa > 0, sa, 1.0), np.nan)
    f = np.repeat(np.repeat(fac, by, 0), bx, 1)[:ny, :nx]
    out = np.where(np.isfinite(f), q_adj * np.nan_to_num(f), q_ref)
    return np.where(valid, out, q_adj).astype(np.float32)


def clim_ratio(c_e, c_smooth, gamma: float, r_min: float, r_max: float) -> np.ndarray:
    """clip((C / G(C, heff))^gamma, r_min, r_max) (DESIGN 1.3b); 1 where C or G(C) is not positive."""
    c = np.asarray(c_e, dtype=np.float64)
    g = np.asarray(c_smooth, dtype=np.float64)
    ok = (c > 0) & (g > 0)
    r = np.where(ok, (np.where(ok, c, 1.0) / np.where(ok, g, 1.0)) ** gamma, 1.0)
    return np.clip(r, r_min, r_max).astype(np.float32)


def terrain_adjusted(cfg: SnowConfig) -> bool:
    """Does the mode change NBM's QPF for terrain (flag 170 inside NBM)?"""
    if cfg.mode in LT_MODES:
        return cfg.alpha > 0
    if cfg.mode == "clim":
        return True
    if cfg.mode == "lapse":
        return cfg.lapse_beta_per_100m > 0
    return False


# ---------------------------------------------------------------- forcing-time state

@dataclass
class _FState:
    valid: datetime
    lead_h: float
    forcing: object
    rh_E: np.ndarray                    # steering-level RH on E (%)
    ow_E: np.ndarray                    # open-water convection mask (True = LT off)
    lt_off_E: np.ndarray                # LT off by place: open-water mask or a zero Froude factor (flag 85, not 170, in LT modes)
    nan_E: np.ndarray                   # lift "not estimated" mask (open water or blocked range)
    S_E: np.ndarray | None              # blended S_lt of the full terrain (mm/h), before the RH and NaN masks
    win: dict                           # window index -> {"a", "af", "ah", "ag", "afh", "afg"} float32 arrays (mm/h)
    froude: dict
    steady: dict                        # window index -> (st, steady factor)
    ow_info: dict
    lt_s: float
    tmax: object = None                 # phase.TmaxTable (GFS column), lazily
    tmax_fill: object = None            # phase.TmaxTable (fill column), lazily
    sl_fill: np.ndarray | None = None   # fill-model snow level on the forcing grid (m), lazily


def _lerp(a, b, m):
    """(1 - m) a + m b with one output allocation (inputs untouched)."""
    if a is None:
        return b
    if b is None or m <= 0.0:
        return a
    if m >= 1.0:
        return b
    out = np.multiply(a, np.float32(1.0 - m), dtype=np.float32)
    out += np.float32(m) * b
    return out


class _Composer:
    def __init__(self, bundle: InputBundle, statics, cfg: SnowConfig, windows, origin, lift: bool, lt_cache):
        self.b = bundle
        self.st = statics
        self.cfg = cfg
        self.origin = utc(origin)
        self.cyc = utc(bundle.run.nbm_cycle)
        self.lt = cfg.mode in LT_MODES
        self.forcings = sorted(bundle.forcing, key=lambda f: utc(f.valid))
        self.lift = bool(lift) and bool(self.forcings)
        if self.lt and not self.forcings:
            raise ValueError(f"mode {cfg.mode} needs forcing (bundle.forcing is empty)")
        self.ws = grid_windows(cfg.window_px)
        self.solve_set = self._window_set(windows)
        self.lt_cache = lt_cache
        self.zlo1 = np.asarray(statics.zlo_N, dtype=np.float32).ravel()
        self.zhi1 = np.asarray(statics.zhi_N, dtype=np.float32).ravel()
        self.zcell_N = np.asarray(statics.z_cell_N, dtype=np.float32)
        # nodes the C2 ocean zeroing blanks in every PNG get no snow computation (cum_in stays 0 there; no land point's
        # bilinear support reaches them) [I]
        oz = getattr(statics, "ocean_zero_N", None)
        self.land1 = (np.ones(NODES.shape, bool) if oz is None else ~np.asarray(oz, dtype=bool)).ravel()
        nbm_mask = np.asarray(bundle.nbm_mask, dtype=bool)
        self.nbm_mask = nbm_mask
        self.w_E = feather_weight(bundle.edge_dist_km, cfg.feather_km)
        self.w_E = np.where(nbm_mask, self.w_E, np.float32(0.0)).astype(np.float32)
        # windows that need the fill-side residual solve: any pixel with w < 1
        need = self.w_E < 1.0
        self.fill_windows = {n for n in self.solve_set if need[self.ws[n].slices].any()}
        band = (np.asarray(bundle.edge_dist_km) > 0) & (np.asarray(bundle.edge_dist_km) < cfg.feather_km) & nbm_mask
        self.band_idx = np.flatnonzero(band)
        self.states: dict[int, _FState] = {}
        self._res: dict[float, np.ndarray] = {}
        self._clim = None
        self._clim_s: dict[float, np.ndarray] = {}
        self.node_lon = None
        self.node_lat = None
        self.timing = {"lt": 0.0, "step": 0.0, "nodes": 0.0}
        self._wts: dict[int, np.ndarray] = {}
        self._node_cnt = None

    # -- windows
    def _window_set(self, windows) -> list[int]:
        if windows is None:
            return list(range(len(self.ws)))
        out = []
        for w in windows:
            if isinstance(w, (int, np.integer)):
                if not 0 <= int(w) < len(self.ws):
                    raise ValueError(f"window index {w} out of range 0..{len(self.ws) - 1}")
                out.append(int(w))
            else:
                hit = [n for n, x in enumerate(self.ws) if (x.j0, x.i0, x.size) == (w.j0, w.i0, w.size)]
                if not hit:
                    raise ValueError(f"window {w} is not one of grid.windows({self.cfg.window_px})")
                out.append(hit[0])
        return sorted(set(out))

    def weight(self, n: int) -> np.ndarray:
        w = self._wts.get(n)
        if w is None:
            w = self.ws[n].weight().astype(np.float32)
            self._wts[n] = w
        return w

    # -- statics caches
    def residual(self, heff_km: float) -> np.ndarray:
        key = round(float(heff_km), 6)
        r = self._res.get(key)
        if r is None:
            r = self.st.residual(key)
            r.setflags(write=False)
            self._res[key] = r
        return r

    def clim(self, heff_km: float):
        if self._clim is None:
            c = getattr(self.st, "clim_E", None)
            if c is None:
                p = _clim_default_path()
                if not p.exists():
                    raise FileNotFoundError(f"mode clim needs the climatology {p} (float32 (1876, 1841), mm; built by B5)")
                c = np.load(p, mmap_mode="r")
            if tuple(np.shape(c)) != SOLVE.shape:
                raise ValueError(f"clim_E shape {np.shape(c)} != {SOLVE.shape}")
            self._clim = np.asarray(c, dtype=np.float32)
        key = round(float(heff_km), 6)
        if key not in self._clim_s:
            from .dem import smooth_fwhm
            self._clim_s[key] = clim_ratio(self._clim, smooth_fwhm(self._clim, key), self.cfg.clim_gamma, self.cfg.r_min,
                                           self.cfg.r_max)
        return self._clim_s[key]

    # -- forcing bracket
    def bracket(self, t: datetime):
        """(i0, i1, m) with forcing[i0].valid <= t <= forcing[i1].valid (clamped at the ends)."""
        fs = self.forcings
        t = utc(t)
        if t <= utc(fs[0].valid):
            return 0, 0, 0.0
        if t >= utc(fs[-1].valid):
            n = len(fs) - 1
            return n, n, 0.0
        for i in range(len(fs) - 1):
            a, b = utc(fs[i].valid), utc(fs[i + 1].valid)
            if a <= t <= b:
                m = (t - a).total_seconds() / max((b - a).total_seconds(), 1.0)
                return i, i + 1, m
        raise AssertionError("unreachable")

    def node_frac(self, mask_E: np.ndarray) -> np.ndarray:
        """Fraction of each node cell's E pixels (C1 membership) where `mask_E` holds, float32 (1001, 1151)."""
        if self._node_cnt is None:
            self._node_cnt = np.maximum(_node_sum(np.ones(SOLVE.shape, np.float32)), np.float32(1.0))
        return _node_sum(np.asarray(mask_E, dtype=np.float32)) / self._node_cnt

    def nearest_forcing(self, t: datetime) -> int:
        i0, i1, m = self.bracket(t)
        return i1 if m >= 0.5 else i0

    def state(self, i: int) -> _FState:
        s = self.states.get(i)
        if s is None:
            s = self._compute_state(i)
            self.states[i] = s
        return s

    def evict_before(self, i: int) -> None:
        for k in [k for k in self.states if k < i]:
            del self.states[k]

    def _solve_key(self, i, n, heff, heff_fill, do_res):
        c = self.cfg
        return ("lt", i, n, c.tau_c, c.tau_f, c.nm, c.steer, round(heff, 6), round(heff_fill, 6), c.window_px, self.lift,
                bool(do_res), c.mode == "lt_ratio", n in self.fill_windows)

    def _compute_state(self, i: int) -> _FState:
        t0 = time.perf_counter()
        f = self.forcings[i]
        cfg = self.cfg
        valid = utc(f.valid)
        lead = (valid - self.cyc).total_seconds() / 3600.0
        grid = oro.ForcingGrid.of(f)
        _, _, _, rh = oro.steering_fields(f, cfg.steer)
        rh_E = grid.to_E(rh)
        ow_E, ow_info = oro.openwater_mask(f, cfg)
        has_ranges = bool(np.asarray(self.st.ranges.get("ids", [])).size) and bool((np.asarray(self.st.ranges["labels"]) > 0).any())
        froude = oro.froude_numbers(f, self.st, cfg) if has_ranges else {}
        blocked = oro.blocked_mask(froude, self.st, cfg) if has_ranges else np.zeros(SOLVE.shape, bool)
        ffr = oro.froude_factor(froude, self.st, cfg) if (has_ranges and self.lt) else None
        fac_E = (~ow_E).astype(np.float32)
        if ffr is not None:
            fac_E *= ffr
            del ffr
        heff = cfg.heff_km(lead)
        do_res = self.lt and cfg.alpha != 0.0
        res = self.residual(heff) if do_res else None
        res_fill = self.residual(cfg.heff_fill_km) if (do_res and self.fill_windows) else None
        ratio = cfg.mode == "lt_ratio"
        h_E = self.st.h_E
        win = {}
        steady = {}
        S_E = np.zeros(SOLVE.shape, dtype=np.float32) if self.lift else None
        for n in self.solve_set:
            w = self.ws[n]
            sl = w.slices
            wf = oro.window_forcing(f, oro.window_box(w), cfg, lat_c=w.lat_c)
            stf = oro.steadiness(wf.st, cfg.steady_lo, cfg.steady_hi) if cfg.steady else 1.0
            steady[n] = (wf.st, stf)
            if not do_res and not self.lift:
                continue
            key = self._solve_key(i, n, heff, cfg.heff_fill_km, do_res)
            sol = self.lt_cache.get(key) if self.lt_cache is not None else None
            if sol is None:
                resids = []
                if do_res:
                    resids.append(res)
                    if n in self.fill_windows:
                        resids.append(res_fill)
                sol = oro.solve_window(w, wf, cfg, h_E, resids, lift=self.lift, full_precip=(do_res and ratio))
                if self.lt_cache is not None:
                    self.lt_cache[key] = sol
            if self.lift:
                S_E[sl] += self.weight(n) * sol["S"]
            if not do_res:
                continue
            fac = (np.float32(stf) * fac_E[sl]).astype(np.float32)
            d = {}
            dp = sol["dP"][0]
            if ratio:
                d["ah"] = fac * sol["P_h"]
                d["ag"] = fac * (sol["P_h"] - dp)
            else:
                d["a"] = fac * dp
            if n in self.fill_windows:
                dpf = sol["dP"][1]
                if ratio:
                    d["afh"] = d["ah"]
                    d["afg"] = fac * (sol["P_h"] - dpf)
                else:
                    d["af"] = fac * dpf
            win[n] = d
        nan_E = ow_E | blocked
        lt_off_E = ~(fac_E > 0)
        del fac_E
        s = _FState(valid=valid, lead_h=lead, forcing=f, rh_E=rh_E, ow_E=ow_E, lt_off_E=lt_off_E, nan_E=nan_E, S_E=S_E, win=win,
                    froude=froude, steady=steady, ow_info=ow_info, lt_s=time.perf_counter() - t0)
        self.timing["lt"] += s.lt_s
        return s

    # -- per-step QPF on E
    def _wet(self, q, ok, dt, rh):
        cfg = self.cfg
        with np.errstate(invalid="ignore"):
            wet = q > np.float32(cfg.wet_qpf_mm_h * dt)      # NaN -> False
        wet &= ok
        if rh is not None:
            wet &= rh >= cfg.wet_rh_pct
        return wet

    def adjust(self, q, ok, dt, tm, lead_mid, side: str, diag: dict):
        """Adjusted QPF on E for one side ("nbm" or "fill"). q has NaN where not ok."""
        cfg = self.cfg
        mode = cfg.mode
        if mode == "clim":
            i0, i1, m = self.bracket(tm) if self.forcings else (None, None, 0.0)
            rh = _lerp(self.state(i0).rh_E, self.state(i1).rh_E, m) if self.forcings else None
            wet = self._wet(q, ok, dt, rh)
            r = self.clim(cfg.heff_km(lead_mid))
            out = q.copy()
            np.multiply(q, r, out=out, where=wet)
            return out
        if mode not in LT_MODES or cfg.alpha == 0.0:
            return q          # already >= 0 with NaN where not ok
        i0, i1, m = self.bracket(tm)
        s0, s1 = self.state(i0), self.state(i1)
        rh = _lerp(s0.rh_E, s1.rh_E, m)
        wet = self._wet(q, ok, dt, rh)
        del rh
        qz = np.nan_to_num(q, nan=0.0)
        wet_px, capped = [], 0
        if mode == "lt_ratio":
            R = np.zeros(SOLVE.shape, dtype=np.float32)
            wsum = np.zeros(SOLVE.shape, dtype=np.float32)
            kh, kg = ("ah", "ag") if side == "nbm" else ("afh", "afg")
            for n in self.solve_set:
                if side == "fill" and n not in self.fill_windows:
                    continue
                w = self.ws[n]
                sl = w.slices
                d0, d1 = s0.win.get(n), s1.win.get(n)
                if d0 is None or d1 is None:
                    continue
                ah = _lerp(d0[kh], d1[kh], m)
                ag = _lerp(d0[kg], d1[kg], m)
                r, nw = ratio_factor(qz[sl], wet[sl], ah, ag, cfg.alpha, dt, cfg.r_min, cfg.r_max, cfg.min_wet_px)
                wet_px.append(nw)
                wt = self.weight(n)
                R[sl] += wt * (1.0 if r is None else r)
                wsum[sl] += wt
            R += 1.0
            R -= wsum                        # unsolved windows contribute R = 1
            del wsum
            out = qz
            out *= R
            out[~ok] = np.nan
        else:
            inc = np.zeros(SOLVE.shape, dtype=np.float32)
            ka = "a" if side == "nbm" else "af"
            for n in self.solve_set:
                if side == "fill" and n not in self.fill_windows:
                    continue
                w = self.ws[n]
                sl = w.slices
                d0, d1 = s0.win.get(n), s1.win.get(n)
                if d0 is None or d1 is None:
                    continue
                a = _lerp(d0[ka], d1[ka], m)
                iw, nw, nc = additive_increment(q[sl], wet[sl], a, cfg.alpha, dt, cfg.kcap,
                                                cfg.min_wet_px)
                wet_px.append(nw)
                capped += nc
                if iw is None:
                    continue
                inc[sl] += self.weight(n) * iw
            out = qz + inc
            del inc
            np.maximum(out, 0.0, out=out)
            out[~ok] = np.nan
            if mode == "lt_redistribute":
                hk = cfg.heff_km(lead_mid) if side == "nbm" else cfg.heff_fill_km
                by, bx = block_shape(hk)
                out = block_rescale(out, q, by, bx)
        if side == "nbm":
            diag["wet_px"] = wet_px
            diag["capped_px"] = capped
        return out

    # -- node phase
    def node_coords(self, idx):
        if self.node_lon is None:
            self.node_lon = NODES.lons
            self.node_lat = NODES.lats
        return self.node_lon[idx % NODES.nx], self.node_lat[idx // NODES.nx]

    def tmax_tables(self, s: _FState, fill: bool):
        f = s.forcing
        if not fill:
            if s.tmax is None:
                s.tmax = ph.TmaxTable(f.t_k, f.gh_m, f.lat, f.lon)
            return s.tmax
        if s.tmax_fill is None:
            if f.fill_levels_hpa is not None and f.fill_t_k is not None:
                s.tmax_fill = ph.TmaxTable(f.fill_t_k, f.fill_gh_m, f.lat, f.lon)
            else:
                s.tmax_fill = self.tmax_tables(s, False)
        return s.tmax_fill

    def fill_snow_level(self, s: _FState) -> np.ndarray:
        if s.sl_fill is None:
            f = s.forcing
            if f.fill_levels_hpa is not None and f.fill_t_k is not None:
                s.sl_fill = ph.snow_level_from_profile(f.fill_t_k, f.fill_rh_pct, f.fill_gh_m, f.fill_levels_hpa, floor=None)
            else:  # fill_source gfs: the GFS column [I]
                s.sl_fill = ph.snow_level_from_profile(f.t_k, f.rh_pct, f.gh_m, f.levels_hpa, floor=None)
        return s.sl_fill


# ---------------------------------------------------------------- compose_run

def compose_run(bundle: InputBundle, statics, cfg: SnowConfig, windows=None, out_hours=None, pct_windows=None, *,
                origin: datetime | None = None, lift: bool = True, lt_cache: dict | None = None) -> Iterator[StepFields]:
    """Stream StepFields per output hour (CONTRACTS C12, DESIGN O11). One step's arrays in memory at a time.

    windows      None = all LT windows; else indices (or Window objects) of grid.windows(cfg.window_px) to solve (others add
                 nothing: R = 1 / inc = 0). Values are exact only where every covering window is solved (`windows_covering`).
    out_hours    hours since origin to yield (default `default_out_hours`); each must be an internal step boundary.
    pct_windows  {"24h"|"72h": (start, end)} to sum into `window_sums` (default: the C6 rule, `pct_windows()`); {} disables.
                 Window end hours are always yielded (added to out_hours).
    origin       keyword extension of C12: default `bundle.meta["origin"]`, else the NBM cycle (replays).
    lift         compute the lift field (needs forcing); False skips the extra LT work (backtest).
    lt_cache     optional dict reused across calls on the same bundle: per (forcing, window, solve parameters) LT solves, so
                 configs that differ only in post-factors (alpha, Froude handling, kcap, phase ...) solve once (DESIGN 1.2).
    """
    origin = utc(origin) if origin is not None else bundle_origin(bundle)
    return _run(bundle, statics, cfg, windows, out_hours, pct_windows, origin, lift, lt_cache)


def _run(bundle, statics, cfg, windows, out_hours, pct_w, origin, lift, lt_cache):
    C = _Composer(bundle, statics, cfg, windows, origin, lift, lt_cache)
    bounds = _boundaries(bundle)
    if origin not in bounds:
        raise ValueError(f"origin {origin.isoformat()} is not an internal step boundary of the bundle")
    if pct_w is None:
        pct_w = pct_windows(bundle, origin)
    pct_w = {k: (utc(a), utc(b)) for k, (a, b) in (pct_w or {}).items()}
    hours = set(default_out_hours(bundle, origin) if out_hours is None else [int(h) for h in out_hours])
    for k, (a, b) in pct_w.items():
        if a < origin or b not in bounds:
            raise ValueError(f"pct window {k} {a}..{b} must start at/after origin and end on a step boundary")
        hours.add(int(round((b - origin).total_seconds() / 3600.0)))
    for h in hours:
        if h < 0 or origin + timedelta(hours=h) not in bounds:
            raise ValueError(f"output hour {h} (origin + {h} h) is not an internal step boundary")
    want = {origin + timedelta(hours=h): h for h in sorted(hours)}
    t_end = max(want) if want else origin
    return _iterate(C, bundle, origin, want, t_end, pct_w)


def _iterate(C: _Composer, bundle, origin, want, t_end, pct_w):
    cfg = C.cfg
    cum = np.zeros((LEVELS, NODES.ny, NODES.nx), dtype=np.float64)
    q_int = np.zeros(NODES.shape, dtype=np.float64)    # node QPF since the last output
    h_int = 0.0
    seam_f = np.zeros(C.band_idx.size)
    seam_n = np.zeros(C.band_idx.size)
    sums = {k: {"q_nbm_mm": np.zeros(NODES.shape), "q_mm": np.zeros(NODES.shape), "start": a, "end": b}
            for k, (a, b) in pct_w.items()}
    snaps: dict = {}     # window start -> cum at that time (ds over a window = cum(end) - cum(start); one copy per start)
    prev_sl = None

    h0_done = False
    for si_loader in bundle.steps:
        t0, t1 = utc(si_loader.t0), utc(si_loader.t1)
        if t1 < origin:
            continue
        replay_h0 = (t0 == origin) and (origin in want) and not h0_done
        if t1 > t_end and not replay_h0:
            break
        ts = time.perf_counter()
        si = si_loader.load()
        res = _step(C, si, prev_sl)
        del si  # release the input rasters before encoding or loading another step
        C.timing["step"] += time.perf_counter() - ts
        mid_sl = prev_sl if cfg.mode == "nbm_raw" and h_int == 3 and t1 - t0 == timedelta(hours=3) else None
        prev_sl = res["sl_A"]
        if t1 == origin:          # the step ending at origin: rate for h = 0 only
            if origin in want:
                h0_done = True
                yield _fields(C, want[origin], origin, cum, res["q_N"] / max(res["dt"], 1e-9), res, None, {})
            continue
        if replay_h0:             # replay: origin = first step start; snow level and flag from this first step
            h0_done = True
            yield _fields(C, want[origin], origin, cum, np.zeros(NODES.shape), res, None, {})
            if t1 > t_end:
                break
        # accumulate (window-start snapshots are taken first, before this step's increment)
        for k, d in sums.items():
            if t0 == d["start"] and d["start"] not in snaps:
                snaps[d["start"]] = cum.copy()
        cum += res["dS"]
        q_int += res["q_N"]
        h_int += res["dt"]
        if C.band_idx.size and res.get("band_fill") is not None:
            qf = res["band_fill"]
            qn = res["band_nbm"]
            seam_f += np.nan_to_num(qf)
            seam_n += np.nan_to_num(qn)
        for k, d in sums.items():
            if t0 >= d["start"] and t1 <= d["end"]:
                d["q_nbm_mm"] += res["q_nbm_N"]
                d["q_mm"] += res["q_N"]
        if t1 in want:
            ws = {}
            for k, d in sums.items():
                if t1 == d["end"]:
                    ws[k] = {"q_nbm_mm": d["q_nbm_mm"].astype(np.float32), "q_mm": d["q_mm"].astype(np.float32),
                             "ds_in": (cum - snaps[d["start"]]).astype(np.float32), "start": d["start"], "end": d["end"]}
            for st_ in [a for a in snaps if all(d["end"] <= t1 or d["start"] != a for d in sums.values())]:
                del snaps[st_]   # no open window starts there any more
            rate = q_int / max(h_int, 1e-9)
            seam = None
            if seam_f.size:
                ok = (seam_f >= SEAM_MIN_MM) & (seam_n >= SEAM_MIN_MM)
                if ok.any():
                    seam = float(np.median(seam_f[ok] / seam_n[ok]))
            sf = _fields(C, want[t1], t1, cum, rate, res, ws or None, {"seam_ratio": seam})
            # Six-hour ASNOW spans two three-hour steps here. Preserve the actual
            # intermediate NBM level for validation, never infer it from the total.
            sf.mid_snowlevel_m = mid_sl
            del res  # the increments have been accumulated into sf
            yield sf
            del sf, ws, rate
            q_int[:] = 0.0
            h_int = 0.0
            seam_f[:] = 0.0
            seam_n[:] = 0.0
        else:
            del res
        if t1 >= t_end:
            break
        if C.forcings:
            C.evict_before(C.bracket(t1)[0])


class _Levels:
    """z_k = zlo + (zhi - zlo) k / 8 (C1, decoded geometry) for a node chunk, computed on demand: `z2[:, idx]` -> (9, n)."""

    _K = (np.arange(LEVELS, dtype=np.float64) / (LEVELS - 1))[:, None]

    def __init__(self, zlo1, zhi1):
        self.zlo1, self.zhi1 = zlo1, zhi1

    def __getitem__(self, key):
        idx = key[1]
        lo = self.zlo1[idx].astype(np.float64)
        return (lo[None] + (self.zhi1[idx].astype(np.float64) - lo)[None] * self._K).astype(np.float32)


NODE_CHUNK = 65536   # nodes per vectorised phase chunk (bounds the (9, n) temporaries; peak RSS, DESIGN O12)


def _chunks(idx: np.ndarray):
    for a in range(0, idx.size, NODE_CHUNK):
        yield idx[a:a + NODE_CHUNK]


_SUMOPS: list = []


def _node_sum(a: np.ndarray) -> np.ndarray:
    """Sum of the E pixels of each node cell (C1 membership, grid.e_to_n_membership), float32 (1001, 1151): R @ a @ Ct with
    sparse 0/1 row and column membership matrices (about 10x faster than np.add.reduceat here)."""
    if not _SUMOPS:
        import scipy.sparse as sp
        noc, nor = e_to_n_membership()
        R = sp.csr_matrix((np.ones(SOLVE.ny, np.float32), (nor, np.arange(SOLVE.ny))), shape=(NODES.ny, SOLVE.ny))
        Ct = sp.csr_matrix((np.ones(SOLVE.nx, np.float32), (np.arange(SOLVE.nx), noc)), shape=(SOLVE.nx, NODES.nx))
        _SUMOPS.append((R, Ct))
    R, Ct = _SUMOPS[0]
    return np.asarray((R @ np.asarray(a, dtype=np.float32)) @ Ct, dtype=np.float32)


def _masked_means(mask: np.ndarray, fields: list) -> list[np.ndarray]:
    """E -> N area means (C1) of each field over the pixels where `mask` holds; NaN where a node cell has none. Same result as
    grid.area_mean_e_to_n(where(mask, f, nan), nan="ignore") for finite f (float32 sums)."""
    cnt = _node_sum(mask.astype(np.float32))
    good = cnt > 0
    inv = np.where(good, 1.0 / np.where(good, cnt, 1.0), np.nan).astype(np.float32)
    return [_node_sum(np.where(mask, np.asarray(f, dtype=np.float32), np.float32(0.0))) * inv for f in fields]


def _clean(a, mask) -> np.ndarray:
    """float32 copy of a step array with negatives -> 0 and NaN outside `mask` (None: keep the array's own NaN)."""
    out = np.array(a, dtype=np.float32)
    np.maximum(out, 0.0, out=out)      # NaN stays NaN
    if mask is not None:
        out[~mask] = np.nan
    return out


def _step(C: _Composer, si, prev_sl) -> dict:
    """All per-step science for one internal step. Returns node fields (N) and a few E diagnostics."""
    cfg = C.cfg
    dt = si.dt_h
    t0, t1 = utc(si.t0), utc(si.t1)
    tm = t0 + (t1 - t0) / 2
    lead_mid = (tm - C.cyc).total_seconds() / 3600.0
    diag = {}
    q_nbm = _clean(si.qpf_mm, C.nbm_mask)          # E float32, >= 0, NaN where not NBM
    nbm_ok = ~np.isnan(q_nbm)
    q_A = C.adjust(q_nbm, nbm_ok, dt, tm, lead_mid, "nbm", diag)
    q_fill = None
    fill_ok = np.zeros(SOLVE.shape, dtype=bool)
    q_B = None
    if si.qpf_fill_mm is not None:
        q_fill = _clean(si.qpf_fill_mm, None)
        fill_ok = ~np.isnan(q_fill)
        if fill_ok.any():
            q_B = C.adjust(q_fill, fill_ok, dt, tm, lead_mid, "fill", {}) if (cfg.mode in LT_MODES) else q_fill
    # feather weight per pixel: w where both sides exist, 1 where only NBM, 0 where only the fill (or nothing)
    w = nbm_ok.astype(np.float32)
    both = nbm_ok & fill_ok
    np.copyto(w, C.w_E, where=both)
    del both
    valid = nbm_ok | fill_ok
    raw_snow = cfg.mode in ("nbm_raw", "proto")
    if raw_snow and si.nbm_snowamt_in is None:
        raise ValueError(f"mode {cfg.mode} needs nbm_snowamt_in in the bundle")
    i_near = C.nearest_forcing(t1) if C.forcings else None
    s_near = C.state(i_near) if i_near is not None else None     # (LT/lift work is timed under "lt")
    tn = time.perf_counter()
    a_E = np.nan_to_num(q_A, nan=0.0, copy=(q_A is q_nbm))
    a_E *= w
    del q_A
    if q_B is not None:
        b_E = np.nan_to_num(q_B, nan=0.0, copy=(q_B is q_fill))
        b_E *= (1.0 - w)
        del q_B
    else:
        b_E = np.zeros(SOLVE.shape, np.float32)
    vfields = [a_E, b_E, w]
    if raw_snow:
        sa = np.nan_to_num(np.asarray(si.nbm_snowamt_in, dtype=np.float32), nan=0.0)
        np.maximum(sa, 0.0, out=sa)
        sa *= w
        qw = np.nan_to_num(q_nbm, nan=0.0)
        qw *= w
        vfields += [sa, qw]
    V = _masked_means(valid, vfields)
    del a_E, b_E, vfields
    afields = [q_nbm, si.psnow, si.psleet, si.snowlvl_m] + ([] if C.forcings else [si.t2m_c])
    A = _masked_means(nbm_ok, afields)
    slr_E = np.asarray(si.snowlr)
    slr_N = np.nan_to_num(_masked_means(nbm_ok & (slr_E > 0), [slr_E])[0])
    qA_N = np.nan_to_num(V[0]).astype(np.float64)
    qB_N = np.nan_to_num(V[1]).astype(np.float64)
    w_N = V[2]
    snow_N = qraw_N = t2m_N = None
    if raw_snow:
        snow_N, qraw_N = np.nan_to_num(V[3]), np.nan_to_num(V[4])
    q_nbm_N, ps_N, psl_N, slA_N = A[0], A[1], A[2], A[3]
    if not C.forcings:
        t2m_N = A[4]
    del V, A
    dS = np.zeros((LEVELS,) + NODES.shape, dtype=np.float32)
    d2 = dS.reshape(LEVELS, -1)
    z2 = _Levels(C.zlo1, C.zhi1)
    zc1 = C.zcell_N.ravel()

    # ---- NBM side
    if cfg.mode == "nbm_raw":
        dS += np.where(C.land1.reshape(NODES.shape), snow_N, 0.0)[None, :, :].astype(np.float32)
    elif cfg.mode == "proto":
        idx = np.flatnonzero((snow_N.ravel() > 0) & C.land1)
        sl1 = slA_N.ravel()
        ps1 = prev_sl.ravel() if prev_sl is not None else None
        for c in _chunks(idx):
            sl_mean = sl1[c]
            if ps1 is not None:
                sl_mean = np.where(np.isfinite(ps1[c]), 0.5 * (sl_mean + ps1[c]), sl_mean)
            fac = ph.proto_factor(z2[:, c], zc1[c][None], sl_mean[None])
            v = np.minimum(snow_N.ravel()[c][None] * fac, PROTO_CAP_SLR * qraw_N.ravel()[c][None] / MM_PER_IN)
            d2[:, c] = np.nan_to_num(v)
    else:
        idx = np.flatnonzero((qA_N.ravel() > 0) & C.land1)
        fb = None
        q1, pc1, psl1, sl1, src1 = qA_N.ravel(), ps_N.ravel(), psl_N.ravel(), slA_N.ravel(), slr_N.ravel()
        tab = C.tmax_tables(s_near, fill=False) if s_near is not None else None
        for c in _chunks(idx):
            z = z2[:, c]
            zc = zc1[c][None]
            psl = np.nan_to_num(psl1[c])[None]
            Ps = np.nan_to_num(ph.psnow_at(z, zc, np.nan_to_num(pc1[c])[None], psl, sl1[c][None], cfg.ramp_w_m,
                                           cfg.ramp_offset_m))
            src = src1[c][None]
            need_fb = (src <= 0) & (Ps > 0)
            ku_z = ku_c = lo = hi = None
            if cfg.kuchera or need_fb.any():
                lon, lat = C.node_coords(c)
                if tab is not None:
                    ku_z = ph.kuchera(tab.at(lon[None], lat[None], z))
                    ku_c = ph.kuchera(tab.at(lon, lat, zc[0]))[None]
                else:   # synthetic bundles without forcing only [G]
                    tk = np.nan_to_num(t2m_N.ravel()[c], nan=0.0)[None] + 273.15
                    ku_z = ph.kuchera(tk - NO_FORCING_LAPSE * (z - zc))
                    ku_c = ph.kuchera(tk)
                if need_fb.any():
                    if fb is None:
                        flo, fhi = ph.fallback_bounds(slr_N)
                        fb = (flo.ravel(), fhi.ravel())
                    lo, hi = fb[0][c][None], fb[1][c][None]
            slr = ph.slr_at(Ps, src, ku_z, ku_c, 1.0 if cfg.kuchera else 0.0, lo, hi, cfg.slr_min, cfg.slr_max)
            q = q1[c][None]
            if cfg.mode == "lapse":
                q = q * ph.lapse_factor(z, zc, cfg.lapse_beta_per_100m)
            d2[:, c] = q * (Ps * slr + SLEET_SLR * psl) / MM_PER_IN
    # ---- fill side
    idxb = np.flatnonzero((qB_N.ravel() > 0) & C.land1)
    if idxb.size:
        if s_near is None:
            raise ValueError("fill QPF present but the bundle has no forcing (fill phase needs a model column)")
        grid = oro.ForcingGrid.of(s_near.forcing)
        sl_B_grid = C.fill_snow_level(s_near)
        tab = C.tmax_tables(s_near, fill=True)
        qb1 = qB_N.ravel()
        for c in _chunks(idxb):
            lon, lat = C.node_coords(c)
            slb = grid.sample(sl_B_grid, lon, lat)
            z = z2[:, c]
            Ps = ph.ramp(z, slb[None], cfg.ramp_w_m, cfg.ramp_offset_m)
            slr = np.clip(np.clip(ph.kuchera(tab.at(lon[None], lat[None], z)), *FILL_SLR), cfg.slr_min, cfg.slr_max)
            d2[:, c] += qb1[c][None] * Ps * slr / MM_PER_IN
    C.timing["nodes"] += time.perf_counter() - tn
    np.nan_to_num(dS, copy=False)
    np.maximum(dS, 0.0, out=dS)
    return {"dt": dt, "t1": t1, "dS": dS, "q_N": qA_N + qB_N, "q_nbm_N": q_nbm_N.astype(np.float64), "w_N": w_N,
            "sl_A": slA_N, "s_near": s_near, "diag": diag,
            "band_fill": None if q_fill is None else q_fill.ravel()[C.band_idx],
            "band_nbm": q_nbm.ravel()[C.band_idx]}


def _fields(C: _Composer, h: int, valid: datetime, cum, rate, res, window_sums, extra: dict) -> StepFields:
    cfg = C.cfg
    w_N = res["w_N"]
    has = np.isfinite(w_N)
    wv = np.nan_to_num(w_N)
    flag = np.full(NODES.shape, FLAG_NONE, dtype=np.uint8)
    flag[has & (wv >= 0.5)] = FLAG_LT if terrain_adjusted(cfg) else FLAG_NBM
    if cfg.mode in LT_MODES and terrain_adjusted(cfg) and C.forcings:
        # review-2 fix: LT is off inside the open-water mask (and where a Froude gate is 0), so those nodes are NBM (85), not
        # 170. Node = majority of its E pixels (C1 membership), at the forcing time nearest `valid` (the binary mask's linear-
        # in-time blend crosses 0.5 exactly there).
        i0, i1, m = C.bracket(valid)
        off_N = C.node_frac(C.state(i1 if m >= 0.5 else i0).lt_off_E) >= 0.5
        flag[has & (wv >= 0.5) & off_N] = FLAG_NBM
    flag[has & (wv < 0.5)] = FLAG_FILL
    # snow level: NBM inside, fill-model column outside, blended by w where both exist
    slA = res["sl_A"]
    sl = np.where(np.isfinite(slA), slA, np.nan)
    s_near = res["s_near"]
    if s_near is not None and (has & (wv < 1.0)).any():
        grid = oro.ForcingGrid.of(s_near.forcing)
        slg = C.fill_snow_level(s_near)
        idx = np.flatnonzero((has & (wv < 1.0)).ravel())
        lon, lat = C.node_coords(idx)
        slb = np.maximum(grid.sample(slg, lon, lat), 0.0)   # NBM floors its snow level at 0 [V science.md section 1]
        a = sl.ravel()[idx]
        wi = wv.ravel()[idx]
        sl.ravel()[idx] = np.where(np.isfinite(a), wi * a + (1.0 - wi) * slb, slb)
    sl = np.where(np.isfinite(sl), sl, 0.0).astype(np.float32)
    cum_out = cum.astype(np.float32)
    cum_out *= has[None]
    lift = None
    diag = {"steady": [], "wet_px": res["diag"].get("wet_px", []), "capped_px": res["diag"].get("capped_px", 0),
            "openwater_frac": 0.0, "froude": {}, "seam_ratio": extra.get("seam_ratio"),
            "timing_s": dict(C.timing)}
    if C.forcings:
        i0, i1, m = C.bracket(valid)
        s0, s1 = C.state(i0), C.state(i1)
        sn = s1 if m >= 0.5 else s0
        diag["froude"] = {rid: {k: (None if (isinstance(v, float) and math.isinf(v)) else v) for k, v in d.items()}
                          for rid, d in sn.froude.items()}
        diag["steady"] = [sn.steady[n][0] for n in C.solve_set if n in sn.steady]
        diag["openwater_frac"] = float(sn.ow_E.mean())
        diag["openwater"] = sn.ow_info
        diag["forcing_valid"] = sn.valid.strftime("%Y-%m-%dT%H:%M:%SZ")
        if C.lift and s0.S_E is not None:
            S = _lerp(s0.S_E, s1.S_E, m)
            rh = _lerp(s0.rh_E, s1.rh_E, m)
            lift = np.where(rh >= cfg.lift_rh_pct, S, np.float32(0.0)).astype(np.float32)
            lift[sn.nan_E] = np.nan
    return StepFields(h=int(h), valid=valid, cum_in=cum_out, snowlevel_m=sl, rate_mm_h=np.asarray(rate, np.float32),
                      flag=flag, lift_mm_h=lift, window_sums=window_sums, diag=diag)


# ---------------------------------------------------------------- percentiles (DESIGN 1.6, CONTRACTS C6/C12)

def _bilinear_E(field, lon, lat):
    """Bilinear of an E field at points; NaN if any tap is NaN or the point is outside E."""
    f = np.asarray(field)
    fx, fy = SOLVE.to_index(lon, lat)
    inside = (fx >= 0) & (fy >= 0) & (fx <= SOLVE.nx - 1) & (fy <= SOLVE.ny - 1)
    fx = np.where(inside, fx, 0.0)
    fy = np.where(inside, fy, 0.0)
    i0 = np.minimum(np.floor(fx).astype(np.int64), SOLVE.nx - 2)
    j0 = np.minimum(np.floor(fy).astype(np.int64), SOLVE.ny - 2)
    ax, ay = fx - i0, fy - j0
    v = ((1 - ay) * ((1 - ax) * f[j0, i0] + ax * f[j0, i0 + 1]) + ay * ((1 - ax) * f[j0 + 1, i0] + ax * f[j0 + 1, i0 + 1]))
    return np.where(inside, v.astype(np.float64), np.nan)


def _phase_rho_at_points(bundle, statics, cfg, t_mid, lon, lat, z):
    """[Psnow(z) SLR(z) + 2 Psleet] / 25.4 (in/mm) at points from the internal step that contains `t_mid` (DESIGN 1.6 fallback)."""
    step = next((s for s in bundle.steps if utc(s.t0) <= t_mid < utc(s.t1)), bundle.steps[-1])
    si = step.load()
    pc = np.nan_to_num(_bilinear_E(si.psnow, lon, lat))
    psl = np.nan_to_num(_bilinear_E(si.psleet, lon, lat))
    slr_c = np.nan_to_num(_bilinear_E(si.snowlr, lon, lat))
    sl = _bilinear_E(si.snowlvl_m, lon, lat)
    zc = _bilinear_E(statics.z_cell_E, lon, lat)
    Ps = np.nan_to_num(ph.psnow_at(z, zc, pc, psl, sl, cfg.ramp_w_m, cfg.ramp_offset_m))
    ku_z = ku_c = None
    if bundle.forcing:
        fs = sorted(bundle.forcing, key=lambda f: abs((utc(f.valid) - utc(step.t1)).total_seconds()))
        f = fs[0]
        tab = ph.TmaxTable(f.t_k, f.gh_m, f.lat, f.lon)
        ku_z = ph.kuchera(tab.at(lon, lat, z))
        ku_c = ph.kuchera(tab.at(lon, lat, np.nan_to_num(zc)))
    else:
        tk = np.nan_to_num(_bilinear_E(si.t2m_c, lon, lat)) + 273.15
        ku_z = ph.kuchera(tk - NO_FORCING_LAPSE * (z - np.nan_to_num(zc)))
        ku_c = ph.kuchera(tk)
    lo = np.full(np.shape(lon), np.nan)
    hi = np.full(np.shape(lon), np.nan)
    s_e = np.asarray(si.snowlr)
    for n in range(np.size(lon)):   # non-zero NBM snowlr within ~50 km (box) of the point
        fx, fy = SOLVE.to_index(lon[n], lat[n])
        ry = int(ph.SLR_FALLBACK_RADIUS_KM / (SOLVE.dlat * DEG_M / 1000.0))
        rx = int(ph.SLR_FALLBACK_RADIUS_KM / (SOLVE.dlon * DEG_M / 1000.0 * math.cos(math.radians(float(lat[n])))))
        j, i = int(round(float(fy))), int(round(float(fx)))
        blk = s_e[max(j - ry, 0):j + ry + 1, max(i - rx, 0):i + rx + 1]
        nz = blk[np.isfinite(blk) & (blk > 0)]
        if nz.size:
            lo[n], hi[n] = float(nz.min()), float(nz.max())
    slr = ph.slr_at(Ps, slr_c, ku_z, ku_c, 1.0 if cfg.kuchera else 0.0, lo, hi, cfg.slr_min, cfg.slr_max)
    return (Ps * slr + SLEET_SLR * psl) / MM_PER_IN


def window_percentiles(bundle: InputBundle, sf_end: StepFields, statics, cfg: SnowConfig,
                       points: list[tuple[str, float, float, float]]) -> dict[str, dict[str, list[float]]]:
    """p_k(z) = Pk_nbm * LTf * rho(z) for each window summed in `sf_end.window_sums` (DESIGN 1.6, CONTRACTS C12).

    Pk_nbm  NBM qpf24/qpf72 p10/p50/p90 (mm) bilinear on E at the point (bundle.pct; its valid time must be the window end)
    LTf     Q / Q_nbm of the deterministic run over the window at the point (node bilinear) where Q_nbm >= pct_min_qnbm_mm, else 1;
            clipped to [r_min, kcap]
    rho(z)  dS(z) / Q (in/mm) over the window (dS by the C3 float path at the point's elevation) where Q >= pct_min_qnbm_mm, else
            [Psnow(z) SLR(z) + 2 Psleet] / 25.4 at the window's middle internal step
    then widened about p50 by cfg.widen and floored at 0. Points outside the NBM percentile grids get [nan, nan, nan].
    `points` = [(id, lon, lat, z_m)]; returns {id: {"24h": [p10, p50, p90], ...}} in inches (only windows present in sf_end)."""
    from .encode import bilinear_nodes, eval_levels
    out: dict[str, dict[str, list[float]]] = {str(p[0]): {} for p in points}
    if not sf_end.window_sums or not points:
        return out
    ids = [str(p[0]) for p in points]
    lon = np.array([float(p[1]) for p in points])
    lat = np.array([float(p[2]) for p in points])
    z = np.array([float(p[3]) for p in points])
    zlo = np.asarray(statics.zlo_N, dtype=np.float64)
    zhi = np.asarray(statics.zhi_N, dtype=np.float64)
    for key, sums in sf_end.window_sums.items():
        pkey, span = PCT_KEYS[key]
        pct = bundle.pct.get(pkey)
        if pct is None:
            raise ValueError(f"bundle has no {pkey} percentiles")
        end = sums.get("end", sf_end.valid)
        start = sums.get("start", utc(end) - timedelta(hours=span))
        if pct.get("valid") is not None and utc(pct["valid"]) != utc(end):
            raise ValueError(f"{pkey} valid {pct['valid']} != window end {end} (B2 and the C6 rule disagree on the origin)")
        P = {k: _bilinear_E(pct[k], lon, lat) for k in (10, 50, 90)}
        q_nbm = bilinear_nodes(lon, lat, np.nan_to_num(np.asarray(sums["q_nbm_mm"], dtype=np.float64), nan=0.0))
        q = bilinear_nodes(lon, lat, sums["q_mm"])
        thr = cfg.pct_min_qnbm_mm
        ltf = np.where(q_nbm >= thr, np.clip(q / np.where(q_nbm >= thr, q_nbm, 1.0), cfg.r_min, cfg.kcap), 1.0)
        ds, _ = eval_levels(lon, lat, z, sums["ds_in"], sf_end.flag, zlo, zhi)
        rho = np.where(q >= thr, ds / np.where(q >= thr, q, 1.0), np.nan)
        need = ~np.isfinite(rho)
        if need.any():
            t_mid = utc(start) + (utc(end) - utc(start)) / 2
            rho_fb = _phase_rho_at_points(bundle, statics, cfg, t_mid, lon[need], lat[need], z[need])
            rho[need] = rho_fb
        p = {k: P[k] * ltf * rho for k in (10, 50, 90)}
        wd = cfg.widen
        p10 = np.maximum(p[50] - wd * (p[50] - p[10]), 0.0)
        p90 = np.maximum(p[50] + wd * (p[90] - p[50]), 0.0)
        p50 = np.maximum(p[50], 0.0)
        for n, pid in enumerate(ids):
            out[pid][key] = [float(p10[n]), float(p50[n]), float(p90[n])]
    return out


__all__ = [
    "compose_run", "pct_windows", "window_percentiles", "default_out_hours", "run_origin", "bundle_origin", "windows_covering",
    "feather_weight", "additive_increment", "ratio_factor", "ratio_unguarded", "block_shape", "block_rescale", "clim_ratio",
    "terrain_adjusted", "FLAG_NONE", "FLAG_NBM", "FLAG_LT", "FLAG_FILL",
]
