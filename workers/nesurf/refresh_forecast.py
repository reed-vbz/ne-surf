"""Local forecast publisher. Builds a complete run off-screen, then swaps one manifest.
Run with --watch for ten-minute source checks while this computer is awake/online; --force rebuilds an unchanged cycle.
"""
import argparse,ctypes,fcntl,json,logging,os,re,shutil,subprocess,sys,tempfile,time,uuid
from datetime import datetime,timezone
from pathlib import Path
from PIL import Image
from .common import CACHE_DIR,REPO_ROOT,SCRATCH_DIR,load_spots,make_session,three_hourly,write_json
from .fetch_ecmwf import MAX_CYCLE_GAP_H,MIN_LEAD as ECMWF_MIN_LEAD,latest_run as latest_ecmwf_run,meta_session,served_with
from .fetch_hrrr import WIND_COMPONENTS,find_latest_complete_cycle as latest_hrrr_cycle
from .fetch_ocean import FRAMES,latest_cycle
try:from .common import ARCHIVE_DIR
except ImportError:ARCHIVE_DIR=Path(os.environ.get('NESURF_ARCHIVE_DIR',str(REPO_ROOT/'workers'/'.verification')))
LOG=logging.getLogger('nesurf.refresh')
MODEL_DIRS=('ww3','wavefield','swell-chart','hrrr','ecmwf','wide-wavefield')   # the global ocean frames (~750 MB) stay at the cache root, swapped in after publish
# An f168 horizon from the cycle leaves the last hours of a seven-day
# window empty by publication. Include the full accepted 18 h of run age.
# NOAA publishes hourly to f120, then every 3 h. Keep both products aligned.
WAVE_END=7*24+18
WW3_HOURS=f'0:120:1,123:{WAVE_END}:3'
HRRR_ARGS=('--res','0.05')   # hours default to 0:48:1, so only the 00/06/12/18z cycles that run to f48 qualify
HRRR_LAST_HOUR=48
KEEP_RUNS=3
ECMWF_TIMEOUT=600   # one Open-Meteo request (two more meta.json reads on the fallback path)
ECMWF_RETRY_S=1800  # after a failed ECMWF update, leave Open-Meteo alone for 30 min (the loop checks every 10)
_ecmwf_retry_at=0.0
REVISION=re.compile(r'\d{10}-[0-9a-f]{8}')   # cycle YYYYMMDDHH + publication id; the app accepts only this shape

def read(path):return json.loads(path.read_text())
def utc():return datetime.now(timezone.utc).isoformat()
def covers_ladder(ww):
    # Regional WW3 may be hourly; the coastal field and offshore chart are built on its 3-hourly ladder. Each must use only
    # regional valid times (nothing the spots cannot be matched to) and must cover every 3-hourly one (no gaps).
    regional={s['valid_time'] for s in ww['steps']}; ladder={s['valid_time'] for s in three_hourly(ww['steps'],ww['cycle'])}
    return lambda product:ladder<={s['valid_time'] for s in product['steps']}<=regional

def validate_coastal(root,ww):
    wf=read(root/'wavefield/index.json')
    assert wf['cycle']==ww['cycle'],'Mixed model cycles'
    assert covers_ladder(ww)(wf),'Incomplete coastal field'
    for step in wf['steps']:
        with Image.open(root/'wavefield'/step['file']) as im:assert im.size==tuple(wf['shape'][::-1])
    assert (root/'wavefield/geometry.png').is_file(),'Incomplete coastal field'

def validate_wave_chart(path,cycle,valid):
    import gzip,struct
    payload=gzip.decompress(path.read_bytes())
    def epoch(time):
        return int(datetime.fromisoformat(time.replace('Z','+00:00')).timestamp())
    if (len(payload)!=16+139*91*4 or
            struct.unpack_from('<4sIIHH',payload)!=(b'NEW1',epoch(cycle),epoch(valid),139,91)):
        raise ValueError(f'Wrong Atlantic wave chart for {valid}')

def validate_models(root):
    ww=read(root/'ww3/index.json'); chart=read(root/'swell-chart/index.json')
    assert ww['cycle']==chart['cycle']==read(root/'ww3/spots.json')['cycle'],'Mixed model cycles'
    assert chart['steps'] and ww['steps'],'No forecast steps'
    assert covers_ladder(ww)(chart),'Offshore forecast hours do not match regional hours'
    for step in ww['steps']:
        value=read(root/'ww3'/step['file']);assert value['valid_time']==step['valid_time']
        if ww.get('regional')=='NEW1':
            validate_wave_chart((root/'ww3'/step['file']).with_suffix('.bin'),ww['cycle'],step['valid_time'])
    for step in chart['steps']:
        path=root/'swell-chart'/step['file'];data=read(path)
        assert len(data['cells'])==data['shape'][0]*data['shape'][1]
        assert path.with_suffix('.png').is_file()
    # The coastal field only backs up the wide crest field, so a run may publish without it; when present it must be whole.
    if (root/'wavefield').is_dir():validate_coastal(root,ww)
    return ww['cycle']

def validate_hrrr(root,cycle):
    index=read(root/'index.json');cells=index['shape'][0]*index['shape'][1]
    assert index['cycle']==read(root/'spots.json')['cycle']==cycle and index['steps'],'Incomplete HRRR run'
    assert index.get('wind_components')==WIND_COMPONENTS,'HRRR u/v not rotated to east/north'
    for step in index['steps']:
        value=read(root/step['file'])
        assert value['valid_time']==step['valid_time'] and all(len(v)==cells for v in value['fields'].values()),'Malformed HRRR step'

def validate_ecmwf(root,cycle=None):
    # Never part of validate_models: a run publishes with or without ECMWF, and spots fall back to GFS-Wave alone.
    doc=read(root/'spots.json')
    assert cycle is None or doc['cycle']==cycle,'ECMWF cycle mismatch'
    assert {s['id'] for s in doc['spots']}=={s['id'] for s in load_spots(validate=False)},'ECMWF spots differ from the catalogue'
    for p in doc['spots']+doc['buoys']:
        t=[r['valid_time'] for r in p['series']]
        assert t and t[0]==doc['cycle'] and p['series'][0]['hour']==0 and t==sorted(set(t)),'Malformed ECMWF series'
        assert p['series'][-1]['hour']>=ECMWF_MIN_LEAD,'ECMWF series too short'
    return doc['cycle']

def current_root():
    try:
        revision=read(CACHE_DIR/'manifest.json')['revision']
        if REVISION.fullmatch(revision):return CACHE_DIR/'runs'/revision
    except (OSError,KeyError,ValueError,TypeError):pass
    return CACHE_DIR

def replace_dir(fresh,target):
    """Put directory `fresh` at `target` and delete the previous contents.
    macOS exchanges the two names in one renamex_np(RENAME_SWAP) and Linux in one renameat2(RENAME_EXCHANGE), so a reader
    never finds `target` missing. Where neither works two renames leave it absent for microseconds, which the app treats as a
    failed read and retries on its next poll."""
    if target.is_dir() and sys.platform in ('darwin','linux'):
        try:
            libc=ctypes.CDLL(None,use_errno=True)
            if sys.platform=='darwin':
                swap=libc.renamex_np;swap.argtypes=[ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint]
                call=lambda:swap(os.fsencode(fresh),os.fsencode(target),0x2)   # RENAME_SWAP from <stdio.h>
            else:
                swap=libc.renameat2;swap.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
                call=lambda:swap(-100,os.fsencode(fresh),-100,os.fsencode(target),0x2)   # AT_FDCWD, RENAME_EXCHANGE (glibc 2.28+)
            swap.restype=ctypes.c_int
            if call()==0:   # `fresh` now holds the old tree
                shutil.rmtree(fresh);return
            LOG.warning('Atomic swap of %s failed (errno %d); replacing with two renames',target,ctypes.get_errno())
        except AttributeError:LOG.warning('No atomic directory swap in this C library; replacing %s with two renames',target)
    old=target.with_name(target.name+'.old');shutil.rmtree(old,ignore_errors=True)
    if target.is_dir():target.rename(old)
    fresh.rename(target);shutil.rmtree(old,ignore_errors=True)

def drop_dir(target):
    # replace_dir's .old step on its own: one rename, so a reader finds `target` whole or absent, never half deleted.
    old=target.with_name(target.name+'.old');shutil.rmtree(old,ignore_errors=True)
    if target.is_dir():target.rename(old);shutil.rmtree(old)

def publish(source):
    cycle=validate_models(source)
    revision=''.join(c for c in cycle if c.isdigit())[:10]+'-'+uuid.uuid4().hex[:8]
    target=CACHE_DIR/'runs'/revision;target.mkdir(parents=True)
    for name in MODEL_DIRS:
        if (source/name).is_dir():shutil.copytree(source/name,target/name)
    validate_models(target)
    write_json(CACHE_DIR/'manifest.json',{'revision':revision,'generated_at':utc(),'cycle':cycle})
    LOG.info('Published complete run %s',revision)
    return target

def run(module,root,*args,timeout=2400):
    env=dict(os.environ,NESURF_CACHE_DIR=str(root))
    subprocess.run([sys.executable,'-m',f'nesurf.{module}',*args],env=env,cwd=REPO_ROOT/'workers',check=True,timeout=timeout)

def refresh_hrrr(current):
    """HRRR is hourly but the wave run turns over every 6 h, and the app drops HRRR older than 8 h. Swap a newer complete
    f48 cycle into the served run folder in place: the revision names the wave run, and the app re-reads hrrr/ every poll."""
    if current==CACHE_DIR:return None   # nothing published yet; the next full build fetches wind with the waves
    try:
        old=read(current/'hrrr/index.json')
        # Wind fetched before the Lambert rotation fix points ~17 deg off; treat it as missing so it is replaced.
        have=old['cycle'] if old.get('wind_components')==WIND_COMPONENTS else None
    except (OSError,ValueError,KeyError):have=None
    cycle=latest_hrrr_cycle(make_session(),HRRR_LAST_HOUR);iso=cycle.strftime('%Y-%m-%dT%H:00:00Z')
    if have and have>=iso:return have   # same-format UTC ISO strings order chronologically
    with tempfile.TemporaryDirectory(prefix='hrrr-',dir=SCRATCH_DIR) as temp:
        stage=Path(temp)
        run('fetch_hrrr',stage,*HRRR_ARGS,'--cycle',cycle.strftime('%Y%m%d%H'))
        validate_hrrr(stage/'hrrr',iso)
        # Complete the sibling copy before the swap; a failure leaves the served wind untouched.
        fresh=current/'hrrr.next';shutil.rmtree(fresh,ignore_errors=True);shutil.copytree(stage/'hrrr',fresh)
        validate_hrrr(fresh,iso);replace_dir(fresh,current/'hrrr')
    LOG.info('Wind updated in place: HRRR %s -> %s in run %s',have,iso,current.name)
    return iso

def refresh_ecmwf(current):
    """ECMWF WAM runs on its own clock (00/12z, settled ~6.5 h after init; GFS-Wave lands ~3 h sooner). Swap a newer
    settled run into the served run folder in place, as HRRR: the revision names the wave run, the app re-reads ecmwf/.
    Only a run the app blends is kept or swapped in (served_with: within MAX_CYCLE_GAP_H of the served GFS-Wave cycle)."""
    if current==CACHE_DIR:return None   # nothing published yet; the first run is built without ECMWF and gets it here next
    # A copy that no longer validates (e.g. a spot was added to the catalogue) counts as missing, so it is refetched.
    try:have=validate_ecmwf(current/'ecmwf')
    except (OSError,ValueError,KeyError,TypeError,AssertionError):have=None
    gfs=read(current/'ww3/index.json')['cycle']
    if have and not served_with(have,gfs):
        # e.g. GFS-Wave stalled while ECMWF moved on: the app shows GFS alone, so the run says so plainly (calibrate, archive)
        drop_dir(current/'ecmwf');LOG.info('ECMWF %s is more than %d h from GFS-Wave %s: removed from run %s',have,MAX_CYCLE_GAP_H,gfs,current.name);have=None
    # meta.json (no API call) with no retries: a Retry-After must never park the watcher (urllib3 would sleep up to 6 h)
    cycle=latest_ecmwf_run(meta_session());iso=cycle.strftime('%Y-%m-%dT%H:00:00Z')
    if have and have>=iso:return have
    if not served_with(iso,gfs):
        LOG.info('ECMWF %s is more than %d h from GFS-Wave %s; run %s keeps %s',iso,MAX_CYCLE_GAP_H,gfs,current.name,have or 'GFS-Wave alone');return have
    with tempfile.TemporaryDirectory(prefix='ecmwf-',dir=SCRATCH_DIR) as temp:
        stage=Path(temp)
        run('fetch_ecmwf',stage,'--run',cycle.strftime('%Y%m%d%H'),timeout=ECMWF_TIMEOUT)
        validate_ecmwf(stage/'ecmwf',iso)
        fresh=current/'ecmwf.next';shutil.rmtree(fresh,ignore_errors=True);shutil.copytree(stage/'ecmwf',fresh)
        validate_ecmwf(fresh,iso);replace_dir(fresh,current/'ecmwf')
    LOG.info('ECMWF updated in place: %s -> %s in run %s',have,iso,current.name)
    return iso

def carry_ecmwf(current,stage):
    # A new wave run starts with the served ECMWF (local copy, no network): it never publishes without one it had, and
    # update_ecmwf() then only reaches Open-Meteo once a newer run has settled. Anything invalid, or more than
    # MAX_CYCLE_GAP_H from the new GFS-Wave cycle (the app would not blend it), is simply left out.
    if not (current/'ecmwf').is_dir():return None
    try:
        shutil.copytree(current/'ecmwf',stage/'ecmwf');have=validate_ecmwf(stage/'ecmwf');gfs=read(stage/'ww3/index.json')['cycle']
        if served_with(have,gfs):return have
        LOG.info('Served ECMWF %s is more than %d h from GFS-Wave %s; the new run publishes without it',have,MAX_CYCLE_GAP_H,gfs)
    except Exception:LOG.exception('Served ECMWF not carried into the new run; publishing without it')
    shutil.rmtree(stage/'ecmwf',ignore_errors=True)

def prune_runs(keep=KEEP_RUNS):
    """Superseded runs (~60 MB each) are never read again once clients follow the manifest. Keep the newest `keep`
    (cycle, then publish time) and always the one the manifest serves."""
    root=CACHE_DIR/'runs'
    if not root.is_dir():return []
    runs=sorted((p for p in root.iterdir() if p.is_dir() and REVISION.fullmatch(p.name)),key=lambda p:(p.name[:10],p.stat().st_mtime),reverse=True)
    active=current_root();removed=[]
    for path in runs[keep:]:
        if path==active:continue
        shutil.rmtree(path);removed.append(path.name)
    if removed:LOG.info('Pruned %d old runs: %s',len(removed),', '.join(removed))
    return removed

def update_wind():
    # Wind has its own hourly clock; a failure keeps the run's previous HRRR (or the NOAA wind fallback). Best effort by
    # design, so nothing here may turn a published run into a failed refresh.
    try:refresh_hrrr(current_root())
    except Exception:LOG.exception('HRRR update failed; run keeps its previous wind')

def update_ecmwf():
    # Best effort like wind: spots fall back to GFS-Wave alone. A failure (e.g. the single-runs API lagging the metadata)
    # waits ECMWF_RETRY_S before the next try, which bounds Open-Meteo calls whatever goes wrong.
    global _ecmwf_retry_at
    if time.time()<_ecmwf_retry_at:return None
    try:return refresh_ecmwf(current_root())
    except Exception:
        _ecmwf_retry_at=time.time()+ECMWF_RETRY_S
        LOG.exception('ECMWF update failed; run keeps its previous ECMWF, next try in %d min',ECMWF_RETRY_S//60)

def archive_served():
    # S0 verification archive, every loop before prune_runs. Imported here so a missing or broken module can never stop
    # the forecast updater.
    try:
        from . import verification
        verification.archive(current_root(),CACHE_DIR/'ndbc/latest.json',ARCHIVE_DIR)
    except Exception:LOG.exception('Verification archive failed; forecast unaffected')

def update_calibration():
    # Buoy taper factors at CACHE_DIR/calibration/latest.json; the app ignores one that is stale or for another cycle.
    try:run('calibrate',CACHE_DIR,timeout=300)
    except Exception:LOG.exception('Calibration failed; the app ignores a stale calibration')

def update_reference():
    # The breaking-wave reference: NWS surf-zone forecasts for every zone we cover, archived per issue, then paired with our
    # daytime-max faces (scripts/calibrate-faces.ts, which also refits data/face-calibration.json once a period bin has
    # enough days). Best effort like the rest; neither step touches the published run.
    try:run('fetch_surfzone',CACHE_DIR,timeout=120)
    except Exception:LOG.exception('Surf-zone reference fetch failed; pairs wait for the next check')
    try:pair_faces()
    except Exception:LOG.exception('Face pairing failed; calibration unchanged')

def pair_faces():
    # TypeScript, because the faces are the app's own scoring (lib/forecast + lib/quality); tsx runs it against the served run.
    # A data host without Node or the app's node_modules skips it (it calibrates data/face-calibration.json, a file of the
    # app's source tree, not of the published data).
    node=shutil.which('node') or ('/usr/local/bin/node' if os.path.exists('/usr/local/bin/node') else None)
    if not node or not (REPO_ROOT/'node_modules/tsx/dist/cli.mjs').exists():return
    subprocess.run([node,str(REPO_ROOT/'node_modules/tsx/dist/cli.mjs'),'scripts/calibrate-faces.ts','--quiet'],cwd=REPO_ROOT,check=True,timeout=300,
                   env={**os.environ,'PATH':'/usr/local/bin:'+os.environ.get('PATH','')})

def best_effort():
    # Each on its own clock with its own failures: none may fail a refresh or hold back a publish.
    update_wind();update_ecmwf();archive_served();update_calibration();update_reference();update_second_opinions()

def update_second_opinions():
    # S5/S6 layers at CACHE_DIR/nwps and CACHE_DIR/gefs, each with its own cycle (NWS offices run 2-4x a day, GEFS 4x).
    # Both workers exit at once when they already hold the newest cycle, so calling them every check is cheap. The app
    # does not read either yet; nothing here may fail a refresh.
    for module,timeout in (('fetch_nwps',600),('fetch_gefs',900)):
        try:run(module,CACHE_DIR,timeout=timeout)
        except Exception:LOG.exception('%s failed; the previous file stays',module)

def refresh(force=False):
    # A failed wave build (NOAA outage, a solver refusing a cycle) is retried every check; without this the served run's
    # wind would age past the app's 8 h HRRR cutoff for as long as the waves keep failing.
    try:iso=refresh_models(force)
    except Exception:
        best_effort();raise
    best_effort()
    prune_runs()
    try:
        tide_age=time.time()-datetime.fromisoformat(read(CACHE_DIR/'tides/index.json')['generated_at'].replace('Z','+00:00')).timestamp()
    except (OSError,ValueError,KeyError):tide_age=float('inf')
    if tide_age>86400:
        # tides are their own product: a failed fetch keeps yesterday's tables and must not mark the forecast check failed
        try:run('fetch_tides',CACHE_DIR)
        except subprocess.SubprocessError:LOG.exception('Tide fetch failed; the previous tide tables stay published')
    LOG.info('Source check complete; active run %s',iso)
    return iso

def refresh_models(force=False):
    # Observations are independent of model cycles and are atomically replaced by their worker; one buoy's error must not
    # hold back a new wave run (it aborted fetch_ndbc and with it the whole refresh), so the previous observations stay.
    try:run('fetch_ndbc',CACHE_DIR)
    except subprocess.SubprocessError:LOG.exception('Buoy observations failed; the previous file stays published')
    current=current_root()
    cycle=latest_cycle(make_session(),WAVE_END);key=cycle.strftime('%Y%m%d%H');iso=cycle.strftime('%Y-%m-%dT%H:00:00Z')
    if current==CACHE_DIR:
        try:current=publish(CACHE_DIR)
        except (OSError,ValueError,AssertionError):LOG.info('No complete bootstrap; fetching models')
    try:up_to_date=validate_models(current)==iso and read(current/'ww3/index.json')['steps'][-1].get('hour',0)>=WAVE_END
    except (OSError,ValueError,AssertionError):up_to_date=False
    if force or not up_to_date:
        # Temporary raw downloads never become the served forecast. Failure preserves the current manifest.
        with tempfile.TemporaryDirectory(prefix='forecast-',dir=SCRATCH_DIR) as temp:
            stage=Path(temp)
            # Reuse the complete coastal solution for an unchanged NOAA cycle.
            try:
                if read(current/'ww3/index.json')['cycle']==iso:
                    for name in ('ww3','wavefield'):shutil.copytree(current/name,stage/name)
            except (OSError,ValueError,KeyError):pass
            run('fetch_ocean',stage,'--cycle',key,'--hours',f'0:{WAVE_END}:3')
            run('fetch_ww3',stage,'--source','aws','--cycle',key,'--hours',WW3_HOURS)
            run('swell_chart',stage)
            run('wide_wavefield',stage,str(REPO_ROOT/'data/wide-etopo.nc'))
            try:run('wavefield',stage,'--if-needed');validate_coastal(stage,read(stage/'ww3/index.json'))
            except (subprocess.SubprocessError,OSError,ValueError,AssertionError):
                # A display-only fallback texture must never hold back the swell forecast (it did for a day: 2026-09-29/30).
                LOG.exception('Coastal wavefield failed; publishing the run without it');shutil.rmtree(stage/'wavefield',ignore_errors=True)
            try:run('fetch_hrrr',stage,*HRRR_ARGS)
            except subprocess.SubprocessError:LOG.exception('HRRR unavailable; wave forecast retains its NOAA wind fallback')
            carry_ecmwf(current,stage)
            publish(stage)
            # The global partition frames are too large to copy per run: swap the staged set into the root atomically. Only the
            # dev-only ?phase=trains view reads them, so a data host sets NESURF_SERVE_OCEAN=0 and skips the 538 MB copy.
            if (stage/'ocean').is_dir() and os.environ.get('NESURF_SERVE_OCEAN','1')!='0':
                fresh=CACHE_DIR/'ocean.next'
                shutil.rmtree(fresh,ignore_errors=True);shutil.copytree(stage/'ocean',fresh)
                replace_dir(fresh,CACHE_DIR/'ocean')
    return iso

def clear_ocean_frames():
    """--force rebuilds from scratch: the ocean frames kept by earlier attempts are dropped once, up front, so the forced
    build's own retries still resume. Skipped while another download holds them (fetch_ocean's cache lock)."""
    FRAMES.mkdir(parents=True,exist_ok=True)
    with (FRAMES/'.lock').open('w') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:LOG.warning('Ocean frames in use by another download; --force keeps them');return
        for d in FRAMES.iterdir():
            if d.is_dir():shutil.rmtree(d,ignore_errors=True)

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--watch',action='store_true')
    ap.add_argument('--force',action='store_true',help='rebuild the model run even when the published one is the latest NOAA cycle (until one rebuild succeeds under --watch)')
    args=ap.parse_args();force=args.force
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(message)s')
    SCRATCH_DIR.mkdir(parents=True,exist_ok=True);CACHE_DIR.mkdir(parents=True,exist_ok=True)
    with (SCRATCH_DIR/'forecast-refresh.lock').open('w') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:LOG.info('Another refresh worker is active');return
        if force:clear_ocean_frames()
        last_success=None
        while True:
            checked=utc()
            write_json(CACHE_DIR/'refresh-status.json',{'state':'checking','checked_at':checked,'last_success':last_success,'pid':os.getpid()})
            try:
                cycle=refresh(force);force=False;last_success=utc()
                write_json(CACHE_DIR/'refresh-status.json',{'state':'current','checked_at':checked,'last_success':last_success,'cycle':cycle,'pid':os.getpid()})
            except Exception as error:
                LOG.exception('Refresh failed; keeping the last complete model run')
                write_json(CACHE_DIR/'refresh-status.json',{'state':'error','checked_at':checked,'last_success':last_success,'error':str(error),'pid':os.getpid()})
                if not args.watch:raise
            if not args.watch:break
            time.sleep(600)
if __name__=='__main__':main()
