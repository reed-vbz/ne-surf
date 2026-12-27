import gzip
import struct
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np
import pytest

from nesurf.snow import publish, synoptic as wx

C = datetime(2026,12,27,tzinfo=timezone.utc)


def test_land_and_water_are_distinct_and_packets_have_both_clocks():
    field = SimpleNamespace(cum_in=np.full((9,3,4), 12.32), valid=C+timedelta(hours=3))
    q = np.full((4,3,4,3),85)
    q[3,0,0,2] = 0
    field.cum_in[:,0,1] = 0
    raw = gzip.decompress(wx.summary_frame(field,q,C))
    assert struct.unpack("<4sIIHH",raw[:16]) == (b"NES1",C.timestamp(),field.valid.timestamp(),4,3)
    assert list(np.frombuffer(raw[16:],dtype="<u2")[:3]) == [65535,0,616]
    field.rate_mm_h = np.ones((3,4))
    field.rate_mm_h[0,1] = 0.01
    field.snowlevel_m = np.full((3,4),1700.)
    field.snowlevel_m[0,2] = np.nan
    field.snowlevel_m[0,3] = 0
    q[3,0,3,0] = 0
    line = gzip.decompress(wx.transition_frame(field, q, C))
    assert line[:4] == b"NSL1" and line[16:] == bytes([255,255,255,0]+[85]*8)


def test_precipitation_type_wins_over_rain_and_has_no_average_or_assumed_pressure():
    a = np.zeros((8,1,6))
    a[0] = 99420
    a[1] = -2.35
    a[2] = 6.1
    a[7] = 1310
    a[3,0,1:3] = 1
    a[4,0,5] = 1
    a[5,0,3] = 1
    a[6,0,2:5] = 1
    packed = wx.pack_weather(a)
    assert packed[4,0].tolist()==[0,1,2,3,4,2]
    assert packed[:4,0,0].tolist()==[9942,-24,61,1310]
    a[4,0,0] = .5
    with pytest.raises(ValueError):
        wx.pack_weather(a)


def test_low_pressure_needs_closure_and_track_needs_continuity():
    y,x=np.mgrid[-30:31,-30:31]
    assert wx.centres(np.full_like(x,99700))==[]
    assert wx.centres(99700+x*5)==[]
    assert wx.centres(99700+x**2)==[]
    low=wx.centres(99000+2*(x**2+y**2))
    assert low==[[-80.5,47.5,990]]
    assert wx.tracks({3:low,6:low,12:low})==[]
    assert wx.tracks({3:low,6:low,9:[[-67,43,987]]})==[]
    assert len(wx.tracks({3:low,6:low,9:low,12:low}))==1


def test_absent_guidance_cannot_erase_baseline_or_show_false_agreement(tmp_path,monkeypatch):
    def missing(*args):
        raise TimeoutError
    monkeypatch.setattr(wx,"records",missing)
    assert wx.build(tmp_path,C,C) is None

    def some(cycle,lead,member,deadline):
        if lead>12 or member==3:
            raise TimeoutError
        y,x=np.mgrid[-44:53,-68:85]
        f=np.zeros((8,97,153))
        f[0] = 99000+2*(x**2+y**2)
        return f
    monkeypatch.setattr(wx,"records",some)
    m=wx.build(tmp_path,C,C)
    assert len(m["frames"])==5 and m["tracks"]
    assert all("members" not in point for line in m["tracks"] for point in line)
    for frame in m["frames"]:
        assert (tmp_path/frame["file"]).stat().st_size>16



def test_publisher_verifies_gzip_size_clock_and_coverage(tmp_path):
    stamp = C.strftime("%Y-%m-%dT%H:%M:%SZ")
    step = dict(h=0, valid_time=stamp)
    idx = dict(steps=[step], origin=stamp, grid=dict(nx=4, ny=3))
    errors = []
    publish._check_fields(tmp_path, idx, errors)
    assert not errors  # legacy archive
    step.update(field="field_000.bin", line="line_000.bin")
    line = tmp_path / step["line"]
    field = tmp_path / step["field"]
    grid = np.zeros((3, 4), dtype="<u2")
    packet = wx.packet(b"NES1", C, C, grid)
    field.write_bytes(packet)
    publish._check_fields(tmp_path, idx, errors)
    assert len(errors) == 1 and "line" in errors.pop()
    line.write_bytes(wx.packet(b"NSL1", C, C, grid.astype("u1")))
    publish._check_fields(tmp_path, idx, errors)
    assert not errors
    for data in (packet[:-2], wx.packet(b"NES1", C, C + timedelta(hours=1), grid),
                 wx.packet(b"NES1", C, C, grid.T), wx.packet(b"NES1", C, C, grid.astype("u1"))):
        field.write_bytes(data)
        publish._check_fields(tmp_path, idx, errors)
        assert len(errors) == 1 and "field" in errors.pop()


def test_publisher_rejects_cross_cycle_storm_frames(tmp_path):
    stamp = C.strftime("%Y-%m-%dT%H:%M:%SZ")
    met = dict(version=1, cycle=stamp, grid=dict(west=-88, north=55, step=.25, nx=153, ny=97),
               frames=[dict(h=0, file="met_000.bin", valid_time=stamp)])
    idx = dict(inputs=dict(gfs=dict(cycle=stamp)), atmosphere=met)
    (tmp_path / "met_000.bin").write_bytes(wx.packet(b"NEA1", C, C, np.zeros((5, 97, 153), dtype="<i2")))
    errors = []
    publish._check_fields(tmp_path, idx, errors)
    assert not errors
    met["cycle"] = "2026-12-26T18:00:00Z"
    publish._check_fields(tmp_path, idx, errors)
    assert "cycle" in errors.pop()

