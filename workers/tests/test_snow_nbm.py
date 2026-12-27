"""B2 nbm: unit table on real COG windows, completeness rules, step plans (QPF remainder, v4.3 phase interpolation),
percentile windows, warp alignment against the GRIB2 core, the warp itself and the lazy native store.

No network: fixtures in tests/fixtures/snow/nbm/ (96 x 96 windows cut from snow2/timing/*.tif and 4 GRIB2 grid points).
"""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from nesurf.snow import nbm
from nesurf.snow.bundle import E_SHAPE, StepInputs, internal_step_ends
from nesurf.snow.dem import NBM_GRID
from nesurf.snow.grid import SOLVE

FIX = Path(__file__).resolve().parent / "fixtures" / "snow" / "nbm"
C = datetime(2026, 10, 2, 6, tzinfo=timezone.utc)


def fixture(name):
    return nbm.read_tif_band(FIX / f"nbm_{name}_whites.tif")


class UnitTableTest(unittest.TestCase):
    def test_core_snow_level_requires_metre_parameter(self):
        nbm._check_snow_level_parameter(7, 0, 19, 236)  # NCEP local
        nbm._check_snow_level_parameter(7, 0, 19, 40)   # standard
        for keys in ((98, 0, 19, 236), (7, 0, 1, 29), (7, 1, 19, 40), (7, 0, 19, 235)):
            with self.subTest(keys=keys), self.assertRaises(nbm.UnitError):
                nbm._check_snow_level_parameter(*keys)

    def test_snowlvl_feet(self):
        raw, _ = fixture("snowlvl")
        st = nbm.check_units("snowlvl", raw)
        self.assertGreater(st["median"], 6000)          # file values are feet (7,828 ft median here)
        si = nbm.to_si("snowlvl", raw)
        self.assertAlmostEqual(float(si[50, 50]), float(raw[50, 50]) * 0.3048, places=2)
        nbm.assert_si("snowlvl_m", si)
        with self.assertRaises(nbm.UnitError):            # the median assertion aborts on unconverted feet
            nbm.assert_si("snowlvl_m", raw)
        with self.assertRaises(nbm.UnitError):            # and on a window converted twice the other way
            nbm.check_units("snowlvl", raw / 0.3048)

    def test_qpf_inches(self):
        raw, _ = fixture("qpf06")
        nbm.check_units("qpf06", raw)
        si = nbm.to_si("qpf06", raw)
        np.testing.assert_allclose(si, raw * 25.4, rtol=1e-6)
        storm = np.linspace(0, 3.0, 10000, dtype=np.float32).reshape(100, 100)   # 3 in in 6 h: plausible in inches
        nbm.check_units("qpf06", storm)
        with self.assertRaises(nbm.UnitError):            # the same storm already in mm is rejected as inches
            nbm.check_units("qpf06", storm * 25.4)
        with self.assertRaises(nbm.UnitError):
            nbm.check_units("qpf06", storm - 1.0)
        nbm.assert_si("qpf_mm", si)

    def test_temp_degf(self):
        raw, _ = fixture("temp")
        st = nbm.check_units("temp", raw)
        self.assertTrue(40 < st["median"] < 80)
        self.assertAlmostEqual(float(nbm.to_si("temp", np.float32([32.0]))[0]), 0.0, places=5)
        self.assertAlmostEqual(float(nbm.to_si("temp", np.float32([212.0]))[0]), 100.0, places=4)
        nbm.assert_si("t2m_c", nbm.to_si("temp", raw))
        with self.assertRaises(nbm.UnitError):
            nbm.check_units("temp", raw + 230.0)          # Kelvin-like values
        with self.assertRaises(nbm.UnitError):
            nbm.assert_si("t2m_c", raw + 230.0)

    def test_snowlr_zero_where_no_snow(self):
        raw, _ = fixture("snowlr")
        st = nbm.check_units("snowlr", raw)
        self.assertEqual(st["p1"], 0.0)
        self.assertEqual(st["median"], 0.0)               # NBM writes 0 where it has no snow [V]
        si = nbm.to_si("snowlr", raw)
        self.assertEqual(int(np.isnan(si).sum()), int(np.isnan(raw).sum()))
        self.assertTrue(np.array_equal(si == 0, raw == 0))
        with self.assertRaises(nbm.UnitError):
            nbm.check_units("snowlr", np.full((10, 10), 55.0, np.float32))
        # one extreme SLR pixel in an SI step must not abort a build (p99 bound, like check_units) (B2/B3 review)
        one = np.full((10, 10), 12.0, np.float32)
        one[3, 3] = 55.0
        nbm.assert_si("snowlr", one)
        with self.assertRaises(nbm.UnitError):
            nbm.assert_si("snowlr", np.full((10, 10), 55.0, np.float32))
        with self.assertRaises(nbm.UnitError):
            nbm.assert_si("snowlr", np.full((10, 10), -1.0, np.float32))

    def test_probabilities(self):
        a = np.linspace(0, 100, 101, dtype=np.float32)
        nbm.check_units("prbsnow", a)
        np.testing.assert_allclose(nbm.to_si("prbsnow", a), a / 100, rtol=1e-6)
        with self.assertRaises(nbm.UnitError):
            nbm.check_units("prbsleet", a * 1.5)
        with self.assertRaises(nbm.UnitError):
            nbm.assert_si("psnow", a)


class ArchiveTest(unittest.TestCase):
    def test_version_boundary_and_clock_alignment(self):
        self.assertEqual(nbm.version_for(nbm.V51_ARCHIVE - timedelta(hours=6)), "blendv5.0")
        self.assertEqual(nbm.version_for(nbm.V51_ARCHIVE), "blendv5.1")
        c = datetime(2026, 12, 26, 18, tzinfo=timezone.utc)
        origin = c + timedelta(hours=10)
        a = nbm.pct_window_end([30, 36, 42], c, origin, 24)
        b = nbm.pct_window_end([78, 90, 102], c, origin, 72)
        self.assertEqual(a - timedelta(hours=24), c + timedelta(hours=12))
        self.assertEqual(b - timedelta(hours=72), c + timedelta(hours=18))

    def test_hourly_extension_is_atomic_and_preserves_original_level_sources(self):
        for complete in (False, True):
            ext = {p: {h: f"t{h}" for h in range(37, 49)} for p in ("qpf01", "snowamt01")}
            if not complete:
                del ext["qpf01"][39]
            with mock.patch.object(nbm, "list_cycle", return_value=ext):
                lst = nbm.operational_listing(nbm.V51_ARCHIVE)
            self.assertFalse(nbm.check_complete(lst, need_pct=False))
            self.assertEqual(max(lst["qpf01"]), 48 if complete else 36)
            self.assertEqual(max(lst["snowamt01"]), max(lst["qpf01"]))
            plan = nbm.plan_steps(lst)[36]
            self.assertEqual([h for h, _ in plan.phase["snowlvl"]], [36, 39])
            self.assertEqual(plan.snow, [("h", 37, 1.0)] if complete else [("6", 42, 1.0 / 6)])


def full_listing(version="blendv5.0"):
    if version == "blendv5.0":
        phase = internal_step_ends(264)
        amt1 = range(1, 49)
    else:
        phase = list(range(1, 37)) + list(range(39, 193, 3)) + list(range(198, 265, 6))
        amt1 = range(1, 37)
    lst = {p: {h: f"k{h}" for h in phase} for p in nbm.PHASE_PRODUCTS}
    lst["qpf01"] = {h: "k" for h in range(1, 101)}
    lst["qpf06"] = {h: "k" for h in range(6, 265, 6)}
    lst["snowamt01"] = {h: "k" for h in amt1}
    lst["snowamt06"] = {h: "k" for h in range(6, 265, 6)}
    for p in nbm.PCT_PRODUCTS:
        lst[p] = {h: "k" for h in ((24, 30, 36, 48, 60) if "24" in p else (72, 84, 96))}
    return lst


class CompletenessTest(unittest.TestCase):
    def test_complete_v50_and_v43(self):
        self.assertEqual(nbm.check_complete(full_listing("blendv5.0")), [])
        self.assertEqual(nbm.check_complete(full_listing("blendv4.3")), [])
        self.assertEqual(len(full_listing()["snowlvl"]), 108)

    def test_incomplete_cycle_detected(self):
        lst = full_listing()
        lst["snowlvl"] = {h: "k" for h in internal_step_ends(264)[:43]}   # 43 of 108 landed (the PLAN's 15z case)
        probs = nbm.check_complete(lst)
        self.assertTrue(any("snowlvl" in p and "last lead" in p for p in probs), probs)

    def test_last_lead_required(self):
        lst = full_listing()
        del lst["qpf06"][264]
        self.assertTrue(any(p.startswith("qpf06") for p in nbm.check_complete(lst)))
        lst = full_listing()
        del lst["temp"][264]
        self.assertTrue(any(p.startswith("temp") and "last lead" in p for p in nbm.check_complete(lst)))

    def test_gaps_and_hourly_rules(self):
        lst = full_listing()
        del lst["qpf01"][50]
        self.assertTrue(any(p.startswith("qpf01") for p in nbm.check_complete(lst)))
        lst = full_listing()
        for h in (30, 31):
            del lst["prbsnow"][h]
        self.assertTrue(any(p.startswith("prbsnow") for p in nbm.check_complete(lst)))
        lst = full_listing()
        for h in (204, 210):
            del lst["snowlr"][h]
        self.assertTrue(any("gap" in p for p in nbm.check_complete(lst)))

    def test_percentiles_and_self_calibration(self):
        lst = full_listing()
        del lst["qpf72p90"]
        self.assertTrue(any("qpf72p90" in p for p in nbm.check_complete(lst)))
        self.assertEqual(nbm.check_complete(lst, need_pct=False), [])
        lst = full_listing()
        prev = {p: dict(v) for p, v in lst.items()}
        prev["snowlvl"][265] = "k"                        # yesterday had more files than today
        self.assertTrue(any("day before" in p for p in nbm.check_complete(lst, prev=prev)))


class StepPlanTest(unittest.TestCase):
    def test_schedule(self):
        plans = nbm.plan_steps(full_listing(), cycle=C)
        self.assertEqual(len(plans), 108)
        self.assertEqual(plans[0].t0, C)
        for a, b in zip(plans, plans[1:]):
            self.assertEqual(a.t1, b.t0)
        self.assertEqual([p.h1 for p in plans], internal_step_ends(264))
        self.assertEqual(len(nbm.needed_reads(plans)), 5 * 108 + 100 + 28 + 48 + 36)

    def test_v43_phase_interpolation(self):
        plans = {p.h1: p for p in nbm.plan_steps(full_listing("blendv4.3"), cycle=C)}
        np.testing.assert_allclose([w for _, w in plans[37].phase["snowlvl"]], [2 / 3, 1 / 3])
        self.assertEqual([l for l, _ in plans[37].phase["snowlvl"]], [36, 39])
        self.assertEqual(plans[39].phase["snowlvl"], [(39, 1.0)])
        self.assertEqual(plans[36].phase["temp"], [(36, 1.0)])

    def test_qpf_remainder_and_totals(self):
        lst = full_listing()
        plans = nbm.plan_steps(lst, cycle=C)
        one = np.ones(nbm.WIN_SHAPE, np.float32)
        vals = {"qpf01": 0.1, "qpf06": 0.9, "snowamt01": 0.2, "snowamt06": 0.6}

        def get(p, h):
            if p in vals:
                return one * vals[p]
            return one * {"snowlvl": 3000.0, "prbsnow": 50.0, "prbsleet": 10.0, "snowlr": 10.0, "temp": 30.0}[p]

        steps = {p.h1: nbm.native_step(p, get) for p in plans}
        # [99, 102]: hour 100 from qpf01 (0.1 in), hours 101-102 share qpf06(f102) - sum(qpf01 97..100) = 0.5 in
        self.assertAlmostEqual(float(steps[102]["qpf_mm"][0, 0]), (0.1 + 0.5) * 25.4, places=3)
        self.assertAlmostEqual(float(steps[105]["qpf_mm"][0, 0]), 0.9 / 2 * 25.4, places=3)
        self.assertAlmostEqual(float(steps[48]["qpf_mm"][0, 0]), 0.1 * 25.4, places=4)
        self.assertAlmostEqual(float(steps[51]["qpf_mm"][0, 0]), 0.3 * 25.4, places=4)
        total = sum(float(s["qpf_mm"][0, 0]) for s in steps.values())
        expect = (100 * 0.1 + 0.5 + 0.9 * len(range(108, 265, 6))) * 25.4
        self.assertAlmostEqual(total, expect, places=2)
        # snowamt01 ends at f048 (a multiple of 6): no remainder, 6-h windows split evenly after it
        self.assertAlmostEqual(float(steps[51]["nbm_snowamt_in"][0, 0]), 0.6 / 2, places=5)
        snow_total = sum(float(s["nbm_snowamt_in"][0, 0]) for s in steps.values())
        self.assertAlmostEqual(snow_total, 48 * 0.2 + 0.6 * len(range(54, 265, 6)), places=3)
        s = steps[102]
        self.assertAlmostEqual(float(s["snowlvl_m"][0, 0]), 3000 * 0.3048, places=2)
        self.assertAlmostEqual(float(s["psnow"][0, 0]), 0.5, places=6)
        self.assertAlmostEqual(float(s["t2m_c"][0, 0]), (30 - 32) / 1.8, places=5)

    def test_remainder_clipped_at_zero(self):
        plans = {p.h1: p for p in nbm.plan_steps(full_listing(), cycle=C)}
        one = np.ones(nbm.WIN_SHAPE, np.float32)
        get = lambda p, h: one * (0.5 if p == "qpf01" else 0.1 if p == "qpf06" else 1.0)  # noqa: E731
        self.assertEqual(float(nbm._accum(get, [], plans[102].qpf_rem, "qpf01", "qpf06")[0, 0]), 0.0)

    def test_missing_six_hour_window_raises(self):
        lst = full_listing()
        del lst["qpf06"][150]
        with self.assertRaises(FileNotFoundError):
            nbm.plan_steps(lst, cycle=C)


class PercentileWindowTest(unittest.TestCase):
    def test_first_full_window_after_origin(self):
        leads = [24, 30, 36, 42, 48, 60, 72]
        self.assertEqual(nbm.pct_window_end(leads, C, C, 24), C + timedelta(hours=24))
        origin = C + timedelta(hours=2)
        end = nbm.pct_window_end(leads, C, origin, 24)
        self.assertEqual(end, C + timedelta(hours=30))
        self.assertGreaterEqual(end - timedelta(hours=24), origin)       # C6: start >= origin, span exactly 24 h
        self.assertEqual(nbm.pct_window_end([78, 90, 102], C, origin, 72), C + timedelta(hours=78))
        self.assertIsNone(nbm.pct_window_end([24], C, origin, 24))


class WarpAlignmentTest(unittest.TestCase):
    def setUp(self):
        self.doc = json.loads((FIX / "grib_points.json").read_text())

    def test_grib_points_vs_lcc_forward(self):
        """GRIB2 core grid points (eccodes lat/lon) land on integer COG (col, row) through dem.NBM_GRID: < 0.01 deg."""
        self.assertEqual((self.doc["nx"], self.doc["ny"]), (NBM_GRID.nx, NBM_GRID.ny))
        for p in self.doc["points"]:
            cf, rf = NBM_GRID.to_colrow(p["lon"], p["lat"])
            err_km = np.hypot(float(cf) - p["col"], float(rf) - p["cog_row"]) * NBM_GRID.dx / 1000.0
            self.assertLess(err_km / 111.19, 0.01, p)
            self.assertLess(err_km, 0.05, p)               # in fact metres

    def test_grib_points_vs_cog_transform(self):
        """The fixture COG's own transform + CRS, inverted by PROJ on the same sphere, gives the GRIB lat/lon (< 0.01 deg)."""
        import rasterio
        from rasterio.warp import transform
        with rasterio.open(FIX / "nbm_snowlvl_whites.tif") as ds:
            tr, crs = ds.transform, ds.crs
        meta = json.loads((FIX / "README.json").read_text())
        xs, ys, pts = [], [], self.doc["points"]
        for p in pts:
            xs.append(tr.c + (p["col"] - meta["col0"] + 0.5) * tr.a)
            ys.append(tr.f + (p["cog_row"] - meta["row0"] + 0.5) * tr.e)
        lon, lat = transform(crs, "+proj=longlat +R=6371200 +no_defs", xs, ys)
        for p, lo, la in zip(pts, lon, lat):
            self.assertLess(abs(lo - p["lon"]), 0.01, p)
            self.assertLess(abs(la - p["lat"]), 0.01, p)
        full = rasterio.Affine(tr.a, 0, tr.c - meta["col0"] * tr.a, 0, tr.e, tr.f - meta["row0"] * tr.e)
        nbm.check_transform(full, (NBM_GRID.ny, NBM_GRID.nx))
        with self.assertRaises(ValueError):
            nbm.check_transform(rasterio.Affine(tr.a, 0, full.c + 2539.7, 0, tr.e, full.f), (NBM_GRID.ny, NBM_GRID.nx))
        with self.assertRaises(ValueError):
            nbm.check_transform(full, (1597, 2344))


class WarpTest(unittest.TestCase):
    def test_window_constants(self):
        self.assertEqual(nbm._window(), (nbm.WIN_R0, nbm.WIN_R1, nbm.WIN_C0, nbm.WIN_C1))

    def test_bilinear_reproduces_linear_field(self):
        w = nbm.warp()
        h, wd = nbm.WIN_SHAPE
        rr, cc = np.mgrid[0:h, 0:wd].astype(np.float32)
        lin = 3.0 * (cc + nbm.WIN_C0) - 2.0 * (rr + nbm.WIN_R0)
        e = w(lin)
        self.assertEqual(e.shape, E_SHAPE)
        lon, lat = SOLVE.mesh()
        cf, rf = NBM_GRID.to_colrow(lon, lat)
        inner = w.inside & (cf >= nbm.WIN_C0) & (cf <= nbm.WIN_C1 - 1) & (rf >= nbm.WIN_R0) & (rf <= nbm.WIN_R1 - 1)
        np.testing.assert_allclose(e[inner], (3.0 * cf - 2.0 * rf)[inner], atol=2e-2)
        self.assertTrue(np.isnan(e[~w.inside]).all())
        self.assertAlmostEqual(float(w.inside.mean()), 0.63, places=2)    # coverage.md: 63.0% of the extent

    def test_nan_neighbours_renormalised(self):
        w = nbm.warp()
        a = np.full(nbm.WIN_SHAPE, 5.0, np.float32)
        a[100:110, 100:110] = np.nan
        e = w(a)
        fin = e[np.isfinite(e)]
        np.testing.assert_allclose(fin, 5.0, rtol=1e-6)
        self.assertGreater(int(np.isnan(e[w.inside]).sum()), 0)

    def test_edge_distance(self):
        mask = np.zeros(E_SHAPE, bool)
        mask[:, :1000] = True                              # NBM-like region west of a meridian edge
        d = nbm.edge_distance_km(mask)
        self.assertTrue((d[~mask] == 0).all())
        lat = SOLVE.lats[938]
        # pixel 900 columns west of the edge: (1000 - 900) * 0.0125 deg on the sphere at that latitude
        expect = 100 * 0.0125 * np.pi / 180 * 6371.0 * np.cos(np.radians(lat))
        self.assertAlmostEqual(float(d[938, 900]), expect, delta=0.02 * expect)

    def test_statics_fill_every_small_interior_hole(self):
        # two small NaN holes inside the NBM data: both must be filled (the first small hole used to be skipped and kept an
        # interior edge, i.e. a 75 km fill feather inside NBM) (B2/B3 review regression); written to a temp static dir only
        ref = np.ones(nbm.WIN_SHAPE, np.float32)
        ref[400:402, 300:302] = np.nan
        ref[500:502, 350:352] = np.nan
        orig = nbm.static_dir
        with tempfile.TemporaryDirectory() as td:
            nbm.static_dir = lambda: Path(td)
            try:
                mask, edge = nbm.nbm_statics(ref, refresh=True)
            finally:
                nbm.static_dir = orig
            mask = np.asarray(mask)
            from scipy.ndimage import binary_fill_holes
            self.assertFalse((binary_fill_holes(mask) & ~mask).any())
            for r, c in ((401, 301), (501, 351)):
                lon, lat = NBM_GRID_inverse(c + nbm.WIN_C0, r + nbm.WIN_R0)
                i, j = SOLVE.nearest(lon, lat)
                self.assertTrue(mask[j, i])
                self.assertGreater(float(np.asarray(edge)[j, i]), 75.0)


def NBM_GRID_inverse(col, row):
    """(lon, lat) of an NBM cell centre by a short Newton search on `NBM_GRID.to_colrow` (test helper)."""
    lon, lat = -70.0, 44.0
    for _ in range(30):
        c, r = NBM_GRID.to_colrow(lon, lat)
        c2, r2 = NBM_GRID.to_colrow(lon + 1e-3, lat)
        c3, r3 = NBM_GRID.to_colrow(lon, lat + 1e-3)
        J = np.array([[c2 - c, c3 - c], [r2 - r, r3 - r]]) / 1e-3
        d = np.linalg.solve(J, np.array([col - c, row - r]))
        lon, lat = lon + d[0], lat + d[1]
    return float(lon), float(lat)


class NativeStoreTest(unittest.TestCase):
    def test_between_core_hours_requires_both_recorded_metre_sources(self):
        # Dec 23 06Z f037: an hourly app frame between the f036 and f039 files.
        schedule, _ = nbm.with_core_schedule({})
        plan = nbm.plan_steps(schedule, max_lead=48, cycle=C)[36]
        leads = [lead for lead, _ in plan.phase["snowlvl"]]
        self.assertEqual(leads, [36, 39])
        run = SimpleNamespace(nbm_version="blendv5.0", nbm_cycle=C)
        bundle = SimpleNamespace(run=run, nbm_mask=np.ones(E_SHAPE, bool), edge_dist_km=np.full(E_SHAPE, 100),
                                 meta={"snowlvl_brackets": {"37": leads}})

        def read():
            return nbm.reference_level_m(bundle, plan.t1, 75)

        with tempfile.TemporaryDirectory() as td, mock.patch.object(nbm, "nbm_cache_root", return_value=Path(td)):
            def save(lead, value, *, src=None, factor=1.0):
                metres = np.full(nbm.WIN_SHAPE, value, np.float32)
                meta = {"source": "core", "url": nbm.core_url(C, src or lead)}
                raw = nbm.core_to_file_units("snowlvl", metres) * factor
                nbm.save_native(nbm.native_path(run.nbm_version, C, "snowlvl", lead), raw, meta, level_m=metres)

            save(36, 2400)
            self.assertIsNone(read())
            save(39, 3300, src=42)
            self.assertIsNone(read())
            save(39, 3300)
            ref = read()
            self.assertGreater(np.isfinite(ref).sum(), 1000)
            np.testing.assert_allclose(ref[np.isfinite(ref)], 2700, atol=0.001)
            for invalid in (None, {}, {"37": [36]}, {"37": [39, 36]}, {"37": [36, 42]}, {"37": [35, 39]}):
                bundle.meta = {} if invalid is None else {"snowlvl_brackets": invalid}
                self.assertIsNone(read())
            bundle.meta = {"snowlvl_brackets": {"37": leads}}
            save(36, 2400, factor=0.3048)
            with self.assertRaisesRegex(nbm.UnitError, "original GRIB2"):
                read()

    def test_reference_only_from_exact_lead_native_grib_metres(self):
        valid = C + timedelta(hours=60)
        run = SimpleNamespace(nbm_version="blendv5.0", nbm_cycle=C)
        mask = np.ones(E_SHAPE, bool)
        mask[:300, :] = False
        distance = np.full(E_SHAPE, 100, np.float32)
        distance[:, :300] = 5
        bundle = SimpleNamespace(run=run, nbm_mask=mask, edge_dist_km=distance)
        metres = np.full(nbm.WIN_SHAPE, 2410.16, np.float32)
        raw = nbm.core_to_file_units("snowlvl", metres)
        meta = {"source": "core", "url": nbm.core_url(C, 60)}
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "level.npz"
            with mock.patch.object(nbm, "native_path", return_value=path):
                nbm.save_native(path, raw, meta)
                self.assertIsNone(nbm.reference_level_m(bundle, valid, 75))  # legacy
                nbm.save_native(path, raw, meta, level_m=metres)
                self.assertIsNone(nbm.reference_level_m(bundle, valid + timedelta(hours=1), 75))
                self.assertIsNone(nbm.reference_level_m(bundle, valid + timedelta(minutes=5), 75))
                ref = nbm.reference_level_m(bundle, valid, 75)
                self.assertTrue(np.isnan(ref[:100]).all() and np.isnan(ref[:, :100]).all())
                self.assertGreater(np.isfinite(ref).sum(), 1000)
                np.testing.assert_allclose(ref[np.isfinite(ref)], 2410.16, atol=0.001)
                nbm.save_native(path, metres, meta, level_m=metres)
                with self.assertRaisesRegex(nbm.UnitError, "original GRIB2"):
                    nbm.reference_level_m(bundle, valid, 75)

    def test_open_and_load(self):
        from nesurf.snow.bundle import RunId
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "native").mkdir()
            steps = []
            for i, (h0, h1) in enumerate(((0, 1), (1, 2))):
                arrs = {k: np.full(nbm.WIN_SHAPE, v, np.float32) for k, v in
                        (("qpf_mm", 1.5 * (i + 1)), ("snowlvl_m", 900.0), ("psnow", 0.5), ("psleet", 0.0), ("snowlr", 12.0),
                         ("t2m_c", -3.0))}
                np.savez_compressed(root / "native" / f"step_{h1:03d}.npz", **arrs)
                steps.append({"t0": (C + timedelta(hours=h0)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                              "t1": (C + timedelta(hours=h1)).strftime("%Y-%m-%dT%H:%M:%SZ"), "file": f"native/step_{h1:03d}.npz"})
            (root / "static").mkdir()
            np.save(root / "static" / "nbm_mask.npy", nbm.warp().inside)
            np.save(root / "static" / "edge_dist_km.npy", np.zeros(E_SHAPE, np.float32))
            run = RunId("blendv5.0", C, C - timedelta(hours=6), "none", None)
            (root / "inputs.json").write_text(json.dumps({"version": nbm.STORE_VERSION, "store": "native", "run": run.to_json(),
                                                          "steps": steps, "forcing": [], "pct": {}, "timings": {},
                                                          "meta": {"origin": "x"}}))
            b = nbm.open_bundle(root)
            self.assertEqual(len(b.steps), 2)
            self.assertEqual(b.steps[1].t0, C + timedelta(hours=1))
            si = b.steps[1].load()
            self.assertIsInstance(si, StepInputs)
            self.assertEqual(si.qpf_mm.shape, E_SHAPE)
            self.assertEqual(si.qpf_mm.dtype, np.float32)
            self.assertFalse(si.qpf_mm.flags.writeable)
            inside = nbm.warp().inside
            np.testing.assert_allclose(si.qpf_mm[inside], 3.0, rtol=1e-6)
            self.assertTrue(np.isnan(si.qpf_mm[~inside]).all())
            self.assertIsNone(si.qpf_fill_mm)
            self.assertIsNone(si.nbm_snowamt_in)
            self.assertEqual(si.dt_h, 1.0)
            # B1's E-grid .npy layout (C11 storage text) from the same bundle; bundle.open_bundle and nbm.open_bundle agree
            from nesurf.snow.bundle import open_bundle as open_npy
            m = nbm.materialise(b, root / "npy", log=None)
            b2 = open_npy(root / "npy")
            self.assertEqual(nbm.open_bundle(root / "npy").run, b2.run)
            s2 = b2.steps[1].load()
            np.testing.assert_array_equal(np.nan_to_num(s2.qpf_mm, nan=-1), np.nan_to_num(si.qpf_mm, nan=-1))
            self.assertEqual(m.meta.get("origin"), "x")


class CoreFallbackTest(unittest.TestCase):
    def test_core_keys_exist_in_core_idx(self):
        from nesurf.snow import atmos
        rows = atmos.parse_idx((FIX.parent / "idx" / "nbm_core_2026012412_f024.idx").read_text())
        for prod in ("qpf01", "qpf06", "snowamt01", "snowamt06", "snowlvl", "snowlr", "temp", "prbsnow", "prbsleet"):
            (r,) = atmos.select(rows, [nbm.core_key(prod, 24)])
            self.assertGreater(r.end, r.offset, prod)
        with self.assertRaises(KeyError):
            nbm.core_key("qpf24p50", 24)

    def test_core_units_back_to_file_units(self):
        np.testing.assert_allclose(nbm.core_to_file_units("qpf06", np.float32([25.4])), [1.0], rtol=1e-6)
        np.testing.assert_allclose(nbm.core_to_file_units("snowlvl", np.float32([304.8])), [1000.0], rtol=1e-5)
        np.testing.assert_allclose(nbm.core_to_file_units("temp", np.float32([273.15])), [32.0], atol=1e-4)
        np.testing.assert_allclose(nbm.core_to_file_units("snowamt06", np.float32([0.0254])), [1.0], rtol=1e-5)


if __name__ == "__main__":
    unittest.main()


class CoreScheduleTest(unittest.TestCase):
    def test_whole_cycle_gap_uses_core_schedule(self):
        lst, swapped = nbm.with_core_schedule({})
        self.assertEqual(sorted(swapped), sorted(nbm.REQUIRED))
        plans = nbm.plan_steps(lst, cycle=C)
        self.assertEqual(len(plans), 108)
        p = {x.h1: x for x in plans}
        self.assertEqual(p[37].qpf, [("6", 42, 1 / 6)])           # hourly core QPF ends at f036: 6-h windows after
        np.testing.assert_allclose([w for _, w in p[37].phase["temp"]], [2 / 3, 1 / 3])
        need = nbm.needed_reads(plans)
        self.assertTrue(all(lst[prod].get(h, "x") is None for prod, h in need))   # every read goes to the core
        self.assertTrue(all(h in nbm.CORE_PHASE_LEADS for _, h in need))

    def test_partial_listing_keeps_cogs(self):
        lst = full_listing("blendv4.3")
        del lst["snowamt06"]
        out, swapped = nbm.with_core_schedule(lst)
        self.assertEqual(swapped, ["snowamt06"])
        self.assertTrue(all(v is not None for v in out["qpf01"].values()))


class SubgridWarpTest(unittest.TestCase):
    def test_separable_bilinear_exact_on_linear_field(self):
        lat = 50.5 - 0.25 * np.arange(65)
        lon = -80.5 + 0.25 * np.arange(105)
        lo, la = np.meshgrid(lon, lat)
        f = (2.0 * lo - 3.0 * la + 0.5 * lo * la).astype(np.float32)    # bilinear in (lon, lat): reproduced exactly
        e = nbm.subgrid_warp(lat, lon)(f)
        elon, elat = SOLVE.mesh()
        np.testing.assert_allclose(e, 2.0 * elon - 3.0 * elat + 0.5 * elon * elat, rtol=1e-5, atol=1e-3)
        with self.assertRaises(ValueError):
            nbm.SubgridWarp(lat[:30], lon)


class LatestCompleteCoreTest(unittest.TestCase):
    """A whole cycle missing from the COG bucket (2026-10-13 12Z onward) is taken from the GRIB2 core once that has posted."""

    def setUp(self):
        from nesurf.snow import atmos
        f024 = (FIX.parent / "idx" / "nbm_core_2026012412_f024.idx").read_text()
        # the f024 fixture renamed to f264: "24 hour fcst" -> "264 hour fcst", "18-24 hour acc" -> "258-264 hour acc"
        self.f264 = f024.replace(":18-24 hour acc fcst:", ":258-264 hour acc fcst:").replace(":24 hour fcst:", ":264 hour fcst:")
        self.atmos = atmos
        self.saved = (nbm.list_cycle, atmos.get_text)
        nbm.list_cycle = lambda version, cyc, products=nbm.REQUIRED + nbm.PCT_PRODUCTS, workers=8: {p: {} for p in products}

    def tearDown(self):
        nbm.list_cycle, self.atmos.get_text = self.saved

    def test_core_stands_in_for_an_empty_cog_cycle(self):
        self.atmos.get_text = lambda url, sess=None, timeout=60: self.f264 if url.endswith("f264.co.grib2.idx") else None
        now = datetime(2026, 10, 15, 15, 50, tzinfo=timezone.utc)
        cyc, lst = nbm.latest_complete("blendv5.0", now=now, log=None)
        self.assertEqual(cyc, datetime(2026, 10, 15, 12, tzinfo=timezone.utc))
        self.assertFalse(any(lst.values()))            # fetch() then swaps in the core schedule for every product

    def test_no_core_yet_says_why(self):
        self.atmos.get_text = lambda url, sess=None, timeout=60: None
        with self.assertRaises(FileNotFoundError) as e:
            nbm.latest_complete("blendv5.0", now=datetime(2026, 10, 15, 15, 50, tzinfo=timezone.utc), max_back_h=6, log=None)
        self.assertIn("2026-10-15T12:00:00Z: no COGs posted; core f264 .idx not posted", str(e.exception))
