"""The 3D radar's data (nesurf/fetch_radar3d.py): the cube, the storm tops read from it, their colours by surface type, and how a
volume is published."""
import fcntl
import json
from datetime import datetime, timedelta, timezone

import numpy as np
from PIL import Image

from nesurf import fetch_radar as fr
from nesurf import fetch_radar3d as f3


def _meta(w, s, e, n, di=0.01):
    lon0, lat0 = w, n
    ni, nj = int(round((e - w) / di)) + 1, int(round((n - s) / di)) + 1
    return {"latitudeOfFirstGridPointInDegrees": lat0, "longitudeOfFirstGridPointInDegrees": lon0,
            "iDirectionIncrementInDegrees": di, "jDirectionIncrementInDegrees": di, "Ni": ni, "Nj": nj}, ni, nj


def test_common_stamp_is_the_newest_scan_every_level_has(monkeypatch):
    def keys(product, day, since=None):
        stamps = ["20261014-230040", "20261014-230241", "20261014-230440"]
        if product.endswith("_14.00"): stamps = stamps[:2]               # the top level is a scan behind
        return [f"CONUS/{product}/{day}/MRMS_{product}_{s}.grib2.gz" for s in stamps]
    monkeypatch.setattr(f3, "latest_keys", keys)
    assert f3.common_stamp("20261014") == datetime(2026, 10, 14, 23, 2, 41, tzinfo=timezone.utc)
    assert f3.common_stamp("20261014", datetime(2026, 10, 14, 23, 1, tzinfo=timezone.utc)) == datetime(2026, 10, 14, 23, 0, 40, tzinfo=timezone.utc)


def test_newest_stamp_looks_in_the_day_before_just_after_midnight(monkeypatch):
    asked = []
    def common(day, at=None, since=None):
        asked.append(day)
        return datetime(2026, 10, 14, 23, 58, 40, tzinfo=timezone.utc) if day == "20261014" else None
    monkeypatch.setattr(f3, "common_stamp", common)
    assert f3.newest_stamp(datetime(2026, 10, 15, 0, 1, tzinfo=timezone.utc)) == datetime(2026, 10, 14, 23, 58, 40, tzinfo=timezone.utc)
    assert asked == ["20261015", "20261014"]
    asked.clear()
    assert f3.newest_stamp(datetime(2026, 10, 15, 14, 0, tzinfo=timezone.utc)) is None and asked == ["20261015"]


def test_the_type_grid_is_the_nearest_even_minute(monkeypatch):
    def keys(product, day, since=None):
        assert product == f3.FLAG
        return [f"CONUS/{product}/{day}/MRMS_{product}_{day}-{hm}00.grib2.gz" for hm in ("1412", "1414", "1416", "1418")]
    monkeypatch.setattr(f3, "latest_keys", keys)
    t = datetime(2026, 10, 15, 14, 16, 42, tzinfo=timezone.utc)                # the mosaic posts ~40 s after the type grid
    assert f3.flag_key(t).endswith("20261015-141600.grib2.gz")
    assert f3.flag_key(t + timedelta(minutes=5)) is None                       # nothing within 150 s: no type grid (all rain)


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


def test_snow_s_tops_are_read_7_db_lower_than_rain_s():
    z = np.array([float(k) for k in f3.LEVELS_KM])
    c = np.full((len(z), 1, 2), f3.CUBE_NONE, np.float32)
    c[:, 0, 0] = c[:, 0, 1] = _column(z, [(0.5, 5.0, 15.0)])               # 15 dBZ to 5 km: light rain, or steady snow
    t = f3.top_field(c, np.array([[f3.TOP_DBZ, f3.TOP_DBZ - f3.TOP_FROZEN_DB]], np.float32))[0]
    assert t[0] == 0                                                       # as rain: under 18 dBZ, no top
    assert abs(t[1] - (5000 + (15 - 11) / (15 - f3.CUBE_NONE) * 500)) < 1  # as snow: the top where it falls below 11


def test_the_threshold_eases_from_rain_to_snow(monkeypatch):
    monkeypatch.setattr(fr, "BBOX", (-72.0, 43.0, -69.0, 45.0))
    meta, ni, nj = _meta(-73.0, 42.0, -68.0, 46.0)
    flag = np.ones((nj, ni), np.float32); flag[:, : ni // 2] = 3           # MRMS: snow west of 70.5 W, rain east of it
    thr = f3.frozen_threshold((40, 60), 44.5, -71.5, flag, meta, None)[20]
    lon = -71.5 + np.arange(60) * 0.03
    assert np.allclose(thr[lon < -70.6], f3.TOP_DBZ - f3.TOP_FROZEN_DB) and np.allclose(thr[lon > -70.4], f3.TOP_DBZ)
    assert np.all(np.diff(thr) >= 0) and len(np.unique(np.round(thr, 2))) > 3   # a ramp across the line, not a step


def _tops(monkeypatch, top, lat_n=44.5, lon_w=-71.5, flag_code=None):
    """storm_tops over a small map with the composite at 40 dBZ wherever the top field has a top (and, given a code, MRMS's
    surface type grid holding it everywhere)."""
    monkeypatch.setattr(fr, "BBOX", (-72.0, 43.0, -69.0, 45.0))
    monkeypatch.setattr(f3, "TOPS_N", 257); monkeypatch.setattr(f3, "TOPS_TEX", 257)
    meta, ni, nj = _meta(-73.0, 42.0, -68.0, 46.0)
    comp = np.full((nj, ni), -99.0, np.float32)
    rr, cc = np.nonzero(top > 0)
    for r, c in zip(rr, cc):                                                # the composite under each top cell (3 × 3 of 0.01 degree)
        j = int(round((46.0 - (lat_n - r * 0.03)) / 0.01)); i = int(round((lon_w + c * 0.03 + 73.0) / 0.01))
        comp[j - 1:j + 2, i - 1:i + 2] = 40.0
    flag = np.full((nj, ni), flag_code, np.float32) if flag_code is not None else None
    return f3.storm_tops(top, lat_n, lon_w, comp, meta, flag)


def test_storm_tops_keep_the_measured_top_and_ease_to_the_ground(monkeypatch):
    top = np.zeros((40, 60), np.float32)
    top[15:25, 20:40] = 6000.0; top[19:21, 29:31] = 12000.0               # steady rain at 6 km round a 12 km core
    h, c = _tops(monkeypatch, top)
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
    _, c = _tops(monkeypatch, top)
    rgb = np.asarray(c)[:, :, :3].astype(int).sum(-1)
    lat_px = lambda lat: int(round((45.0 - lat) / 2.0 * 256)); lon_px = lambda lon: int(round((lon + 72.0) / 3.0 * 256))
    lat0, lon0, d = 44.5 - 20 * 0.03, -71.5 + 30 * 0.03, 0.15
    wsw, ene = rgb[lat_px(lat0 - d / 3), lon_px(lon0 - d)], rgb[lat_px(lat0 + d / 3), lon_px(lon0 + d)]
    assert wsw > ene + 60                                                  # the slope facing the sun is the bright one


def test_a_snowstorm_s_tops_are_the_snow_key_not_cloud_white(monkeypatch):
    top = np.zeros((40, 60), np.float32)
    top[5:35, 10:50] = 5000.0                                              # a wide flat 5 km top, 40 dBZ under it
    centre = (int(round((45.0 - (44.5 - 20 * 0.03)) / 2.0 * 256)), int(round((-71.5 + 30 * 0.03 + 72.0) / 3.0 * 256)))
    snow = np.asarray(_tops(monkeypatch, top, flag_code=3)[1])[centre][:3].astype(float)     # MRMS: snow
    rain = np.asarray(_tops(monkeypatch, top, flag_code=1)[1])[centre][:3].astype(float)     # MRMS: rain
    key = lambda stops: fr.ramp(stops, np.array([40.0]))[0][0]
    assert np.abs(snow - key(fr.SNOW)).max() < 6                          # a flat top in full sun: the snow key's own colour
    assert np.abs(rain - key(fr.RAIN)).max() < 6                          # and rain's, as before


def _flat(n=200, m=300):
    """metres per column (each row) and per row for a texture-like grid about 1 km a point"""
    return np.full(n, 1000.0), 1000.0


def test_a_flat_top_in_full_sun_keeps_the_key_colour():
    ex = np.full((200, 300), 15000.0, np.float32)                         # a wide flat top (as drawn)
    mx, my = _flat()
    light, sunny = f3.tops_light(ex, mx, my)
    assert abs(light[100, 150] - 1) < 0.01
    rgb = np.full((1, 1, 3), [19.0, 151.0, 42.0])                         # a green of the key
    out = f3.shade_tops(rgb, f3.tops_glow(np.array([[22.0]])), light[100:101, 150:151], sunny[100:101, 150:151])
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
    out = f3.shade_tops(rgb, f3.tops_glow(np.array([[51.0, 30.0]])), light, sunny)
    assert np.abs(out[0, 0] - rgb[0, 0]).max() < 1                         # the core glows: its own colour
    assert out[0, 1].sum() < rgb[0, 1].sum() * 0.7                        # lighter rain in the same shadow is shaded


def test_heavy_snow_glows_where_rain_as_heavy_would_not():
    g = f3.tops_glow(np.array([[34.0, 34.0, 20.0]]), np.array([[1.0, 0.0, 1.0]]))[0]
    assert g[0] == 1 and g[1] == 0 and g[2] == 0                           # 34 dBZ: deep in the snow key, still green in rain's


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


def test_tops_colour_takes_the_snow_mix_and_ice_keys_throughout():
    dz = np.array([[3.0, 12.0, 25.0, 40.0]])
    one, none = np.ones(dz.shape), np.zeros(dz.shape)
    for stops, shares in ((fr.SNOW, (one, none, none)), (fr.MIX, (none, one, none)), (fr.ICE, (none, none, one))):
        c = f3.tops_colour(dz, *shares)[0]
        want = fr.ramp(stops, np.maximum(dz, stops[0][0]))[0][0]            # under the key's first stop: its lightest colour
        assert np.abs(c - want).max() < 1e-6
    half = f3.tops_colour(dz, 0.5 * one, none, none)[0]
    assert np.abs(half - (f3.tops_colour(dz)[0] + f3.tops_colour(dz, one, none, none)[0]) / 2).max() < 1e-6   # a rain/snow line blends


def test_type_shares_put_ice_over_mix_over_snow():
    lats, lons = np.linspace(44.0, 43.0, 30), np.linspace(-71.0, -70.0, 30)
    glat, glon = np.arange(42.5, 44.6, fr.PTYPE_RES), np.arange(-71.5, -69.4, fr.PTYPE_RES)
    m = lambda: np.zeros((len(glat), len(glon)), np.uint8)
    types = {"lat": glat, "lon": glon, "csnow": m(), "cicep": m(), "cfrzr": m(), "crain": m()}
    types["csnow"][:] = 1; types["cfrzr"][:, glon > -70.5] = 1              # HRRR: snow everywhere, freezing rain in the east
    snow, mix, ice = f3.type_shares(None, types, lats, lons)
    assert snow[:, :5].min() > 0.99 and ice[:, -5:].min() > 0.99 and snow[:, -5:].max() < 0.01
    assert np.all(snow + mix + ice <= 1 + 1e-6)
    f = np.full((30, 30), 1.0); f[:, :15] = 3                               # MRMS alone: snow in the west half, rain in the east
    snow, mix, ice = f3.type_shares(f, None, lats, lons)
    assert snow[:, :10].min() > 0.99 and snow[:, -10:].max() == 0 and not mix.any() and not ice.any()


def _publish_setup(monkeypatch, tmp_path):
    """publish() over a small map from made-up MRMS grids: rain to 8 km in a disc, 40 dBZ; returns the stamps' setter."""
    monkeypatch.setattr(fr, "BBOX", (-72.0, 43.0, -69.0, 45.0))
    monkeypatch.setattr(f3, "TOPS_N", 129); monkeypatch.setattr(f3, "TOPS_TEX", 129)
    monkeypatch.setattr(f3, "OUT", tmp_path); monkeypatch.setattr(f3, "AT", None); monkeypatch.setattr(f3, "SCRATCH_DIR", tmp_path / "scratch")
    meta, ni, nj = _meta(-73.0, 42.0, -68.0, 46.0)
    jj, ii = np.mgrid[:nj, :ni]
    disc = np.hypot(jj - 200, ii - 250) < 40
    def read_grid(key):
        if "Composite" in key: return np.where(disc, 40.0, -99.0), meta
        km = float(key.split("MergedReflectivityQC_")[1][:5])
        return np.where(disc & (km <= 8.0), 40.0, -99.0), meta
    monkeypatch.setattr(f3, "read_grid", read_grid)
    monkeypatch.setattr(f3, "flag_key", lambda t: None)
    monkeypatch.setattr(fr, "hrrr_ptype_masks", lambda *a, **k: None)
    now = {}
    monkeypatch.setattr(f3, "newest_stamp", lambda at=None: now["t"])
    return now


def test_publish_replaces_the_index_last_and_keeps_the_previous_volume(monkeypatch, tmp_path):
    now = _publish_setup(monkeypatch, tmp_path)
    (tmp_path / "README.txt").write_text("not the worker's")
    t0 = datetime(2026, 10, 15, 14, 16, 42, tzinfo=timezone.utc)
    files = []
    for k in range(3):
        now["t"] = t0 + timedelta(minutes=2 * k)
        assert f3.publish() == 1
        doc = json.loads((tmp_path / "index.json").read_text())
        assert doc["valid_time"] == now["t"].strftime("%Y-%m-%dT%H:%M:%SZ") and doc["rev"] == f3.INDEX_REV
        files.append(f3.files_of(doc))
        assert all((tmp_path / f).exists() for f in files[-1]) and len(files[-1]) == 2
        assert max(t for _, _, t in doc["tallest"]) >= 8000
    assert all((tmp_path / f).exists() for f in files[1])                  # the volume before stays for maps that just read its index
    assert not any((tmp_path / f).exists() for f in files[0])               # the one before that goes
    assert (tmp_path / "README.txt").exists() and not list(tmp_path.glob("*.tmp"))
    mtime = (tmp_path / "index.json").stat().st_mtime_ns
    assert f3.publish() == 0 and (tmp_path / "index.json").stat().st_mtime_ns == mtime   # the same scan is not built again
    h = np.asarray(Image.open(tmp_path / sorted(files[-1])[1])).astype(int)               # *.tops.h.png
    assert ((h[:, :, 0] * 256 + h[:, :, 1]) * 10 - f3.TOPS_UNDER_M).max() > 7000


def test_one_run_at_a_time_per_folder(monkeypatch, tmp_path):
    _publish_setup(monkeypatch, tmp_path)
    monkeypatch.setattr(f3, "publish", lambda: 1)
    (tmp_path / "scratch").mkdir()
    with (tmp_path / "scratch" / f"radar3d-{tmp_path.name}.lock").open("w") as held:
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert f3.run_once() == 0                                          # another run holds this folder
    assert f3.run_once() == 1
