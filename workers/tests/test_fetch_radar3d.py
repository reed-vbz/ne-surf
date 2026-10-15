"""The 3D radar's data (nesurf/fetch_radar3d.py): slices on the flat radar's rows, the volume's opacity rule, the echo-top images."""
from datetime import datetime, timezone

import numpy as np
from PIL import Image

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


def test_cube_levels_average_reflectivity_not_decibels(monkeypatch):
    monkeypatch.setattr(fr, "BBOX", (-71.0, 43.0, -70.0, 44.0))
    monkeypatch.setattr(f3, "CUBE_EAST", -70.94)
    meta, ni, nj = _meta(-71.0, 43.0, -70.0, 44.0)
    dbz = np.full((nj, ni), -99.0, np.float32)
    dbz[1, 1] = 50.0                                                    # one 50 dBZ cell in the first 3 × 3 block, the rest beam-but-empty
    dbz[:3, 3:6] = -999.0                                               # the second block: no beam at all
    lvl, lat_n, lon_w = f3.cube_level(dbz, meta)
    assert abs(lvl[0, 0] - (50 - 10 * np.log10(9))) < 0.01              # Z averaged: 50 dBZ over 9 cells = 40.5 dBZ (not 50/9)
    assert lvl[0, 1] == f3.NO_BEAM and lvl[1, 0] == f3.CUBE_NONE
    assert abs(lat_n - 43.99) < 1e-9 and abs(lon_w - -70.99) < 1e-9     # the first block's centre cell


def test_fill_down_carries_rain_only_through_levels_no_beam_reached():
    c = np.full((14, 1, 4), f3.CUBE_NONE, np.float32)                  # levels 0.5 to 7 km
    c[:2, 0, 0] = f3.NO_BEAM; c[2, 0, 0] = 30.0                         # the beam's lowest level (1.5 km) holds rain
    c[3, 0, 1] = 40.0                                                   # an anvil over levels a beam found empty
    c[:, 0, 2] = f3.NO_BEAM                                             # nothing reached at all
    c[:11, 0, 3] = f3.NO_BEAM; c[11:, 0, 3] = 34.0                      # first reached at 6 km, far from every radar
    f = f3.fill_down(c)
    assert list(f[:3, 0, 0]) == [30.0, 30.0, 30.0]
    assert list(f[:5, 0, 1]) == [f3.CUBE_NONE] * 3 + [40.0, f3.CUBE_NONE]
    assert np.all(f[:, 0, 2] == f3.CUBE_NONE)
    assert np.all(f[:, 0, 3] == f3.CUBE_NONE)                           # its height is not measured: left to the flat radar


def _edges(tri):
    e = np.sort(np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]]), axis=1)
    _, n = np.unique(e, axis=0, return_counts=True)
    return n


def test_isosurface_of_a_ball_is_closed_round_and_faces_out():
    z = np.array([0, .5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10.])  # uneven levels, as MRMS's
    y = -np.arange(24) * 0.5                                            # rows run north → south
    x = np.arange(26) * 0.5
    c = np.array([4.0, -5.8, 6.1])                                      # (z, y, x)
    Z, Y, X = np.meshgrid(z, y, x, indexing="ij")
    v = 3.37 - np.sqrt((Z - c[0]) ** 2 + (Y - c[1]) ** 2 + (X - c[2]) ** 2)
    verts, nrm, tri = f3.isosurface(v, z, y, x, 0.0)
    pos = np.stack([np.interp(verts[:, 2], np.arange(26), x), np.interp(verts[:, 1], np.arange(24), y), np.interp(verts[:, 0], np.arange(15), z)], -1)
    r = np.linalg.norm(pos - c[::-1], axis=1)
    assert len(tri) > 500 and np.all(np.abs(r - 3.37) < 0.12)            # on the sphere, within the grid's linear interpolation
    assert np.all(_edges(tri) == 2)                                     # closed: every edge between exactly two triangles
    out = (pos - c[::-1]) / r[:, None]
    assert np.all((nrm * out).sum(1) > 0.9)                             # normals point out
    a, b, d = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    face = np.cross(b - a, d - a); big = np.linalg.norm(face, axis=1) > 1e-6
    assert np.all(((face * ((a + b + d) / 3 - c[::-1])).sum(1))[big] > 0)  # wound counter-clockwise seen from outside


def test_rings_close_around_a_round_echo():
    j, i = np.mgrid[0:40, 0:50]
    v = 50 - 3.0 * np.sqrt((j - 19.3) ** 2 + (i - 24.6) ** 2)             # 50 dBZ at the centre, 20 dBZ ten cells out
    s = f3.rings(v, 20.0)
    r = np.sqrt((s[..., 0] - 19.3) ** 2 + (s[..., 1] - 24.6) ** 2)
    assert len(s) > 40 and np.all(np.abs(r - 10) < 0.1)
    _, n = np.unique(np.round(s.reshape(-1, 2), 4), axis=0, return_counts=True)
    assert np.all(n == 2)                                               # one closed loop: every end meets the next segment's start
    assert len(f3.rings(v, 60.0)) == 0


def test_rings_join_a_saddle_by_the_cell_mean():
    v = np.array([[30.0, 10.0], [10.0, 30.0]])                         # two high corners across a cell (mean 20): case 5
    near = lambda s: sorted(tuple(np.round(seg.mean(0)).astype(int)) for seg in s)   # the corner each segment cuts off
    assert near(f3.rings(v, 15.0)) == [(0, 1), (1, 0)]                  # mean above: the high corners join, the low ones are cut off
    assert near(f3.rings(v, 22.0)) == [(0, 0), (1, 1)]                  # mean below: each high corner is its own island


def test_cube_products_write_shells_rings_and_the_cube_picture(monkeypatch, tmp_path):
    import gzip, json
    monkeypatch.setattr(f3, "OUT", tmp_path)
    L, R, C = len(f3.LEVELS_KM), 30, 31
    k, j, i = np.meshgrid(np.arange(L), np.arange(R), np.arange(C), indexing="ij")
    cube = (55 - 2.5 * np.sqrt((j - 14.2) ** 2 + (i - 15.1) ** 2) - 2.0 * k).astype(np.float32)   # a cone: 55 dBZ low, weaker up and out
    cube[:2, :, :5] = f3.NO_BEAM                                                    # the lowest levels unreached on the west side
    made = f3.cube_products(cube, 44.0, -71.0, "T")
    json.dumps(made)
    w, s, e, n, z0, z1 = made["box"]
    for sh in made["shells"]:
        raw = gzip.decompress((tmp_path / sh["file"]).read_bytes())
        nv, nt = sh["vertices"], sh["triangles"]
        off = nv * 6 + nv * 3; off += -off % 4
        assert len(raw) == off + nt * 12 and off % 4 == 0                          # the triangles start on a 4-byte boundary
        if nt:
            q = np.frombuffer(raw[: nv * 6], "<u2").reshape(-1, 3).astype(float) / 65535
            lon, lat = w + q[:, 0] * (e - w), s + q[:, 1] * (n - s)
            assert lon.min() > -71.1 and lon.max() < -71.0 + C * 0.03 and lat.max() < 44.05
            assert np.frombuffer(raw[off:], "<u4").max() < nv
    assert made["shells"][0]["triangles"] > made["shells"][1]["triangles"] > 0      # 36 dBZ wraps more than 45
    assert sum(g["count"] for g in made["rings"]["groups"]) * 8 == len(gzip.decompress((tmp_path / made["rings"]["file"]).read_bytes()))
    pic = np.asarray(Image.open(tmp_path / made["cube"]["file"]))
    assert pic.shape == (L * R, C) and pic[14, 15] == round(cube[0, 14, 15] * f3.CUBE_ATLAS_SCALE)   # grey = dBZ × 3, level by level
    assert pic[R + 14, 2] == pic[2 * R + 14, 2]                                     # the unreached low levels carry the first reached one


def test_tallest_reads_where_the_rain_falls_below_18_dbz():
    L = len(f3.LEVELS_KM)
    z = np.array([float(k) for k in f3.LEVELS_KM])
    c = np.full((L, 40, 60), f3.CUBE_NONE, np.float32)
    c[:, 10, 10] = np.where(z <= 12.0, 40.0, f3.CUBE_NONE)                   # a 40 dBZ column to 12 km, nothing over it
    c[:, 10, 10][z == 13.0] = 0.0                                          # 13 km holds 0 dBZ: the top is 18/40 of the way to it
    c[:, 12, 12] = np.where(z <= 9.0, 30.0, f3.CUBE_NONE)                  # a lower storm next to it (60 km rule: not labelled)
    c[:, 30, 50] = np.where(z <= 10.0, 25.0, f3.CUBE_NONE)                 # another storm far away
    c[:, 35, 5] = np.where(z <= 6.0, 30.0, f3.CUBE_NONE)                   # steady rain: under 8 km, not labelled
    c[:, 5, 40] = np.where((z >= 10.0) & (z <= 15.0), 24.0, f3.CUBE_NONE)  # an echo 10-15 km up with nothing under it: no storm top
    t = f3.tallest(c, 45.0, -72.0)
    assert [x[:2] for x in t] == [[-71.7, 44.7], [-70.5, 44.1]]
    assert t[0][2] == round(12000 + (40 - 18) / 40 * 1000, -2) and t[1][2] >= 10000
