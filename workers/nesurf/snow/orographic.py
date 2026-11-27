"""Orographic precipitation and lift: Smith & Barstad (2004) linear theory (LT) on E windows, the per-range Froude number, the
flow-steadiness taper and the open-water convection mask (DESIGN 1.1, 1.2a, 1.4, 1.7; DESIGN 3.1 `orographic.py`).

Port of ``snow2/lt_reference.py`` (``W/.scratch/snow-stage1/lt_reference.py``). Kept from the reference, including its two
deliberate departures from the fastscape implementation [V science.md section 2]:
  * evanescent waves keep a decaying imaginary m (not m = 0);
  * the x wavenumbers use the column count and dx (fastscape mixes rows and columns);
  * edges are padded with a cosine ramp to a base level (not a cliff to 0 m); the pad length rule is the reference's;
  * Cw and Hw are derived from the reference temperature and lapse rates (`lt_coeffs`, identical code).
Changed (DESIGN 1.1):
  * the reference's ratio downscaling (`downscale_step(mode="ratio")`, denominator floored at 1e-3 mm/h, lt_reference.py:164)
    is NOT ported. `lt_ratio` lives in `compose.py` with the guard of DESIGN 1.1 (R = 1 where P_bg < 0.05 mm/h or
    P_bg + P_LT(G h) < 0.25 P_bg; then R clipped to [r_min, r_max]); the reference's additive form adds the full LT(h) - LT(h_eff)
    without alpha, wetness, steadiness, Froude, open-water mask or the increment cap, all of which `compose.py` applies;
  * the padding base is an explicit argument: `None` = the reference's 10th percentile of the field (used for the full terrain),
    a number = that base (0 for the terrain residual h - G(h, heff)). With a shared base the solve is exactly linear,
    LT(a) - LT(b) = LT(a - b) before the clip, so LT(G h) = LT(h) - LT(h - G h) needs no extra solve (ratio mode);
  * real FFTs (`rfft2`/`irfft2`): the transfer function is Hermitian (sigma odd; propagating m odd, evanescent m even) except on
    the Nyquist row/column of an even FFT size, where the grid partner of a frequency is not its negative; there the Hermitian
    part T_H = [T(b) + conj(T(-b))]/2 is used, which is exactly what the reference's ``real(ifft2(...))`` keeps, so the result
    equals the reference to rounding for every size;
  * one transfer function per (window, forcing time) serves every terrain field of that window (`LTKernel.apply`);
  * E windows are solved with a 192 px real-terrain halo before the reference's pad-taper (`solve_window`), so a range just
    outside a window still shapes that window's far field (measured framing seam 2.4% -> 0.4% of max |dP|).

Units: h in m, dx/dy in m, U/V in m/s, T in K, p in Pa, tau in s; precipitation and condensation rates in mm/h.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .grid import DEG_M, SOLVE, EXTENT

RV, RD, LV, G, CP = 461.5, 287.04, 2.5e6, 9.81, 1004.0   # as lt_reference.py
OMEGA = 7.2921e-5
GAMMA_ENV = 6.5e-3          # K/m environmental lapse rate for Cw/Hw (lt_reference.py default; DESIGN 1.2 "not swept") [K]
STEER_P = {"850": 85000.0, "700": 70000.0, "mean": 77500.0}   # Pa, reference pressure for Cw (850: lt_demo) [I for 700/mean]
NM_MAX = 0.02               # [G] cap on a diagnosed moist Nm (s-1)
FR_DILATE_KM = 40.0         # F_fr applies inside each range mask dilated by 40 km (DESIGN 1.2a)
RING_KM = (30.0, 60.0)      # h_base ring upwind of a range (DESIGN 1.2a)
RING_HALF_ANGLE_DEG = 60.0  # [G] "upwind" = ring pixels within 60 deg of the upwind direction seen from the range centroid
BASE_LEVELS_HPA = (1000, 975, 950, 925)  # Froude N base = lowest above-ground of these (DESIGN 1.2a)
OW_TARGET_DEG = 0.1         # [I] resolution of the open-water zone raster (upsampled to E by nearest)
OW_FETCH_STEP_KM = 5.0      # [I] march step along the wind for the fetch
OW_ZONE_STEP_KM = 10.0      # [I] march step for the downwind zone
OW_SIDE_KM = 30.0           # zone half-width either side of the 850 hPa wind (DESIGN 1.4)
# owmask "shallow" (SnowConfig.owmask; orchestrator decision 2026-10-02): a source cell also needs RH700 below this. Lake- and
# sea-effect snow is shallow boundary-layer convection under a dry mid-troposphere; a synoptic storm is deep and saturated.
# [G] threshold, not verified against soundings; the backtest family L+ow scores it against "spec" and "lakes".
OW_SHALLOW_RH700_PCT = 60.0
# owmask "lakes": source cells only inside these lon/lat boxes (west, east, south, north) [K lake positions]. Checked against GFS 0.25
# LAND on B2's E09 bundle (2026-01-24 12z): the only water cells inside them are eastern Lake Erie, Lake Ontario (incl. the Bay of
# Quinte), Georgian Bay (Lake Huron) and two Lake Champlain cells at -73.25 W, 44.5/44.75 N; Lake Nipissing (46.25 N), the St.
# Lawrence below Lake Ontario, the ocean and the Gulf of St. Lawrence are outside [V .scratch/snow/owmask/landmask.py].
OW_LAKE_BOXES = (
    ("great_lakes", -80.75, -75.9, 41.3, 46.1),   # Erie (east of -80.5 = forcing edge), Ontario, Georgian Bay
    ("champlain", -73.6, -73.0, 43.5, 45.2),
)


# ---------------------------------------------------------------- thermodynamics (verbatim from lt_reference.py)

def esat(T):
    """Saturation vapour pressure over water (Pa), Bolton (1980)."""
    Tc = T - 273.15
    return 611.2 * np.exp(17.67 * Tc / (Tc + 243.5))


def moist_lapse(T, p):
    """Saturated adiabatic lapse rate (K/m) at T (K), p (Pa)."""
    es = esat(T)
    rs = 0.622 * es / (p - es)
    num = 1 + LV * rs / (RD * T)
    den = CP + LV ** 2 * rs * 0.622 / (RD * T ** 2)
    return G * num / den


def lt_coeffs(T_ref, p_ref=85000.0, gamma_env=GAMMA_ENV):
    """Cw (kg m^-3) and Hw (m) from reference temperature and environmental lapse rate."""
    gm = moist_lapse(T_ref, p_ref)
    rho_s = esat(T_ref) / (RV * T_ref)
    Cw = rho_s * gm / gamma_env
    Hw = RV * T_ref ** 2 / (LV * gamma_env)
    return Cw, Hw, gm


def moist_nm(t850_k, t700_k, gh850_m, gh700_m):
    """Moist buoyancy frequency (s-1) of the 850-700 hPa layer (config nm = "diagnose", DESIGN 1.2): N_m^2 = (g / T)(Gamma_m - gamma)
    with gamma = -dT/dz of the layer and Gamma_m the saturated adiabatic lapse rate at the layer mean (Lalas & Einaudi form without
    the water-loading term) [K/I]. Negative N_m^2 (moist unstable) -> 0; capped at NM_MAX [G]."""
    tm = 0.5 * (t850_k + t700_k)
    dz = max(float(gh700_m - gh850_m), 1.0)
    gamma = -(t700_k - t850_k) / dz
    n2 = G / tm * (moist_lapse(tm, 77500.0) - gamma)
    return float(min(math.sqrt(max(n2, 0.0)), NM_MAX))


# ---------------------------------------------------------------- FFT helpers

def good_size(n: int) -> int:
    """Smallest 2,3,5-smooth integer >= n (as lt_reference._good_size)."""
    while True:
        m = n
        for p in (2, 3, 5):
            while m % p == 0:
                m //= p
        if m == 1:
            return n
        n += 1


def auto_pad(U, V, tau_c, tau_f, dx, dy) -> int:
    """The reference's pad rule: cover 1.5 x the advection length of condensate + hydrometeors, 16..256 px."""
    adv = math.hypot(U, V) * (tau_c + tau_f)
    return int(min(max(16, 1.5 * adv / min(dx, dy)), 256))


def _ramp(n_in, n_lo, n_hi):
    w = np.ones(n_in + n_lo + n_hi)
    if n_lo:
        w[:n_lo] = 0.5 - 0.5 * np.cos(np.pi * np.arange(n_lo) / n_lo)
    if n_hi:
        w[-n_hi:] = (0.5 - 0.5 * np.cos(np.pi * np.arange(n_hi) / n_hi))[::-1]
    return w


def pad_taper(h, pad: int, base=None):
    """Pad with a cosine ramp from the edge values down to `base` (None: the 10th percentile, as the reference).
    Returns (padded, (py, px, ny, nx), base)."""
    h = np.asarray(h, dtype=np.float64)
    base = float(np.percentile(h, 10)) if base is None else float(base)
    ny, nx = h.shape
    NY, NX = good_size(ny + 2 * pad), good_size(nx + 2 * pad)
    out = np.pad(h - base, ((pad, NY - ny - pad), (pad, NX - nx - pad)), mode="edge")
    wy = _ramp(ny, pad, NY - ny - pad)
    wx = _ramp(nx, pad, NX - nx - pad)
    return out * wy[:, None] * wx[None, :], (pad, pad, ny, nx), base


# ---------------------------------------------------------------- LT core

class LTKernel:
    """The LT transfer functions for one window shape, grid spacing and forcing (DESIGN 1.1 step 2, 1.7)::

        src   = Cw i sigma / (1 - i m Hw)                         (S_lt: condensation source, no delays)
        prec  = src / ((1 + i sigma tau_c)(1 + i sigma tau_f))    (P_orog)
        sigma = U k + V l;  m^2 = (Nm^2 - sigma^2) / (sigma^2 - f^2) (k^2 + l^2)
        propagating (m^2 >= 0): m = sign(sigma) sqrt(m^2);  evanescent: m = i sqrt(-m^2)

    held on the rfft half-plane. `apply()` solves any terrain field of that shape (one forward FFT + one inverse per output)."""

    def __init__(self, shape, dx, dy, U, V, T_ref=268.0, p_ref=85000.0, gamma_env=GAMMA_ENV, Nm=0.005, tau_c=1000.0,
                 tau_f=1000.0, lat=None, pad=None):
        self.ny, self.nx = int(shape[0]), int(shape[1])
        self.dx, self.dy = float(dx), float(dy)
        self.pad = auto_pad(U, V, tau_c, tau_f, dx, dy) if pad is None else int(pad)
        self.NY, self.NX = good_size(self.ny + 2 * self.pad), good_size(self.nx + 2 * self.pad)
        self.Cw, self.Hw, _ = lt_coeffs(T_ref, p_ref, gamma_env)
        self._par = (float(U), float(V), float(Nm), float(tau_c), float(tau_f),
                     (2 * OMEGA * math.sin(math.radians(lat))) ** 2 if lat is not None else 0.0)
        NY, NX = self.NY, self.NX
        kf = 2 * np.pi * np.fft.fftfreq(NX, d=self.dx)          # east, the reference's (full-grid) values
        lf = 2 * np.pi * np.fft.fftfreq(NY, d=self.dy)          # north (array is south-up inside)
        nk = NX // 2 + 1
        K, L = np.meshgrid(kf[:nk], lf)
        src, prec = self._tf(K, L)
        # Hermitian part on the grid: real(ifft2(hhat T)) == irfft2(hhat T_H), T_H(b) = [T(b) + conj(T(-b mod N))] / 2. It equals
        # T except on a Nyquist row/column, whose grid partner is not its negative frequency (even FFT sizes) [K].
        if NX % 2 == 0:
            c = NX // 2
            rneg = (-np.arange(NY)) % NY
            a_s, a_p = self._tf(np.full(NY, kf[c]), lf)
            b_s, b_p = self._tf(np.full(NY, kf[c]), lf[rneg])
            src[:, c] = 0.5 * (a_s + np.conj(b_s))
            prec[:, c] = 0.5 * (a_p + np.conj(b_p))
        if NY % 2 == 0:
            r = NY // 2
            cneg = (-np.arange(nk)) % NX
            a_s, a_p = self._tf(kf[:nk], np.full(nk, lf[r]))
            b_s, b_p = self._tf(kf[cneg], np.full(nk, lf[r]))
            src[r, :] = 0.5 * (a_s + np.conj(b_s))
            prec[r, :] = 0.5 * (a_p + np.conj(b_p))
        self.src, self.prec = src, prec

    def _tf(self, K, L):
        """(src, prec) transfer functions at wavenumbers (K east, L north), rad/m (the reference's formulas)."""
        U, V, Nm, tau_c, tau_f, f2 = self._par
        sigma = U * K + V * L
        s2 = sigma ** 2
        den = s2 - f2
        den = np.where(np.abs(den) < 1e-18, 1e-18, den)
        m2 = (Nm ** 2 - s2) / den * (K ** 2 + L ** 2)
        m = np.where(m2 >= 0, np.sign(sigma) * np.sqrt(np.abs(m2)), 1j * np.sqrt(np.abs(m2)))
        src = self.Cw * 1j * sigma / (1 - 1j * m * self.Hw)
        prec = src / ((1 + 1j * sigma * tau_c) * (1 + 1j * sigma * tau_f))
        return src, prec

    def apply(self, h_north_up, base=None, precip: bool = True, source: bool = False) -> dict:
        """Solve one terrain field (row 0 = north). Returns {"P": P_orog mm/h unclipped, "S": S_lt mm/h, "base": base}."""
        h = np.asarray(h_north_up, dtype=np.float64)
        if h.shape != (self.ny, self.nx):
            raise ValueError(f"terrain shape {h.shape} != kernel shape {(self.ny, self.nx)}")
        hp, (py, px, ny, nx), b = pad_taper(h[::-1], self.pad, base)
        assert hp.shape == (self.NY, self.NX)
        hhat = np.fft.rfft2(hp)
        crop = (slice(py, py + ny), slice(px, px + nx))
        out = {"base": b}
        if precip:
            out["P"] = (np.fft.irfft2(hhat * self.prec, s=(self.NY, self.NX))[crop] * 3600.0)[::-1]
        if source:
            out["S"] = (np.fft.irfft2(hhat * self.src, s=(self.NY, self.NX))[crop] * 3600.0)[::-1]
        return out


def lt_precip(h_north_up, dx, dy, U, V, T_ref=268.0, p_ref=85000.0, gamma_env=GAMMA_ENV, Nm=0.005, tau_c=1000.0,
              tau_f=1000.0, P_inf=0.0, lat=None, pad=None, base=None):
    """Reference-compatible LT (same signature and outputs as lt_reference.lt_precip except `w_up`): P (mm/h, clipped),
    P_orog (unclipped), S_lt (mm/h), Cw, Hw, pad."""
    k = LTKernel(np.shape(h_north_up), dx, dy, U, V, T_ref, p_ref, gamma_env, Nm, tau_c, tau_f, lat, pad)
    r = k.apply(h_north_up, base=base, precip=True, source=True)
    return {"P": np.maximum(r["P"] + P_inf, 0.0), "P_orog": r["P"], "S_lt": r["S"], "Cw": k.Cw, "Hw": k.Hw, "pad": k.pad}


# ---------------------------------------------------------------- forcing on the GFS subgrid

class ForcingGrid:
    """Regular GFS subgrid (lat descending, lon ascending): bilinear sampling at points and separable bilinear warp to E."""

    _cache: dict = {}

    def __init__(self, lat, lon):
        self.lat = np.asarray(lat, dtype=np.float64)
        self.lon = np.asarray(lon, dtype=np.float64)
        if not (np.all(np.diff(self.lat) < 0) and np.all(np.diff(self.lon) > 0)):
            raise ValueError("forcing lat must be descending and lon ascending")
        self.dlat = float(self.lat[0] - self.lat[1])
        self.dlon = float(self.lon[1] - self.lon[0])
        ex = self._axis(SOLVE.lons, self.lon[0], self.dlon, len(self.lon))
        ey = self._axis(SOLVE.lats, self.lat[0], -self.dlat, len(self.lat))
        self._ex, self._ey = ex, ey

    @classmethod
    def of(cls, f) -> "ForcingGrid":
        key = (float(f.lat[0]), float(f.lat[-1]), len(f.lat), float(f.lon[0]), float(f.lon[-1]), len(f.lon))
        g = cls._cache.get(key)
        if g is None:
            g = cls(f.lat, f.lon)
            if len(cls._cache) > 8:
                cls._cache.clear()
            cls._cache[key] = g
        return g

    @staticmethod
    def _axis(coord, c0, step, n):
        f = np.clip((np.asarray(coord, dtype=np.float64) - c0) / step, 0.0, n - 1)
        i0 = np.minimum(np.floor(f).astype(np.int64), n - 2)
        return i0, f - i0

    def frac_index(self, lon, lat):
        fx = np.clip((np.asarray(lon, dtype=np.float64) - self.lon[0]) / self.dlon, 0.0, len(self.lon) - 1)
        fy = np.clip((self.lat[0] - np.asarray(lat, dtype=np.float64)) / self.dlat, 0.0, len(self.lat) - 1)
        return fx, fy

    def sample(self, field, lon, lat):
        """Bilinear of a (..., nlat, nlon) field at points (clamped to the grid). Returns (..., npts)."""
        a = np.asarray(field, dtype=np.float64)
        fx, fy = self.frac_index(lon, lat)
        i0 = np.minimum(np.floor(fx).astype(np.int64), len(self.lon) - 2)
        j0 = np.minimum(np.floor(fy).astype(np.int64), len(self.lat) - 2)
        ax, ay = fx - i0, fy - j0
        return ((1 - ay) * ((1 - ax) * a[..., j0, i0] + ax * a[..., j0, i0 + 1])
                + ay * ((1 - ax) * a[..., j0 + 1, i0] + ax * a[..., j0 + 1, i0 + 1]))

    def nearest_index(self, lon, lat):
        """Nearest grid (j, i) and an inside flag (False beyond half a cell outside the grid)."""
        fx = (np.asarray(lon, dtype=np.float64) - self.lon[0]) / self.dlon
        fy = (self.lat[0] - np.asarray(lat, dtype=np.float64)) / self.dlat
        i = np.floor(fx + 0.5).astype(np.int64)
        j = np.floor(fy + 0.5).astype(np.int64)
        inside = (i >= 0) & (i < len(self.lon)) & (j >= 0) & (j < len(self.lat))
        return np.clip(j, 0, len(self.lat) - 1), np.clip(i, 0, len(self.lon) - 1), inside

    def to_E(self, field2d) -> np.ndarray:
        """Separable bilinear warp of a (nlat, nlon) field to E (1876, 1841), float32."""
        a = np.asarray(field2d, dtype=np.float64)
        jy, wy = self._ey
        ix, wx = self._ex
        rows = (a[jy] * (1 - wy)[:, None] + a[jy + 1] * wy[:, None]).astype(np.float32)
        out = rows[:, ix] * (1 - wx).astype(np.float32)[None, :]
        out += rows[:, ix + 1] * wx.astype(np.float32)[None, :]
        return out


def level_index(levels_hpa, p_hpa) -> int:
    lv = [int(round(x)) for x in levels_hpa]
    if int(p_hpa) not in lv:
        raise ValueError(f"forcing has no {p_hpa} hPa level (levels {lv})")
    return lv.index(int(p_hpa))


def steering_fields(forcing, steer: str):
    """(u, v, T, RH) (nlat, nlon) at the steering level: 850, 700, or the mean of both (DESIGN 1.2)."""
    if steer in ("850", "700"):
        k = level_index(forcing.levels_hpa, int(steer))
        return (np.asarray(forcing.u[k], np.float64), np.asarray(forcing.v[k], np.float64),
                np.asarray(forcing.t_k[k], np.float64), np.asarray(forcing.rh_pct[k], np.float64))
    if steer == "mean":
        a = level_index(forcing.levels_hpa, 850)
        b = level_index(forcing.levels_hpa, 700)
        return tuple(0.5 * (np.asarray(x[a], np.float64) + np.asarray(x[b], np.float64))
                     for x in (forcing.u, forcing.v, forcing.t_k, forcing.rh_pct))
    raise ValueError(f"unknown steer {steer!r}")


@dataclass
class WindowForcing:
    """Window-mean steering forcing of one LT window (DESIGN 1.1: "forced by the window-mean GFS wind, T and RH")."""

    U: float          # m/s toward east
    V: float          # m/s toward north
    T_ref: float      # K
    p_ref: float      # Pa
    rh: float         # %
    nm: float         # s-1
    lat: float        # deg, window centre (Coriolis)
    st: float         # flow steadiness |mean vector| / mean speed (DESIGN 1.1 `steady`)
    n_pts: int = 0


def window_forcing(forcing, box, cfg, lat_c: float | None = None) -> WindowForcing:
    """Window means at the steering level over the GFS points inside `box` = (west, south, east, north) deg."""
    grid = ForcingGrid.of(forcing)
    u, v, t, rh = steering_fields(forcing, cfg.steer)
    w, s, e, n = box
    mi = (grid.lon >= w - 1e-9) & (grid.lon <= e + 1e-9)
    mj = (grid.lat >= s - 1e-9) & (grid.lat <= n + 1e-9)
    if not mi.any() or not mj.any():
        lonc, latc = 0.5 * (w + e), 0.5 * (s + n)
        mi = np.zeros(len(grid.lon), bool)
        mj = np.zeros(len(grid.lat), bool)
        mi[int(np.argmin(np.abs(grid.lon - lonc)))] = True
        mj[int(np.argmin(np.abs(grid.lat - latc)))] = True
    sel = np.ix_(mj, mi)
    us, vs = u[sel], v[sel]
    U, V = float(us.mean()), float(vs.mean())
    spd = float(np.hypot(us, vs).mean())
    st = math.hypot(U, V) / spd if spd > 1e-6 else 0.0
    if cfg.nm == "diagnose":
        a = level_index(forcing.levels_hpa, 850)
        b = level_index(forcing.levels_hpa, 700)
        nm = moist_nm(float(np.mean(forcing.t_k[a][sel])), float(np.mean(forcing.t_k[b][sel])),
                      float(np.mean(forcing.gh_m[a][sel])), float(np.mean(forcing.gh_m[b][sel])))
    else:
        nm = float(cfg.nm)
    return WindowForcing(U=U, V=V, T_ref=float(t[sel].mean()), p_ref=STEER_P[cfg.steer], rh=float(rh[sel].mean()), nm=nm,
                         lat=float(0.5 * (s + n) if lat_c is None else lat_c), st=float(st), n_pts=int(us.size))


def window_box(win) -> tuple[float, float, float, float]:
    """(west, south, east, north) of an E window's pixel centres."""
    w = float(SOLVE.lon(win.i0))
    e = float(SOLVE.lon(win.i0 + win.size - 1))
    n = float(SOLVE.lat(win.j0))
    s = float(SOLVE.lat(win.j0 + win.size - 1))
    return (w, s, e, n)


def steadiness(st: float, lo: float = 0.5, hi: float = 0.7) -> float:
    """steady = clip((st - lo) / (hi - lo), 0, 1) (DESIGN 1.1) [G thresholds]."""
    return float(min(max((st - lo) / (hi - lo), 0.0), 1.0))


HALO_PX = 192   # [I measured, B3 2026-10-02] real-terrain halo around each E window before the reference's pad-taper (below)


def solve_window(win, wf: WindowForcing, cfg, h_E, residuals_E=(), lift: bool = True, full_precip: bool = False,
                 halo: int = HALO_PX, dxdy=None) -> dict:
    """`solve()` for an E window with a real-terrain halo: the terrain of the window plus `halo` E pixels on every side (clipped
    to E) is solved, then cropped back to the window. Without it a window never sees terrain outside itself, so the far-field
    response of a range just beyond a window edge is missing from that window and appears as a blend step across the join:
    measured on a 1000 m Gaussian hill (sigma 10 km) at x-, y- and corner joins, winds 15-27 m/s, tau 1000 s, constant dx:
    max |blend - centred window| / max |dP| = 2.4% without a halo, 1.8% with 128 px, 0.4% with 192 px (B3 build log). The
    padding/taper of the reference is applied beyond the halo (or at the E boundary). dx, dy = the window's (C1)."""
    j0, i0, n = win.j0, win.i0, win.size
    a0, a1 = max(j0 - halo, 0), min(j0 + n + halo, SOLVE.ny)
    b0, b1 = max(i0 - halo, 0), min(i0 + n + halo, SOLVE.nx)
    dx, dy = win.dxdy() if dxdy is None else dxdy
    sub = (slice(a0, a1), slice(b0, b1))
    r = solve(np.asarray(h_E[sub]), dx, dy, wf, cfg, residuals=[np.asarray(x[sub]) for x in residuals_E], lift=lift,
              full_precip=full_precip)
    crop = (slice(j0 - a0, j0 - a0 + n), slice(i0 - b0, i0 - b0 + n))
    r["dP"] = [np.ascontiguousarray(x[crop]) for x in r["dP"]]
    for k in ("S", "P_h"):
        if k in r:
            r[k] = np.ascontiguousarray(r[k][crop])
    return r


def kernel_for(wf: WindowForcing, shape, dx, dy, cfg) -> LTKernel:
    return LTKernel(shape, dx, dy, wf.U, wf.V, T_ref=wf.T_ref, p_ref=wf.p_ref, gamma_env=GAMMA_ENV, Nm=wf.nm,
                    tau_c=cfg.tau_c, tau_f=cfg.tau_f, lat=wf.lat)


def solve(h_win, dx, dy, wf: WindowForcing, cfg, residuals=(), lift: bool = True, full_precip: bool = False) -> dict:
    """One LT window at one forcing time (DESIGN 1.1 step 2, 1.7).

    h_win       full terrain of the window (m, row 0 = north); padding base = its 10th percentile (the reference's)
    residuals   terrain residuals h - G(h, heff) of the same window (base 0) -> "dP": list of P_orog (mm/h, unclipped)
    lift        -> "S": S_lt of the full terrain (mm/h)
    full_precip -> "P_h": P_orog of the full terrain (mm/h; ratio mode: P_LT(G h) = P_h - dP, exact by linearity)
    """
    k = kernel_for(wf, np.shape(h_win), dx, dy, cfg)
    out = {"dP": [k.apply(r, base=0.0, precip=True)["P"].astype(np.float32) for r in residuals], "pad": k.pad,
           "Cw": k.Cw, "Hw": k.Hw}
    if lift or full_precip:
        r = k.apply(h_win, base=None, precip=full_precip, source=lift)
        if lift:
            out["S"] = r["S"].astype(np.float32)
        if full_precip:
            out["P_h"] = r["P"].astype(np.float32)
    return out


# ---------------------------------------------------------------- per-range Froude number (DESIGN 1.2a, CONTRACTS C10)

@dataclass
class RangeGeom:
    """Ranges of `ranges.npz` prepared for the Froude number: the nearest range within 40 km of every E pixel and, per range,
    the 30-60 km ring samples used for h_base."""

    labels_ref: object
    ids: np.ndarray
    axis_deg: np.ndarray
    h_crest: np.ndarray
    lon_c: np.ndarray
    lat_c: np.ndarray
    near: np.ndarray                    # int16 (1876, 1841): range id whose mask (dilated 40 km) holds the pixel, 0 = none
    rings: dict = field(default_factory=dict)   # id -> (lon, lat, h) arrays


_RANGE_CACHE: list = []


def _km_steps():
    dy = SOLVE.dlat * DEG_M / 1000.0
    lat_mid = 0.5 * (EXTENT.south + EXTENT.north)
    dx = SOLVE.dlon * DEG_M / 1000.0 * math.cos(math.radians(lat_mid))
    return dy, dx


def range_geometry(statics) -> RangeGeom:
    """Cached per `statics.ranges["labels"]` object. Distances use the E pixel size at the extent's mid latitude (42.5 N) for x
    (about +-10% across the extent) [I]."""
    from scipy import ndimage
    lab = statics.ranges["labels"]
    for g in _RANGE_CACHE:
        if g.labels_ref is lab:
            return g
    r = statics.ranges
    labels = np.asarray(lab)
    dy, dx = _km_steps()
    ids = np.asarray(r.get("ids", np.unique(labels[labels > 0])), dtype=np.int64)
    if ids.size and (labels > 0).any():
        dist, (iy, ix) = ndimage.distance_transform_edt(labels == 0, sampling=(dy, dx), return_indices=True)
        near = np.where(dist <= FR_DILATE_KM, labels[iy, ix], 0).astype(np.int16)
    else:
        near = np.zeros(labels.shape, dtype=np.int16)
    rings = {}
    my = int(math.ceil(RING_KM[1] / dy)) + 2
    mx = int(math.ceil(RING_KM[1] / dx)) + 2
    lons, lats = SOLVE.lons, SOLVE.lats
    h = np.asarray(statics.h_E)
    sl = ndimage.find_objects(labels.astype(np.int32))
    for rid in ids:
        if rid - 1 >= len(sl) or sl[rid - 1] is None:
            rings[int(rid)] = (np.zeros(0), np.zeros(0), np.zeros(0))
            continue
        ys, xs = sl[rid - 1]
        y0, y1 = max(ys.start - my, 0), min(ys.stop + my, labels.shape[0])
        x0, x1 = max(xs.start - mx, 0), min(xs.stop + mx, labels.shape[1])
        sub = labels[y0:y1, x0:x1] == rid
        d = ndimage.distance_transform_edt(~sub, sampling=(dy, dx))
        ring = (d >= RING_KM[0]) & (d <= RING_KM[1])
        jj, ii = np.nonzero(ring)
        jj, ii = jj[::3] + y0, ii[::3] + x0   # every 3rd ring pixel is plenty for a median [I]
        rings[int(rid)] = (lons[ii], lats[jj], h[jj, ii].astype(np.float64))
    g = RangeGeom(lab, ids, np.asarray(r.get("axis_deg", np.zeros(ids.size)), np.float64),
                  np.asarray(r.get("h_crest_m", np.zeros(ids.size)), np.float64),
                  np.asarray(r.get("lon_c", np.zeros(ids.size)), np.float64),
                  np.asarray(r.get("lat_c", np.zeros(ids.size)), np.float64), near, rings)
    _RANGE_CACHE.append(g)
    if len(_RANGE_CACHE) > 4:
        _RANGE_CACHE.pop(0)
    return g


def _interp_height(z, gh_col, val_col):
    """Linear interpolation of a column (levels any order) in height; clamped at the ends."""
    o = np.argsort(gh_col)
    return float(np.interp(z, gh_col[o], val_col[o]))


def froude_numbers(forcing, statics, cfg) -> dict:
    """Fr = U / (N h) per range at one forcing time (DESIGN 1.2a, CONTRACTS C10).

    U      magnitude of the GFS wind component perpendicular to the range's spine axis at crest height (interpolated in height
           between the 13 levels), taken in the upwind column (the mean position of the upwind ring samples) [I where]
    h      h_crest - h_base; h_base = median terrain of the 30-60 km ring on the upwind side (ring samples within 60 deg of the
           upwind direction seen from the centroid [G]) along the steering wind at the centroid
    N^2    (g / theta_mean)(theta_crest - theta_base) / (z_crest - z_base), dry, base = lowest above-ground level of
           1000/975/950/925 hPa in the upwind column; N^2 <= 0 (or h <= 0) -> Fr = inf (unblocked)
    Never the moist nm, never the window-mean wind. Returns {range_id: {"fr", "u_perp", "n_dry", "h_m", "h_base_m"}}.
    """
    geom = range_geometry(statics)
    grid = ForcingGrid.of(forcing)
    us, vs, _, _ = steering_fields(forcing, cfg.steer)
    levels = [int(round(x)) for x in forcing.levels_hpa]
    out = {}
    for n, rid in enumerate(geom.ids):
        rid = int(rid)
        lon_c, lat_c = float(geom.lon_c[n]), float(geom.lat_c[n])
        U = float(grid.sample(us, lon_c, lat_c))
        V = float(grid.sample(vs, lon_c, lat_c))
        spd = math.hypot(U, V)
        ex, ey = ((-U / spd, -V / spd) if spd > 0.1 else (-1.0, 0.0))  # upwind unit vector (calm: west [I])
        rl, rt, rh = geom.rings.get(rid, (np.zeros(0),) * 3)
        if rl.size:
            xk = (rl - lon_c) * DEG_M / 1000.0 * math.cos(math.radians(lat_c))
            yk = (rt - lat_c) * DEG_M / 1000.0
            d = np.hypot(xk, yk)
            cosang = (xk * ex + yk * ey) / np.maximum(d, 1e-6)
            sel = cosang >= math.cos(math.radians(RING_HALF_ANGLE_DEG))
            if sel.sum() < 5:
                sel = np.ones(rl.size, bool)
            h_base = float(np.median(rh[sel]))
            col_lon, col_lat = float(rl[sel].mean()), float(rt[sel].mean())
        else:
            h_base = 0.0
            col_lon = lon_c + ex * 45.0 / (DEG_M / 1000.0 * math.cos(math.radians(lat_c)))
            col_lat = lat_c + ey * 45.0 / (DEG_M / 1000.0)
        h_crest = float(geom.h_crest[n])
        u_col = grid.sample(forcing.u, col_lon, col_lat)
        v_col = grid.sample(forcing.v, col_lon, col_lat)
        t_col = grid.sample(forcing.t_k, col_lon, col_lat)
        gh_col = grid.sample(forcing.gh_m, col_lon, col_lat)
        a = math.radians(float(geom.axis_deg[n]))
        uc = _interp_height(h_crest, gh_col, u_col)
        vc = _interp_height(h_crest, gh_col, v_col)
        u_perp = abs(uc * math.cos(a) - vc * math.sin(a))
        p = np.asarray(levels, dtype=np.float64)
        theta = t_col * (1000.0 / p) ** (RD / CP)
        cand = [k for k, lv in enumerate(levels) if lv in BASE_LEVELS_HPA and gh_col[k] > h_base]
        if not cand:
            cand = [k for k in range(len(levels)) if gh_col[k] > h_base]
        hh = h_crest - h_base
        fr, n_dry = math.inf, 0.0
        if cand and hh > 0:
            kb = min(cand, key=lambda k: gh_col[k])
            z_base, th_base = float(gh_col[kb]), float(theta[kb])
            th_crest = _interp_height(h_crest, gh_col, theta)
            if h_crest > z_base + 1.0:
                n2 = G / (0.5 * (th_base + th_crest)) * (th_crest - th_base) / (h_crest - z_base)
                if n2 > 0:
                    n_dry = math.sqrt(n2)
                    fr = u_perp / (n_dry * hh)
        out[rid] = {"fr": fr, "u_perp": u_perp, "n_dry": n_dry, "h_m": hh, "h_base_m": h_base}
    return out


def froude_factor(fr_by_range: dict, statics, cfg) -> np.ndarray | None:
    """F_fr on E (DESIGN 1.1): off -> None (1 everywhere); scale -> min(1, Fr / Fr_c); gate -> 0 where Fr < Fr_c / 2; applied
    inside each range mask dilated by 40 km (nearest range), 1 elsewhere."""
    if cfg.froude == "off":
        return None
    geom = range_geometry(statics)
    lut = np.ones(int(max(geom.ids.max(initial=0), 0)) + 1, dtype=np.float32)
    for rid, d in fr_by_range.items():
        fr = d["fr"]
        if cfg.froude == "scale":
            lut[rid] = 1.0 if math.isinf(fr) else min(1.0, fr / cfg.froude_crit)
        elif cfg.froude == "gate":
            lut[rid] = 0.0 if fr < cfg.froude_crit / 2.0 else 1.0
    return lut[geom.near]


def blocked_mask(fr_by_range: dict, statics, cfg) -> np.ndarray:
    """E pixels inside a (dilated) range mask whose Fr < Fr_c / 2 (blocked flow): lift "not estimated" (DESIGN 1.7, C2)."""
    geom = range_geometry(statics)
    lut = np.zeros(int(max(geom.ids.max(initial=0), 0)) + 1, dtype=bool)
    for rid, d in fr_by_range.items():
        lut[rid] = d["fr"] < cfg.froude_crit / 2.0
    return lut[geom.near]


# ---------------------------------------------------------------- open-water convection mask (DESIGN 1.4)

def _km_to_deg(dx_km, dy_km, lat):
    return dx_km / (DEG_M / 1000.0 * np.cos(np.radians(lat))), dy_km / (DEG_M / 1000.0)


def lake_cells(grid: "ForcingGrid") -> np.ndarray:
    """Forcing-grid cells inside OW_LAKE_BOXES (Great Lakes + Lake Champlain), bool (nlat, nlon); land or water alike."""
    LON, LAT = np.meshgrid(grid.lon, grid.lat)
    out = np.zeros(LON.shape, dtype=bool)
    for _, w, e, s, n in OW_LAKE_BOXES:
        out |= (LON >= w) & (LON <= e) & (LAT >= s) & (LAT <= n)
    return out


def openwater_mask(forcing, cfg) -> tuple[np.ndarray, dict]:
    """LT-off mask on E (True = inside the open-water convection mask) at one forcing time (DESIGN 1.4).

    Source cells: GFS water (LAND < 0.5), ice-free (ICEC < lake_icec_max), T_sfc - T850 >= lake_dt_c, RH850 >= lake_rh_pct, and
    an open-water fetch along the 850 hPa wind (marched upwind in 5 km steps) >= lake_fetch_km; then by `cfg.owmask`:
    "spec" nothing more (the rule as written), "shallow" also RH700 < OW_SHALLOW_RH700_PCT at the cell, "lakes" also inside
    OW_LAKE_BOXES. The fetch is marched over any ice-free water. Zone: every point from which a source cell lies within
    lake_zone_km upwind along the local 850 hPa wind, +-30 km across it (rasterised at 0.1 deg [I], nearest to E).
    Returns (mask_E bool, info); info["candidates_spec"] counts the candidates before the owmask filter."""
    grid = ForcingGrid.of(forcing)
    k = level_index(forcing.levels_hpa, 850)
    u = np.asarray(forcing.u[k], np.float64)
    v = np.asarray(forcing.v[k], np.float64)
    t850 = np.asarray(forcing.t_k[k], np.float64)
    rh850 = np.asarray(forcing.rh_pct[k], np.float64)
    water = (np.asarray(forcing.land) < 0.5) & (np.asarray(forcing.icec) < cfg.lake_icec_max)
    cand = water & (np.asarray(forcing.t_sfc_k, np.float64) - t850 >= cfg.lake_dt_c) & (rh850 >= cfg.lake_rh_pct)
    n_spec = int(cand.sum())
    owmask = getattr(cfg, "owmask", "spec")
    if owmask == "shallow":
        rh700 = np.asarray(forcing.rh_pct[level_index(forcing.levels_hpa, 700)], np.float64)
        cand &= rh700 < OW_SHALLOW_RH700_PCT
    elif owmask == "lakes":
        cand &= lake_cells(grid)
    elif owmask != "spec":
        raise ValueError(f"unknown owmask {owmask!r}")
    info = {"owmask": owmask, "candidates_spec": n_spec, "candidates": int(cand.sum()), "sources": 0}
    if not cand.any():
        return np.zeros(SOLVE.shape, dtype=bool), info
    jj, ii = np.nonzero(cand)
    lat_s, lon_s = grid.lat[jj], grid.lon[ii]
    us, vs = u[jj, ii], v[jj, ii]
    spd = np.hypot(us, vs)
    ok = spd > 1.0
    ux, uy = np.where(ok, us / np.maximum(spd, 1e-9), 0.0), np.where(ok, vs / np.maximum(spd, 1e-9), 0.0)
    alive = ok.copy()
    fetch = np.zeros(jj.size)
    for d in np.arange(OW_FETCH_STEP_KM, cfg.lake_fetch_km + OW_FETCH_STEP_KM / 2, OW_FETCH_STEP_KM):
        dlon, dlat = _km_to_deg(-d * ux, -d * uy, lat_s)
        j, i, inside = grid.nearest_index(lon_s + dlon, lat_s + dlat)
        alive &= inside & water[j, i]
        fetch = np.where(alive, d, fetch)
    src = np.zeros(cand.shape, dtype=bool)
    src[jj[fetch >= cfg.lake_fetch_km - 1e-6], ii[fetch >= cfg.lake_fetch_km - 1e-6]] = True
    info["sources"] = int(src.sum())
    if not src.any():
        return np.zeros(SOLVE.shape, dtype=bool), info
    tlon = np.arange(EXTENT.west, EXTENT.east + 1e-9, OW_TARGET_DEG)
    tlat = np.arange(EXTENT.north, EXTENT.south - 1e-9, -OW_TARGET_DEG)
    LON, LAT = np.meshgrid(tlon, tlat)
    ut = grid.sample(u, LON.ravel(), LAT.ravel())
    vt = grid.sample(v, LON.ravel(), LAT.ravel())
    sp = np.hypot(ut, vt)
    wx = np.where(sp > 1.0, ut / np.maximum(sp, 1e-9), 0.0)
    wy = np.where(sp > 1.0, vt / np.maximum(sp, 1e-9), 0.0)
    nx_, ny_ = wy, -wx                     # cross-wind unit vector
    lon0, lat0 = LON.ravel(), LAT.ravel()
    hit = np.zeros(lon0.size, dtype=bool)
    cs = np.arange(-OW_SIDE_KM, OW_SIDE_KM + 1e-9, OW_ZONE_STEP_KM)
    for d in np.arange(0.0, cfg.lake_zone_km + 1e-9, OW_ZONE_STEP_KM):
        for c in cs:
            ex = -d * wx + c * nx_
            ey = -d * wy + c * ny_
            dlon, dlat = _km_to_deg(ex, ey, lat0)
            j, i, inside = grid.nearest_index(lon0 + dlon, lat0 + dlat)
            hit |= inside & src[j, i]
    hit = hit.reshape(LAT.shape)
    ei = np.clip(np.floor((SOLVE.lons - EXTENT.west) / OW_TARGET_DEG + 0.5).astype(np.int64), 0, len(tlon) - 1)
    ej = np.clip(np.floor((EXTENT.north - SOLVE.lats) / OW_TARGET_DEG + 0.5).astype(np.int64), 0, len(tlat) - 1)
    mask = hit[ej[:, None], ei[None, :]]
    info["frac"] = float(mask.mean())
    return mask, info


__all__ = [
    "esat", "moist_lapse", "lt_coeffs", "moist_nm", "good_size", "auto_pad", "pad_taper", "LTKernel", "lt_precip",
    "ForcingGrid", "level_index", "steering_fields", "WindowForcing", "window_forcing", "window_box", "steadiness",
    "kernel_for", "solve", "solve_window", "HALO_PX", "RangeGeom", "range_geometry", "froude_numbers", "froude_factor", "blocked_mask",
    "openwater_mask", "lake_cells", "OW_LAKE_BOXES", "OW_SHALLOW_RH700_PCT", "GAMMA_ENV", "STEER_P",
]
