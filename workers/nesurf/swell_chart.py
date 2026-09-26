"""Extract native NOAA dominant wave-component cells and ETOPO depths; no invented phase."""
import gzip,hashlib,json
import numpy as np
import xarray as xr
from PIL import Image
from .common import REPO_ROOT

def dominant_component(source):
    """Choose actual component values, never use wind direction as wave direction."""
    valid=np.all(source!=65535,axis=1)&(source[:,1]>0)
    largest=np.argmax(np.where(valid,source[:,0].astype(float),-1),axis=0)
    values=np.take_along_axis(source,largest[None,None,...],axis=0)[0]
    return values,largest,np.any(valid,axis=0)

def main():
    root=REPO_ROOT/'public/cache/ocean'; index=json.loads((root/'index.json').read_text())
    ds=xr.open_dataset(REPO_ROOT/'data/wide-etopo.nc')
    xs=np.arange(-78,-55.001+.25,.25); ys=np.arange(35,50.001,.25)
    depth=np.maximum(0,-ds.altitude.interp(longitude=xs+360,latitude=ys).values)
    xi=np.rint((xs-index['lon0'])/.25).astype(int); yi=np.rint((ys-index['lat0'])/.25).astype(int)
    key=''.join(c for c in index['cycle'] if c.isdigit())[:10]
    out=REPO_ROOT/'public/cache/swell-chart'; target=out/key;target.mkdir(parents=True,exist_ok=True)
    steps=[]
    for step in index['steps']:
        blob=(root/step['file']).read_bytes()
        if hashlib.sha256(blob).hexdigest()!=step['sha256']: raise ValueError('NOAA checksum mismatch')
        raw=np.frombuffer(gzip.decompress(blob),dtype='<u2',offset=32).reshape(len(index['fields']),*index['shape'])
        partitions=['wind','swell1','swell2','swell3']
        source=np.stack([np.stack([raw[index['fields'].index(f'{part}_{v}')][np.ix_(yi,xi)] for v in ('hs','tp','dp')]) for part in partitions])
        values,largest,has_wave=dominant_component(source)
        has_wave=has_wave&(depth>0)&np.isfinite(depth)
        total=raw[index['fields'].index('hs')][np.ix_(yi,xi)]
        cells=[]
        for h,t,d,z,ok in zip(*(v.ravel() for v in values),depth.ravel(),has_wave.ravel()):
            cells.append(None if not ok else [int(h)/100,int(t)/100,int(d)/100,round(float(z),1)])
        payload=json.dumps({'shape':[len(ys),len(xs)],'lon0':float(xs[0]),'lat0':float(ys[0]),'resolution':.25,'cells':cells,'components':np.where(has_wave,largest,-1).ravel().tolist(),'totalHs':[None if h==65535 else int(h)/100 for h in total.ravel()]},separators=(',',':')).encode()
        digest=hashlib.sha256(payload).hexdigest();name=f"f{step['hour']:03d}-{digest[:12]}.json";(target/name).write_bytes(payload)
        # Smooth display of the native Hs field; no new forecast resolution is claimed.
        hs=total.astype(float)/100
        valid=(total!=65535)&(depth>0)&np.isfinite(depth)
        stops=np.array([0,3,6,10,16])/3.28084
        palette=np.array([[66,136,169],[61,205,215],[120,232,239],[168,204,255],[211,174,255]])
        rgba=np.zeros((*hs.shape,4),dtype=np.uint8)
        for channel in range(3):rgba[...,channel]=np.interp(hs,stops,palette[:,channel]).astype(np.uint8)
        rgba[...,3]=np.where(valid,255,0)
        Image.fromarray(rgba[::-1]).resize((len(xs)*4,len(ys)*4),Image.Resampling.BILINEAR).save(target/name.replace('.json','.png'))
        steps.append({'hour':step['hour'],'valid_time':step['valid_time'],'file':f'{key}/{name}'})
    pending=out/'index.pending.json';pending.write_text(json.dumps({'cycle':index['cycle'],'source':index['source'],'generated_at':index['generated_at'],'steps':steps}))
    pending.replace(out/'index.json')
    print('Published',len(steps),'native NOAA swell chart frames:',index['cycle'])
if __name__=='__main__': main()
