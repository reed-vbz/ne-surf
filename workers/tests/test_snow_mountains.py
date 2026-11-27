"""B4 mountain catalogue (`mountains.py`, CONTRACTS C8; DESIGN 5.5, 6.1 B4 tests): inclusion, extent clip, dedupe (ski area vs
peak within 2 km), curated peaks kept, heights summit >= mid >= base, stable ids, regions/time zones, ODbL attribution.
Synthetic OpenSkiMap/Overpass documents on a synthetic z9 DEM (no network); the published catalogue is checked when present."""
import json
import math
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from nesurf.snow import mountains as M
from nesurf.snow.dem import lonlat_to_tile
from nesurf.snow.grid import EXTENT, haversine_km

APP = Path(__file__).resolve().parents[2]
PUBLISHED = APP / "public" / "data" / "mountains.json"
ATTR_TXT = ("© OpenStreetMap contributors, OpenSkiMap. This file is a derivative database of OpenStreetMap and OpenSkiMap "
            "data, available under the Open Database License (ODbL) 1.0.")      # C8, verbatim

MT_TEST = (-71.30, 44.27)          # curated 1917 m peak
SKI1 = (-71.20, 44.27)             # ski area with a non-curated peak 0.7 km away
NEAR1 = (-71.195, 44.275)
SKI2 = (-71.29, 44.262)            # ski area whose polygon sits next to the curated peak
LONE = (-72.30, 43.30)             # 450 m, highest peak in its 0.5 deg cell (Vermont)


def synthetic_dem() -> M.Dem9:
    z = 9
    xa, ya = lonlat_to_tile(-72.45, 44.55, z)
    xb, yb = lonlat_to_tile(-71.00, 43.15, z)
    x0, y0, x1, y1 = int(xa), int(ya), int(xb), int(yb)
    d = M.Dem9(np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), np.float32), x0, y0, z)
    rr, cc = np.mgrid[0:d.h.shape[0], 0:d.h.shape[1]]
    lon, lat = d.to_lonlat(cc, rr)
    h = 200.0 + 1717.0 * np.exp(-(haversine_km(lon, lat, *MT_TEST) / 3.0) ** 2)
    h += 950.0 * np.exp(-(haversine_km(lon, lat, *NEAR1) / 1.5) ** 2)
    h += 250.0 * np.exp(-(haversine_km(lon, lat, *LONE) / 2.0) ** 2)
    d.h[:] = h.astype(np.float32)
    return d


def square(c, r):
    x, y = c
    return {"type": "Polygon", "coordinates": [[[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r], [x - r, y - r]]]}


def ski(fid, name, geom, status="operating", acts=("downhill",), code="US-NH", mx=1100.0, mn=500.0):
    return {"type": "Feature", "geometry": geom,
            "properties": {"id": fid, "name": name, "status": status, "activities": list(acts),
                           "places": [{"iso3166_2": code}] if code else [],
                           "statistics": {"maxElevation": mx, "minElevation": mn}}}


SKI_DOC = {"type": "FeatureCollection", "features": [
    ski("s1", "Test Ski Area", square(SKI1, 0.015)),
    ski("s2", "Ravine Test", square(SKI2, 0.008), mx=1800.0, mn=900.0),
    ski("s3", "Nordic Only", square((-71.5, 44.0), 0.01), acts=("nordic",)),
    ski("s4", "Closed Hill", square((-71.6, 44.1), 0.01), status="abandoned"),
    ski("s5", "Far Away", {"type": "Point", "coordinates": [-80.0, 44.0]}),
    ski("s6", "", square((-71.7, 44.2), 0.01)),
]}

PEAKS_DOC = {"elements": [
    {"type": "area", "id": 1, "tags": {"ISO3166-2": "US-NH"}},
    {"type": "node", "id": 101, "lon": MT_TEST[0], "lat": MT_TEST[1], "tags": {"name": "Mount Test", "ele": "1917"}},
    {"type": "node", "id": 102, "lon": NEAR1[0], "lat": NEAR1[1], "tags": {"name": "Peak Near Ski", "ele": "1150"}},
    {"type": "node", "id": 103, "lon": -71.10, "lat": 44.10, "tags": {"name": "Low Hill", "ele": "500"}},   # same cell as Mt Test
    {"type": "node", "id": 104, "lon": -71.60, "lat": 44.40, "tags": {"name": "Twin Peak", "ele": "1000"}},
    {"type": "node", "id": 105, "lon": -71.604, "lat": 44.402, "tags": {"name": "Twin Peak", "ele": "990"}},
    {"type": "node", "id": 106, "lon": -71.40, "lat": 44.45, "tags": {"name": "Feet Peak", "ele": "3500 ft"}},
    {"type": "node", "id": 107, "lon": -71.30, "lat": 50.50, "tags": {"name": "North Of Extent", "ele": "1200"}},
    {"type": "node", "id": 108, "lon": -71.45, "lat": 44.30, "tags": {"name": "No Ele"}},
    {"type": "area", "id": 2, "tags": {"ISO3166-2": "US-VT"}},
    {"type": "node", "id": 201, "lon": LONE[0], "lat": LONE[1], "tags": {"name": "Lone Hill", "ele": "450"}},
    {"type": "node", "id": 202, "lon": -72.0, "lat": 43.6, "tags": {"name": "Too Low", "ele": "300"}},
]}


class CatalogueTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dem = synthetic_dem()
        cls.doc, cls.ids, cls.stats = M.build_catalogue(SKI_DOC, PEAKS_DOC, cls.dem, ids={}, headline=["mount-test-nh"])
        cls.by_name = {m["name"]: m for m in cls.doc["mountains"]}

    def test_odbl_licence_and_attribution(self):
        self.assertEqual(self.doc["version"], 1)
        self.assertEqual(self.doc["licence"], "ODbL-1.0")
        self.assertEqual(self.doc["attribution"], "© OpenStreetMap contributors, OpenSkiMap")
        tmp = Path(tempfile.mkdtemp(prefix="snow-mountains-test-"))
        self.addCleanup(shutil.rmtree, tmp, True)
        M.write_catalogue(self.doc, tmp / "mountains.json")
        self.assertEqual((tmp / "mountains-ATTRIBUTION.txt").read_text().strip(), ATTR_TXT)
        self.assertEqual(json.loads((tmp / "mountains.json").read_text())["mountains"], self.doc["mountains"])

    def test_inclusion_and_extent_clip(self):
        names = set(self.by_name)
        self.assertEqual(names, {"Test Ski Area", "Ravine Test", "Mount Test", "Twin Peak", "Feet Peak", "Lone Hill"})
        for m in self.doc["mountains"]:
            for k in ("summit", "mid", "base"):
                self.assertTrue(EXTENT.contains(m[k][0], m[k][1]), (m["name"], k))

    def test_dedupe_ski_area_keeps_the_peak_summit(self):
        s = self.by_name["Test Ski Area"]
        self.assertEqual(s["kind"], "ski")
        self.assertEqual((s["summit"][0], s["summit"][1], s["summit_m"]), (NEAR1[0], NEAR1[1], 1150))   # copied from the peak
        self.assertNotIn("Peak Near Ski", self.by_name)
        for m in self.doc["mountains"]:                       # no uncurated peak within 2 km of a ski area summit
            if m["kind"] == "peak" and not m["curated"]:
                for s in self.doc["mountains"]:
                    if s["kind"] == "ski":
                        self.assertGreater(haversine_km(m["lon"], m["lat"], s["summit"][0], s["summit"][1]), 2.0)

    def test_curated_peak_kept_beside_its_ski_area(self):
        p, s = self.by_name["Mount Test"], self.by_name["Ravine Test"]
        self.assertEqual((p["kind"], p["curated"], p["page"], p["minZoom"]), ("peak", True, True, 0))
        self.assertEqual(p["id"], "mount-test-nh")
        self.assertEqual((p["summit"], p["summit_m"]), ([MT_TEST[0], MT_TEST[1], 1917], 1917))
        self.assertEqual((s["summit"][0], s["summit"][1], s["summit_m"]), (MT_TEST[0], MT_TEST[1], 1917))
        self.assertEqual(self.stats["curated_peaks_kept_beside_ski_areas"], ["Mount Test"])
        self.assertEqual(self.stats["missing_headline"], [])

    def test_heights_ordered_and_consistent(self):
        for m in self.doc["mountains"]:
            self.assertGreaterEqual(m["summit_m"], m["mid_m"], m["name"])
            self.assertGreaterEqual(m["mid_m"], m["base_m"], m["name"])
            self.assertEqual([m["summit"][2], m["mid"][2], m["base"][2]], [m["summit_m"], m["mid_m"], m["base_m"]])
            self.assertEqual((m["lon"], m["lat"]), (m["summit"][0], m["summit"][1]))
        p = self.by_name["Mount Test"]
        lo, la, h = p["base"]
        self.assertLessEqual(haversine_km(lo, la, *MT_TEST), 3.0 + 0.2)     # base = lowest z9 pixel within 3 km
        self.assertAlmostEqual(h, 200 + 1717 * math.exp(-1), delta=40)
        self.assertEqual(self.by_name["Feet Peak"]["summit_m"], 1067)       # 3500 ft

    def test_fields_page_minzoom_region_tz(self):
        keys = ["id", "name", "kind", "region", "lon", "lat", "summit", "mid", "base", "summit_m", "mid_m", "base_m", "curated",
                "page", "minZoom", "prominence_m", "tz", "source"]
        for m in self.doc["mountains"]:
            self.assertEqual(list(m), keys)
            self.assertIn(m["region"], M.REGIONS)
            self.assertEqual(m["page"], m["kind"] == "ski" or m["curated"])
            want = 0 if m["curated"] else (7 if m["kind"] == "ski" else (8 if m["summit_m"] >= 1200 else 9))
            self.assertEqual(m["minZoom"], want)
        self.assertEqual(self.by_name["Mount Test"]["region"], "White Mtns")
        self.assertEqual(self.by_name["Lone Hill"]["region"], "Greens")
        self.assertEqual(self.by_name["Lone Hill"]["id"], "lone-hill-vt")
        self.assertEqual(self.by_name["Test Ski Area"]["source"], "openskimap:s1")
        self.assertEqual(self.by_name["Mount Test"]["source"], "osm:node/101")
        self.assertEqual({m["tz"] for m in self.doc["mountains"]}, {"America/New_York"})

    def test_ids_are_stable_and_unique(self):
        ids = [m["id"] for m in self.doc["mountains"]]
        self.assertEqual(len(ids), len(set(ids)))
        doc2, ids2, _ = M.build_catalogue(SKI_DOC, PEAKS_DOC, self.dem, ids=dict(self.ids), headline=["mount-test-nh"])
        self.assertEqual([m["id"] for m in doc2["mountains"]], ids)
        self.assertEqual(ids2, self.ids)
        e = [{"source": "osm:node/999", "name": "Mount Test", "code": "US-NH"}]   # a new source with a taken slug
        new = M.assign_ids(e, dict(self.ids))
        self.assertEqual(e[0]["id"], "mount-test-nh-2")
        self.assertEqual(new["osm:node/101"], "mount-test-nh")

    def test_cap_keeps_curated_first(self):
        with mock.patch.object(M, "MAX_ENTRIES", 2):
            doc, _, st = M.build_catalogue(SKI_DOC, PEAKS_DOC, self.dem, ids=dict(self.ids), headline=["mount-test-nh"])
        self.assertEqual(len(doc["mountains"]), 2)
        self.assertEqual(st["dropped_by_cap"], 4)
        self.assertEqual({m["name"] for m in doc["mountains"]}, {"Mount Test", "Ravine Test"})   # curated, then the tallest ski area


class UnitTest(unittest.TestCase):
    def test_parse_ele(self):
        self.assertEqual(M.parse_ele("1917"), 1917.0)
        self.assertEqual(M.parse_ele("1917 m"), 1917.0)
        self.assertAlmostEqual(M.parse_ele("6288 ft"), 1916.58, places=2)
        self.assertEqual(M.parse_ele("1,234"), 1234.0)
        self.assertIsNone(M.parse_ele("abc"))
        self.assertIsNone(M.parse_ele("9000"))        # implausible in the extent (highest ground about 1917 m)
        self.assertIsNone(M.parse_ele(None))

    def test_select_peaks_rules(self):
        peaks = M.parse_peaks(PEAKS_DOC)
        sel = {p["name"]: p for p in M.select_peaks(peaks)}
        self.assertNotIn("Low Hill", sel)             # 500 m, not the highest in its cell
        self.assertNotIn("Too Low", sel)              # 300 m
        self.assertNotIn("North Of Extent", sel)
        self.assertEqual(sel["Twin Peak"]["ele"], 1000.0)
        self.assertEqual(sum(1 for p in M.select_peaks(peaks) if p["name"] == "Twin Peak"), 1)
        self.assertIn("Lone Hill", sel)

    def test_regions_and_time_zones(self):
        cases = [("US-NH", -71.30, 44.27, "White Mtns", "America/New_York"),
                 ("US-NY", -75.6, 43.7, "Tug Hill", "America/New_York"),
                 ("US-NY", -73.9, 44.1, "Adirondacks", "America/New_York"),
                 ("US-NY", -74.4, 42.1, "Catskills", "America/New_York"),
                 ("US-MA", -73.17, 42.64, "Berkshires", "America/New_York"),
                 ("US-ME", -70.3, 45.0, "W Maine", "America/New_York"),
                 ("CA-QC", -72.6, 45.1, "Quebec Appalachians", "America/Toronto"),
                 ("CA-QC", -74.6, 46.2, "Laurentians", "America/Toronto"),
                 ("CA-QC", -66.0, 48.95, "Gaspe / Chic-Chocs", "America/Toronto"),
                 ("CA-QC", -68.0, 49.5, "Cote-Nord", "America/Toronto"),
                 ("CA-QC", -59.0, 50.2, "Cote-Nord", "America/Blanc-Sablon"),
                 ("CA-NB", -66.9, 47.4, "New Brunswick", "America/Halifax"),
                 ("CA-NS", -60.7, 46.7, "Cape Breton", "America/Halifax"),
                 ("CA-NS", -64.6, 45.0, "Nova Scotia", "America/Halifax"),
                 ("CA-NL", -57.9, 49.0, "Western Newfoundland", "America/St_Johns")]
        for code, lon, lat, region, tz in cases:
            self.assertEqual(M.region_for(code, lon, lat), region, (code, lon, lat))
            self.assertEqual(M.tz_for(code, lon, lat), tz, (code, lon, lat))

    def test_slug(self):
        self.assertEqual(M.slug("Mont Sainte-Anne", "CA-QC"), "mont-sainte-anne-qc")
        self.assertEqual(M.slug("Mont-Mégantic", "CA-QC"), "mont-megantic-qc")
        self.assertEqual(M.slug("Mount Washington", "US-NH"), "mount-washington-nh")


@unittest.skipUnless(PUBLISHED.is_file(), "no published public/data/mountains.json")
class PublishedCatalogueTest(unittest.TestCase):
    """The catalogue B4 published (C8 rules on the real data)."""

    @classmethod
    def setUpClass(cls):
        cls.doc = json.loads(PUBLISHED.read_text())
        cls.ms = cls.doc["mountains"]

    def test_header_and_attribution_file(self):
        self.assertEqual((self.doc["version"], self.doc["licence"]), (1, "ODbL-1.0"))
        self.assertEqual(self.doc["attribution"], "© OpenStreetMap contributors, OpenSkiMap")
        self.assertEqual((PUBLISHED.parent / "mountains-ATTRIBUTION.txt").read_text().strip(), ATTR_TXT)

    def test_entries(self):
        self.assertLessEqual(len(self.ms), 1500)
        ids = [m["id"] for m in self.ms]
        self.assertEqual(len(ids), len(set(ids)))
        known = set(json.loads(M.IDS_PATH.read_text())["ids"].values())
        self.assertLessEqual(set(ids), known)                     # every id is pinned in mountain_ids.json
        for m in self.ms:
            self.assertRegex(m["id"], r"^[a-z0-9-]+$")
            self.assertIn(m["kind"], ("ski", "peak"))
            self.assertIn(m["region"], M.REGIONS)
            self.assertGreaterEqual(m["summit_m"], m["mid_m"])
            self.assertGreaterEqual(m["mid_m"], m["base_m"])
            for k in ("summit", "mid", "base"):
                self.assertTrue(EXTENT.contains(m[k][0], m[k][1]), (m["id"], k))
            self.assertEqual(m["page"], m["kind"] == "ski" or m["curated"])
            self.assertIn(m["tz"], ("America/New_York", "America/Toronto", "America/Blanc-Sablon", "America/Halifax",
                                    "America/St_Johns"))

    def test_headline_ids_present_and_curated(self):
        hl = M.load_headline()
        self.assertGreaterEqual(len(hl), 25)
        by = {m["id"]: m for m in self.ms}
        for i in hl:
            self.assertIn(i, by)
            self.assertTrue(by[i]["curated"])
        self.assertEqual(sum(m["curated"] for m in self.ms), len(hl))

    def test_deduped(self):
        skis = [m for m in self.ms if m["kind"] == "ski"]
        sk = np.array([[m["summit"][0], m["summit"][1]] for m in skis])
        for m in self.ms:
            if m["kind"] != "peak" or m["curated"]:
                continue
            near = np.abs(sk[:, 1] - m["lat"]) < 0.05
            if near.any():
                d = haversine_km(sk[near, 0], sk[near, 1], m["lon"], m["lat"])
                self.assertGreater(float(np.min(d)), 2.0, m["id"])


if __name__ == "__main__":
    unittest.main()
