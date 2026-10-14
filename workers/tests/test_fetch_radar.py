"""fetch_radar: The Weather Channel ramps (rain, ice, mix, snow), the HRRR type masks, the whole-map extent, soft edges, the storm-motion
estimate, echoes without a type flag, and Environment Canada's composite beyond the MRMS grid."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np

from nesurf import fetch_radar as fr


def blob(w: int, h: int, cx: float, cy: float, r: float = 12.0, peak: float = 200.0) -> np.ndarray:
    yy, xx = np.indices((h, w))
    return (peak * np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r))).astype(np.float32)


def test_shift_between_recovers_a_known_move_to_a_fraction_of_a_pixel():
    a = blob(200, 160, 60.0, 80.0) + blob(200, 160, 140.0, 50.0)
    b = blob(200, 160, 67.3, 77.6) + blob(200, 160, 147.3, 47.6)   # everything 7.3 east, 2.4 north (up the image)
    dx, dy = fr.shift_between(a, b)
    assert abs(dx - 7.3) < 0.15 and abs(dy + 2.4) < 0.15


def test_shift_between_refuses_empty_or_implausible_fields():
    a = blob(200, 160, 60.0, 80.0)
    assert fr.shift_between(a, np.zeros_like(a)) is None          # nothing to match against
    far = blob(200, 160, 60.0 + fr.MOTION_MAX * 2, 80.0)
    assert fr.shift_between(a, far) is None                        # a jump no storm makes in the baseline


def test_motion_per_step_scales_the_field_shift_to_image_pixels_per_two_minutes():
    t0 = datetime(2026, 10, 14, 3, 0, tzinfo=timezone.utc)
    assert fr.motion_per_step((7.5, -3.0), t0, t0 + timedelta(minutes=30)) == [round(7.5 * fr.MOTION_DOWN / 15, 2), round(-3.0 * fr.MOTION_DOWN / 15, 2)]
    assert fr.motion_per_step(None, t0, t0 + timedelta(minutes=30)) is None
    assert fr.motion_per_step((1.0, 1.0), t0, t0) is None


def test_frame_names_carry_the_render_revision_and_round_trip():
    t = datetime(2026, 10, 14, 3, 24, 39, tzinfo=timezone.utc)
    name = fr.frame_name(t)
    assert name.endswith(f".r{fr.RENDER_REV}.png") and fr.frame_time(name) == t


def test_render_paints_the_weather_channel_rain_and_snow_over_the_whole_map():
    # a 0.01° grid covering BBOX with a margin, as MRMS does; rain in the west, snow in the east
    w, s, e, n = fr.BBOX
    di = 0.01
    lon0, lat0 = w - 0.5, n + 0.5
    ni, nj = int(round((e - w + 1.0) / di)), int(round((n - s + 1.0) / di))
    meta = {"latitudeOfFirstGridPointInDegrees": lat0, "longitudeOfFirstGridPointInDegrees": lon0,
            "iDirectionIncrementInDegrees": di, "jDirectionIncrementInDegrees": di, "Ni": ni, "Nj": nj}
    dbz = np.full((nj, ni), -99.0, dtype=np.float32)
    flag = np.zeros((nj, ni), dtype=np.int16)
    dbz[:, : ni // 2] = 20.0; flag[:, : ni // 2] = 1          # rain
    dbz[:, ni // 2:] = 30.0; flag[:, ni // 2:] = 3            # moderate snow
    img = np.asarray(fr.render(dbz, flag, meta))
    assert img.shape[1] == int(round((e - w) / di)) * fr.SCALE   # the frame spans the whole BBOX
    r, g, b, a = img[img.shape[0] // 2, 10]
    assert a == 255 and g > r + 60 and g > b + 60             # rain is the key's green, solid like the original
    h, w = img.shape[:2]
    block = img[h // 2 : h // 2 + 6, w - 12 : w - 6].reshape(-1, 4)   # a 6 × 6 patch of the snow
    assert (block[:, 3] == 255).all()
    assert (block[:, 2] > block[:, 0] + 40).all() and (block[:, 1] > block[:, 0] + 20).all()   # cyan-teal, never a rain green
    assert len({tuple(px) for px in block}) == 1              # flat: no texture
    assert [c[1] for c in fr.RAIN][:3] == [(0x65, 0xea, 0x67), (0x5c, 0xe1, 0x5d), (0x4d, 0xd1, 0x52)]   # the sampled key, verbatim


def test_ice_and_mix_come_from_the_hrrr_type_masks():
    w, s, e, n = -71.0, 43.0, -70.0, 44.0
    meta, ni, nj = _meta(w, s, e, n)
    dbz = np.full((nj, ni), 25.0, dtype=np.float32); flag = np.ones((nj, ni), dtype=np.int16)
    lat = np.arange(s, n + fr.PTYPE_RES / 2, fr.PTYPE_RES); lon = np.arange(w, e + fr.PTYPE_RES / 2, fr.PTYPE_RES)
    z = np.zeros((len(lat), len(lon)), np.uint8)
    cfrzr, cicep, csnow, crain = z.copy(), z.copy(), z.copy(), z.copy()
    cfrzr[:, : len(lon) // 3] = 1                                     # freezing rain in the west third
    cicep[:, len(lon) // 3 : 2 * len(lon) // 3] = 1                   # sleet in the middle third
    crain[:, 2 * len(lon) // 3 :] = 1                                 # plain rain in the east third
    types = {"key": np.array("x"), "valid": np.array("2026-10-14T03:00:00Z"), "lat": lat, "lon": lon, "csnow": csnow, "cicep": cicep, "cfrzr": cfrzr, "crain": crain}
    import contextlib
    with contextlib.ExitStack() as st:
        import unittest.mock as um
        st.enter_context(um.patch.object(fr, "BBOX", (w, s, e, n)))
        img = np.asarray(fr.render(dbz, flag, meta, types))
    row = img[img.shape[0] // 2]
    west, mid, east = row[row.shape[0] // 6], row[row.shape[0] // 2], row[5 * row.shape[0] // 6]
    assert west[2] > west[1] + 40 and west[0] > west[1]                # ice: purple (blue and red over green)
    assert mid[0] > mid[1] + 60 and mid[2] > mid[1] + 20               # mix: pink
    assert east[1] > east[0] + 60                                      # rain: green
    assert np.asarray(fr.render(dbz, flag, meta, None))[img.shape[0] // 2, row.shape[0] // 6][1] > 100   # no masks: everything rain


def test_ptype_candidates_prefer_the_nearest_valid_hour_and_the_analysis():
    now = datetime(2026, 10, 14, 0, 20, tzinfo=timezone.utc)
    c = fr.ptype_candidates(now)
    assert c[0] == (datetime(2026, 10, 14, 0, tzinfo=timezone.utc), 0)        # 00Z analysis, valid 00Z
    assert c[1] == (datetime(2026, 10, 13, 23, tzinfo=timezone.utc), 1)       # 23Z + 1 h, also valid 00Z
    assert c[2] == (datetime(2026, 10, 13, 23, tzinfo=timezone.utc), 0)       # then the hour before
    assert all(cy + timedelta(hours=f) <= now + timedelta(minutes=30) for cy, f in c)
    later = fr.ptype_candidates(datetime(2026, 10, 14, 0, 40, tzinfo=timezone.utc))
    assert later[0] == (datetime(2026, 10, 14, 0, tzinfo=timezone.utc), 1)    # 00Z + 1 h, valid 01Z, is nearer at 00:40


def _meta(w: float, s: float, e: float, n: float, di: float = 0.01) -> tuple[dict, int, int]:
    lon0, lat0 = w - 0.5, n + 0.5
    ni, nj = int(round((e - w + 1.0) / di)), int(round((n - s + 1.0) / di))
    return ({"latitudeOfFirstGridPointInDegrees": lat0, "longitudeOfFirstGridPointInDegrees": lon0,
             "iDirectionIncrementInDegrees": di, "jDirectionIncrementInDegrees": di, "Ni": ni, "Nj": nj}, ni, nj)


def test_render_edges_are_soft_not_stair_steps(monkeypatch):
    # a small box so the test is quick: rain that stops dead at a column, and rain whose type grid says "nothing" past a column
    monkeypatch.setattr(fr, "BBOX", (-71.0, 43.0, -70.0, 44.0))
    meta, ni, nj = _meta(*fr.BBOX)
    dbz = np.full((nj, ni), -99.0, dtype=np.float32); dbz[:, : ni // 2] = 30.0
    flag = np.ones((nj, ni), dtype=np.int16)
    a = np.asarray(fr.render(dbz, flag, meta))[:, :, 3]
    row = a[a.shape[0] // 2]
    plateau = row[: a.shape[1] // 4].max()
    between = {int(v) for v in row if 0 < v < plateau}
    # the edge steps down through at least one in-between alpha (the map's linear filter then spreads it over two cells),
    # never straight from solid to nothing as the nearest-cell cut did
    assert plateau > 200 and len(between) >= 1 and all(40 < v < 230 for v in between)
    dbz[:] = 30.0; flag[:, ni // 2:] = 0                   # same, but it is the type grid that ends the rain
    a2 = np.asarray(fr.render(dbz, flag, meta))[:, :, 3]
    row2 = a2[a2.shape[0] // 2]
    assert row2[: 10].min() > 200 and row2[-10:].max() == 0
    assert len({int(v) for v in row2 if 0 < v < row2.max()}) >= 1


def test_an_echo_where_the_type_product_has_no_coverage_still_draws_as_rain(monkeypatch):
    # east of about 61 W the PrecipFlag is -3 everywhere while the reflectivity grid runs to 60 W: those echoes are real
    monkeypatch.setattr(fr, "BBOX", (-71.0, 43.0, -70.0, 44.0))
    meta, ni, nj = _meta(*fr.BBOX)
    dbz = np.full((nj, ni), 30.0, dtype=np.float32); flag = np.full((nj, ni), -3, dtype=np.int16)
    a = np.asarray(fr.render(dbz, flag, meta))[:, :, 3]
    assert a[a.shape[0] // 2, a.shape[1] // 2] > 200
    flag[:] = 0                                                        # "no precipitation" still gates clutter out
    assert np.asarray(fr.render(dbz, flag, meta))[a.shape[0] // 2, a.shape[1] // 2, 3] == 0


def test_ec_decode_maps_the_style_colours_to_classes_and_nothing_else():
    cols = [c[1] for c in fr.EC_CLASSES]
    img = np.zeros((2, len(cols) + 2, 4), np.uint8)
    for k, c in enumerate(cols): img[:, k, :3] = c; img[:, k, 3] = 255
    img[:, -2] = (153, 204, 255, 0)                                    # transparent: nothing drawn
    img[:, -1] = (20, 20, 20, 255)                                     # a colour the style never uses (a label, a border)
    out = fr.ec_decode(img)
    assert out[0, : len(cols)].tolist() == list(range(len(cols)))
    assert out[0, -2] == fr.EC_NONE and out[0, -1] == fr.EC_NONE


def test_ec_class_dbz_is_marshall_palmer_and_rises_with_the_rate():
    d = fr.ec_class_dbz()
    assert len(d) == len(fr.EC_CLASSES) and np.all(np.diff(d) > 0)
    assert abs(d[1] - (10 * np.log10(200) + 16 * np.log10(np.sqrt(1.0 * 2.0)))) < 1e-4      # 1-2 mm/h → 25.4 dBZ
    assert 10 < d[0] < 20 and 55 < d[-1] < 65


def test_ec_slot_is_the_six_minute_mosaic_at_or_before_the_frame():
    t = datetime(2026, 10, 14, 15, 11, 38, tzinfo=timezone.utc)
    assert fr.ec_slot(t) == datetime(2026, 10, 14, 15, 6, tzinfo=timezone.utc)
    assert fr.ec_slot(datetime(2026, 10, 14, 15, 6, tzinfo=timezone.utc)) == datetime(2026, 10, 14, 15, 6, tzinfo=timezone.utc)


def test_render_fills_beyond_the_mrms_grid_from_environment_canada(monkeypatch):
    # the map runs to 57 W; the MRMS grid ends at 60 W (rain to its edge); the composite has rain everywhere in its box
    monkeypatch.setattr(fr, "BBOX", (-62.0, 44.0, -57.0, 45.0))
    monkeypatch.setattr(fr, "EC_BBOX", (-61.0, 43.0, -56.0, 46.0))
    di = 0.01
    lon0, lat0 = -62.5, 45.5
    ni, nj = int(round((-60.0 - lon0) / di)), int(round(2.0 / di))      # the grid ends exactly at 60 W
    meta = {"latitudeOfFirstGridPointInDegrees": lat0, "longitudeOfFirstGridPointInDegrees": lon0,
            "iDirectionIncrementInDegrees": di, "jDirectionIncrementInDegrees": di, "Ni": ni, "Nj": nj}
    dbz = np.full((nj, ni), 30.0, dtype=np.float32); flag = np.ones((nj, ni), dtype=np.int16)
    ew, es, ee, en = fr.EC_BBOX
    classes = np.full((int(round((en - es) / fr.EC_RES)), int(round((ee - ew) / fr.EC_RES))), 5, np.uint8)   # 12-16 mm/h everywhere
    a = np.asarray(fr.render(dbz, flag, meta, None, classes))[:, :, 3]
    w = a.shape[1]; col = lambda lon: int((lon + 62.0) / 5.0 * w)
    row = a[a.shape[0] // 2]
    assert row[col(-61.0)] > 200 and row[col(-58.0)] > 200 and row[col(-57.2)] > 200   # MRMS side, composite side, the far east
    assert row[col(-60.5): col(-59.5)].min() > 150                                       # the seam never opens
    without = np.asarray(fr.render(dbz, flag, meta, None, None))[:, :, 3][a.shape[0] // 2]
    assert without[col(-61.0)] > 200                                                     # no composite: MRMS as before
    classes[:] = fr.EC_NONE
    dry = np.asarray(fr.render(dbz, flag, meta, None, classes))[:, :, 3][a.shape[0] // 2]
    assert dry[col(-58.0)] == 0 and dry[col(-61.0)] > 200                                # a dry composite paints nothing east
