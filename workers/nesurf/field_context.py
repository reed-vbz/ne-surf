"""Static cartography for the regional chart. Run from workers:
python -m nesurf.field_context --cache PATH

The grayscale texture is illumination only. All elevations and depths continue
to come from the field atlas. Forecasts never enter either of these files.
Mapzen Terrain Tiles on AWS, Natural Earth 1:10m hydrography and continuous coastline (public domain).
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from shapely.geometry import box, shape
from shapely import transform

from .field_atlas import E, N, OUT, S, W, make_session, mosaic, xy

WIDTH, HEIGHT = 2048, 1824
SOURCE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/"
SUMS = {
    "coastline": "6f75ae0e0de157b14946e2255eb1f5486d9a13819032e26d4610852d296788f6",
    "lakes": "2d036f53dedec578001c5c30c2959ee7d4eebc1306900fa4367c49929ec8f2d9",
    "rivers_lake_centerlines": "bb854a900ecbd3b408df46d5e16e3e0f974ba55993f9d8b5c26e855273c0905a",
}


def lighting(dem: np.ndarray, metres: np.ndarray) -> np.ndarray:
    """Northwest light plus local prominence at drainage and range scales."""
    def relief(a, gain):
        dy, dx = np.gradient(a)
        # A front-facing ridge is light, a hollow dark. Compress extreme
        # slopes so they retain detail at the continental shelf break.
        slope = (.8 * dx + .6 * dy) * gain / metres
        return slope / np.sqrt(1 + slope * slope)

    local = gaussian_filter(dem, .55)
    broad = gaussian_filter(dem, 2.4)
    ridge = (local - gaussian_filter(dem, 8)) / metres
    tone = .58 * relief(local, 14) + .25 * relief(broad, 32) + .17 * np.tanh(ridge * 3)
    return np.rint(128 + 124 * tone).astype("u1")


def shading(cache: Path):
    west, top = xy(W, N)
    east, bottom = xy(E, S)
    # Filter before decimation. A one-texel gradient on the preview DEM
    # alone loses entire ranges on a high-density screen.
    dem = mosaic(cache, (west, top, east, bottom), 8, 2 * WIDTH, 2 * HEIGHT)
    dem = dem.reshape(HEIGHT, 2, WIDTH, 2).mean(axis=(1, 3))
    ys = top + (bottom - top) * (np.arange(HEIGHT) + .5) / HEIGHT
    metres = (111320 * (E - W) / WIDTH / np.cosh(2 * np.pi * (ys - .5))).astype("f")
    return lighting(dem, metres[:, None])


def features(cache: Path, name: str):
    path = cache / f"ne_10m_{name}.geojson"
    raw = path.read_bytes() if path.exists() else None
    if raw is None:
        with make_session() as session:
            result = session.get(SOURCE + path.name, timeout=60)
            result.raise_for_status()
            raw = result.content
    if hashlib.sha256(raw).hexdigest() != SUMS[name]:
        raise ValueError(f"Unexpected Natural Earth data for {name}")
    if not path.exists():
        path.write_bytes(raw)
    return json.loads(raw)["features"]


def project(coords):
    x, y = coords.T
    return np.column_stack((x, -np.degrees(np.arcsinh(np.tan(np.radians(y))))))


def geography(cache: Path):
    bounds = box(W, S, E, N)
    def lines(geometry):
        if geometry.is_empty:
            return
        if geometry.geom_type in ("LinearRing", "LineString"):
            if geometry.length >= .030:
                path = transform(geometry, project).simplify(.006, preserve_topology=False)
                if len(path.coords) >= 2:
                    yield [[round(x, 3), round(y, 3)] for x, y in path.coords]
        elif geometry.geom_type == "Polygon":
            if geometry.area > .00025:
                yield from lines(geometry.exterior)
                for hole in geometry.interiors:
                    yield from lines(hole)
        elif hasattr(geometry, "geoms"):
            for part in geometry.geoms:
                yield from lines(part)

    def intersect(name):
        items = features(cache, name)
        # Use the line layer. Clipped polygon boundaries can introduce
        # artificial straight edges at one-degree tile seams.
        for item in items:
            if not item["geometry"] or item["properties"].get("featurecla") == "Lake Centerline":
                continue
            g = shape(item["geometry"])
            if g.intersects(bounds):
                yield from lines(g.intersection(bounds))

    return {key: list(intersect(name)) for key, name in [
        ("lakes", "lakes"), ("rivers", "rivers_lake_centerlines"), ("coast", "coastline")
    ]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", required=True, type=Path)
    cache = parser.parse_args().cache
    cache.mkdir(exist_ok=True, parents=True)
    shade = shading(cache)
    data = geography(cache)
    OUT.mkdir(exist_ok=True, parents=True)
    Image.fromarray(shade).save(OUT / "relief.webp", quality=71, method=6)
    (OUT / "water.json").write_text(json.dumps(data, allow_nan=False, separators=(",", ":")) + "\n")
    print({key: len(paths) for key, paths in data.items()})


if __name__ == "__main__":
    main()
