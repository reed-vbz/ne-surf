"""Golden vectors and the client fixture (CONTRACTS C13).

``python -m nesurf.snow.fixture --golden``
    Writes ``W/tests/fixtures/snow/golden_eval.json`` (paint-path values only) from the committed geometry crop
    ``W/tests/fixtures/snow/dem/mt_washington_crop.json`` and two deterministic synthetic steps. No network, no DEM cache:
    it regenerates bit-identically on any machine (test_snow_encode checks that).

``python -m nesurf.snow.fixture --refresh-crop``
    Re-cuts the geometry crop from the cached DEM statics (dem.load_statics()); only needed if the DEM changes.

``python -m nesurf.snow.fixture --client --from-replay E09 --hours 0,6,12,24,36,48 [--out DIR]``
    Copies a replay (``public/cache/snow/replay/<id>/``) into a full-format fixture run (default ``App/public/snow-fixture/``):
    index.json with the chosen steps, their step/lift PNGs, ground.png, points.json cut to those hours, and the geometry PNG
    inside the fixture folder at ``static/geometry-<dem_hash>.png`` (``levels.geometry`` points at it).
"""
from __future__ import annotations

import argparse
import json
import shutil
from datetime import datetime
from pathlib import Path

import numpy as np

from . import encode
from .grid import LEVELS, NODES

WORKERS = Path(__file__).resolve().parents[2]
APP = WORKERS.parent
FIXTURES = WORKERS / "tests" / "fixtures" / "snow"
GOLDEN_PATH = FIXTURES / "golden_eval.json"
CROP_PATH = FIXTURES / "dem" / "mt_washington_crop.json"
MT_WASHINGTON = (-71.3033, 44.2706)
CROP_N = 4
FLAG0_NODE = (1, 1)  # (dj, di) inside the crop: the node with flag 0 in step A


# ---------------------------------------------------------------- crop

def crop_origin() -> tuple[int, int]:
    """(i0, j0) of the 4 x 4 node crop centred on Mt Washington (the summit lies between the 2nd and 3rd node each way)."""
    gx, gy = NODES.to_index(*MT_WASHINGTON)
    return int(np.floor(gx)) - 1, int(np.floor(gy)) - 1


def refresh_crop(path: Path = CROP_PATH) -> dict:
    from .dem import load_statics
    st = load_statics()
    i0, j0 = crop_origin()
    sl = (slice(j0, j0 + CROP_N), slice(i0, i0 + CROP_N))
    doc = {"version": 1, "i0": i0, "j0": j0, "nx": CROP_N, "ny": CROP_N, "dem_hash": st.dem_hash,
           "zlo_m": st.zlo_N[sl].astype(int).tolist(), "zhi_m": st.zhi_N[sl].astype(int).tolist(),
           "land": st.land_N[sl].astype(int).tolist(),
           "note": "decoded geometry (C2/C5) of the 4 x 4 nodes around Mt Washington, cut from W/.scratch/snow/dem"}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=1) + "\n")
    return doc


# ---------------------------------------------------------------- synthetic steps (deterministic)

def _synthetic_steps(crop: dict):
    """Two steps on the crop: levels in inches (9, 4, 4), snow level m, rate mm/h, flag; deterministic closed forms."""
    n = CROP_N
    jj, ii = np.mgrid[0:n, 0:n].astype(np.float64)
    k = np.arange(LEVELS, dtype=np.float64)[:, None, None]
    # cumulative snow rises with level; nodes differ; values span small (<1 in) to large (>40 in) codes
    a_lv = (0.3 + 0.9 * ii + 0.6 * jj)[None] * (1.0 + k) ** 1.35 * 0.55
    b_lv = a_lv * 1.6 + 0.4 * k + 0.2 * (ii + jj)[None]
    a = {"levels": a_lv, "sl": 300.0 + 75.0 * ii + 110.0 * jj, "rate": 0.15 + 0.9 * ii + 0.45 * jj,
         "flag": np.array([[85, 170, 170, 85], [170, 0, 170, 255], [85, 170, 170, 170], [255, 170, 85, 85]], np.uint8)}
    b = {"levels": b_lv, "sl": 280.0 + 60.0 * ii + 95.0 * jj, "rate": 0.4 + 1.1 * ii + 0.35 * jj,
         "flag": np.array([[85, 170, 170, 85], [170, 85, 170, 255], [85, 170, 170, 170], [255, 170, 85, 85]], np.uint8)}
    assert a["flag"][FLAG0_NODE] == 0
    return a, b


def _crop_bytes(step: dict) -> np.ndarray:
    """(4 layers, 4, 4, 3) bytes of a synthetic crop step, via the same code functions quantize_step uses."""
    n = CROP_N
    q = np.zeros((4, n, n, 3), dtype=np.uint8)
    codes = encode.snow_code(step["levels"])
    for kk in range(LEVELS):
        q[kk // 3, :, :, kk % 3] = codes[kk]
    q[3, :, :, 0] = encode.sl_code(step["sl"])
    q[3, :, :, 1] = encode.rate_code(step["rate"])
    q[3, :, :, 2] = step["flag"]
    return q


def _eval_crop(lon, lat, h, q, geom, i0, j0):
    """C3 paint path on crop arrays (indices shifted by the crop origin)."""
    def level_at(j, i, k):
        return encode.snow_decode(q[k // 3, j - j0, i - i0, k % 3])

    v, has = encode.eval_core(lon, lat, h, level_at, lambda j, i: q[3, j - j0, i - i0, 2],
                              lambda j, i: 10.0 * geom[j - j0, i - i0, 0].astype(np.float64),
                              lambda j, i: 10.0 * geom[j - j0, i - i0, 1].astype(np.float64))
    _inside, ci0, cj0, taps = encode._corners(lon, lat)
    sl = np.zeros(np.shape(lon))
    rate = np.zeros(np.shape(lon))
    for di, dj, w in taps:
        sl += w * encode.sl_decode(q[3, cj0 + dj - j0, ci0 + di - i0, 0])
        rate += w * encode.rate_decode(q[3, cj0 + dj - j0, ci0 + di - i0, 1])
    return v, has, sl, rate


def _sample_points(crop: dict, i0: int, j0: int):
    """Candidate (gx, gy, h, mixT, why) samples: node centres x level boundaries, below zlo / above zhi, cell interiors,
    around the flag-0 node, mixT 0 / 0.25 / 1."""
    zlo = np.array(crop["zlo_m"], dtype=np.float64)
    zhi = np.array(crop["zhi_m"], dtype=np.float64)
    mixes = (0.0, 0.25, 1.0)
    out = []
    m = 0
    # node centres (tap +1 must stay inside the crop): every level boundary z_k, plus below zlo, negative h, above zhi
    for dj in (1, 2):
        for di in (1, 2):
            lo, hi = zlo[dj, di], zhi[dj, di]
            hs = [lo + (hi - lo) * kk / 8.0 for kk in range(LEVELS)] + [lo - 120.0, -35.0, hi + 300.0]
            for h in hs:
                out.append((i0 + di, j0 + dj, h, mixes[m % 3], "node-centre"))
                m += 1
    rng = np.random.default_rng(20261002)
    for _ in range(36):
        gx = i0 + 0.05 + 2.9 * rng.random()
        gy = j0 + 0.05 + 2.9 * rng.random()
        h = float(rng.uniform(zlo.min() - 150.0, zhi.max() + 150.0))
        out.append((gx, gy, round(h, 3), mixes[m % 3], "cell-interior"))
        m += 1
    # around the flag-0 node (crop (1, 1)): has < 1 in step A
    fj, fi = FLAG0_NODE
    for ddx, ddy in ((0.0, 0.0), (0.3, 0.2), (-0.4, 0.5), (0.7, -0.6), (0.5, 0.5)):
        h = float(0.5 * (zlo[fj, fi] + zhi[fj, fi]))
        for mt in mixes:
            out.append((i0 + fi + ddx, j0 + fj + ddy, h, mt, "flag0-node"))
    return out


def golden(crop_path: Path = CROP_PATH) -> dict:
    crop = json.loads(Path(crop_path).read_text())
    i0, j0 = int(crop["i0"]), int(crop["j0"])
    zlo = np.array(crop["zlo_m"], dtype=np.int64)
    zhi = np.array(crop["zhi_m"], dtype=np.int64)
    land = np.array(crop["land"], dtype=bool)
    geom = np.zeros((CROP_N, CROP_N, 4), dtype=np.uint8)
    geom[..., 0] = np.clip(np.floor(zlo / 10.0), 0, 255)
    geom[..., 1] = np.clip(np.ceil(zhi / 10.0), 0, 255)
    geom[..., 2] = np.where(land, 255, 0)
    geom[..., 3] = 255
    a, b = _synthetic_steps(crop)
    qa, qb = _crop_bytes(a), _crop_bytes(b)
    samples = []
    for gx, gy, h, mt, why in _sample_points(crop, i0, j0):
        lon = float(-78.0 + 0.02 * gx)
        lat = float(50.0 - 0.015 * gy)
        # keep only points whose 4 taps lie inside the crop when evaluated from the serialised lon/lat (C3 formula)
        cgx = (lon + 78.0) / 0.02
        cgy = (50.0 - lat) / 0.015
        fi, fj = int(np.floor(cgx)), int(np.floor(cgy))
        if not (i0 <= fi <= i0 + CROP_N - 2 and j0 <= fj <= j0 + CROP_N - 2):
            continue
        va, ha, sla, ra = _eval_crop(np.array([lon]), np.array([lat]), np.array([h]), qa, geom, i0, j0)
        vb, hb, slb, rb = _eval_crop(np.array([lon]), np.array([lat]), np.array([h]), qb, geom, i0, j0)
        samples.append({"lon": lon, "lat": lat, "h": float(h), "mixT": float(mt),
                        "paint_in": float(encode.blend(va, vb, mt)[0]), "has": float(encode.blend(ha, hb, mt)[0]),
                        "snowlevel_m": float(encode.blend(sla, slb, mt)[0]), "rate_mm_h": float(encode.blend(ra, rb, mt)[0]),
                        "kind": why})

    def rgba_layers(q):
        return [[[int(q[L, j, i, 0]), int(q[L, j, i, 1]), int(q[L, j, i, 2]), 255] for j in range(CROP_N) for i in range(CROP_N)]
                for L in range(4)]

    return {
        "version": 1,
        "code": dict(encode.CODE),
        "crop": {"i0": i0, "j0": j0, "nx": CROP_N, "ny": CROP_N},
        "geometry_rgba": [[int(v) for v in geom[j, i]] for j in range(CROP_N) for i in range(CROP_N)],
        "stepA_rgba": rgba_layers(qa),
        "stepB_rgba": rgba_layers(qb),
        "samples": samples,
        "notes": [
            "Nodes are row-major within the crop: node index = (j - j0) * 4 + (i - i0); stepX_rgba[layer][node].",
            "Evaluate with the full-grid C3 constants: gx = (lon + 78) / 0.02, gy = (50 - lat) / 0.015, nx = 1151, ny = 1001; "
            "every sample's four taps lie inside the crop.",
            "paint_in = (1 - mixT) * value_A + mixT * value_B, where value is the C3 sum (not divided by has); has, snowlevel_m "
            "(bilinear of decoded aux R) and rate_mm_h (bilinear of decoded aux G) are blended with the same mixT.",
            "Byte codes round half up (floor(x + 0.5)). Geometry is the real decoded crop (dem_hash " + str(crop.get("dem_hash")) +
            "); the steps are synthetic. Step A has flag 0 at crop node (j, i) = (1, 1).",
        ],
    }


def write_golden(path: Path = GOLDEN_PATH, crop_path: Path = CROP_PATH) -> Path:
    doc = golden(crop_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=None, separators=(",", ":")) + "\n")
    return path


# ---------------------------------------------------------------- client fixture (C13)

def _trash(p: Path) -> None:
    if p.exists():
        dest = Path.home() / ".Trash" / f"{p.name}-{datetime.now().strftime('%Y%m%d%H%M%S%f')}"
        shutil.move(str(p), str(dest))


def client_fixture(replay_dir: Path, out_dir: Path, hours: list[int]) -> Path:
    """Copy a replay run into a self-contained fixture run with only `hours` (C13)."""
    replay_dir = Path(replay_dir)
    out_dir = Path(out_dir)
    idx = json.loads((replay_dir / "index.json").read_text())
    if idx.get("version") != 1:
        raise ValueError("index.json version != 1")
    by_h = {int(s["h"]): s for s in idx["steps"]}
    missing = [h for h in hours if h not in by_h]
    if missing:
        raise KeyError(f"hours {missing} not in {replay_dir / 'index.json'}")
    hours = sorted(hours)
    if hours[0] != 0:
        raise ValueError("the fixture must keep h = 0 (C4: steps[0].h = 0)")
    stage = out_dir.with_name(out_dir.name + ".staging")
    _trash(stage)
    (stage / "static").mkdir(parents=True)
    geom_src = (replay_dir / idx["levels"]["geometry"]).resolve()
    geom_name = f"geometry-{idx['levels']['dem_hash']}.png"
    if geom_src.name != geom_name:
        raise ValueError(f"geometry file {geom_src.name} does not match dem_hash {idx['levels']['dem_hash']}")
    shutil.copyfile(geom_src, stage / "static" / geom_name)
    steps = []
    for h in hours:
        s = dict(by_h[h])
        shutil.copyfile(replay_dir / s["file"], stage / s["file"])
        if s.get("lift"):
            shutil.copyfile(replay_dir / s["lift"], stage / s["lift"])
        steps.append(s)
    new = dict(idx)
    new["steps"] = steps
    new["levels"] = dict(idx["levels"], geometry=f"static/{geom_name}")
    if idx.get("ground"):
        shutil.copyfile(replay_dir / idx["ground"]["file"], stage / idx["ground"]["file"])
    if idx.get("points"):
        pts = json.loads((replay_dir / idx["points"]).read_text())
        pos = [pts["hours"].index(h) for h in hours]
        pts["hours"] = hours
        for p in pts["points"].values():
            p["cum"] = [[row[i] for i in pos] for row in p["cum"]]
            p["sl"] = [p["sl"][i] for i in pos]
        (stage / idx["points"]).write_text(json.dumps(pts, separators=(",", ":")))
    (stage / "index.json").write_text(json.dumps(new, indent=1))
    _trash(out_dir)
    stage.rename(out_dir)
    return out_dir


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Snow golden vectors and client fixture (CONTRACTS C13)")
    ap.add_argument("--golden", action="store_true")
    ap.add_argument("--refresh-crop", action="store_true")
    ap.add_argument("--client", action="store_true")
    ap.add_argument("--from-replay", default="E09")
    ap.add_argument("--hours", default="0,6,12,24,36,48")
    ap.add_argument("--replay-root", default=str(APP / "public" / "cache" / "snow" / "replay"))
    ap.add_argument("--out", default=str(APP / "public" / "snow-fixture"))
    a = ap.parse_args(argv)
    if a.refresh_crop:
        refresh_crop()
        print(f"wrote {CROP_PATH}")
    if a.golden:
        p = write_golden()
        print(f"wrote {p} ({p.stat().st_size} bytes)")
    if a.client:
        out = client_fixture(Path(a.replay_root) / a.from_replay, Path(a.out), [int(x) for x in a.hours.split(",")])
        print(f"wrote {out}")
    if not (a.golden or a.refresh_crop or a.client):
        ap.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
