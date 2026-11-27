"""Run a local SWAN parent/coastal snapshot with native NOAA NW-GYX boundary spectra.
No reconstructed spectra. Experimental stationary forecast, not field-validated.
"""
from pathlib import Path
from datetime import datetime
import argparse,hashlib,json,shutil
import numpy as np
from scipy.interpolate import RegularGridInterpolator
from .common import REPO_ROOT
from .directional_spectra import read_ww3,write_swan
from .swan_grid import Grid,write_bottom,export_grid
from .swan_pipeline import run_solver

PARENT=Grid(-70.9,42.4,-67.85,44.4,.05)
CHILD=Grid(-70.85,42.75,-70.4,43.5,.005)

def wind_file(root,g,index,fields):
    lat,lon=np.asarray(index['lat']),np.asarray(index['lon'])
    def complete(name):
        raw=np.asarray([np.nan if v is None else float(v) for v in fields[name]],float).reshape(index['shape'])
        valid=np.isfinite(raw)
        if not valid.any(): raise ValueError(f'No usable {name} forcing')
        # WW3 leaves land cells undefined. SWAN ignores wind over dry cells, so
        # fill those holes with nearest wet forecast values before spatial
        # interpolation; never turn an unavailable ocean cell into calm wind.
        from scipy import ndimage
        _,nearest=ndimage.distance_transform_edt(~valid,return_distances=True,return_indices=True)
        return raw[tuple(nearest)]
    sp=complete('wind_speed');dr=np.deg2rad(complete('wind_dir'))
    yy,xx=np.meshgrid(g.ys,g.xs,indexing='ij');points=np.stack([yy,xx],axis=-1)
    u=RegularGridInterpolator((lat,lon),-sp*np.sin(dr),bounds_error=True)(points)
    v=RegularGridInterpolator((lat,lon),-sp*np.cos(dr),bounds_error=True)(points)
    with (root/'wind.txt').open('w') as f:np.savetxt(f,u,fmt='%.4f');np.savetxt(f,v,fmt='%.4f')

def model_input(g,boundary,nest=''):
    return f"""PROJECT 'NE' '01'
COORDINATES SPHERICAL
SET NAUTICAL
CGRID {g.command()} CIRCLE 36 .035 .964 49
INPGRID BOTTOM {g.west} {g.south} 0 {g.nx} {g.ny} {g.resolution} {g.resolution} EXCEPTION -999
READINP BOTTOM 1 'bottom.txt' 3 0 FREE
INPGRID WIND {g.west} {g.south} 0 {g.nx} {g.ny} {g.resolution} {g.resolution}
READINP WIND 1 'wind.txt' 3 0 FREE
{boundary}
GEN3 WESTH
FRICTION JONSWAP CONSTANT .038
BREAKING CONSTANT 1 .73
TABLE 'COMPGRID' NOHEAD 'grid.tbl' XP YP DEP HS DIR RTP DSPR
{nest}
COMPUTE
STOP
"""

def boundaries(spectra,depth,files=('boundary-south.spec','boundary-east.spec')):
    south=sorted([s for s in spectra if abs(s.lat-PARENT.south)<1e-5],key=lambda s:s.lon)
    east=sorted([s for s in spectra if abs(s.lon-PARENT.east)<1e-5],key=lambda s:s.lat)
    if len(south)!=8 or len(east)!=5:raise ValueError('Incomplete native GYX boundary set')
    if abs(south[-1].lon-PARENT.east)>1e-5 or abs(east[-1].lat-PARENT.north)>1e-5:raise ValueError('Missing open-boundary endpoints')
    if max(np.diff([s.lon for s in south]))>.501 or max(np.diff([s.lat for s in east]))>.501:raise ValueError('Missing native boundary station')
    # Keep actual source locations. SWAN interpolates full spectra along those edges.
    commands=[]
    for side_index,samples in enumerate((south,east)):
        first,last=samples[0],samples[-1]
        commands.append(f"BOUND SEGMENT XY {first.lon} {first.lat} {last.lon} {last.lat} VARIABLE FILE &")
        for i,s in enumerate(samples):
            distance=abs(s.lon-first.lon)+abs(s.lat-first.lat)
            seq=i+1
            commands.append(f" {distance:.8f} 'boundary-{side_index}-{i}.spec' 1"+(' &' if i+1<len(samples) else ''))
    # Report unforced wet outer edges explicitly. They receive no invented incoming spectrum.
    uncovered=int((depth[-1,:-1]>0).sum()+(depth[1:-1,0]>0).sum()+(depth[0,PARENT.xs<south[0].lon]>0).sum())
    return '\n'.join(commands),uncovered

def run(base,source,output,exe,libs,hour):
    index=json.loads((base/'ww3/index.json').read_text()); step=next(s for s in index['steps'] if s['hour']==hour)
    target=datetime.fromisoformat(step['valid_time'].replace('Z','+00:00')); spectra=[]
    sources=json.loads((source/'provenance.json').read_text())
    for item in sources:
        p=source/item['file']
        if hashlib.sha256(p.read_bytes()).hexdigest()!=item['sha256']:raise ValueError('Spectrum checksum mismatch')
        frames=read_ww3(p);first=next(frames)
        if first.time!=datetime.fromisoformat(index['cycle'].replace('Z','+00:00')):raise ValueError('Boundary run differs from regional wind run')
        selected=first if first.time==target else next((s for s in frames if s.time==target),None)
        if selected is None:raise ValueError('Boundary valid hour missing')
        spectra.append(selected)
    output.mkdir(parents=True,exist_ok=False);parent=output/'parent';child=output/'child';parent.mkdir();child.mkdir()
    fields=json.loads((base/'ww3'/step['file']).read_text())['fields']
    h=write_bottom(parent,PARENT)
    south=sorted([s for s in spectra if abs(s.lat-PARENT.south)<1e-5],key=lambda s:s.lon)
    east=sorted([s for s in spectra if abs(s.lon-PARENT.east)<1e-5],key=lambda s:s.lat)
    for side_index,samples in enumerate((south,east)):
        for i,s in enumerate(samples): write_swan(parent/f'boundary-{side_index}-{i}.spec',[s])
    boundary,uncovered=boundaries(spectra,h);wind_file(parent,PARENT,index,fields)
    (parent/'INPUT').write_text(model_input(PARENT,boundary,f"NGRID 'coast' {CHILD.command()}\nNESTOUT 'coast' 'coast.spec'"))
    print('Running regional SWAN with full native boundary spectra; unforced wet edge nodes:',uncovered,flush=True)
    parent_status=run_solver(exe,parent,libs,timeout=1800)
    write_bottom(child,CHILD,detail=True);wind_file(child,CHILD,index,fields);shutil.copyfile(parent/'coast.spec',child/'boundary.spec')
    (child/'INPUT').write_text(model_input(CHILD,"BOUNDNEST1 NEST 'boundary.spec' CLOSED"))
    print('Running coastal nested SWAN',flush=True)
    child_status=run_solver(exe,child,libs,timeout=1800)
    metadata={'cycle':index['cycle'],'valid_time':step['valid_time'],'hour':hour,'source':'NOAA native NW-GYX directional spectra → SWAN parent → SWAN coastal nest','boundary_type':'full directional spectra, no reconstruction','validated':False,'stationary':True,'unforced_wet_parent_edge_nodes':uncovered,'limitations':['Stationary snapshot; storm travel history not simulated','No tide/current forcing in this local run','Native parent open-boundary spectrum spacing up to 0.5 degrees','Unforced wet north/west edge nodes assume no incoming energy','Not validated against held-out observations'],'parent':export_grid(parent/'grid.tbl',PARENT),'coastal':export_grid(child/'grid.tbl',CHILD),'convergence':{'parent':parent_status,'coastal':child_status},'sources':sources}
    (output/'model.json').write_text(json.dumps(metadata,separators=(',',':')))
    print('Native model result:',output/'model.json',flush=True)
    return metadata

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('base','source','output','executable','library-path'):p.add_argument('--'+name,type=Path,required=True)
    p.add_argument('--hour',type=int,default=9);a=p.parse_args();run(a.base,a.source,a.output,a.executable,a.library_path,a.hour)
if __name__=='__main__':main()
