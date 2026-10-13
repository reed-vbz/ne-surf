import tempfile
import unittest
from pathlib import Path
from datetime import datetime,timezone
import numpy as np
from nesurf.directional_spectra import read_ww3,write_swan,Spectrum,direction_widths
from nesurf.swan_pipeline import verify_boundary_locations

class SpectralCoupling(unittest.TestCase):
    def test_ww3_order_units_and_from_direction(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'test.spec'
            p.write_text("'WAVEWATCH III SPECTRA' 2 4 1 'test'\n.1 .2\n0 1.5707963267948966 3.141592653589793 4.71238898038469\n20260925 180000\n'44005' 43 -69 100 0 0 0 0\n1 2 3 4 5 6 7 8\n")
            s=list(read_ww3(p))[0]
            np.testing.assert_allclose(s.direction_from,[0,90,180,270])
            np.testing.assert_allclose(s.density*180/np.pi,[[5,7,1,3],[6,8,2,4]])
            self.assertAlmostEqual(s.hs(),4*np.sqrt(.1*(16+20)/2*np.pi/2))
            write_swan(Path(d)/'boundary.spec',[s])
            self.assertIn('NDIR\n4\n', (Path(d)/'boundary.spec').read_text())
    def test_truncation_fails(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'bad';p.write_text("'WAVEWATCH III SPECTRA' 50 36 1 'test'\n.1\n")
            with self.assertRaisesRegex(ValueError,'Truncated'):list(read_ww3(p))
    def test_missing_directions_fail(self):
        with self.assertRaises(ValueError):direction_widths([0,10,20,30])
    def test_mixed_times_fail(self):
        s=Spectrum('a',datetime(2026,9,25,tzinfo=timezone.utc),-69,43,100,np.array([.1,.2]),np.array([0,90,180,270]),np.ones((2,4)))
        t=Spectrum(**{**s.__dict__,'time':datetime(2026,9,26,tzinfo=timezone.utc)})
        with self.assertRaisesRegex(ValueError,'Mixed'):write_swan(Path('/unused'),[s,t])
    def test_boundary_rejects_interior_buoy(self):
        with self.assertRaisesRegex(ValueError,'Interior'):verify_boundary_locations([(-69.16,43.19)],[-71,42,-68,44])
    def test_boundary_rejects_sparse_corners(self):
        with self.assertRaisesRegex(ValueError,'Incomplete'):verify_boundary_locations([(0,0),(1,0),(1,1),(0,1)],[0,0,1,1])
    def test_boundary_accepts_complete_perimeter(self):
        a=np.linspace(0,1,5);p=[(x,y) for x in a for y in a if x in (0,1) or y in (0,1)]
        verify_boundary_locations(p,[0,0,1,1])
