import base64
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image
from shapely.geometry import LineString, Point, box
from shapely.geometry.polygon import orient

from nesurf.shoreline import ocean_from_coastlines, depth_image, beach_views, exclude_beaches


class ShorelineTest(unittest.TestCase):
    def test_directed_coast_preserves_cove_and_island(self):
        domain = box(0, 0, 10, 10)
        coast = LineString([(5,-1),(5,3),(3,4),(3,6),(5,7),(5,11)])
        island = LineString(orient(Point(8,5).buffer(.5), sign=1).exterior.coords)
        wet = ocean_from_coastlines([coast,island],domain)
        self.assertTrue(wet.contains(Point(4,5)))
        self.assertTrue(wet.contains(Point(9,5)))
        self.assertFalse(wet.contains(Point(2,5)))
        self.assertFalse(wet.contains(Point(8,5)))
        self.assertTrue(wet.is_valid)

    def test_incomplete_coast_fails_instead_of_flooding_land(self):
        with self.assertRaises(ValueError):
            ocean_from_coastlines([LineString([(5,0),(5,5)])],box(0,0,10,10))

    def test_beach_area_can_be_excluded_without_erasing_cove(self):
        wet = ocean_from_coastlines([LineString([(5,-1),(5,11)])],box(0,0,10,10))
        beach=box(4.5,3,5.4,7)
        display=wet.difference(beach)
        self.assertEqual(display.intersection(beach).area,0)
        self.assertTrue(display.contains(Point(5.5,5)))

    def test_beach_cutout_drops_isolated_water_sliver(self):
        domain=box(0,0,10,10)
        # An inlet ends inland and is cut off by the mapped beach.
        wet=box(5,0,10,10).union(box(3,4,5,6))
        beach=box(4,3,5.5,7)
        display=exclude_beaches(wet,beach,domain)
        self.assertTrue(display.contains(Point(8,5)))
        self.assertFalse(display.contains(Point(3.5,5)))

    def test_display_raster_preserves_source_and_leaves_shore_transparent(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);a=np.full((16,16),200,dtype='<u2');a[:,:4]=0
            doc={'lat0':43.,'lon0':-70.8,'res':.001,'nlat':16,'nlon':16,'data_b64':base64.b64encode(a.tobytes()).decode()}
            source=root/'depth.json';source.write_text(json.dumps(doc));before=source.read_bytes()
            depth_image(root)
            self.assertEqual(source.read_bytes(),before)
            image=np.array(Image.open(root/'depth-display.png'))
            self.assertTrue((image[:,:4,3]==0).all())
            self.assertEqual(image[8,4,3],0)
            self.assertGreater(image[8,12,3],200)
            bounds=json.loads((root/'depth-display.json').read_text())['bounds']
            self.assertAlmostEqual(bounds[0],-70.8005)
            self.assertAlmostEqual(bounds[3],43.0155)

    def test_view_contains_the_whole_beach_and_selected_break(self):
        beach=box(-70.79,42.94,-70.78,42.96)
        spots=[{'id':'near','location':{'lon':-70.779,'lat':42.95}},
               {'id':'far','location':{'lon':-70.5,'lat':43.2}}]
        views=beach_views(beach,spots)
        self.assertNotIn('far',views)
        frame=box(*views['near'])
        self.assertTrue(frame.contains(beach))
        self.assertTrue(frame.contains(Point(-70.779,42.95)))
