import unittest
import numpy as np
from nesurf.swell_chart import dominant_component

class DominantComponentTests(unittest.TestCase):
    def test_wind_sea_is_not_lost_when_no_separate_swell_exists(self):
        source=np.full((4,3,1,1),65535,dtype=np.uint16)
        source[0,:,0,0]=[299,750,7200]
        values,component,valid=dominant_component(source)
        self.assertTrue(valid[0,0]);self.assertEqual(component[0,0],0)
        np.testing.assert_array_equal(values[:,0,0],[299,750,7200])
    def test_strongest_valid_component_and_no_missing_unsigned_overflow(self):
        source=np.full((4,3,1,1),65535,dtype=np.uint16)
        source[0,:,0,0]=[100,500,7200];source[2,:,0,0]=[300,1400,13000]
        values,component,valid=dominant_component(source)
        self.assertTrue(valid[0,0]);self.assertEqual(component[0,0],2)
        np.testing.assert_array_equal(values[:,0,0],[300,1400,13000])
    def test_all_missing_stays_missing(self):
        _,_,valid=dominant_component(np.full((4,3,1,1),65535,dtype=np.uint16))
        self.assertFalse(valid[0,0])
if __name__=='__main__':unittest.main()
