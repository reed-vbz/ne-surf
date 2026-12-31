"""The wide map is a second view of the same run, never a substitute for coastal samples."""
import gzip
from datetime import datetime, timezone

import numpy as np
import pytest

from nesurf.fetch_ww3 import chart_frame, coastal_subset, NE_BBOX
from nesurf.refresh_forecast import validate_wave_chart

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
