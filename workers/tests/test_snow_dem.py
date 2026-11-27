"""B1 foundation: terrain statics (dem.py). No network; the live-cache checks skip when the DEM cache was never built."""
import hashlib
import unittest
from pathlib import Path

import numpy as np

from nesurf.snow import dem
from nesurf.snow import encode
from nesurf.snow.grid import NODES, SOLVE, haversine_km

FIX = Path(__file__).resolve().parent / "fixtures" / "snow" / "dem"


class TileMathTest(unittest.TestCase):
    def test_tile_ranges(self):
        self.assertEqual(dem.tile_range(8), (72, 88, 86, 101))   # about 272 tiles [backend-design 2.2]
        self.assertEqual(dem.tile_range(9), (145, 177, 173, 202))  # 990 tiles

    def test_pixel_centres_invert_tile_coords(self):
        lon, lat = dem.pixel_centres(9, 154, 185, 256, 256)
        gx, gy = dem.lonlat_to_tile(lon[100], lat[37], 9)
        self.assertAlmostEqual(float(gx), 154 + 100.5 / 256, places=9)
        self.assertAlmostEqual(float(gy), 185 + 37.5 / 256, places=9)

    def test_terrarium_decode(self):
        rgb = np.array([[[128, 0, 0], [128, 7, 128], [127, 255, 0], [0, 0, 0]]], dtype=np.uint8)
        self.assertEqual(dem.decode_terrarium(rgb)[0].tolist(), [0.0, 7.5, -1.0, -32768.0])

    def test_real_tile_reads_mt_washington(self):
        """z9 tile 154/185 (fixture copy) reads 1904 m within 1.75 km of the summit [V backend-design 2.1]."""
        h = dem.read_tile(FIX / "terrarium_z9_154_185.png")
        lon, lat = dem.pixel_centres(9, 154, 185, 256, 256)
        lo2, la2 = np.meshgrid(lon, lat)
        near = haversine_km(lo2, la2, *dem.MT_WASHINGTON) <= 1.75
        self.assertEqual(float(h[near].max()), 1904.0)


class DespikeTest(unittest.TestCase):
    def _scene(self):
        yy, xx = np.mgrid[0:120, 0:120].astype(np.float32)
        h = 300 + 1700 * np.exp(-((xx - 60) ** 2 + (yy - 60) ** 2) / (2 * 18.0 ** 2))
        h = np.minimum(h, 1917.0).astype(np.float32)
        h[57:64, 57:64] = 1917.0  # summit plateau
        return h

    def test_planted_spike_removed_plateau_kept(self):
        h = self._scene()
        h[20, 100] = 3548.0  # the z7 spike value seen near -73.09, 42.05 [V science 7]
        out, info = dem.despike(h)
        self.assertLess(out[20, 100], 400.0)
        self.assertEqual(float(out.max()), 1917.0)
        np.testing.assert_array_equal(out[57:64, 57:64], 1917.0)
        mask = np.ones(h.shape, bool)
        mask[20, 100] = False
        np.testing.assert_array_equal(out[mask], h[mask])
        self.assertEqual(info["single"]["replaced"], 1)

    def test_single_rule_matches_reference_semantics(self):
        h = self._scene()
        h[30, 30] = max(h[29:32, 29:32].max(), 0) + 251.0   # 251 m above the max of its 8 neighbours
        h[90, 90] = h[89:92, 89:92].max() + 249.0
        out, info = dem.despike_single(h)
        self.assertNotEqual(out[30, 30], h[30, 30])
        self.assertEqual(out[90, 90], h[90, 90])
        self.assertEqual(info["replaced"], 1)
        # chunked == unchunked, and neighbours are the ORIGINAL values across chunk edges
        h[63, 10] = 2900.0
        h[64, 10] = 2950.0  # a vertical pair straddling a chunk edge (chunk 64): neither is > 250 m above the other
        a, _ = dem.despike_single(h, chunk=64)
        b, _ = dem.despike_single(h, chunk=4096)
        np.testing.assert_array_equal(a, b)
        c, _ = dem.despike_single(h.copy(), chunk=64, inplace=True)
        np.testing.assert_array_equal(a, c)

    def test_clusters_and_pits_removed_trench_kept(self):
        h = self._scene()
        h[10:12, 10:12] = 1600.0       # 2 x 2 spike cluster (cluster pixels shield each other from the 3x3 rule)
        h[100, 20:23] = -1609.0        # land pit, as seen in z9 near -68.378, 47.342
        h[5:115, 110] = -200.0         # a long narrow fjord: a real feature, 110 px long, must survive
        out, info = dem.despike(h)
        self.assertLess(out[10:12, 10:12].max(), 400.0)
        self.assertGreater(out[100, 20:23].min(), 200.0)
        np.testing.assert_array_equal(out[5:115, 110], -200.0)
        np.testing.assert_array_equal(out[57:64, 57:64], 1917.0)
        self.assertGreaterEqual(info["clusters"]["fixed_components"], 2)


class LakeTest(unittest.TestCase):
    def test_fill_bed_to_surface_inside_bbox_only(self):
        lake = dem.LAKES[1]  # Lake Champlain
        z = 9
        gx, gy = dem.lonlat_to_tile(lake.lon, lake.lat, z)
        x0, y0 = int(gx) - 1, int(gy) - 1
        h = np.full((768, 768), 60.0, np.float32)
        px, py = int((gx - x0) * 256), int((gy - y0) * 256)
        h[py - 30:py + 30, px - 8:px + 8] = -80.0        # bed below the surface, connected to the centre
        h[py + 30:py + 400, px - 2:px + 2] = 10.0        # a low channel leaving the bbox to the south
        before = h.copy()
        checks = dem.lake_check(h, z, x0, y0)
        self.assertTrue(checks[1]["is_bed"])
        n = dem.fill_lake(h, z, x0, y0, lake)
        self.assertGreater(n, 900)
        self.assertEqual(float(h[py, px]), lake.surface_m)
        lon, lat = dem.pixel_centres(z, x0, y0, 768, 768)
        changed = np.argwhere(h != before)
        self.assertTrue(((lat[changed[:, 0]] >= lake.bbox[1]) & (lat[changed[:, 0]] <= lake.bbox[3])).all())
        # a surface reading is left alone
        h2 = np.full((768, 768), 28.0, np.float32)
        res = dem.apply_lakes(h2, z, x0, y0)
        self.assertFalse(res[1]["is_bed"])
        self.assertEqual(res[1]["filled_px"], 0)


class GeometryTest(unittest.TestCase):
    def test_support_and_quantisation(self):
        rng = np.random.default_rng(3)
        cmin = rng.uniform(-50, 1500, (NODES.ny - 1, NODES.nx - 1)).astype(np.float32)
        cmax = (cmin + rng.uniform(0, 600, cmin.shape)).astype(np.float32)
        lo, hi = dem.node_support(cmin, cmax)
        self.assertEqual(lo.shape, NODES.shape)
        # node (j, i) covers cells (j-1..j) x (i-1..i)
        j, i = 500, 600
        self.assertEqual(lo[j, i], cmin[j - 1:j + 1, i - 1:i + 1].min())
        self.assertEqual(hi[j, i], cmax[j - 1:j + 1, i - 1:i + 1].max())
        self.assertEqual(lo[0, 0], cmin[0, 0])
        self.assertEqual(hi[-1, -1], cmax[-1, -1])
        zlo, zhi, land = dem.quantise_geometry(lo, hi)
        self.assertTrue((zlo <= zhi).all())
        self.assertTrue((zlo % 10 == 0).all() and (zhi % 10 == 0).all())
        self.assertTrue((zlo <= np.maximum(lo, 0)).all())
        self.assertTrue((zhi >= np.maximum(hi, 0) + 25).all())   # the +25 m pad
        self.assertTrue((zhi <= np.maximum(hi, 0) + 35).all())
        zl, zh, ld = dem.quantise_geometry(np.array([123.4, -20.0]), np.array([1904.0, -3.0]))
        self.assertEqual(zl.tolist(), [120, 0])
        self.assertEqual(zh.tolist(), [1930, 30])
        self.assertEqual(ld.tolist(), [True, False])

    def test_partial_cells_on_real_tile(self):
        h = dem.read_tile(FIX / "terrarium_z9_154_185.png")
        cmin, cmax, c0, r0 = dem.node_cells(h, 9, 154, 185, partial=True)
        gx, gy = NODES.to_index(*dem.MT_WASHINGTON)
        ci, rj = int(np.floor(gx)) - c0, int(np.floor(gy)) - r0
        self.assertEqual(float(cmax[rj - 1:rj + 2, ci - 1:ci + 2].max()), 1904.0)
        self.assertTrue((cmin <= cmax).all())

    def test_dem_hash_definition(self):
        zlo = np.array([[0, 10], [20, 30]], np.int16)
        zhi = np.array([[30, 40], [50, 1930]], np.int16)
        want = hashlib.sha256(zlo.astype("<i2").tobytes() + zhi.astype("<i2").tobytes()).hexdigest()
        self.assertEqual(dem.dem_hash(zlo, zhi), want)


class SmoothAndRangesTest(unittest.TestCase):
    def test_smooth_fwhm(self):
        h = np.zeros(SOLVE.shape, np.float32)
        h[938, 920] = 1.0
        g = dem.smooth_fwhm(h, 20.0)
        self.assertAlmostEqual(float(g.sum()), 1.0, places=3)
        col = g[938, :].astype(np.float64)
        dx_km = SOLVE.dlon * 111.19493 * np.cos(np.radians(SOLVE.lat(938)))
        above = np.where(col >= col.max() / 2)[0]
        fwhm = (above[-1] - above[0] + 1) * dx_km
        self.assertAlmostEqual(fwhm, 20.0, delta=2.5)
        c = dem.smooth_fwhm(np.full(SOLVE.shape, 7.0, np.float32), 50.0)
        self.assertLess(np.abs(c - 7.0).max(), 1e-4)

    def test_ranges_on_synthetic_ridge(self):
        lon2, lat2 = SOLVE.mesh()
        # a N-S ridge (1500 m, 25 km wide, 300 km long) and a small hill (too small to be a range)
        d_ew = (lon2 + 71.0) * 111.19 * np.cos(np.radians(44))
        d_ns = (lat2 - 44.0) * 111.19
        h = 1500 * np.exp(-0.5 * (d_ew / 10.0) ** 2) * np.exp(-0.5 * (d_ns / 120.0) ** 2)
        h += 900 * np.exp(-0.5 * (((lon2 + 60) * 80) ** 2 + ((lat2 - 40) * 111) ** 2) / 4.0 ** 2)
        r = dem.build_ranges(h.astype(np.float32))
        self.assertEqual(r["labels"].dtype, np.int16)
        self.assertEqual(len(r["ids"]), 1)
        self.assertTrue(r["axis_deg"][0] < 5 or r["axis_deg"][0] > 175)
        self.assertGreater(r["area_km2"][0], 400)
        self.assertGreater(r["h_crest_m"][0], 900)
        i, j = SOLVE.nearest(-71.0, 44.0)
        self.assertEqual(int(r["labels"][j, i]), 1)


class NbmCellTest(unittest.TestCase):
    # (j_grib, i, lat, lon east) read from snow-research/nbm-snowlvl-f024.grib2 with eccodes (jScansPositively = 1)
    REF = [(0, 0, 19.229000000000003, 233.72340000000003), (0, 2344, 20.331746443394746, 290.79177168816017),
           (1596, 0, 53.05056309721963, 221.62673184604006), (1596, 2344, 54.372790606545585, 300.9578099399543),
           (800, 2000, 39.507557938464586, 285.45280875898237)]

    def test_lcc_matches_grib_grid(self):
        for j, i, la, lo in self.REF:
            c, r = dem.NBM_GRID.to_colrow(lo - 360.0, la)
            self.assertAlmostEqual(float(c), i, delta=1e-3)
            self.assertAlmostEqual(float(r), 1596 - j, delta=1e-3)

    def test_cell_height_constant_and_shape(self):
        ze, zn = dem.nbm_cell_height(np.full(SOLVE.shape, 250.0, np.float32))
        self.assertEqual(ze.shape, SOLVE.shape)
        self.assertEqual(zn.shape, NODES.shape)
        self.assertLess(np.abs(ze - 250).max(), 1e-3)
        self.assertLess(np.abs(zn - 250).max(), 1e-3)


class LiveCacheTest(unittest.TestCase):
    """Checks on the built statics (B1 acceptance). Skipped when `python -m nesurf.snow.dem --build` has not run."""

    @classmethod
    def setUpClass(cls):
        try:
            cls.st = dem.load_statics()
        except FileNotFoundError as e:
            raise unittest.SkipTest(str(e))

    def test_mt_washington_zhi(self):
        nlon, nlat = NODES.mesh()
        near = haversine_km(nlon, nlat, *dem.MT_WASHINGTON) <= 1.75
        self.assertGreaterEqual(int(self.st.zhi_N[near].max()), 1904)
        self.assertEqual(self.st.meta["mt_washington"]["z9_raw_max_m"], 1904.0)

    def test_geometry_png_round_trip_and_hash(self):
        rgba = encode.read_geometry_png(self.st.geometry_png)
        zlo, zhi, land = encode.decode_geometry(rgba)
        np.testing.assert_array_equal(zlo, self.st.zlo_N)
        np.testing.assert_array_equal(zhi, self.st.zhi_N)
        np.testing.assert_array_equal(land, self.st.land_N)
        self.assertTrue((rgba[..., 3] == 255).all())
        self.assertEqual(dem.dem_hash(self.st.zlo_N, self.st.zhi_N), self.st.dem_hash)
        self.assertIn(self.st.dem_hash, self.st.geometry_png.name)

    def test_ranges_cover_design_ranges(self):
        """Review fix (C1 ranges revised): the northern Greens, Tug Hill, Katahdin, Cape Breton and western Newfoundland lie within
        the 40 km F_fr dilation of a range (the 20 km / 500 m / 400 km^2 definition left Mansfield 44 km and Gros Morne 598 km out)."""
        from scipy import ndimage
        lab = self.st.ranges["labels"]
        self.assertEqual((dem.RANGE_FWHM_KM, dem.RANGE_MIN_H_M, dem.RANGE_MIN_AREA_KM2), (10.0, 450.0, 150.0))
        self.assertEqual(len(self.st.ranges["ids"]), int(lab.max()))
        dy = SOLVE.dlat * 111.19493
        dist = ndimage.distance_transform_edt(lab == 0, sampling=(dy, SOLVE.dlon * 111.19493 * np.cos(np.radians(45.0))))
        pts = {"Mansfield": (-72.814, 44.544), "Jay": (-72.505, 44.924), "Killington": (-72.82, 43.6045),
               "Washington": (-71.303, 44.271), "Marcy": (-73.924, 44.113), "Tug Hill": (-75.65, 43.75), "Slide": (-74.386, 41.999),
               "Katahdin": (-68.921, 45.904), "Sutton": (-72.53, 45.10), "Jacques-Cartier": (-65.944, 48.989),
               "White Hill": (-60.65, 46.70), "Gros Morne": (-57.78, 49.59)}
        for name, (lo, la) in pts.items():
            i, j = SOLVE.nearest(lo, la)
            self.assertLessEqual(float(dist[j, i]), 40.0, name)
        i, j = SOLVE.nearest(-72.814, 44.544)
        self.assertGreater(int(lab[j, i]), 0)   # Mt Mansfield is inside a range, not only near one

    def test_statics_sane(self):
        st = self.st
        self.assertTrue((st.zlo_N <= st.zhi_N).all())
        self.assertLessEqual(float(st.h_E.max()), 1917.0)    # no surviving spike above the true top of the extent
        self.assertGreaterEqual(float(st.h_E.min()), 0.0)    # sea clamped
        self.assertLessEqual(int(st.zhi_N.max()), 1917 + 25 + 10)
        self.assertEqual([c["is_bed"] for c in st.meta["lakes"]], [False] * 4)
        self.assertGreaterEqual(len(st.ranges["ids"]), 5)
        self.assertEqual(st.ranges["labels"].shape, SOLVE.shape)
        self.assertTrue(np.isfinite(st.z_cell_E).all())
        self.assertFalse(st.h_E.flags.writeable)


if __name__ == "__main__":
    unittest.main()
