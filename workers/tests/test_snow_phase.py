"""B3 science core: phase and snow-to-liquid ratio at height (DESIGN 1.5; `nesurf/snow/phase.py`). No network."""
import math
import unittest

import numpy as np

from nesurf.snow import phase as ph


def proto_smoothstep(a, b, x):
    """The prototype's `sstep` (proto/build_snow.py l.30), written out independently."""
    t = np.clip((x - a) / (b - a), 0, 1)
    return t ** 2 * (3 - 2 * t)


class RampDeltaRuleTest(unittest.TestCase):
    def test_start_ramp_is_the_prototype_ramp(self):
        z = np.linspace(-500, 3000, 701)
        for sl in (0.0, 450.0, 1200.0):
            np.testing.assert_allclose(ph.ramp(z, sl, 300.0, -50.0), proto_smoothstep(sl - 200, sl + 100, z), atol=1e-12)

    def test_delta_rule_returns_nbm_value_at_cell_height(self):
        rng = np.random.default_rng(1)
        pcell = rng.uniform(0, 1, 500)
        psleet = rng.uniform(0, 0.3, 500)
        pcell = np.minimum(pcell, 1 - psleet)          # NBM's ptype probabilities sum to at most 1
        zc = rng.uniform(0, 1500, 500)
        sl = rng.uniform(-100, 2500, 500)
        np.testing.assert_allclose(ph.psnow_at(zc, zc, pcell, psleet, sl), pcell, atol=1e-12)

    def test_delta_rule_monotone_in_height_and_bounded(self):
        z = np.linspace(0, 2500, 251)
        p = ph.psnow_at(z, 600.0, 0.4, 0.1, 700.0)
        self.assertTrue(np.all(np.diff(p) >= -1e-12))
        self.assertLessEqual(p.max(), 0.9 + 1e-12)       # <= 1 - Psleet
        self.assertGreaterEqual(p.min(), 0.0)
        self.assertLess(ph.psnow_at(0.0, 600.0, 0.4, 0.1, 700.0), 0.4)   # below the cell: less snow
        self.assertAlmostEqual(float(ph.psnow_at(2500.0, 600.0, 0.4, 0.1, 700.0)), 0.9)  # far above: capped at 1 - Psleet

    def test_nan_propagates(self):
        self.assertTrue(np.isnan(ph.psnow_at(100.0, 50.0, 0.5, 0.0, np.nan)))

    def test_floored_snow_level_keeps_the_cell_value_at_every_height(self):
        # NBM floors its snow level at 0 m [V Blend_Winter_v5.0:607-608]: 0 = crossing at or below sea level, so no melting
        # layer near the ground; the literal ramp cut 26% at sea level below a 300 m cell (B2/B3 review regression)
        z = np.array([0.0, 20.0, 60.0, 99.0, 300.0, 1500.0])
        np.testing.assert_allclose(ph.psnow_at(z, 300.0, 1.0, 0.0, 0.0), 1.0)
        np.testing.assert_allclose(ph.psnow_at(z, 300.0, 0.7, 0.1, 0.0), 0.7)
        # a real (positive) snow level near the ground still lowers snow below the cell
        self.assertLess(float(ph.psnow_at(0.0, 300.0, 1.0, 0.0, 30.0)), 0.9)


class KucheraColumnTest(unittest.TestCase):
    def test_kuchera_formula(self):
        np.testing.assert_allclose(ph.kuchera([261.16, 271.16, 273.16, 281.16]), [22.0, 12.0, 8.0, -8.0])

    def test_tmax_above_warm_nose(self):
        gh = np.array([100.0, 760.0, 1460.0, 3000.0])
        t = np.array([271.0, 276.0, 272.0, 260.0])
        self.assertAlmostEqual(float(ph.tmax_above(0.0, t, gh)), 276.0)
        self.assertAlmostEqual(float(ph.tmax_above(1000.0, t, gh)), 276.0 - 4.0 * 240.0 / 700.0)
        self.assertAlmostEqual(float(ph.tmax_above(2000.0, t, gh)), 272.0 - 12.0 * 540.0 / 1540.0)
        # level order does not matter
        o = [2, 0, 3, 1]
        self.assertAlmostEqual(float(ph.tmax_above(1000.0, t[o], gh[o])), 276.0 - 4.0 * 240.0 / 700.0)

    def test_tmax_table_matches_direct(self):
        lat = np.array([45.0, 44.75, 44.5])
        lon = np.array([-72.0, -71.75, -71.5, -71.25])
        gh = np.broadcast_to(np.array([100.0, 760.0, 1460.0, 3000.0])[:, None, None], (4, 3, 4)).copy()
        t = np.broadcast_to(np.array([271.0, 276.0, 272.0, 260.0])[:, None, None], (4, 3, 4)).copy()
        tab = ph.TmaxTable(t, gh, lat, lon)
        z = tab.z[::3]
        got = tab.at(np.full(z.shape, -71.6), np.full(z.shape, 44.6), z)
        want = ph.tmax_above(z, t[:, 0, 0, None], gh[:, 0, 0, None])
        np.testing.assert_allclose(got, want, atol=1e-9)


class SlrTest(unittest.TestCase):
    def test_nbm_snowlr_kept_without_kuchera(self):
        np.testing.assert_allclose(ph.slr_at([0.5, 0.9], [11.0, 14.0]), [11.0, 14.0])

    def test_kuchera_height_delta(self):
        got = ph.slr_at(0.8, 10.0, ku_z=16.0, ku_c=12.0, kappa=1.0)
        self.assertAlmostEqual(float(got), 14.0)
        self.assertAlmostEqual(float(ph.slr_at(0.8, 10.0, ku_z=16.0, ku_c=12.0, kappa=0.0)), 10.0)

    def test_fallback_where_snowlr_zero(self):
        # neighbour range known -> Ku clipped to it
        self.assertAlmostEqual(float(ph.slr_at(0.5, 0.0, ku_z=25.0, ku_c=20.0, fb_lo=8.0, fb_hi=18.0)), 18.0)
        self.assertAlmostEqual(float(ph.slr_at(0.5, 0.0, ku_z=6.0, ku_c=20.0, fb_lo=8.0, fb_hi=18.0)), 8.0)
        # no non-zero snowlr nearby -> [5, 20]
        self.assertAlmostEqual(float(ph.slr_at(0.5, 0.0, ku_z=25.0, ku_c=20.0)), 20.0)
        self.assertAlmostEqual(float(ph.slr_at(0.5, 0.0, ku_z=3.0, ku_c=20.0, fb_lo=np.nan, fb_hi=np.nan)), 5.0)
        self.assertAlmostEqual(float(ph.slr_at(0.5, 0.0, ku_z=13.5, ku_c=20.0)), 13.5)

    def test_clip(self):
        np.testing.assert_allclose(ph.slr_at([0.5, 0.5], [40.0, 1.0]), [30.0, 3.0])

    def test_fallback_bounds_within_50km(self):
        s = np.zeros((300, 300))
        s[100:106, 100:106] = 8.0
        s[106:112, 100:106] = 15.0
        lo, hi = ph.fallback_bounds(s)
        self.assertEqual((lo[103, 125], hi[103, 125]), (8.0, 15.0))   # 20-25 nodes (about 35-40 km) away: inside
        self.assertTrue(np.isnan(lo[103, 250]) and np.isnan(hi[250, 103]))


class WetBulbSnowLevelTest(unittest.TestCase):
    def test_wet_bulb(self):
        self.assertAlmostEqual(float(ph.wet_bulb_c(293.15, 100.0, 101325.0)), 20.0, places=6)
        # Stull (2011) gives 13.7 C at 20 C / 50 % / sea level
        self.assertLess(abs(float(ph.wet_bulb_c(293.15, 50.0, 101325.0)) - 13.7), 0.3)
        self.assertLess(float(ph.wet_bulb_c(273.15, 50.0, 70000.0)), 0.0)

    def _profile(self, t_c):
        levels = (1000, 925, 850, 700, 600, 500)
        gh = np.array([100.0, 760.0, 1460.0, 3000.0, 4200.0, 5600.0])
        return np.asarray(t_c) + 273.15, np.full(6, 100.0), gh, levels

    def test_linear_profile(self):
        gh = np.array([100.0, 760.0, 1460.0, 3000.0, 4200.0, 5600.0])
        t, rh, gh, lev = self._profile(5.0 - 0.0065 * gh)
        self.assertAlmostEqual(float(ph.snow_level_from_profile(t, rh, gh, lev)), 4.5 / 0.0065, places=3)

    def test_top_down_search_finds_the_upper_crossing_of_a_warm_nose(self):
        t, rh, gh, lev = self._profile([-2.0, 3.0, -1.0, -8.0, -16.0, -25.0])
        self.assertAlmostEqual(float(ph.snow_level_from_profile(t, rh, gh, lev)), 760.0 + 0.625 * 700.0, places=3)
        # level order of the input does not matter
        o = [3, 0, 5, 1, 4, 2]
        self.assertAlmostEqual(float(ph.snow_level_from_profile(t[o], rh[o], gh[o], [lev[i] for i in o])),
                               760.0 + 0.625 * 700.0, places=3)

    def test_all_cold_floors_at_zero_and_warm_top(self):
        t, rh, gh, lev = self._profile([-2.0, -4.0, -6.0, -15.0, -22.0, -30.0])
        self.assertEqual(float(ph.snow_level_from_profile(t, rh, gh, lev)), 0.0)
        self.assertLess(float(ph.snow_level_from_profile(t, rh, gh, lev, floor=None)), 100.0)
        t, rh, gh, lev = self._profile([25.0, 20.0, 15.0, 8.0, 3.0, 1.0])
        self.assertEqual(float(ph.snow_level_from_profile(t, rh, gh, lev)), 5600.0)

    def test_vectorised_over_a_grid(self):
        gh = np.array([100.0, 760.0, 1460.0, 3000.0, 4200.0, 5600.0])
        t0 = np.array([2.0, 5.0, 8.0])
        t = (t0[None, :, None] - 0.0065 * gh[:, None, None]) + 273.15 + np.zeros((6, 3, 2))
        out = ph.snow_level_from_profile(t, np.full(t.shape, 100.0), gh[:, None, None] + np.zeros(t.shape),
                                         (1000, 925, 850, 700, 600, 500))
        np.testing.assert_allclose(out[:, 0], (t0 - 0.5) / 0.0065, atol=1e-6)


class ProtoLapseTest(unittest.TestCase):
    def test_proto_factor(self):
        self.assertAlmostEqual(float(ph.proto_factor(2000.0, 0.0, 500.0)), 1.5)      # phi(z)=1 / max(phi(zref)=0, .25)
        self.assertAlmostEqual(float(ph.proto_factor(0.0, 0.0, 500.0)), 0.0)
        self.assertAlmostEqual(float(ph.proto_factor(1500.0, 1200.0, 500.0)), 1.0)

    def test_lapse_factor(self):
        np.testing.assert_allclose(ph.lapse_factor([0.0, 600.0, 1100.0], 600.0, 0.05), [1.0, 1.0, 1.25])


if __name__ == "__main__":
    unittest.main()
