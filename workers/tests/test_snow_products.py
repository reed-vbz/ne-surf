"""B4 products: `points.json` (CONTRACTS C6) and `past/<id>.json` (C7) built by `products.py` on the shipped code path
(`compose.compose_run` -> `encode.quantize_step` -> `sample`), plus the C4/C6 time rules B4 relies on (DESIGN O9, 6.1 B4 tests).

Synthetic full-size bundles from the B3 compose tests (no network, no DEM cache)."""
import json
import math
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import numpy as np

from nesurf.snow import bundle as B
from nesurf.snow import compose, encode, products, publish

try:                                    # `python -m unittest discover -s tests` puts tests/ itself on sys.path
    import test_snow_compose as TC      # noqa: E402
except ImportError:                     # `python -m unittest tests.test_snow_products`
    from tests import test_snow_compose as TC   # noqa: E402

CYCLE = TC.CYCLE


class _Steps:
    """Bundle stand-in with the real internal step plan (1 h to f048, 3 h to f192, 6 h to f264) and optional NBM pct valid times."""

    def __init__(self, cycle=CYCLE, pct_valid=None):
        class S:
            def __init__(self, t0, t1):
                self.t0, self.t1 = t0, t1
        self.run = B.RunId("blendv5.0", cycle, cycle, "none", None)
        prev = 0
        self.steps = []
        for e in B.internal_step_ends(264):
            self.steps.append(S(cycle + timedelta(hours=prev), cycle + timedelta(hours=e)))
            prev = e
        self.meta = {}
        self.pct = {k: {"valid": v} for k, v in (pct_valid or {}).items()}

    def boundaries(self):
        return {self.steps[0].t0} | {s.t1 for s in self.steps}


class TimeRulesTest(unittest.TestCase):
    def test_windows_are_exactly_24_and_72_h_and_start_at_or_after_origin(self):
        for cyc_h in (0, 6, 12, 18):
            cyc = CYCLE.replace(hour=cyc_h)
            for off in range(0, 7):                      # live origins: the first whole hour after the build start
                origin = cyc + timedelta(hours=off)
                for pv in (None, "nbm"):
                    pct = None
                    if pv:                               # NBM qpf72 is valid at 00/12Z only, qpf24 every 6 h [V B2/B3 review]
                        e24 = next(cyc + timedelta(hours=h) for h in range(0, 300, 6)
                                   if cyc + timedelta(hours=h - 24) >= origin)
                        e72 = next(cyc + timedelta(hours=h) for h in range(0, 300, 6)
                                   if cyc + timedelta(hours=h - 72) >= origin and (cyc + timedelta(hours=h)).hour in (0, 12))
                        pct = {"qpf24": e24, "qpf72": e72}
                    b = _Steps(cyc, pct)
                    pw = compose.pct_windows(b, origin)
                    self.assertEqual(set(pw), {"24h", "72h"}, (cyc, off, pv))
                    for key, span in (("24h", 24), ("72h", 72)):
                        start, end = pw[key]
                        self.assertEqual(end - start, timedelta(hours=span))
                        self.assertGreaterEqual(start, origin)
                        self.assertIn(end, b.boundaries())
                        self.assertLess(start - origin, timedelta(hours=24 if pv is None else 30))

    def test_every_output_hour_is_an_internal_step_boundary(self):
        for cyc_h in (0, 6, 12, 18):
            cyc = CYCLE.replace(hour=cyc_h)
            b = _Steps(cyc)
            bset = b.boundaries()
            for off in range(0, 7):
                origin = cyc + timedelta(hours=off)
                hours = compose.default_out_hours(b, origin)
                self.assertEqual(hours[0], 0)
                self.assertTrue(all(y > x for x, y in zip(hours, hours[1:])))
                for h in hours:
                    self.assertIn(origin + timedelta(hours=h), bset, (cyc_h, off, h))
                self.assertEqual(hours[:37], list(range(37)))            # hourly to origin + 36 h
                lead = lambda h: h + off                                  # noqa: E731
                self.assertTrue(all(lead(h) % 3 == 0 for h in hours if 36 < h <= 48))
                self.assertTrue(all(lead(h) % 6 == 0 for h in hours if h > 51))
                self.assertEqual(origin + timedelta(hours=hours[-1]), b.steps[-1].t1)
                self.assertLessEqual(len(hours), 80)


def mountain(mid, summit, mid_pt, base, kind="peak", page=True, tz="America/New_York"):
    return {"id": mid, "name": mid, "kind": kind, "region": "Other", "lon": summit[0], "lat": summit[1],
            "summit": list(summit), "mid": list(mid_pt), "base": list(base),
            "summit_m": summit[2], "mid_m": mid_pt[2], "base_m": base[2], "curated": False, "page": page, "minZoom": 9,
            "prominence_m": None, "tz": tz, "source": "test"}


HX, HY = TC.HILL
MOUNTAINS = [
    mountain("hill-nh", (HX, HY, 1500), (HX + 0.06, HY, 900), (HX + 0.12, HY, 200)),
    mountain("ridge-vt", (TC.RIDGE[0], TC.RIDGE[1], 1100), (TC.RIDGE[0] + 0.05, TC.RIDGE[1], 700),
             (TC.RIDGE[0] + 0.1, TC.RIDGE[1], 300), kind="ski"),
    mountain("flat-ny", (-74.5, 43.0, 30), (-74.49, 43.0, 20), (-74.48, 43.0, 0), page=False),
    mountain("dry-pa", (-77.0, 41.0, 600), (-77.0, 40.98, 400), (-77.0, 40.96, 200)),          # outside the wet box
    mountain("outside-nl", (-58.0, 47.0, 500), (-58.0, 46.98, 300), (-58.0, 46.96, 100), tz="America/St_Johns"),  # fill only
]


class PointsTest(unittest.TestCase):
    """compose (phys0: phase + SLR at height, no LT) over 72 h -> PointsBuilder -> C6 document."""

    @classmethod
    def setUpClass(cls):
        cls.st = TC.make_statics()
        cls.pw = {"24h": (CYCLE, CYCLE + timedelta(hours=24)), "72h": (CYCLE, CYCLE + timedelta(hours=72))}
        cls.b = TC.make_bundle(dts=(1, 1, 1, 3) + (6,) * 11 + (6,), pct={"windows": cls.pw, "values": (5.0, 10.0, 20.0)})
        cls.cfg = TC.PHYS0
        pb = products.PointsBuilder(MOUNTAINS, cls.st)
        cls.float_in, cls.paint_in, cls.hours, cls.window_steps = [], [], [], []
        for sf in compose.compose_run(cls.b, cls.st, cls.cfg, pct_windows=cls.pw, lift=False):
            q = encode.quantize_step(sf, cls.st.ocean_zero_N)
            pb.add_step(sf, q)
            pb.add_percentiles(cls.b, sf, cls.st, cls.cfg)
            v, _ = encode.eval_float(pb.pts[:, 0], pb.pts[:, 1], pb.pts[:, 2], sf, pb.zlo, pb.zhi)
            pv, _, _, _, _ = products.smp.sample_bytes(q, pb.pts, pb.rgba)
            cls.float_in.append(np.where(np.isfinite(v), v, 0.0))
            cls.paint_in.append(np.asarray(pv))
            cls.hours.append(int(sf.h))
            if sf.window_sums:
                cls.window_steps.append((int(sf.h), sorted(sf.window_sums)))
        cls.pb = pb
        cls.doc = pb.document("2026012412-0123abcd", CYCLE)

    def test_document_shape_and_validator(self):
        d = self.doc
        self.assertEqual((d["version"], d["scale"], d["origin"]), (1, 0.01, "2026-01-24T12:00:00Z"))
        self.assertEqual(d["hours"], self.hours)
        self.assertEqual(set(d["points"]), {m["id"] for m in MOUNTAINS})
        for key, span in (("24h", 24), ("72h", 72)):
            a, b = (B.parse_iso(d["windows"][key][k]) for k in ("start", "end"))
            self.assertEqual(b - a, timedelta(hours=span))
            self.assertGreaterEqual(a, CYCLE)
        self.assertEqual(self.window_steps, [(24, ["24h"]), (72, ["72h"])])
        errs = []
        tmp = Path(tempfile.mkdtemp(prefix="snow-products-test-"))
        self.addCleanup(shutil.rmtree, tmp, True)
        publish.write_json_atomic(tmp / "points.json", d)
        idx = {"run": d["run"], "origin": d["origin"]}
        publish._check_points(tmp, idx, self.hours, errs, [m["id"] for m in MOUNTAINS])
        self.assertEqual(errs, [])

    def test_cum_is_the_float_path_in_hundredths(self):
        for s, h in enumerate(self.hours):
            for n, (mid, e, *_rest) in enumerate(self.pb.cat):
                want = int(np.rint(max(self.float_in[s][n], 0.0) / 0.01))
                got = self.doc["points"][mid]["cum"][e][s]
                self.assertLessEqual(abs(got - want), 1, (mid, e, h))     # only the monotone guard may lift by one hundredth
        mw = self.doc["points"]["hill-nh"]["cum"]
        self.assertGreater(mw[0][-1], 0)
        self.assertEqual(self.doc["points"]["dry-pa"]["cum"], [[0] * len(self.hours)] * 3)

    def test_float_path_within_paint_tolerance(self):
        """C3: every points.json value within max(0.5 in, 10%) of the paint path at that point."""
        for s in range(len(self.hours)):
            for n, (mid, e, *_rest) in enumerate(self.pb.cat):
                v = self.doc["points"][mid]["cum"][e][s] * self.doc["scale"]
                p = float(self.paint_in[s][n])
                self.assertLessEqual(abs(v - p), max(0.5, 0.1 * max(v, p)) + 0.005, (mid, e, self.hours[s], v, p))
        self.assertEqual(self.pb.stats["paint_violations"], 0)
        self.assertGreater(self.pb.stats["paint_checked"], 0)

    def test_elevations_and_cumulative_order(self):
        for mid, v in self.doc["points"].items():
            self.assertGreaterEqual(v["z"][0], v["z"][1])
            self.assertGreaterEqual(v["z"][1], v["z"][2])
            for row in v["cum"]:
                self.assertTrue(all(b >= a >= 0 for a, b in zip(row, row[1:])), mid)
        hill = self.doc["points"]["hill-nh"]
        self.assertGreaterEqual(hill["cum"][0][-1], hill["cum"][2][-1])     # snow ratio x P(snow) grows with height here

    def test_percentiles_ordered_and_from_window_percentiles(self):
        ref = compose.window_percentiles  # the only percentile code (C12): recompute one point independently of the builder
        for mid, v in self.doc["points"].items():
            for key in ("24h", "72h"):
                for trip in v["pct"][key]:
                    self.assertTrue(all(isinstance(x, int) and x >= 0 for x in trip))
                    self.assertLessEqual(trip[0], trip[1])
                    self.assertLessEqual(trip[1], trip[2])
        self.assertTrue(callable(ref))
        p = self.doc["points"]["flat-ny"]["pct"]["24h"][0]
        self.assertGreater(p[2], p[0])                                         # NBM spread 5/10/20 mm carried through
        out = self.doc["points"]["outside-nl"]["pct"]
        for key in ("24h", "72h"):                                             # outside the NBM pct grids: deterministic total
            for e, trip in enumerate(out[key]):
                self.assertEqual(trip[0], trip[2])
        self.assertEqual(self.pb.stats["pct_fallback"]["24h"]["points"], 3)
        self.assertEqual(self.doc["points"]["outside-nl"]["pctMask"], {"24h": 0, "72h": 0})
        self.assertEqual(self.doc["points"]["flat-ny"]["pctMask"], {"24h": 7, "72h": 7})
        self.assertEqual(self.doc["windows"]["24h"]["source"]["product"], "qpf24")

    def test_percentiles_match_window_percentiles(self):
        """Builder values equal compose.window_percentiles at the same points (tenths, after widening)."""
        pw = {"24h": self.pw["24h"]}
        sfs = list(compose.compose_run(self.b, self.st, self.cfg, out_hours=[24], pct_windows=pw, lift=False))
        sf = sfs[-1]
        pts = [("hill", HX, HY, 1500.0), ("flat", -74.5, 43.0, 30.0)]
        res = compose.window_percentiles(self.b, sf, self.st, self.cfg, pts)
        self.assertEqual(self.doc["points"]["hill-nh"]["pct"]["24h"][0], [int(np.rint(x / 0.01)) for x in res["hill"]["24h"]])
        self.assertEqual(self.doc["points"]["flat-ny"]["pct"]["24h"][0], [int(np.rint(x / 0.01)) for x in res["flat"]["24h"]])

    def test_snow_level_and_flag(self):
        v = self.doc["points"]["hill-nh"]
        self.assertEqual(len(v["sl"]), len(self.hours))
        self.assertTrue(all(isinstance(x, int) and x >= -1 for x in v["sl"]))
        self.assertIn(40, v["sl"])                                             # synthetic NBM snow level 400 m -> 40 dam
        self.assertEqual(self.doc["points"]["dry-pa"]["sl"], [-1] * len(self.hours))   # no precipitation -> -1
        self.assertEqual(v["flag"], 85)                                        # phys0 = NBM, no LT
        self.assertEqual(self.doc["points"]["outside-nl"]["flag"], 255)        # fill outside NBM

    def test_builder_guards(self):
        with self.assertRaises(ValueError):
            products.PointsBuilder(MOUNTAINS + MOUNTAINS[:1], self.st)
        pb = products.PointsBuilder(MOUNTAINS[:1], self.st)
        with self.assertRaises(ValueError):
            pb.document("2026012412-0123abcd", CYCLE)                         # no window sums yet


class PastTest(unittest.TestCase):
    def test_history_refresh_does_not_rebuild_forecast_or_replace_a_current_day(self):
        from nesurf.snow import run
        args = ["--past-only", "--root", str(self.tmp / "candidate"), "--served", str(self.tmp)]
        with mock.patch.object(run, "build") as forecast, \
                mock.patch.object(products, "past_is_current", side_effect=[True, False]) as current, \
                mock.patch.object(products, "write_past", return_value={"files": 10}) as write:
            self.assertEqual(run.main(args), 0)
            self.assertEqual(current.call_args.args[0], self.tmp)
            write.assert_not_called()
            self.assertEqual(run.main(args), 0)
            self.assertEqual(write.call_count, 1)
            self.assertEqual(write.call_args.args[1], self.tmp / "candidate")
            forecast.assert_not_called()

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="snow-past-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.ms = [MOUNTAINS[0], MOUNTAINS[1], MOUNTAINS[2], MOUNTAINS[4]]   # flat-ny is not a page

    def _fake_past(self, points, end_day=None, days=7):
        end = end_day.replace(hour=0, minute=0, second=0, microsecond=0)
        ds = [f"{end - timedelta(days=k):%Y-%m-%d}" for k in range(days - 1, -1, -1)]
        vals = []
        for lon, lat in points:
            canada = lon > -60
            vals.append([None if canada else round(0.5 * k, 1) for k in range(days)])
        return {"days": ds, "values": vals}

    def _fake_depth(self, day, pts, log=print):
        out = [None if lon > -60 else 2.0 for lon, _lat in pts]
        src = [None if lon > -60 else "SNODAS" for lon, _lat in pts]
        return out, src

    def test_analysis_cycle_starts_at_noon_utc(self):
        folder = self.tmp / "past"
        folder.mkdir()
        (folder / "hill-nh.json").write_text(json.dumps({"generated_at": "2026-01-28T23:00:00Z"}))
        noon = datetime(2026, 1, 29, 12, tzinfo=timezone.utc)
        self.assertTrue(products.past_is_current(self.tmp, self.ms, now=noon - timedelta(minutes=1)))
        self.assertFalse(products.past_is_current(self.tmp, self.ms, now=noon))

    def test_past_documents(self):
        end = datetime(2026, 1, 28, 15, tzinfo=timezone.utc)
        with mock.patch("nesurf.snow.snowpack.past", self._fake_past), mock.patch.object(products, "_depth_at", self._fake_depth):
            docs = products.past_documents(self.ms, end_day=end)
            info = products.write_past(self.ms, self.tmp, end_day=end)
        self.assertEqual(set(docs), {"hill-nh", "ridge-vt", "outside-nl"})
        self.assertEqual(info["files"], 3)
        d = json.loads((self.tmp / "past" / "hill-nh.json").read_text())
        self.assertEqual((d["version"], d["id"], d["tz"]), (1, "hill-nh", "America/New_York"))
        self.assertEqual(len(d["days"]), 7)
        self.assertEqual([r["date"] for r in d["days"]], [f"2026-01-{x}" for x in range(22, 29)])   # oldest first
        r = d["days"][-1]
        self.assertEqual(r["window"], "24 h ending 2026-01-28T12:00Z")
        self.assertEqual((r["new_in"], r["new_source"]), ([3.0, 3.0, 3.0], "NOHRSC sfav2"))
        self.assertEqual((r["depth_in"], r["depth_source"]), ([2.0, 2.0, 2.0], "SNODAS"))
        c = docs["outside-nl"]["days"][0]
        self.assertEqual((c["new_in"], c["new_source"], c["depth_in"], c["depth_source"]), (None, None, None, None))
        history = json.loads((self.tmp / "recent.json").read_text())
        self.assertEqual(history["dates"], [r["date"] for r in d["days"]])
        self.assertEqual(history["summit_in"]["hill-nh"], [r["new_in"][0] for r in d["days"]])
        self.assertNotIn("outside-nl", history["summit_in"])
        self.assertTrue(products.past_is_current(self.tmp, self.ms))
        self.assertFalse(products.past_is_current(self.tmp, self.ms, now=datetime.now(timezone.utc) + timedelta(days=1)))


if __name__ == "__main__":
    unittest.main()
