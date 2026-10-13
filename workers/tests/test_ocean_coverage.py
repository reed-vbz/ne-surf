import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image
from shapely.geometry import Point, shape, box
from shapely.ops import unary_union

from nesurf.common import REPO_ROOT
from nesurf.offshore import DOMAIN, extend_depth
from nesurf.wavefield import SOLVER_VERSION, cache_is_current


class OceanCoverageTest(unittest.TestCase):
    def test_all_four_edges_blend_without_moving_coastal_cells(self):
        regional={'lat0':0.,'lon0':0.,'res':.01,'nlat':101,'nlon':101}
        domain={'south':0.,'west':0.,'north':1.,'east':1.}
        coastal=np.full((61,61),100.)
        coastal[0,25:29]=[0,2,5,30]
        with patch('nesurf.offshore.DOMAIN',domain),patch('nesurf.offshore.regional_depth',return_value=(regional,np.full((101,101),200.))):
            out,lat,lon,res=extend_depth(coastal,.2,.2,.01)
        self.assertEqual((lat,lon,res),(0.,0.,.01))
        self.assertEqual(out.shape,(101,101))
        np.testing.assert_array_equal(out[20,45:49],coastal[0,25:29])
        self.assertEqual(out[50,50],100.)
        for y,x in [(20,50),(80,50),(50,20),(50,80)]:
            self.assertEqual(out[y,x],200.)
        self.assertTrue(np.all(np.diff(out[50,50:81])>=0))

    def test_same_forecast_cycle_cannot_reuse_old_domain_or_missing_hours(self):
        index={'cycle':'2026-09-21T18:00:00Z','generated_at':'same','steps':[{'valid_time':'2026-09-21T18:00:00Z'},{'valid_time':'2026-09-21T21:00:00Z'}]}
        old={**index,'solver_version':SOLVER_VERSION,'domain_version':DOMAIN['version'],'source_hash':'new',
             'steps':[{'valid_time':'2026-09-21T18:00:00Z','file':'f000.png'},{'valid_time':'2026-09-21T21:00:00Z','file':'f003.png'}]}
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for f in ['geometry.png','f000.png','f003.png']:(root/f).touch()
            self.assertTrue(cache_is_current(old,index,root,'new'))
            self.assertFalse(cache_is_current(old,index,root,'old'))
            self.assertFalse(cache_is_current({**old,'domain_version':1},index,root,'new'))
            self.assertFalse(cache_is_current({**old,'steps':old['steps'][:1]},index,root,'new'))

    def test_published_mask_covers_added_water_and_excludes_land(self):
        root=REPO_ROOT/'public/data/nh'
        ocean=unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
        for lon,lat in [(-70.3,42.6),(-70.5,42.4),(-69.,43.),(-69.,43.7)]:
            self.assertTrue(ocean.contains(Point(lon,lat)),(lon,lat))
        for lon,lat in [(-71.07,42.36),(-70.64,42.68),(-70.4,43.7)]:
            self.assertFalse(ocean.contains(Point(lon,lat)),(lon,lat))
        self.assertTrue(box(*(DOMAIN[k] for k in ['west','south','east','north'])).covers(ocean))
        np.testing.assert_allclose(ocean.bounds[1:],[DOMAIN[k] for k in ['south','east','north']])

    def test_depth_shading_continues_across_old_rectangle(self):
        root=REPO_ROOT/'public/data/nh'
        meta=json.loads((root/'offshore-depth.json').read_text())
        image=np.asarray(Image.open(root/'offshore-depth.png'))
        w,s,e,n=meta['bounds'];ny,nx=image.shape[:2]
        self.assertEqual(meta['domain_version'],DOMAIN['version'])
        for lon,lat in [(-70.3,42.79),(-70.3,42.81),(-70.19,43.2),(-70.21,43.2),(-70.4,42.4),(-69.,43.7)]:
            x=int((lon-w)/(e-w)*nx);y=int((n-lat)/(n-s)*ny)
            self.assertGreater(image[y,x,3],200,(lon,lat))
        self.assertTrue((image[0,:,3]==0).all())
        self.assertTrue((image[-1,:,3]==0).all())

    def test_display_tiling_preserves_water_and_islands_without_seams(self):
        from nesurf.display_tiles import tile_ocean
        ocean=box(0,0,.4,.3).difference(Point(.13,.15).buffer(.03))
        tiled=tile_ocean(ocean)
        rebuilt=unary_union([shape(f['geometry']) for f in tiled['features']])
        self.assertLess(rebuilt.symmetric_difference(ocean).area,1e-12)
        self.assertFalse(rebuilt.contains(Point(.13,.15)))
        for feature in tiled['features']:
            w,s,e,n=shape(feature['geometry']).bounds
            self.assertLessEqual(e-w,.1000000001)
            self.assertLessEqual(n-s,.1000000001)

    def test_published_display_mask_is_the_same_water_geometry(self):
        root=REPO_ROOT/'public/data/nh'
        def geometry(name):
            return unary_union([shape(f['geometry']) for f in json.loads((root/name).read_text())['features']])
        self.assertLess(geometry('ocean-mask.geojson').symmetric_difference(geometry('ocean.geojson')).area,1e-10)

    def test_small_hover_dataset_keeps_each_spots_nearest_shore_segment(self):
        from nesurf.common import load_spots
        root=REPO_ROOT/'public/data/nh'
        full=json.loads((root/'ribbon.geojson').read_text())['features']
        local=json.loads((root/'ribbon-spots.geojson').read_text())['features']
        ids={f['id'] for f in local}
        self.assertLess(len(local),len(full)/3)
        for spot in load_spots():
            lon,lat=spot['location']['lon'],spot['location']['lat']
            if not (42.8<=lat<=43.6 and -70.85<=lon<=-70.2):continue
            def distance(f):
                x,y=f['properties']['m'];return ((x-lon)*np.cos(np.radians(lat)))**2+(y-lat)**2
            self.assertIn(min(full,key=distance)['id'],ids,spot['id'])
