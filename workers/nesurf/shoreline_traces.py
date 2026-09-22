"""Apply reviewed imagery waterlines to display geometry, never forecast depths.

Each trace runs north to south along an east-facing open-ocean beach. Its patch
must contain the full old shoreline and no islands. End corrections taper to
zero over 120 m so adjacent mapped coast remains connected.
"""
import json
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, Polygon, box
from shapely.ops import unary_union


def apply_trace(ocean, coordinates, west, east, join_m=120):
    xy = np.asarray(coordinates, dtype=float).copy()
    if len(xy) < 2 or not np.all(np.diff(xy[:, 1]) < 0):
        raise ValueError('Waterline trace must run strictly north to south')
    north, south = xy[0, 1], xy[-1, 1]
    for end, latitude in ((0, north), (-1, south)):
        cut = ocean.intersection(LineString([(west, latitude), (east, latitude)]))
        pieces = list(cut.geoms) if hasattr(cut, 'geoms') else [cut]
        sea = [g for g in pieces if g.geom_type == 'LineString' and abs(g.bounds[2]-east) < 1e-9]
        if len(sea) != 1:
            raise ValueError('Trace join must intersect one open-ocean shoreline')
        offset = sea[0].bounds[0] - xy[end, 0]
        distance = np.abs(xy[:, 1]-latitude)*111320
        weight = np.clip(1-distance/join_m, 0, 1)
        xy[:, 0] += offset*weight*weight*(3-2*weight)
    patch = box(west, south, east, north)
    water = Polygon([*xy.tolist(), (east, south), (east, north)])
    if not water.is_valid or not patch.covers(water):
        raise ValueError('Trace leaves its declared patch')
    result = unary_union([ocean.difference(patch), water])
    if not result.is_valid:
        raise ValueError('Invalid traced ocean geometry')
    return result


def apply_traces(ocean, root: Path):
    path = root/'shoreline-traces.geojson'
    if not path.exists():
        return ocean
    for feature in json.loads(path.read_text())['features']:
        p = feature['properties']
        ocean = apply_trace(ocean, feature['geometry']['coordinates'], p['west'], p['east'])
    return ocean
