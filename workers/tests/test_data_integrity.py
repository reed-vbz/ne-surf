import json
import tempfile
import unittest
from pathlib import Path
from datetime import datetime,timezone,timedelta
import numpy as np
from shapely.geometry import shape,box,LineString
from shapely.strtree import STRtree
from shapely.ops import unary_union
from nesurf.common import write_json,REPO_ROOT
from nesurf.fetch_ndbc import build_buoy,parse_data_spec
from nesurf.calibrate import interp_model,heldout_skill

class DataTest(unittest.TestCase):
    def test_ndbc_roundtrip_preserves_irregular_frequency_energy(self):
        text='2026 09 22 04 00 0.1 1.25 (0.0325) 2.5 (0.0375) 4 (0.0425)'
        sp=parse_data_spec(text)
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'spectrum.json';write_json(p,{'freqs':sp['freqs'],'density':sp['density']},ndigits=6);out=json.loads(p.read_text())
        np.testing.assert_array_equal(out['freqs'],sp['freqs'])
        self.assertEqual(len(set(out['freqs'])),len(out['freqs']))
        self.assertIsNone(parse_data_spec('2026 09 22 04 00 0.1 1 (0.03) 2 (0.03)'))
    def test_old_newest_row_is_stale(self):
        text='#YY MM DD hh mm WVHT DPD APD MWD WSPD WDIR GST WTMP\n2026 09 20 04 00 1.0 8.0 6.0 90 4 180 6 16'
        now=datetime(2026,9,22,4,tzinfo=timezone.utc)
        b=build_buoy(text,None,now,timedelta(minutes=90),timedelta(hours=24),timedelta(hours=3))
        self.assertEqual(b['status'],'stale');self.assertEqual(b['wave_time'],'2026-09-20T04:00:00Z')
    def test_calibration_direction_wrap(self):
        s=[{'valid_time':'2026-09-22T00:00:00Z','dp':350},{'valid_time':'2026-09-22T03:00:00Z','dp':10}]
        self.assertAlmostEqual(interp_model(s,datetime(2026,9,22,1,30,tzinfo=timezone.utc),'dp'),0)
    def test_day_block_holdout_not_pair_count(self):
        pairs=[{'t':f'2026-09-01T{h:02}:00:00Z','obs_hs':1.2,'model_hs':1} for h in range(24)]
        self.assertFalse(heldout_skill(pairs)['bulk_skill_improved'])
        pairs=[{'t':f'2026-09-{d:02}T00:00:00Z','obs_hs':1.2,'model_hs':1} for d in range(1,10)]
        r=heldout_skill(pairs);self.assertTrue(r['bulk_skill_improved']);self.assertEqual(r['holdout_days'],2)
    def test_calibrate_reads_served_run_or_flat_cache_and_writes_taper(self):
        from unittest.mock import patch
        from nesurf import calibrate
        from nesurf.buoys import BUOY_POSITIONS
        now=datetime.now(timezone.utc).replace(minute=0,second=0,microsecond=0);cyc=(now-timedelta(hours=3)).strftime('%Y-%m-%dT%H:00:00Z')
        spots={'cycle':cyc,'buoys':[{'id':'44013','series':[{'valid_time':(now-timedelta(hours=3-h)).strftime('%Y-%m-%dT%H:00:00Z'),'hs':1.0,'tp':8,'dp':90} for h in range(4)]}]}
        with tempfile.TemporaryDirectory() as d:
            cache=Path(d)/'cache';write_json(cache/'ww3/spots.json',spots)   # CI: flat cache, manifest names a git commit
            write_json(cache/'manifest.json',{'revision':'0123456789abcdef0123456789abcdef01234567'})
            write_json(cache/'ndbc/latest.json',{'buoys':{'44013':{'status':'ok','wave_time':(now-timedelta(hours=1)).strftime('%Y-%m-%dT%H:%M:%SZ'),'wvht_m':1.2}}})
            self.assertEqual(calibrate.served_root(cache),cache)
            with patch.object(calibrate,'CACHE_DIR',cache):calibrate.main(['--out',str(cache/'calibration'),'--archive',str(Path(d)/'none')])
            out=json.loads((cache/'calibration/latest.json').read_text())
            self.assertEqual(out['cycle'],cyc);self.assertIn('taper_method',out);self.assertEqual(set(out['buoys']),set(BUOY_POSITIONS))
            self.assertEqual(out['buoys']['44013']['n_pairs'],1);self.assertFalse(out['buoys']['44013']['validated'])
            for b in out['buoys'].values():
                self.assertEqual(b['taper'],{'factor':1.0,'factor_raw':1.0,'n_train':0,'basis':'gfs','enabled':False,'full_h':12,'zero_h':48,'holdout':None})
            run=cache/'runs/2026093012-c58d18aa';write_json(run/'ww3/spots.json',spots)
            write_json(cache/'manifest.json',{'revision':run.name});self.assertEqual(calibrate.served_root(cache),run)
            write_json(cache/'manifest.json',{'revision':'2026093018-00000000'});self.assertEqual(calibrate.served_root(cache),cache)   # unpublished run
    def test_ribbon_is_on_authoritative_coast_and_not_domain_edge(self):
        root=REPO_ROOT/'public/data/nh'
        ocean=unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
        fs=json.loads((root/'ribbon.geojson').read_text())['features']
        self.assertGreater(len(fs),100)
        boundary=ocean.boundary
        lines=list(boundary.geoms) if hasattr(boundary,'geoms') else [boundary]
        pieces=[]
        for part in lines:
            coords=list(part.coords)
            pieces.extend(LineString(coords[i:i+17]) for i in range(0,len(coords)-1,16))
        tree=STRtree(pieces)
        for f in fs:
            line=shape(f['geometry'])
            nearby=unary_union([pieces[i] for i in tree.query(line.buffer(1e-8))])
            self.assertLess(line.difference(nearby.buffer(1e-8)).length,1e-7)
            self.assertLessEqual(f['properties']['length_m'],100.00001)
            from nesurf.offshore import DOMAIN
            self.assertTrue(box(*(DOMAIN[k] for k in ("west","south","east","north"))).contains(line))
