"""B2 canada: CaLDAS rotated-pole grid -> E index map on a real 40 x 60 patch, fill time maths (run totals, GFS tail feather),
archive-forward URL builders.

No network: fixture tests/fixtures/snow/caldas/caldas_whites_patch.nc (cut from the 2026-10-02 12Z CaLDAS SnowDepth file).
"""
from __future__ import annotations

import unittest
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from nesurf.snow import canada
from nesurf.snow.grid import SOLVE, haversine_km

FIX = Path(__file__).resolve().parent / "fixtures" / "snow" / "caldas" / "caldas_whites_patch.nc"


class CaldasGridTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import netCDF4
        cls.a, cls.g, cls.valid = canada.read_caldas(FIX)
        with netCDF4.Dataset(str(FIX)) as ds:
            cls.lat = np.asarray(ds["lat"][:], np.float64)
            cls.lon = np.asarray(ds["lon"][:], np.float64)
            cls.rlat = np.asarray(ds["rlat"][:], np.float64)
            cls.rlon = np.asarray(ds["rlon"][:], np.float64)

    def test_read(self):
        self.assertEqual(self.a.shape, (40, 60))
        self.assertEqual(self.valid, datetime(2026, 10, 2, 12, tzinfo=timezone.utc))
        self.assertTrue(np.isnan(self.a).any())              # _FillValue 1e30 -> NaN (water)
        self.assertTrue(np.nanmax(self.a) < 5.0)              # metres
        self.assertAlmostEqual(self.g.drlon, 0.0225, places=5)
        self.assertAlmostEqual(self.g.drlat, 0.0225, places=5)
        self.assertAlmostEqual(self.g.pole_lat, 36.08852040966241)
        self.assertAlmostEqual(self.g.pole_lon, 65.30514195843372)

    def test_rotation_matches_file_coordinates(self):
        rl, rp = canada.geo_to_rotated(self.lon, self.lat, self.g.pole_lat, self.g.pole_lon)
        np.testing.assert_allclose(rp, np.broadcast_to(self.rlat[:, None], rp.shape), atol=2e-4)
        np.testing.assert_allclose(rl, np.broadcast_to(self.rlon[None, :], rl.shape), atol=2e-4)

    def test_index_map_of_cell_centres_is_integer(self):
        fx, fy = self.g.index_map(self.lon, self.lat)
        jj, ii = np.mgrid[0:40, 0:60]
        np.testing.assert_allclose(fx, ii, atol=0.02)
        np.testing.assert_allclose(fy, jj, atol=0.02)

    def test_e_index_map_on_fixture(self):
        i, j, ok = canada.e_index_map(self.g)
        self.assertEqual(i.shape, SOLVE.shape)
        n = int(ok.sum())
        self.assertGreater(n, 5000)                           # the patch (~1.35 x 0.9 deg) covers thousands of E pixels
        elon, elat = SOLVE.mesh()
        d = haversine_km(elon[ok], elat[ok], self.lon[j[ok], i[ok]], self.lat[j[ok], i[ok]])
        self.assertLess(float(d.max()), 1.6 * 1.25)           # nearest 2.5 km cell centre: < half diagonal (+ margin)
        # every E pixel inside the patch box maps inside; pixels far away do not
        far = (elon < -73.5) | (elon > -69.0)
        self.assertFalse((ok & far).any())

    def test_crop_and_json(self):
        sub, sg = canada.crop_to_extent(self.a, self.g)
        self.assertEqual(sub.shape, (sg.ny, sg.nx))
        self.assertEqual(canada.RotatedGrid.from_json(sg.to_json()), sg)

    def test_quantised_crop_round_trip(self):
        import tempfile
        a = self.a.copy()
        a[5, 5] = 1.2345
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "c.npz"
            canada.save_crop(p, a, self.g, {"units": "m"}, canada.quantum_for("SnowDepth"))
            b, g, meta = canada.load_crop(p)
            self.assertEqual(g, self.g)
            self.assertEqual(meta["units"], "m")
            np.testing.assert_array_equal(np.isnan(a), np.isnan(b))
            ok = np.isfinite(a)
            self.assertLessEqual(float(np.abs(a[ok] - b[ok]).max()), 0.0025 + 1e-6)   # half the 5 mm quantum
            canada.save_crop(p, a, self.g, {}, None)
            c, _, _ = canada.load_crop(p)
            np.testing.assert_array_equal(np.nan_to_num(c, nan=-1), np.nan_to_num(a, nan=-1))
        self.assertEqual(canada.quantum_for("WEASN-Accum6h"), 0.1)
        self.assertEqual(canada.quantum_for("UGRD"), 0.2)


class FillTimeMathTest(unittest.TestCase):
    def test_interp_and_step_amounts(self):
        leads = [0, 3, 6, 12]
        cum = np.array([0.0, 3.0, 3.0, 9.0], np.float32)[:, None]
        self.assertAlmostEqual(float(canada.interp_cum(leads, cum, 1.5)[0]), 1.5)
        self.assertAlmostEqual(float(canada.interp_cum(leads, cum, 9.0)[0]), 6.0)
        bounds = [(h, h + 1) for h in range(12)]
        amt = canada.step_amounts(leads, cum, bounds)[:, 0]
        np.testing.assert_allclose(amt, [1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1], atol=1e-6)   # each interval split evenly
        self.assertAlmostEqual(float(amt.sum()), 9.0, places=5)
        with self.assertRaises(ValueError):
            canada.interp_cum(leads, cum, 13.0)
        late = [6, 9]
        lc = np.array([6.0, 9.0], np.float32)[:, None]
        self.assertAlmostEqual(float(canada.interp_cum(late, lc, 3.0)[0]), 3.0)   # run total, linear from 0 at lead 0

    def test_tail_weight(self):
        self.assertEqual(canada.tail_weight(100.0, 120.0), 0.0)
        self.assertEqual(canada.tail_weight(114.0, 120.0), 0.5)
        self.assertEqual(canada.tail_weight(121.0, 120.0), 1.0)

    def test_tail_amounts_feather(self):
        # primary run: 1 mm/h to its last step at +120 h; GFS: 2 mm/h; both cycles equal here
        leads = list(range(0, 121, 3))
        cum = (np.asarray(leads, np.float32) * 1.0)[:, None]
        gleads = list(range(0, 201, 3))
        gcum = (np.asarray(gleads, np.float32) * 2.0)[:, None]
        bounds = [(h, h + 3) for h in range(90, 150, 3)]
        out = canada.tail_amounts(bounds, leads, cum, bounds, gleads, gcum, last_h=120.0)[:, 0]
        mids = np.array([0.5 * (a + b) for a, b in bounds])
        w = np.clip((mids - 108.0) / 12.0, 0, 1)
        expect = []
        for (a, b), wt in zip(bounds, w):
            e = (min(b, 120.0) - a) * 1.0 if wt < 1 else 0.0
            expect.append((1 - wt) * e + wt * (b - a) * 2.0)
        np.testing.assert_allclose(out, expect, atol=1e-5)
        self.assertEqual(float(out[0]), 3.0)       # before the feather: the primary run only
        self.assertEqual(float(out[-1]), 6.0)      # after the primary run ends: GFS only


class UrlTest(unittest.TestCase):
    def test_datamart_urls(self):
        d = datetime(2026, 10, 2, tzinfo=timezone.utc)
        self.assertEqual(canada.hrdps_url(d, 0, 6, "WEASN-Accum6h", "Sfc"),
                         "https://dd.weather.gc.ca/20261002/WXO-DD/model_hrdps/continental/2.5km/00/006/"
                         "20261002T00Z_MSC_HRDPS_WEASN-Accum6h_Sfc_RLatLon0.0225_PT006H.grib2")
        self.assertEqual(canada.hrdps_url(d, 0, 48, "HGTSNLVL", "Sfc", "HRDPS-WEonG"),
                         "https://dd.weather.gc.ca/20261002/WXO-DD/model_hrdps/continental/2.5km/00/048/"
                         "20261002T00Z_MSC_HRDPS-WEonG_HGTSNLVL_Sfc_RLatLon0.0225_PT048H.grib2")
        self.assertEqual(canada.caldas_url(d, 12),
                         "https://dd.weather.gc.ca/20261002/WXO-DD/model_nsrps-caldas/2.5km/12/"
                         "20261002T12Z_MSC_NSRPS-CaLDAS_SnowDepth_Sfc_RLatLon0.0225_PT0H.nc")

    def test_hrdps_pole_is_caldas_pole(self):
        # GRIB southern pole (-36.08852, 245.305142) [V coverage 4] -> grid north pole of the CaLDAS file
        sp_lat, sp_lon = -36.08852, 245.305142
        self.assertAlmostEqual(-sp_lat, canada.CALDAS_POLE[0], places=4)
        self.assertAlmostEqual((sp_lon - 180.0 + 540.0) % 360.0 - 180.0, canada.CALDAS_POLE[1], places=4)


if __name__ == "__main__":
    unittest.main()
