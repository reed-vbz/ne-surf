"""Live-data integrity of the newest published snow run (DESIGN 3.7, 6.1 B4): skipped when no run is published.

Checks on `public/cache/snow/` as the client sees it: the manifest points at a run that passes `publish.validate_run` with the
catalogue's ids; feather-band seam ratio (median fill / NBM QPF in the 75 km band, status.json) within 0.5-2; where any node has
snow, the snow level of the snowing nodes is in metres (median < 6000 m and not pinned at the 5100 m code clamp); the lift and
the source flags agree (C2: L = 0 "not estimated" never under a 170 node majority; nbm_raw has no 170 and no lift gate); the
method in index.json is what `method.json` (or its absence: nbm_raw) says production serves. Replays under `replay/` validate too.
"""
import json
import unittest
from pathlib import Path

import numpy as np

from nesurf.snow import config, encode, publish
from nesurf.snow.grid import LEVELS, NODES, SOLVE

APP = Path(__file__).resolve().parents[2]
ROOT = APP / "public" / "cache" / "snow"
CATALOGUE = APP / "public" / "data" / "mountains.json"
RUN = publish.served_run(ROOT)


def _index(d: Path) -> dict:
    return json.loads((d / "index.json").read_text())


@unittest.skipIf(RUN is None, "no published snow run (public/cache/snow/manifest.json)")
class NewestRunTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.idx = _index(RUN)
        cls.status = json.loads((ROOT / "status.json").read_text()) if (ROOT / "status.json").is_file() else {}
        cls.geom = encode.read_geometry_png((RUN / cls.idx["levels"]["geometry"]).resolve())
        cls.zlo, cls.zhi, cls.land = encode.decode_geometry(cls.geom)

    def test_manifest_and_validation(self):
        man = publish.read_manifest(ROOT)
        self.assertEqual(man["index"], f"runs/{self.idx['run']}/index.json")
        self.assertEqual(man["nbm_cycle"], self.idx["inputs"]["nbm"]["cycle"])
        ids = [m["id"] for m in json.loads(CATALOGUE.read_text())["mountains"]] if CATALOGUE.is_file() else None
        sizes = publish.validate_run(RUN, expect_ids=ids)
        self.assertEqual(sizes["n_steps"], len(self.idx["steps"]))
        self.assertLessEqual(len(list((ROOT / "runs").iterdir())), publish.KEEP_RUNS)

    def test_status(self):
        st = self.status
        self.assertEqual(st.get("version"), 1)
        self.assertIn(st.get("state"), ("ok", "building", "error"))
        if st.get("run") == self.idx["run"]:
            for k in ("total", "encode", "points"):
                self.assertIn(k, st["timings"])
            for k in ("steps_mb", "lifts_mb", "points_mb", "run_mb"):
                self.assertIn(k, st["sizes"])
            self.assertLess(st.get("peak_rss_mb", 0), 2000.0)            # DESIGN O12 budget per process

    def test_seam_ratio(self):
        r = self.status.get("seam_ratio_median") if self.status.get("run") == self.idx["run"] else None
        if r is None:
            self.skipTest("no seam ratio (no precipitation in the feather band)")
        self.assertGreaterEqual(r, 0.5)
        self.assertLessEqual(r, 2.0)

    def test_snow_level_in_metres_where_it_snows(self):
        prev = None
        checked = 0
        for s in self.idx["steps"]:
            q = encode.rgba_to_layers(encode.read_png(RUN / s["file"]))
            lev = encode.level_bytes(q)
            if prev is not None:
                snowed = (lev[LEVELS - 1] > prev[LEVELS - 1]) & (q[3, ..., 1] > 0)
                if snowed.sum() >= 50:
                    sl = encode.sl_decode(q[3, ..., 0][snowed])
                    self.assertLess(float(np.median(sl)), 6000.0, s["h"])
                    self.assertLess(float((q[3, ..., 0][snowed] == 255).mean()), 0.5, s["h"])
                    checked += 1
            prev = lev
        if not checked:
            self.skipTest("no step with snow on 50+ nodes")

    def test_lift_and_flags_consistent(self):
        mode = self.idx["method"]["id"].split("-")[0]
        lift = self.idx.get("lift")
        if lift is None:
            self.assertTrue(all("lift" not in s for s in self.idx["steps"]))
        else:
            self.assertTrue(all(s.get("lift") for s in self.idx["steps"]))
        m = config.load_method()
        if not m.passed:
            self.assertFalse(bool(lift and lift["shown"]))                   # no passed lift gate -> switch hidden
        for s in self.idx["steps"][:: max(1, len(self.idx["steps"]) // 12)]:
            q = encode.rgba_to_layers(encode.read_png(RUN / s["file"]))
            flag = q[3, ..., 2]
            self.assertTrue(np.isin(flag, encode.STEP_FLAGS).all())
            if not mode.startswith("lt_"):
                self.assertFalse((flag == 170).any(), s["h"])                # 170 = NBM + LT only
            if lift is not None and mode.startswith("lt_"):
                L = encode.read_lift_png(RUN / s["lift"])
                off = (L == 0).astype(np.float32)
                # majority of a node's E pixels "not estimated" -> that node is 85 (C2)
                from nesurf.snow.grid import area_mean_e_to_n
                frac = area_mean_e_to_n(off)
                self.assertFalse(((frac > 0.5) & (flag == 170)).any(), s["h"])

    def test_method_matches_method_json(self):
        m = config.load_method()
        meth = self.idx["method"]
        if meth.get("unscored"):
            self.assertNotIn("backtest", meth)
            return
        if m.passed:
            self.assertEqual(meth["config_sha256"], config.config_sha256(m.served_cfg(self.idx["inputs"]["nbm"]["version"])))
            self.assertEqual(meth["id"], m.id_for(self.idx["inputs"]["nbm"]["version"]))
        else:
            self.assertEqual(meth["id"], "nbm_raw")
            self.assertEqual(meth["config_sha256"], config.config_sha256(config.SnowConfig(mode="nbm_raw")))
            self.assertTrue(self.idx["source"].startswith("NOAA NBM"))


@unittest.skipUnless((ROOT / "replay").is_dir() and any((ROOT / "replay").iterdir()), "no replay published")
class ReplayTest(unittest.TestCase):
    def test_replays_validate_and_stay_out_of_the_manifest(self):
        man = publish.read_manifest(ROOT) or {}
        for d in sorted((ROOT / "replay").iterdir()):
            if not d.is_dir():
                continue
            sizes = publish.validate_run(d, replay=True)
            self.assertGreater(sizes["n_steps"], 0)
            rp = json.loads((d / "replay.json").read_text())
            self.assertEqual(rp["event"], d.name)
            self.assertEqual(rp["now"], _index(d)["origin"])
            self.assertNotIn("replay/", str(man.get("index", "")))


if __name__ == "__main__":
    unittest.main()
