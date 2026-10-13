import unittest
import numpy as np
from nesurf.wavefield import metric_spacing, phase_speed, arrival_from_speed, travel_time, wave_height, path_integral, sdf_metres, encode, inflow_mask, GAMMA, T_SCALE, boundary_conditions

class WavefieldTest(unittest.TestCase):
    def test_metric_axes_and_distance(self):
        dy,dx=metric_spacing(0.001,43)
        self.assertAlmostEqual(dy,111.32)
        self.assertAlmostEqual(dx/dy,np.cos(np.radians(43)))
        water=np.ones((5,5),bool);water[0,:]=False
        self.assertAlmostEqual(sdf_metres(water,(dy,dx))[2,2],dy*2)
    def test_dispersion_extremes(self):
        h=np.array([0.05,0.5,5,50,2000])
        for T in [3,6,14,25]:
            c,k=phase_speed(h,T)
            np.testing.assert_allclose(9.81*k*np.tanh(k*h),(2*np.pi/T)**2,rtol=1e-9)
            self.assertTrue(np.isfinite(c).all())
    def test_cardinal_and_oblique_planar_wave(self):
        wet=np.ones((41,61),bool);dy,dx=100,73;c=np.full(wet.shape,10.0)
        yy,xx=np.mgrid[:41,:61]
        for d in [0,90,180,270,45,135,225,315]:
            t=arrival_from_speed(c,wet,d,(dy,dx))
            p=xx*dx*np.sin(np.radians(d))+yy*dy*np.cos(np.radians(d))
            exact=(p.max()-p)/10+T_SCALE
            np.testing.assert_allclose(t,exact,atol=4)
    def test_enclosed_water_does_not_inject_waves(self):
        wet=np.ones((15,20),bool);wet[4:11,5:12]=False;wet[6:9,7:10]=True
        t=arrival_from_speed(np.full(wet.shape,10.),wet,90,(100,73))
        self.assertTrue(np.isnan(t[7,8]))
        encoded=encode(t,np.ones_like(t),sdf_metres(wet,(100,73)))
        self.assertTrue((encoded[7,8,:3]==0).all())
    def test_remote_path_cannot_change_local_attenuation(self):
        wet=np.ones((9,20),bool);wet[4,:]=False
        t=np.tile(np.arange(20,0,-1)*10.,(9,1));t[~wet]=np.nan
        w=np.full(t.shape,0.02);b=w.copy();b[5:,:]=10
        a=path_integral(t,w,wet,(100,73));z=path_integral(t,b,wet,(100,73))
        np.testing.assert_array_equal(a[:4],z[:4])
    def test_sloping_bottom_depth_limit(self):
        d=np.tile(np.linspace(0.5,60,60),(30,1));wet=d>0
        t=travel_time(d,wet,14,90,(100,73));h=wave_height(d,wet,t,2,14,(100,73),inflow_mask(wet,90))
        self.assertTrue(np.isfinite(h).all());self.assertTrue((h<=GAMMA*d+1e-9).all())
        self.assertTrue((np.diff(t[15])<0).all())
    def test_invalid_land_and_overflow_not_encoded_as_water(self):
        t=np.array([[np.nan,0,65536*T_SCALE,50.]])
        encoded=encode(t,np.ones_like(t),np.array([[1,-1,1,1.]]))
        self.assertTrue((encoded[0,:3,:3]==0).all());self.assertGreater(encoded[0,3,1],0)
    def test_slow_step_is_packed_coarser_not_clipped(self):
        # 3 s wind sea crosses the domain in ~17.7 h, twice what T_SCALE holds: the step gets its own scale, every cell kept
        from nesurf.wavefield import time_scale
        self.assertEqual(time_scale(65535*T_SCALE),T_SCALE);self.assertEqual(time_scale(float('nan')),T_SCALE)
        t=np.array([[10.,30000.,63660.]]);s=time_scale(t.max());self.assertGreater(s,T_SCALE)
        encoded=encode(t,np.ones_like(t),np.ones_like(t),s);q=(encoded[...,0].astype(int)<<8)|encoded[...,1]
        self.assertTrue((q>0).all());np.testing.assert_allclose(q*s,t,atol=s/2)

    def test_attenuation_is_linear_below_the_breaking_cap(self):
        d=np.full((15,30),40.);wet=d>0;t=travel_time(d,wet,10,90,(100,73));sources=inflow_mask(wet,90)
        a=wave_height(d,wet,t,.5,10,(100,73),sources);b=wave_height(d,wet,t,1.,10,(100,73),sources)
        np.testing.assert_allclose(b,2*a,rtol=1e-12)

    def test_boundary_summary_conserves_variance_and_wraps_direction(self):
        index={'lat':[43.0],'lon':[-70.5,-70.4],'shape':[1,2]}
        step={'fields':{'hs':[1,3],'tp':[10,10],'dp':[350,10]}}
        hs,tp,dp=boundary_conditions(step,index,np.ones((20,20),bool),42.9,-70.6,.02,(20,20))
        self.assertAlmostEqual(hs**2,5.)
        self.assertEqual(tp,10.)
        self.assertLess(min(abs(dp),abs(dp-360)),10.)
    def test_boundary_summary_rejects_nonfinite_forcing(self):
        index={'lat':[43.0],'lon':[-70.5],'shape':[1,1]}
        for hs in [-1,float('nan')]:
            self.assertIsNone(boundary_conditions({'fields':{'hs':[hs],'tp':[10],'dp':[90]}},index,np.ones((2,2),bool),42.9,-70.6,.1,(2,2)))
    def test_offshore_extension_preserves_shallows_and_inland_mask(self):
        from nesurf.offshore import extend_depth, DOMAIN
        coastal=np.tile([0.,2.,5.,10.,20.,40.],(5,1))
        out,lat,lon,res=extend_depth(coastal,43.,-70.85,.01)
        y,x=round((43.-lat)/res),round((-70.85-lon)/res)
        np.testing.assert_array_equal(out[y:y+5,x:x+5],coastal[:,:5])
        self.assertLess(lat,43.);self.assertLess(lon,-70.85)
        self.assertAlmostEqual(lon+(out.shape[1]-1)*res,DOMAIN['east'])
        self.assertAlmostEqual(lat+(out.shape[0]-1)*res,DOMAIN['north'])
        for la,lo in [(42.4,-70.4),(42.7,-69.3),(43.7,-69.0)]:
            self.assertGreater(out[round((la-lat)/res),round((lo-lon)/res)],0)
    def test_long_swell_shoals_then_breaks_over_a_reef(self):
        from unittest.mock import patch
        depths=np.tile(np.linspace(.1,100,200),(10,1)); wet=depths>0; sources=inflow_mask(wet,90)
        with patch('nesurf.wavefield.C_B',0):
            t=travel_time(depths,wet,14,90,(100,73)); h=wave_height(depths,wet,t,1.,14,(100,73),sources)
        self.assertGreater(h.max(),1.2)
        self.assertLess(h[5,0],h[5,10])
        self.assertLess(h[5,0],.1)

    def test_bottom_friction_vanishes_in_deep_water(self):
        from nesurf.wavefield import bottom_friction_rate
        rate=bottom_friction_rate(np.array([5.,40.,150.,1000.]),11.)
        self.assertTrue((np.diff(rate)<0).all())
        self.assertLess(rate[2],rate[0]*.001)
        self.assertLess(rate[3],1e-20)
    def test_friction_preserves_deep_swell_over_100_km(self):
        depth=np.full((5,101),200.);wet=depth>0;spacing=(1000,1000)
        t=travel_time(depth,wet,11,90,spacing)
        h=wave_height(depth,wet,t,2.,11,spacing,inflow_mask(wet,90))
        self.assertGreater(h[2,0]/h[2,-1],.999)
