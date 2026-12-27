"""B2 snowpack: SNODAS tar member read (real 40 x 40 crop of the 2026-01-24 depth product in a mini tar), border blend flags,
per-node depth-vs-elevation fit, sfav2 sampling.

No network: fixture tests/fixtures/snow/snodas/SNODAS_20260124_whites.tar (members renamed exactly as in the real tar, headers
edited to the crop's size and benchmark coordinates); the sfav2 file is written by the test.
"""
from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import numpy as np
from requests.exceptions import ConnectTimeout

from nesurf.snow import snowpack
from nesurf.snow.encode import GROUND_BLEND, GROUND_CALDAS, GROUND_NONE, GROUND_SNODAS
from nesurf.snow.grid import LEVELS, NODES, SOLVE, level_heights

FIX = Path(__file__).resolve().parent / "fixtures" / "snow" / "snodas" / "SNODAS_20260124_whites.tar"
MT_WASHINGTON = (-71.3033, 44.2706)


class SnodasTarTest(unittest.TestCase):
    def test_depth_member(self):
        a, g, h = snowpack.read_snodas_tar(FIX)
        self.assertEqual(a.shape, (40, 40))
        self.assertEqual((g.ncols, g.nrows), (40, 40))
        self.assertAlmostEqual(g.dx, 0.008333333333333, places=12)
        self.assertEqual(g.scale, 0.001)                       # "Meters / 1000.000000"
        self.assertTrue(np.isnan(a[0, 0]))                      # nodata -9999 -> NaN
        self.assertAlmostEqual(float(a[20, 20]), 0.304, places=6)   # Mt Washington cell, 304 mm [V real tar]
        self.assertEqual(h["Description"], "Modeled snow layer thickness, total of snow layers")
        i = int(round((MT_WASHINGTON[0] - g.lon0) / g.dx))
        j = int(round((g.lat0 - MT_WASHINGTON[1]) / g.dy))
        self.assertEqual((i, j), (20, 20))

    def test_product_selection(self):
        a36, _, h36 = snowpack.read_snodas_tar(FIX, "1036")
        a34, _, h34 = snowpack.read_snodas_tar(FIX, "1034")       # SWE member: different product, different values
        self.assertNotEqual(h36["Description"], h34["Description"])
        self.assertFalse(np.allclose(np.nan_to_num(a36), np.nan_to_num(a34)))
        with self.assertRaises(KeyError):
            snowpack.read_snodas_tar(FIX, "1025")

    def test_bytes_input_and_e_resample(self):
        a, g, _ = snowpack.read_snodas_tar(FIX.read_bytes())
        e = snowpack.snodas_to_e(a, g)
        self.assertEqual(e.shape, SOLVE.shape)
        fx, fy = SOLVE.to_index(*MT_WASHINGTON)
        ei, ej = int(round(float(fx))), int(round(float(fy)))
        lon, lat = SOLVE.lon(ei), SOLVE.lat(ej)
        si = int(np.floor((lon - g.lon0) / g.dx + 0.5))
        sj = int(np.floor((g.lat0 - lat) / g.dy + 0.5))
        self.assertEqual(float(e[ej, ei]), float(a[sj, si]))
        self.assertLess(float(np.isfinite(e).mean()), 0.01)      # only the crop is covered


class GroundOutageTest(unittest.TestCase):
    day = datetime(2026, 12, 21, tzinfo=timezone.utc)

    def test_optional_downloads_have_a_separate_retry_budget(self):
        session = snowpack.atmos.analysis_session()
        self.assertIsNot(session, snowpack.atmos._sess())
        self.assertEqual(session.get_adapter("https://").max_retries.total, 1)
        with patch.object(session, "get", side_effect=ConnectTimeout()) as get:
            self.assertEqual(snowpack._ground_inputs(self.day, True, lambda _: None), (None, None))
        self.assertEqual([c.kwargs["timeout"] for c in get.call_args_list], [(6, 90), (6, 60)])

    def test_independent_downloads(self):
        for sn, cal in ((True, False), (False, True), (False, False)):
            log = []
            with self.subTest(sn=sn, cal=cal), \
                    patch.object(snowpack, "snodas_latest", side_effect=["US" if sn else ConnectTimeout()]), \
                    patch.object(snowpack.canada, "caldas_now", side_effect=["CA" if cal else ConnectTimeout()]):
                sources = snowpack._ground_inputs(self.day, True, log.append)
                self.assertEqual(sources, ("US" if sn else None, "CA" if cal else None))
                self.assertEqual(len(log), 2 - sn - cal)

    def test_missing_cycle_and_replay(self):
        with patch.object(snowpack, "snodas_latest", return_value="US"), \
                patch.object(snowpack.canada, "caldas_now", side_effect=[None, "previous"]) as ca:
            self.assertEqual(snowpack._ground_inputs(self.day, False, print), ("US", None))
            ca.assert_not_called()
            self.assertEqual(snowpack._ground_inputs(self.day, True, print), ("US", "previous"))
            ca.assert_called_with(self.day - timedelta(days=1))

    def test_format_error_is_not_a_network_outage(self):
        with patch.object(snowpack, "snodas_latest", side_effect=ValueError("wrong units")):
            with self.assertRaisesRegex(ValueError, "wrong units"):
                snowpack._ground_inputs(self.day, True, print)


class BlendTest(unittest.TestCase):
    def test_flags_and_values(self):
        shape = SOLVE.shape
        s = np.full(shape, np.nan, np.float32)
        s[938:, :] = 0.5                                         # "US": rows south of about 42.5 N
        c = np.full(shape, 0.1, np.float32)                      # CaLDAS on all land
        depth, src = snowpack.blend_sources(s, c)
        self.assertEqual(int(src[1800, 900]), GROUND_SNODAS)     # far south: SNODAS only
        self.assertEqual(int(src[100, 900]), GROUND_CALDAS)      # Canada
        self.assertEqual(int(src[945, 900]), GROUND_BLEND)       # just south of the border, inside 40 km
        self.assertAlmostEqual(float(depth[1800, 900]), 0.5, places=6)
        self.assertAlmostEqual(float(depth[100, 900]), 0.1, places=6)
        b = float(depth[945, 900])
        self.assertTrue(0.1 < b < 0.5, b)
        col = depth[938:1100, 900]
        self.assertTrue(np.all(np.diff(col) >= -1e-6))           # rises monotonically away from the border
        # 40 km south of the border (0.008 deg rows = 0.89 km): weight 1
        self.assertEqual(int(src[938 + 50, 900]), GROUND_SNODAS)

    def test_snodas_only_and_none(self):
        shape = SOLVE.shape
        s = np.full(shape, np.nan, np.float32)
        s[1000:, :] = 0.2
        depth, src = snowpack.blend_sources(s, None)
        self.assertTrue((src[1000:] == GROUND_SNODAS).all())
        self.assertTrue((src[:1000] == GROUND_NONE).all())
        self.assertTrue(np.isnan(depth[:1000]).all())


class FitLevelsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rng = np.random.default_rng(0)
        cls.h = (rng.random(SOLVE.shape) * 1000.0).astype(np.float32)
        cls.zlo = np.full(NODES.shape, 0, np.int16)
        cls.zhi = np.full(NODES.shape, 1000, np.int16)

    def test_linear_profile_recovered(self):
        depth = (0.2 + 0.001 * self.h).astype(np.float32)        # 0.2 m at sea level, +0.1 m per 100 m
        lev = snowpack.fit_levels(depth, self.h, self.zlo, self.zhi)
        self.assertEqual(lev.shape, (LEVELS,) + NODES.shape)
        zk = level_heights(self.zlo, self.zhi)
        # independent block maximum of the pixel heights (3 x 3 nodes): the fit is clipped to the block's max depth
        from scipy.ndimage import maximum_filter
        idx = snowpack._node_index_of_e()
        hmax = np.full(NODES.nx * NODES.ny, -np.inf)
        np.maximum.at(hmax, idx, self.h.ravel().astype(np.float64))
        hmax = maximum_filter(hmax.reshape(NODES.shape), size=3, mode="constant", cval=-np.inf)
        expect = 0.2 + 0.001 * np.minimum(zk, hmax[None])
        np.testing.assert_allclose(lev, expect, atol=1e-4)
        self.assertTrue(np.all(np.diff(lev[:6, 500, 500]) > 0))
        self.assertLessEqual(float(np.nanmax(lev)), float(depth.max()) + 1e-6)

    def test_constant_and_clip_and_missing(self):
        depth = np.full(SOLVE.shape, 0.3, np.float32)
        depth[:200] = np.nan
        lev = snowpack.fit_levels(depth, self.h, self.zlo, self.zhi)
        np.testing.assert_allclose(lev[:, 600, 600], 0.3, atol=1e-5)
        self.assertTrue(np.isnan(lev[:, 10, 10]).all())          # no valid pixel in the 3 x 3 node block
        flat = np.full(SOLVE.shape, 100.0, np.float32)           # no elevation spread: the block mean, no slope
        lev2 = snowpack.fit_levels((0.1 + 0.0 * flat), flat, self.zlo, self.zhi)
        np.testing.assert_allclose(lev2[:, 600, 600], 0.1, atol=1e-6)
        steep = (0.5 - 0.002 * self.h).astype(np.float32)        # negative at high z: clipped at 0
        lev3 = snowpack.fit_levels(steep, self.h, self.zlo, self.zhi)
        self.assertGreaterEqual(float(np.nanmin(lev3)), 0.0)
        self.assertLessEqual(float(np.nanmax(lev3)), 0.5 + 1e-6)


class Sfav2Test(unittest.TestCase):
    def test_sample(self):
        import netCDF4
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "sfav2_CONUS_24h_2026012612.nc"
            with netCDF4.Dataset(str(p), "w") as ds:
                ds.createDimension("lat", 5)
                ds.createDimension("lon", 4)
                lat = ds.createVariable("lat", "f8", ("lat",))
                lon = ds.createVariable("lon", "f8", ("lon",))
                lat[:] = 44.34 - 0.04 * np.arange(5)                # descending like the real file
                lon[:] = -71.38 + 0.04 * np.arange(4)
                d = ds.createVariable("Data", "f4", ("lat", "lon"), fill_value=np.float32(-99999.0))
                d.units = "m"
                vals = np.zeros((5, 4), np.float32)
                vals[2, 2] = 0.254                                 # 10 in
                vals[0, 0] = -99999.0
                d[:] = vals
            out = snowpack.sample_sfav2(p, [(-71.30, 44.26), (-71.38, 44.34), (-60.0, 44.0)])
            self.assertEqual(out, [10.0, None, None])


if __name__ == "__main__":
    unittest.main()


class CanadaMaskTest(unittest.TestCase):
    def test_coastal_mismatch_is_not_canada(self):
        shape = SOLVE.shape
        sv = np.zeros(shape, bool)
        sv[938:, :900] = True                      # US land (south of a border row, west of a coast column)
        cv = np.zeros(shape, bool)
        cv[:, :902] = True                         # CaLDAS land: same coast but 2 px wider, and all of Canada north
        cv[1500:1503, 1200:1203] = True            # a stray 9-px CaLDAS "land" blob offshore
        can = snowpack.canada_mask(sv, cv)
        self.assertFalse(can[1200, 901])           # coastal fringe next to US land: not Canada
        self.assertFalse(can[1501, 1201])          # tiny blob: dropped
        self.assertTrue(can[500, 500])             # real Canada
        self.assertFalse(can[935, 500])            # within the 5 px pad north of the border
        self.assertTrue(can[930, 500])             # beyond it
        depth, src = snowpack.blend_sources(np.where(sv, 0.5, np.nan).astype(np.float32),
                                            np.where(cv, 0.1, np.nan).astype(np.float32))
        self.assertEqual(int(src[1800, 899]), GROUND_SNODAS)   # US coast far from Canada keeps SNODAS
