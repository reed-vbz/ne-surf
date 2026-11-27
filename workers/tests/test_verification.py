import gzip,json,os,tempfile,unittest
from datetime import datetime,timedelta,timezone
from pathlib import Path
from unittest.mock import patch
from nesurf import calibrate as cal,seed_verification as seed,verification as ver

C=datetime(2026,9,30,12,tzinfo=timezone.utc)
def iso(t):return t.strftime('%Y-%m-%dT%H:00:00Z')
def pair(t,lead,obs,model,basis='gfs'):return {'run':t-timedelta(hours=lead),'lead':lead,'t':t,'obs':obs,'model':model,'basis':basis}
def put(p,data):p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(data))
def lines(p):return p.read_text().splitlines() if p.exists() else []

class TaperFactorTests(unittest.TestCase):
    def test_window_lead_and_min_pairs(self):
        inside=[pair(C-timedelta(hours=h),6,1.2,1.0) for h in (1,10,20,30,40,72)]
        outside=[pair(C,0,9,1),pair(C-timedelta(hours=73),6,9,1),pair(C-timedelta(hours=5),25,9,1),pair(C+timedelta(hours=3),3,9,1)]
        f=cal.taper_factor(inside+outside,C)
        self.assertEqual(f['n_train'],6);self.assertAlmostEqual(f['factor'],1.2);self.assertAlmostEqual(f['factor_raw'],1.2)
        f=cal.taper_factor(inside[:5]+outside,C)
        self.assertEqual(f['n_train'],5);self.assertIsNone(f['factor']);self.assertAlmostEqual(f['factor_raw'],1.2)
        t=cal.taper(inside[:5],C,[]);self.assertEqual((t['factor'],t['enabled'],t['holdout']),(1.0,False,None))
    def test_clip(self):
        self.assertEqual(cal.taper_factor([pair(C-timedelta(hours=h),3,3.0,1.0) for h in range(1,8)],C)['factor'],1.6)
        f=cal.taper_factor([pair(C-timedelta(hours=h),3,0.2,1.0) for h in range(1,8)],C)
        self.assertEqual(f['factor'],0.6);self.assertAlmostEqual(f['factor_raw'],0.2)
    def test_weight(self):
        self.assertEqual([cal.taper_weight(h) for h in (0,12,30,48,60)],[1,1,0.5,0,0])

class BasisTests(unittest.TestCase):
    def test_blend_where_the_run_had_ecmwf_else_gfs(self):
        run={'cycle':C,'ecmwf_cycle':iso(C),'gfs':{'44013':{iso(C):1.0,iso(C+timedelta(hours=1)):2.0,iso(C+timedelta(hours=49)):5.0}},'ecmwf':{'44013':{iso(C):3.0}}}
        obs={'44013':{iso(C+timedelta(hours=h)):{'hs':1.5} for h in (0,1,49)}}
        ps=sorted(cal.served_pairs([run],obs,['44013','44008'])['44013'],key=lambda p:p['lead'])
        self.assertEqual([(p['lead'],p['model'],p['basis']) for p in ps],[(0,2.0,'blend'),(1,2.0,'gfs')])   # lead 49 is past the fade
        mixed=[pair(C-timedelta(hours=h),6,1,1,'blend' if h%2 else 'gfs') for h in range(1,8)]
        self.assertEqual(cal.taper_factor(mixed,C)['basis'],'mixed')
        self.assertEqual(cal.taper_factor([p for p in mixed if p['basis']=='blend'],C)['basis'],'blend')
        self.assertEqual(cal.taper_factor([],C)['basis'],'gfs')
    def test_ecmwf_the_app_did_not_blend_labels_gfs(self):
        # an archived ECMWF more than 12 h from its run's GFS cycle was never shown (acceptEcmwf): those pairs are GFS
        obs={'44013':{iso(C):{'hs':1.5}}}
        for ec_cycle,basis in ((iso(C-timedelta(hours=12)),'blend'),(iso(C+timedelta(hours=12)),'blend'),(iso(C-timedelta(hours=18)),'gfs'),(None,'gfs')):
            run={'cycle':C,'ecmwf_cycle':ec_cycle,'gfs':{'44013':{iso(C):1.0}},'ecmwf':{'44013':{iso(C):3.0}}}
            (p,)=cal.served_pairs([run],obs,['44013'])['44013']
            self.assertEqual((p['basis'],p['model']),(basis,2.0 if basis=='blend' else 1.0),ec_cycle)

def synthetic(days,bias,noise=0.0):
    """Two runs a day; the model under-forecasts by `bias` with a deterministic per-hour wobble."""
    runs,obs=[],{'44097':{}}
    for k in range(days*2):
        c=C-timedelta(hours=12*k);series={}
        for h in range(0,49,3):
            t=c+timedelta(hours=h);o=1.0+0.5*((t.hour//3)%3);series[iso(t)]=o*bias+noise*(1 if (t.hour//3)%2 else -1)
            if t<=C+timedelta(hours=6):obs['44097'][iso(t)]={'hs':o}
        runs.append({'cycle':c,'gfs':{'44097':series},'ecmwf':{}})
    runs.sort(key=lambda r:r['cycle'])
    return cal.served_pairs(runs,obs,['44097'])['44097'],[r['cycle'] for r in runs]

class GateTests(unittest.TestCase):
    def test_consistent_bias_enables(self):
        ps,cycles=synthetic(12,0.8)
        t=cal.taper(ps,C,cycles)
        self.assertTrue(t['enabled']);self.assertAlmostEqual(t['factor'],1.25,places=3)
        self.assertGreaterEqual(t['holdout']['days'],7);self.assertLess(t['holdout']['corrected_mae_m'],0.95*t['holdout']['raw_mae_m'])
        self.assertEqual((t['full_h'],t['zero_h']),(12,48))
    def test_unbiased_model_stays_off(self):
        ps,cycles=synthetic(12,1.0,noise=0.2)
        t=cal.taper(ps,C,cycles);self.assertFalse(t['enabled']);self.assertIsNotNone(t['holdout'])
    def test_too_few_days_stays_off(self):
        ps,cycles=synthetic(4,0.8)
        t=cal.taper(ps,C,cycles);self.assertFalse(t['enabled']);self.assertLess(t['holdout']['days'],7)
    def test_a_cycles_own_pairs_are_scored_never_trained_on(self):
        ps,cycles=synthetic(12,0.8);base=cal.taper(ps,C,cycles)
        wild=[pair(C+timedelta(hours=h),h,9.0,1.0) for h in range(0,25,3)]
        t=cal.taper(ps+wild,C,cycles)
        self.assertEqual((t['factor'],t['n_train']),(base['factor'],base['n_train']))
        self.assertGreater(t['holdout']['n'],base['holdout']['n'])

def served_run(root,cycle='2026-09-30T12:00:00Z',ecmwf=None,rev='2026093012-c58d18aa'):
    run=root/'cache/runs'/rev
    put(run/'ww3/index.json',{'cycle':cycle});put(run/'ww3/spots.json',{'cycle':cycle,'buoys':[{'id':'44013','series':[{'valid_time':cycle,'hs':1.0}]}]})
    if ecmwf:put(run/'ecmwf/spots.json',{'cycle':ecmwf,'buoys':[{'id':'44013','series':[{'valid_time':cycle,'hs':2.0}]}]})
    return run
def ndbc_file(root,history,status='ok'):
    p=root/'cache/ndbc/latest.json'
    put(p,{'buoys':{'44013':{'status':status,'wave_time':'2026-09-30T13:50:00Z','wvht_m':1.1,'dpd_s':8.0,'mwd_deg':90.0,'history':history},
                     '44008':{'status':'offline','wave_time':'2026-09-30T13:50:00Z','wvht_m':9.9}}})
    return p

class ArchiveTests(unittest.TestCase):
    def test_idempotent_and_ecmwf_replaced_only_by_newer(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);arch=root/'arch';run=served_run(root,ecmwf='2026-09-30T00:00:00Z')
            hist=[{'t':'2026-09-30T12:50:00Z','wvht_m':1.0,'dpd_s':8,'mwd_deg':80},{'t':'2026-09-30T13:50:00Z','wvht_m':1.1}]
            nd=ndbc_file(root,hist)
            out=ver.archive(run,nd,arch)
            self.assertEqual((out['ww3'],out['ecmwf'],out['obs_rows']),('archived','archived',2))   # latest reading == last history row
            folder=arch/'runs/2026093012';meta=json.loads((folder/'meta.json').read_text())
            self.assertEqual({k:meta[k] for k in ('gfs_cycle','ecmwf_cycle','revision')},{'gfs_cycle':'2026-09-30T12:00:00Z','ecmwf_cycle':'2026-09-30T00:00:00Z','revision':'2026093012-c58d18aa'})
            self.assertEqual(gzip.decompress((folder/'ww3-spots.json.gz').read_bytes()),(run/'ww3/spots.json').read_bytes())
            before=(lines(arch/'index.jsonl'),(folder/'ww3-spots.json.gz').stat().st_mtime_ns)
            out=ver.archive(run,nd,arch)
            self.assertEqual((out['ww3'],out['ecmwf'],out['obs_rows']),('kept','none',0))
            self.assertEqual((lines(arch/'index.jsonl'),(folder/'ww3-spots.json.gz').stat().st_mtime_ns),before)
            put(run/'ecmwf/spots.json',{'cycle':'2026-09-30T12:00:00Z','buoys':[]})
            self.assertEqual(ver.archive(run,nd,arch)['ecmwf'],'archived')
            self.assertEqual(json.loads(gzip.decompress((folder/'ecmwf-spots.json.gz').read_bytes()))['cycle'],'2026-09-30T12:00:00Z')
            put(run/'ecmwf/spots.json',{'cycle':'2026-09-29T12:00:00Z','buoys':[]});os.utime(run/'ecmwf/spots.json',ns=(1,1))
            self.assertEqual(ver.archive(run,nd,arch)['ecmwf'],'none')   # an older ECMWF never replaces a newer one
            self.assertEqual(json.loads((folder/'meta.json').read_text())['ecmwf_cycle'],'2026-09-30T12:00:00Z')
    def test_ecmwf_the_app_does_not_blend_is_never_archived_as_served(self):
        # GFS 12z with ECMWF from 24 h earlier: the app showed GFS alone, so nothing is archived; a later ECMWF 12 h
        # away is; one 18 h newer (GFS stalled) never replaces it
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);arch=root/'arch';run=served_run(root,ecmwf='2026-09-29T12:00:00Z');nd=ndbc_file(root,[])
            folder=arch/'runs/2026093012'
            self.assertEqual(ver.archive(run,nd,arch)['ecmwf'],'none');self.assertFalse((folder/'ecmwf-spots.json.gz').exists())
            self.assertIsNone(json.loads((folder/'meta.json').read_text())['ecmwf_cycle']);self.assertEqual(ver.load_runs(C,C,{'44013'},arch)[0]['ecmwf'],{})
            put(run/'ecmwf/spots.json',{'cycle':'2026-09-30T00:00:00Z','buoys':[]});self.assertEqual(ver.archive(run,nd,arch)['ecmwf'],'archived')
            put(run/'ecmwf/spots.json',{'cycle':'2026-10-01T06:00:00Z','buoys':[]});os.utime(run/'ecmwf/spots.json',ns=(2,2))
            self.assertEqual(ver.archive(run,nd,arch)['ecmwf'],'none');self.assertEqual(json.loads((folder/'meta.json').read_text())['ecmwf_cycle'],'2026-09-30T00:00:00Z')
    def test_obs_dedup_months_and_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);arch=root/'arch'
            rows=[{'buoy':'44013','t':'2026-09-30T23:50:00Z','hs':1.0,'tp':8,'dp':80},{'buoy':'44013','t':'2026-10-01T00:50:00Z','hs':1.2,'tp':None,'dp':None}]
            self.assertEqual(ver.append_obs(rows+rows,arch),2);self.assertEqual(ver.append_obs(rows,arch),0)
            self.assertEqual([len(lines(arch/f'obs/ndbc-{m}.jsonl')) for m in ('2026-09','2026-10')],[1,1])
            with (arch/'obs/ndbc-2026-10.jsonl').open('a') as f:f.write('{"buoy":"44013","t":"2026-10-01T0')   # torn append
            self.assertEqual(ver.append_obs([{'buoy':'44013','t':'2026-10-01T01:50:00Z','hs':1.3}],arch),1)
            self.assertEqual(len(ver._jsonl((arch/'obs/ndbc-2026-10.jsonl').read_text())),2)
            nd=ndbc_file(root,[{'t':'2026-09-30T23:50:00Z','wvht_m':1.0}])
            self.assertEqual(sorted({r['buoy'] for r in ver.obs_rows(json.loads(nd.read_text()))}),['44013'])   # offline 44008 skipped
            self.assertEqual(ver.append_obs(ver.obs_rows(json.loads(nd.read_text())),arch),1)   # only the 13:50 latest reading is new
            ndbc_file(root,[],status='stale');self.assertEqual(ver.obs_rows(json.loads(nd.read_text())),[])
    def test_hourly_rule_and_readers(self):
        with tempfile.TemporaryDirectory() as tmp:
            arch=Path(tmp)
            ver.append_obs([{'buoy':'44013','t':t,'hs':hs} for t,hs in [('2026-09-30T11:40:00Z',1.0),('2026-09-30T12:20:00Z',2.0),('2026-09-30T12:50:00Z',3.0),('2026-09-30T14:29:00Z',4.0)]],arch)
            obs=ver.load_obs(C,C+timedelta(hours=3),arch)['44013']
            self.assertEqual({k:v['hs'] for k,v in obs.items()},{'2026-09-30T12:00:00Z':2.0,'2026-09-30T13:00:00Z':3.0,'2026-09-30T14:00:00Z':4.0})   # 20 min tie -> later
            self.assertEqual(ver.load_runs(C,C,{'44013'},arch),[])

class SeedTests(unittest.TestCase):
    def test_seeding_never_overwrites_a_real_run_and_gives_way_to_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);arch=root/'arch'
            doc={'cycle':'2026-09-30T12:00:00Z','seeded_from':'x','spots':[],'buoys':[{'id':'44013','position':{},'series':[{'hour':0,'valid_time':'2026-09-30T12:00:00Z','hs':1.0}]}]}
            ec={'cycle':'2026-09-30T12:00:00Z','seeded_from':'y','buoys':[{'id':'44013','series':[{'valid_time':'2026-09-30T12:00:00Z','hs':3.0}]}]}
            self.assertEqual(seed.seed_run(doc['cycle'],doc,ec,arch),'seeded');self.assertEqual(seed.seed_run(doc['cycle'],doc,ec,arch),'unchanged')
            runs=ver.load_runs(C,C,{'44013'},arch);self.assertTrue(runs[0]['seeded']);self.assertEqual(runs[0]['ecmwf']['44013'],{'2026-09-30T12:00:00Z':3.0})
            run=served_run(root);self.assertEqual(ver.archive_run(run,arch)['ww3'],'archived')   # the real run replaces the seed
            folder=arch/'runs/2026093012';real=(folder/'ww3-spots.json.gz').read_bytes()
            self.assertTrue((folder/'seeded/meta.json').is_file());self.assertFalse((folder/'ecmwf-spots.json.gz').exists())
            self.assertEqual(seed.seed_run(doc['cycle'],doc,ec,arch),'real')
            self.assertEqual((folder/'ww3-spots.json.gz').read_bytes(),real);self.assertNotIn('seeded',json.loads((folder/'meta.json').read_text()))
            (arch/'runs/2026093000').mkdir()   # a run mid-write (no meta yet) counts as real too
            self.assertEqual(seed.seed_run('2026-09-30T00:00:00Z',{**doc,'cycle':'2026-09-30T00:00:00Z'},None,arch),'real')
            self.assertEqual(list((arch/'runs/2026093000').iterdir()),[])
    def test_ndbc_and_ecmwf_parsers(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'44013.txt'
            p.write_text('#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES\n#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa\n'
                         '2026 09 30 20 50 150  3.0  4.0   1.2     9   6.6 112 1017.4\n2026 09 30 20 40 150  3.0  4.0    MM    MM    MM  MM 1017.4\n')
            self.assertEqual(seed.ndbc_rows(p,'44013'),[{'buoy':'44013','t':'2026-09-30T20:50:00Z','hs':1.2,'tp':9.0,'dp':112.0}])
            items=[{'latitude':42.355,'longitude':-70.6012,'hourly':{'time':[int(C.timestamp())+3600*k for k in range(3)],'wave_height':[1,2,None],'wave_peak_period':[9]*3,'wave_period':[7]*3,'wave_direction':[90]*3}}]*13
            q=Path(tmp)/'e.json';q.write_text(json.dumps(items))
            with self.assertRaises(ValueError):seed.ecmwf_doc(q,'2026-09-30T12:00:00Z')   # 44098's item would sit on 44013's cell
            items=[{**it,'latitude':seed.BUOY_POSITIONS.get(b,(42.355,0))[0],'longitude':seed.BUOY_POSITIONS.get(b,(0,-70.6012))[1]} for b,it in zip(seed.ECMWF_ORDER,items)]
            q.write_text(json.dumps(items));d=seed.ecmwf_doc(q,'2026-09-30T12:00:00Z')
            self.assertEqual(sorted(b['id'] for b in d['buoys']),sorted(seed.BUOY_POSITIONS))
            self.assertEqual([(r['hour'],r['hs']) for r in d['buoys'][0]['series']],[(0,1),(1,2),(2,None)])
            q.write_text('{"error":true,"reason":"modelRunUnavailable"}');self.assertIsNone(seed.ecmwf_doc(q,'2026-09-30T12:00:00Z'))

class TaperBasisGateTests(unittest.TestCase):
    """The correction is trained and gated only on what the app shows, and re-decided at most once a UTC day."""
    def test_gfs_history_never_enables_a_blend_correction(self):
        ps,cycles=synthetic(12,0.8)                                   # 12 days of GFS-basis pairs that a factor fixes
        self.assertTrue(cal.taper(ps,C,cycles)['enabled'])
        t=cal.taper(ps,C,cycles,'blend');self.assertFalse(t['enabled']);self.assertIsNone(t['holdout'])
        self.assertTrue(cal.taper(ps,C,cycles,'gfs')['enabled'])
    def test_gate_ignores_the_current_day(self):
        ps,cycles=synthetic(12,0.8);day0=C.replace(hour=0)
        base=cal.taper(ps,C,cycles,'gfs',day0)
        wild=[dict(p,obs=9.0) for p in ps if p['t']>=day0]              # today's pairs, made terrible: they must not count
        t=cal.taper([p for p in ps if p['t']<day0]+wild,C,cycles,'gfs',day0)
        self.assertEqual((t['enabled'],t['holdout']),(base['enabled'],base['holdout']))
        self.assertTrue(all(d<day0.date() for d in {p['t'].date() for p in ps if p['t']<day0}))
    def test_served_basis_is_the_apps_12h_rule(self):
        g='2026-09-30T12:00:00Z'
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.assertEqual(cal.served_basis(root,g),'gfs')   # no ECMWF
            for doc,basis in (({'cycle':'2026-09-30T00:00:00Z','spots':[]},'blend'),({'cycle':'2026-09-30T06:00:00Z','spots':[]},'blend'),
                              ({'cycle':'2026-09-29T18:00:00Z','spots':[]},'gfs'),({'cycle':'2026-09-30T12:00:00Z'},'gfs'),({'spots':[]},'gfs'),([],'gfs')):
                put(root/'ecmwf/spots.json',doc);self.assertEqual(cal.served_basis(root,g),basis,doc)
            (root/'ecmwf/spots.json').write_text('{"cycle":');self.assertEqual(cal.served_basis(root,g),'gfs')

def write_archive(arch,first,last,buoy='44097'):
    """Real S0 archive files (runs/<cycle>/ww3-spots.json.gz + meta.json, obs/ndbc-*.jsonl): a GFS run every 6 h from
    `first` to `last`, 3-hourly Hs to 48 h, under-forecasting by a bias that drifts run to run; hourly obs to last + 18 h."""
    o=lambda t:1.0+0.5*((t.hour//3)%3)+0.1*(t.day%4)
    c,k=first,0
    while c<=last:
        series=[{'hour':h,'valid_time':iso(c+timedelta(hours=h)),'hs':round(o(c+timedelta(hours=h))*(0.75+0.05*(k%5)),3)} for h in range(0,49,3)]
        folder=arch/'runs'/c.strftime('%Y%m%d%H');folder.mkdir(parents=True)
        (folder/'ww3-spots.json.gz').write_bytes(gzip.compress(json.dumps({'cycle':iso(c),'buoys':[{'id':buoy,'series':series}]}).encode()))
        put(folder/'meta.json',{'gfs_cycle':iso(c),'ecmwf_cycle':None});c+=timedelta(hours=6);k+=1
    ver.append_obs([{'buoy':buoy,'t':iso(first+timedelta(hours=h)),'hs':o(first+timedelta(hours=h))} for h in range(int((last-first).total_seconds()//3600)+19)],arch)

class GateStabilityTests(unittest.TestCase):
    def test_verdict_identical_for_every_gfs_cycle_of_one_utc_day(self):
        # same archive, the 00z and the 18z run served on 2026-09-30: the gate reads days before today only, and the
        # archive window starts where its first cycle trains (today - 21 d - 96 h), so nothing moves within the day
        today=datetime(2026,9,30,tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as tmp:
            arch=Path(tmp);write_archive(arch,today-timedelta(days=26),today+timedelta(hours=18))
            at={h:cal.tapers(today+timedelta(hours=h),'gfs',today,arch) for h in (0,6,12,18)}
        t0=at[0]['44097'];self.assertGreaterEqual(t0['holdout']['days'],cal.GATE_DAYS);self.assertTrue(t0['enabled'])
        for h in (6,12,18):
            self.assertEqual(at[h]['44097']['holdout'],t0['holdout'],h)
            self.assertEqual({b:t['enabled'] for b,t in at[h].items()},{b:t['enabled'] for b,t in at[0].items()},h)
        self.assertNotEqual(at[18]['44097']['factor'],t0['factor'])   # the served cycle's own factor still follows the cycle

class CalibrateMainTests(unittest.TestCase):
    """main() end to end on a local-publisher cache: basis by the 12 h rule; history.jsonl read and rewritten safely."""
    def cache(self,tmp,ecmwf=None,history=None):
        now=datetime.now(timezone.utc).replace(minute=0,second=0,microsecond=0);cyc=now-timedelta(hours=3);self.now=now
        root=Path(tmp)/'cache';run=root/'runs'/(cyc.strftime('%Y%m%d%H')+'-0000abcd')
        put(run/'ww3/spots.json',{'cycle':iso(cyc),'buoys':[{'id':'44013','series':[{'valid_time':iso(cyc+timedelta(hours=h)),'hs':1.0,'tp':8,'dp':90} for h in range(4)]}]})
        put(root/'manifest.json',{'revision':run.name})
        if ecmwf is not None:put(run/'ecmwf/spots.json',{'cycle':iso(cyc+timedelta(hours=ecmwf)),'spots':[],'buoys':[]})
        put(root/'ndbc/latest.json',{'buoys':{'44013':{'status':'ok','wave_time':(now-timedelta(hours=1)).strftime('%Y-%m-%dT%H:%M:%SZ'),'wvht_m':1.2}}})
        if history is not None:(root/'calibration').mkdir(parents=True);(root/'calibration/history.jsonl').write_text(history)
        return root
    def main(self,root):
        with patch.object(cal,'CACHE_DIR',root):cal.main(['--out',str(root/'calibration'),'--archive',str(root.parent/'none')])
        return json.loads((root/'calibration/latest.json').read_text())
    def test_basis_follows_the_apps_12h_rule(self):
        for ecmwf,basis in ((None,'gfs'),(-6,'blend'),(-12,'blend'),(-18,'gfs')):   # ECMWF cycle relative to the served GFS cycle
            with tempfile.TemporaryDirectory() as tmp:
                out=self.main(self.cache(tmp,ecmwf))
                self.assertEqual({b['taper']['basis'] for b in out['buoys'].values()},{basis},ecmwf)
    def test_unreadable_history_lines_skipped_once_and_rewrite_is_atomic(self):
        good={'buoy':'44013','t':iso(datetime.now(timezone.utc)-timedelta(hours=5)),'cycle':'x','obs_hs':1.1,'model_hs':1.0,'obs_tp':None,'model_tp':None,'obs_dir':None,'model_dir':None}
        bad=['{"buoy":"44013","t":"2026-','null',json.dumps({**good,'model_hs':None}),json.dumps({**good,'t':good['t'][:-1]})]   # torn, not a pair, no model, naive time
        with tempfile.TemporaryDirectory() as tmp:
            root=self.cache(tmp,history='\n'.join([json.dumps(good),*bad])+'\n');hist=root/'calibration/history.jsonl'
            with self.assertLogs('nesurf.calibrate','WARNING') as logs:self.main(root)
            self.assertEqual([r.getMessage().split(': ')[-1] for r in logs.records if r.levelname=='WARNING'],['skipped 4 unreadable lines'])
            rows=[json.loads(l) for l in hist.read_text().splitlines()]
            self.assertIn(good,rows);self.assertEqual(len(rows),2);self.assertFalse(hist.with_name('history.jsonl.tmp').exists())
            before=hist.read_bytes()
            with patch.object(cal.os,'replace',side_effect=OSError('disk full')),self.assertRaises(OSError):self.main(root)
            self.assertEqual(hist.read_bytes(),before)   # a failed rewrite leaves the previous history whole

if __name__=='__main__':unittest.main()
