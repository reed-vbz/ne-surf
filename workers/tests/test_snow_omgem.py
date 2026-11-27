"""Canada fill gate (nesurf.snow.omgem): lead mapping, fill-side snow, gate rule, outputs. No network."""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from nesurf.snow import backtest as bt
from nesurf.snow import omgem as om

UTC = timezone.utc


def fake_obj(t0: datetime, hours: int, models=("gem_hrdps_continental", "ecmwf_ifs025", "gfs_global"), days=5,
             hrdps_days=2) -> dict:
    """One Open-Meteo location object: precipitation_previous_day<d>_<model> = (d + 1) * scale, scale 1 / 10 / 100 by model;
    HRDPS null from day 2 (as in the real probe)."""
    t = [(t0 + timedelta(hours=k)).strftime("%Y-%m-%dT%H:%M") for k in range(hours)]
    h = {"time": t}
    for j, m in enumerate(models):
        for d in range(days):
            v = None if (m == "gem_hrdps_continental" and d >= hrdps_days) else float((d + 1) * 10 ** j)
            h[f"{om.precip_var(d)}_{m}"] = [v] * hours
    return {"hourly": h}


class LeadMapping(unittest.TestCase):
    def setUp(self):
        self.cyc = datetime(2026, 1, 25, 12, tzinfo=UTC)
        self.obj = fake_obj(self.cyc - timedelta(hours=24), 24 * 8)

    def use(self, lead_h: int, hours: int) -> bt.Use:
        start = self.cyc + timedelta(hours=lead_h)
        return bt.Use("E99", "L0", self.cyc, start, start + timedelta(hours=hours))

    def test_day_index(self):
        self.assertEqual([om.day_index(x) for x in (0.5, 23.5, 24.5, 47.5, 48.5)], [0, 0, 1, 1, 2])

    def test_l0_48h_takes_day0_then_day1(self):
        q, day = om.use_qpf(self.obj, self.use(0, 48), "ecmwf")
        self.assertEqual(list(day[:24]), [0] * 24)
        self.assertEqual(list(day[24:]), [1] * 24)
        np.testing.assert_allclose(q, [10.0] * 24 + [20.0] * 24)

    def test_hrdps_nan_beyond_48h_and_hybrid_switches_to_ecmwf(self):
        u = self.use(24, 48)                       # an L24-like use: hours with day 1 then day 2
        q, _ = om.use_qpf(self.obj, u, "hrdps")
        self.assertTrue(np.isfinite(q[:24]).all() and np.isnan(q[24:]).all())
        qh, _ = om.use_qpf(self.obj, u, "hrdps_ec")
        np.testing.assert_allclose(qh, [2.0] * 24 + [30.0] * 24)   # HRDPS day1 = 2, ECMWF day2 = 30

    def test_use_hours_tile_window(self):
        hrs = om.use_hours(self.use(0, 24))
        self.assertEqual(len(hrs), 24)
        self.assertEqual(hrs[0], self.cyc + timedelta(hours=1))
        self.assertEqual(hrs[-1], self.cyc + timedelta(hours=24))


class FillSnow(unittest.TestCase):
    def col(self, t_k: float, n: int = 3):
        lev = np.array(om.LEVELS_HPA, float)
        gh = np.array([100.0, 750.0, 1450.0, 3000.0, 4200.0, 5600.0])[:, None].repeat(n, 1)
        return np.full((lev.size, n), t_k), np.full((lev.size, n), 95.0), gh

    def test_cold_column_full_snow_at_slr_cap(self):
        t, rh, gh = self.col(250.0)                 # Kuchera >> 20 -> fill clip 20; snow level far below z
        s = om.fill_snow_cm(np.array([1.0, 2.0, 0.0]), 300.0, t, rh, gh)
        np.testing.assert_allclose(s, [2.0, 4.0, 0.0], rtol=1e-9)   # mm x 20 / 25.4 in x 2.54 = 2 cm per mm

    def test_warm_column_no_snow(self):
        t, rh, gh = self.col(285.0)
        s = om.fill_snow_cm(np.array([5.0, 5.0, 5.0]), 0.0, t, rh, gh)
        np.testing.assert_allclose(s, 0.0, atol=1e-12)


class Gate(unittest.TestCase):
    def test_ref_stays_without_ci_excluding_zero(self):
        d = {"gfs": {"point": -0.5, "ci90": [-1.0, 0.2]}, "gem": {"point": 0.3, "ci90": [0.1, 0.5]}}
        self.assertEqual(om.gate(d)["choice"], "ecmwf")

    def test_best_winner_chosen(self):
        d = {"gem": {"point": -0.4, "ci90": [-0.8, -0.1]}, "hrdps_ec": {"point": -0.6, "ci90": [-1.0, -0.2]},
             "gfs": {"point": -0.9, "ci90": [-2.0, 0.1]}}
        g = om.gate(d)
        self.assertEqual(g["choice"], "hrdps_ec")
        self.assertEqual(g["winners"], ["gem", "hrdps_ec"])


class Outputs(unittest.TestCase):
    def res(self):
        return {"gate": {"choice": "ecmwf", "winners": [], "rule": "r"}, "vs_ref": {"both": {"gfs": {}, "gem": {}}}}

    def test_no_method_json_writes_sidecar_only(self):
        with tempfile.TemporaryDirectory() as d:
            p = om.write_method_fill(self.res(), method_path=Path(d) / "method.json", out_dir=Path(d) / "out")
            self.assertEqual(p.name, "fill_choice.json")
            self.assertFalse((Path(d) / "method.json").exists())
            self.assertEqual(json.loads(p.read_text())["fill_source"], "ecmwf")

    def test_existing_method_json_keeps_fields(self):
        with tempfile.TemporaryDirectory() as d:
            mp = Path(d) / "method.json"
            mp.write_text(json.dumps({"version": 1, "passed": True, "fill_source": "gfs"}))
            om.write_method_fill(self.res(), method_path=mp, out_dir=Path(d))
            m = json.loads(mp.read_text())
            self.assertEqual((m["version"], m["passed"], m["fill_source"]), (1, True, "ecmwf"))
            self.assertIn("fill_gate", m)

    def test_url_has_no_personal_identifier(self):
        u = om._url([48.9, 47.5], [-66.0, -57.8], ["precipitation"], ["gem_seamless"], "2026-01-25", "2026-01-26")
        self.assertTrue(u.startswith(om.OM_URL + "?"))
        self.assertIn("latitude=48.9000,47.5000", u)
        self.assertNotIn("@", u)
        self.assertEqual(om.USER_AGENT, "ne-surf-research/1.0")


if __name__ == "__main__":
    unittest.main()
