from datetime import datetime, timezone
from pathlib import Path

from nesurf import fetch_nwps as fn

FIX = Path(__file__).parent / "fixtures"
SPOTS = [
    {"id": "hampton-beach-nh", "location": {"lat": 42.9085, "lon": -70.8092}},
    {"id": "ogunquit-me", "location": {"lat": 43.2544, "lon": -70.5909}},
    {"id": "nauset-beach-ma", "location": {"lat": 41.7871, "lon": -69.9359}},
    {"id": "ruggles-ri", "location": {"lat": 41.47, "lon": -71.311}},  # inside Narragansett Bay: no NWPS point
]


def _tables():
    t = {}
    for office in ("box", "gyx"):
        t[office] = {}
        for contour, (_, cols) in fn.TABLES.items():
            lines = (FIX / f"nwps_{office}_{contour}.txt").read_text().splitlines()
            t[office][contour] = fn.parse_table(lines, cols, fn.keep_near(SPOTS, 2.5))
    return t


def test_parse_time():
    assert fn.parse_time("20261126.0100") == "2026-11-26T01:00:00Z"


def test_parse_table_converts_longitude_and_columns():
    pts = fn.parse_table((FIX / "nwps_box_5m.txt").read_text().splitlines(), fn.TABLES["5m"][1])
    p = pts[(42.9017, -70.805)]
    assert len(p.rows) == 2
    assert p.rows[0] == {"t": "2026-11-26T00:00:00Z", "rip_prob": 93.0, "hs": 0.7513, "tp": 8.933, "dir_sn": -6.38, "tide": -1.35, "event": 1.0}


def test_build_picks_nearest_point_per_contour_and_office():
    cycles = {"box": "2026-11-26T00:00:00Z", "gyx": "2026-11-26T00:00:00Z"}
    body = fn.build(SPOTS, _tables(), cycles, max_km=2.5)
    assert body["missing"] == ["ruggles-ri"]
    h = body["spots"]["hampton-beach-nh"]
    assert h["points"]["5m"]["office"] == "box" and h["points"]["5m"]["lat"] == 42.9105
    assert h["points"]["20m"]["lat"] == 42.9126
    first = h["series"][0]
    assert first["t"] == "2026-11-26T00:00:00Z"
    assert first["hs_5m"] == 0.73 and first["rip_prob_5m"] == 90.7 and first["hs_20m"] == 0.647 and first["setup_20m"] == 0.09
    o = body["spots"]["ogunquit-me"]
    assert o["points"]["5m"]["office"] == "gyx" and o["points"]["20m"]["office"] == "gyx"
    assert len(o["series"]) == 2


def test_far_points_are_rejected():
    body = fn.build(SPOTS[:1], _tables(), {"box": "x", "gyx": "x"}, max_km=0.1)
    assert body["missing"] == ["hampton-beach-nh"]


class _Resp:
    def __init__(self, code, text=""):
        self.status_code, self.text = code, text


class _Session:
    def __init__(self, pages):
        self.pages = pages

    def get(self, url, timeout=None, stream=False):
        return _Resp(200, self.pages[url]) if url in self.pages else _Resp(404)

    def head(self, url, timeout=None, allow_redirects=True):
        return _Resp(200) if url in self.pages else _Resp(404)


def _index(*names):
    return "".join(f'<a href="{n}">{n}</a>\n' for n in names) + '<a href="?C=N;O=D">Name</a><a href="/pub/">Parent</a>'


def test_latest_cycle_skips_incomplete_cycles():
    b = fn.BASE + "/er.20261127/box/"
    pages = {
        b: _index("00/", "12/"),
        b + "12/CG1/": _index("nwps.t12z.cg1.box.grib2"),  # still being written: no tables yet
        b + "00/CG1/": _index("nwps.t00z.5m_cg1_ripprob.box.txt", "nwps.t00z.20m_cg1_runup.box.txt"),
    }
    now = datetime(2026, 11, 27, 15, tzinfo=timezone.utc)
    assert fn.latest_cycle(_Session(pages), "box", now) == ("20261127", "00")
    assert fn.latest_cycle(_Session({}), "box", now) is None


def test_latest_cycle_builds_file_names_when_listings_are_empty():
    now = datetime(2026, 11, 27, 15, tzinfo=timezone.utc)
    have = {fn.table_url("20261127", "12", "gyx", c): "" for c in fn.TABLES}
    have[fn.BASE + "/er.20261127/gyx/"] = ""  # listing exists but is empty
    assert fn.latest_cycle(_Session(have), "gyx", now) == ("20261127", "12")
    # a future cycle hour today is never probed
    later = {fn.table_url("20261127", "18", "gyx", c): "" for c in fn.TABLES}
    assert fn.latest_cycle(_Session(later), "gyx", now) is None
