import json,os,shutil,subprocess,sys,tempfile,time,unittest
from datetime import datetime,timedelta,timezone
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from nesurf import refresh_forecast as refresh

class PublicationTests(unittest.TestCase):
    def fixture(self,root,cycle='2026-09-25T18:00:00Z'):
        def put(name,data):
            p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(data))
        step={'file':'f000.json','valid_time':cycle}
        put('ww3/index.json',{'cycle':cycle,'steps':[step]});put('ww3/spots.json',{'cycle':cycle});put('ww3/f000.json',{'valid_time':cycle})
        put('wavefield/index.json',{'cycle':cycle,'shape':[2,2],'steps':[{'file':'f000.png','valid_time':cycle}]})
        for f in ['f000.png','geometry.png']:Image.new('RGBA',(2,2)).save(root/'wavefield'/f)
        put('swell-chart/index.json',{'cycle':cycle,'steps':[{'file':'f000.json','valid_time':cycle}]})
        put('swell-chart/f000.json',{'shape':[2,2],'cells':[None]*4});Image.new('RGBA',(2,2)).save(root/'swell-chart/f000.png')
    def test_complete_run_publishes_immutable_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'stage';cache=root/'cache';cache.mkdir();self.fixture(source)
            with patch.object(refresh,'CACHE_DIR',cache):
                target=refresh.publish(source)
                self.assertEqual(refresh.current_root(),target)
                (source/'ww3/spots.json').write_text('{}')
                self.assertEqual(refresh.validate_models(target),'2026-09-25T18:00:00Z')
    def test_mixed_run_cannot_replace_existing_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'stage';cache=root/'cache';cache.mkdir();self.fixture(source)
            previous='{"revision":"previous"}';(cache/'manifest.json').write_text(previous)
            (source/'ww3/spots.json').write_text('{"cycle":"wrong"}')
            with patch.object(refresh,'CACHE_DIR',cache),self.assertRaises(AssertionError):refresh.publish(source)
            self.assertEqual((cache/'manifest.json').read_text(),previous)
    def test_incomplete_chart_cannot_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root)
            (root/'swell-chart/f000.png').unlink()
            with self.assertRaises(AssertionError):refresh.validate_models(root)

def iso(cycle,h):return (datetime.fromisoformat(cycle.replace('Z','+00:00'))+timedelta(hours=h)).strftime('%Y-%m-%dT%H:00:00Z')

class HourlyRegionalTests(unittest.TestCase):
    """Regional WW3 hourly; coastal field and offshore chart on its 3-hourly ladder."""
    cycle='2026-09-28T18:00:00Z'
    def fixture(self,root,ww=range(0,7),wf=(0,3,6),chart=(0,3,6)):
        def put(name,data):
            p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(data))
        c=self.cycle
        put('ww3/index.json',{'cycle':c,'steps':[{'hour':h,'file':f'f{h:03d}.json','valid_time':iso(c,h)} for h in ww]})
        put('ww3/spots.json',{'cycle':c})
        for h in ww:put(f'ww3/f{h:03d}.json',{'valid_time':iso(c,h)})
        put('wavefield/index.json',{'cycle':c,'shape':[2,2],'steps':[{'file':f'f{h:03d}.png','valid_time':iso(c,h)} for h in wf]})
        for h in wf:Image.new('RGBA',(2,2)).save(root/f'wavefield/f{h:03d}.png')
        Image.new('RGBA',(2,2)).save(root/'wavefield/geometry.png')
        put('swell-chart/index.json',{'cycle':c,'steps':[{'file':f'f{h:03d}.json','valid_time':iso(c,h)} for h in chart]})
        for h in chart:
            put(f'swell-chart/f{h:03d}.json',{'shape':[2,2],'cells':[None]*4});Image.new('RGBA',(2,2)).save(root/f'swell-chart/f{h:03d}.png')
    def check(self,**kw):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root,**kw);return refresh.validate_models(root)
    def test_hourly_regional_with_three_hourly_products(self):
        self.assertEqual(self.check(),self.cycle)
    def test_hourly_products_still_valid(self):
        self.assertEqual(self.check(wf=range(7),chart=range(7)),self.cycle)
    def test_product_missing_a_three_hourly_time(self):
        with self.assertRaisesRegex(AssertionError,'coastal'):self.check(wf=(0,6))
        with self.assertRaisesRegex(AssertionError,'Offshore'):self.check(chart=(0,3))
    def test_coastal_field_optional_but_never_partial(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root);shutil.rmtree(root/'wavefield')
            self.assertEqual(refresh.validate_models(root),self.cycle)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.fixture(root);(root/'wavefield/index.json').unlink()
            with self.assertRaises(OSError):refresh.validate_models(root)
    def test_product_time_outside_regional_hours(self):
        with self.assertRaisesRegex(AssertionError,'Offshore'):self.check(chart=(0,3,6,9))

class RunFolderTests(unittest.TestCase):
    def run_folder(self,cache,revision,hrrr_cycle):
        run=cache/'runs'/revision;(run/'ww3').mkdir(parents=True);(run/'ww3/index.json').write_text('{"cycle":"x"}')
        if hrrr_cycle:self.hrrr(run/'hrrr',hrrr_cycle)
        return run
    def hrrr(self,out,cycle,components=refresh.WIND_COMPONENTS):
        (out/'steps').mkdir(parents=True,exist_ok=True)
        (out/'index.json').write_text(json.dumps({'cycle':cycle,'shape':[1,2],'wind_components':components,'steps':[{'hour':0,'valid_time':cycle,'file':'steps/f00.json'}]}))
        (out/'spots.json').write_text(json.dumps({'cycle':cycle,'spots':[]}))
        (out/'steps/f00.json').write_text(json.dumps({'hour':0,'valid_time':cycle,'fields':{'u10':[1,2],'v10':[1,2],'gust':[1,2]}}))
    def refresh_hrrr(self,tmp,have,latest,fetch=None,components=refresh.WIND_COMPONENTS):
        cache=Path(tmp)/'cache';scratch=Path(tmp)/'scratch';scratch.mkdir()
        run=self.run_folder(cache,'2026092818-abcdef01',None)
        if have:self.hrrr(run/'hrrr',have,components)
        manifest='{"revision":"2026092818-abcdef01"}';(cache/'manifest.json').write_text(manifest)
        calls=[]
        def fake(module,root,*args):
            calls.append((module,args))
            if fetch:fetch(Path(root)/'hrrr')
        when=datetime.strptime(latest,'%Y-%m-%dT%H:00:00Z').replace(tzinfo=timezone.utc)
        with patch.object(refresh,'CACHE_DIR',cache),patch.object(refresh,'SCRATCH_DIR',scratch),\
             patch.object(refresh,'latest_hrrr_cycle',return_value=when),patch.object(refresh,'run',side_effect=fake):
            try:result=refresh.refresh_hrrr(refresh.current_root())
            except subprocess.CalledProcessError as error:result=error
        self.assertEqual((cache/'manifest.json').read_text(),manifest)   # wind never changes the revision
        self.assertEqual(sorted(p.name for p in run.iterdir()),['hrrr','ww3'] if (run/'hrrr').exists() else ['ww3'])
        return run,calls,result
    def test_newer_hrrr_swapped_into_served_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_hrrr(tmp,'2026-09-29T06:00:00Z','2026-09-29T12:00:00Z',lambda out:self.hrrr(out,'2026-09-29T12:00:00Z'))
            self.assertEqual(result,'2026-09-29T12:00:00Z')
            self.assertEqual(calls,[('fetch_hrrr',('--res','0.05','--cycle','2026092912'))])
            self.assertEqual(json.loads((run/'hrrr/index.json').read_text())['cycle'],'2026-09-29T12:00:00Z')
            self.assertEqual(json.loads((run/'hrrr/spots.json').read_text())['cycle'],'2026-09-29T12:00:00Z')
    def test_missing_hrrr_is_fetched(self):
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_hrrr(tmp,None,'2026-09-29T12:00:00Z',lambda out:self.hrrr(out,'2026-09-29T12:00:00Z'))
            self.assertEqual(json.loads((run/'hrrr/index.json').read_text())['cycle'],'2026-09-29T12:00:00Z')
    def test_current_hrrr_not_refetched(self):
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_hrrr(tmp,'2026-09-29T12:00:00Z','2026-09-29T12:00:00Z')
            self.assertEqual(calls,[]);self.assertEqual(result,'2026-09-29T12:00:00Z')
    def test_unrotated_hrrr_of_same_cycle_is_replaced(self):
        # wind cached before the Lambert u/v rotation (no marker) is ~17 deg off: refetch even though the cycle is current
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_hrrr(tmp,'2026-09-29T12:00:00Z','2026-09-29T12:00:00Z',lambda out:self.hrrr(out,'2026-09-29T12:00:00Z'),components=None)
            self.assertEqual(len(calls),1);self.assertEqual(result,'2026-09-29T12:00:00Z')
            self.assertEqual(json.loads((run/'hrrr/index.json').read_text())['wind_components'],refresh.WIND_COMPONENTS)
        with tempfile.TemporaryDirectory() as tmp,self.assertRaisesRegex(AssertionError,'rotated'):
            self.refresh_hrrr(tmp,None,'2026-09-29T12:00:00Z',lambda out:self.hrrr(out,'2026-09-29T12:00:00Z',None))
    def test_failed_wave_build_still_updates_wind(self):
        with patch.object(refresh,'refresh_models',side_effect=subprocess.CalledProcessError(1,'fetch_ocean')),\
             patch.object(refresh,'refresh_hrrr') as wind,patch.object(refresh,'prune_runs') as prune,\
             patch.object(refresh,'update_ecmwf') as ecmwf,patch.object(refresh,'archive_served') as archive,patch.object(refresh,'update_calibration') as cal,\
             patch.object(refresh,'update_reference') as ref,patch.object(refresh,'update_second_opinions') as second,\
             patch.object(refresh,'current_root',return_value=Path('/served')),self.assertRaises(subprocess.CalledProcessError):
            refresh.refresh()
        wind.assert_called_once_with(Path('/served'));prune.assert_not_called()
        for step in (ecmwf,archive,cal,ref,second):step.assert_called_once_with()
    def test_wind_failure_never_fails_a_published_refresh(self):
        with patch.object(refresh,'refresh_models',return_value='2026-09-29T06:00:00Z'),\
             patch.object(refresh,'refresh_hrrr',side_effect=ConnectionError('offline')),patch.object(refresh,'prune_runs'),\
             patch.object(refresh,'update_ecmwf'),patch.object(refresh,'archive_served'),patch.object(refresh,'update_calibration'),patch.object(refresh,'update_reference'),\
             patch.object(refresh,'update_second_opinions'),\
             patch.object(refresh,'current_root',return_value=Path('/served')),patch.object(refresh,'read',side_effect=OSError),\
             patch.object(refresh,'run') as run:
            self.assertEqual(refresh.refresh(),'2026-09-29T06:00:00Z')
        self.assertEqual([c.args[0] for c in run.call_args_list],['fetch_tides'])
    def test_failed_or_mismatched_fetch_keeps_served_wind(self):
        def broken(out):raise subprocess.CalledProcessError(1,'fetch_hrrr')
        with tempfile.TemporaryDirectory() as tmp:
            run,_,result=self.refresh_hrrr(tmp,'2026-09-29T06:00:00Z','2026-09-29T12:00:00Z',broken)
            self.assertIsInstance(result,subprocess.CalledProcessError)
            self.assertEqual(json.loads((run/'hrrr/index.json').read_text())['cycle'],'2026-09-29T06:00:00Z')
        with tempfile.TemporaryDirectory() as tmp,self.assertRaises(AssertionError):
            self.refresh_hrrr(tmp,'2026-09-29T06:00:00Z','2026-09-29T12:00:00Z',lambda out:self.hrrr(out,'2026-09-29T06:00:00Z'))
    def test_replace_dir_both_paths(self):
        for platform in (sys.platform,'linux'):
            with tempfile.TemporaryDirectory() as tmp,patch.object(refresh.sys,'platform',platform):
                root=Path(tmp);(root/'live').mkdir();(root/'live/a').write_text('old');(root/'next').mkdir();(root/'next/a').write_text('new')
                refresh.replace_dir(root/'next',root/'live')
                self.assertEqual((root/'live/a').read_text(),'new');self.assertEqual(sorted(p.name for p in root.iterdir()),['live'])
                (root/'fresh').mkdir();refresh.replace_dir(root/'fresh',root/'absent');self.assertTrue((root/'absent').is_dir())
    def test_prune_keeps_newest_three_and_served_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache=Path(tmp);names=['2026092518-00000001','2026092518-00000002','2026092606-00000003','2026092818-00000004','2026092900-00000005']
            for i,name in enumerate(names):
                (cache/'runs'/name).mkdir(parents=True);t=time.time()-1000+i;os.utime(cache/'runs'/name,(t,t))
            (cache/'runs/not-a-run').mkdir()
            (cache/'manifest.json').write_text(json.dumps({'revision':names[0]}))
            with patch.object(refresh,'CACHE_DIR',cache):removed=refresh.prune_runs()
            self.assertEqual(removed,[names[1]])
            self.assertEqual(sorted(p.name for p in (cache/'runs').iterdir()),sorted([names[0],*names[2:],'not-a-run']))

ECMWF_SPOTS=[s['id'] for s in refresh.load_spots(validate=False)]

def ecmwf(out,cycle,spots=ECMWF_SPOTS,last=refresh.ECMWF_MIN_LEAD):
    # the shared-contract ecmwf/spots.json, lead 0..last hourly from the ECMWF run
    series=[{'hour':h,'valid_time':iso(cycle,h),'hs':0.8,'tp':9.0,'tm':7.0,'dp':120} for h in range(last+1)]
    cell={'lat':41.09,'lon':-70.07,'snap_km':2.1}
    out.mkdir(parents=True,exist_ok=True)
    (out/'spots.json').write_text(json.dumps({'model':'ECMWF WAM 9 km','provider':'Open-Meteo','cycle':cycle,
        'spots':[{'id':i,'name':i,'offshore_sample_point':{'lat':41.1,'lon':-70.05},'cell':cell,'series':series} for i in spots],
        'buoys':[{'id':'44013','position':{'lat':42.346,'lon':-70.651},'cell':cell,'series':series}]}))

class EcmwfTests(unittest.TestCase):
    old,new='2026-09-30T00:00:00Z','2026-09-30T12:00:00Z'
    def refresh_ecmwf(self,tmp,have,latest,fetch=None,gfs=new,**served):
        # served run = GFS-Wave `gfs` (ww3/index.json) with ECMWF `have` (or none); meta.json names `latest` (or raises it)
        cache=Path(tmp)/'cache';scratch=Path(tmp)/'scratch';scratch.mkdir();rev=gfs[:13].replace('-','').replace('T','')+'-abcdef01'
        run=cache/'runs'/rev;(run/'ww3').mkdir(parents=True);(run/'ww3/index.json').write_text(json.dumps({'cycle':gfs}))
        if have:ecmwf(run/'ecmwf',have,**served)
        manifest=json.dumps({'revision':rev});(cache/'manifest.json').write_text(manifest)
        calls=[]
        def fake(module,root,*args,**kw):
            calls.append((module,args,kw))
            if fetch:fetch(Path(root)/'ecmwf')
        meta={'side_effect':latest} if isinstance(latest,Exception) else {'return_value':datetime.strptime(latest,'%Y-%m-%dT%H:00:00Z').replace(tzinfo=timezone.utc)}
        with patch.object(refresh,'CACHE_DIR',cache),patch.object(refresh,'SCRATCH_DIR',scratch),\
             patch.object(refresh,'latest_ecmwf_run',**meta),patch.object(refresh,'run',side_effect=fake):
            try:result=refresh.refresh_ecmwf(refresh.current_root())
            except (subprocess.CalledProcessError,ConnectionError) as error:result=error
        self.assertEqual((cache/'manifest.json').read_text(),manifest)   # ECMWF never changes the revision
        self.assertEqual(sorted(p.name for p in run.iterdir()),['ecmwf','ww3'] if (run/'ecmwf').exists() else ['ww3'])   # no ecmwf.next left
        self.assertEqual(list(scratch.iterdir()),[])
        return run,calls,result
    def served(self,run):return json.loads((run/'ecmwf/spots.json').read_text())['cycle']
    def test_newer_run_swapped_into_served_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_ecmwf(tmp,self.old,self.new,lambda out:ecmwf(out,self.new))
            self.assertEqual(result,self.new);self.assertEqual(self.served(run),self.new)
            self.assertEqual(calls,[('fetch_ecmwf',('--run','2026093012'),{'timeout':refresh.ECMWF_TIMEOUT})])
    def test_missing_or_stale_catalogue_copy_is_fetched(self):
        for served in ({},{'spots':ECMWF_SPOTS[1:]}):   # none yet / a spot added to the catalogue since
            with tempfile.TemporaryDirectory() as tmp:
                run,calls,result=self.refresh_ecmwf(tmp,self.new if served else None,self.new,lambda out:ecmwf(out,self.new),**served)
                self.assertEqual(len(calls),1);self.assertEqual(result,self.new)
                self.assertEqual(len(json.loads((run/'ecmwf/spots.json').read_text())['spots']),len(ECMWF_SPOTS))
    def test_current_run_not_refetched(self):
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_ecmwf(tmp,self.new,self.new)
            self.assertEqual(calls,[]);self.assertEqual(result,self.new)
    def test_run_more_than_12h_from_served_gfs_never_swapped_in(self):
        # GFS-Wave stalled at 18z while ECMWF moved on: the app would not blend a 12z run 18 h later, so the served
        # 00z (6 h) stays; with nothing served the run stays GFS-only. Exactly 12 h is still blended, so it is swapped in.
        stalled='2026-09-29T18:00:00Z';self.assertEqual(refresh.MAX_CYCLE_GAP_H,12)
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_ecmwf(tmp,self.old,self.new,lambda out:ecmwf(out,self.new),gfs=stalled)
            self.assertEqual((calls,result,self.served(run)),([],self.old,self.old))
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_ecmwf(tmp,None,self.new,lambda out:ecmwf(out,self.new),gfs=stalled)
            self.assertEqual((calls,result),([],None));self.assertFalse((run/'ecmwf').exists())
        with tempfile.TemporaryDirectory() as tmp:
            run,calls,result=self.refresh_ecmwf(tmp,None,self.new,lambda out:ecmwf(out,self.new),gfs=self.old)
            self.assertEqual((len(calls),result,self.served(run)),(1,self.new,self.new))
    def test_served_copy_more_than_12h_from_gfs_is_removed(self):
        # a served 24 h-old ECMWF (the app shows GFS alone) is removed before any network read, so the run says GFS-only
        stale='2026-09-29T12:00:00Z'
        for latest,fetched in ((stale,None),(self.new,self.new),(ConnectionError('offline'),None)):
            with tempfile.TemporaryDirectory() as tmp:
                run,calls,result=self.refresh_ecmwf(tmp,stale,latest,lambda out:ecmwf(out,self.new))
                if fetched:self.assertEqual((len(calls),result,self.served(run)),(1,fetched,fetched))
                else:self.assertFalse((run/'ecmwf').exists(),latest);self.assertEqual(calls,[])
                if isinstance(latest,Exception):self.assertIs(result,latest)
                elif not fetched:self.assertIsNone(result)
    def test_nothing_published_nothing_fetched(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(refresh,'CACHE_DIR',Path(tmp)),patch.object(refresh,'latest_ecmwf_run') as latest:
            self.assertIsNone(refresh.refresh_ecmwf(refresh.current_root()));latest.assert_not_called()
    def test_failed_or_mismatched_fetch_keeps_served_copy(self):
        def broken(out):raise subprocess.CalledProcessError(1,'fetch_ecmwf')
        with tempfile.TemporaryDirectory() as tmp:
            run,_,result=self.refresh_ecmwf(tmp,self.old,self.new,broken)
            self.assertIsInstance(result,subprocess.CalledProcessError);self.assertEqual(self.served(run),self.old)
        for fetch,message in ((lambda out:ecmwf(out,self.old),'cycle mismatch'),(lambda out:ecmwf(out,self.new,last=120),'too short'),
                              (lambda out:ecmwf(out,self.new,spots=ECMWF_SPOTS[:5]),'catalogue')):
            with tempfile.TemporaryDirectory() as tmp,self.assertRaisesRegex(AssertionError,message):
                try:self.refresh_ecmwf(tmp,self.old,self.new,fetch)
                finally:self.assertEqual(self.served(Path(tmp)/'cache/runs/2026093012-abcdef01'),self.old)
    def test_update_failure_never_fails_a_published_refresh(self):
        with patch.object(refresh,'refresh_models',return_value='2026-09-30T12:00:00Z'),patch.object(refresh,'refresh_hrrr'),\
             patch.object(refresh,'refresh_ecmwf',side_effect=ConnectionError('offline')) as fetch,patch.object(refresh,'_ecmwf_retry_at',0.0),\
             patch.object(refresh,'archive_served'),patch.object(refresh,'update_calibration'),patch.object(refresh,'update_reference'),patch.object(refresh,'prune_runs') as prune,\
             patch.object(refresh,'update_second_opinions'),\
             patch.object(refresh,'current_root',return_value=Path('/served')),patch.object(refresh,'read',side_effect=OSError),\
             patch.object(refresh,'run') as run:
            self.assertEqual(refresh.refresh(),'2026-09-30T12:00:00Z')
        fetch.assert_called_once_with(Path('/served'));prune.assert_called_once_with()
        self.assertEqual([c.args[0] for c in run.call_args_list],['fetch_tides'])
    def test_retry_backoff_after_failure(self):
        now=time.time()
        with patch.object(refresh,'refresh_ecmwf',side_effect=RuntimeError('single-runs lagging')) as fetch,\
             patch.object(refresh,'_ecmwf_retry_at',0.0),patch.object(refresh,'current_root',return_value=Path('/served')):
            for dt,calls in ((0,1),(60,1),(refresh.ECMWF_RETRY_S-1,1),(refresh.ECMWF_RETRY_S+1,2),(refresh.ECMWF_RETRY_S+60,2)):
                with patch.object(refresh.time,'time',return_value=now+dt):self.assertIsNone(refresh.update_ecmwf())
                self.assertEqual(fetch.call_count,calls,dt)
        with patch.object(refresh,'refresh_ecmwf',return_value=self.new),patch.object(refresh,'_ecmwf_retry_at',0.0),\
             patch.object(refresh,'current_root',return_value=Path('/served')):
            self.assertEqual(refresh.update_ecmwf(),self.new);self.assertEqual(refresh._ecmwf_retry_at,0.0)   # success sets no backoff
    def test_best_effort_steps_run_in_order_and_never_raise(self):
        import nesurf
        order=[]
        class Broken:
            @staticmethod
            def archive(*args):order.append(('archive',args));raise ValueError('bad archive')
        def run(module,root,*args,**kw):order.append((module,kw));raise subprocess.CalledProcessError(1,module)
        with tempfile.TemporaryDirectory() as tmp,patch.object(refresh,'CACHE_DIR',Path(tmp)),patch.object(refresh,'ARCHIVE_DIR',Path(tmp)/'archive'),\
             patch.object(refresh,'refresh_hrrr',side_effect=lambda c:order.append('wind') or 1/0),\
             patch.object(refresh,'refresh_ecmwf',side_effect=lambda c:order.append('ecmwf') or 1/0),patch.object(refresh,'_ecmwf_retry_at',0.0),\
             patch.object(refresh,'run',side_effect=run),patch.object(nesurf,'verification',Broken,create=True),\
             patch.object(refresh,'pair_faces',side_effect=lambda:order.append('pair') or 1/0),\
             patch.dict(sys.modules,{'nesurf.verification':Broken}):
            refresh.best_effort()
            self.assertEqual(order,['wind','ecmwf',('archive',(Path(tmp),Path(tmp)/'ndbc/latest.json',Path(tmp)/'archive')),('calibrate',{'timeout':300}),
                                    ('fetch_surfzone',{'timeout':120}),'pair',
                                    ('fetch_nwps',{'timeout':600}),('fetch_gefs',{'timeout':900})])
            with patch.object(nesurf,'verification',None),patch.dict(sys.modules,{'nesurf.verification':None}):refresh.archive_served()   # module missing
    def test_archive_dir_honours_common_or_env(self):
        from nesurf import common
        self.assertEqual(refresh.ARCHIVE_DIR,getattr(common,'ARCHIVE_DIR',Path(os.environ.get('NESURF_ARCHIVE_DIR',str(refresh.REPO_ROOT/'workers/.verification')))))

class CarryEcmwfTests(unittest.TestCase):
    cycle='2026-09-25T18:00:00Z'
    def publish_new_run(self,served):
        # refresh_models end to end with every worker faked: the served run has `served` as ecmwf/ (or none)
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        cache=Path(tmp.name)/'cache';scratch=Path(tmp.name)/'scratch';scratch.mkdir()
        current=cache/'runs/2026092512-00000001';(current/'ww3').mkdir(parents=True)
        (current/'ww3/index.json').write_text('{"cycle":"2026-09-25T12:00:00Z"}');(cache/'manifest.json').write_text('{"revision":"2026092512-00000001"}')
        if served:served(current/'ecmwf')
        calls=[]
        def fake(module,root,*args,**kw):
            calls.append(module)
            if module=='fetch_ww3':PublicationTests().fixture(Path(root),self.cycle)
        when=datetime(2026,9,25,18,tzinfo=timezone.utc)
        with patch.object(refresh,'CACHE_DIR',cache),patch.object(refresh,'SCRATCH_DIR',scratch),patch.object(refresh,'run',side_effect=fake),\
             patch.object(refresh,'latest_cycle',return_value=when),patch.object(refresh,'latest_ecmwf_run') as ecmwf_meta:
            self.assertEqual(refresh.refresh_models(),self.cycle);new=refresh.current_root()
        self.assertNotEqual(new,current);self.assertEqual(new.name[:10],'2026092518');ecmwf_meta.assert_not_called()
        self.assertNotIn('fetch_ecmwf',calls)   # publishing never waits on Open-Meteo
        return current,new
    def test_valid_served_ecmwf_carried_into_new_run(self):
        for cycle in ('2026-09-25T12:00:00Z','2026-09-25T06:00:00Z'):   # 6 h and exactly 12 h from the new 18z run: blended
            current,new=self.publish_new_run(lambda out:ecmwf(out,cycle))
            self.assertEqual((new/'ecmwf/spots.json').read_bytes(),(current/'ecmwf/spots.json').read_bytes())
    def test_ecmwf_more_than_12h_from_the_new_gfs_cycle_not_carried(self):
        # ECMWF 12z was never fetched: the served 00z is fine beside GFS 12z but 18 h from 18z, which the app will not blend
        current,new=self.publish_new_run(lambda out:ecmwf(out,'2026-09-25T00:00:00Z'))
        self.assertEqual(refresh.validate_ecmwf(current/'ecmwf'),'2026-09-25T00:00:00Z');self.assertFalse((new/'ecmwf').exists())
        self.assertEqual(refresh.validate_models(new),self.cycle)
    def test_malformed_served_ecmwf_dropped(self):
        for served in (lambda out:ecmwf(out,'2026-09-25T12:00:00Z',last=100),lambda out:out.mkdir() or (out/'spots.json').write_text('{"cycle":')):
            current,new=self.publish_new_run(served)
            self.assertTrue((current/'ecmwf').is_dir());self.assertFalse((new/'ecmwf').exists())
            self.assertEqual(refresh.validate_models(new),self.cycle)
    def test_run_without_ecmwf_still_publishes(self):
        current,new=self.publish_new_run(None);self.assertFalse((new/'ecmwf').exists())
    def test_publish_copies_ecmwf_from_stage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'stage';cache=root/'cache';cache.mkdir();PublicationTests().fixture(source)
            ecmwf(source/'ecmwf','2026-09-25T12:00:00Z')
            with patch.object(refresh,'CACHE_DIR',cache):target=refresh.publish(source)
            self.assertEqual(refresh.validate_ecmwf(target/'ecmwf'),'2026-09-25T12:00:00Z')

if __name__=='__main__':unittest.main()
