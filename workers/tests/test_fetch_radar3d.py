"""The 3D radar's data (nesurf/fetch_radar3d.py): slices on the flat radar's rows, the volume's opacity rule, the cube and what is
cut from it (shells, rings, storm tops)."""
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
    t = f3.tallest(f3.top_field(c), 45.0, -72.0)
    assert [x[:2] for x in t] == [[-71.7, 44.7], [-70.5, 44.1]]
    assert t[0][2] == round(12000 + (40 - 18) / 40 * 1000, -2) and t[1][2] >= 10000


def _column(z, spans):
    """One column's dBZ at the levels z (km): `spans` of (from km, to km, dBZ), no echo elsewhere."""
    v = np.full(len(z), f3.CUBE_NONE, np.float32)
    for lo, hi, dbz in spans: v[(z >= lo) & (z <= hi)] = dbz
    return v


def test_top_field_follows_the_rain_up_from_near_the_ground():
    z = np.array([float(k) for k in f3.LEVELS_KM])
    c = np.full((len(z), 1, 6), f3.CUBE_NONE, np.float32)
    c[:, 0, 0] = _column(z, [(0.5, 7.0, 30.0)])                             # rain to 7 km, none at 7.5
    c[:, 0, 1] = _column(z, [(0.5, 4.0, 30.0), (9.0, 14.0, 30.0)])         # an anvil apart from it, higher up: not its top
    c[:, 0, 2] = _column(z, [(6.0, 12.0, 40.0)])                           # an echo aloft with nothing under it
    c[:, 0, 3] = _column(z, [(0.5, 0.5, 25.0), (2.0, 8.0, 35.0)])          # dry air under the cloud: the rain starts again low down
    c[:, 0, 4] = _column(z, [(0.5, 19.0, 45.0)])                           # to the top level
    c[:, 0, 5] = _column(z, [(0.5, 9.0, 10.0)])                            # light rain under 18 dBZ: no top
    t = f3.top_field(c)[0]
    across = lambda dbz: (dbz - 18) / (dbz - f3.CUBE_NONE) * 500           # linear from the last level with rain to the next (no echo)
    assert abs(t[0] - (7000 + across(30))) < 1
    assert abs(t[1] - (4000 + across(30))) < 1
    assert t[2] == 0 and t[5] == 0
    assert abs(t[3] - (8000 + across(35))) < 1
    assert t[4] == 19000


def _tops(monkeypatch, top, lat_n=44.5, lon_w=-71.5):
    """storm_tops over a small map with the composite at 40 dBZ wherever the top field has a top."""
    monkeypatch.setattr(fr, "BBOX", (-72.0, 43.0, -69.0, 45.0))
    monkeypatch.setattr(f3, "TOPS_N", 257); monkeypatch.setattr(f3, "TOPS_TEX", 257)
    meta, ni, nj = _meta(-73.0, 42.0, -68.0, 46.0)
    comp = np.full((nj, ni), -99.0, np.float32)
    rr, cc = np.nonzero(top > 0)
    for r, c in zip(rr, cc):                                                # the composite under each top cell (3 × 3 of 0.01 degree)
        j = int(round((46.0 - (lat_n - r * 0.03)) / 0.01)); i = int(round((lon_w + c * 0.03 + 73.0) / 0.01))
        comp[j - 1:j + 2, i - 1:i + 2] = 40.0
    return f3.storm_tops(top, lat_n, lon_w, comp, meta)


def test_storm_tops_keep_the_measured_top_and_ease_to_the_ground(monkeypatch):
    top = np.zeros((40, 60), np.float32)
    top[15:25, 20:40] = 6000.0; top[19:21, 29:31] = 12000.0               # steady rain at 6 km round a 12 km core
    h, c, _ = _tops(monkeypatch, top)
    lat_px = lambda lat: int(round((45.0 - lat) / 2.0 * 256))
    lon_px = lambda lon: int(round((lon + 72.0) / 3.0 * 256))
    m = (np.asarray(h).astype(int)[:, :, 0] * 256 + np.asarray(h).astype(int)[:, :, 1]) * 10 - f3.TOPS_UNDER_M   # as radar3d.ts decodes
    assert h.size == (257, 257) and c.size == (257, 257)
    assert abs(m.max() - 12000) <= 0.05 * 12000                            # the core's top, not softened away
    assert abs(m[lat_px(44.5 - 16 * 0.03), lon_px(-71.5 + 25 * 0.03)] - 6000) <= 10   # the steady rain's top, as measured
    assert m[0, 0] == -f3.TOPS_UNDER_M and m[-1, -1] == -f3.TOPS_UNDER_M     # no rain: under the map
    a = np.asarray(c)[:, :, 3]
    assert a[128, 96:141].min() == 255 and a[0, 0] == 0                    # solid over the storm (x 94-142), nothing far from it
    # the edge eases down: a few kilometres out the surface is lower than at the rain's edge and reaches the ground
    row = lat_px(44.5 - 20 * 0.03)
    edge, out1, out2 = (m[row, lon_px(-71.5 + 19.5 * 0.03 - d)] for d in (0.0, 0.03, 0.12))
    assert edge > out1 > 0 > out2


def test_storm_tops_light_from_the_west_south_west(monkeypatch):
    top = np.zeros((40, 60), np.float32)
    yy, xx = np.mgrid[:40, :60]
    top[:] = np.clip(9000 - 600 * np.hypot(yy - 20, xx - 30), 0, None)     # a round 9 km dome
    _, c, _ = _tops(monkeypatch, top)
    rgb = np.asarray(c)[:, :, :3].astype(int).sum(-1)
    lat_px = lambda lat: int(round((45.0 - lat) / 2.0 * 256)); lon_px = lambda lon: int(round((lon + 72.0) / 3.0 * 256))
    lat0, lon0, d = 44.5 - 20 * 0.03, -71.5 + 30 * 0.03, 0.15
    wsw, ene = rgb[lat_px(lat0 - d / 3), lon_px(lon0 - d)], rgb[lat_px(lat0 + d / 3), lon_px(lon0 + d)]
    assert wsw > ene + 60                                                  # the slope facing the sun is the bright one


def _flat(n=200, m=300):
    """metres per column (each row) and per row for a texture-like grid about 1 km a point"""
    return np.full(n, 1000.0), 1000.0


def test_a_flat_top_in_full_sun_keeps_the_key_colour():
    ex = np.full((200, 300), 15000.0, np.float32)                         # a wide flat top (as drawn)
    mx, my = _flat()
    light, sunny = f3.tops_light(ex, mx, my)
    assert abs(light[100, 150] - 1) < 0.01
    rgb = np.full((1, 1, 3), [19.0, 151.0, 42.0])                         # a green of the key
    out = f3.shade_tops(rgb, np.array([[22.0]]), light[100:101, 150:151], sunny[100:101, 150:151])
    assert np.abs(out - rgb).max() < 2


def test_a_tower_casts_its_shadow_away_from_the_sun():
    ex = np.full((200, 300), 15000.0, np.float32)                         # a flat top (as drawn) …
    ex[95:105, 145:155] = 40000.0                                          # … with a tower 25 km over it
    mx, my = _flat()
    light, _ = f3.tops_light(ex, mx, my)
    az = np.radians(f3.TOPS_LIGHT[0])
    at = lambda km: (int(round(100 - km * np.cos(az))), int(round(150 + km * np.sin(az))))   # km toward the sun: rows north → south
    away, toward = at(-14), at(14)                                         # 14 km from the tower's edge, away from the sun and toward it
    assert light[away] < 0.75 and light[toward] > 0.97


def test_a_core_keeps_its_colour_in_shadow():
    rgb = np.full((1, 2, 3), [193.0, 34.0, 1.0])                          # the key's red (51 dBZ)
    light, sunny = np.array([[0.5, 0.5]], np.float32), np.array([[0.0, 0.0]], np.float32)   # in a shadow
    out = f3.shade_tops(rgb, np.array([[51.0, 30.0]]), light, sunny)
    assert np.abs(out[0, 0] - rgb[0, 0]).max() < 1                         # the core glows: its own colour
    assert out[0, 1].sum() < rgb[0, 1].sum() * 0.7                        # lighter rain in the same shadow is shaded


def test_storm_tops_lines_every_10000_feet_on_the_measured_tops(monkeypatch):
    top = np.zeros((40, 60), np.float32)
    yy, xx = np.mgrid[:40, :60]
    top[:] = np.clip(9000 - 600 * np.hypot(yy - 20, xx - 30), 0, None)     # 9 km dome: crosses 6096 m, not 9144
    _, _, lines = _tops(monkeypatch, top)
    assert [ft for ft, _ in lines] == [20000]                               # from 20,000 ft: the 10,000 ft line only traced the rain's edge
    for ft, sg in lines:
        d = np.hypot((sg[..., 1] - (44.5 - 20 * 0.03)) / 0.03, (sg[..., 0] - (-71.5 + 30 * 0.03)) / 0.03)
        want = (9000 - ft * 0.3048) / 600                                  # the dome's radius at that height, in cells
        assert abs(np.median(d) - want) < 0.6


def test_soften_tops_smooths_small_differences_and_keeps_towers():
    rng = np.random.default_rng(1)
    top = (6000 + rng.normal(0, 400, (40, 60))).astype(np.float32)        # steady rain: tops 6 km, each cell a little different
    top[19:21, 29:31] = 12000.0                                            # a 12 km core, 6 km wide
    top[:, :5] = 0                                                         # no rain along the west
    soft = f3.soften_tops(top)
    calm = (slice(5, 15), slice(10, 50))
    assert soft[calm].std() < top[calm].std() / 2                          # the small differences smooth out
    assert soft[19:21, 29:31].min() > 11_900                              # the tower keeps its top
    assert (soft[:, :5] == 0).all() and abs(soft[:, 5:8].mean() - 6000) < 200   # nothing where there is no rain; the edge does not sag


def test_tops_colour_is_cloud_white_until_the_rain_is_heavy():
    dz = np.array([[10.0, 25.0, 34.5, 40.0, 55.0]])
    c = f3.tops_colour(dz)[0]
    key = lambda d: fr.ramp(fr.RAIN, np.array([d]))[0][0]
    assert np.abs(c[0] - np.array(f3.TOPS_CLOUD)).max() < 1 and np.abs(c[1] - np.array(f3.TOPS_CLOUD)).max() < 1
    assert np.abs(c[3] - key(40.0)).max() < 1 and np.abs(c[4] - key(55.0)).max() < 1   # heavy rain: the flat radar's own colours
    lum = lambda x: x @ np.array([0.299, 0.587, 0.114])
    assert lum(c[2]) >= lum(key(36.5)) - 1                                 # white into the key's yellow, never through its dark greens
