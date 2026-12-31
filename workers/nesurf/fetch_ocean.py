"""Global GFS-Wave grids for the ocean explorer; no synthetic extrapolation.

Keep native 0.25-degree values, all three swell partitions and explicit missing
cells. Forecast files are immutable, cycle-scoped and verified before index swap.

Finished frames are also kept per cycle in workers/.scratch/ocean-frames: a build that fails or times out resumes where
it stopped instead of downloading every frame again (a slow evening once took 40 min, hit the build's limit 3 frames
short, and started over). PREFETCH frames download at once; decoding stays one at a time, in hour order.
"""
from __future__ import annotations
import argparse
import fcntl
import gzip
import hashlib
import io
import json
import logging
import os
import shutil
import struct
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
import numpy as np
from .common import CACHE_DIR, SCRATCH_DIR, decode_grib_messages, make_session, parse_hours, write_json
from .fetch_ww3 import AWS_BASE, _parse_idx, messages_to_fields
from .wave_context import region_sample

LOG = logging.getLogger("nesurf.ocean")
GRID = "global.0p25"
FIELDS = ["hs", "wind_speed", "wind_dir", "wind_hs", "wind_tp", "wind_dp"] + [f"swell{p}_{v}" for p in (1, 2, 3) for v in ("hs", "tp", "dp")]
SCALES = [100] * len(FIELDS)
WANTED = {"HTSGW", "WIND", "WDIR", "WVHGT", "WVPER", "WVDIR", "SWELL", "SWPER", "SWDIR"}
MAGIC = 0x314F534E  # NSO1, little endian
FRAMES = SCRATCH_DIR / "ocean-frames"   # finished frames of the cycle being built, kept across build attempts
PREFETCH = 4                            # frames downloading at once (S3 byte ranges; the wait is the network)
# The packing a cached frame must have been made with: a frame from before an encoding change is never reused
FORMAT = hashlib.sha256(json.dumps([MAGIC, 1, FIELDS, SCALES]).encode()).hexdigest()[:12]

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

def fetch_raw(session, cycle, hour) -> bytes:
    """The wanted GRIB messages of one frame, read as byte ranges located by its .idx."""
    url = url_for(cycle, hour)
    r = session.get(url + ".idx", timeout=40); r.raise_for_status()
    rows = _parse_idx(r.text)
    spans = []
    for i, (start, var, _) in enumerate(rows):
        # A chart-only peak period immediately follows total height in GFS.
        # Include it in that byte range only. Never add a round-trip or a
        # required partition to the existing global forecast format.
        adjacent_period = var == "PERPW" and i > 0 and rows[i-1][1] == "HTSGW"
        if var not in WANTED and not adjacent_period: continue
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
    return b"".join(chunks)

def fetch_messages(session, cycle, hour):
    return decode_grib_messages(fetch_raw(session, cycle, hour))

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

def iso_of(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:00:00Z")

def cached_frame(folder: Path, cycle: datetime, hour: int) -> dict | None:
    """A frame an earlier attempt finished with today's packing: its sidecar is written last, the bytes must still hash
    to it, and its own header must name this cycle, hour, grid and field count."""
    valid = cycle + timedelta(hours=hour)
    try:
        meta = json.loads((folder / f"f{hour:03d}.json").read_text())
        blob = (folder / meta["name"]).read_bytes()
        ny, nx = meta["shape"]; float(meta["lat0"]); float(meta["lon0"])
        header = struct.unpack("<8I", gzip.GzipFile(fileobj=io.BytesIO(blob)).read(32))
    except (OSError, ValueError, KeyError, TypeError, EOFError, struct.error):
        return None
    ok = (meta.get("format") == FORMAT and meta.get("cycle") == iso_of(cycle) and meta.get("hour") == hour and meta.get("valid_time") == iso_of(valid)
          and meta.get("bytes") == len(blob) and meta.get("sha256") == hashlib.sha256(blob).hexdigest()
          and header == (MAGIC, 1, ny, nx, int(cycle.timestamp()), int(valid.timestamp()), hour, len(FIELDS)))
    return meta if ok else None

def store_frame(folder: Path, packed: bytes, meta: dict) -> None:
    """Frame bytes first, then the sidecar (each written whole, then renamed): a sidecar means a complete frame."""
    for path, data in ((folder / meta["name"], packed), (folder / f"f{meta['hour']:03d}.json", json.dumps(meta).encode())):
        part = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.part")   # a writer's own temp name
        part.write_bytes(data); os.replace(part, path)

def place(src: Path, dst: Path) -> None:
    """The cached frame into the output folder: a hard link on the same volume (no second copy), else a copy."""
    dst.unlink(missing_ok=True)
    try: os.link(src, dst)
    except OSError: shutil.copyfile(src, dst)

def prune_frames(keep: str) -> None:
    """Only the cycle being built is kept (~0.55 GB). Called only while this run has the cache to itself (see run)."""
    if FRAMES.is_dir():
        for d in FRAMES.iterdir():
            if d.is_dir() and d.name != keep: shutil.rmtree(d, ignore_errors=True)

def run(out: Path, hours: list[int], cycle=None, resume=True):
    session = make_session()
    cycle = cycle or latest_cycle(session, max(hours))
    key = cycle.strftime("%Y%m%d%H")
    target = out / key; target.mkdir(parents=True, exist_ok=True)
    FRAMES.mkdir(parents=True, exist_ok=True)
    with (FRAMES / ".lock").open("w") as lock:
        # Every run holds the cache shared; pruning other cycles needs it exclusively, so a second download (a manual run
        # of another cycle) never deletes the folder this one is filling. Busy: skip the prune this time.
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB); prune_frames(key)
        except BlockingIOError:
            pass
        fcntl.flock(lock, fcntl.LOCK_SH)
        return _run(out, target, hours, cycle, key, resume)

def _run(out: Path, target: Path, hours: list[int], cycle: datetime, key: str, resume: bool):
    folder = FRAMES / key; folder.mkdir(parents=True, exist_ok=True)
    have = {h: m for h in hours if (m := cached_frame(folder, cycle, h))} if resume else {}
    if have: LOG.info("%s: resuming, %d of %d frames already downloaded", key, len(have), len(hours))
    local = threading.local()
    def download(hour):
        if not hasattr(local, "session"): local.session = make_session()   # one session per download thread
        return fetch_raw(local.session, cycle, hour)
    todo = iter([h for h in hours if h not in have])
    steps = []; grid = None; expected_lat = expected_lon = None
    regional = {}
    with ThreadPoolExecutor(max_workers=PREFETCH) as pool:
        pending = {}
        def top_up():   # at most PREFETCH raw frames in memory: the downloads run ahead of the decoding, never far
            while len(pending) < PREFETCH and (h := next(todo, None)) is not None:
                pending[h] = pool.submit(download, h)
        top_up()
        for hour in hours:
            meta = have.get(hour)
            if meta is None:
                messages = decode_grib_messages(pending.pop(hour).result()); top_up()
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
                meta = {"format": FORMAT, "cycle": iso_of(cycle), "hour": hour, "valid_time": valid_iso, "name": f"f{hour:03d}-{digest[:12]}.bin.gz",
                        "sha256": digest, "bytes": len(packed), "shape": [len(lat), len(lon)],
                        "lat0": round(float(lat[0])*4)/4, "lon0": round(float(lon[0])*4)/4}
                meta["regional"] = region_sample(cycle, hour, lat, lon, fields)
                store_frame(folder, packed, meta)
                LOG.info("%s f%03d: %.2f MB, max Hs %.2f m", key, hour, len(packed)/1e6, np.nanmax(fields["hs"]))
            frame_grid = (tuple(meta["shape"]), meta["lat0"], meta["lon0"])
            if grid is not None and frame_grid != grid: raise ValueError("Grid changed between frames")
            grid = frame_grid
            place(folder / meta["name"], target / meta["name"])
            regional[str(hour)] = meta.get("regional")
            steps.append({"hour": hour, "valid_time": meta["valid_time"], "file": f"{key}/{meta['name']}", "sha256": meta["sha256"], "bytes": meta["bytes"]})
    index = {"version": 1, "model": "NOAA GFS-Wave / WAVEWATCH III", "grid": GRID,
             "cycle": iso_of(cycle), "generated_at": datetime.now(timezone.utc).isoformat(),
             "shape": list(grid[0]), "lat0": grid[1], "lon0": grid[2], "resolution": .25,
             "fields": FIELDS, "scales": SCALES, "missing": 65535, "steps": steps,
             "source": url_for(cycle, hours[0]), "direction_convention": "degrees true FROM",
             "height_convention": "significant wave height, metres; not surf face height",
             "display": "Native spatial samples; discrete forecast times. Moving glyphs illustrate direction only, not resolved wave phase."}
    # Optional small sidecar for the next job in this same staging directory.
    # A resumed pre-upgrade cache remains valid without the extra fields.
    if all(regional.values()) or (target / "regional.json").exists():
        write_json(target / "regional.json", regional)
    write_json(out / "index.json", index, ndigits=6)
    return index

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=CACHE_DIR / "ocean")
    ap.add_argument("--hours", default="0:168:3")
    ap.add_argument("--cycle")
    ap.add_argument("--no-resume", action="store_true", help="download every frame again, ignoring frames kept from earlier attempts")
    a = ap.parse_args()
    hours = sorted(set(parse_hours(a.hours)))
    if not hours or any(h < 0 or h > 384 or (h > 120 and h % 3) for h in hours): ap.error("Invalid forecast hours")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    cycle = datetime.strptime(a.cycle, "%Y%m%d%H").replace(tzinfo=timezone.utc) if a.cycle else None
    run(a.out, hours, cycle, resume=not a.no_resume)

if __name__ == "__main__": main()
