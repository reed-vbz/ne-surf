"""B3 science core: linear theory, windows, Froude number, steadiness and the open-water convection mask
(DESIGN 1.1, 1.2a, 1.4, 1.7; `nesurf/snow/orographic.py`). No network: the port-fidelity test reads the stage-1 reference and
its cached z7 tiles from W/.scratch/snow-stage1 and is skipped when they are absent."""
import contextlib
import importlib.util
import io
import math
import unittest
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from nesurf.snow import bundle as B
from nesurf.snow import config as C
from nesurf.snow import dem
from nesurf.snow import grid as G
from nesurf.snow import orographic as oro

WORKERS = Path(__file__).resolve().parents[1]
STAGE1 = WORKERS / ".scratch" / "snow-stage1"
REF_PY = STAGE1 / "lt_reference.py"
CFG = replace(C.START, mode="lt_additive")
GFS_LAT = np.round(np.arange(50.5, 34.5 - 1e-9, -0.25), 4)
GFS_LON = np.round(np.arange(-80.5, -54.5 + 1e-9, 0.25), 4)
LEV = B.GFS_LEVELS_HPA
T0 = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)


def load_reference():
    spec = importlib.util.spec_from_file_location("lt_reference_b3", REF_PY)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def gaussian(shape, sig_px, h0=1000.0, c=None):
    ny, nx = shape
    cy, cx = (ny // 2, nx // 2) if c is None else c
    y, x = np.mgrid[0:ny, 0:nx]
    return h0 * np.exp(-0.5 * ((x - cx) ** 2 + (y - cy) ** 2) / sig_px ** 2)


def std_column(t_sfc=268.0, lapse=6.5e-3, z_sfc=100.0):
    p = np.array(LEV, float)
    z = z_sfc + t_sfc / lapse * (1 - (p / 1000.0) ** (287.04 * lapse / 9.81))
    return t_sfc - lapse * (z - z_sfc), z


def forcing(u=10.0, v=0.0, rh=95.0, land=None, icec=None, tsfc_water=None, t_sfc=268.0, rh700=None):
    ny, nx, nl = len(GFS_LAT), len(GFS_LON), len(LEV)
    t, z = std_column(t_sfc)
    shp = (nl, ny, nx)
    U = np.broadcast_to(np.asarray(u, np.float32), shp).astype(np.float32)
    V = np.broadcast_to(np.asarray(v, np.float32), shp).astype(np.float32)
    land = np.ones((ny, nx), np.float32) if land is None else land.astype(np.float32)
    tsfc = np.full((ny, nx), t[0] + 1.0, np.float32)
    if tsfc_water is not None:
        tsfc = np.where(land < 0.5, np.float32(tsfc_water), tsfc).astype(np.float32)
    return B.Forcing(valid=T0, lat=GFS_LAT.copy(), lon=GFS_LON.copy(), levels_hpa=LEV, u=U, v=V,
                     t_k=np.broadcast_to(t[:, None, None], shp).astype(np.float32),
                     rh_pct=rh_levels(shp, rh, rh700), gh_m=np.broadcast_to(z[:, None, None], shp).astype(np.float32),
                     t_sfc_k=tsfc, land=land,
                     icec=np.zeros((ny, nx), np.float32) if icec is None else icec.astype(np.float32),
                     fill_levels_hpa=None, fill_t_k=None, fill_rh_pct=None, fill_gh_m=None)


def rh_levels(shp, rh, rh700=None):
    """RH (%) on every level, optionally a different value at 700 hPa (the owmask "shallow" test)."""
    out = np.full(shp, rh, np.float32)
    if rh700 is not None:
        out[LEV.index(700)] = rh700
    return out


def e_hill(lon0, lat0, sig_km=10.0, h0=1000.0):
    lon, lat = G.SOLVE.mesh()
    kx = G.DEG_M / 1000 * np.cos(np.radians(lat))
    return (h0 * np.exp(-0.5 * (((lon - lon0) * kx) ** 2 + ((lat - lat0) * G.DEG_M / 1000) ** 2) / sig_km ** 2)
            ).astype(np.float32)


def ridge_statics():
    """N-S ridge (1100 m, half-width 8 km, 120 km long) at -72.8 E plus a round 1500 m hill at (-71.3, 44.27)."""
    lon, lat = G.SOLVE.mesh()
    kx = G.DEG_M / 1000 * np.cos(np.radians(lat))
    x, y = (lon + 72.8) * kx, (lat - 44.5) * G.DEG_M / 1000
    h = 1100 * np.exp(-(x / 8.0) ** 2) * np.exp(-(np.maximum(np.abs(y) - 50, 0) / 10.0) ** 2)
    h = (h + e_hill(-71.3, 44.27, 12.0, 1500.0)).astype(np.float32)
    hN = G.area_mean_e_to_n(h).astype(np.float64)
    zlo = (np.floor(np.maximum(hN - 60, 0) / 10) * 10).astype(np.int16)
    zhi = (np.ceil((hN + 90) / 10) * 10).astype(np.int16)
    zc = dem.smooth_fwhm(h, 2.5)
    land = np.ones(G.NODES.shape, bool)
    return dem.Statics(h_E=h, zlo_N=zlo, zhi_N=zhi, land_N=land, ocean_zero_N=~land, z_cell_E=zc,
                       z_cell_N=G.area_mean_e_to_n(zc), ranges=dem.build_ranges(h), dem_hash="synthetic-b3-ridge",
                       geometry_png=Path("/nonexistent"), meta={})


class PortFidelityTest(unittest.TestCase):
    """Acceptance (DESIGN 6.1 B3): on the same z7 input the port matches lt_reference.py within max(1% relative, 0.01 mm/h
    absolute) at Mt Washington, Mt Mansfield, Burlington and North Conway (lt_demo: 4.30x, 3.09x, 1.07x, 0.00 mm/h)."""

    @classmethod
    def setUpClass(cls):
        tiles = STAGE1 / "dem_tiles"
        if not REF_PY.exists() or not (tiles / "7_38_46.png").exists():
            raise unittest.SkipTest("stage-1 reference or its cached z7 tiles are missing")
        ref = load_reference()
        z = 7
        lon0, lat0 = -71.3033, 44.2706
        fx, fy = ref.tile_xy(lon0, lat0, z)
        x0, y0 = int(fx) - 1, int(fy) - 1
        with contextlib.redirect_stdout(io.StringIO()):
            mosaic = ref.terrarium_mosaic(z, x0, x0 + 2, y0, y0 + 2, str(tiles))
        mosaic = np.maximum(mosaic, 0.0)
        cls.px = 40075016.686 * math.cos(math.radians(lat0)) / (256 * 2 ** z)
        cx, cy = int((fx - x0) * 256), int((fy - y0) * 256)
        cls.win = mosaic[cy - 256:cy + 256, cx - 256:cx + 256]
        spd, d = 15.0, 315.0
        cls.kw = dict(U=-spd * math.sin(math.radians(d)), V=-spd * math.cos(math.radians(d)), T_ref=263.0, p_ref=85000.0,
                      gamma_env=6.5e-3, Nm=0.005, tau_c=1000.0, tau_f=1000.0, P_inf=0.5, lat=lat0)
        cls.ref = ref
        cls.a = ref.lt_precip(cls.win, cls.px, cls.px, **cls.kw)

        def pix(lo, la):
            x, y = ref.tile_xy(lo, la, z)
            return int((y - y0) * 256) - (cy - 256), int((x - x0) * 256) - (cx - 256)

        cls.sites = {"mt_washington": (pix(-71.3033, 44.2706), 4.30), "mt_mansfield": (pix(-72.8143, 44.5437), 3.09),
                     "burlington": (pix(-73.21, 44.48), 1.07), "north_conway": (pix(-71.128, 44.054), 0.0)}

    def _check(self, P):
        for name, ((r, c), demo) in self.sites.items():
            want = self.a["P"][r, c]
            tol = max(0.01 * abs(want), 0.01)
            self.assertLessEqual(abs(P[r, c] - want), tol, name)
            if demo:
                self.assertAlmostEqual(P[r, c] / 0.5, demo, places=2, msg=name)   # lt_demo_output.txt ratios
            else:
                self.assertLess(P[r, c], 0.01, name)                                # North Conway 0.00 mm/h

    def test_lt_precip_port(self):
        b = oro.lt_precip(self.win, self.px, self.px, **self.kw)
        self._check(b["P"])
        np.testing.assert_allclose(b["P"], self.a["P"], atol=1e-9)
        np.testing.assert_allclose(b["S_lt"], self.a["S_lt"], atol=1e-9)

    def test_production_solve_path(self):
        k = self.kw
        wf = oro.WindowForcing(U=k["U"], V=k["V"], T_ref=263.0, p_ref=85000.0, rh=95.0, nm=0.005, lat=k["lat"], st=1.0)
        cfg = replace(CFG, tau_c=1000.0, tau_f=1000.0)
        r = oro.solve(self.win, self.px, self.px, wf, cfg, residuals=(), lift=True, full_precip=True)
        self._check(np.maximum(r["P_h"].astype(np.float64) + 0.5, 0.0))
        np.testing.assert_allclose(r["S"], self.a["S_lt"], atol=1e-4)

    def test_rfft_equals_reference_on_odd_non_square_field(self):
        rng = np.random.default_rng(3)
        h = np.abs(rng.normal(0, 300, (201, 333))).cumsum(0).cumsum(1) % 1500
        kw = dict(U=7.0, V=-12.0, T_ref=270.0, Nm=0.003, tau_c=600.0, tau_f=1600.0, P_inf=0.2, lat=46.0)
        a = self.ref.lt_precip(h, 1100.0, 890.0, **kw)
        b = oro.lt_precip(h, 1100.0, 890.0, **kw)
        np.testing.assert_allclose(b["P_orog"], a["P_orog"], atol=1e-9)
        np.testing.assert_allclose(b["S_lt"], a["S_lt"], atol=1e-9)


class LinearTheoryTest(unittest.TestCase):
    kw = dict(U=15.0, V=0.0, T_ref=268.0, Nm=0.005, tau_c=1000.0, tau_f=1000.0, lat=44.0)

    def test_linearity_before_clip(self):
        rng = np.random.default_rng(0)
        a = gaussian((256, 256), 12.0, 1200.0) + rng.uniform(0, 50, (256, 256))
        b = gaussian((256, 256), 30.0, 600.0, c=(100, 150))
        k = oro.LTKernel(a.shape, 900.0, 890.0, **self.kw)
        pa, pb, pd = (k.apply(x, base=0.0, source=True) for x in (a, b, a - b))
        np.testing.assert_allclose(pa["P"] - pb["P"], pd["P"], atol=1e-9)
        np.testing.assert_allclose(pa["S"] - pb["S"], pd["S"], atol=1e-9)
        # shared non-zero base (the ratio mode's P_LT(G h) = P_LT(h) - P_LT(h - G h))
        base = float(np.percentile(a, 10))
        np.testing.assert_allclose(k.apply(a, base=base)["P"] - k.apply(a - b, base=0.0)["P"], k.apply(b, base=base)["P"],
                                   atol=1e-9)

    def test_flat_terrain_gives_zero(self):
        for h in (np.zeros((128, 160)), np.full((128, 160), 750.0)):
            r = oro.lt_precip(h, 900.0, 890.0, **self.kw)
            self.assertLess(np.abs(r["P_orog"]).max(), 1e-12)
            self.assertLess(np.abs(r["S_lt"]).max(), 1e-12)

    def test_gaussian_hill_windward_max_lee_min(self):
        h = gaussian((256, 256), 12.0, 1000.0)
        for U, V in ((15.0, 0.0), (0.0, -15.0)):
            r = oro.lt_precip(h, 900.0, 900.0, **{**self.kw, "U": U, "V": V})
            P = r["P_orog"]
            jmax, imax = np.unravel_index(np.argmax(P), P.shape)
            jmin, imin = np.unravel_index(np.argmin(P), P.shape)
            self.assertGreater(P.max(), 0.1)
            self.assertLess(P.min(), -0.1)
            if U > 0:   # wind toward east: windward = west of the crest (128), lee = east
                self.assertLess(imax, 128)
                self.assertGreater(imin, 128)
            else:       # wind toward south (row index grows southward): windward = north (small row), lee = south
                self.assertLess(jmax, 128)
                self.assertGreater(jmin, 128)
            # the source term peaks on the windward slope
            S = r["S_lt"]
            ws = np.unravel_index(np.argmax(S), S.shape)
            self.assertTrue(ws[1] < 128 if U > 0 else ws[0] < 128)

    def test_larger_tau_lowers_summit_ratio(self):
        h = gaussian((256, 256), 8.0, 1500.0)
        ratios = []
        for tau in (600.0, 1000.0, 1600.0):
            r = oro.lt_precip(h, 900.0, 900.0, **{**self.kw, "tau_c": tau, "tau_f": tau, "P_inf": 0.5})
            ratios.append(r["P"][128, 128] / 0.5)
        self.assertGreater(ratios[0], ratios[1])
        self.assertGreater(ratios[1], ratios[2])
        self.assertGreater(ratios[2], 1.0)


class WindowSeamTest(unittest.TestCase):
    """No seam > 1% across window joins (DESIGN 6.1 B3): a 1000 m Gaussian hill (sigma 10 km) centred on an x-join, a y-join and
    a window corner; the cosine blend of the 512-px windows (with the 192 px real-terrain halo) vs one 512 window centred on the
    hill, as a fraction of max |dP|. Framing (constant dx in every window): <= 1%. With C1's per-window dx (cos of the window
    centre latitude) the y-joins add the dx difference between window rows (about 2.7% in scale; measured <= 1.6%): <= 2%."""

    @staticmethod
    def blend_vs_centred(i, j, U, V, const_dx):
        h = e_hill(float(G.SOLVE.lon(i)), float(G.SOLVE.lat(j)))
        b = np.zeros(G.SOLVE.shape)
        for w in G.windows(512):
            a0, a1 = max(w.j0 - oro.HALO_PX, 0), w.j0 + w.size + oro.HALO_PX
            b0, b1 = max(w.i0 - oro.HALO_PX, 0), w.i0 + w.size + oro.HALO_PX
            if not (h[a0:a1, b0:b1] > 1e-3).any():
                continue   # zero terrain in window + halo -> exactly zero response
            wf = oro.WindowForcing(U=U, V=V, T_ref=268.0, p_ref=85000.0, rh=95.0, nm=0.005, lat=w.lat_c, st=1.0)
            dd = G.window_dxdy(46.0) if const_dx else None
            b[w.slices] += w.weight() * oro.solve_window(w, wf, CFG, h, [h], lift=False, dxdy=dd)["dP"][0]
        sl = (slice(j - 256, j + 256), slice(i - 256, i + 256))
        lat_c = float(G.SOLVE.lat(j - 256 + 255.5))
        dx, dy = G.window_dxdy(46.0 if const_dx else lat_c)
        wf = oro.WindowForcing(U=U, V=V, T_ref=268.0, p_ref=85000.0, rh=95.0, nm=0.005, lat=lat_c, st=1.0)
        c = oro.solve(h[sl], dx, dy, wf, CFG, residuals=[h[sl]], lift=False)["dP"][0]
        return float(np.abs(b[sl] - c).max() / np.abs(c).max())

    def test_seams(self):
        worst = {True: 0.0, False: 0.0}
        for i, j in ((448, 640), (640, 448), (448, 448)):          # x-join, y-join, corner
            for U, V in ((15.0, 0.0), (10.6, -10.6), (0.0, 15.0)):
                for const in (True, False):
                    worst[const] = max(worst[const], self.blend_vs_centred(i, j, U, V, const))
        self.assertLess(worst[True], 0.01, worst)
        self.assertLess(worst[False], 0.02, worst)

    def test_windows_cover_and_blend_to_one(self):
        acc = np.zeros(G.SOLVE.shape)
        for w in G.windows(512):
            acc[w.slices] += w.weight()
        np.testing.assert_allclose(acc, 1.0, atol=1e-9)


class ForcingTest(unittest.TestCase):
    def test_to_E_matches_point_sampling(self):
        f = forcing()
        field = np.add.outer(np.arange(len(GFS_LAT)) * 0.3, np.sin(np.arange(len(GFS_LON)) / 7.0)).astype(np.float32)
        grid = oro.ForcingGrid.of(f)
        E = grid.to_E(field)
        jj, ii = np.array([0, 700, 1875, 1000]), np.array([0, 900, 1840, 33])
        got = grid.sample(field, G.SOLVE.lon(ii), G.SOLVE.lat(jj))
        np.testing.assert_allclose(E[jj, ii], got, rtol=1e-5)

    def test_window_forcing_and_steadiness(self):
        cfg = CFG
        w = G.windows(512)[6]
        f = forcing(u=12.0, v=-5.0)
        wf = oro.window_forcing(f, oro.window_box(w), cfg)
        self.assertAlmostEqual(wf.U, 12.0, places=4)
        self.assertAlmostEqual(wf.V, -5.0, places=4)
        self.assertAlmostEqual(wf.st, 1.0, places=6)
        self.assertEqual(oro.steadiness(wf.st), 1.0)
        self.assertGreater(wf.n_pts, 100)
        # a closed low centred on the window: the mean vector vanishes -> taper 0
        lonc, latc = w.lon_c, w.lat_c
        LON, LAT = np.meshgrid(GFS_LON, GFS_LAT)
        u = -(LAT - latc) * 8.0
        v = (LON - lonc) * 8.0 * np.cos(np.radians(latc))
        wf = oro.window_forcing(forcing(u=u, v=v), oro.window_box(w), cfg)
        self.assertLess(wf.st, 0.1)
        self.assertEqual(oro.steadiness(wf.st), 0.0)
        self.assertAlmostEqual(oro.steadiness(0.6), 0.5)

    def test_diagnosed_nm(self):
        f = forcing()
        wf = oro.window_forcing(f, oro.window_box(G.windows(512)[6]), replace(CFG, nm="diagnose"))
        self.assertGreater(wf.nm, 0.0)
        self.assertLess(wf.nm, 0.02)
        # moist N is well below the dry N of the same (6.5 K/km) column (about 0.011 s-1)
        self.assertLess(wf.nm, 0.008)


class FroudeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.st = ridge_statics()
        r = cls.st.ranges
        cls.rid = int(r["ids"][int(np.argmin(np.abs(np.asarray(r["lon_c"]) + 72.8)))])
        cls.k = int(np.flatnonzero(np.asarray(r["ids"]) == cls.rid)[0])

    def test_cross_ridge_wind_and_dry_n(self):
        axis = float(self.st.ranges["axis_deg"][self.k])
        self.assertTrue(axis < 10.0 or axis > 170.0, axis)       # N-S spine
        fr = oro.froude_numbers(forcing(u=10.0, v=0.0), self.st, CFG)[self.rid]
        self.assertAlmostEqual(fr["u_perp"], 10.0 * abs(math.cos(math.radians(axis))), places=3)
        t_mid = 268.0 - 6.5e-3 * 0.5 * (fr["h_m"] + fr["h_base_m"])
        n_dry = math.sqrt(9.81 / t_mid * (9.81 / 1004.0 - 6.5e-3))      # analytic dry N of a 6.5 K/km column
        self.assertLess(abs(fr["n_dry"] / n_dry - 1.0), 0.1, (fr["n_dry"], n_dry))
        self.assertAlmostEqual(fr["fr"], fr["u_perp"] / (fr["n_dry"] * fr["h_m"]), places=9)
        self.assertGreater(fr["h_m"], 500.0)

    def test_never_the_moist_nm_or_window_mean_wind(self):
        f = forcing(u=10.0, v=0.0)
        a = oro.froude_numbers(f, self.st, replace(CFG, nm=0.001))[self.rid]
        b = oro.froude_numbers(f, self.st, replace(CFG, nm="diagnose"))[self.rid]
        self.assertEqual(a, b)
        # along-ridge flow: no cross-ridge component -> Fr ~ 0 (blocked), whatever the speed
        c = oro.froude_numbers(forcing(u=0.0, v=25.0), self.st, CFG)[self.rid]
        self.assertLess(c["u_perp"], 0.1 * 25.0)
        self.assertLess(c["fr"], 0.5)

    def test_factor_gate_scale_and_blocked_mask(self):
        slow = oro.froude_numbers(forcing(u=2.0, v=0.0), self.st, CFG)
        fast = oro.froude_numbers(forcing(u=40.0, v=0.0), self.st, CFG)
        self.assertLess(slow[self.rid]["fr"], 0.5)
        self.assertGreater(fast[self.rid]["fr"], 1.0)
        i, j = G.SOLVE.nearest(-72.8, 44.5)
        io, jo = G.SOLVE.nearest(-75.5, 40.0)   # far from any range
        self.assertIsNone(oro.froude_factor(slow, self.st, replace(CFG, froude="off")))
        g = oro.froude_factor(slow, self.st, replace(CFG, froude="gate"))
        self.assertEqual(g[j, i], 0.0)
        self.assertEqual(g[jo, io], 1.0)
        s = oro.froude_factor(slow, self.st, replace(CFG, froude="scale"))
        self.assertAlmostEqual(float(s[j, i]), slow[self.rid]["fr"] / 1.0, places=5)
        self.assertEqual(float(oro.froude_factor(fast, self.st, replace(CFG, froude="gate"))[j, i]), 1.0)
        bm = oro.blocked_mask(slow, self.st, CFG)
        self.assertTrue(bm[j, i])
        self.assertFalse(bm[jo, io])
        # the F_fr mask is the range dilated by 40 km: 30 km east of the spine still in, 80 km west out
        i2, j2 = G.SOLVE.nearest(-72.8 + 30 / (111.195 * math.cos(math.radians(44.5))), 44.5)
        i3, j3 = G.SOLVE.nearest(-72.8 - 80 / (111.195 * math.cos(math.radians(44.5))), 44.5)   # west: away from the hill
        self.assertEqual(g[j2, i2], 0.0)
        self.assertEqual(g[j3, i3], 1.0)


SPEC = replace(CFG, owmask="spec")          # the DESIGN 1.4 rule as written (CFG = START carries the "shallow" default)


class OpenWaterMaskTest(unittest.TestCase):
    @staticmethod
    def lake(lon0, lon1, lat0, lat1):
        land = np.ones((len(GFS_LAT), len(GFS_LON)), np.float32)
        jj = (GFS_LAT >= lat0) & (GFS_LAT <= lat1)
        ii = (GFS_LON >= lon0) & (GFS_LON <= lon1)
        land[np.ix_(jj, ii)] = 0.0
        return land

    def test_mask_switches_on_over_open_lake_and_off_with_ice(self):
        land = self.lake(-76.5, -74.5, 43.25, 44.0)       # 2 deg (about 160 km) long along a west wind
        t850 = std_column()[0][LEV.index(850)]
        f = forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0)
        m, info = oro.openwater_mask(f, SPEC)
        self.assertGreater(info["sources"], 0)
        pick = lambda lo, la: bool(m[G.SOLVE.nearest(lo, la)[1], G.SOLVE.nearest(lo, la)[0]])
        self.assertTrue(pick(-73.6, 43.6))      # about 75 km downwind of the east shore
        self.assertTrue(pick(-75.0, 43.6))      # over the lake
        self.assertFalse(pick(-77.6, 43.6))     # upwind
        self.assertFalse(pick(-70.0, 43.6))     # > 150 km downwind
        self.assertFalse(pick(-73.6, 42.6))     # > 30 km to the side
        # ice-covered -> off
        m2, _ = oro.openwater_mask(forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0, icec=1.0 - land), SPEC)
        self.assertFalse(m2.any())
        # too little air-water contrast -> off
        m3, _ = oro.openwater_mask(forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 5.0), SPEC)
        self.assertFalse(m3.any())
        # dry air -> off
        m4, _ = oro.openwater_mask(forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0, rh=50.0), SPEC)
        self.assertFalse(m4.any())

    def test_short_fetch_does_not_qualify(self):
        land = self.lake(-75.5, -75.25, 43.25, 44.0)      # 0.5 deg (about 20-40 km) along the wind
        t850 = std_column()[0][LEV.index(850)]
        m, info = oro.openwater_mask(forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0), SPEC)
        self.assertEqual(info["sources"], 0)
        self.assertFalse(m.any())


    @staticmethod
    def pick(m, lo, la):
        i, j = G.SOLVE.nearest(lo, la)
        return bool(m[j, i])

    def test_owmask_shallow_needs_a_dry_700_hpa_layer(self):
        """owmask "shallow" (the START default): the DESIGN 1.4 rule AND RH700 < 60% at the source cells."""
        self.assertEqual(CFG.owmask, "shallow")
        land = self.lake(-76.5, -74.5, 43.25, 44.0)
        t850 = std_column()[0][LEV.index(850)]
        deep = forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0, rh=95.0)                  # saturated column: synoptic
        shallow = forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0, rh=95.0, rh700=40.0)   # moist 850, dry 700
        m_spec, i_spec = oro.openwater_mask(deep, SPEC)
        m_deep, i_deep = oro.openwater_mask(deep, CFG)
        m_sh, i_sh = oro.openwater_mask(shallow, CFG)
        self.assertTrue(self.pick(m_spec, -73.6, 43.6))
        self.assertFalse(m_deep.any())                                     # deep saturated column: no mask, LT stays on
        self.assertEqual((i_deep["owmask"], i_deep["candidates"], i_deep["sources"]), ("shallow", 0, 0))
        self.assertEqual(i_deep["candidates_spec"], i_spec["candidates"])
        np.testing.assert_array_equal(m_sh, m_spec)                       # dry 700 hPa: same mask as the rule as written
        # the threshold is strict: RH700 exactly 60% does not qualify, 59.9% does
        at = forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0, rh700=oro.OW_SHALLOW_RH700_PCT)
        self.assertFalse(oro.openwater_mask(at, CFG)[0].any())
        below = forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0, rh700=oro.OW_SHALLOW_RH700_PCT - 0.1)
        self.assertTrue(oro.openwater_mask(below, CFG)[0].any())

    def test_owmask_lakes_drops_ocean_sources(self):
        """owmask "lakes": sources only on the Great Lakes and Lake Champlain; an ocean patch no longer masks its lee."""
        land = self.lake(-79.5, -76.5, 43.25, 44.0)                        # Lake Ontario footprint
        sea = self.lake(-70.5, -68.0, 42.25, 43.0)                         # Gulf of Maine patch
        land = np.minimum(land, sea)
        t850 = std_column()[0][LEV.index(850)]
        f = forcing(u=10.0, v=0.0, land=land, tsfc_water=t850 + 20.0)
        m_spec, i_spec = oro.openwater_mask(f, SPEC)
        m_lakes, i_lakes = oro.openwater_mask(f, replace(CFG, owmask="lakes"))
        self.assertTrue(self.pick(m_spec, -75.6, 43.6))                   # lee of the lake
        self.assertTrue(self.pick(m_spec, -67.4, 42.6))                   # lee of the ocean patch
        self.assertTrue(self.pick(m_lakes, -75.6, 43.6))
        self.assertFalse(self.pick(m_lakes, -67.4, 42.6))
        self.assertFalse(self.pick(m_lakes, -69.0, 42.6))                 # over the ocean patch itself
        self.assertLess(i_lakes["sources"], i_spec["sources"])
        self.assertGreater(i_lakes["sources"], 0)

    def test_lake_cells_hold_the_lakes_and_not_the_ocean(self):
        g = oro.ForcingGrid(GFS_LAT, GFS_LON)
        lc = oro.lake_cells(g)
        at = lambda lo, la: bool(lc[int(np.argmin(np.abs(GFS_LAT - la))), int(np.argmin(np.abs(GFS_LON - lo)))])
        for lo, la in [(-77.5, 43.75), (-79.75, 42.5), (-80.25, 45.0), (-73.25, 44.5), (-73.25, 44.75)]:   # Ontario, Erie,
            self.assertTrue(at(lo, la), (lo, la))                                                        # Georgian Bay, Champlain
        for lo, la in [(-70.0, 42.5), (-66.0, 44.5), (-62.0, 47.0), (-75.0, 39.0), (-79.75, 46.25), (-74.5, 45.25)]:
            self.assertFalse(at(lo, la), (lo, la))     # Gulf of Maine, Bay of Fundy, Gulf of St. Lawrence, NJ shelf, Nipissing,
                                                       # St. Lawrence below Lake Ontario

    def test_unknown_owmask_is_rejected(self):
        with self.assertRaises(ValueError):
            replace(CFG, owmask="ocean")


if __name__ == "__main__":
    unittest.main()
