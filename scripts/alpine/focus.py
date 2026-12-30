"""One independent optical texture for close inspection of each ski network.
Center the frame on mapped trails and lift endpoints, never on a town centroid.
"""

import numpy as np
from PIL import Image
from sources import *
from quebec import group, URL


def focus(k):
    p = places[k]
    h = p["header"]
    x, y, s, length = frame(k)
    network = list(h["at"])
    for name, line in h["lifts"]:
        network.extend(zip(line[::2], line[1::2]))
    for _, _, line in h.get("runs", []):
        network.extend(zip(line[::2], line[1::2]))
    if h["trails"]:
        trails = json.loads((PUB / "atlas/trails" / f"{k}.json").read_text())
        a, b, c = [int(v) / 1e9 for v in trails["frame"].split("/")]
        for _, _, line in trails["runs"]:
            network.extend(
                (
                    (0.5 + (a + (u / 65535 - 0.5) * c - x) / s) * 65535,
                    (0.5 + (b + (v / 65535 - 0.5) * c - y) / s) * 65535,
                )
                for u, v in zip(line[::2], line[1::2])
            )
    points = (np.array(network) / 65535 - 0.5) * length
    hi = points.max(axis=0)
    lo = points.min(axis=0)
    center = (hi + lo) / 2
    span = max(750, min(1950, (hi - lo).max() * 0.85))
    return [round(float(center[0]), 2), round(float(-center[1]), 2), round(float(span), 2)]


def closeup(k):
    p = places[k]
    x, y, s, length = frame(k)
    a, b, side = focus(k)
    cx = (x - 0.5 + s * a / length) * WORLD
    cy = (0.5 - y + s * b / length) * WORLD
    r = side / 2 * s / length * WORLD
    box = ",".join("%.4f" % v for v in (cx - r, cy - r, cx + r, cy + r))
    n = projected_size(1664 if p["curated"] else 1280)
    target = CACHE / (k + "-optical." + ("png" if p["ca"] else "jpg"))
    if p["ca"]:
        names = group(k)
        if not names:
            return False
        args = dict(
            SERVICE="WMS",
            VERSION="1.3.0",
            REQUEST="GetMap",
            CRS="EPSG:3857",
            LAYERS=",".join(names),
            STYLES="",
            BBOX=box,
            WIDTH=n,
            HEIGHT=n,
            FORMAT="image/png",
            TRANSPARENT="TRUE",
        )
        url = URL + urlencode(args)
    else:
        args = dict(
            bbox=box,
            bboxSR=3857,
            imageSR=3857,
            format="jpg",
            size=f"{n},{n}",
            f="image",
            compressionQuality=88,
        )
        url = (
            "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?"
            + urlencode(args)
        )
    ok = download(target, url, (b"\x89PNG", b"\xff\xd8"), 10000, 3)
    if ok:
        im = Image.open(target).convert("RGBA")
        sample = np.array(im.resize((100, 100)))
        if np.min(sample[:, :, 3]) < 248 or (sample[:, :, :3].min(axis=2) > 248).mean() > 0.001:
            return False
        dest = OUT / "optical" / (k + ".webp")
        dest.parent.mkdir(exist_ok=True, parents=True)
        im.convert("RGB").save(dest, "WEBP", quality=62, method=4)
        print(k, n, side, dest.stat().st_size, flush=True)
    return ok


if __name__ == "__main__":
    keys = sorted(
        [k for k, p in places.items() if p["kind"] == "ski" and (not p["ca"] or p["province"] == "qc")],
        key=lambda k: (not places[k]["curated"], k),
    )
    batch(closeup, sys.argv[1:] or keys, 2)
