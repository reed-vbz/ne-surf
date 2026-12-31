"""The Weather face's temperature and wind (nesurf/fetch_weather.py): frame times, .idx ranges, the HRRR → GFS hand-over, the files."""
from datetime import datetime, timedelta, timezone

import numpy as np
import pytest
import requests
from PIL import Image

from nesurf import fetch_weather as fw

IDX = """1:0:d=2026101418:REFC:entire atmosphere:anl:
2:1000:d=2026101418:TMP:2 m above ground:anl:
3:2500:d=2026101418:SPFH:2 m above ground:anl:
4:4000:d=2026101418:UGRD:10 m above ground:anl:
5:5200:d=2026101418:VGRD:10 m above ground:anl:
6:6400:d=2026101418:UGRD:10 m above ground:1 hour max fcst:
7:7000:d=2026101418:GUST:surface:anl:
"""


def test_ranges_take_each_wanted_message_once_and_merge_neighbours():
    r = fw.ranges_for(IDX)
    assert r == [(1000, 2499), (4000, 6399)]                            # TMP alone; UGRD + VGRD merged; the second UGRD skipped


def test_ranges_refuse_an_index_without_the_fields():
    try:
        fw.ranges_for(IDX.replace("VGRD", "XXXX"))
    except RuntimeError as e:
        assert "VGRD" in str(e)
    else:
        raise AssertionError("expected a refusal")


def test_frame_times_are_hourly_for_two_days_then_on_the_three_hour_marks():
    start = datetime(2026, 10, 14, 22, tzinfo=timezone.utc)
    ts = fw.frame_times(start, start + timedelta(hours=120))
    hourly = [t for t in ts if t - start <= timedelta(hours=fw.HOURLY_FOR_H)]
    assert len(hourly) == fw.HOURLY_FOR_H + 1 and all(b - a == timedelta(hours=1) for a, b in zip(hourly, hourly[1:]))
    later = ts[len(hourly):]
    assert later and all(t.hour % 3 == 0 for t in later) and all(b - a == timedelta(hours=3) for a, b in zip(later, later[1:]))
    assert ts[-1] <= start + timedelta(hours=120)


def test_hand_over_keeps_hrrr_inside_and_gfs_beyond_without_a_step():
    fine = np.full((40, 300), 60.0, np.float32); fine[:, 150:] = np.nan   # HRRR reaches the west half
    coarse = np.full((40, 300), 50.0, np.float32)
    row = fw.hand_over(fine, coarse, cell_km=2.0, ramp_km=100)[20]
    assert row[0] == 60.0 and np.all(row[150:] == 50.0)
    assert np.all(np.diff(row) <= 1e-4) and np.abs(np.diff(row)).max() < 1.0   # gradual, no seam


def test_temperature_picture_uses_one_palette_step_per_degree(monkeypatch):
    monkeypatch.setattr(fw, "BBOX", (-71.0, 42.0, -69.0, 44.0))
    glat, glon = fw.grid()
    t = np.tile(np.linspace(20, 80, len(glon), dtype=np.float32), (len(glat), 1))
    pic = fw.temp_picture(t)
    assert pic.mode == "P"
    idx = np.asarray(pic)
    assert idx[:, 0].max() == 20 - fw.TEMP_MIN and idx[:, -1].min() == 80 - fw.TEMP_MIN
    pal = pic.getpalette()[: 3 * (fw.TEMP_MAX - fw.TEMP_MIN + 1)]
    freezing = pal[3 * (32 - fw.TEMP_MIN): 3 * (32 - fw.TEMP_MIN) + 3]
    assert freezing == list(dict(fw.TEMP_RAMP)[32])                     # the ramp's own stop at 32 F


def test_data_planes_are_int8_temperature_and_half_metre_winds(monkeypatch):
    monkeypatch.setattr(fw, "BBOX", (-71.0, 42.0, -69.0, 44.0))
    glat, glon = fw.grid()
    shape = (len(glat), len(glon))
    b = fw.data_planes({"t": np.full(shape, 55.4, np.float32), "u": np.full(shape, -3.3, np.float32), "v": np.full(shape, 7.6, np.float32)})
    k = fw.data_step(); n = len(glat[::k]) * len(glon[::k])
    a = np.frombuffer(b, np.int8)
    assert a.size == 3 * n and a[0] == 55 and a[n] == -7 and a[2 * n] == 15   # 55 F; -3.5 and 7.5 m/s in half m/s


def test_frame_names_carry_their_cycles_so_a_rebuild_never_overwrites_a_live_frame():
    from datetime import datetime, timezone
    from nesurf.fetch_weather import name
    t = datetime(2026, 10, 15, 21, tzinfo=timezone.utc)
    assert name(t) == "20261015T21Z"
    assert name(t, {"hrrr": "2026101512", "gfs": "2026101506"}) == "20261015T21Z-h1512g1506"
    assert name(t, {"hrrr": None, "gfs": "2026101506"}) == "20261015T21Z-hxxxxg1506"


def response(status, body=b"", span=None):
    r = requests.Response()
    r.status_code = status
    r._content, r._content_consumed = body, True
    if span:
        r.headers["Content-Range"] = span
    return r


@pytest.mark.parametrize("hour", [93, 96, 117])
def test_missing_intermediate_gfs_index_refetches_exact_cycle_and_hour(monkeypatch, hour):
    cycle = datetime(2026, 12, 28, 6, tzinfo=timezone.utc)
    valid = cycle + timedelta(hours=hour)
    url = fw.gfs_url(cycle, hour)
    mirror = url.replace(fw.GFS_BASE, fw.GFS_MIRROR)
    calls = []

    def fetch(u, headers=None, **kwargs):
        calls.append(u)
        if u == url + ".idx":
            return response(404)
        if u == mirror + ".idx":
            return response(200, IDX.encode())
        assert u == mirror and kwargs["stream"]
        span = headers["Range"].removeprefix("bytes=")
        start, end = map(int, span.split("-"))
        return response(206, b"x" * (end - start + 1), "bytes " + span + "/9999")

    monkeypatch.setattr(fw.SESSION, "get", fetch)
    monkeypatch.setattr(fw, "decode_gfs", lambda data, c, t: (len(data), c, t))
    assert fw.fetch_gfs(cycle, valid) == (3900, cycle, valid)
    assert calls == [url + ".idx", mirror + ".idx", mirror, mirror]


@pytest.mark.parametrize("status,tries", [(403, 1), (404, 2), (502, 1)])
def test_gfs_cannot_substitute_an_older_cycle(monkeypatch, status, tries):
    cycle = datetime(2026, 12, 28, 6, tzinfo=timezone.utc)
    calls = []

    def fetch(url):
        calls.append(url)
        response(status).raise_for_status()

    monkeypatch.setattr(fw, "fetch_messages", fetch)
    with pytest.raises(requests.HTTPError):
        fw.fetch_gfs(cycle, cycle + timedelta(hours=93))
    assert len(calls) == tries and all(url.endswith("gfs.20261228/06/atmos/gfs.t06z.pgrb2.0p25.f093") for url in calls)


@pytest.mark.parametrize("status,span", [(200, None), (206, "bytes 0-1499/9999"), (206, "bytes 1000-2499/9999")])
def test_rejects_full_wrong_or_truncated_weather_range(monkeypatch, status, span):
    monkeypatch.setattr(fw.SESSION, "get", lambda u, **kw:
                        response(200, IDX.encode()) if u.endswith(".idx") else response(status, b"x", span))
    with pytest.raises(RuntimeError, match="wrong byte"):
        fw.fetch_messages("test")


def test_surface_fields_match_exact_forecast_time_height_and_units():
    cycle = datetime(2026, 12, 28, 6, tzinfo=timezone.utc)
    valid = cycle + timedelta(hours=93)
    msgs = [dict(shortName=name, typeOfLevel="heightAboveGround", level=level, units=units,
                 valid_time="2027-01-01T03:00:00Z", forecast_hour=93)
            for name, level, units in [("2t", 2, "K"), ("10u", 10, "m s**-1"), ("10v", 10, "m s**-1")]]
    assert fw.surface_fields(msgs[::-1], cycle, valid) == tuple(msgs)
    for change in (dict(units="kt"), dict(level=80), dict(forecast_hour=99),
                   dict(valid_time="2027-01-01T06:00:00Z"), dict(shortName="10u")):
        with pytest.raises(RuntimeError):
            fw.surface_fields([*msgs[:2], {**msgs[2], **change}], cycle, valid)


def test_incomplete_grids_cannot_turn_into_calm_wind(tmp_path, monkeypatch):
    cycle = datetime(2026, 12, 28, 6, tzinfo=timezone.utc)
    monkeypatch.setattr(fw, "OUT", tmp_path)
    monkeypatch.setattr(fw, "BBOX", (-71, 42, -70, 43))
    monkeypatch.setattr(fw, "newest_cycle", lambda url, *_: cycle if url == fw.gfs_url else None)
    monkeypatch.setattr(fw, "frame_times", lambda *_: [cycle + timedelta(hours=93)])
    monkeypatch.setattr(fw, "fetch_gfs", lambda *_: {"u": np.array([np.nan])})
    assert fw.run_once(cycle) == 0
    assert not list(tmp_path.iterdir())
