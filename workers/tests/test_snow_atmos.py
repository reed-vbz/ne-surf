"""B2 atmos: idx parser (fcst column, duplicates, extra columns), byte ranges, NOMADS URL, ECMWF .index, forcing decode.

No network: fixtures in tests/fixtures/snow/{idx,ecmwf}/ (real inventories and a small NOMADS subset, 2025-11/2026-10).
"""
from __future__ import annotations

import unittest
from unittest import mock
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np

from nesurf.common import BBox
from nesurf.snow import atmos
from nesurf.snow.bundle import FILL_LEVELS_HPA, GFS_LEVELS_HPA

FIX = Path(__file__).resolve().parent / "fixtures" / "snow"
IDX = FIX / "idx"


def rows(name):
    return atmos.parse_idx((IDX / name).read_text())


class TransferTest(unittest.TestCase):
    @mock.patch.object(atmos.time, "sleep")
    def test_retry_only_the_interrupted_range(self, sleep):
        s = mock.Mock()
        s.get.side_effect = [atmos.TransferError("interrupted"), mock.Mock(status_code=206, content=b"ABC")]
        self.assertEqual(atmos.fetch_ranges("url", [(5, 7)], sess=s), b"ABC")
        self.assertEqual(s.get.call_args_list, [mock.call("url", headers={"Range": "bytes=5-7"}, timeout=120)] * 2)
        sleep.assert_called_once()
        s.get.side_effect = [atmos.Timeout(), atmos.Timeout()]
        with self.assertRaises(atmos.Timeout):
            atmos.get_text("url.idx", sess=s)
        s.get.side_effect = [mock.Mock(status_code=404)]
        with self.assertRaises(FileNotFoundError):
            atmos.fetch_ranges("url", [(5, 7)], sess=s)


class IdxParserTest(unittest.TestCase):
    def test_keeps_fcst_column(self):
        r = rows("gfs_2025110112_f048.idx")
        self.assertEqual(len(r), 743)
        apcp = [x for x in r if x.var == "APCP" and x.level == "surface"]
        self.assertEqual({x.fcst for x in apcp}, {"42-48 hour acc fcst", "0-2 day acc fcst"})
        self.assertTrue(all(x.extra == "" for x in apcp))

    def test_selects_42_48_not_0_2_day(self):
        r = rows("gfs_2025110112_f048.idx")
        (sel,) = atmos.select(r, [("APCP", "surface", "42-48 hour acc fcst")])
        self.assertEqual(sel.n, "596")
        self.assertEqual(sel.offset, 428282049)
        self.assertEqual(sel.end, 428635597 - 1)  # ends where the 0-2 day record starts
        (day,) = atmos.select(r, [("APCP", "surface", atmos.gfs_apcp_label(48))])
        self.assertEqual(day.fcst, "0-2 day acc fcst")
        self.assertNotEqual(sel.offset, day.offset)

    def test_weasd_triplicate_picks_one_each(self):
        r = rows("hrrr_sfc_2026100112_f24.idx")
        trip = [x for x in r if x.var == "WEASD" and x.level == "surface"]
        self.assertEqual(len(trip), 3)
        keys = [("WEASD", "surface", f) for f in ("24 hour fcst", "0-1 day acc fcst", "23-24 hour acc fcst")]
        sel = atmos.select(r, keys)
        self.assertEqual([s.n for s in sel], ["68", "85", "91"])
        self.assertEqual(len({s.offset for s in sel}), 3)

    def test_missing_triple_raises_naming_it(self):
        r = rows("gfs_2025110112_f048.idx")
        with self.assertRaises(KeyError) as cm:
            atmos.select(r, [("APCP", "surface", "41-48 hour acc fcst"), ("TMP", "850 mb", "48 hour fcst")])
        self.assertIn("41-48 hour acc fcst", str(cm.exception))

    def test_ambiguous_duplicate_raises_unless_identical_ok(self):
        r = rows("gfs_2026100206_f003.idx")
        key = ("APCP", "surface", atmos.gfs_apcp_label(3))
        self.assertEqual(key[2], "0-3 hour acc fcst")
        with self.assertRaises(ValueError):
            atmos.select(r, [key])
        (one,) = atmos.select(r, [key], identical_ok=True)
        self.assertEqual(one.n, "596")

    def test_nbm_core_extra_columns(self):
        r = rows("nbm_core_2026012412_f024.idx")
        (det,) = atmos.select(r, [("APCP", "surface", "18-24 hour acc fcst")])
        self.assertEqual(det.extra, "")
        (prob,) = atmos.select(r, [("APCP", "surface", "18-24 hour acc fcst", "prob >0.254:prob fcst 255/255")])
        self.assertNotEqual(det.offset, prob.offset)
        (snow,) = atmos.select(r, [("PTYPE", "surface", "24 hour fcst", "prob >=5 <7:prob fcst 1/1")])
        self.assertEqual(snow.var, "PTYPE")
        (lvl,) = atmos.select(r, [("SNOWLVL", "0 m above mean sea level", "24 hour fcst")])
        self.assertGreater(lvl.end, lvl.offset)

    def test_gfs_fcst_labels(self):
        self.assertEqual(atmos.gfs_fcst_label(0), "anl")
        self.assertEqual(atmos.gfs_fcst_label(48), "48 hour fcst")
        self.assertEqual(atmos.gfs_apcp_label(123), "0-123 hour acc fcst")
        self.assertEqual(atmos.gfs_apcp_label(72), "0-3 day acc fcst")


class ForcingSelectionTest(unittest.TestCase):
    def test_all_forcing_records_found_and_merged(self):
        for name, lead in (("gfs_2025110112_f048.idx", 48), ("gfs_2026100206_f000.idx", 0), ("gfs_2026100206_f003.idx", 3)):
            r = rows(name)
            sel = atmos.select(r, atmos.forcing_keys(lead))
            self.assertEqual(len(sel), 13 * 5 + 3, name)
            rngs = atmos.merge_ranges(sel)
            self.assertLess(len(rngs), len(sel))           # adjacent level blocks merged (O13)
            covered = sum(b - a + 1 for a, b in rngs)
            self.assertEqual(covered, sum(s.end - s.offset + 1 for s in sel))  # merged spans cover exactly the records
            for s in sel:
                self.assertTrue(any(a <= s.offset and s.end <= b for a, b in rngs))

    def test_merge_ranges_basic(self):
        mk = lambda o, e: atmos.IdxRow("1", o, e, "d", "V", "L", "F", "")  # noqa: E731
        self.assertEqual(atmos.merge_ranges([mk(0, 9), mk(10, 19), mk(30, 39)]), [(0, 19), (30, 39)])
        self.assertEqual(atmos.merge_ranges([mk(30, None), mk(0, 29)]), [(0, None)])


class UrlTest(unittest.TestCase):
    def test_nomads_url_builder(self):
        c = datetime(2026, 10, 2, 6, tzinfo=timezone.utc)
        u = atmos.nomads_url(c, 24, ("UGRD", "TMP"), ("850_mb", "surface"))
        parts = urlsplit(u)
        self.assertEqual(f"{parts.scheme}://{parts.netloc}{parts.path}", "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl")
        q = parse_qs(parts.query, keep_blank_values=True)
        self.assertEqual(q["dir"], ["/gfs.20261002/06/atmos"])
        self.assertEqual(q["file"], ["gfs.t06z.pgrb2.0p25.f024"])
        self.assertEqual(q["var_UGRD"], ["on"])
        self.assertEqual(q["lev_850_mb"], ["on"])
        self.assertEqual(q["lev_surface"], ["on"])
        self.assertEqual(q["subregion"], [""])
        # C11 subgrid -80.5..-54.5 / 34.5..50.5 in NOMADS 0..360 longitudes
        self.assertEqual((q["toplat"], q["leftlon"], q["rightlon"], q["bottomlat"]), (["50.5"], ["279.5"], ["305.5"], ["34.5"]))
        self.assertIn("dir=%2Fgfs.20261002%2F06%2Fatmos", u)  # encoded exactly like the verified request (timing.py)

    def test_s3_and_ecmwf_urls(self):
        c = datetime(2026, 1, 24, 6, tzinfo=timezone.utc)
        self.assertEqual(atmos.gfs_s3_url(c, 6),
                         "https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20260124/06/atmos/gfs.t06z.pgrb2.0p25.f006")
        e = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)
        self.assertEqual(atmos.ecmwf_base(e, 24, "s3"),
                         "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com/20260124/12z/ifs/0p25/oper/20260124120000-24h-oper-fc")
        self.assertEqual(atmos.ecmwf_base(e, 0, "data"),
                         "https://data.ecmwf.int/forecasts/20260124/12z/ifs/0p25/oper/20260124120000-0h-oper-fc")

    def test_forcing_valid_times(self):
        c = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)
        vt = atmos.forcing_valid_times(c)
        h = [int((v - c).total_seconds() // 3600) for v in vt]
        self.assertEqual(h[:3], [0, 3, 6])
        self.assertIn(192, h)
        self.assertNotIn(195, h)
        self.assertEqual(h[-2:], [258, 264])
        self.assertEqual(len(h), 65 + 12)

    def test_ecmwf_steps(self):
        s00 = atmos.ecmwf_steps(datetime(2026, 1, 24, 0, tzinfo=timezone.utc))
        self.assertEqual(s00[:3], [0, 3, 6])
        self.assertIn(144, s00)
        self.assertNotIn(147, s00)
        self.assertEqual(s00[-1], 360)
        self.assertEqual(atmos.ecmwf_steps(datetime(2026, 1, 24, 6, tzinfo=timezone.utc))[-1], 144)


class EcmwfIndexTest(unittest.TestCase):
    def setUp(self):
        self.ents = atmos.parse_ecmwf_index((FIX / "ecmwf" / "ifs_2026100112_24h.index").read_text())

    def test_parse_and_select_fill(self):
        self.assertEqual(len(self.ents), 184)
        sel = atmos.select_ecmwf(self.ents, atmos.ECMWF_FILL_WANTED)
        self.assertEqual(len(sel), 1 + 3 * len(FILL_LEVELS_HPA))
        tp = sel[0]
        self.assertEqual((tp["param"], tp["levtype"], tp["_offset"], tp["_length"]), ("tp", "sfc", 0, 826883))
        self.assertEqual({str(e["levelist"]) for e in sel[1:]}, {str(x) for x in FILL_LEVELS_HPA})
        rng = atmos.ecmwf_ranges(sel)
        self.assertEqual(sum(b - a + 1 for a, b in rng), sum(int(e["_length"]) for e in sel))

    def test_missing_and_ambiguous(self):
        with self.assertRaises(KeyError):
            atmos.select_ecmwf(self.ents, [("t", "pl", "975")])  # ECMWF open data has no 975 hPa [V index]
        with self.assertRaises(ValueError):
            atmos.select_ecmwf(self.ents, [("t", "pl", None)])  # all levels match


class ForcingDecodeTest(unittest.TestCase):
    def test_decode_nomads_subset(self):
        data = (IDX / "gfs_nomads_whites_2026100206_f024.grib2").read_bytes()
        a = atmos.decode_forcing(data, BBox(south=43, north=45, west=-72, east=-70), shape=(9, 9))
        self.assertEqual(a["u"].shape, (len(GFS_LEVELS_HPA), 9, 9))
        self.assertTrue(np.all(np.diff(a["lat"]) < 0))   # C11: lat descending
        self.assertTrue(np.all(np.diff(a["lon"]) > 0))
        self.assertAlmostEqual(float(a["lat"][0]), 45.0)
        self.assertAlmostEqual(float(a["lon"][0]), -72.0)
        self.assertTrue(np.all(np.diff(a["gh_m"], axis=0) > 0))   # 1000 -> 500 hPa heights increase
        self.assertTrue(set(np.unique(a["land"])) <= {0.0, 1.0})
        self.assertTrue(np.all(np.isfinite(a["icec"])))
        self.assertGreater(float(a["t_k"].min()), 200)

    def test_check_forcing_rejects_wrong_units(self):
        data = (IDX / "gfs_nomads_whites_2026100206_f024.grib2").read_bytes()
        a = atmos.decode_forcing(data, BBox(south=43, north=45, west=-72, east=-70), shape=(9, 9))
        bad = dict(a, t_k=a["t_k"] - 273.15)   # degC instead of K
        with self.assertRaises(ValueError):
            atmos.check_forcing(bad)
        bad = dict(a, gh_m=a["gh_m"] / 9.80665 / 10)   # not gpm
        with self.assertRaises(ValueError):
            atmos.check_forcing(bad)


if __name__ == "__main__":
    unittest.main()


class FallbackTest(unittest.TestCase):
    """fetch_forcing_lead: NOMADS failure -> S3 ranges; cache reuse (network stubbed)."""

    def test_nomads_blocked_uses_s3_and_caches(self):
        import tempfile
        from unittest import mock
        data = (IDX / "gfs_nomads_whites_2026100206_f024.grib2").read_bytes()
        orig = atmos.decode_forcing
        small = lambda d: orig(d, BBox(south=43, north=45, west=-72, east=-70), shape=(9, 9))  # noqa: E731
        calls = {"s3": 0}

        def s3(cycle, lead, sess=None, workers=8):
            calls["s3"] += 1
            return data, 3

        def blocked(*a, **k):
            raise atmos.NomadsUnavailable("connection refused")

        c = datetime(2026, 10, 2, 6, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as td, \
                mock.patch.object(atmos, "cache_root", return_value=Path(td)), \
                mock.patch.object(atmos, "fetch_gfs_nomads", side_effect=blocked), \
                mock.patch.object(atmos, "fetch_gfs_s3", side_effect=s3), \
                mock.patch.object(atmos, "decode_forcing", side_effect=small):
            arrs, via = atmos.fetch_forcing_lead(c, 24, via="auto", log=None)
            self.assertEqual(via, "s3")
            self.assertEqual(calls["s3"], 1)
            self.assertEqual(arrs["t_k"].shape, (13, 9, 9))
            arrs2, via2 = atmos.fetch_forcing_lead(c, 24, via="auto", log=None)   # second call: cache, no download
            self.assertEqual((via2, calls["s3"]), ("s3", 1))
            np.testing.assert_array_equal(arrs2["u"], arrs["u"])
            with self.assertRaises(atmos.NomadsUnavailable):
                atmos.fetch_forcing_lead(c, 27, via="nomads", log=None)

    def test_pairing_rules(self):
        from unittest import mock

        class R:
            def __init__(self, code):
                self.status_code = code

        class S:
            def __init__(self, ok):
                self.ok, self.urls = ok, []

            def head(self, url, timeout=30):
                self.urls.append(url)
                return R(200 if any(k in url for k in self.ok) else 404)

        c = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)
        s = S(["gfs.20260124/06", "gfs.20260124/12"])
        g = atmos.gfs_cycle_for(c, now=datetime(2026, 10, 2, tzinfo=timezone.utc), sess=s)
        self.assertEqual(g, datetime(2026, 1, 24, 6, tzinfo=timezone.utc))      # archive: production pairing C-6
        g = atmos.gfs_cycle_for(c, now=datetime(2026, 10, 2, tzinfo=timezone.utc), pairing="same", sess=s)
        self.assertEqual(g, c)
        s = S(["gfs.20260124/06"])                                              # live: 12z GFS not landed yet
        g = atmos.gfs_cycle_for(c, now=c.replace(hour=14), sess=s)
        self.assertEqual(g, datetime(2026, 1, 24, 6, tzinfo=timezone.utc))
        self.assertTrue(s.urls[0].endswith("gfs.20260124/12/atmos/gfs.t12z.pgrb2.0p25.f264.idx"))
