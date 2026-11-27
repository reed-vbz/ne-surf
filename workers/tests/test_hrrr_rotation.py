import math,unittest
import numpy as np
from nesurf import fetch_hrrr as hrrr

HRRR=(262.5,38.5,38.5)   # LoV, Latin1, Latin2 as read from a live wrfsfc file (2026-09-29 12z)

def msg(name,level,values,rel=True,lambert=HRRR,lon=(-97.5,-70.0,-66.0)):
    return {'shortName':name,'typeOfLevel':level,'level':10,'gridType':'lambert' if lambert else 'regular_ll','valid_time':'2026-09-29T12:00:00Z',
            'lat':np.array([40.0,41.0,43.0]),'lon':np.array(lon),'values':np.array(values,float),'uv_relative_to_grid':rel,'lambert':lambert}

def from_dir(u,v):return hrrr.wind_speed_dir(u,v)[1]

class LambertRotationTests(unittest.TestCase):
    def test_cone_constant(self):
        self.assertAlmostEqual(hrrr.lambert_cone(38.5,38.5),math.sin(math.radians(38.5)),12)
        self.assertAlmostEqual(hrrr.lambert_cone(33,45),0.630477,5)   # Snyder 1987 worked example (standard parallels 33, 45 N)
    def test_grid_north_leans_east_of_true_north(self):
        # a grid-north wind at 70 W blows toward bearing n*(lon-LoV) = 0.6225*27.5 = 17.1 deg, i.e. from 197.1 deg
        u,v=hrrr.earth_relative(np.array([0.0]),np.array([10.0]),np.array([-70.0]),HRRR)
        self.assertAlmostEqual(math.hypot(u[0],v[0]),10.0,9)
        self.assertAlmostEqual(from_dir(u[0],v[0]),180+math.sin(math.radians(38.5))*27.5,6)
    def test_messages_rotated_once_speed_and_gust_kept(self):
        _,lon,_,f=hrrr.messages_to_fields([msg('10u','heightAboveGround',[4.07,4.07,4.07]),msg('10v','heightAboveGround',[0.09,0.09,0.09]),
                                          msg('gust','surface',[6.8,6.8,6.8])])
        self.assertEqual([round(from_dir(u,v)) for u,v in zip(f['u10'],f['v10'])],[269,286,288])   # no turn on LoV; +17.1/+19.6 deg east of it
        self.assertTrue(np.allclose(np.hypot(f['u10'],f['v10']),math.hypot(4.07,0.09)));self.assertEqual(list(f['gust']),[6.8]*3)
    def test_earth_relative_input_untouched(self):
        _,_,_,f=hrrr.messages_to_fields([msg('10u','heightAboveGround',[1,2,3],rel=False),msg('10v','heightAboveGround',[4,5,6],rel=False),msg('gust','surface',[1,1,1],rel=False)])
        self.assertEqual(list(f['u10']),[1,2,3]);self.assertEqual(list(f['v10']),[4,5,6])
    def test_grid_relative_without_projection_refused(self):
        with self.assertRaisesRegex(RuntimeError,'no rotation'):
            hrrr.messages_to_fields([msg('10u','heightAboveGround',[1,2,3],lambert=None),msg('10v','heightAboveGround',[4,5,6],lambert=None),msg('gust','surface',[1,1,1],lambert=None)])

if __name__=='__main__':unittest.main()
