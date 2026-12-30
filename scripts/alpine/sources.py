"""Offline terrain build. Use a persistent, non-public cache outside the repo.
Downloads stay out of the app and of forecast generation. Works with the existing
field atlas, including its corrected McIntyre location and padded resort frames.
"""

from pathlib import Path
import concurrent.futures as cf
from urllib.parse import urlencode
import time, re, json, gzip, math, os, subprocess, sys

ROOT = Path(__file__).resolve().parents[2]
PUB = ROOT / "public"
OUT = PUB / "atlas/alpine"
CACHE = Path(os.environ.get("ALPINE_CACHE", ROOT / "workers/.scratch/alpine"))
CACHE.mkdir(parents=True, exist_ok=True)
WORLD = 40075016.68557849
places = {}
# Optional OpenSkiMap supplements have their own registration. The forecast
# catalog and the original atlas remain immutable. Start a fresh cache when
# changing the ski export so cached rasters always refer to the same frame.
registration_path = CACHE / "registrations.json"
registrations = json.loads(registration_path.read_text()) if registration_path.exists() else {}
for row in json.loads((PUB / "data/mountains.json").read_text())["mountains"]:
    key = row["id"]
    with gzip.open(PUB / "atlas/field" / f"{key}.bin") as f:
        header = json.loads(f.read(int.from_bytes(f.read(4), "little")))
    shifted = key in registrations and registrations[key]["frame"] != header["frame"]
    header = registrations.get(key, header)
    prov = re.search(r"-([a-z]{2})(?:-\d+)?$", key)[1]
    places[key] = dict(
        row, header=header, province=prov, shifted=shifted, ca=prov in ("qc", "nb", "ns", "nl", "on", "pe")
    )


def frame(key, region=False):
    t = places[key]["header"]
    x, y, s = t["frame"]
    span = t["span"]
    if region:
        w = 56000 if span >= 5000 else 28000
        s *= w / span
        span = w
    return x, y, s, span


def bounds(key, region=False):
    x, y, s, _ = frame(key, region)
    return [
        (x - 0.5 - s * 0.5) * WORLD,
        (0.5 - y - s * 0.5) * WORLD,
        (x - 0.5 + s * 0.5) * WORLD,
        (0.5 - y + s * 0.5) * WORLD,
    ]


def download(path, url, magic, minimum=512, attempts=3):
    if path.exists() and path.stat().st_size >= minimum:
        return True
    for n in range(attempts):
        v = subprocess.run(
            ["/usr/bin/curl", "-fsSL", "--connect-timeout", "12", "--max-time", "85", url],
            capture_output=True,
        )
        if not v.returncode and v.stdout.startswith(magic) and len(v.stdout) >= minimum:
            path.write_bytes(v.stdout)
            return True
        if n + 1 < attempts:
            time.sleep(2 ** (n + 1))
    print("Unavailable", path.name, v.returncode, v.stderr[:75], flush=True)
    return False


def projected_size(n):
    # Keep a square field of view on retries against an unavailable image size.
    return n + int(os.environ.get("ALPINE_EXTRA_PIXELS", "0"))


def usgs(item):
    key, image = item
    p = places[key]
    priority = p["curated"] or p["summit_m"] - p["base_m"] > 460
    photo_size = (2256 if priority else 1800) if p["page"] else 680
    size = projected_size(photo_size if image else 1664 if priority else 1152)
    target = CACHE / (key + ("-forest.jpg" if image else "-detail.tif"))
    if target.exists():
        return True
    service = (
        "imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery"
        if image
        else "elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation"
    )
    args = dict(
        bbox=",".join("%.4f" % v for v in bounds(key)),
        bboxSR=3857,
        imageSR=3857,
        format="jpg" if image else "tiff",
        size=f"{size},{size}",
        f="image",
        interpolation="RSP_BilinearInterpolation",
    )
    if image:
        args.update(compressionQuality=90)
    else:
        args.update(pixelType="F32", renderingRule='{"rasterFunction":"None"}')
    status = download(
        target,
        "https://" + service + "/ImageServer/exportImage?" + urlencode(args),
        (b"\xff\xd8",) if image else (b"II", b"MM"),
        10000,
    )
    if status:
        print(target.name, target.stat().st_size, flush=True)
    return status


def batch(fn, items, threads=3):
    with cf.ThreadPoolExecutor(threads) as pool:
        result = list(pool.map(fn, items))
    print(f"{sum(result)}/{len(result)} available", flush=True)
    return all(result)


if __name__ == "__main__":
    if sys.argv[1:] == ["peaks"]:
        sys.exit(
            0
            if batch(usgs, [(k, True) for k, p in places.items() if not p["ca"] and not p["page"]], 2)
            else 1
        )
    keys = sys.argv[1:] or [k for k, p in places.items() if not p["ca"] and p["page"]]
    if not batch(usgs, [(k, image) for k in keys for image in (True, False)], 3):
        sys.exit(1)
