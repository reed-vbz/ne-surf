"""
Storm cells for the map's volumetric radar layer, from NOAA MRMS (Multi-Radar/Multi-Sensor) on the public
noaa-mrms-pds bucket: EchoTop_18 (height of the 18 dBZ echo top, km) and MergedReflectivityQCComposite (dBZ).
Both are 0.01° CONUS grids (7000 × 3500, lat 55 → 20 descending, lon −130 → −60). The two most recent files
whose timestamps agree within STAMP_TOLERANCE_S are cropped to the map bbox and block-reduced to CELL_DEG
cells (max within the block). A cell is kept when composite reflectivity ≥ MIN_DBZ; its column height is the
echo top. No motion vectors exist in these products, so cells are a snapshot — the map does not invent drift.

    PYTHONPATH=. .venv/bin/python -m nesurf.fetch_storms          # → public/cache/storms/latest.json
"""
from __future__ import annotations

import gzip
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .common import make_session

SESSION = make_session()

BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com"
PRODUCTS = {"top": "EchoTop_18_00.50", "dbz": "MergedReflectivityQCComposite_00.50"}
BBOX = (-78.0, 35.0, -60.0, 50.0)          # W, S, E, N — the overview frame; MRMS ends at −60°
CELL_DEG = 0.05                            # 5 × 5 native cells → ~4 km columns
MIN_DBZ = 18.0
STAMP_TOLERANCE_S = 300
OUT = Path(__file__).resolve().parents[2] / "public" / "cache" / "storms" / "latest.json"


def latest_key(product: str, day: str) -> str | None:
    url = f"{BUCKET}/?list-type=2&prefix=CONUS/{product}/{day}/"
    r = SESSION.get(url, timeout=30); r.raise_for_status()
    keys = re.findall(r"<Key>([^<]+)</Key>", r.text)
    return keys[-1] if keys else None


def stamp(key: str) -> datetime:
    m = re.search(r"_(\d{8})-(\d{6})\.grib2", key)
    return datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)


def read_grid(key: str) -> tuple[np.ndarray, dict]:
    import eccodes as ec
    r = SESSION.get(f"{BUCKET}/{key}", timeout=120); r.raise_for_status()
    raw = gzip.decompress(r.content)
    gid = ec.codes_new_from_message(raw)
    try:
        meta = {k: ec.codes_get(gid, k) for k in ("Ni", "Nj", "latitudeOfFirstGridPointInDegrees", "longitudeOfFirstGridPointInDegrees", "iDirectionIncrementInDegrees", "jDirectionIncrementInDegrees", "jScansPositively")}
        vals = ec.codes_get_values(gid).reshape(meta["Nj"], meta["Ni"])
    finally:
        ec.codes_release(gid)
    if meta["jScansPositively"]:
        vals = vals[::-1]
    return vals, meta


def crop_reduce(vals: np.ndarray, meta: dict, reducer=np.max) -> tuple[np.ndarray, float, float]:
    lat0, lon0 = meta["latitudeOfFirstGridPointInDegrees"], meta["longitudeOfFirstGridPointInDegrees"]
    if lon0 > 180: lon0 -= 360
    di, dj = meta["iDirectionIncrementInDegrees"], meta["jDirectionIncrementInDegrees"]
    w, s, e, n = BBOX
    j0, j1 = int(round((lat0 - n) / dj)), int(round((lat0 - s) / dj))       # rows run north → south
    i0, i1 = int(round((w - lon0) / di)), int(round((e - lon0) / di))
    sub = vals[max(0, j0):j1, max(0, i0):i1]
    k = int(round(CELL_DEG / di))
    rows, cols = sub.shape[0] // k, sub.shape[1] // k
    sub = sub[: rows * k, : cols * k].reshape(rows, k, cols, k)
    red = reducer(reducer(sub, axis=3), axis=1)
    return red, n - (max(0, j0) - j0) * dj, w + (max(0, i0) - i0) * di


def main() -> int:
    day = datetime.now(timezone.utc).strftime("%Y%m%d")
    keys = {name: latest_key(product, day) for name, product in PRODUCTS.items()}
    if not all(keys.values()):
        print("MRMS listing empty", file=sys.stderr); return 1
    t_top, t_dbz = stamp(keys["top"]), stamp(keys["dbz"])
    if abs((t_top - t_dbz).total_seconds()) > STAMP_TOLERANCE_S:
        print(f"MRMS products disagree in time: {t_top} vs {t_dbz}", file=sys.stderr); return 1
    top, meta = read_grid(keys["top"])
    dbz, meta2 = read_grid(keys["dbz"])
    if top.shape != dbz.shape:
        print("MRMS grids differ", file=sys.stderr); return 1
    top = np.where(top < 0, 0.0, top)                    # −1/−3 = no echo / missing
    dbz = np.where(dbz < -30, np.nan, dbz)
    top_r, lat_n, lon_w = crop_reduce(top, meta)
    dbz_r, _, _ = crop_reduce(np.nan_to_num(dbz, nan=-99.0), meta2)
    cells = []
    for j in range(top_r.shape[0]):
        for i in range(top_r.shape[1]):
            if dbz_r[j, i] >= MIN_DBZ and top_r[j, i] > 0:
                cells.append([round(lon_w + (i + .5) * CELL_DEG, 3), round(lat_n - (j + .5) * CELL_DEG, 3), int(top_r[j, i] * 1000), round(float(dbz_r[j, i]), 1)])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        "source": "NOAA MRMS CONUS: EchoTop_18 (18 dBZ echo-top height) + MergedReflectivityQCComposite",
        "source_keys": keys, "valid_time": t_dbz.isoformat().replace("+00:00", "Z"),
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "bbox": BBOX, "cell_deg": CELL_DEG, "min_dbz": MIN_DBZ, "columns": "[lon, lat, echo_top_m, composite_dbz]",
        "note": "Snapshot only: MRMS publishes no cell motion, so the map does not animate drift. Column height is the 18 dBZ echo top, not cloud top.",
        "cells": cells,
    }, separators=(",", ":")))
    print(f"{len(cells)} storm cells ≥ {MIN_DBZ} dBZ at {t_dbz:%Y-%m-%d %H:%M}Z → {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
