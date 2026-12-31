"""Project actual OpenSkiMap piste footprints and glade flags onto each Alpine tile.

A polygon is never converted to a route or vice versa. Reject areas outside
the registration and never infer grooming, opening status or navigability.
"""

from collections import defaultdict
import gzip
import json
import math
import sys
from pathlib import Path

from canopy import ATLAS, ROOT, header
from pistes import mercator, RENAMED

OUT = ATLAS / "alpine" / "clearings"
INDEX = ROOT / "components/field/alpine/clearings.json"

# Matched in the 30 December 2026 export by resort name AND both terminals
# of 21 named lifts at Okemo and 12 at Stowe, within 12 ground metres.
AREA_IDS = {
    **RENAMED,
    "okemo-mountain-vt": "c5669589684d8404b9f5f9283e59367b4a72b8cf",
    "stowe-mountain-resort-vt": "250dde2234669632d4f5d31783530c50b53ec9b4",
}


def resorts():
    corrections = json.loads((ROOT / "scripts/ski-area-ids.json").read_text())
    for row in json.loads((ROOT / "public/data/mountains.json").read_text())["mountains"]:
        k = row["id"]
        if row["kind"] != "ski" or k == "big-snow-american-dream-nj":
            continue
        source = AREA_IDS.get(k) or corrections.get(k) or row["source"].split(":")[1]
        with (ATLAS / "alpine/local" / (k + ".bin")).open("rb") as f:
            frame = header(f)["frame"]
        trail = ATLAS / "trails" / (k + ".json")
        chart = ATLAS / "alpine/pistes" / (k + ".bin")
        if chart.exists():
            with gzip.open(chart) as f:
                runs = header(f)["runs"]
        elif trail.exists():
            runs = json.loads(trail.read_text())["runs"]
        else:
            runs = []
        yield source, k, frame, {n.casefold() for n, _, line in runs if n and len(line) >= 4}


def collect(path):
    areas = defaultdict(list)
    for source, k, frame, names in resorts():
        areas[source].append((k, frame, names))
    woods = defaultdict(set)
    cuts = defaultdict(list)
    with (gzip.open if path.suffix == ".gz" else open)(path, "rb") as entries:
        for row in entries:
            if b'"properties"' not in row:
                continue
            if b'"gladed":true' not in row and b'"Polygon"' not in row:
                continue
            f = json.loads(row.strip().rstrip(b","))
            p = f["properties"]
            if (
                p.get("indoor")
                or p.get("status") != "operating"
                or "downhill" not in (p.get("uses") or p.get("activities") or [])
            ):
                continue
            match = set()
            for area in p.get("skiAreas") or []:
                for k, frame, names in areas.get(area["properties"]["id"], ()):
                    if k in match:
                        continue
                    match.add(k)
                    name = (p.get("name") or "").strip().casefold()
                    if p.get("gladed"):
                        if name in names:
                            woods[k].add(name)
                        continue
                    if f["geometry"]["type"] != "Polygon" or p.get("grooming") == "backcountry":
                        continue
                    cx, cy, span = frame
                    rings = []
                    for ring in f["geometry"]["coordinates"]:
                        ints = []
                        for pos in ring:
                            x, y = mercator(*pos)
                            ints.extend(
                                [
                                    round(((x - cx) / span + 0.5) * 65535),
                                    round(((y - cy) / span + 0.5) * 65535),
                                ]
                            )
                        rings.append(ints)
                    if rings and all(
                        len(line) >= 8 and line[:2] == line[-2:] and min(line) >= 0 and max(line) <= 65535
                        for line in rings
                    ):
                        cuts[k].append(rings)
    return woods, cuts


def match_lifts(path):
    """Accept only mapped aerial lifts matched at both terminals on the same mountain."""
    areas = defaultdict(list)
    lifts = defaultdict(dict)
    for source, k, frame, _ in resorts():
        packed = ATLAS / "alpine/pistes" / (k + ".bin")
        with gzip.open(packed if packed.exists() else ATLAS / "field" / packed.name) as f:
            h = header(f)
        assert h["frame"] == frame
        areas[source].append((k, h))
    with (gzip.open if path.suffix == ".gz" else open)(path, "rb") as src:
        for line in src:
            if b'"properties"' not in line or b'"liftType"' not in line:
                continue
            feat = json.loads(line.strip().rstrip(b","))
            props = feat["properties"]
            kind = props.get("liftType")
            if kind not in ("chair_lift", "gondola", "cable_car") or props.get("status") != "operating":
                continue
            coords = feat["geometry"]["coordinates"]
            if feat["geometry"]["type"] != "LineString" or len(coords) < 2:
                continue
            for area in props.get("skiAreas") or []:
                for k, h in areas.get(area["properties"]["id"], ()):
                    cx, cy, s = h["frame"]
                    span = h["span"]

                    def metres(pos):
                        x, y = mercator(*pos)
                        return (x - cx) / s * span, (y - cy) / s * span

                    start, end = metres(coords[0]), metres(coords[-1])
                    for i, (name, uv) in enumerate(h["lifts"]):
                        if i in lifts[k] or len(uv) < 4:
                            continue
                        a, b, c, d = [(v / 65535 - 0.5) * span for v in (uv[:2] + uv[-2:])]
                        gap = min(
                            max(math.dist(start, (a, b)), math.dist(end, (c, d))),
                            max(math.dist(end, (a, b)), math.dist(start, (c, d))),
                        )
                        if gap > 12 or math.hypot(a - c, b - d) < 60:
                            continue
                        if (
                            name
                            and props.get("name")
                            and name.strip().casefold() != props["name"].strip().casefold()
                        ):
                            continue
                        secs = props.get("duration")
                        seats = props.get("occupancy")
                        lifts[k][i] = [
                            i,
                            kind,
                            secs if isinstance(secs, (float, int)) and 20 <= secs <= 3600 else 0,
                            seats if isinstance(seats, int) and 1 <= seats <= 200 else 0,
                        ]
    return {k: sorted(matches.values()) for k, matches in lifts.items() if matches}


def write(path, lift_path):
    woods, cuts = collect(path)
    lines = match_lifts(lift_path)
    OUT.mkdir(exist_ok=True, parents=True)
    data = {}
    for _, k, frame, _ in resorts():
        if not woods[k] and not cuts[k] and not lines.get(k):
            continue
        data[k] = dict(
            id=k,
            frame=frame,
            glades=sorted(woods[k]),
            polygons=cuts[k],
            lifts=lines.get(k, []),
            credit="© OpenStreetMap contributors, OpenSkiMap · ODbL 1.0",
        )
        (OUT / (k + ".json")).write_text(
            json.dumps(data[k], ensure_ascii=False, separators=(",", ":")) + "\n"
        )
    INDEX.write_text(json.dumps(sorted(data), indent=2) + "\n")
    print(len(lines), "ski areas with", sum(map(len, lines.values())), "identified aerial lifts")
    print(
        len(data),
        "mountains with extra piste data",
        sum(map(len, woods.values())),
        "glade names",
        sum(map(len, cuts.values())),
        "polygons at",
        sum(bool(v) for v in cuts.values()),
        "mountains",
    )


if __name__ == "__main__":
    write(Path(sys.argv[1]), Path(sys.argv[2]))
