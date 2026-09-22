import json
import unittest

import numpy as np
from shapely.geometry import LineString, Point, box, shape
from shapely.ops import unary_union

from nesurf.common import REPO_ROOT
from nesurf.depth_contours import isobaths
from nesurf.shoreline_traces import apply_trace


class DisplayGeometryTest(unittest.TestCase):
    def test_trace_connects_both_ends_and_preserves_outside_water(self):
        ocean = box(-70.80,42.91,-70.75,42.95)
        ys = np.linspace(42.94,42.92,201)
        coords = [(-70.799, y) for y in ys]
        traced = apply_trace(ocean,coords,-70.81,-70.78)
        self.assertTrue(traced.is_valid)
        self.assertTrue(traced.boundary.covers(Point(-70.80,42.94)))
        self.assertTrue(traced.boundary.covers(Point(-70.80,42.92)))
        self.assertFalse(traced.contains(Point(-70.7995,42.93)))
        self.assertTrue(traced.contains(Point(-70.7985,42.93)))
        self.assertEqual(traced.difference(box(-70.81,42.92,-70.78,42.94)),
                         ocean.difference(box(-70.81,42.92,-70.78,42.94)))
        self.assertLess(apply_trace(traced,coords,-70.81,-70.78).symmetric_difference(traced).area,1e-12)

    def test_isobaths_interpolate_depth_and_clip_land(self):
        xs=np.linspace(-70.8,-70.78,21);ys=np.linspace(42.92,42.94,21)
        depth=np.tile(np.arange(21),(21,1)).astype(float)
        ocean=box(-70.8,42.923,-70.78,42.937)
        out=isobaths(xs,ys,depth,np.ones_like(depth,dtype=bool),ocean,levels=(5,10))
        self.assertEqual(len(out['features']),2)
        for f in out['features']:
            line=shape(f['geometry'])
            self.assertTrue(ocean.covers(line))
            self.assertAlmostEqual(line.bounds[0],-70.8+f['properties']['depth_m']*.001)
            self.assertEqual(line.bounds[0],line.bounds[2])

    def test_published_wall_has_one_path_at_the_waterline(self):
        root=REPO_ROOT/'public/data/nh'
        features=json.loads((root/'ribbon-paths.geojson').read_text())['features']
        local=box(-70.82,42.921,-70.77,42.94)
        coast=unary_union([shape(f['geometry']) for f in features]).intersection(local)
        self.assertEqual(coast.geom_type,'LineString')
        for lat in np.linspace(42.922,42.939,30):
            cross=coast.intersection(LineString([(-70.82,lat),(-70.77,lat)]))
            self.assertEqual(cross.geom_type,'Point')
        for f in features:
            self.assertEqual(len(f['geometry']['coordinates']),len(f['properties']['normals']))
        ocean=unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
        self.assertLess(coast.difference(ocean.boundary.intersection(local.buffer(1e-7)).buffer(1e-9)).length,1e-8)
