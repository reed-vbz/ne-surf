"""Supplement ski fields which had no usable run layer.

Consume the same OpenSkiMap daily GeoJSON as scripts/skiProfiles.mjs.
Never promote a polygon boundary, lift cable, indoor piste, unnamed nearby
resort or a proximity guess to an outdoor ski run. A separate, wider field
can include both the original forecast points and outlying trailheads.
"""

from sources import *
from collections import defaultdict

# New OpenSkiMap identities verified by name and geographic footprint.
RENAMED = {
    "bolton-valley-resort-vt": "58a8eaf51064587c7b2426a3dcebae8e185bb78b",
    "mont-grand-fonds-qc": "25caa6e00f5875fc204f0d762e63632589e0fcb0",
}


def mercator(lon, lat, *unused):
    return ((lon + 180) / 360, 0.5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi))


def candidates():
    corrections = json.loads((ROOT / "scripts/ski-area-ids.json").read_text())
    profiles = defaultdict(list)
    for k, p in places.items():
        if p["kind"] != "ski" or p["header"]["trails"] or k == "big-snow-american-dream-nj":
            continue
        key = RENAMED.get(k) or corrections.get(k) or p["source"].split(":")[1]
        profiles[key].append(k)
    return profiles


def collect(path, ids, lift=False):
    result = defaultdict(list)
    open_input = gzip.open if path.suffix == ".gz" else open
    with open_input(path, "rb") as src:
        for line in src:
            if b'"properties"' not in line:
                continue
            f = json.loads(line.strip().rstrip(b","))
            props = f["properties"]
            g = f["geometry"]
            if props.get("status") != "operating" or g["type"] != "LineString":
                continue
            if not lift and "downhill" not in (props.get("uses") or props.get("activities") or []):
                continue
            if props.get("indoor"):
                continue
            line = g["coordinates"]
            if len(line) < 2:
                continue
            matches = set()
            for area in props.get("skiAreas") or []:
                a = area["properties"]
                for k in ids.get(a["id"], []):
                    p = places[k]
                    if k in RENAMED and a.get("name") != p["name"]:
                        continue
                    if any(
                        not all(map(math.isfinite, q[:2]))
                        or abs(q[0] - p["lon"]) > 0.16
                        or abs(q[1] - p["lat"]) > 0.12
                        for q in line
                    ):
                        continue
                    matches.add(k)
            for k in matches:
                result[k].append(
                    (
                        (props.get("name") or "").strip(),
                        props.get("difficulty") or "",
                        [mercator(*q) for q in line],
                    )
                )
    return result


def aligned(k, runs, lifts):
    p = places[k]
    header = dict(p["header"])
    cx, cy, s = header["frame"]
    scale = header["span"] / s
    stations = [mercator(*p[key]) for key in ("summit", "mid", "base")]
    if not lifts:
        for name, line in header["lifts"]:
            lifts.append(
                (
                    name,
                    "",
                    [
                        (cx + (u / 65535 - 0.5) * s, cy + (v / 65535 - 0.5) * s)
                        for u, v in zip(line[::2], line[1::2])
                    ],
                )
            )
    points = [*stations, *(q for _, _, line in runs + lifts for q in line)]
    limit = max(max(abs(u - cx), abs(v - cy)) for u, v in points) / s
    if limit > 0.41:
        xs, ys = zip(*points)
        cx = (min(xs) + max(xs)) / 2
        cy = (min(ys) + max(ys)) / 2
        s = max(s, 1.28 * max(max(xs) - min(xs), max(ys) - min(ys)))

    def uv(pt):
        pair = [round(((v - mid) / s + 0.5) * 65535) for v, mid in zip(pt, (cx, cy))]
        assert all(0 <= v <= 65535 for v in pair)
        return pair

    def encode(line):
        return [v for q in line for v in uv(q)]

    header.update(
        frame=[cx, cy, s],
        span=s * scale,
        at=list(map(uv, stations)),
        lifts=[[name, encode(line)] for name, _, line in lifts],
        runs=[[name, grade, encode(line)] for name, grade, line in runs],
        credit="© OpenStreetMap contributors, OpenSkiMap · ODbL 1.0",
    )
    print(k, len(runs), len(lifts), round(limit, 2), round(header["span"]), flush=True)
    return header


if __name__ == "__main__":
    ids = candidates()
    runs = collect(Path(sys.argv[1]), ids)
    lifts = collect(Path(sys.argv[2]), ids, True)
    items = {k: aligned(k, runs[k], lifts[k]) for k in sorted(runs) if runs[k]}
    assert items
    (CACHE / "registrations.json").write_text(json.dumps(items, separators=(",", ":")))
    print(len(items), "areas,", sum(len(v["runs"]) for v in items.values()), "additional mapped runs")
