import contextlib,io,json,tempfile,time,unittest
from datetime import datetime,timedelta,timezone
from pathlib import Path
from unittest.mock import patch
from urllib3.connectionpool import HTTPConnectionPool
from urllib3.response import HTTPResponse
from nesurf import fetch_ecmwf as fe
from nesurf import refresh_forecast as refresh
from nesurf.buoys import BUOY_POSITIONS,VERIFY_BUOYS
from nesurf.common import load_spots

RUN=datetime(2026,9,30,12,tzinfo=timezone.utc);T0=int(RUN.timestamp())
UNAVAILABLE='Unexpected error while streaming data: modelRunUnavailable(model: App.DomainRegistry.ecmwf_wam, run: OmTime.Timestamp(timeIntervalSince1970: 1790769600))'

class Response:
    def __init__(self,body,status=200):self.status_code=status;self.text=body if isinstance(body,str) else json.dumps(body)
    def json(self):return json.loads(self.text)   # json.JSONDecodeError is a ValueError, as in requests
    def raise_for_status(self):
        if self.status_code!=200:raise fe.requests.HTTPError(str(self.status_code))

class Session:
    """Routes by URL; `single`/`marine` are callables (params -> body) or bodies; meta is a list consumed per read."""
    def __init__(self,single=None,marine=None,meta=()):self.single,self.marine,self.meta,self.calls=single,marine,list(meta),[]
    def get(self,url,params=None,timeout=None):
        self.calls.append((url,dict(params or {})))
        if url==fe.META_URL:return Response(self.meta.pop(0))
        body={fe.SINGLE_RUN_URL:self.single,fe.MARINE_URL:self.marine}[url]
        return body if isinstance(body,Response) else Response(body(params) if callable(body) else body)

def meta(init,avail=None):return {'last_run_initialisation_time':int(init.timestamp()),'last_run_availability_time':int((avail or init+timedelta(hours=6.5)).timestamp())}

def item(lat,lon,start=T0,n=192,hs=0.8,gap=None):
    t=[start+3600*k for k in range(n)]
    if gap is not None:t[gap]+=3600
    return {'latitude':round(lat+0.01,4),'longitude':round(lon-0.02,4),'hourly':{'time':t,'wave_height':[hs]*n,'wave_peak_period':[9.1]*n,'wave_period':[7.4]*n,'wave_direction':[120]*n}}

def answer(**kw):
    # Open-Meteo multi-location shape: a JSON list in request order, one object per latitude/longitude pair
    return lambda p:[item(float(la),float(lo),**kw) for la,lo in zip(p['latitude'].split(','),p['longitude'].split(','))]

PTS=[(41.1,-70.05),(42.346,-70.651),(43.525,-70.14)]

class SingleRunTests(unittest.TestCase):
    def test_list_response_parses_from_the_run(self):
        s=Session(single=answer());cells=fe.parse(fe.fetch_single_run(s,RUN,PTS),PTS,RUN)
        (url,p),=s.calls   # every point in ONE request
        self.assertEqual(url,fe.SINGLE_RUN_URL)
        self.assertEqual({k:p[k] for k in ('models','run','hourly','cell_selection','timeformat','forecast_days')},
                         {'models':'ecmwf_wam','run':'2026-09-30T12:00','hourly':'wave_height,wave_peak_period,wave_period,wave_direction',
                          'cell_selection':'sea','timeformat':'unixtime','forecast_days':8})
        self.assertEqual((p['latitude'],p['longitude']),('41.1,42.346,43.525','-70.05,-70.651,-70.14'))
        c=cells[(42.346,-70.651)];self.assertEqual(c['cell']['lat'],42.356);self.assertAlmostEqual(c['cell']['snap_km'],2.0,delta=0.3)
        self.assertEqual([r['hour'] for r in c['series']],list(range(192)))
        self.assertEqual(c['series'][0],{'hour':0,'valid_time':'2026-09-30T12:00:00Z','hs':0.8,'tp':9.1,'tm':7.4,'dp':120})
        self.assertEqual(c['series'][-1]['valid_time'],'2026-10-08T11:00:00Z')
    def test_single_location_object(self):
        s=Session(single=lambda p:item(41.1,-70.05));self.assertEqual(len(fe.fetch_single_run(s,RUN,PTS[:1])),1)
    def test_streamed_unavailable_run_is_an_error(self):
        for body in (UNAVAILABLE,json.dumps([item(*PTS[0])])[:500]+UNAVAILABLE):   # HTTP 200 either way
            with self.assertRaisesRegex(RuntimeError,'not JSON'):fe.fetch_single_run(Session(single=body),RUN,PTS)
    def test_http_and_json_errors(self):
        with self.assertRaisesRegex(RuntimeError,'HTTP 400.*Cannot'):
            fe.fetch_single_run(Session(single=Response({'error':True,'reason':'Cannot initialize'},400)),RUN,PTS)
        with self.assertRaisesRegex(RuntimeError,'Cannot'):fe.fetch_single_run(Session(single={'error':True,'reason':'Cannot initialize'}),RUN,PTS)
    def test_wrong_location_count(self):
        with self.assertRaisesRegex(RuntimeError,'expected 3 locations'):fe.fetch_single_run(Session(single=lambda p:answer()(p)[:2]),RUN,PTS)
    def test_axis_must_start_at_the_run(self):
        for start in (T0-12*3600,T0+3600):
            with self.assertRaisesRegex(RuntimeError,'axis starts'):fe.fetch_single_run(Session(single=answer(start=start)),RUN,PTS)
    def test_short_gappy_or_implausible_series_rejected(self):
        for kw,msg in (({'n':150},'hourly steps'),({'gap':40},'not hourly'),({'hs':99.0},'implausible'),({'hs':None},'no wave heights')):
            items=answer(**kw)({'latitude':'41.1','longitude':'-70.05'})
            with self.assertRaisesRegex(RuntimeError,msg):fe.parse(items,PTS[:1],RUN)
    def test_nulls_kept(self):
        items=answer()({'latitude':'41.1','longitude':'-70.05'});items[0]['hourly']['wave_direction'][5]=None
        self.assertIsNone(fe.parse(items,PTS[:1],RUN)[PTS[0]]['series'][5]['dp'])

class MarineFallbackTests(unittest.TestCase):
    def marine(self):return answer(start=T0-36*3600,n=240)   # past_days=1 + forecast_days=9: axis starts 00z the day before
    def test_accepted_when_meta_names_the_run_before_and_after(self):
        s=Session(marine=self.marine(),meta=[meta(RUN),meta(RUN)])
        cells=fe.parse(fe.fetch_marine(s,RUN,PTS),PTS,RUN)
        self.assertEqual([u for u,_ in s.calls],[fe.META_URL,fe.MARINE_URL,fe.META_URL])
        p=s.calls[1][1];self.assertEqual((p['models'],p['forecast_days'],p['past_days']),('ecmwf_wam',9,1));self.assertNotIn('run',p)
        series=cells[PTS[0]]['series']   # hours before the run dropped, trimmed to the single-run axis
        self.assertEqual((series[0]['hour'],series[0]['valid_time'],len(series)),(0,'2026-09-30T12:00:00Z',fe.MAX_LEAD+1))
    def test_meta_mismatch_before_is_refused_without_a_request(self):
        s=Session(marine=self.marine(),meta=[meta(RUN+timedelta(hours=6))])
        with self.assertRaisesRegex(RuntimeError,'serves the 2026093018 run'):fe.fetch_marine(s,RUN,PTS)
        self.assertEqual([u for u,_ in s.calls],[fe.META_URL])
    def test_run_changing_during_the_request_is_refused(self):
        s=Session(marine=self.marine(),meta=[meta(RUN),meta(RUN+timedelta(hours=6))])
        with self.assertRaisesRegex(RuntimeError,'changed during'):fe.fetch_marine(s,RUN,PTS)

class LatestRunTests(unittest.TestCase):
    def latest(self,init,now,avail=None):return fe.latest_run(Session(meta=[meta(init,avail)]),now=now)
    def test_snaps_to_settled_00_or_12z(self):
        d=datetime(2026,9,30,tzinfo=timezone.utc);h=lambda x:d+timedelta(hours=x)
        self.assertEqual(self.latest(h(18),h(25)),h(12))                    # 18z settled -> 12z
        self.assertEqual(self.latest(h(18),h(24.6),h(24.5)),h(12))          # 18z unsettled -> 12z
        self.assertEqual(self.latest(h(12),h(18.5),h(18.45)),h(0))          # 12z within 10 min of availability -> 00z
        self.assertEqual(self.latest(h(12),h(18.5),h(18.3)),h(12))          # 12z settled
        self.assertEqual(self.latest(h(0),h(6.5),h(6.45)),h(-12))           # 00z unsettled -> yesterday 12z
        self.assertEqual(self.latest(h(6),h(13)),h(0))
        with self.assertRaisesRegex(RuntimeError,'unexpected'):self.latest(h(3),h(10))

class FetchFileTests(unittest.TestCase):
    def fetch(self,session,run=RUN):
        with tempfile.TemporaryDirectory() as tmp,patch.object(fe,'make_session',return_value=session):
            out=fe.run_fetch(run,Path(tmp)/'ecmwf');doc=json.loads((out/'spots.json').read_text())
            self.assertEqual(refresh.validate_ecmwf(out,'2026-09-30T12:00:00Z'),'2026-09-30T12:00:00Z')   # what the publisher accepts
        return doc
    def test_contract_file_from_single_runs(self):
        s=Session(single=answer());doc=self.fetch(s)
        self.assertEqual(len(s.calls),1)   # a pinned run needs no meta read; all points in one request
        n=len({(p['lat'],p['lon']) for p in [x['offshore_sample_point'] for x in load_spots(validate=False)]+[{'lat':a,'lon':b} for a,b in VERIFY_BUOYS.values()]})
        self.assertEqual(len(s.calls[0][1]['latitude'].split(',')),n)   # co-located spots share a location
        self.assertEqual({k:doc[k] for k in ('model','provider','attribution','cycle','fields')},
                         {'model':'ECMWF WAM 9 km','provider':'Open-Meteo','attribution':'Weather data by Open-Meteo.com (CC BY 4.0); ECMWF WAM',
                          'cycle':'2026-09-30T12:00:00Z','fields':fe.FIELDS})
        self.assertTrue(doc['source'].startswith(fe.SINGLE_RUN_URL+'?'));self.assertIn('run=2026-09-30T12:00',doc['source'])
        self.assertEqual([s['id'] for s in doc['spots']],[s['id'] for s in load_spots(validate=False)])
        self.assertEqual([b['id'] for b in doc['buoys']],list(VERIFY_BUOYS));self.assertTrue(set(BUOY_POSITIONS)<=set(VERIFY_BUOYS))
        b=doc['buoys'][0];self.assertEqual(b['position'],{'lat':43.525,'lon':-70.14});self.assertEqual(set(b['cell']),{'lat','lon','snap_km'})
        s0=doc['spots'][0];self.assertEqual(set(s0),{'id','name','offshore_sample_point','cell','series'})
        self.assertEqual(set(s0['series'][0]),{'hour','valid_time','hs','tp','tm','dp'});self.assertEqual(s0['series'][-1]['hour'],fe.MAX_LEAD)
    def test_falls_back_to_marine_when_the_run_is_not_in_single_runs(self):
        s=Session(single=UNAVAILABLE,marine=answer(start=T0-36*3600,n=240),meta=[meta(RUN),meta(RUN)]);doc=self.fetch(s)
        self.assertEqual([u for u,_ in s.calls],[fe.SINGLE_RUN_URL,fe.META_URL,fe.MARINE_URL,fe.META_URL])
        self.assertTrue(doc['source'].startswith(fe.MARINE_URL+'?'));self.assertEqual(doc['spots'][0]['series'][0]['valid_time'],doc['cycle'])
    def test_fallback_for_an_older_run_fails_and_writes_nothing(self):
        s=Session(single=UNAVAILABLE,marine=answer(),meta=[meta(RUN+timedelta(hours=6))])
        with tempfile.TemporaryDirectory() as tmp,patch.object(fe,'make_session',return_value=s):
            with self.assertRaisesRegex(RuntimeError,'serves'):fe.run_fetch(RUN,Path(tmp)/'ecmwf')
            self.assertFalse((Path(tmp)/'ecmwf').exists())
    def test_cli_refuses_an_off_synoptic_run(self):
        with self.assertRaises(SystemExit),patch('sys.stderr'):fe.main(['--run','2026093003'])

class ServedWithTests(unittest.TestCase):
    """One 12 h rule for every worker, the app's acceptEcmwf: |ECMWF cycle - GFS cycle| <= 12 h, else GFS-Wave alone."""
    def test_boundary_both_ways_and_bad_input(self):
        g='2026-09-30T12:00:00Z';G=datetime(2026,9,30,12,tzinfo=timezone.utc);self.assertEqual(fe.MAX_CYCLE_GAP_H,12)
        for e,ok in (('2026-09-30T12:00:00Z',True),('2026-09-30T00:00:00Z',True),('2026-10-01T00:00:00Z',True),
                     ('2026-09-29T18:00:00Z',False),('2026-10-01T06:00:00Z',False),(None,False),('',False),('garbage',False),
                     ('2026-09-30T00:00:00',False),(G-timedelta(hours=12,minutes=1),False),(G+timedelta(hours=12),True)):
            self.assertEqual(fe.served_with(e,g),ok,e);self.assertEqual(fe.served_with(e,G),ok,e)
        self.assertFalse(fe.served_with(g,None))

class MetaSessionTests(unittest.TestCase):
    """The --watch loop reads meta.json in-process. A 429/503 with Retry-After must fail at once: urllib3 would sleep
    up to 6 h on it and wedge every later publish (review 2026-09-30)."""
    @contextlib.contextmanager
    def serve(self,status):
        # every request is answered `status` + Retry-After: 1 day by a fake pool; no socket, no proxy lookup, no real sleep
        calls,slept=[],[]
        def respond(pool,conn,method,url,**kw):
            calls.append(url)
            return HTTPResponse(body=io.BytesIO(b'busy'),headers={'Retry-After':'86400'},status=status,preload_content=False,request_method=method,request_url=url)
        def no_net(*a,**k):raise AssertionError('network attempted')
        with patch.object(HTTPConnectionPool,'_make_request',respond),patch.object(time,'sleep',side_effect=slept.append),\
             patch('urllib3.util.connection.create_connection',side_effect=no_net),patch('requests.sessions.get_environ_proxies',return_value={}):
            yield calls,slept
    def test_meta_read_fails_at_once_on_retry_after(self):
        for status in (429,503):
            with self.serve(status) as (calls,slept),self.assertRaises(fe.requests.HTTPError):fe.latest_run(fe.meta_session())
            self.assertEqual((len(calls),slept),(1,[]),status)
        self.assertEqual(fe.meta_session().headers['User-Agent'],fe.USER_AGENT)
    def test_harness_catches_a_retrying_session(self):
        # control: the retrying session the watcher used before would have slept for hours under the same harness
        with self.serve(429) as (calls,slept),self.assertRaises(fe.requests.HTTPError):fe.latest_run(fe.make_session(total_retries=1))
        self.assertEqual(len(calls),2);self.assertGreaterEqual(max(slept),3600)
    def test_watcher_ecmwf_update_returns_at_once(self):
        with tempfile.TemporaryDirectory() as tmp,self.serve(503) as (calls,slept):
            cache=Path(tmp)/'cache';run=cache/'runs/2026093012-abcdef01';(run/'ww3').mkdir(parents=True)
            (run/'ww3/index.json').write_text('{"cycle":"2026-09-30T12:00:00Z"}');(cache/'manifest.json').write_text('{"revision":"2026093012-abcdef01"}')
            with patch.object(refresh,'CACHE_DIR',cache),patch.object(refresh,'SCRATCH_DIR',Path(tmp)),patch.object(refresh,'_ecmwf_retry_at',0.0),\
                 patch.object(refresh,'run') as fetch,self.assertLogs('nesurf.refresh','ERROR'):
                self.assertIsNone(refresh.update_ecmwf());self.assertGreater(refresh._ecmwf_retry_at,0)   # failed -> 30 min backoff
            fetch.assert_not_called()
        self.assertEqual((len(calls),slept),(1,[]))

if __name__=='__main__':unittest.main()
