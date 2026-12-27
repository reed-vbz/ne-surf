"""B1 foundation: byte codes (C2), the shader mirror (C3), golden vectors and client fixture (C13), point sampling. No network."""
import json
import struct
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from nesurf.snow import encode as X
from nesurf.snow import fixture, sample
from nesurf.snow.bundle import StepFields
from nesurf.snow.grid import LEVELS, NODES

WORKERS = Path(__file__).resolve().parents[1]
NY, NX = NODES.ny, NODES.nx
T0 = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)


def png_chunks(path):
    data = Path(path).read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos, out = 8, []
    while pos < len(data):
        n = struct.unpack(">I", data[pos:pos + 4])[0]
        typ = data[pos + 4:pos + 8].decode()
        out.append((typ, data[pos + 8:pos + 8 + n]))
        pos += 12 + n
    return out


def synthetic(seed=0, flag_zero=()):
    """Full-size StepFields + decoded geometry with snow in a block around (j 300-420, i 280-420)."""
    rng = np.random.default_rng(seed)
    zlo = np.zeros((NY, NX))
    zhi = np.full((NY, NX), 30.0)
    land = np.zeros((NY, NX), bool)
    blk = (slice(300, 421), slice(280, 421))
    lo = rng.integers(0, 80, (121, 141)) * 10
    zlo[blk] = lo
    zhi[blk] = lo + rng.integers(3, 120, (121, 141)) * 10
    land[blk] = True
    cum = np.zeros((LEVELS, NY, NX), np.float32)
    base = rng.gamma(1.2, 6.0, (121, 141))
    k = np.arange(LEVELS)[:, None, None]
    cum[(slice(None),) + blk] = np.minimum(base[None] * (0.2 + 0.25 * k) ** 1.3 + rng.random((LEVELS, 121, 141)) * 0.3,
                                           140.0)  # below maxIn: the clamp is not a quantisation error
    flag = np.zeros((NY, NX), np.uint8)
    flag[blk] = 170
    for j, i in flag_zero:
        flag[j, i] = 0
    sl = np.zeros((NY, NX), np.float32)
    sl[blk] = rng.uniform(0, 1800, (121, 141))
    rate = np.zeros((NY, NX), np.float32)
    rate[blk] = rng.uniform(0, 8, (121, 141))
    sf = StepFields(6, T0, cum, sl, rate, flag, None, None, {})
    return sf, zlo, zhi, land


class DocstringTest(unittest.TestCase):
    def test_c3_formula_verbatim(self):
        txt = (WORKERS.parent / "docs" / "snow-contracts.md").read_text()
        c3 = txt[txt.index("## C3."):txt.index("## C4.")]
        block = c3[c3.index("```text\n") + len("```text\n"):]
        block = block[:block.index("```")]
        self.assertGreater(len(block), 500)
        self.assertIn(block, X.__doc__)


class CodeTest(unittest.TestCase):
    def test_snow_code_round_trip_bounds(self):
        x = np.linspace(0, 150, 300001)
        b = X.snow_code(x)
        self.assertTrue((np.diff(b.astype(int)) >= 0).all())
        d = np.abs(X.snow_decode(b) - x)
        # rounding happens in sqrt space: |dec(b) - x| <= maxIn (b + 1/4) / 255^2, and always within one code step
        self.assertTrue((d <= 150.0 * (b.astype(float) + 0.25) / 255 ** 2 + 1e-9).all())
        self.assertTrue((d <= X.snow_code_step(b) + 1e-9).all())
        self.assertEqual(X.snow_code(np.array([0.0, 150.0, -3.0, 1e6, np.nan])).tolist(), [0, 255, 0, 255, 0])
        self.assertAlmostEqual(float(X.snow_decode(255)), 150.0)
        self.assertLess(float(X.snow_decode(1)), 0.0024)  # resolution near zero

    def test_aux_codes(self):
        self.assertEqual(X.sl_code(np.array([1234.0, -5.0, 9999.0, np.nan, 10.0])).tolist(), [62, 0, 255, 0, 1])
        self.assertEqual(float(X.sl_decode(62)), 1240.0)
        r = np.linspace(0, 25, 10001)
        g = X.rate_code(r)
        self.assertTrue((np.abs(X.rate_decode(g) - r) <= 0.5 * 25 * (2 * g.astype(float) + 1) / 255 ** 2 + 1e-9).all())
        self.assertEqual(X.rate_code(np.array([25.0, 40.0, -1.0])).tolist(), [255, 255, 0])

    def test_lift_codes(self):
        s = np.array([np.nan, 0.0, 20.0, -20.0, 100.0, -100.0, 1e-6, -1e-6, 5.0])
        L = X.lift_code(s, 20.0)
        self.assertEqual(L[:8].tolist(), [0, 128, 255, 1, 255, 1, 128, 128])
        self.assertEqual(int(L[8]), 128 + int(np.floor(127 * np.sqrt(5 / 20) + 0.5)))
        dec = X.lift_decode(L, 20.0)
        self.assertTrue(np.isnan(dec[0]))
        self.assertEqual(float(dec[1]), 0.0)
        self.assertAlmostEqual(float(dec[2]), 20.0)
        self.assertAlmostEqual(float(dec[3]), -20.0)
        x = np.linspace(-20, 20, 4001)
        e = np.abs(X.lift_decode(X.lift_code(x)) - x)
        self.assertLess(e.max(), 20 * (2 * 127 + 1) / 127 ** 2 / 2 + 1e-9)

    def test_geometry_codes(self):
        zlo = np.zeros((NY, NX))
        zhi = np.full((NY, NX), 1929.0)
        zlo[0, 0] = 123.0
        g = X.geometry_rgba(zlo, zhi, np.ones((NY, NX), bool))
        self.assertEqual(g[0, 0].tolist(), [12, 193, 255, 255])
        a, b, land = X.decode_geometry(g)
        self.assertEqual((a[0, 0], b[0, 0], bool(land[0, 0])), (120.0, 1930.0, True))


class QuantizeTest(unittest.TestCase):
    def test_layout_aux_and_validation(self):
        cum = np.zeros((LEVELS, NY, NX), np.float32)
        for k in range(LEVELS):
            cum[k] = 2.0 * (k + 1)
        sf = StepFields(3, T0, cum, np.full((NY, NX), 1500.0, np.float32), np.full((NY, NX), 4.0, np.float32),
                        np.full((NY, NX), 85, np.uint8), None, None, {})
        q = X.quantize_step(sf, None)
        self.assertEqual(q.shape, (4, NY, NX, 3))
        for k in range(LEVELS):
            self.assertEqual(int(q[k // 3, 5, 5, k % 3]), int(X.snow_code(2.0 * (k + 1))))
        self.assertEqual(q[3, 5, 5].tolist(), [75, int(X.rate_code(4.0)), 85])
        np.testing.assert_array_equal(X.level_bytes(q)[4], q[1, ..., 1])
        sf.flag[0, 0] = 3
        with self.assertRaises(ValueError):
            X.quantize_step(sf, None)

    def test_level_encoding_preserves_all_scalar_codes(self):
        values = np.linspace(-1, 155, 9 * 50 * 53, dtype=np.float32).reshape(9, 50, 53)
        values[:, 0, :3] = [np.nan, np.inf, -np.inf]
        for cap in (50, 150):
            np.testing.assert_array_equal(X._level_codes(values, cap), X.snow_code(values, cap))

    def test_ocean_zeroing(self):
        land = np.zeros((NY, NX), bool)
        land[500, 500] = True
        oz = X.ocean_zero_mask(land)
        self.assertFalse(oz[499:502, 499:502].any())
        self.assertTrue(oz[497, 500] and oz[500, 502])
        sf, *_ = synthetic()
        sf.cum_in[:] = 5.0
        sf.flag[:] = 85
        q = X.quantize_step(sf, oz)
        self.assertTrue((q[:, oz] == 0).all())
        self.assertTrue((q[:3, 500, 501] > 0).all())

    def test_png_round_trip_chunks_alpha_north(self):
        sf, zlo, zhi, land = synthetic()
        sf.cum_in[:, 0, 7] = 99.0   # marker on the north row (j = 0)
        sf.flag[0, 7] = 255
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "step_006.png"
            q = X.write_step_png(p, sf, None)
            np.testing.assert_array_equal(X.read_step_png(p), q)
            raw = X.read_png(p)
            self.assertEqual(raw.shape, (4004, 1151, 4))
            self.assertTrue((raw[..., 3] == 255).all())
            self.assertEqual(int(raw[0, 7, 0]), int(X.snow_code(99.0)))       # row 0 = north, layer 0
            self.assertEqual(int(raw[3 * NY, 7, 2]), 255)                      # aux layer starts at row 3003
            chunks = png_chunks(p)
            types = [t for t, _ in chunks]
            for bad in ("gAMA", "cHRM", "sRGB", "iCCP"):
                self.assertNotIn(bad, types)
            w, h, depth, ctype = struct.unpack(">IIBB", chunks[0][1][:10])
            self.assertEqual((w, h, depth, ctype), (1151, 4004, 8, 6))
            # deterministic bytes
            p2 = Path(d) / "again.png"
            X.write_step_png(p2, sf, None)
            self.assertEqual(p.read_bytes(), p2.read_bytes())
            # lift: greyscale (colour type 0), 1841 x 1876
            lift = np.zeros((1876, 1841), np.float32)
            lift[0, :5] = [np.nan, 0.0, 3.0, -3.0, 50.0]
            lp = Path(d) / "lift_006.png"
            ql = X.write_lift_png(lp, lift, 20.0)
            ch = png_chunks(lp)
            w, h, depth, ctype = struct.unpack(">IIBB", ch[0][1][:10])
            self.assertEqual((w, h, depth, ctype), (1841, 1876, 8, 0))
            np.testing.assert_array_equal(X.read_lift_png(lp), ql)
            self.assertEqual(ql[0, :5].tolist()[:2], [0, 128])
            # geometry
            gp = Path(d) / "geometry-x.png"
            g = X.geometry_rgba(zlo, zhi, land)
            X.write_geometry_png(gp, g)
            np.testing.assert_array_equal(X.read_geometry_png(gp), g)
            self.assertEqual(struct.unpack(">IIBB", png_chunks(gp)[0][1][:10]), (1151, 1001, 8, 6))
            # ground: aux R = G = 0, B = source
            src = np.full((NY, NX), 64, np.uint8)
            qg = X.quantize_ground(sf.cum_in, src, None)
            self.assertTrue((qg[3, ..., :2] == 0).all() and (qg[3, ..., 2] == 64).all())


class EvalTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sf, cls.zlo, cls.zhi, cls.land = synthetic(1, flag_zero=((350, 350),))
        cls.q = X.quantize_step(cls.sf, None)
        cls.g = X.geometry_rgba(cls.zlo, cls.zhi, cls.land)
        dec = X.snow_decode(X.level_bytes(cls.q))
        cls.err = np.abs(dec - cls.sf.cum_in.astype(np.float64))  # actual quantisation error per node and level

    def _pts(self, n, seed, centres):
        rng = np.random.default_rng(seed)
        i = rng.integers(282, 418, n)
        j = rng.integers(302, 418, n)
        if centres:
            gx, gy = i.astype(float), j.astype(float)
        else:
            gx, gy = i + rng.random(n), j + rng.random(n)
        lon, lat = -78 + 0.02 * gx, 50 - 0.015 * gy
        h = rng.uniform(self.zlo[j, i] - 60, self.zhi[j, i] + 60)
        return lon, lat, h, i, j

    def test_paint_equals_float_within_code_step_at_node_centres(self):
        lon, lat, h, i, j = self._pts(4000, 2, True)
        p, hp = X.eval_paint(lon, lat, h, self.q, self.g)
        f, hf = X.eval_float(lon, lat, h, self.sf, self.zlo, self.zhi)
        np.testing.assert_allclose(hp, hf)
        lv = X.level_bytes(self.q)
        # one code step of the bytes involved (levels k and k+1 of that node)
        t = np.clip((np.maximum(h, 0) - self.zlo[j, i]) / np.maximum(self.zhi[j, i] - self.zlo[j, i], 1), 0, 1) * 8
        k = np.minimum(np.floor(t), 7).astype(int)
        step = np.maximum(X.snow_code_step(lv[k, j, i]), X.snow_code_step(lv[k + 1, j, i]))
        self.assertTrue((np.abs(p - f) <= step + 1e-9).all())
        self.assertGreater(np.abs(p - f).max(), 0)

    def test_paint_equals_float_within_bilinear_bound_between_nodes(self):
        lon, lat, h, *_ = self._pts(6000, 3, False)
        p, _ = X.eval_paint(lon, lat, h, self.q, self.g)
        f, _ = X.eval_float(lon, lat, h, self.sf, self.zlo, self.zhi)
        bound, _ = X.eval_levels(lon, lat, h, self.err, np.full((NY, NX), 1, np.uint8), self.zlo, self.zhi)
        self.assertTrue((np.abs(p - f) <= bound + 1e-9).all())

    def test_clamping_negative_h_outside_and_flag0(self):
        j, i = 360, 330
        lon, lat = -78 + 0.02 * i, 50 - 0.015 * j
        top = X.snow_decode(self.q[2, j, i, 2])
        bottom = X.snow_decode(self.q[0, j, i, 0])
        v, has = X.eval_paint(np.array([lon] * 3), np.array([lat] * 3),
                              np.array([self.zhi[j, i] + 500, self.zlo[j, i] - 500, -50.0]), self.q, self.g)
        self.assertAlmostEqual(float(v[0]), float(top), places=9)
        self.assertAlmostEqual(float(v[1]), float(bottom), places=9)
        if self.zlo[j, i] == 0:
            self.assertAlmostEqual(float(v[2]), float(bottom), places=9)
        self.assertTrue(np.allclose(has, 1.0))
        v, has = X.eval_paint(np.array([-79.0, -60.0, -54.9]), np.array([44.0, 51.0, 40.0]), np.array([100.0] * 3),
                              self.q, self.g)
        self.assertEqual(v.tolist(), [0.0, 0.0, 0.0])
        self.assertEqual(has.tolist(), [0.0, 0.0, 0.0])
        v, has = X.eval_paint(np.array([-78 + 0.02 * 350]), np.array([50 - 0.015 * 350]), np.array([500.0]), self.q, self.g)
        self.assertAlmostEqual(float(has[0]), 0.0, places=9)
        self.assertAlmostEqual(float(v[0]), 0.0, places=9)
        # the far east / south edge nodes are reachable (i0 = nx - 2 rule)
        v, has = X.eval_paint(np.array([-55.0]), np.array([35.0]), np.array([0.0]), self.q, self.g)
        self.assertEqual(float(has[0]), 0.0)

    def test_aux_bilinear(self):
        lon, lat, h, i, j = self._pts(50, 4, True)
        sl, rate = X.eval_aux(lon, lat, self.q)
        np.testing.assert_allclose(sl, X.sl_decode(self.q[3, j, i, 0]), atol=1e-6)
        np.testing.assert_allclose(rate, X.rate_decode(self.q[3, j, i, 1]), atol=1e-9)


class SampleTest(unittest.TestCase):
    def test_points_float_paint_and_run_dir(self):
        sf, zlo, zhi, land = synthetic(5)
        sf2 = StepFields(12, T0, sf.cum_in * 1.5, sf.snowlevel_m, sf.rate_mm_h, sf.flag, None, None, {})
        geom = X.geometry_rgba(zlo, zhi, land)
        pts = [(-78 + 0.02 * 330.4, 50 - 0.015 * 360.7, 900.0), (-71.3, 44.27, 1500.0), (-60.0, 40.0, 0.0)]
        fl = sample.points([sf, sf2], pts, hours=[12, 6], path="float", geometry=(zlo, zhi, land))
        self.assertEqual(fl.hours, [12, 6])
        self.assertEqual(fl.inches.shape, (3, 2))
        lon, lat, z = (np.array(c) for c in zip(*pts))
        want, _ = X.eval_float(lon, lat, z, sf, *X.decode_geometry(geom)[:2])
        np.testing.assert_allclose(fl.inches[:, 1], want)
        pa = sample.points([sf, sf2], pts, path="paint", geometry=geom)
        q = X.quantize_step(sf, X.ocean_zero_mask(land))
        want, _ = X.eval_paint(lon, lat, z, q, geom)
        np.testing.assert_allclose(pa.inches[:, 0], want)
        self.assertTrue((np.abs(pa.inches - fl.inches[:, ::-1]) <= np.maximum(0.5, 0.1 * fl.inches[:, ::-1])).all())
        with self.assertRaises(KeyError):
            sample.points([sf], pts, hours=[3], geometry=geom)
        with tempfile.TemporaryDirectory() as d:
            run = Path(d) / "runs" / "2026012412-00000000"
            (Path(d) / "static").mkdir(parents=True)
            run.mkdir(parents=True)
            X.write_geometry_png(Path(d) / "static" / "geometry-abc.png", geom)
            X.write_step_png(run / "step_006.png", sf, X.ocean_zero_mask(land))
            X.write_step_png(run / "step_012.png", sf2, X.ocean_zero_mask(land))
            (run / "index.json").write_text(json.dumps({
                "version": 1, "levels": {"geometry": "../../static/geometry-abc.png", "dem_hash": "abc"},
                "steps": [{"h": 6, "file": "step_006.png"}, {"h": 12, "file": "step_012.png"}]}))
            rd = sample.points(run, pts, path="paint")
            np.testing.assert_allclose(rd.inches, pa.inches)
            np.testing.assert_allclose(rd.snowlevel_m, pa.snowlevel_m)
            with self.assertRaises(ValueError):
                sample.points(run, pts, path="float")


class GoldenTest(unittest.TestCase):
    def test_golden_regenerates_bit_identically(self):
        doc = fixture.golden()
        text = json.dumps(doc, indent=None, separators=(",", ":")) + "\n"
        self.assertEqual(text, fixture.GOLDEN_PATH.read_text())

    def test_golden_shape_and_full_grid_agreement(self):
        d = json.loads(fixture.GOLDEN_PATH.read_text())
        self.assertEqual(d["version"], 1)
        self.assertEqual(d["code"], {"maxIn": 150, "snowLevelStepM": 20, "rateMaxMmH": 25})
        c = d["crop"]
        self.assertEqual((c["nx"], c["ny"]), (4, 4))
        self.assertEqual(len(d["geometry_rgba"]), 16)
        self.assertEqual([len(L) for L in d["stepA_rgba"]], [16] * 4)
        self.assertGreaterEqual(len(d["samples"]), 60)
        self.assertEqual({s["mixT"] for s in d["samples"]}, {0.0, 0.25, 1.0})
        self.assertTrue(any(s["has"] < 1 for s in d["samples"]))
        i0, j0 = c["i0"], c["j0"]
        gx, gy = NODES.to_index(*fixture.MT_WASHINGTON)
        self.assertTrue(i0 < gx < i0 + 3 and j0 < gy < j0 + 3)
        # embed the crop into full-size arrays and evaluate with the production functions
        geom = np.zeros((NY, NX, 4), np.uint8)
        geom[..., 3] = 255
        qa = np.zeros((4, NY, NX, 3), np.uint8)
        qb = np.zeros((4, NY, NX, 3), np.uint8)
        for n in range(16):
            jj, ii = j0 + n // 4, i0 + n % 4
            geom[jj, ii] = d["geometry_rgba"][n]
            for L in range(4):
                qa[L, jj, ii] = d["stepA_rgba"][L][n][:3]
                qb[L, jj, ii] = d["stepB_rgba"][L][n][:3]
                self.assertEqual(d["stepA_rgba"][L][n][3], 255)
        s = d["samples"]
        lon = np.array([x["lon"] for x in s])
        lat = np.array([x["lat"] for x in s])
        h = np.array([x["h"] for x in s])
        m = np.array([x["mixT"] for x in s])
        va, ha = X.eval_paint(lon, lat, h, qa, geom)
        vb, hb = X.eval_paint(lon, lat, h, qb, geom)
        sla, ra = X.eval_aux(lon, lat, qa)
        slb, rb = X.eval_aux(lon, lat, qb)
        np.testing.assert_allclose(X.blend(va, vb, m), [x["paint_in"] for x in s], atol=1e-9)
        np.testing.assert_allclose(X.blend(ha, hb, m), [x["has"] for x in s], atol=1e-12)
        np.testing.assert_allclose(X.blend(sla, slb, m), [x["snowlevel_m"] for x in s], atol=1e-9)
        np.testing.assert_allclose(X.blend(ra, rb, m), [x["rate_mm_h"] for x in s], atol=1e-9)
        self.assertLess(fixture.GOLDEN_PATH.stat().st_size, 200_000)


class ClientFixtureTest(unittest.TestCase):
    def test_client_fixture_from_replay(self):
        sf, zlo, zhi, land = synthetic(7)
        geom = X.geometry_rgba(zlo, zhi, land)
        with tempfile.TemporaryDirectory() as d:
            root = Path(d) / "cache" / "snow"
            rep = root / "replay" / "E09"
            rep.mkdir(parents=True)
            (root / "static").mkdir()
            X.write_geometry_png(root / "static" / "geometry-feed.png", geom)
            steps = []
            for h in (0, 6, 12):
                X.write_step_png(rep / f"step_{h:03d}.png", sf, None)
                X.write_lift_png(rep / f"lift_{h:03d}.png", np.zeros((1876, 1841), np.float32))
                steps.append({"h": h, "valid_time": "2026-01-24T12:00:00Z", "file": f"step_{h:03d}.png",
                              "lift": f"lift_{h:03d}.png", "max_in": 1.0})
            X.write_layers_png(rep / "ground.png", X.quantize_ground(sf.cum_in, np.full((NY, NX), 64, np.uint8), None))
            pts = {"version": 1, "run": "x", "origin": "2026-01-24T12:00:00Z", "hours": [0, 6, 12], "scale": 0.1,
                   "windows": {}, "points": {"a": {"z": [1, 2, 3], "cum": [[0, 1, 2], [0, 3, 4], [0, 5, 6]], "sl": [1, 2, 3],
                                                   "pct": {}, "flag": 85}}}
            (rep / "points.json").write_text(json.dumps(pts))
            idx = {"version": 1, "steps": steps, "points": "points.json",
                   "levels": {"kind": "per-node", "n": 9, "geometry": "../../static/geometry-feed.png", "dem_hash": "feed",
                              "zUnitM": 10},
                   "ground": {"valid_time": "2026-01-24T09:00:00Z", "file": "ground.png", "sources": ["SNODAS"]}}
            (rep / "index.json").write_text(json.dumps(idx))
            out = fixture.client_fixture(rep, Path(d) / "snow-fixture", [0, 12])
            got = json.loads((out / "index.json").read_text())
            self.assertEqual([s["h"] for s in got["steps"]], [0, 12])
            self.assertEqual(got["levels"]["geometry"], "static/geometry-feed.png")
            for f in ("step_000.png", "step_012.png", "lift_012.png", "ground.png", "static/geometry-feed.png"):
                self.assertTrue((out / f).exists(), f)
            self.assertFalse((out / "step_006.png").exists())
            p = json.loads((out / "points.json").read_text())
            self.assertEqual(p["hours"], [0, 12])
            self.assertEqual(p["points"]["a"]["cum"], [[0, 2], [0, 4], [0, 6]])
            self.assertEqual(p["points"]["a"]["sl"], [1, 3])
            rd = sample.points(out, [(-78 + 0.02 * 330, 50 - 0.015 * 360, 500.0)], path="paint")
            self.assertEqual(rd.hours, [0, 12])


class ReviewRegressionTest(unittest.TestCase):
    """B1 adversarial review (2026-10-02): one test per fixed defect."""

    def test_nan_height_gives_nan_without_index_cast(self):
        sf, zlo, zhi, land = synthetic(11)
        q = X.quantize_step(sf, None)
        g = X.geometry_rgba(zlo, zhi, land)
        lon = np.array([-78 + 0.02 * 330.3] * 3)
        lat = np.array([50 - 0.015 * 360.6] * 3)
        h = np.array([np.nan, np.inf, 500.0])
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("error")  # the old code cast NaN to int64 (RuntimeWarning; IndexError on x86)
            v, has = X.eval_paint(lon, lat, h, q, g)
            vf, hf = X.eval_float(lon, lat, h, sf, *X.decode_geometry(g)[:2])
        self.assertTrue(np.isnan(v[0]) and np.isnan(vf[0]))
        self.assertAlmostEqual(float(has[0]), float(has[2]))
        top, _ = X.eval_paint(lon[:1], lat[:1], np.array([1e6]), q, g)
        self.assertEqual(float(v[1]), float(top[0]))      # +inf clamps to the top level
        self.assertTrue(np.isfinite(v[2]))

    def test_nan_levels_at_flag0_node_do_not_leak(self):
        sf, zlo, zhi, land = synthetic(12)
        j, i = 360, 330
        sf.cum_in[:, j, i] = np.nan
        sf.flag[j, i] = 0
        lon = np.array([-78 + 0.02 * (i + 0.3)])
        lat = np.array([50 - 0.015 * (j + 0.4)])
        v, has = X.eval_float(lon, lat, np.array([600.0]), sf, zlo, zhi)
        self.assertTrue(np.isfinite(v[0]))
        self.assertAlmostEqual(float(has[0]), 1 - 0.7 * 0.6, places=12)
        sf.flag[j, i] = 170   # a flagged node with NaN levels still shows NaN (a real error stays visible)
        v, _ = X.eval_float(lon, lat, np.array([600.0]), sf, zlo, zhi)
        self.assertTrue(np.isnan(v[0]))

    def test_default_quantize_applies_production_ocean_mask(self):
        from nesurf.snow import dem
        try:
            st = dem.load_statics()
        except FileNotFoundError as e:
            self.skipTest(str(e))
        cum = np.full((LEVELS, NY, NX), 3.0, np.float32)
        sf = StepFields(0, T0, cum, np.full((NY, NX), 800.0, np.float32), np.full((NY, NX), 1.0, np.float32),
                        np.full((NY, NX), 85, np.uint8), None, None, {})
        q = X.quantize_step(sf)                      # C12 as written: quantize_step(sf)
        np.testing.assert_array_equal(q, X.quantize_step(sf, st.ocean_zero_N))
        self.assertTrue(st.ocean_zero_N.any())
        self.assertTrue((q[:, st.ocean_zero_N] == 0).all())
        self.assertTrue((q[:, ~st.ocean_zero_N] > 0).all())
        np.testing.assert_array_equal(X.quantize_ground(cum, np.full((NY, NX), 64, np.uint8))[:, st.ocean_zero_N], 0)
        with self.assertRaises(ValueError):
            X.quantize_step(sf, np.zeros((10, 10), bool))
        with self.assertRaises(ValueError):
            X.quantize_step(sf, "land")

    def test_sample_paint_default_mask_follows_geometry_and_run_code(self):
        sf, zlo, zhi, land = synthetic(13)
        sf.cum_in[:] = np.maximum(sf.cum_in, 0.5)
        sf.flag[:] = 85
        geom = X.geometry_rgba(zlo, zhi, land)
        oz = X.ocean_zero_mask(land)
        far = (-60.0, 40.0, 0.0)                     # ocean-only node of the synthetic geometry
        pa = sample.points(sf, [far], path="paint", geometry=geom)
        self.assertEqual(float(pa.has[0, 0]), 0.0)   # zeroed like the stored bytes
        want = X.eval_paint(np.array([far[0]]), np.array([far[1]]), np.array([0.0]), X.quantize_step(sf, oz), geom)
        self.assertEqual(float(pa.inches[0, 0]), float(want[0][0]))
        # points outside the grid or with NaN lon/lat get flag 0, not the edge node's flag
        out = sample.points(sf, [(-80.0, 44.0, 0.0), (np.nan, 44.0, 0.0)], path="float", geometry=geom)
        self.assertEqual(out.flag[:, 0].tolist(), [0, 0])
        # a run folder is decoded with its own index.json `code`
        with tempfile.TemporaryDirectory() as d:
            run = Path(d) / "runs" / "r"
            run.mkdir(parents=True)
            X.write_geometry_png(Path(d) / "geometry-abc.png", geom)
            X.write_step_png(run / "step_000.png", sf, oz)
            idx = {"version": 1, "levels": {"geometry": "../../geometry-abc.png", "dem_hash": "abc"},
                   "code": {"maxIn": 150, "snowLevelStepM": 20, "rateMaxMmH": 25}, "steps": [{"h": 0, "file": "step_000.png"}]}
            (run / "index.json").write_text(json.dumps(idx))
            pt = [(-78 + 0.02 * 330.4, 50 - 0.015 * 360.7, 900.0)]
            a = sample.points(run, pt, path="paint")
            idx["code"] = {"maxIn": 300, "snowLevelStepM": 40, "rateMaxMmH": 50}
            (run / "index.json").write_text(json.dumps(idx))
            b = sample.points(run, pt, path="paint")
            np.testing.assert_allclose(b.inches, 2 * a.inches)
            np.testing.assert_allclose(b.snowlevel_m, 2 * a.snowlevel_m)
            np.testing.assert_allclose(b.rate_mm_h, 2 * a.rate_mm_h)


if __name__ == "__main__":
    unittest.main()
