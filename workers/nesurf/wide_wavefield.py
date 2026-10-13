"""Continuous overview wavefronts using the existing metric eikonal solver.
NOAA primary-partition variance and directional/period moments select a representative
incoming train. Hs remains spatially sampled from NOAA (no extra offshore shoaling).
This is not a spectral propagation model or buoy-validated reconstruction.
Run: python -m nesurf.wide_wavefield /path/to/etopo-subset.nc
"""
import sys,os,json,gzip,hashlib,math
from pathlib import Path
import numpy as np
import xarray as xr
from scipy import ndimage
from PIL import Image
from .common import REPO_ROOT
CACHE=Path(os.environ.get('NESURF_CACHE_DIR',str(REPO_ROOT/'public/cache')))   # the refresh worker stages runs in a temporary root
from .wavefield import travel_time,metric_spacing,sdf_metres,encode_geometry,exit_with_parent

SCALE=10.0   # seconds per texture unit; 16 s put ±8 s of noise into the coastal anchors, 10 s keeps every frame's t_max under 65535·10 (the B-spline reconstruction smooths the remaining quantisation)
HMAX=20.0
SHORE_FILL_CELLS=4   # ETOPO cells (1/15° each ≈ 6 km): about one NOAA 0.25° cell

def solve(step):
    index,depth,water,sdf,coords,out,spacing=_GEOM
    blob=(CACHE/'ocean'/step['file']).read_bytes()
    if hashlib.sha256(blob).hexdigest()!=step['sha256']: raise ValueError('Forecast checksum mismatch')
    raw=gzip.decompress(blob)
    fields=np.frombuffer(raw,dtype='<u2',offset=32).reshape(len(index['fields']),*index['shape'])
    def sample(name):
        a=fields[index['fields'].index(name)];wet=a!=65535
        weights=ndimage.map_coordinates(wet.astype(float),coords,order=1)
        v=ndimage.map_coordinates(np.where(wet,a/100,0),coords,order=1)/np.maximum(weights,1e-6)
        return np.where(weights>.99,v,np.nan)
    # Dominant component per cell (largest Hs among the three swell partitions and the wind sea), as the offshore chart
    # does: this run has wind sea but no separate swell partition across much of the Gulf of Maine, and a swell1-only
    # field left the whole Gulf dry.
    h=np.full(depth.shape,np.nan);tp=np.full(depth.shape,np.nan);east=np.zeros(depth.shape);north=np.zeros(depth.shape)
    for comp in ('swell1','swell2','swell3','wind'):
        hc=sample(f'{comp}_hs');tc=sample(f'{comp}_tp')
        direction=fields[index['fields'].index(f'{comp}_dp')]; good=direction!=65535
        ec=ndimage.map_coordinates(np.where(good,np.sin(np.deg2rad(direction/100)),0),coords,order=1)
        nc=ndimage.map_coordinates(np.where(good,np.cos(np.deg2rad(direction/100)),0),coords,order=1)
        better=np.isfinite(hc)&np.isfinite(tc)&(tc>0)&(np.nan_to_num(hc,nan=-1)>np.nan_to_num(h,nan=-1))
        h=np.where(better,hc,h);tp=np.where(better,tc,tp);east=np.where(better,ec,east);north=np.where(better,nc,north)
    valid=water&np.isfinite(h)&np.isfinite(tp)&(tp>0)
    energy=np.where(valid,h*h,0);total=energy.sum()
    if total<=0: raise ValueError('No swell energy')
    period=float(np.sum(np.where(valid,tp,0)*energy)/total)
    dp=math.degrees(math.atan2(np.sum(east*energy),np.sum(north*energy)))%360
    t=travel_time(depth,water,period,dp,spacing)
    # NOAA's 0.25° grid has no value in the last cell before every coast. The eikonal is solved on the ETOPO water mask
    # all the way in, so carry the nearest modelled Hs/Tp shoreward over at most SHORE_FILL_CELLS ETOPO cells
    # (≈ one NOAA cell). This extends the last forecast value; it does not add energy the model did not produce.
    dist,near=ndimage.distance_transform_edt(~valid,return_distances=True,return_indices=True)
    fill=water&~valid&(dist<=SHORE_FILL_CELLS)
    h=np.where(fill,h[tuple(near)],h);tp=np.where(fill,tp[tuple(near)],tp)
    wet=(valid|fill)&np.isfinite(t)
    if np.nanmax(t)>65535*SCALE: raise ValueError('Travel time exceeds encoding')
    q=np.where(wet,np.clip(np.round(np.nan_to_num(t)/SCALE),1,65535),0).astype(np.uint32)
    rgba=np.zeros((*depth.shape,4),np.uint8);rgba[...,0]=q>>8;rgba[...,1]=q&255
    rgba[...,2]=np.where(wet,np.clip(np.nan_to_num(h)/HMAX*255,0,255),0);rgba[...,3]=255
    name=f"f{step['hour']:03d}.png";Image.fromarray(rgba[::-1]).save(out/name,optimize=True)
    print(name,round(period,1),round(dp),flush=True)
    return {'hour':step['hour'],'valid_time':step['valid_time'],'file':name,'hs0_m':float(np.sqrt(total/valid.sum())), 'tp_s':period,'dir_from_deg':dp,'omega':2*math.pi/period,'t_max_s':float(np.nanmax(t))}

def init(*args):
    global _GEOM
    exit_with_parent()   # a killed build must not leave this pool's workers behind
    _GEOM=args

def main(path):
    ds=xr.open_dataset(path);depth=np.maximum(-ds.altitude.values[::4,::4].astype(float),0);water=depth>0
    ys=ds.latitude.values[::4];xs=ds.longitude.values[::4]-360;res=float(ys[1]-ys[0])
    spacing=metric_spacing(res,float(ys.mean()));sdf=sdf_metres(water,spacing)
    index=json.loads((CACHE/'ocean/index.json').read_text())
    yy,xx=np.meshgrid((ys-index['lat0'])/index['resolution'],(xs-index['lon0'])/index['resolution'],indexing='ij')
    coords=np.array([yy,xx]);root=CACHE/'wide-wavefield'
    key=''.join(c for c in index['cycle'] if c.isdigit())[:10]
    out=root/key;out.mkdir(parents=True,exist_ok=True)
    Image.fromarray(encode_geometry(sdf,depth)[::-1]).save(out/'geometry.png')
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor(max_workers=2,initializer=init,initargs=(index,depth,water,sdf,coords,out,spacing)) as pool:
        steps=list(pool.map(solve,index['steps']))
    (root/'index.pending.json').write_text(json.dumps({'cycle':index['cycle'],'source':'NOAA GFS-Wave dominant component per cell (swell partitions or wind sea); ETOPO1; same metric eikonal solver as coast; spatial NOAA Hs (nearest value carried ≤ 4 ETOPO cells to the shoreline), representative energy-weighted period and incoming direction; no buoy correction','bounds':[float(xs[0]-res/2),float(ys[0]-res/2),float(xs[-1]+res/2),float(ys[-1]+res/2)],'shape':list(depth.shape),'res_deg':res,'encoding':{'t_scale_s':SCALE,'h_max_m':HMAX,'geometry':{'file':'geometry.png','sdf_offset_m':8192,'depth_scale_m':2}},'steps':steps},indent=2))
    (root/'index.pending.json').replace(root/'index.json')
if __name__=='__main__':main(sys.argv[1])
