"""UTC midnight must not cut off the active New England tide cycle."""
import json
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from nesurf import fetch_tides as tides


START = datetime(2026, 12, 28, tzinfo=timezone.utc)


def event(start, minute, kind, height):
    return {"t": tides.iso(start + timedelta(minutes=minute)), "v": height, "type": kind}


def turns(start=START):
    # The low is on the preceding UTC date and the last high is after the window.
    return [event(start, i * 360 - 120, "LH"[i % 2], i % 2) for i in range(6)]


def test_reference_hourly_rows_kept_and_high_low_query_brackets_both_ends(tmp_path):
    hourly = [{"t": tides.iso(START + timedelta(hours=i)), "v": 0.37} for i in range(25)]
    padded = [event(START, -480, "H", 10), *turns(), event(START, 2040, "L", -10)]
    with patch.object(tides, "datetime", wraps=datetime) as clock, \
            patch.object(tides, "fetch_hilo", return_value=padded) as hi, \
            patch.object(tides, "fetch_hourly", return_value=hourly) as curve, \
            patch.object(tides, "fetch_latest_obs", return_value=None):
        clock.now.return_value = START + timedelta(minutes=12)
        tides.run({"8455083": "R"}, tmp_path, days=1, pause=0)
    assert hi.call_args.args[2:] == (START - timedelta(days=1), 72)
    assert curve.call_args.args[2:] == (START, 24)
    doc = json.loads((tmp_path / "8455083.json").read_text())
    assert doc["series_source"] == "noaa_interval_h"
    assert doc["series"] == hourly
    assert doc["hilo"] == turns()
    assert doc["begin"] == tides.iso(START) and doc["days"] == 1
    assert doc["range_m"] == 1


@pytest.mark.parametrize("start", [
    START, datetime(2027, 1, 1, tzinfo=timezone.utc),
    datetime(2028, 3, 1, tzinfo=timezone.utc),
])
def test_subordinate_covers_opening_hour_and_final_boundary(start):
    with patch.object(tides, "fetch_hilo", return_value=turns(start)), \
            patch.object(tides, "fetch_hourly", return_value="no hourly predictions"), \
            patch.object(tides, "fetch_latest_obs", return_value=None), \
            patch.object(tides, "datetime", wraps=datetime) as clock, \
            tempfile.TemporaryDirectory() as tmp:
        clock.now.return_value = start
        tides.run({"8458694": "S"}, Path(tmp), days=1, pause=0)
        doc = json.loads((Path(tmp) / "8458694.json").read_text())
    assert doc["series_source"] == "cosine_from_hilo"
    assert len(doc["series"]) == 25
    for i in (0, 24):
        assert doc["series"][i] == {"t": tides.iso(start + timedelta(hours=i)), "v": 0.25}
    assert doc["series"][1]["v"] == 0.5


def test_exact_turn_at_midnight_still_has_both_neighbors():
    rows = [event(START, i * 360, "LH"[i % 2], i % 2) for i in range(-1, 6)]
    with patch.object(tides, "fetch_hilo", return_value=rows):
        kept = tides.bracketed_turns(None, "8458694", START, 24)
    assert kept == rows
    values = tides.cosine_series(kept, START, 24)
    assert len(values) == 25
    assert values[0]["v"] == values[-1]["v"] == 0


@pytest.mark.parametrize("bad", [
    [], [turns()[0], turns()[-1]], [*turns()[:2], *turns()[3:]],
    turns()[1:], turns()[:-1], turns()[::-1], [*turns()[:2], *turns()[1:]],
    [*turns()[:-1], event(START, 1680, "H", float("nan"))],
])
def test_partial_or_bad_station_does_not_replace_a_working_set(tmp_path, bad):
    paths = [tmp_path / name for name in ("index.json", "8455083.json", "8458694.json")]
    for p in paths:
        p.write_text("previous")
    with patch.object(tides, "datetime", wraps=datetime) as clock, \
            patch.object(tides, "fetch_hilo", side_effect=[turns(), bad]), \
            patch.object(tides, "fetch_hourly", return_value="no hourly predictions"), \
            patch.object(tides, "fetch_latest_obs", return_value=None):
        clock.now.return_value = START
        with pytest.raises(ValueError, match="8458694"):
            tides.run({"8455083": "R", "8458694": "S"}, tmp_path, days=1, pause=0)
    assert all(p.read_text() == "previous" for p in paths)
