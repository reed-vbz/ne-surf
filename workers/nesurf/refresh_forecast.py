"""Local forecast publisher. Builds a complete run off-screen, then swaps one manifest.
Run with --watch for ten-minute source checks while this computer is awake/online.
"""
import argparse,fcntl,json,logging,os,shutil,subprocess,sys,tempfile,time,uuid
from datetime import datetime,timezone
from pathlib import Path
from PIL import Image
from .common import CACHE_DIR,REPO_ROOT,SCRATCH_DIR,make_session,write_json
from .fetch_ocean import latest_cycle
LOG=logging.getLogger('nesurf.refresh')
MODEL_DIRS=('ww3','wavefield','swell-chart','hrrr')

def read(path):return json.loads(path.read_text())
def utc():return datetime.now(timezone.utc).isoformat()
def validate_models(root):
    ww=read(root/'ww3/index.json'); wf=read(root/'wavefield/index.json'); chart=read(root/'swell-chart/index.json')
    assert ww['cycle']==wf['cycle']==chart['cycle']==read(root/'ww3/spots.json')['cycle'],'Mixed model cycles'
    assert {s['valid_time'] for s in ww['steps']}=={s['valid_time'] for s in wf['steps']},'Incomplete coastal field'
    assert chart['steps'] and ww['steps'],'No forecast steps'
    assert {s['valid_time'] for s in chart['steps']}=={s['valid_time'] for s in ww['steps']},'Offshore forecast hours do not match regional hours'
    for step in ww['steps']:
        value=read(root/'ww3'/step['file']);assert value['valid_time']==step['valid_time']
    for step in wf['steps']:
        with Image.open(root/'wavefield'/step['file']) as im:assert im.size==tuple(wf['shape'][::-1])
    for step in chart['steps']:
        path=root/'swell-chart'/step['file'];data=read(path)
        assert len(data['cells'])==data['shape'][0]*data['shape'][1]
        assert path.with_suffix('.png').is_file()
    assert (root/'wavefield/geometry.png').is_file()
    return ww['cycle']

def current_root():
    try:
        revision=read(CACHE_DIR/'manifest.json')['revision']
        if len(revision)==19 and revision[:10].isdigit() and all(c in '0123456789abcdef' for c in revision[11:]):
            return CACHE_DIR/'runs'/revision
    except (OSError,KeyError,ValueError):pass
    return CACHE_DIR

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

def run(module,root,*args):
    env=dict(os.environ,NESURF_CACHE_DIR=str(root))
    subprocess.run([sys.executable,'-m',f'nesurf.{module}',*args],env=env,cwd=REPO_ROOT/'workers',check=True,timeout=2400)

def refresh():
    # Observations are independent of model cycles and are atomically replaced by their worker.
    run('fetch_ndbc',CACHE_DIR)
    current=current_root()
    cycle=latest_cycle(make_session(),168);key=cycle.strftime('%Y%m%d%H');iso=cycle.strftime('%Y-%m-%dT%H:00:00Z')
    if current==CACHE_DIR:
        try:current=publish(CACHE_DIR)
        except (OSError,ValueError,AssertionError):LOG.info('No complete bootstrap; fetching models')
    try:up_to_date=validate_models(current)==iso
    except (OSError,ValueError,AssertionError):up_to_date=False
    if not up_to_date:
        # Temporary raw downloads never become the served forecast. Failure preserves the current manifest.
        with tempfile.TemporaryDirectory(prefix='forecast-',dir=SCRATCH_DIR) as temp:
            stage=Path(temp)
            # Reuse the complete coastal solution for an unchanged NOAA cycle.
            try:
                if read(current/'ww3/index.json')['cycle']==iso:
                    for name in ('ww3','wavefield'):shutil.copytree(current/name,stage/name)
            except (OSError,ValueError,KeyError):pass
            run('fetch_ocean',stage,'--cycle',key)
            run('fetch_ww3',stage,'--source','aws','--cycle',key)
            run('swell_chart',stage)
            run('wavefield',stage,'--if-needed')
            try:run('fetch_hrrr',stage,'--res','0.05')
            except subprocess.SubprocessError:LOG.exception('HRRR unavailable; wave forecast retains its NOAA wind fallback')
            current=publish(stage)
    try:
        tide_age=time.time()-datetime.fromisoformat(read(CACHE_DIR/'tides/index.json')['generated_at'].replace('Z','+00:00')).timestamp()
    except (OSError,ValueError,KeyError):tide_age=float('inf')
    if tide_age>86400:run('fetch_tides',CACHE_DIR)
    LOG.info('Source check complete; active run %s',iso)
    return iso

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--watch',action='store_true');args=ap.parse_args()
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(message)s')
    SCRATCH_DIR.mkdir(parents=True,exist_ok=True);CACHE_DIR.mkdir(parents=True,exist_ok=True)
    with (SCRATCH_DIR/'forecast-refresh.lock').open('w') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:LOG.info('Another refresh worker is active');return
        last_success=None
        while True:
            checked=utc()
            write_json(CACHE_DIR/'refresh-status.json',{'state':'checking','checked_at':checked,'last_success':last_success,'pid':os.getpid()})
            try:
                cycle=refresh();last_success=utc()
                write_json(CACHE_DIR/'refresh-status.json',{'state':'current','checked_at':checked,'last_success':last_success,'cycle':cycle,'pid':os.getpid()})
            except Exception as error:
                LOG.exception('Refresh failed; keeping the last complete model run')
                write_json(CACHE_DIR/'refresh-status.json',{'state':'error','checked_at':checked,'last_success':last_success,'error':str(error),'pid':os.getpid()})
                if not args.watch:raise
            if not args.watch:break
            time.sleep(600)
if __name__=='__main__':main()
