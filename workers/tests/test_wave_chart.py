"""The wide map is a second view of the same run, never a substitute for coastal samples."""
import gzip
import json
from datetime import datetime, timezone

import numpy as np
import pytest

from nesurf.fetch_ww3 import chart_frame, coastal_subset, NE_BBOX
from nesurf.refresh_forecast import validate_wave_chart
from nesurf.wave_context import extend_chart, load_region, region_sample

cycle = datetime(2026, 12, 31, tzinfo=timezone.utc)
lat = np.linspace(35, 50, 91)
lon = np.linspace(-78, -55, 139)


def test_native_grid_and_preserved_coastal_samples(tmp_path):
    a = np.arange(91 * 139, dtype=float).reshape(91, 139) / 1000
    a[90, 0] = np.nan
    fields = {"hs": a, "tp": a + 5}
    frame = chart_frame(cycle, 3, lat, lon, fields)
    planes = np.frombuffer(gzip.decompress(frame), dtype="<u2", offset=16).reshape(2, 91, 139)
    assert planes[0, 0, 0] == 65535
    assert planes[0, -1, 0] == 0
    assert planes[1, -1, 0] == 500
    lats, lons, small = coastal_subset(lat, lon, fields, NE_BBOX)
    assert len(lats) == 31 and len(lons) == 40
    np.testing.assert_array_equal(small["hs"], a[30:61, 33:73])
    np.testing.assert_allclose(planes[0, 30:61, 33:73][::-1] / 100, small["hs"], atol=.00501)
    path = tmp_path / "f003.bin"
    path.write_bytes(frame)
    valid = "2026-12-31T03:00:00Z"
    validate_wave_chart(path, cycle.isoformat(), valid)
    with pytest.raises(ValueError):
        validate_wave_chart(path, cycle.isoformat(), "2026-12-31T04:00:00Z")
    path.write_bytes(gzip.compress(gzip.decompress(frame)[:-2]))
    with pytest.raises(ValueError):
        validate_wave_chart(path, cycle.isoformat(), valid)


def test_partial_or_shifted_grid_cannot_be_stretched():
    a = np.ones((91, 139))
    for fields in ({"hs": a}, {"hs": a, "tp": a[:-1]}, {"hs": a, "tp": a * np.nan}):
        assert chart_frame(cycle, 0, lat, lon, fields) is None
    assert chart_frame(cycle, 0, lat, lon + .1, {"hs": a, "tp": a}) is None
    assert chart_frame(cycle, 0, lat[::-1], lon, {"hs": a, "tp": a}) is None


def test_global_continuation_is_display_only(tmp_path):
    y, x = np.linspace(35, 50, 61), np.linspace(-78, -55, 93)
    m = np.ones((61, 93))
    m[4, 90] = np.nan
    samples = {str(hour): region_sample(cycle, hour, y, x + .000008, {"hs": m * hs, "tp": m * tp})
               for hour, hs, tp in [(0, 2, 12), (3, 4, 6)]}
    path = tmp_path / "2026123100" / "regional.json"
    path.parent.mkdir()
    path.write_text(json.dumps(samples))
    frames = load_region(tmp_path, cycle, [0, 1, 2, 3])
    assert frames is not None
    raw = np.full((91, 139), np.nan)
    raw[:30, :82] = 1
    raw[10, 73] = np.nan  # hole inside Atlantic coverage
    original = {"hs": raw, "tp": raw * 10}
    hour1 = extend_chart(original, frames, 1)
    hour2 = extend_chart(original, frames, 2)
    for name in original:
        assert np.isnan(original[name][0, -1])
        np.testing.assert_array_equal(hour1[name][:30, :82], original[name][:30, :82])
        np.testing.assert_array_equal(hour1[name][30:61, 33:73], original[name][30:61, 33:73])
        assert np.isnan(hour1[name][6, 135]) and np.isnan(hour1[name][7, 134])
    assert hour1["hs"][0, -1] == pytest.approx(np.sqrt(8))
    assert hour1["tp"][0, -1] == 12 and hour2["tp"][0, -1] == 6
    assert np.isfinite(hour1["hs"][6, 138])
    frames[3][1, 0, -1] = np.nan
    assert np.isnan(extend_chart(original, frames, 1)["tp"][0, -1])
    assert extend_chart(original, frames, 0)["tp"][0, -1] == 12
    assert extend_chart(original, None, 1) is original


def test_global_context_rejects_wrong_grid_missing_bracket_or_wrong_time(tmp_path):
    y, x = np.linspace(35, 50, 61), np.linspace(-78, -55, 93)
    f = {"hs": np.ones((61, 93)), "tp": np.full((61, 93), 10)}
    assert region_sample(cycle, 0, y, x + .03, f) is None
    assert region_sample(cycle, 0, y, x, {"hs": f["hs"]}) is None
    assert load_region(tmp_path, cycle, [0]) is None
    path = tmp_path / "2026123100" / "regional.json"
    path.parent.mkdir()
    sample = region_sample(cycle, 0, y, x, f)
    for bad in (None, "", sample, sample[:-4], "no*data", region_sample(cycle.replace(hour=3), 0, y, x, f)):
        path.write_text(json.dumps({"0": sample, "3": bad}))
        assert load_region(tmp_path, cycle, [1]) is None
    path.write_text(json.dumps({"0": sample}))
    assert load_region(tmp_path, cycle, [1]) is None


def test_period_shares_height_range_without_new_requests():
    from nesurf.fetch_ocean import fetch_raw
    from types import SimpleNamespace

    calls = []

    def get(url, headers=None, **_):
        def ok():
            pass
        if url.endswith(".idx"):
            data = "\n".join(f"{i}:{i * 32}:d=2026123100:{name}:surface:anl:"
                             for i, name in enumerate(("HTSGW", "PERPW", "DIRPW", "PERPW", "OTHER")))
            return SimpleNamespace(text=data, raise_for_status=ok)
        calls.append(headers["Range"])
        return SimpleNamespace(content=b"GRIB" + bytes(60), raise_for_status=ok,
                               headers={"Content-Range": "bytes 0-63/160"}, status_code=206)

    assert len(fetch_raw(SimpleNamespace(get=get), cycle, 0)) == 64
    assert calls == ["bytes=0-63"]
