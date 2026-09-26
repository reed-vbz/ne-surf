"""Continuous overview wavefronts using the existing metric eikonal solver.
NOAA primary-partition variance and directional/period moments select a representative
incoming train. Hs remains spatially sampled from NOAA (no extra offshore shoaling).
This is not a spectral propagation model or buoy-validated reconstruction.
Run: python -m nesurf.wide_wavefield /path/to/etopo-subset.nc
"""
import sys,json,gzip,hashlib,math
from pathlib import Path
import numpy as np
import xarray as xr
from scipy import ndimage
from PIL import Image
from .common import REPO_ROOT
from .wavefield import travel_time,metric_spacing,sdf_metres,encode_geometry

SCALE=16.0
HMAX=20.0

def solve(step):
    index,depth,water,sdf,coords,out,spacing=_GEOM
    blob=(REPO_ROOT/'public/cache/ocean'/step['file']).read_bytes()
    if hashlib.sha256(blob).hexdigest()!=step['sha256']: raise ValueError('Forecast checksum mismatch')
    raw=gzip.decompress(blob)
    fields=np.frombuffer(raw,dtype='<u2',offset=32).reshape(len(index['fields']),*index['shape'])
    def sample(name):
        a=fields[index['fields'].index(name)];wet=a!=65535
        weights=ndimage.map_coordinates(wet.astype(float),coords,order=1)
        v=ndimage.map_coordinates(np.where(wet,a/100,0),coords,order=1)/np.maximum(weights,1e-6)
        return np.where(weights>.99,v,np.nan)
    h=sample('swell1_hs');tp=sample('swell1_tp')
    direction=fields[index['fields'].index('swell1_dp')]; good=direction!=65535
    east=ndimage.map_coordinates(np.where(good,np.sin(np.deg2rad(direction/100)),0),coords,order=1)
    north=ndimage.map_coordinates(np.where(good,np.cos(np.deg2rad(direction/100)),0),coords,order=1)
    valid=water&np.isfinite(h)&np.isfinite(tp)&(tp>0)
    energy=np.where(valid,h*h,0);total=energy.sum()
    if total<=0: raise ValueError('No swell energy')
    period=float(np.sum(np.where(valid,tp,0)*energy)/total)
    dp=math.degrees(math.atan2(np.sum(east*energy),np.sum(north*energy)))%360
    t=travel_time(depth,water,period,dp,spacing)
    wet=valid&np.isfinite(t)
    if np.nanmax(t)>65535*SCALE: raise ValueError('Travel time exceeds encoding')
    q=np.where(wet,np.clip(np.round(np.nan_to_num(t)/SCALE),1,65535),0).astype(np.uint32)
    rgba=np.zeros((*depth.shape,4),np.uint8);rgba[...,0]=q>>8;rgba[...,1]=q&255
    rgba[...,2]=np.where(wet,np.clip(np.nan_to_num(h)/HMAX*255,0,255),0);rgba[...,3]=255
    name=f"f{step['hour']:03d}.png";Image.fromarray(rgba[::-1]).save(out/name,optimize=True)
    print(name,round(period,1),round(dp),flush=True)
    return {'hour':step['hour'],'valid_time':step['valid_time'],'file':name,'hs0_m':float(np.sqrt(total/valid.sum())), 'tp_s':period,'dir_from_deg':dp,'omega':2*math.pi/period,'t_max_s':float(np.nanmax(t))}

def init(*args):
    global _GEOM
    _GEOM=args

def main(path):
    ds=xr.open_dataset(path);depth=np.maximum(-ds.altitude.values[::4,::4].astype(float),0);water=depth>0
    ys=ds.latitude.values[::4];xs=ds.longitude.values[::4]-360;res=float(ys[1]-ys[0])
    spacing=metric_spacing(res,float(ys.mean()));sdf=sdf_metres(water,spacing)
    index=json.loads((REPO_ROOT/'public/cache/ocean/index.json').read_text())
    yy,xx=np.meshgrid((ys-index['lat0'])/index['resolution'],(xs-index['lon0'])/index['resolution'],indexing='ij')
    coords=np.array([yy,xx]);root=REPO_ROOT/'public/cache/wide-wavefield'
    key=''.join(c for c in index['cycle'] if c.isdigit())[:10]
    out=root/key;out.mkdir(parents=True,exist_ok=True)
    Image.fromarray(encode_geometry(sdf,depth)[::-1]).save(out/'geometry.png')
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor(max_workers=2,initializer=init,initargs=(index,depth,water,sdf,coords,out,spacing)) as pool:
        steps=list(pool.map(solve,index['steps']))
    (root/'index.pending.json').write_text(json.dumps({'cycle':index['cycle'],'source':'NOAA GFS-Wave primary swell; ETOPO1; same metric eikonal solver as coast; spatial NOAA Hs, representative energy-weighted period and incoming direction; no buoy correction','bounds':[float(xs[0]-res/2),float(ys[0]-res/2),float(xs[-1]+res/2),float(ys[-1]+res/2)],'shape':list(depth.shape),'res_deg':res,'encoding':{'t_scale_s':SCALE,'h_max_m':HMAX,'geometry':{'file':'geometry.png','sdf_offset_m':8192,'depth_scale_m':2}},'steps':steps},indent=2))
    (root/'index.pending.json').replace(root/'index.json')
if __name__=='__main__':main(sys.argv[1])
