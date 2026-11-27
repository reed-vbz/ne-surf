"""Continuous isobaths from the measured CRM grid, clipped to display water."""
import base64
import json
import math

import contourpy
import numpy as np
from scipy import ndimage
from shapely.geometry import LineString, shape
from shapely.ops import unary_union, transform

LEVELS = (2, 5, 10, 15, 20, 30, 40, 50, 75, 100, 150)


def measured_surface(root):
    j = json.loads((root/'depth.json').read_text())
    depth = np.frombuffer(base64.b64decode(j['data_b64']), dtype='<u2').reshape(j['nlat'], j['nlon'])/10
    wet = depth > 0
    weights = ndimage.gaussian_filter(wet.astype(float), 1)
    smooth = ndimage.gaussian_filter(depth, 1)/np.maximum(weights, 1e-6)
    return j, wet, smooth


def isobaths(xs, ys, depth, wet, ocean, levels=LEVELS, min_length_m=100):
    generator = contourpy.contour_generator(x=xs, y=ys, z=np.ma.masked_where(~wet, depth), corner_mask=True)
    sx, sy = 111320*math.cos(math.radians(float(np.mean(ys)))), 111320
    features = []
    for level in levels:
        for points in generator.lines(level):
            clipped = LineString(points).intersection(ocean)
            lines = list(clipped.geoms) if hasattr(clipped, 'geoms') else [clipped]
            for line in lines:
                if line.geom_type != 'LineString':
                    continue
                metric = transform(lambda x,y,z=None: (x*sx, y*sy), line)
                if metric.length < min_length_m:
                    continue
                # Sub-meter precision is unnecessary for a ~90 m source grid.
                # Remove nearly collinear display vertices, retaining curved shoals.
                line = transform(lambda x,y,z=None: (x/sx,y/sy), metric.simplify(1.5))
                major = level in (5,10,20,50,100)
                midpoint = line.interpolate(.5, normalized=True)
                geometry = {'type': 'LineString', 'coordinates': np.round(np.asarray(line.coords),7).tolist()}
                features.append({'type': 'Feature', 'geometry': geometry,
                                 'properties': {'depth_m': level, 'major': major,
                                                'label': list(midpoint.coords)[0] if major and metric.length > 1800 else None}})
    return {'type': 'FeatureCollection', 'features': features}


def build(root):
    j, wet, smooth = measured_surface(root)
    ocean = unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
    # Interpolate only for display curvature; no new bathymetric observations.
    display = ndimage.zoom(smooth,3,order=3)
    display_wet = ndimage.zoom(wet,3,order=0)
    contours = isobaths(np.linspace(j['lon0'],j['lon0']+(j['nlon']-1)*j['res'],display.shape[1]),
                       np.linspace(j['lat0'],j['lat0']+(j['nlat']-1)*j['res'],display.shape[0]), display, display_wet, ocean)
    (root/'depth-contours.geojson').write_text(json.dumps(contours, separators=(',', ':')))
    print(f"{len(contours['features'])} measured depth contours")
