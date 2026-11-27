"""B1 foundation: grids (C1), config (C10), bundle store and StepFields (C11, C12). No network."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from dataclasses import fields, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from nesurf.snow import bundle as B
from nesurf.snow import config as C
from nesurf.snow import grid as G

WORKERS = Path(__file__).resolve().parents[1]


class GridTest(unittest.TestCase):
    def test_dimensions_and_texture_sides(self):
        self.assertEqual((G.SOLVE.nx, G.SOLVE.ny), (1841, 1876))
        self.assertEqual((G.NODES.nx, G.NODES.ny), (1151, 1001))
        self.assertEqual(G.SOLVE.shape, (1876, 1841))
        self.assertEqual(G.NODES.shape, (1001, 1151))
        # textures: geometry and each step/ground layer 1151 x 1001, lift 1841 x 1876 (the 4004-row step PNG is cut into 4 layers)
        for side in (G.NODES.nx, G.NODES.ny, G.SOLVE.nx, G.SOLVE.ny):
            self.assertLessEqual(side, G.TEXTURE_MAX_SIDE)
        self.assertEqual(4 * G.NODES.ny, 4004)

    def test_corners_exact_and_row0_north(self):
        for g in (G.SOLVE, G.NODES):
            self.assertAlmostEqual(float(g.lon(0)), -78.0, places=12)
            self.assertAlmostEqual(float(g.lon(g.nx - 1)), -55.0, places=9)
            self.assertAlmostEqual(float(g.lat(0)), 50.0, places=12)
            self.assertAlmostEqual(float(g.lat(g.ny - 1)), 35.0, places=9)
            self.assertGreater(g.lats[0], g.lats[-1])
            # computed by multiplication, never accumulation
            self.assertEqual(float(g.lons[777]), -78.0 + g.dlon * 777)

    def test_lonlat_index_round_trip(self):
        rng = np.random.default_rng(1)
        lon = rng.uniform(-78, -55, 5000)
        lat = rng.uniform(35, 50, 5000)
        for g in (G.SOLVE, G.NODES):
            fx, fy = g.to_index(lon, lat)
            lo2, la2 = g.from_index(fx, fy)
            self.assertLess(np.abs(lo2 - lon).max(), 1e-6)
            self.assertLess(np.abs(la2 - lat).max(), 1e-6)
            i, j = g.nearest(lon, lat)
            self.assertLessEqual(np.abs(g.lon(i) - lon).max(), g.dlon / 2 + 1e-12)
            self.assertLessEqual(np.abs(g.lat(j) - lat).max(), g.dlat / 2 + 1e-12)

    def test_windows_cover_e_and_weights_sum_to_one(self):
        for size, count in ((512, 25), (256, 100)):
            ws = G.windows(size)
            self.assertEqual(len(ws), count)
            total = np.zeros(G.SOLVE.shape)
            cover = np.zeros(G.SOLVE.shape, dtype=int)
            for w in ws:
                wt = w.weight()
                self.assertEqual(wt.shape, (size, size))
                self.assertGreaterEqual(wt.min(), 0.0)
                total[w.slices] += wt
                cover[w.slices] += 1
            self.assertTrue((cover >= 1).all())
            self.assertLess(np.abs(total - 1.0).max(), 1e-12)
            # last window flush with the far edge
            self.assertEqual(max(w.i0 for w in ws) + size, G.SOLVE.nx)
            self.assertEqual(max(w.j0 for w in ws) + size, G.SOLVE.ny)
        self.assertEqual(G.window_starts(1841, 512, 384), [0, 384, 768, 1152, 1329])
        self.assertEqual(G.window_starts(1876, 512, 384), [0, 384, 768, 1152, 1364])

    def test_blend_of_constant_is_constant(self):
        ws = G.windows(512)
        out = G.blend_windows([np.full((512, 512), 3.5) for _ in ws])
        self.assertLess(np.abs(out - 3.5).max(), 1e-5)

    def test_window_dxdy_sphere(self):
        w = G.windows(512)[12]
        dx, dy = w.dxdy()
        self.assertAlmostEqual(dy, 0.008 * np.pi / 180 * 6371000, places=6)
        self.assertAlmostEqual(dx, 0.0125 * np.pi / 180 * 6371000 * np.cos(np.radians(w.lat_c)), places=6)
        self.assertAlmostEqual(G.DEG_M, 111194.93, delta=0.01)

    def test_e_to_n_area_mean(self):
        col, row = G.e_to_n_membership()
        # exact integer rule: node i owns [lon_i - 0.01, lon_i + 0.01); e = 4 (lon -77.95) sits on the edge and belongs to node 3
        self.assertEqual(col[4], 3)
        self.assertEqual(col[0], 0)
        self.assertEqual(col[-1], 1150)
        self.assertEqual(row[-1], 1000)
        for e in range(0, 1841, 37):
            lon_e = -78 + 0.0125 * e
            i = col[e]
            self.assertTrue(-78 + 0.02 * i - 0.01 - 1e-12 <= lon_e < -78 + 0.02 * i + 0.01 + 1e-12)
        for e in range(0, 1876, 41):
            lat_e = 50 - 0.008 * e
            j = row[e]
            self.assertTrue(50 - 0.015 * j - 0.0075 - 1e-12 < lat_e <= 50 - 0.015 * j + 0.0075 + 1e-12)
        lon2, lat2 = G.SOLVE.mesh()
        m = G.area_mean_e_to_n(lon2.astype(np.float32))
        self.assertEqual(m.shape, G.NODES.shape)
        self.assertLessEqual(np.abs(m - G.NODES.mesh()[0]).max(), 0.00625 + 1e-4)
        c = G.area_mean_e_to_n(np.full(G.SOLVE.shape, 2.0, np.float32))
        self.assertTrue(np.allclose(c, 2.0))
        f = np.full(G.SOLVE.shape, 1.0, np.float32)
        f[1, 1] = np.nan  # node (1, 1) owns E rows 1-2 x cols 1-2; node (0, 0) owns only E (0, 0)
        f[0, 0] = np.nan
        self.assertTrue(np.isnan(G.area_mean_e_to_n(f)[1, 1]))
        self.assertEqual(float(G.area_mean_e_to_n(f, nan="ignore")[1, 1]), 1.0)
        self.assertTrue(np.isnan(G.area_mean_e_to_n(f, nan="ignore")[0, 0]))

    def test_levels_and_distance(self):
        z = G.level_heights(np.array([100.0]), np.array([900.0]))
        self.assertEqual(z.shape, (9, 1))
        self.assertEqual(list(z[:, 0]), [100 + 100 * k for k in range(9)])
        self.assertAlmostEqual(float(G.haversine_km(-71, 44, -71, 45)), 111.19493, places=4)


class ConfigTest(unittest.TestCase):
    def test_defaults_match_contract(self):
        c = C.SnowConfig()
        self.assertEqual(c.mode, "nbm_raw")
        self.assertEqual((c.alpha, c.tau_c, c.kcap, c.min_wet_px, c.window_px), (0.5, 1000.0, 3.0, 100, 512))
        # every field, type and default of the C10 code block, in order
        txt = (WORKERS.parent / "docs" / "snow-contracts.md").read_text()
        block = txt[txt.index("class SnowConfig:"):]
        block = block[:block.index("```")]
        want = []
        for line in block.splitlines()[1:]:
            line = line.split("#")[0].strip()
            if line:
                name, rest = line.split(":", 1)
                typ, default = (x.strip() for x in rest.split("=", 1))
                want.append((name.strip(), typ, eval(default)))
        got = [(f.name, f.type, f.default) for f in fields(C.SnowConfig)]
        self.assertEqual(got, want)

    def test_sha_and_id(self):
        cfg = C.START
        js = json.dumps(cfg.to_dict(), sort_keys=True, separators=(",", ":"))
        import hashlib
        self.assertEqual(C.config_sha256(cfg), hashlib.sha256(js.encode()).hexdigest())
        self.assertEqual(C.method_id(cfg), "lt_additive-a0.5-t1000")
        self.assertEqual(C.method_id(cfg, alpha_v50=0.3), "lt_additive-a0.5-t1000-a50v0.3")
        self.assertEqual(C.method_id(C.SnowConfig()), "nbm_raw")
        self.assertEqual(C.method_id(replace(C.START, steer="700", kuchera=True)), "lt_additive-a0.5-t1000-s700-ku1")
        self.assertNotEqual(C.config_sha256(C.START), C.config_sha256(replace(C.START, alpha=0.25)))
        with self.assertRaises(ValueError):
            C.SnowConfig(mode="bogus")
        # open-water mask variant (DESIGN 1.4, C10): "shallow" is the default and is not in the id; the others are
        self.assertEqual((C.SnowConfig().owmask, C.START.owmask), ("shallow", "shallow"))
        self.assertEqual(C.method_id(replace(C.START, owmask="spec")), "lt_additive-a0.5-t1000-owspec")
        self.assertEqual(C.method_id(replace(C.START, owmask="lakes")), "lt_additive-a0.5-t1000-owlakes")
        self.assertNotEqual(C.config_sha256(C.START), C.config_sha256(replace(C.START, owmask="spec")))
        with self.assertRaises(ValueError):
            C.SnowConfig(owmask="ocean")

    def test_presets(self):
        p = C.presets()
        self.assertEqual(tuple(p), C.FAMILIES)
        self.assertEqual(len(p["L"]), 9)
        self.assertEqual(len(p["L+Fr"]), 3 * (1 + 2 * 3))
        self.assertTrue(all(c.window_px == 256 for c in p["L+win"]))
        self.assertTrue(all(c.mode == "clim" for c in p["clim"]))
        b = replace(C.START, tau_c=1600.0, tau_f=1600.0)
        self.assertTrue(all(c.tau_c == 1600.0 for c in C.presets(b)["L+steer"]))
        # L+ow: owmask x alpha at the base tau (DESIGN 4.3)
        ow = C.presets(b)["L+ow"]
        self.assertEqual(sorted((c.owmask, c.alpha) for c in ow), sorted((m, a) for m in C.OWMASKS for a in C.ALPHAS))
        self.assertTrue(all(c.tau_c == 1600.0 and c.mode == "lt_additive" for c in ow))
        self.assertEqual(C.OWMASKS, ("spec", "shallow", "lakes"))

    def test_load_method(self):
        with tempfile.TemporaryDirectory() as d:
            m = C.load_method(Path(d) / "method.json")
            self.assertEqual((m.cfg.mode, m.passed, m.source), ("nbm_raw", False, "default"))
            cfg = replace(C.START, alpha=0.25)
            doc = {"version": 1, "config": cfg.to_dict(), "config_sha256": C.config_sha256(cfg), "passed": True,
                   "nbm_imprint": {"alpha_v50": None}}
            p = Path(d) / "method.json"
            p.write_text(json.dumps(doc))
            m = C.load_method(p)
            self.assertEqual(m.cfg, cfg)
            self.assertEqual(m.id, "lt_additive-a0.25-t1000")
            doc["config_sha256"] = "0" * 64
            p.write_text(json.dumps(doc))
            with self.assertRaises(ValueError):
                C.load_method(p)
            doc["config_sha256"] = C.config_sha256(cfg)
            doc["passed"] = False
            p.write_text(json.dumps(doc))
            self.assertEqual(C.load_method(p).cfg.mode, "nbm_raw")


class ConfigReviewRegressionTest(unittest.TestCase):
    """B1 adversarial review (2026-10-02)."""

    def test_equal_configs_hash_equal(self):
        a = C.SnowConfig(mode="lt_additive", alpha=1, tau_c=1000, kcap=3, window_px=512.0, min_wet_px=100.0, kuchera=0, nm=0)
        b = C.SnowConfig(mode="lt_additive", alpha=1.0, tau_c=1000.0, kcap=3.0, window_px=512, min_wet_px=100, kuchera=False,
                         nm=0.0)
        self.assertEqual(a, b)
        self.assertEqual(C.config_sha256(a), C.config_sha256(b))   # used to differ: json "1" vs "1.0"
        self.assertEqual(C.method_id(a), C.method_id(b))
        self.assertIsInstance(a.alpha, float)
        self.assertIsInstance(a.window_px, int)
        self.assertIs(a.kuchera, False)
        self.assertEqual(C.config_sha256(C.START), C.config_sha256(C.from_dict(json.loads(C.config_json(C.START)))))
        for bad in ({"alpha": "0.5"}, {"window_px": 512.5}, {"steady": "yes"}, {"alpha": True}, {"mode": 3}):
            with self.assertRaises(ValueError, msg=bad):
                C.SnowConfig(**bad)
        # a method.json written from the int form now loads (the hash is the canonical one)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "method.json"
            c = C.SnowConfig(mode="lt_additive", alpha=1)
            p.write_text(json.dumps({"version": 1, "config": {"mode": "lt_additive", "alpha": 1}, "config_sha256": C.config_sha256(c),
                                     "passed": True}))
            self.assertEqual(C.load_method(p).cfg, c)

    def test_alpha_v50_served_only_on_v50_lt(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "method.json"
            cfg = replace(C.START, alpha=0.5)
            p.write_text(json.dumps({"version": 1, "config": cfg.to_dict(), "config_sha256": C.config_sha256(cfg), "passed": True,
                                     "nbm_imprint": {"alpha_v50": 0.3}}))
            m = C.load_method(p)
            self.assertEqual(m.served_cfg("blendv5.0").alpha, 0.3)
            self.assertEqual(m.served_cfg("blendv4.3").alpha, 0.5)
            self.assertEqual(m.id_for("blendv5.0"), "lt_additive-a0.5-t1000-a50v0.3")
            self.assertEqual(m.id_for("blendv4.3"), "lt_additive-a0.5-t1000")
            p.write_text(json.dumps({"version": 1, "config": cfg.to_dict(), "config_sha256": C.config_sha256(cfg), "passed": False,
                                     "nbm_imprint": {"alpha_v50": 0.3}}))
            m = C.load_method(p)
            self.assertEqual(m.id, "nbm_raw")                       # used to read "nbm_raw-a50v0.3"
            self.assertEqual(m.served_cfg("blendv5.0").mode, "nbm_raw")

    def test_passed_method_needs_hash_and_config(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "method.json"
            p.write_text(json.dumps({"version": 1, "config": C.START.to_dict(), "passed": True}))
            with self.assertRaises(ValueError):
                C.load_method(p)
            p.write_text(json.dumps({"version": 1, "passed": True, "config_sha256": C.config_sha256(C.SnowConfig())}))
            with self.assertRaises(ValueError):
                C.load_method(p)
            p.write_text(json.dumps({"version": 1, "config": C.START.to_dict(), "passed": "false"}))
            m = C.load_method(p)                                     # only a JSON true counts as passed
            self.assertEqual((m.cfg.mode, m.passed), ("nbm_raw", False))


T0 = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)


def _run():
    return B.RunId("blendv4.3", T0, T0 - timedelta(hours=6), "ecmwf", T0 - timedelta(hours=12))


def _forcing(valid):
    lat = np.arange(50.5, 34.49, -0.25)
    lon = np.arange(-80.5, -54.49, 0.25)
    s3 = (13, lat.size, lon.size)
    s2 = (lat.size, lon.size)
    z = np.zeros(s3, np.float32)
    return B.Forcing(valid, lat, lon, B.GFS_LEVELS_HPA, z, z, z + 270, z + 90, z + 1500, np.zeros(s2) + 275,
                     np.ones(s2), np.zeros(s2), None, None, None, None)


class BundleTest(unittest.TestCase):
    def test_schedule(self):
        ends = B.internal_step_ends()
        self.assertEqual(len(ends), 108)
        self.assertEqual(ends[:3], [1, 2, 3])
        self.assertEqual(ends[47:49], [48, 51])
        self.assertEqual(ends[-1], 264)
        self.assertEqual([B.step_dt_h(h) for h in (48, 51, 192, 198)], [1, 3, 3, 6])

    def test_round_trip_small_and_contiguity(self):
        with tempfile.TemporaryDirectory() as d:
            w = B.BundleWriter(Path(d) / "b", _run())
            e = np.zeros(B.E_SHAPE, np.float32)
            for k, lead in enumerate((1, 2)):
                si = B.StepInputs(T0 + timedelta(hours=lead - 1), T0 + timedelta(hours=lead), e + k, e + 500, e + 0.5,
                                  e, e + 10, e - 3, None if k else e + 1, None)
                w.write_step(si)
            with self.assertRaises(ValueError):
                w.write_step(B.StepInputs(T0 + timedelta(hours=5), T0 + timedelta(hours=6), e, e, e, e, e, e, None, None))
            w.write_forcing(_forcing(T0))
            w.write_pct("qpf24", {10: e, 50: e + 1, 90: e + 2}, T0 + timedelta(hours=24))
            w.write_static(np.ones(B.E_SHAPE, bool), e)
            w.finish({"nbm": 1.0}, nbm_reads=3)
            b = B.open_bundle(Path(d) / "b")
            self.assertEqual(b.run, _run())
            self.assertEqual(len(b.steps), 2)
            s1 = b.steps[1].load()
            self.assertIsInstance(s1.qpf_mm, np.memmap)
            self.assertEqual(float(s1.qpf_mm[0, 0]), 1.0)
            self.assertIsNone(s1.qpf_fill_mm)
            self.assertIsNotNone(b.steps[0].load().qpf_fill_mm)
            self.assertEqual(s1.dt_h, 1.0)
            self.assertFalse(s1.qpf_mm.flags.writeable)
            self.assertEqual(b.forcing[0].levels_hpa, B.GFS_LEVELS_HPA)
            self.assertEqual(float(b.pct["qpf24"][90][0, 0]), 2.0)
            self.assertEqual(b.pct["qpf24"]["valid"], T0 + timedelta(hours=24))
            self.assertEqual(b.meta["nbm_reads"], 3)
            self.assertTrue((Path(d) / "b" / "step_002" / "qpf_mm.npy").exists())

    def test_stepfields_check(self):
        sf = B.StepFields(0, T0, np.zeros((9,) + B.N_SHAPE, np.float32), np.zeros(B.N_SHAPE, np.float32),
                          np.zeros(B.N_SHAPE, np.float32), np.zeros(B.N_SHAPE, np.uint8), None, None, {})
        sf.check()
        sf.flag = sf.flag.astype(np.int16)
        with self.assertRaises(ValueError):
            sf.check()

    def test_108_step_store_opens_lazily(self):
        """A full-size synthetic 108-step store (step 0 written, the rest hard links): RSS stays small after touching one step."""
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "store"
            w = B.BundleWriter(root, _run())
            ends = B.internal_step_ends()
            rng = np.random.default_rng(0)
            arr = rng.random(B.E_SHAPE, dtype=np.float32)
            t_prev = T0
            first = None
            for lead in ends:
                t1 = T0 + timedelta(hours=lead)
                if first is None:
                    first = w.write_step(B.StepInputs(t_prev, t1, arr, arr, arr, arr, arr, arr, None, None))
                else:
                    sd = root / f"step_{lead:03d}"
                    sd.mkdir()
                    for name in B.STEP_REQUIRED:
                        os.link(first / f"{name}.npy", sd / f"{name}.npy")
                    w.register_existing_step(t_prev, t1)
                t_prev = t1
            del arr
            w.write_static(np.ones(B.E_SHAPE, bool), np.zeros(B.E_SHAPE, np.float32))
            w.finish({})
            code = (
                "import json, resource, sys\n"
                "import numpy as np\n"
                "from nesurf.snow.bundle import open_bundle, STEP_REQUIRED\n"
                # Linux: the resident size now. ru_maxrss there starts at the parent's peak (the high-water mark survives
                # fork and exec), so under a full pytest run it reported the test runner's 1.6 GB, not this process.
                "def rss():\n"
                "    if sys.platform != 'darwin':\n"
                "        return int(open('/proc/self/statm').read().split()[1]) * resource.getpagesize()\n"
                "    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss\n"
                "base = rss()\n"
                f"b = open_bundle({str(root)!r})\n"
                "opened = rss()\n"
                "si = b.steps[60].load()\n"
                "tot = sum(float(np.sum(getattr(si, n), dtype=np.float64)) for n in STEP_REQUIRED)\n"
                "touched = rss()\n"
                "print(json.dumps({'n': len(b.steps), 'base': base, 'opened': opened, 'touched': touched, 'tot': tot,"
                " 'dt': [b.steps[i].load().dt_h for i in (0, 47, 48, 95, 96, 107)]}))\n"
            )
            out = subprocess.run([sys.executable, "-c", code], cwd=WORKERS, capture_output=True, text=True, timeout=120)
            self.assertEqual(out.returncode, 0, out.stderr[-2000:])
            r = json.loads(out.stdout.strip().splitlines()[-1])
            self.assertEqual(r["n"], 108)
            self.assertEqual(r["dt"], [1.0, 1.0, 3.0, 3.0, 6.0, 6.0])
            self.assertLess(r["opened"] - r["base"], 50 * 2 ** 20)
            self.assertLess(r["touched"], 300 * 2 ** 20, r)
            self.assertGreater(r["tot"], 0)


if __name__ == "__main__":
    unittest.main()
