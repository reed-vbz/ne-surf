"""Lighter copies of the two map masks for the zoomed-out views.

deck.gl re-renders a mask into its 2048² texture on every frame the camera moves once the mask is larger than twice the
view, and draws every triangle each time: the full land (311 k points) and ocean (265 k points) outlines cost the
tilted view half its frame rate while panning. The mask texture holds ~1 CSS px per texel, so outline detail below a
pixel is wasted. Each copy is simplified well under a pixel at the zooms where the map uses it:

    lo   zoom < 9      tolerance 0.0004° (~35-45 m; 1 px ≈ 57 m at zoom 9)
    mid  zoom < 11.5   tolerance 0.00007° (~6-8 m; 1 px ≈ 10 m at zoom 11.5)
    (the original file above zoom 11.5)

Run after rebuilding either source file:  python3 workers/build_mask_lods.py
"""
import json
from pathlib import Path

from shapely.geometry import mapping, shape

ROOT = Path(__file__).resolve().parents[1] / "public" / "data"
SOURCES = [ROOT / "terrain" / "coastal-land.geojson", ROOT / "nh" / "ocean-mask.geojson"]
LODS = {"lo": 0.0004, "mid": 0.00007}


def rounded(c):
    return [rounded(x) for x in c] if isinstance(c[0], (list, tuple)) else [round(c[0], 5), round(c[1], 5)]


def points(c):
    return 1 if isinstance(c[0], (int, float)) else sum(points(x) for x in c)


def build(src: Path, name: str, tol: float) -> None:
    fc = json.loads(src.read_text())
    out = []
    for f in fc["features"]:
        g = shape(f["geometry"]).simplify(tol, preserve_topology=True)
        if g.is_empty or g.area == 0:
            continue
        geom = mapping(g)
        if geom["type"] not in ("Polygon", "MultiPolygon"):
            continue
        out.append({"type": "Feature", "properties": f.get("properties") or {}, "geometry": {"type": geom["type"], "coordinates": rounded(geom["coordinates"])}})
    dst = src.with_name(f"{src.stem}-{name}.geojson")
    dst.write_text(json.dumps({"type": "FeatureCollection", "features": out}, separators=(",", ":")))
    before = sum(points(f["geometry"]["coordinates"]) for f in fc["features"])
    after = sum(points(f["geometry"]["coordinates"]) for f in out)
    print(f"{dst.relative_to(ROOT)}: {len(out)}/{len(fc['features'])} features, {after:,}/{before:,} points, {dst.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    for src in SOURCES:
        for name, tol in LODS.items():
            build(src, name, tol)
