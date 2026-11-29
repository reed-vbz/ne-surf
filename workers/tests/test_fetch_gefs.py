from datetime import datetime, timezone

from nesurf import fetch_gefs as fg

IDX = """1:0:d=2026112618:HTSGW:surface:24 hour fcst:ens spread
2:280266:d=2026112618:PERPW:surface:24 hour fcst:ens spread
3:735886:d=2026112618:DIRPW:surface:24 hour fcst:ens spread
"""


def test_parse_ncep_idx_lengths_from_next_offset():
    assert fg.parse_ncep_idx(IDX) == [(0, 280266, "HTSGW"), (280266, 455620, "PERPW"), (735886, None, "DIRPW")]


def test_spread_url():
    c = datetime(2026, 11, 26, 18, tzinfo=timezone.utc)
    assert fg.spread_url(c, 24).endswith("gefs.20261126/18/wave/gridded/gefs.wave.t18z.spread.global.0p25.f024.grib2")


def test_latest_cycle_walks_back_in_6h_steps():
    now = datetime(2026, 11, 27, 3, 20, tzinfo=timezone.utc)
    want = datetime(2026, 11, 26, 18, tzinfo=timezone.utc)
    assert fg.latest_cycle(now, lambda c: c == want) == want
    assert fg.latest_cycle(now, lambda c: False) is None
