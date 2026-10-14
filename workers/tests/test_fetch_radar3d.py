"""The 3D radar's data (nesurf/fetch_radar3d.py): slices on the flat radar's rows, the volume's opacity rule, the echo-top images."""
from datetime import datetime, timezone

import numpy as np

from nesurf import fetch_radar as fr
from nesurf import fetch_radar3d as f3


def _meta(w, s, e, n, di=0.01):
    lon0, lat0 = w, n
    ni, nj = int(round((e - w) / di)) + 1, int(round((n - s) / di)) + 1
    return {"latitudeOfFirstGridPointInDegrees": lat0, "longitudeOfFirstGridPointInDegrees": lon0,
            "iDirectionIncrementInDegrees": di, "jDirectionIncrementInDegrees": di, "Ni": ni, "Nj": nj}, ni, nj


def test_slices_draw_nothing_beyond_the_mrms_grid(monkeypatch):
    # the grid ends at 60 W with rain on its last column: the slice must not smear that column east (the clipped sampling would)
    monkeypatch.setattr(fr, "BBOX", (-62.0, 44.0, -58.0, 45.0))
    meta, ni, nj = _meta(-62.0, 43.5, -60.0, 45.5)
    dbz = np.full((nj, ni), 40.0, np.float32)
    a = np.asarray(f3.slice_image(dbz, meta))[:, :, 3]
    w = a.shape[1]
    assert a[:, : int(w * 0.4)].min() > 0 and a[:, int(w * 0.6):].max() == 0


def test_volume_opacity_rises_with_reflectivity(monkeypatch):
    monkeypatch.setattr(fr, "BBOX", (-71.0, 43.0, -70.0, 44.0))
    meta, ni, nj = _meta(-71.5, 42.5, -69.5, 44.5)
    alpha = {}
    for v in (15.0, 25.0, 35.0, 45.0, 55.0):
        a = np.asarray(f3.slice_image(np.full((nj, ni), v, np.float32), meta, volume=True))[:, :, 3]
        alpha[v] = int(np.median(a))
    flat = np.asarray(f3.slice_image(np.full((nj, ni), 25.0, np.float32), meta))[:, :, 3]
    assert alpha[15.0] < 10 and alpha[55.0] >= 250                      # light rain a haze, the cores solid
    assert alpha[15.0] < alpha[25.0] < alpha[35.0] < alpha[45.0] <= alpha[55.0]
    assert int(np.median(flat)) > alpha[25.0]                           # the ground slice keeps the flat radar's own alpha


def test_tops_images_encode_decimetres_and_meet_the_ground(monkeypatch):
    monkeypatch.setattr(fr, "BBOX", (-72.0, 42.0, -68.0, 46.0))
    monkeypatch.setattr(f3, "TOPS_N", 129)
    meta, ni, nj = _meta(-73.0, 41.0, -67.0, 47.0)
    top = np.full((nj, ni), -1.0, np.float32); comp = np.full((nj, ni), -99.0, np.float32)
    top[200:400, 200:400] = 8.0; comp[200:400, 200:400] = 40.0          # one 8 km storm in the middle (rows run north → south)
    h, c = f3.tops_images(top, comp, meta)
    hh = np.asarray(h).astype(int); m = (hh[:, :, 0] * 256 + hh[:, :, 1]) * 10
    assert h.size == (129, 129) and c.size == (129, 129)
    assert abs(m.max() - 8000) <= 300                                  # metres, within the softening
    assert m[0, 0] == 0 and m[-1, -1] == 0                             # no rain: on the ground
    ca = np.asarray(c)[:, :, 3]
    assert ca[64, 64] > 200 and ca[0, 0] == 0


def test_common_stamp_is_the_newest_scan_every_level_has(monkeypatch):
    def keys(product, day):
        stamps = ["20261014-230040", "20261014-230241", "20261014-230440"]
        if product.endswith("_14.00"): stamps = stamps[:2]               # the top level is a scan behind
        return [f"CONUS/{product}/{day}/MRMS_{product}_{s}.grib2.gz" for s in stamps]
    monkeypatch.setattr(f3, "latest_keys", keys)
    assert f3.common_stamp("20261014") == datetime(2026, 10, 14, 23, 2, 41, tzinfo=timezone.utc)
    assert f3.common_stamp("20261014", datetime(2026, 10, 14, 23, 1, tzinfo=timezone.utc)) == datetime(2026, 10, 14, 23, 0, 40, tzinfo=timezone.utc)
