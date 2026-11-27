"""fetch_radar: The Weather Channel ramps (rain, ice, mix, snow), the HRRR type masks, the whole-map extent, soft edges, the storm-motion
estimate, echoes without a type flag, and Environment Canada's composite beyond the MRMS grid."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import numpy as np
from PIL import Image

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


def test_rap_candidates_prefer_the_analysis_then_the_shortest_forecast():
    v = datetime(2026, 10, 14, 22, tzinfo=timezone.utc)
    c = fr.rap_candidates(v)
    assert c[0] == (v, 0) and c[1] == (v - timedelta(hours=1), 1)
    assert all(cy + timedelta(hours=fh) == v for cy, fh in c) and len(c) == fr.MODEL_MAX_FH + 1


def test_model_points_interpolate_onto_the_grid_exactly_for_a_linear_field(monkeypatch):
    monkeypatch.setattr(fr, "BBOX", (-70.0, 40.0, -69.0, 41.0))
    lat = np.array([39.5, 39.5, 41.5, 41.5]); lon = np.array([-70.5, -68.5, -70.5, -68.5])
    vals = np.array([0.0, 40.0, 0.0, 40.0])                              # rises west → east only
    g = fr.to_model_grid(lat, lon, vals)
    glat, glon = fr.model_grid()
    assert g.shape == (len(glat), len(glon)) and np.isfinite(g).all()
    mid = g[len(glat) // 2]
    assert np.all(np.diff(mid) > 0) and abs(mid[0] - 20 * (glon[0] + 70.5)) < 0.5   # a linear field stays linear, no steps


def test_match_to_radar_cuts_the_model_to_the_radars_rain_area_and_values(monkeypatch):
    monkeypatch.setattr(fr, "MODEL_MATCH_MIN", 100)                     # a small test field: the real frame samples ~400k cells
    rng = np.random.default_rng(1)
    h, w = 400, 400
    covered = np.zeros((h, w), bool); covered[:, : w // 2] = True
    dr = np.full((h, w), -10.0, np.float32)
    dr[: h // 10, : w // 2] = rng.uniform(20, 40, (h // 10, w // 2))     # the radar: 10% of its area raining, 20-40 dBZ
    dm = np.full((h, w), 5.0, np.float32)
    dm[: 3 * h // 10, :] = rng.uniform(30, 55, (3 * h // 10, w))         # the model: 30% of the area, too strong
    out = fr.match_to_radar(dm, dr, covered)
    frac = (out[:, : w // 2] >= fr.MIN_DBZ).mean()
    assert abs(frac - 0.10) < 0.02                                       # the radar's rain fraction, not the model's 30%
    lit = out[out >= fr.MIN_DBZ]
    assert lit.min() >= 19.5 and lit.max() <= 40.5                       # mapped onto the radar's own values
    assert (out[:, w // 2:] >= fr.MIN_DBZ).mean() > 0.05                 # and applied beyond radar range too


def test_match_to_radar_falls_back_to_a_threshold_when_the_radar_is_dry():
    covered = np.ones((200, 200), bool)
    dm = np.full((200, 200), 20.0, np.float32); dm[:50] = 35.0
    out = fr.match_to_radar(dm, np.full((200, 200), -10.0, np.float32), covered)
    assert (out[:50] == 35.0).all() and (out[50:] == -10.0).all()


def test_render_fills_beyond_radar_coverage_without_a_seam(monkeypatch):
    # MRMS covers the west half (dry); no radar reaches the east half; the model has steady rain everywhere
    monkeypatch.setattr(fr, "BBOX", (-71.0, 43.0, -69.0, 44.0))
    meta, ni, nj = _meta(*fr.BBOX)
    dbz = np.full((nj, ni), -99.0, dtype=np.float32); dbz[:, ni // 2:] = -999.0
    flag = np.zeros((nj, ni), dtype=np.int16); flag[:, ni // 2:] = -3
    glat, glon = fr.model_grid()
    model = np.full((len(glat), len(glon)), 35.0, np.float32)
    a = np.asarray(fr.render(dbz, flag, meta, None, None, model))[:, :, 3]
    row = a[a.shape[0] // 2]; w = row.size
    assert row[int(w * 0.9)] > 200                                       # beyond coverage: the model's rain
    assert row[int(w * 0.1)] == 0                                        # deep inside coverage: the radar's dry
    edge = row[int(w * 0.3): int(w * 0.7)].astype(int)
    assert np.abs(np.diff(edge)).max() < 40                              # a gradual hand-over, never a cut
    assert np.asarray(fr.render(dbz, flag, meta))[:, :, 3][a.shape[0] // 2, int(w * 0.9)] == 0   # no model: as before


def test_coverage_weight_hands_over_inside_coverage():
    cover = np.zeros((64, 400), bool); cover[:, :200] = True             # 1 km pixels: covered to x = 200, open water beyond
    row = fr.coverage_weight(cover, 1.0)[32]
    assert row[0] > 0.99 and row[100] > 0.99                             # deeper than COVER_RAMP_KM: all radar
    assert np.all(row[200:] < 0.01)                                      # at and beyond the edge: all model, no half-dry ring
    assert 0.05 < row[200 - fr.COVER_RAMP_KM // 2] < 0.95                # the hand-off happens inside coverage
    assert np.all(np.diff(row) <= 1e-6)


def test_coverage_weight_fills_small_holes_only():
    cover = np.ones((200, 200), bool); cover[96:104, 96:104] = False      # a 64 km2 gap inside coverage: counts as covered
    assert fr.coverage_weight(cover, 1.0).min() > 0.99
    cover[:, 150:] = False                                               # open water reaching the frame edge stays uncovered
    w = fr.coverage_weight(cover, 1.0)
    assert w[100, 190] < 0.01 and w[100, 20] > 0.99


def test_blend_grids_hands_the_fine_grid_over_without_a_dip():
    fine = np.full((60, 400), 30.0, np.float32); fine[:, 200:] = np.nan  # the 13 km grid reaches the west half
    coarse = np.full((60, 400), 20.0, np.float32)
    row = fr.blend_grids(fine, coarse)[30]
    assert row[0] == 30.0 and np.all(row[200:] == 20.0)                 # deep inside: the fine grid; beyond it: the coarse
    assert row.min() >= 20.0 and np.all(np.diff(row) <= 1e-4)           # a smooth hand-over, never a dry line at the edge
    assert 20.5 < row[200 - int(fr.MODEL_BLEND_KM / (fr.MODEL_RES * 111.32 * np.cos(np.radians(43.5))) / 2)] < 29.5


def test_render_uses_environment_canada_where_mrms_reports_no_coverage(monkeypatch):
    # west of the seam MRMS says no radar reaches (-999) but the Canadian radars do: their rain draws, not a hole or the model
    monkeypatch.setattr(fr, "BBOX", (-62.0, 44.0, -57.0, 45.0))
    monkeypatch.setattr(fr, "EC_BBOX", (-63.0, 43.0, -56.0, 46.0))
    meta, ni, nj = _meta(-62.0, 44.0, -60.5, 45.0)
    dbz = np.full((nj, ni), -999.0, dtype=np.float32); flag = np.full((nj, ni), -3, dtype=np.int16)
    ew, es, ee, en = fr.EC_BBOX
    shape = (int(round((en - es) / fr.EC_RES)), int(round((ee - ew) / fr.EC_RES)))
    classes = np.full(shape, 5, np.uint8); covered = np.ones(shape, bool)
    a = np.asarray(fr.render(dbz, flag, meta, None, classes, None, covered))[:, :, 3]
    w = a.shape[1]; col = lambda lon: int((lon + 62.0) / 5.0 * w)
    row = a[a.shape[0] // 2]
    assert row[col(-61.5)] > 200 and row[col(-58.0)] > 200                # both sides of the seam: the Canadian composite
    east = int(round((-59.0 - ew) / fr.EC_RES))
    covered[:, east:] = False; classes[:, east:] = fr.EC_NONE             # east of 59 W no radar reaches at all (and none sees rain)
    a = np.asarray(fr.render(np.full((nj, ni), 30.0, np.float32), np.ones((nj, ni), np.int16), meta, None, classes, None, covered))[:, :, 3]
    assert a[:, col(-58.0)].max() == 0                                   # the MRMS edge column is never smeared east of its grid


def test_render_takes_the_stronger_echo_where_both_networks_reach(monkeypatch):
    # MRMS covers to 60 W but sees nothing; the Canadian radars see rain over the same water: the rain draws (a mosaic's maximum)
    monkeypatch.setattr(fr, "BBOX", (-63.0, 44.0, -58.0, 45.0))
    monkeypatch.setattr(fr, "EC_BBOX", (-64.0, 43.0, -56.0, 46.0))
    meta, ni, nj = _meta(-63.0, 44.0, -60.5, 45.0)
    dbz = np.full((nj, ni), -99.0, dtype=np.float32); flag = np.zeros((nj, ni), dtype=np.int16)   # covered, no echo, nothing falling
    ew, es, ee, en = fr.EC_BBOX
    shape = (int(round((en - es) / fr.EC_RES)), int(round((ee - ew) / fr.EC_RES)))
    classes = np.full(shape, 5, np.uint8)
    a = np.asarray(fr.render(dbz, flag, meta, None, classes, None, np.ones(shape, bool)))[:, :, 3]
    w = a.shape[1]; col = lambda lon: int((lon + 63.0) / 5.0 * w)
    row = a[a.shape[0] // 2]
    assert row[col(-61.0)] > 200 and row[col(-59.0)] > 200               # west of the seam too, not a dry notch
    classes[:] = fr.EC_NONE
    assert np.asarray(fr.render(dbz, flag, meta, None, classes, None, np.ones(shape, bool)))[:, :, 3].max() == 0   # both dry: dry


def test_a_scan_that_will_not_read_is_skipped_retried_then_given_up_and_the_index_still_published(monkeypatch, tmp_path):
    # one bad MRMS file used to abort the pass before the index, freezing the radar until that scan left the 2-hour window
    now = datetime.now(timezone.utc)
    key = lambda m: f"CONUS/x/MRMS_x_{now - timedelta(minutes=m):%Y%m%d-%H%M%S}.grib2.gz"
    good, bad = [key(10), key(6)], key(8)
    keys = sorted(good + [bad], key=fr.stamp)
    reads, typed = [], []
    def read_grid(k):
        reads.append(k)
        if k == bad: raise OSError("truncated GRIB2")
        return np.zeros((4, 4), np.float32), {}
    for name, value in {"OUT": tmp_path, "EC_DIR": tmp_path / "ec", "MODEL_DIR": tmp_path / "model", "FAILED": {},
                        "keys_since": lambda product, since: keys if product == fr.PRODUCTS["dbz"] else [],
                        "read_grid": read_grid, "hrrr_ptype_masks": lambda session, t: typed.append(t),
                        "ec_for": lambda session, t, memo: None, "model_for": lambda session, t, memo: None,
                        "render": lambda *a, **k: Image.new("RGBA", (4, 4)), "motions": lambda frames: {}}.items():
        monkeypatch.setattr(fr, name, value)
    for attempt in range(1, fr.FAILED_TRIES + 1):
        fr.run_once()
        doc = json.loads((tmp_path / "index.json").read_text())
        assert [f["file"] for f in doc["frames"]] == [fr.frame_name(fr.stamp(k)) for k in good]   # the others still publish
        assert fr.FAILED == {bad: attempt}
    reads.clear(); typed.clear()
    fr.run_once()
    assert reads == [] and typed == []                                   # given up: no read, and no pass that renders
    keys.remove(bad)                                                     # the scan leaves the window
    fr.run_once()
    assert fr.FAILED == {}
