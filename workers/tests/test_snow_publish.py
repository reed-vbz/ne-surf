"""B4 publish: `validate_run`, `publish_run` (manifest only after validation), `prune` (keep 3, never `replay/`), `publish_replay`,
credits and status (DESIGN 3.3, 6.1 B4; CONTRACTS C2, C4-C6, C9). Synthetic full-size run folders in a temp dir; no network."""
import json
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from nesurf.snow import encode, publish
from nesurf.snow.grid import EXTENT, LEVELS, NODES, SOLVE

ORIGIN = datetime(2026, 1, 24, 12, tzinfo=timezone.utc)
HASH = "ab" * 32
NY, NX = NODES.ny, NODES.nx
BLOCK = (slice(400, 440), slice(500, 540))   # 1600 nodes that get snow
ZHI_M = 500.0


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def write_geometry(root: Path) -> Path:
    zlo = np.zeros((NY, NX))
    zhi = np.full((NY, NX), ZHI_M)
    rgba = encode.geometry_rgba(zlo, zhi, np.ones((NY, NX), bool))
    p = root / "static" / f"geometry-{HASH}.png"
    p.parent.mkdir(parents=True, exist_ok=True)
    encode.write_geometry_png(p, rgba, compress_level=1)
    return p


def step_q(n: int, sl_code: int = 30) -> np.ndarray:
    """Step bytes: snow grows by n code units in BLOCK at every level; precipitating (aux G) in BLOCK; snow level code sl_code."""
    q = np.zeros((4, NY, NX, 3), np.uint8)
    for k in range(LEVELS):
        q[k // 3, BLOCK[0], BLOCK[1], k % 3] = min(10 * n, 255)
    q[3, BLOCK[0], BLOCK[1], 0] = sl_code
    q[3, BLOCK[0], BLOCK[1], 1] = 40 if n > 0 else 0
    q[3, ..., 2] = 85
    return q


def points_doc(run, hours, windows=None):
    nh = len(hours)
    windows = windows or {"24h": (ORIGIN, ORIGIN + timedelta(hours=24)), "72h": (ORIGIN, ORIGIN + timedelta(hours=72))}
    return {"version": 1, "run": run, "origin": iso(ORIGIN), "hours": list(hours), "scale": 0.1,
            "windows": {k: {"start": iso(a), "end": iso(b)} for k, (a, b) in windows.items()},
            "points": {"mt-a-nh": {"z": [1900, 1200, 600], "cum": [list(range(nh)), [0] * nh, [0] * nh], "sl": [52] * nh,
                                   "pct": {"24h": [[1, 2, 3], [0, 1, 2], [0, 0, 1]], "72h": [[1, 2, 3], [0, 1, 2], [0, 0, 1]]},
                                   "flag": 85}}}


def make_run(root: Path, run="2026012412-0123abcd", hours=(0, 1, 2, 3), lift=True, ground=True, name=None,
             step_fn=step_q, edit=None) -> Path:
    """A valid staged run (C4-C6) under root/.staging/<name>; `edit(index, stage)` may break it before index.json is written."""
    if not (root / "static" / f"geometry-{HASH}.png").is_file():
        write_geometry(root)
    stage = publish.stage_dir(root, name or run)
    steps = []
    for n, h in enumerate(hours):
        q = step_fn(n)
        encode.write_layers_png(stage / f"step_{h:03d}.png", q, compress_level=1)
        st = {"h": h, "valid_time": iso(ORIGIN + timedelta(hours=h)), "file": f"step_{h:03d}.png",
              "max_in": round(float(encode.snow_decode(encode.level_bytes(q).max())), 2)}
        if lift:
            encode.write_lift_png(stage / f"lift_{h:03d}.png", np.zeros(SOLVE.shape, np.float32), compress_level=1)
            st["lift"] = f"lift_{h:03d}.png"
        steps.append(st)
    gr = None
    if ground:
        src = np.zeros((NY, NX), np.uint8)
        src[BLOCK] = encode.GROUND_SNODAS
        qg = encode.quantize_ground(np.zeros((LEVELS, NY, NX), np.float32), src, ocean_mask=None)
        encode.write_layers_png(stage / "ground.png", qg, compress_level=1)
        gr = {"valid_time": iso(ORIGIN - timedelta(hours=6)), "file": "ground.png", "sources": ["SNODAS"]}
    publish.write_json_atomic(stage / "points.json", points_doc(run, hours))
    idx = {"version": 1, "run": run, "origin": iso(ORIGIN), "end": iso(ORIGIN + timedelta(hours=hours[-1])),
           "built_at": iso(ORIGIN), "source": "NOAA NBM v4.3",
           "inputs": {"nbm": {"version": "blendv4.3", "cycle": iso(ORIGIN)}, "gfs": {"cycle": iso(ORIGIN), "via": "s3"},
                      "fill": {"source": "ecmwf", "cycle": iso(ORIGIN - timedelta(hours=12)), "tail_from": None},
                      "ground": {"snodas": "2026-01-24", "caldas": None}},
           "method": {"id": "nbm_raw", "config_sha256": "cd" * 32, "unscored": False},
           "grid": dict(EXTENT.as_dict(), nx=NX, ny=NY),
           "levels": {"kind": "per-node", "n": 9, "geometry": f"../../static/geometry-{HASH}.png", "dem_hash": HASH, "zUnitM": 10},
           "code": dict(encode.CODE),
           "lift": ({"grid": dict(EXTENT.as_dict(), nx=SOLVE.nx, ny=SOLVE.ny), "sMaxMmH": 20.0, "shown": False} if lift else None),
           "steps": steps, "ground": gr, "points": "points.json"}
    idx["credits"] = publish.required_credits(idx)
    if edit is not None:
        edit(idx, stage)
    publish.write_json_atomic(stage / "index.json", idx, indent=1)
    return stage


def add_replay_files(stage: Path, origin=ORIGIN):
    publish.write_json_atomic(stage / "replay.json", {"version": 1, "event": "E09", "lead": "L0", "cycle": iso(origin),
                                                      "label": "x", "now": iso(origin), "window_utc": [iso(origin), iso(origin)],
                                                      "obs": "obs.json", "notes": []})
    publish.write_json_atomic(stage / "obs.json", {"version": 1, "event": "E09", "units": "cm", "stations": []})


class _Tmp(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="snow-publish-test-"))
        self.root = self.tmp / "snow"
        # failed builds / replaced replays go to the user's Trash in production: keep tests inside the temp dir
        self.trash = self.tmp / "trash"
        self.trash.mkdir()
        p = mock.patch.object(publish, "_to_trash", lambda path: shutil.move(str(path), str(self.trash / Path(path).name)))
        p.start()
        self.addCleanup(p.stop)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def assertRejected(self, stage, needle, **kw):
        with self.assertRaises(publish.ValidationError) as cm:
            publish.validate_run(stage, **kw)
        self.assertTrue(any(needle in e for e in cm.exception.errors), cm.exception.errors)


class ValidateRunTest(_Tmp):
    def test_widespread_snow_budget(self):
        # Mock only reported size. The actual PNG and model checks still run.
        stage = make_run(self.root)
        stat = Path.stat

        def validate_with_size(size):
            def sized(path, *args, **kwargs):
                result = stat(path, *args, **kwargs)
                if path.name == "step_001.png":
                    fields = list(result)
                    fields[6] = size
                    return type(result)(fields)
                return result
            with mock.patch.object(Path, "stat", sized):
                return publish.validate_run(stage)

        self.assertGreater(validate_with_size(45_103_900)["steps_mb"], 45)
        with self.assertRaisesRegex(publish.ValidationError, "steps .* over the"):
            validate_with_size(80_000_000)

    def test_valid_run_passes_and_reports_sizes(self):
        stage = make_run(self.root)
        sizes = publish.validate_run(stage, expect_ids=["mt-a-nh"])
        self.assertEqual(sizes["n_steps"], 4)
        for k in ("steps_mb", "lifts_mb", "points_mb", "run_mb"):
            self.assertGreater(sizes[k], 0.0)
        self.assertLess(sizes["run_mb"], 80.0)

    def test_rejects_a_missing_step(self):
        stage = make_run(self.root)
        (stage / "step_002.png").unlink()
        self.assertRejected(stage, "step file step_002.png missing")

    def test_rejects_non_monotone_cumulative(self):
        stage = make_run(self.root, step_fn=lambda n: step_q(3 - n))   # decreasing codes
        self.assertRejected(stage, "cumulative snow decreases")

    def test_rejects_wrong_dims(self):
        stage = make_run(self.root)
        rgba = np.full((NY, NX, 4), 255, np.uint8)   # one layer instead of four
        (stage / "step_001.png").write_bytes(encode.png_bytes(rgba, "RGBA"))
        self.assertRejected(stage, "step_001.png: shape")

    def test_rejects_alpha_not_255(self):
        stage = make_run(self.root)
        rgba = encode.layers_to_rgba(step_q(1))
        rgba[10, 10, 3] = 254
        (stage / "step_001.png").write_bytes(encode.png_bytes(rgba, "RGBA"))
        self.assertRejected(stage, "step_001.png: alpha != 255")

    def test_rejects_snow_level_in_feet(self):
        # 1600 nodes gain snow at the summit level under a 600 m (code 30) snow level: fine. The same field in feet reads
        # 1970 m -> code 98; the guard needs (SL - zhi) above 1500 m where the summit snowed, so use a 4 km "snow level".
        ok = make_run(self.root, name="ok", step_fn=lambda n: step_q(n, sl_code=30))
        publish.validate_run(ok)
        bad = make_run(self.root, name="feet", step_fn=lambda n: step_q(n, sl_code=200))
        self.assertRejected(bad, "snow level looks like feet")

    def test_six_hour_snow_before_warming(self):
        # 500 m terrain. Gaps above it at start, midpoint, end ~700, 1350, 1760 m.
        # A six-hour total can include snow from the colder part of the window.
        before, after = step_q(0, 60), step_q(1, 113)
        src = SimpleNamespace(mid_snowlevel_m=np.full(NODES.shape, 1850, np.float32),
                              snowlevel_m=np.full(NODES.shape, 2256, np.float32))

        def sample():
            return publish.snow_level_sample(src, after, after[2, ..., 2], before[2, ..., 2],
                                             np.full(NODES.shape, ZHI_M))

        ref = sample()
        self.assertEqual(ref, {"nodes": 1600, "mid_m": 1350.0, "end_m": 1756.0})

        def build(name, hours=6, evidence=ref, end=after):
            def edit(idx, stage):
                if evidence is not None:
                    idx["steps"][1]["sl_check"] = evidence
            return make_run(self.root, name=name, hours=(0, hours), lift=False, ground=False,
                            step_fn=lambda n: end if n else before, edit=edit)

        publish.validate_run(build("warming"))
        for name, kwargs in [
            ("hourly", {"hours": 1}),
            ("no_midpoint", {"evidence": None}),
            ("invalid_midpoint", {"evidence": dict(ref, mid_m="1350")}),
            ("cooling", {"evidence": dict(ref, mid_m=680)}),
            ("wrong_count", {"evidence": dict(ref, nodes=1200)}),
            ("high_midpoint", {"evidence": dict(ref, mid_m=1600)}),
            ("corrupted_end", {"end": step_q(1, 125)}),
            ("feet", {"end": step_q(1, 200), "evidence": dict(ref, end_m=3500)}),
        ]:
            with self.subTest(name=name):
                self.assertRejected(build(name, **kwargs), "snow level looks like feet")
        self.assertRejected(build("clamped", end=step_q(1, 255)), "5100 m clamp")
        src.mid_snowlevel_m[BLOCK] = np.nan
        self.assertIsNone(sample())  # missing data cannot be treated as sea-level snow

    def test_raw_accumulation_with_high_instantaneous_snow_level(self):
        # Dec 22 12Z, f054-060: snow fell in the six-hour interval, yet
        # even the midpoint and endpoint were 1747 and 1910 m above terrain.
        before, after = step_q(0, 60), step_q(1, 121)
        metres = np.zeros(NODES.shape, np.float32)
        metres[BLOCK] = ZHI_M + 1910.16
        src = SimpleNamespace(valid=ORIGIN + timedelta(hours=6), snowlevel_m=metres.copy(),
                              mid_snowlevel_m=np.full(NODES.shape, ZHI_M + 1747.28, np.float32))

        def compare(original, q=after):
            return publish.snow_level_sample(src, q, q[2, ..., 2], before[2, ..., 2],
                                             np.full(NODES.shape, ZHI_M), reference=lambda: original)

        def build(name, evidence, q=after, hours=6, method="nbm_raw"):
            def edit(idx, _stage):
                idx["method"]["id"] = method
                idx["steps"][1]["sl_check"] = evidence
            return make_run(self.root, name=name, hours=(0, hours), lift=False, ground=False,
                            step_fn=lambda n: q if n else before, edit=edit)

        ref = compare(metres)
        self.assertEqual(ref["grib_nodes"], 1600)
        publish.validate_run(build("verified", ref))
        previous = {"nodes": 1600, "grib_nodes": 1600, "end_m": ref["end_m"],
                    "frame_sha256": publish._level_digest(after, iso(src.valid))}
        publish.validate_run(build("previous", previous))
        missing = metres.copy()
        missing[400:430, 500:540] = np.nan
        changed = after.copy()
        changed[3, 400, 500, 0] += 1  # unchanged median
        for name, evidence, args in [
            ("no_source", compare(None), {}),
            ("too_few", compare(missing), {}),
            ("changed", ref, {"q": changed}),
            ("other_time", ref, {"hours": 3}),
            ("other_method", ref, {"method": "adjusted"}),
            ("bad_count", dict(ref, grib_nodes=1601), {}),
        ]:
            with self.subTest(name=name):
                self.assertRejected(build(name, evidence, **args), "snow level looks like feet")
        with self.assertRaisesRegex(publish.ValidationError, "encoded snow level"):
            compare(metres, changed)
        src.snowlevel_m[BLOCK] /= 0.3048
        with self.assertRaisesRegex(publish.ValidationError, "differs from NOAA"):
            compare(metres)

    def test_small_storm_on_fill_boundary_verifies_wet_cells_and_snowing_majority(self):
        before, after = step_q(0), step_q(1, 108)
        # Dec 23 00Z f048 had fewer than 1,000 direct snowing matches.
        # 960 direct, 640 fill and 40 additional wet NBM nodes in this case.
        after[3, 424:440, 500:540, 2] = encode.FLAG_FILL
        after[3, 399, 500:540, 1] = 40
        metres = encode.sl_decode(after[3, ..., 0])
        src = SimpleNamespace(valid=ORIGIN + timedelta(hours=3), snowlevel_m=metres.copy(), mid_snowlevel_m=None)
        z = np.full(NODES.shape, ZHI_M)

        def sample(q):
            return publish.snow_level_sample(src, q, q[2, ..., 2], before[2, ..., 2], z, reference=lambda: metres)

        def build(name, evidence):
            def edit(idx, _stage):
                idx["method"]["id"] = "nbm_raw"
                idx["steps"][1]["sl_check"] = evidence
            return make_run(self.root, name=name, hours=(0, 3), lift=False, ground=False,
                            step_fn=lambda n: after if n else before, edit=edit)

        ref = sample(after)
        self.assertEqual((ref["nodes"], ref["grib_nodes"], ref["grib_wet_nodes"]), (1600, 960, 1000))
        publish.validate_run(build("wet", ref))
        for key, value in (("grib_wet_nodes", 999), ("grib_wet_nodes", 1001), ("grib_nodes", 959)):
            self.assertRejected(build(f"bad-{key}-{value}", dict(ref, **{key: value})), "snow level looks like feet")
        dry = after.copy()
        dry[3, 399, 500, 1] = 0
        self.assertIsNone(sample(dry))
        minority = after.copy()
        minority[3, 420:424, 500:540, 2] = encode.FLAG_FILL
        minority[3, 390:399, 500:540, 1] = 40
        self.assertIsNone(sample(minority))  # even plenty of rain cannot replace a snowing majority
        src.snowlevel_m[399, 500] += 25
        with self.assertRaisesRegex(publish.ValidationError, "differs from NOAA"):
            sample(after)

    def test_rejects_missing_or_wrong_credits(self):
        def drop(idx, _stage):
            idx["credits"] = [c for c in idx["credits"] if c != publish.CREDIT_SNODAS]
        self.assertRejected(make_run(self.root, name="a", edit=drop), "credits")

        def empty(idx, _stage):
            idx["credits"] = []
        self.assertRejected(make_run(self.root, name="b", edit=empty), "credits missing or empty")

        def unknown(idx, _stage):
            idx["credits"] = idx["credits"] + ["Somebody else"]
        self.assertRejected(make_run(self.root, name="c", edit=unknown), "unknown credit names")

    def test_rejects_size_over_budget(self):
        stage = make_run(self.root)
        self.assertRejected(stage, "over the", limits={"points": 1e-5})
        self.assertRejected(stage, "steps", limits={"steps": 1e-5})

    def test_rejects_bad_windows(self):
        def short(idx, stage):
            d = json.loads((stage / "points.json").read_text())
            d["windows"]["24h"]["end"] = iso(ORIGIN + timedelta(hours=23))
            d["windows"]["72h"]["start"] = iso(ORIGIN - timedelta(hours=6))
            d["windows"]["72h"]["end"] = iso(ORIGIN + timedelta(hours=66))
            publish.write_json_atomic(stage / "points.json", d)
        stage = make_run(self.root, edit=short)
        with self.assertRaises(publish.ValidationError) as cm:
            publish.validate_run(stage)
        errs = " | ".join(cm.exception.errors)
        self.assertIn("window 24h spans", errs)
        self.assertIn("window 72h starts", errs)

    def test_rejects_bad_points(self):
        def bad(idx, stage):
            d = json.loads((stage / "points.json").read_text())
            p = d["points"]["mt-a-nh"]
            p["pct"]["24h"][0] = [3, 2, 1]               # p10 > p90
            p["z"] = [600, 1200, 1900]                   # base above summit
            p["cum"][0] = [0, 2, 1, 3]                   # decreasing
            publish.write_json_atomic(stage / "points.json", d)
        stage = make_run(self.root, edit=bad)
        with self.assertRaises(publish.ValidationError) as cm:
            publish.validate_run(stage)
        errs = " | ".join(cm.exception.errors)
        for needle in ("p10 <= p50 <= p90", "summit >= mid >= base", "non-decreasing"):
            self.assertIn(needle, errs)
        stage2 = make_run(self.root, name="ids")
        self.assertRejected(stage2, "misses 1 catalogue ids", expect_ids=["mt-a-nh", "mt-b-vt"])

    def test_rejects_valid_time_and_lift_mismatch(self):
        def vt(idx, _stage):
            idx["steps"][2]["valid_time"] = iso(ORIGIN)
        self.assertRejected(make_run(self.root, name="vt", edit=vt), "valid_time")
        stage = make_run(self.root, name="lift")
        (stage / "lift_001.png").unlink()
        self.assertRejected(stage, "lift file missing")

    def test_unscored_run_must_not_carry_a_backtest(self):
        def un(idx, _stage):
            idx["method"] = {"id": "lt_additive", "config_sha256": "ef" * 32, "unscored": True,
                             "backtest": {"report_sha256": "0" * 64, "passed": False, "skill_band_balanced": 0.0}}
        self.assertRejected(make_run(self.root, edit=un), "unscored")


class PublishTest(_Tmp):
    def test_live_cycle_age_and_no_rollback(self):
        publish.write_json_atomic(self.root / "manifest.json", {
            "nbm_cycle": iso(ORIGIN), "generated_at": iso(ORIGIN + timedelta(hours=4)),
        })
        now = ORIGIN + timedelta(hours=8)
        publish.check_live_cycle(ORIGIN + timedelta(hours=6), self.root, now)
        publish.check_live_cycle(ORIGIN, self.root, ORIGIN + timedelta(hours=18, seconds=-1))
        with self.assertRaisesRegex(publish.ValidationError, "older than"):
            publish.check_live_cycle(ORIGIN - timedelta(hours=6), self.root, now)
        with self.assertRaisesRegex(publish.ValidationError, "18-hour"):
            publish.check_live_cycle(ORIGIN, self.root, ORIGIN + timedelta(hours=18))
        with self.assertRaisesRegex(publish.ValidationError, "18-hour"):
            publish.check_live_cycle(ORIGIN + timedelta(hours=12), self.root, now)

    def test_manifest_written_only_after_validation(self):
        bad = make_run(self.root, name="bad", step_fn=lambda n: step_q(3 - n))
        with self.assertRaises(publish.ValidationError):
            publish.publish_run(bad, self.root)
        self.assertFalse((self.root / "manifest.json").exists())
        self.assertFalse((self.root / "runs").exists() and any((self.root / "runs").iterdir()))
        self.assertTrue(bad.is_dir())                                  # the stage stays for inspection
        good = make_run(self.root, run="2026012412-00000001")
        target, sizes = publish.publish_run(good, self.root)
        m = json.loads((self.root / "manifest.json").read_text())
        self.assertEqual(m["revision"], "2026012412-00000001")
        self.assertEqual(m["index"], "runs/2026012412-00000001/index.json")
        self.assertEqual(m["nbm_cycle"], iso(ORIGIN))
        self.assertEqual(m["version"], 1)
        self.assertTrue((self.root / m["index"]).is_file())
        self.assertFalse(good.exists())
        self.assertEqual(target, self.root / "runs" / "2026012412-00000001")
        # the relative geometry path resolves from the published folder too
        publish.validate_run(target)

    def test_prune_keeps_three_and_never_touches_replay(self):
        runs = self.root / "runs"
        names = [f"2026012{d}12-0000000{d}" for d in range(1, 6)]    # cycles 2026-01-21 .. 25
        for n in names:
            (runs / n).mkdir(parents=True)
            (runs / n / "index.json").write_text("{}")
        (runs / "not-a-run").mkdir()
        for keep_dir in ("replay/E09", "static", ".staging/x"):
            (self.root / keep_dir).mkdir(parents=True)
            (self.root / keep_dir / "f.txt").write_text("keep")
        # the manifest serves the OLDEST run: it must survive
        publish.write_json_atomic(self.root / "manifest.json", {"version": 1, "revision": names[0],
                                                                "index": f"runs/{names[0]}/index.json"})
        removed = publish.prune(self.root, keep=3)
        self.assertEqual(sorted(removed), sorted(names[1:2]))
        left = sorted(p.name for p in runs.iterdir())
        self.assertEqual(left, sorted([names[0], names[2], names[3], names[4], "not-a-run"]))
        for keep_dir in ("replay/E09", "static", ".staging/x"):
            self.assertEqual((self.root / keep_dir / "f.txt").read_text(), "keep")

    def test_publish_run_prunes_to_three(self):
        for d in range(1, 6):
            st = make_run(self.root, run=f"2026012{d}12-0000000{d}")
            publish.publish_run(st, self.root)
        runs = sorted(p.name for p in (self.root / "runs").iterdir())
        self.assertEqual(runs, [f"2026012{d}12-0000000{d}" for d in (3, 4, 5)])
        self.assertEqual(publish.read_manifest(self.root)["revision"], "2026012512-00000005")
        self.assertEqual(publish.served_run(self.root), self.root / "runs" / "2026012512-00000005")

    def test_replay_is_validated_and_never_in_the_manifest(self):
        st = make_run(self.root, name="replay-E09")
        with self.assertRaises(publish.ValidationError):              # replay.json / obs.json missing
            publish.publish_replay(st, "E09", self.root)
        add_replay_files(st)
        target, sizes = publish.publish_replay(st, "E09", self.root)
        self.assertEqual(target, self.root / "replay" / "E09")
        self.assertFalse((self.root / "manifest.json").exists())
        # a second replay of the same event replaces the first (old one moved aside, not left in replay/)
        st2 = make_run(self.root, name="replay-E09-b")
        add_replay_files(st2)
        publish.publish_replay(st2, "E09", self.root)
        self.assertEqual(sorted(p.name for p in (self.root / "replay").iterdir()), ["E09"])
        self.assertEqual(len(list(self.trash.iterdir())), 1)
        with self.assertRaises(ValueError):
            publish.publish_replay(st2, "../x", self.root)

    def test_replay_now_must_equal_origin(self):
        st = make_run(self.root, name="replay-bad")
        add_replay_files(st, origin=ORIGIN + timedelta(hours=1))
        self.assertRejected(st, "replay.json now", replay=True)


class CreditsStatusTest(_Tmp):
    def test_required_credits_follow_the_inputs(self):
        idx = {"inputs": {"gfs": {"cycle": "x"}, "fill": {"source": "ecmwf", "cycle": "y"}},
               "ground": {"sources": ["SNODAS", "CaLDAS"]}}
        self.assertEqual(publish.required_credits(idx), list(publish.CREDIT_NAMES))
        idx = {"inputs": {"gfs": {"cycle": "x"}, "fill": {"source": "none"}}, "ground": None}
        self.assertEqual(publish.required_credits(idx), ["NOAA NBM", "NOAA GFS"])
        idx = {"inputs": {"gfs": {"cycle": "x"}, "fill": {"source": "ecmwf", "cycle": "y"}}, "ground": {"sources": ["CaLDAS"]}}
        self.assertEqual(publish.required_credits(idx), ["NOAA NBM", "NOAA GFS", "ECMWF IFS open data (CC BY 4.0)",
                                                         "ECCC CaLDAS"])

    def test_status_merges_and_keeps_version(self):
        s = publish.write_status(self.root, state="building", error=None)
        self.assertEqual((s["version"], s["state"]), (1, "building"))
        s = publish.write_status(self.root, state="ok", timings={"total": 1.0}, sizes={"run_mb": 2.0})
        d = json.loads((self.root / "status.json").read_text())
        self.assertEqual(d["state"], "ok")
        self.assertEqual(d["timings"], {"total": 1.0})
        self.assertIn("checked_at", d)
        self.assertTrue(publish.ISO_Z_RE.fullmatch(d["checked_at"]))

    def test_run_id_shape(self):
        rid = publish.new_run_id(ORIGIN)
        self.assertTrue(publish.RUN_RE.fullmatch(rid))
        self.assertTrue(rid.startswith("2026012412-"))


if __name__ == "__main__":
    unittest.main()
