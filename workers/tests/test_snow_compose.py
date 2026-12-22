"""B3 science core: the per-step pipeline `compose.compose_run` and `compose.window_percentiles` (DESIGN 1.1, 1.6, O9;
CONTRACTS C4, C6, C10-C12). Synthetic full-size bundles (B2 is built in parallel); no network, no DEM cache."""
import math
import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from nesurf.snow import bundle as B
from nesurf.snow import compose
from nesurf.snow import config as C
from nesurf.snow import dem, encode
from nesurf.snow import grid as G
from nesurf.snow import orographic as oro

CYCLE = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)
GFS_LAT = np.round(np.arange(50.5, 34.5 - 1e-9, -0.25), 4)
GFS_LON = np.round(np.arange(-80.5, -54.5 + 1e-9, 0.25), 4)
LEV = B.GFS_LEVELS_HPA
HILL = (-71.3, 44.27)       # 1500 m round hill (Whites-like)
RIDGE = (-72.8, 44.5)       # 1100 m N-S ridge (Greens-like)
NBM_EAST = -62.0            # synthetic NBM edge
WET_BOX = (-75.0, 42.5, -69.0, 46.5)
START = replace(C.START, mode="lt_additive")
PHYS0 = C.SnowConfig(mode="phys0")


# ---------------------------------------------------------------- synthetic inputs

def std_column(t_sfc=268.0, lapse=6.5e-3, z_sfc=100.0):
    p = np.array(LEV, float)
    z = z_sfc + t_sfc / lapse * (1 - (p / 1000.0) ** (287.04 * lapse / 9.81))
    return t_sfc - lapse * (z - z_sfc), z


def make_forcing(valid, u=12.0, v=-4.0, rh=95.0, land=None, tsfc_water=None, fill=True, rh700=None):
    ny, nx, nl = len(GFS_LAT), len(GFS_LON), len(LEV)
    t, z = std_column()
    shp = (nl, ny, nx)
    U = np.broadcast_to(np.asarray(u, np.float32), shp).astype(np.float32)
    V = np.broadcast_to(np.asarray(v, np.float32), shp).astype(np.float32)
    T = np.broadcast_to(t[:, None, None], shp).astype(np.float32)
    GH = np.broadcast_to(z[:, None, None], shp).astype(np.float32)
    RH = np.full(shp, rh, np.float32)
    if rh700 is not None:
        RH[LEV.index(700)] = rh700
    land = np.ones((ny, nx), np.float32) if land is None else land.astype(np.float32)
    tsfc = np.full((ny, nx), t[0] + 1.0, np.float32)
    if tsfc_water is not None:
        tsfc = np.where(land < 0.5, np.float32(tsfc_water), tsfc).astype(np.float32)
    kw = dict(fill_levels_hpa=None, fill_t_k=None, fill_rh_pct=None, fill_gh_m=None)
    if fill:
        ix = [LEV.index(x) for x in B.FILL_LEVELS_HPA]
        kw = dict(fill_levels_hpa=B.FILL_LEVELS_HPA, fill_t_k=T[ix].copy(), fill_rh_pct=RH[ix].copy(), fill_gh_m=GH[ix].copy())
    return B.Forcing(valid=valid, lat=GFS_LAT.copy(), lon=GFS_LON.copy(), levels_hpa=LEV, u=U, v=V, t_k=T, rh_pct=RH, gh_m=GH,
                     t_sfc_k=tsfc, land=land, icec=np.zeros((ny, nx), np.float32), **kw)


def make_statics():
    lon, lat = G.SOLVE.mesh()
    kx = G.DEG_M / 1000 * np.cos(np.radians(lat))
    x, y = (lon - RIDGE[0]) * kx, (lat - RIDGE[1]) * G.DEG_M / 1000
    h = 1100 * np.exp(-(x / 8.0) ** 2) * np.exp(-(np.maximum(np.abs(y) - 50, 0) / 10.0) ** 2)
    x, y = (lon - HILL[0]) * kx, (lat - HILL[1]) * G.DEG_M / 1000
    h = (h + 1500 * np.exp(-0.5 * (x ** 2 + y ** 2) / 12.0 ** 2)).astype(np.float32)
    hN = G.area_mean_e_to_n(h).astype(np.float64)
    zlo = (np.floor(np.maximum(hN - 60, 0) / 10) * 10).astype(np.int16)
    zhi = (np.ceil((hN + 90) / 10) * 10).astype(np.int16)
    zc = dem.smooth_fwhm(h, 2.5)
    land = np.ones(G.NODES.shape, bool)
    st = dem.Statics(h_E=h, zlo_N=zlo, zhi_N=zhi, land_N=land, ocean_zero_N=~land, z_cell_E=zc,
                     z_cell_N=G.area_mean_e_to_n(zc), ranges=dem.build_ranges(h), dem_hash="synthetic-b3-compose",
                     geometry_png=Path("/nonexistent"), meta={})
    st.clim_E = (600.0 + 0.6 * h).astype(np.float32)   # synthetic cool-season climatology (mode clim)
    return st


def make_bundle(dts=(1, 1, 1, 1), rate=1.0, rh=95.0, snowlr=12.0, fill=True, wet_box=WET_BOX, origin=None, forcing_fn=None,
                pct=None):
    lon, lat = G.SOLVE.mesh()
    nbm = lon < NBM_EAST
    edge = np.where(nbm, (NBM_EAST - lon) * G.DEG_M / 1000 * np.cos(np.radians(lat)), 0.0).astype(np.float32)
    r = np.full(G.SOLVE.shape, rate, np.float32)
    if wet_box is not None:
        w, s, e, n = wet_box
        r = np.where((lon >= w) & (lon <= e) & (lat >= s) & (lat <= n), r, 0.0).astype(np.float32)
        if fill:   # keep the fill region wet too (outside NBM and the 75 km band)
            r = np.where(lon > NBM_EAST - 1.5, np.float32(rate), r).astype(np.float32)
    nan = np.float32(np.nan)
    on = lambda v: np.where(nbm, np.float32(v), nan).astype(np.float32)
    sl, ps, psl, slr, t2 = on(400.0), on(0.85), on(0.05), on(snowlr), on(-3.0)
    steps, t, cache = [], CYCLE, {}
    for dt in dts:
        if dt not in cache:
            cache[dt] = (np.where(nbm, r * dt, nan).astype(np.float32), (r * dt * 1.1).astype(np.float32) if fill else None,
                         np.where(nbm, r * dt * 12 * 0.85 / 25.4, nan).astype(np.float32))
        q, qf, sa = cache[dt]
        steps.append(B.MemoryStepLoader(B.StepInputs(t0=t, t1=t + timedelta(hours=dt), qpf_mm=q, snowlvl_m=sl, psnow=ps,
                                                     psleet=psl, snowlr=slr, t2m_c=t2, qpf_fill_mm=qf, nbm_snowamt_in=sa)))
        t += timedelta(hours=dt)
    nf = int(math.ceil((t - CYCLE).total_seconds() / 3600 / 3)) + 1
    fn = forcing_fn or (lambda valid: make_forcing(valid, rh=rh, fill=fill))
    forc = [fn(CYCLE + timedelta(hours=3 * i)) for i in range(nf)]
    run = B.RunId("blendv5.0", CYCLE, CYCLE - timedelta(hours=6), "ecmwf" if fill else "none", CYCLE if fill else None)
    meta = {} if origin is None else {"origin": origin.strftime("%Y-%m-%dT%H:%M:%SZ")}
    b = B.InputBundle(run=run, steps=steps, forcing=forc, pct={}, nbm_mask=nbm, edge_dist_km=edge, timings={}, meta=meta)
    if pct is not None:
        for key, (start, end) in pct["windows"].items():
            pk = {"24h": "qpf24", "72h": "qpf72"}[key]
            b.pct[pk] = {p: np.where(nbm, np.float32(v), nan).astype(np.float32) for p, v in zip((10, 50, 90), pct["values"])}
            b.pct[pk]["valid"] = end
    return b


class _Times:
    """A bundle stand-in with only step times (the time rules need nothing else)."""

    def __init__(self, ends, cycle=CYCLE):
        class S:
            def __init__(self, t0, t1):
                self.t0, self.t1 = t0, t1
        self.run = B.RunId("blendv5.0", cycle, cycle, "none", None)
        prev = 0
        self.steps = []
        for e in ends:
            self.steps.append(S(cycle + timedelta(hours=prev), cycle + timedelta(hours=e)))
            prev = e
        self.meta = {}


def node_ij(lon, lat):
    i, j = G.NODES.nearest(lon, lat)
    return int(j), int(i)


def run(b, st, cfg, **kw):
    kw.setdefault("pct_windows", {})
    return list(compose.compose_run(b, st, cfg, **kw))


# ---------------------------------------------------------------- time rules

class TimeRulesTest(unittest.TestCase):
    def test_pct_windows_c6_example(self):
        b = _Times(B.internal_step_ends(264))
        origin = CYCLE + timedelta(hours=2)            # cycle 12Z, origin 14Z
        w = compose.pct_windows(b, origin)
        self.assertEqual(w["24h"], (CYCLE + timedelta(hours=6), CYCLE + timedelta(hours=30)))    # 18Z to 18Z
        self.assertEqual(w["72h"], (CYCLE + timedelta(hours=6), CYCLE + timedelta(hours=78)))
        for o in range(0, 12):
            for key, span in (("24h", 24), ("72h", 72)):
                s, e = compose.pct_windows(b, CYCLE + timedelta(hours=o))[key]
                self.assertEqual(e - s, timedelta(hours=span))
                self.assertGreaterEqual(s, CYCLE + timedelta(hours=o))
                self.assertEqual((e - CYCLE).total_seconds() % (6 * 3600), 0)
                self.assertLess(s - (CYCLE + timedelta(hours=o)), timedelta(hours=6))

    def test_pct_windows_follow_the_published_nbm_valid_time(self):
        # NBM qpf72pNN is valid only at 00/12Z (12z cycle: f072, f084, ...; 06z: f078, f090, ...) [V S3 listings 2026-10-02]:
        # cycle 12Z, origin 14Z -> the first full 72 h window ends at 00Z (f084), not at the 6-hourly rule's 18Z (f078), whose
        # end has no NBM 72 h percentile (window_percentiles then refused the window). B2/B3 review regression.
        b = _Times(B.internal_step_ends(264))
        b.pct = {"qpf24": {"valid": CYCLE + timedelta(hours=30)}, "qpf72": {"valid": CYCLE + timedelta(hours=84)}}
        origin = CYCLE + timedelta(hours=2)
        w = compose.pct_windows(b, origin)
        self.assertEqual(w["24h"], (CYCLE + timedelta(hours=6), CYCLE + timedelta(hours=30)))
        self.assertEqual(w["72h"], (CYCLE + timedelta(hours=12), CYCLE + timedelta(hours=84)))
        # a held percentile window that starts before the origin cannot be served: left out, never a mismatched window
        b.pct["qpf72"]["valid"] = CYCLE + timedelta(hours=72)
        self.assertNotIn("72h", compose.pct_windows(b, origin))
        self.assertIn("24h", compose.pct_windows(b, origin))

    def test_default_out_hours(self):
        ends = B.internal_step_ends(264)
        b = _Times(ends)
        origin = CYCLE + timedelta(hours=2)
        hrs = compose.default_out_hours(b, origin)
        bounds = {CYCLE + timedelta(hours=e) for e in ends}
        self.assertEqual(hrs[:37], list(range(37)))
        self.assertEqual(hrs[37:42], [37, 40, 43, 46, 49])          # leads 39..51, 3-hourly to the first boundary >= +48 h
        self.assertEqual(hrs[42], 52)                              # then NBM 6-hourly boundaries (lead 54, ...)
        self.assertEqual(hrs[-1], 262)
        self.assertEqual(len(hrs), 78)
        for h in hrs[1:]:
            self.assertIn(origin + timedelta(hours=h), bounds)
        self.assertEqual(hrs, sorted(set(hrs)))

    def test_run_origin(self):
        self.assertEqual(compose.run_origin(datetime(2026, 10, 2, 13, 52, 11, tzinfo=timezone.utc)),
                         datetime(2026, 10, 2, 14, tzinfo=timezone.utc))
        self.assertEqual(compose.run_origin(datetime(2026, 10, 2, 14, tzinfo=timezone.utc)),
                         datetime(2026, 10, 2, 14, tzinfo=timezone.utc))

    def test_feather_weight(self):
        w = compose.feather_weight(np.array([0.0, 10.0, 37.5, 75.0, 200.0]))
        self.assertEqual(float(w[0]), 0.0)
        self.assertEqual(float(w[3]), 1.0)
        self.assertEqual(float(w[4]), 1.0)
        self.assertAlmostEqual(float(w[2]), 0.5, places=6)
        self.assertTrue(np.all(np.diff(w) >= 0))


# ---------------------------------------------------------------- unit pieces of the QPF adjustment

class IncrementUnitTest(unittest.TestCase):
    def test_cap_never_cuts_nbm_and_bounds_q(self):
        rng = np.random.default_rng(5)
        q = rng.uniform(0.5, 2.0, (64, 64)).astype(np.float32)
        q[10, 10] = 100.0                                   # one extreme NBM pixel
        wet = np.ones(q.shape, bool)
        a = np.full(q.shape, 50.0, np.float32)              # a huge windward LT response everywhere
        inc, n_wet, n_cap = compose.additive_increment(q, wet, a, 0.5, 1.0, 3.0, 100)
        p95 = np.percentile(q[wet], 95)
        self.assertEqual(float(inc[10, 10]), 0.0)           # the extreme pixel keeps exactly its value
        Q = np.maximum(0, q + inc)
        self.assertEqual(float(Q[10, 10]), 100.0)
        self.assertTrue(np.all(Q <= np.maximum(q, 3.0 * p95) + 1e-5))
        self.assertTrue(np.all(Q >= q))                     # a positive response never lowers NBM
        self.assertGreater(n_cap, 0)
        self.assertEqual(n_wet, q.size)

    def test_negative_increment_passes_the_cap(self):
        q = np.ones((32, 32), np.float32)
        a = np.full(q.shape, -0.4, np.float32)
        inc, _, _ = compose.additive_increment(q, np.ones(q.shape, bool), a, 1.0, 1.0, 3.0, 100)
        np.testing.assert_allclose(inc, -0.4)

    def test_fewer_than_min_wet_pixels_no_increment(self):
        q = np.ones((32, 32), np.float32)
        a = np.ones(q.shape, np.float32)
        wet = np.zeros(q.shape, bool)
        wet.flat[:99] = True
        self.assertIsNone(compose.additive_increment(q, wet, a, 0.5, 1.0, 3.0, 100)[0])
        wet.flat[:100] = True
        self.assertIsNotNone(compose.additive_increment(q, wet, a, 0.5, 1.0, 3.0, 100)[0])
        # an all-dry window adds nothing (and no NaN from an empty percentile)
        inc, n, _ = compose.additive_increment(q, np.zeros(q.shape, bool), a, 0.5, 1.0, 3.0, 100)
        self.assertIsNone(inc)
        self.assertEqual(n, 0)
        r, n = compose.ratio_factor(q, np.zeros(q.shape, bool), a, a, 0.5, 1.0, 0.5, 2.0, 100)
        self.assertIsNone(r)

    def test_redistribute_conserves_block_means(self):
        rng = np.random.default_rng(2)
        ref = rng.uniform(0, 3, (100, 130))
        ref[:7, :9] = np.nan                                 # outside NBM
        adj = ref * rng.uniform(0.3, 2.5, ref.shape)
        out = compose.block_rescale(adj, ref, 17, 16)
        for j0 in range(0, 100, 17):
            for i0 in range(0, 130, 16):
                a = out[j0:j0 + 17, i0:i0 + 16]
                b = ref[j0:j0 + 17, i0:i0 + 16]
                m = np.isfinite(b)
                if m.any():
                    self.assertAlmostEqual(float(np.nansum(a[m])), float(np.sum(b[m])), places=3)
        self.assertTrue(np.isnan(out[:7, :9]).all())
        by, bx = compose.block_shape(15.0)
        self.assertEqual((by, bx), (17, 15))      # 15 km / 0.890 km and / 1.025 km (E pixel at 42.5 N)

    def test_ratio_guard_lee_never_above_one(self):
        """The lee of a Gaussian hill, where full-resolution LT says it is (nearly) dry -- P_bg + P_LT(h) below a quarter of P_bg --
        never gets R > 1 with the guard; the reference's 1e-3 mm/h floor (lt_reference.py:164) puts R at the upper clip there,
        doubling NBM where LT says dry (DESIGN 1.1). (Further downstream, inside the longer lee of the smoothed hill, R > 1 is
        the method's intended signal and is bounded by r_max.)"""
        n = 384
        y, x = np.mgrid[0:n, 0:n]
        h = 1500 * np.exp(-0.5 * ((x - 192) ** 2 + (y - 192) ** 2) / 10.0 ** 2)
        g = dem.smooth_fwhm(np.pad(h, ((0, G.SOLVE.ny - n), (0, G.SOLVE.nx - n))), 15.0)[:n, :n]
        wf = oro.WindowForcing(U=15.0, V=0.0, T_ref=268.0, p_ref=85000.0, rh=95.0, nm=0.005, lat=44.0, st=1.0)
        r = oro.solve(h, 900.0, 890.0, wf, START, residuals=[h - g], lift=False, full_precip=True)
        P_h, P_g = r["P_h"].astype(np.float64), (r["P_h"] - r["dP"][0]).astype(np.float64)
        wet = np.ones(h.shape, bool)
        for pbg in (0.3, 1.0):
            q = np.full(h.shape, pbg, np.float32)
            R, _ = compose.ratio_factor(q, wet, P_h, P_g, 1.0, 1.0, 0.5, 2.0, 100)
            lee_dry = (x > 192) & (pbg + P_h < 0.25 * pbg)
            self.assertGreater(lee_dry.sum(), 500)
            self.assertLessEqual(float(R[lee_dry].max()), 1.0)
            self.assertTrue(np.all((R >= 0.5) & (R <= 2.0)))
            old = compose.ratio_unguarded(pbg, P_h, P_g)
            self.assertTrue((old[lee_dry] >= 2.0 - 1e-9).any())
        # alpha = 0 -> R = 1
        self.assertIsNone(compose.ratio_factor(q, wet, P_h, P_g, 0.0, 1.0, 0.5, 2.0, 100)[0])

    def test_clim_ratio(self):
        c = np.array([[500.0, 1000.0, 0.0]])
        g = np.array([[500.0, 400.0, 300.0]])
        np.testing.assert_allclose(compose.clim_ratio(c, g, 1.0, 0.5, 2.0), [[1.0, 2.0, 1.0]])
        np.testing.assert_allclose(compose.clim_ratio(c, g, 0.5, 0.5, 2.0), [[1.0, math.sqrt(2.5), 1.0]])


# ---------------------------------------------------------------- compose_run on synthetic bundles

class ComposeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.st = make_statics()
        cls.win = compose.windows_covering([HILL, RIDGE], 512)

    def assert_fields_ok(self, sfs):
        prev = None
        for sf in sfs:
            sf.check()
            self.assertFalse(np.isnan(sf.cum_in).any())
            self.assertFalse(np.isnan(sf.rate_mm_h).any())
            self.assertFalse(np.isnan(sf.snowlevel_m).any())
            self.assertTrue(np.isin(sf.flag, encode.STEP_FLAGS).all())
            if prev is not None:
                self.assertTrue(np.all(sf.cum_in >= prev.cum_in))     # cumulative, non-decreasing per node and level
            prev = sf
            q = encode.quantize_step(sf, ocean_mask=None)
            self.assertEqual(q.shape, (4, 1001, 1151, 3))

    def test_all_modes_run(self):
        """Acceptance: every mode of C10 runs on a synthetic bundle."""
        b = make_bundle(dts=(1, 1, 1))
        flat = node_ij(-74.5, 43.0)
        for mode in C.MODES:
            with self.subTest(mode=mode):
                cfg = replace(START, mode=mode) if mode in C.LT_MODES else C.SnowConfig(mode=mode, lapse_beta_per_100m=0.05)
                sfs = run(b, self.st, cfg, out_hours=[0, 1, 3], windows=self.win)
                self.assertEqual([s.h for s in sfs], [0, 1, 3])
                self.assert_fields_ok(sfs)
                self.assertGreater(float(sfs[-1].cum_in.max()), 0.5)
                if mode != "proto":   # proto's phi(z, SL=400) is 0 at a 0-90 m node
                    self.assertGreater(float(sfs[-1].cum_in[:, flat[0], flat[1]].max()), 0.5)
                self.assertIsNotNone(sfs[-1].lift_mm_h)

    def test_flat_node_snow_is_nbm_phase_times_qpf(self):
        """At a flat node every level sits at the NBM-cell height and below the ramp, so Psnow = NBM's P(snow) (delta rule) and
        dS = Q (Psnow SLR + 2 Psleet) / 25.4 exactly."""
        b = make_bundle(dts=(1, 1, 1, 1))
        j, i = node_ij(-74.5, 43.0)
        self.assertEqual(int(self.st.zhi_N[j, i]), 90)
        for cfg in (PHYS0, START):
            sf = run(b, self.st, cfg, out_hours=[4], windows=self.win)[-1]
            np.testing.assert_allclose(sf.cum_in[:, j, i], 4 * (0.85 * 12 + 2 * 0.05) / 25.4, rtol=1e-5)
            self.assertAlmostEqual(float(sf.rate_mm_h[j, i]), 1.0, places=5)
            self.assertAlmostEqual(float(sf.snowlevel_m[j, i]), 400.0, places=3)

    def test_slr_fallback_where_snowlr_zero(self):
        b = make_bundle(dts=(1, 1), snowlr=0.0)
        j, i = node_ij(-74.5, 43.0)
        sf = run(b, self.st, PHYS0, out_hours=[2], windows=self.win)[-1]
        ku = 12 + (271.16 - 268.0)        # Tmax above a 0-90 m node = the 268 K at the column base (1000 hPa, 100 m)
        np.testing.assert_allclose(sf.cum_in[:, j, i], 2 * (0.85 * ku + 2 * 0.05) / 25.4, rtol=1e-4)

    def test_alpha_zero_equals_nbm(self):
        b = make_bundle()
        a = run(b, self.st, replace(START, alpha=0.0), out_hours=[2, 4], windows=self.win)
        p = run(b, self.st, PHYS0, out_hours=[2, 4], windows=self.win)
        for x, y in zip(a, p):
            np.testing.assert_array_equal(x.cum_in, y.cum_in)
            np.testing.assert_array_equal(x.rate_mm_h, y.rate_mm_h)
        # and LT at alpha 0.5 does change the hill
        lt = run(b, self.st, START, out_hours=[4], windows=self.win)[-1]
        j, i = node_ij(*HILL)
        self.assertFalse(np.allclose(lt.cum_in[:, j - 20:j + 20, i - 20:i + 20], p[-1].cum_in[:, j - 20:j + 20, i - 20:i + 20]))
        self.assertTrue((lt.flag[j, i], p[-1].flag[j, i]) == (170, 85))

    def test_dry_air_and_dry_steps_add_nothing(self):
        # RH below the wet threshold: no increment anywhere
        b = make_bundle(rh=60.0)
        np.testing.assert_array_equal(run(b, self.st, START, out_hours=[4], windows=self.win)[-1].cum_in,
                                      run(b, self.st, PHYS0, out_hours=[4], windows=self.win)[-1].cum_in)
        # no precipitation at all: zero snow, no NaN, lift only 0 where dry
        b = make_bundle(rate=0.0, rh=60.0)
        sfs = run(b, self.st, START, out_hours=[2, 4], windows=self.win)
        self.assert_fields_ok(sfs)
        self.assertEqual(float(np.abs(sfs[-1].cum_in).max()), 0.0)
        self.assertEqual(float(np.nanmax(np.abs(sfs[-1].lift_mm_h))), 0.0)   # RH 60% < 85%: "no lift"
        self.assertFalse(np.isnan(sfs[-1].lift_mm_h).any())

    def test_openwater_mask_zeroes_the_increment(self):
        land = np.ones((len(GFS_LAT), len(GFS_LON)), np.float32)
        land[np.ix_((GFS_LAT >= 43.75) & (GFS_LAT <= 44.75), (GFS_LON >= -74.0) & (GFS_LON <= -72.25))] = 0.0
        t850 = std_column()[0][LEV.index(850)]
        fn = lambda valid: make_forcing(valid, u=12.0, v=0.0, land=land, tsfc_water=t850 + 20.0)
        b = make_bundle(forcing_fn=fn)
        spec = replace(START, owmask="spec")          # the DESIGN 1.4 rule as written (saturated column here)
        lt = run(b, self.st, spec, out_hours=[4], windows=self.win)[-1]
        p0 = run(b, self.st, PHYS0, out_hours=[4], windows=self.win)[-1]
        j, i = node_ij(*HILL)
        sl = (slice(None), slice(j - 10, j + 11), slice(i - 10, i + 11))
        np.testing.assert_array_equal(lt.cum_in[sl], p0.cum_in[sl])
        self.assertGreater(lt.diag["openwater_frac"], 0.0)
        self.assertTrue(np.isnan(lt.lift_mm_h[G.SOLVE.nearest(*HILL)[1], G.SOLVE.nearest(*HILL)[0]]))   # "not estimated"
        # review-2 fix: LT is off there, so the hill's nodes are flagged NBM (85), not NBM + LT (170); outside the mask 170
        self.assertTrue((lt.flag[j - 10:j + 11, i - 10:i + 11] == 85).all())
        jo, io = node_ij(-71.3, 46.0)                 # 190 km north of the hill: outside the 30 km side band
        self.assertEqual(int(lt.flag[jo, io]), 170)
        # same forcing without the warm open water: LT changes the hill, flag 170
        b2 = make_bundle(forcing_fn=lambda valid: make_forcing(valid, u=12.0, v=0.0))
        lt2 = run(b2, self.st, START, out_hours=[4], windows=self.win)[-1]
        self.assertFalse(np.array_equal(lt2.cum_in[sl], p0.cum_in[sl]))
        self.assertEqual(int(lt2.flag[j, i]), 170)
        # owmask "shallow" (START default): the saturated (synoptic) column does not mask -> same as no open water
        sh = run(b, self.st, START, out_hours=[4], windows=self.win)[-1]
        np.testing.assert_array_equal(sh.cum_in, lt2.cum_in)
        self.assertEqual(sh.diag["openwater_frac"], 0.0)
        self.assertEqual(int(sh.flag[j, i]), 170)
        # ... and a dry 700 hPa layer over the same water (shallow convection) masks it again, exactly like the rule as written
        b3 = make_bundle(forcing_fn=lambda valid: make_forcing(valid, u=12.0, v=0.0, land=land, tsfc_water=t850 + 20.0,
                                                               rh700=40.0))
        sh3 = run(b3, self.st, START, out_hours=[4], windows=self.win)[-1]
        np.testing.assert_array_equal(sh3.cum_in[sl], p0.cum_in[sl])
        self.assertTrue((sh3.flag[j - 10:j + 11, i - 10:i + 11] == 85).all())

    def test_steadiness_taper_closed_low(self):
        ws = G.windows(512)
        n = min(self.win, key=lambda k: math.hypot(ws[k].lon_c - HILL[0], ws[k].lat_c - HILL[1]))
        LON, LAT = np.meshgrid(GFS_LON, GFS_LAT)
        u = -(LAT - ws[n].lat_c) * 6.0                 # a closed low centred on the hill's window
        v = (LON - ws[n].lon_c) * 6.0 * math.cos(math.radians(ws[n].lat_c))
        b = make_bundle(forcing_fn=lambda valid: make_forcing(valid, u=u, v=v))
        lt = run(b, self.st, START, out_hours=[4], windows=[n])[-1]
        p0 = run(b, self.st, PHYS0, out_hours=[4], windows=[n])[-1]
        self.assertLess(max(lt.diag["steady"]), 0.1)
        np.testing.assert_array_equal(lt.cum_in, p0.cum_in)
        nos = run(b, self.st, replace(START, steady=False), out_hours=[4], windows=[n])[-1]
        self.assertFalse(np.array_equal(nos.cum_in, p0.cum_in))

    def test_raw_six_hour_interval_preserves_intermediate_level(self):
        b = make_bundle(dts=(3, 3, 3), fill=False)
        for loader, height in zip(b.steps, (1200, 1700, 2200)):
            si = loader.load()
            si.snowlvl_m = np.where(b.nbm_mask, height, np.nan).astype(np.float32)
        early, late = run(b, self.st, C.SnowConfig(mode="nbm_raw"), out_hours=[3, 9], windows=self.win)
        self.assertIsNone(early.mid_snowlevel_m)
        pixel = node_ij(-71, 45)
        self.assertAlmostEqual(float(late.mid_snowlevel_m[pixel]), 1700, places=2)
        self.assertAlmostEqual(float(late.snowlevel_m[pixel]), 2200, places=2)

    def test_nbm_raw_nine_equal_levels_and_flags(self):
        b = make_bundle(wet_box=None)
        sf = run(b, self.st, C.SnowConfig(mode="nbm_raw"), out_hours=[2], windows=self.win)[-1]
        self.assertGreater((sf.flag == 85).mean(), 0.5)
        deep = (sf.flag == 85) & (G.NODES.mesh()[0] < NBM_EAST - 1.5)    # w = 1: NBM snowamt only
        c = sf.cum_in[:, deep]
        self.assertTrue(np.all(c == c[0:1]))
        self.assertTrue(np.isin(np.unique(sf.flag), [85, 255]).all())
        j, i = node_ij(-58.0, 47.0)          # outside NBM: fill
        self.assertEqual(int(sf.flag[j, i]), 255)
        self.assertGreater(float(sf.cum_in[0, j, i]), 0.0)

    def test_feather_and_seam(self):
        b = make_bundle(wet_box=None)
        no_fill = make_bundle(wet_box=None, fill=False)
        sf = run(b, self.st, PHYS0, out_hours=[3], windows=self.win)[-1]
        sf0 = run(no_fill, self.st, PHYS0, out_hours=[3], windows=self.win)[-1]
        deep = node_ij(NBM_EAST - 1.5, 45.0)       # about 118 km inside the edge: w = 1, the fill never leaks in
        np.testing.assert_array_equal(sf.cum_in[:, deep[0], deep[1]], sf0.cum_in[:, deep[0], deep[1]])
        band = node_ij(NBM_EAST - 0.3, 45.0)       # about 24 km inside: blended
        self.assertNotEqual(float(sf.rate_mm_h[band]), float(sf0.rate_mm_h[band]))
        self.assertAlmostEqual(sf.diag["seam_ratio"], 1.1, places=4)      # synthetic fill = 1.1 x NBM
        out = node_ij(NBM_EAST + 2.0, 45.0)
        self.assertEqual(int(sf0.flag[out]), 0)                            # no NBM, no fill: no forecast
        self.assertEqual(float(sf0.cum_in[:, out[0], out[1]].max()), 0.0)

    def test_windows_covering_gives_exact_values_at_points(self):
        b = make_bundle(dts=(1, 1))
        pts = [HILL, (-71.9, 44.0)]
        full = run(b, self.st, START, out_hours=[2], lift=False)[-1]
        sub = run(b, self.st, START, out_hours=[2], lift=False, windows=compose.windows_covering(pts))[-1]
        lon = np.array([p[0] for p in pts])
        lat = np.array([p[1] for p in pts])
        for z in (0.0, 800.0, 1500.0):
            a, _ = encode.eval_levels(lon, lat, np.full(2, z), full.cum_in, full.flag, self.st.zlo_N, self.st.zhi_N)
            c, _ = encode.eval_levels(lon, lat, np.full(2, z), sub.cum_in, sub.flag, self.st.zlo_N, self.st.zhi_N)
            np.testing.assert_allclose(c, a, rtol=1e-6)
        self.assertLess(len(compose.windows_covering(pts)), 25)

    def test_windows_covering_redistribute_includes_the_block_reach(self):
        # lt_redistribute rescales whole heff blocks: with cfg the covering set grows by one block so a partial run stays exact
        # at the points (E col 370 is inside window column 0 only; its 50 km block reaches window column 1) (B2/B3 review)
        cfg = replace(START, mode="lt_redistribute")
        pts = [(float(G.SOLVE.lon(370)), 44.0)]
        plain = set(compose.windows_covering(pts))
        wide = set(compose.windows_covering(pts, cfg=cfg))
        self.assertTrue(plain < wide)
        b = make_bundle(dts=(1, 1))
        full = run(b, self.st, cfg, out_hours=[2], lift=False)[-1]
        sub = run(b, self.st, cfg, out_hours=[2], lift=False, windows=sorted(wide))[-1]
        lon, lat = np.array([pts[0][0]]), np.array([pts[0][1]])
        for z in (0.0, 600.0):
            a, _ = encode.eval_levels(lon, lat, np.full(1, z), full.cum_in, full.flag, self.st.zlo_N, self.st.zhi_N)
            c, _ = encode.eval_levels(lon, lat, np.full(1, z), sub.cum_in, sub.flag, self.st.zlo_N, self.st.zhi_N)
            np.testing.assert_allclose(c, a, rtol=1e-6)
        self.assertEqual(compose.windows_covering(pts, cfg=replace(START, window_px=256)),
                         compose.windows_covering(pts, 256))

    def test_origin_live_and_replay(self):
        b = make_bundle(origin=CYCLE + timedelta(hours=2))
        sfs = run(b, self.st, PHYS0, windows=self.win, lift=False)
        self.assertEqual([s.h for s in sfs], [0, 1, 2])
        self.assertEqual(float(np.abs(sfs[0].cum_in).max()), 0.0)
        j, i = node_ij(-74.5, 43.0)
        self.assertAlmostEqual(float(sfs[0].rate_mm_h[j, i]), 1.0, places=5)          # the hour ending at origin
        np.testing.assert_allclose(sfs[2].cum_in[:, j, i], 2 * (0.85 * 12 + 0.1) / 25.4, rtol=1e-5)
        self.assertEqual(sfs[1].valid, CYCLE + timedelta(hours=3))
        rp = run(make_bundle(), self.st, PHYS0, windows=self.win, lift=False)           # replay: origin = cycle
        self.assertEqual([s.h for s in rp], [0, 1, 2, 3, 4])
        self.assertEqual(float(rp[0].rate_mm_h.max()), 0.0)
        with self.assertRaises(ValueError):
            run(b, self.st, PHYS0, out_hours=[5])                                         # beyond the bundle

    def test_lt_cache_reuses_solves(self):
        b = make_bundle(dts=(1, 1))
        cache = {}
        a = run(b, self.st, START, out_hours=[2], windows=self.win, lt_cache=cache)[-1]
        n = len(cache)
        self.assertGreater(n, 0)
        c = run(b, self.st, replace(START, alpha=1.0), out_hours=[2], windows=self.win, lt_cache=cache)[-1]
        self.assertEqual(len(cache), n)                       # alpha is a post-factor: no new solves
        d = run(b, self.st, replace(START, alpha=1.0), out_hours=[2], windows=self.win)[-1]
        np.testing.assert_array_equal(c.cum_in, d.cum_in)
        self.assertFalse(np.array_equal(a.cum_in, c.cum_in))

    def test_lift_field(self):
        b = make_bundle(dts=(1, 1))
        sf = run(b, self.st, START, out_hours=[2])[-1]
        L = sf.lift_mm_h
        self.assertEqual(L.shape, G.SOLVE.shape)
        i, j = G.SOLVE.nearest(*HILL)
        dx = int(round(15 / (G.SOLVE.dlon * 111.195 * math.cos(math.radians(HILL[1])))))
        self.assertGreater(float(L[j, i - dx]), 0.5)        # windward (west) slope of the hill under a westerly: rising
        self.assertLess(float(L[j, i + dx]), -0.5)          # lee: sinking
        q = encode.quantize_lift(L)
        self.assertTrue((q > 128).any() and (q < 128).any())
        self.assertIn("froude", sf.diag)
        self.assertEqual(len(sf.diag["steady"]), 25)


class PercentileTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.st = make_statics()
        cls.win = compose.windows_covering([HILL, RIDGE], 512)
        cls.pts = [("flat:base", -74.5, 43.0, 0.0), ("hill:summit", HILL[0], HILL[1], 1500.0), ("out:x", -58.0, 47.0, 100.0)]

    def _sf_end(self, b, cfg, key="24h"):
        pw = {key: (CYCLE, CYCLE + timedelta(hours=24))}
        sfs = list(compose.compose_run(b, self.st, cfg, windows=self.win, out_hours=[24], pct_windows=pw, lift=False))
        return sfs[-1], pw

    def test_dry_window_with_wet_p90_is_finite_and_uses_lt_factor_one(self):
        pw = {"24h": (CYCLE, CYCLE + timedelta(hours=24))}
        b = make_bundle(dts=(6, 6, 6, 6), rate=0.0, pct={"windows": pw, "values": (0.0, 0.0, 20.0)})
        sf, _ = self._sf_end(b, START)
        self.assertIsNotNone(sf.window_sums)
        self.assertEqual(set(sf.window_sums), {"24h"})
        out = compose.window_percentiles(b, sf, self.st, START, self.pts)
        p10, p50, p90 = out["flat:base"]["24h"]
        rho = (0.85 * 12 + 2 * 0.05) / 25.4               # fallback: [Psnow SLR + 2 Psleet] / 25.4 at the middle step
        self.assertEqual((p10, p50), (0.0, 0.0))
        self.assertAlmostEqual(p90, 20.0 * 1.0 * rho, places=4)
        self.assertTrue(all(math.isfinite(v) for v in out["hill:summit"]["24h"]))
        self.assertTrue(all(math.isnan(v) for v in out["out:x"]["24h"]))          # outside the NBM percentile grids

    def test_wet_window_uses_the_deterministic_snow_per_liquid(self):
        pw = {"24h": (CYCLE, CYCLE + timedelta(hours=24))}
        b = make_bundle(dts=(6, 6, 6, 6), pct={"windows": pw, "values": (5.0, 10.0, 20.0)})
        sf, _ = self._sf_end(b, PHYS0)
        ws = sf.window_sums["24h"]
        j, i = node_ij(-74.5, 43.0)
        self.assertAlmostEqual(float(ws["q_mm"][j, i]), 24.0, places=3)
        self.assertAlmostEqual(float(ws["q_nbm_mm"][j, i]), 24.0, places=3)
        out = compose.window_percentiles(b, sf, self.st, PHYS0, self.pts)
        rho = (0.85 * 12 + 0.1) / 25.4
        np.testing.assert_allclose(out["flat:base"]["24h"], [5 * rho, 10 * rho, 20 * rho], rtol=1e-4)
        p = out["hill:summit"]["24h"]
        self.assertTrue(p[0] <= p[1] <= p[2])
        wide = compose.window_percentiles(b, sf, self.st, replace(PHYS0, widen=2.0), self.pts)["flat:base"]["24h"]
        np.testing.assert_allclose(wide, [0.0, 10 * rho, 30 * rho], rtol=1e-4)     # p10 floored at 0
        # LT factor at the hill follows the deterministic run, clipped to [r_min, kcap]
        lt_sf, _ = self._sf_end(b, START)
        lt = compose.window_percentiles(b, lt_sf, self.st, START, self.pts)["hill:summit"]["24h"]
        self.assertTrue(all(math.isfinite(v) for v in lt))

    def test_default_windows_match_the_bundle_percentiles(self):
        # compose_run's default pct windows end at the bundle's percentile valid time (here f036, while the 6-hourly C6 rule
        # gives f030 for origin f006), so window_percentiles does not refuse them (B2/B3 review regression)
        origin = CYCLE + timedelta(hours=6)
        held = {"24h": (CYCLE + timedelta(hours=12), CYCLE + timedelta(hours=36))}
        b = make_bundle(dts=(6,) * 6, origin=origin, pct={"windows": held, "values": (5.0, 10.0, 20.0)})
        sfs = list(compose.compose_run(b, self.st, PHYS0, windows=self.win, lift=False))
        sf = [s for s in sfs if s.window_sums][-1]
        ws = sf.window_sums["24h"]
        self.assertEqual((ws["start"], ws["end"]), held["24h"])
        self.assertEqual(sf.h, 30)
        out = compose.window_percentiles(b, sf, self.st, PHYS0, self.pts)
        rho = (0.85 * 12 + 0.1) / 25.4
        np.testing.assert_allclose(out["flat:base"]["24h"], [5 * rho, 10 * rho, 20 * rho], rtol=1e-4)

    def test_pct_valid_must_match_window_end(self):
        pw = {"24h": (CYCLE, CYCLE + timedelta(hours=24))}
        b = make_bundle(dts=(6, 6, 6, 6), pct={"windows": {"24h": (CYCLE, CYCLE + timedelta(hours=18))}, "values": (1, 2, 3)})
        sf, _ = self._sf_end(b, PHYS0)
        with self.assertRaises(ValueError):
            compose.window_percentiles(b, sf, self.st, PHYS0, self.pts)


if __name__ == "__main__":
    unittest.main()
