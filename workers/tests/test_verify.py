"""pytest workers/tests — pure-function checks for the forecast scoreboard (no network)."""
from datetime import datetime, timezone

from nesurf import verify as v

TXT = """#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE
#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft
2026 11 26 12 00  70 12.0 15.0   2.0   8.0   5.2 350 1010.0  9.0 10.3   MM   MM   MM    MM
2026 11 26 11 50  70 12.0 15.0    MM    MM    MM  MM 1010.0  9.0 10.3   MM   MM   MM    MM
2026 11 26 06 00  70 12.0 15.0   1.0    MM   5.2  MM 1010.0  9.0 10.3   MM   MM   MM    MM
"""


def test_parse_drops_rows_without_waves_and_sorts_oldest_first():
    rows = v.parse_realtime2(TXT)
    assert [r["hs"] for r in rows] == [1.0, 2.0]
    assert rows[0]["tp"] is None and rows[0]["dir"] is None
    assert rows[1]["t"] == datetime(2026, 11, 26, 12, 0, tzinfo=timezone.utc)


def test_circular_difference_wraps_through_north():
    assert v.circ_diff(10, 350) == 20
    assert v.circ_diff(350, 10) == -20


def test_pairs_respect_match_window_future_cutoff_and_lead_buckets():
    obs = {"B": v.parse_realtime2(TXT)}
    archive = [{"cycle": "2026-11-26T00:00:00Z", "buoy": "B", "h": [6, 9, 12, 18], "hs": [1.5, 1.7, 2.5, 3.0],
                "tp": [7.0, 7.0, 9.0, 9.0], "dp": [0.0, 0.0, 10.0, 10.0]}]
    now = datetime(2026, 11, 26, 13, 0, tzinfo=timezone.utc)
    pairs = v.make_pairs(archive, obs, now)
    assert [p["lead"] for p in pairs] == [6, 12]          # 09z has no obs within 35 min, 18z is in the future
    m = v.metrics(pairs)
    assert m["n"] == 2 and abs(m["hs_bias"] - 0.5) < 1e-9 and abs(m["hs_mae"] - 0.5) < 1e-9
    assert m["tp_n"] == 1 and m["tp_bias"] == 1.0
    assert m["dir_n"] == 1 and abs(m["dir_mae"] - 20) < 1e-9    # 10 vs 350, not 340
    assert v.bucket_of(0) == "day 1" and v.bucket_of(24) == "day 2" and v.bucket_of(168) == "days 6-7"


def test_archive_rows_from_a_run_skip_dry_steps():
    ww3 = {"cycle": "2026-11-26T18:00:00Z", "buoys": [{"id": "B", "series": [
        {"hour": 0, "hs": 1.0, "tp": 8.0, "dp": 90.0}, {"hour": 3, "hs": None}, {"hour": 6, "hs": 1.2, "tp": 8.5, "dp": 95.0}]}]}
    (row,) = v.rows_from_spots_json(ww3)
    assert row["h"] == [0, 6] and row["hs"] == [1.0, 1.2]
