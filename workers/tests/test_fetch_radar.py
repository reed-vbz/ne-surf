"""fetch_radar: look B colours (quiet weak rain, white stippled snow), the whole-map extent, and the storm-motion estimate."""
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


def test_render_paints_quiet_rain_white_stippled_snow_over_the_whole_map():
    # a 0.01° grid covering BBOX with a margin, as MRMS does; rain in the west, snow in the east
    w, s, e, n = fr.BBOX
    di = 0.01
    lon0, lat0 = w - 0.5, n + 0.5
    ni, nj = int(round((e - w + 1.0) / di)), int(round((n - s + 1.0) / di))
    meta = {"latitudeOfFirstGridPointInDegrees": lat0, "longitudeOfFirstGridPointInDegrees": lon0,
            "iDirectionIncrementInDegrees": di, "jDirectionIncrementInDegrees": di, "Ni": ni, "Nj": nj}
    dbz = np.full((nj, ni), -99.0, dtype=np.float32)
    flag = np.zeros((nj, ni), dtype=np.int16)
    dbz[:, : ni // 2] = 12.0; flag[:, : ni // 2] = 1          # light rain
    dbz[:, ni // 2:] = 30.0; flag[:, ni // 2:] = 3            # moderate snow
    img = np.asarray(fr.render(dbz, flag, meta))
    assert img.shape[1] == int(round((e - w) / di)) * fr.SCALE   # the frame spans the whole BBOX
    rain = img[img.shape[0] // 2, 10]
    assert rain[3] < 90                                      # weak rain is quiet (low alpha), not a solid teal slab
    h, w = img.shape[:2]
    block = img[h // 2 : h // 2 + 6, w - 12 : w - 6].reshape(-1, 4)   # a 6 × 6 patch of the snow
    assert (block[:, :3].min(axis=1) >= 150).all()           # snow is white or the pale-blue dot, never a rain colour
    assert (block[:, 3] >= 240).all()
    dots = (block[:, :3] == np.array(fr.STIPPLE_RGB)).all(axis=1).sum()
    assert dots == (6 // fr.STIPPLE) ** 2                    # one dot per STIPPLE × STIPPLE cell, the rest plain white
    assert (block[:, :3] == 255).all(axis=1).sum() == len(block) - dots
