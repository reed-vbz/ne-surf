"""Global GFS-Wave grids for the ocean explorer; no synthetic extrapolation.

Keep native 0.25-degree values, all three swell partitions and explicit missing
cells. Forecast files are immutable, cycle-scoped and verified before index swap.
"""
from __future__ import annotations
import argparse
import gzip
import hashlib
import logging
import struct
from datetime import datetime, timedelta, timezone
from pathlib import Path
import numpy as np
from .common import CACHE_DIR, decode_grib_messages, make_session, parse_hours, write_json
from .fetch_ww3 import AWS_BASE, _parse_idx, messages_to_fields

LOG = logging.getLogger("nesurf.ocean")
GRID = "global.0p25"
FIELDS = ["hs", "wind_speed", "wind_dir", "wind_hs", "wind_tp", "wind_dp"] + [f"swell{p}_{v}" for p in (1, 2, 3) for v in ("hs", "tp", "dp")]
SCALES = [100] * len(FIELDS)
WANTED = {"HTSGW", "WIND", "WDIR", "WVHGT", "WVPER", "WVDIR", "SWELL", "SWPER", "SWDIR"}
MAGIC = 0x314F534E  # NSO1, little endian

def url_for(cycle, hour):
    return f"{AWS_BASE}/gfs.{cycle:%Y%m%d}/{cycle:%H}/wave/gridded/gfswave.t{cycle:%H}z.{GRID}.f{hour:03d}.grib2"

def latest_cycle(session, last_hour):
    now = datetime.now(timezone.utc)
    start = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
    for back in range(8):
        cycle = start - timedelta(hours=6 * back)
        r = session.get(url_for(cycle, last_hour) + ".idx", timeout=30)
        if r.status_code == 200 and len(_parse_idx(r.text)) >= 19:
            return cycle
    raise RuntimeError("No complete global wave cycle in the last 48 hours")

def fetch_messages(session, cycle, hour):
    url = url_for(cycle, hour)
    r = session.get(url + ".idx", timeout=40); r.raise_for_status()
    rows = _parse_idx(r.text)
    spans = []
    for i, (start, var, _) in enumerate(rows):
        if var not in WANTED: continue
        end = rows[i+1][0] - 1 if i+1 < len(rows) else None
        if spans and spans[-1][1] is not None and spans[-1][1] + 1 == start:
            spans[-1][1] = end
        else:
            spans.append([start, end])
    if not spans: raise ValueError("Empty global GRIB index")
    chunks = []
    for start, end in spans:
        r = session.get(url, headers={"Range": f"bytes={start}-{end if end is not None else ''}"}, timeout=90)
        r.raise_for_status()
        if r.status_code != 206 or not r.headers.get("Content-Range", "").startswith(f"bytes {start}-"):
            raise ValueError("NOAA byte-range response was not the requested interval")
        if end is not None and len(r.content) != end-start+1: raise ValueError("Truncated GRIB range")
        if not r.content.startswith(b"GRIB"): raise ValueError("Not GRIB data")
        chunks.append(r.content)
    return decode_grib_messages(b"".join(chunks))

def pack_fields(fields, shape, cycle, valid, hour):
    header = struct.pack("<8I", MAGIC, 1, *shape, int(cycle.timestamp()), int(valid.timestamp()), hour, len(FIELDS))
    blocks = []
    for name, scale in zip(FIELDS, SCALES):
        a = fields[name]
        if a.shape != tuple(shape): raise ValueError(f"Wrong shape: {name}")
        finite = np.isfinite(a)
        upper = 360 if name.endswith("dp") or name == "wind_dir" else 100 if name.endswith("tp") else 150
        if np.any((a[finite] < 0) | (a[finite] > upper)): raise ValueError(f"Out-of-range {name}")
        encoded = np.full(a.shape, 65535, dtype="<u2")
        encoded[finite] = np.rint(a[finite] * scale).astype("<u2")
        blocks.append(encoded.tobytes())
    return gzip.compress(header + b"".join(blocks), compresslevel=4, mtime=0)

def run(out: Path, hours: list[int], cycle=None):
    session = make_session()
    cycle = cycle or latest_cycle(session, max(hours))
    key = cycle.strftime("%Y%m%d%H")
    target = out / key; target.mkdir(parents=True, exist_ok=True)
    steps = []; expected_lat = expected_lon = None
    for hour in hours:
        path = target / f"f{hour:03d}.bin.gz"
        messages = fetch_messages(session, cycle, hour)
        lat, lon, valid_iso, fields = messages_to_fields(messages)
        valid = datetime.fromisoformat(valid_iso.replace("Z", "+00:00"))
        if valid != cycle + timedelta(hours=hour): raise ValueError("Forecast valid time mismatch")
        for m in messages:
            if m["valid_time"] != valid_iso or m["forecast_hour"] != hour or not np.array_equal(lat, m["lat"]) or not np.array_equal(lon, m["lon"]):
                raise ValueError("Mixed forecast grid/time in GRIB messages")
        if len(lat) != 721 or len(lon) != 1440 or not np.allclose(np.diff(lat), .25, atol=3e-5) or not np.allclose(np.diff(lon), .25, atol=3e-5):
            raise ValueError("Unexpected global 0.25-degree geometry")
        if expected_lat is not None and (not np.array_equal(lat, expected_lat) or not np.array_equal(lon, expected_lon)):
            raise ValueError("Grid changed between frames")
        expected_lat, expected_lon = lat, lon
        packed = pack_fields(fields, (len(lat), len(lon)), cycle, valid, hour)
        # Frame identity also includes content hash; rerunning a cycle cannot mix old/new bytes.
        digest = hashlib.sha256(packed).hexdigest()
        path = target / f"f{hour:03d}-{digest[:12]}.bin.gz"
        path.write_bytes(packed)
        steps.append({"hour": hour, "valid_time": valid_iso, "file": f"{key}/{path.name}", "sha256": digest, "bytes": len(packed)})
        LOG.info("%s f%03d: %.2f MB, max Hs %.2f m", key, hour, len(packed)/1e6, np.nanmax(fields["hs"]))
    index = {"version": 1, "model": "NOAA GFS-Wave / WAVEWATCH III", "grid": GRID,
             "cycle": cycle.strftime("%Y-%m-%dT%H:00:00Z"), "generated_at": datetime.now(timezone.utc).isoformat(),
             "shape": [len(lat), len(lon)], "lat0": round(float(lat[0])*4)/4, "lon0": round(float(lon[0])*4)/4, "resolution": .25,
             "fields": FIELDS, "scales": SCALES, "missing": 65535, "steps": steps,
             "source": url_for(cycle, hours[0]), "direction_convention": "degrees true FROM",
             "height_convention": "significant wave height, metres; not surf face height",
             "display": "Native spatial samples; discrete forecast times. Moving glyphs illustrate direction only, not resolved wave phase."}
    write_json(out / "index.json", index, ndigits=6)
    return index

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=CACHE_DIR / "ocean")
    ap.add_argument("--hours", default="0:168:6")
    ap.add_argument("--cycle")
    a = ap.parse_args()
    hours = sorted(set(parse_hours(a.hours)))
    if not hours or any(h < 0 or h > 384 or (h > 120 and h % 3) for h in hours): ap.error("Invalid forecast hours")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    cycle = datetime.strptime(a.cycle, "%Y%m%d%H").replace(tzinfo=timezone.utc) if a.cycle else None
    run(a.out, hours, cycle)

if __name__ == "__main__": main()
