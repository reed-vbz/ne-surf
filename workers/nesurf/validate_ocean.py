"""Verify the immutable global forecast publication before serving its index."""
import gzip
import hashlib
import json
import struct
from datetime import datetime, timedelta
from pathlib import Path
from .common import CACHE_DIR
from .fetch_ocean import FIELDS, MAGIC

def validate(root: Path = CACHE_DIR / 'ocean'):
    index=json.loads((root/'index.json').read_text())
    assert index['shape']==[721,1440] and index['fields']==FIELDS and index['scales']==[100]*len(FIELDS)
    assert index['lat0']==-90 and index['lon0']==-180 and index['resolution']==.25 and index['missing']==65535
    cycle=datetime.fromisoformat(index['cycle'].replace('Z','+00:00'))
    hours=[s['hour'] for s in index['steps']]
    assert hours==sorted(set(hours)) and hours
    total=0
    for s in index['steps']:
        path=Path(s['file'])
        assert not path.is_absolute() and '..' not in path.parts
        assert path.parts[0]==cycle.strftime('%Y%m%d%H')
        valid=datetime.fromisoformat(s['valid_time'].replace('Z','+00:00'))
        assert valid==cycle+timedelta(hours=s['hour'])
        packed=(root/path).read_bytes()
        assert len(packed)==s['bytes'] and hashlib.sha256(packed).hexdigest()==s['sha256']
        raw=gzip.decompress(packed)
        assert len(raw)==32+2*721*1440*len(FIELDS)
        assert struct.unpack('<8I',raw[:32])==(MAGIC,1,721,1440,int(cycle.timestamp()),int(valid.timestamp()),s['hour'],len(FIELDS))
        total+=len(packed)
    result={'cycle':index['cycle'],'frames':len(hours),'shape':index['shape'],'fields':len(FIELDS),'bytes':total,'checks':'SHA-256, byte length, grid, cycle, valid time, frame identity'}
    print(json.dumps(result))
    return result

if __name__=='__main__':validate()
