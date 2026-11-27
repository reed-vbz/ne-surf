"""Isolated SWAN spectral nesting runner. Never publishes into the live forecast cache.

python -m nesurf.swan_pipeline --executable /path/to/swan.exe --library-path /path/to/libs --output /new/run --smoke
A production boundary mesh and validation are required before replacing the app renderer.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import numpy as np


def run_solver(executable:Path,directory:Path,library_path:Path|None=None,timeout=180):
    env=os.environ.copy();env['OMP_NUM_THREADS']='1'
    if library_path:env['DYLD_LIBRARY_PATH']=str(library_path.resolve())
    with (directory/'solver.log').open('w') as log:
        subprocess.run([str(executable.resolve())],cwd=directory,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=timeout,check=True)
    report=(directory/'PRINT').read_bytes().decode('utf-8','replace')
    if (directory/'Errfile').exists() and (directory/'Errfile').read_bytes().strip():raise ValueError('SWAN Errfile: inspect run before use')
    if re.search(r'\*\*\s*(error|severe)',report,re.I):raise ValueError('SWAN input/solver error')
    log=(directory/'solver.log').read_text()
    matches=re.findall(r'accuracy OK in\s*([\d.]+)\s*%.*?\(\s*([\d.]+)\s*% required\)',log)
    if not matches or float(matches[-1][0])<float(matches[-1][1]):raise ValueError('SWAN did not meet its convergence criterion')
    return {'converged_percent':float(matches[-1][0]),'required_percent':float(matches[-1][1])}


def verify_boundary_locations(locations,bounds,tolerance=.001,max_gap=.25):
    """Reject interior buoy points masquerading as a complete rectangular nest boundary.
    Complete perimeter required; land exceptions need a separate explicit mask contract.
    """
    w,s,e,n=bounds
    if not w<e or not s<n:raise ValueError('Invalid bounds')
    sides=[[],[],[],[]]
    for x,y in locations:
        if not w-tolerance<=x<=e+tolerance or not s-tolerance<=y<=n+tolerance:raise ValueError('Boundary point outside domain')
        assigned=False
        for idx,distance,value in [(0,abs(y-s),x),(1,abs(x-e),y),(2,abs(y-n),x),(3,abs(x-w),y)]:
            if distance<=tolerance:sides[idx].append(value);assigned=True
        if not assigned:raise ValueError('Interior station is not an open-boundary spectrum')
    for i,points in enumerate(sides):
        lo,hi=(w,e) if i%2==0 else (s,n)
        a=np.sort(points)
        if len(a)<2 or a[0]>lo+tolerance or a[-1]<hi-tolerance or np.diff(a).max()>max_gap:
            raise ValueError('Incomplete spectral boundary coverage')


def smoke(executable,output,library_path):
    output.mkdir(parents=True,exist_ok=False)
    parent=output/'parent';child=output/'child';parent.mkdir();child.mkdir()
    # Controlled, synthetic constant-depth nested case. Not a New England forecast.
    base="""SET NAUTICAL
CGRID {x} {y} 0 {width} {height} 20 20 CIRCLE 36 .05 .5 24
INPGRID BOTTOM {x} {y} 0 1 1 {width} {height}
READINP BOTTOM 1 'bottom.txt' 1 0 FREE
{boundary}
OFF QUAD
OFF WCAP
OFF BREAKING
TABLE 'COMPGRID' NOHEAD 'grid.tbl' XP YP DEP HS DIR RTP
{nest}
COMPUTE
STOP
"""
    (parent/'bottom.txt').write_text('30 30\n30 30\n');(child/'bottom.txt').write_text('30 30\n30 30\n')
    (parent/'INPUT').write_text("PROJECT 'NE nesting test' '01'\n"+base.format(x=0,y=0,width=20000,height=20000,boundary="BOUND SHAPE JONSWAP 3.3 PEAK DSPR DEGREES\nBOUND SIDE E CONSTANT PAR 2 10 90 15\nBOUND SIDE N CONSTANT PAR 2 10 90 15\nBOUND SIDE S CONSTANT PAR 2 10 90 15",nest="NGRID 'coast' 5000 5000 0 10000 10000 20 20\nNESTOUT 'coast' 'coast.spec'"))
    p=run_solver(executable,parent,library_path)
    shutil.copyfile(parent/'coast.spec',child/'boundary.spec')
    (child/'INPUT').write_text("PROJECT 'NE nested test' '02'\n"+base.format(x=5000,y=5000,width=10000,height=10000,boundary="BOUNDNEST1 NEST 'boundary.spec' CLOSED",nest=''))
    c=run_solver(executable,child,library_path)
    coarse=np.loadtxt(parent/'grid.tbl');fine=np.loadtxt(child/'grid.tbl')
    # Compare shared interior nodes: nesting should preserve this uniform wave field.
    lookup={(round(row[0]),round(row[1])):row for row in coarse}
    delta=[];angles=[]
    for row in fine:
        if not 6000<=row[0]<=14000 or not 6000<=row[1]<=14000:continue
        key=(round(row[0]),round(row[1]))
        if key in lookup:
            ref=lookup[key];delta.append(abs(row[3]-ref[3]));angles.append(abs((row[4]-ref[4]+180)%360-180))
    if not delta or max(delta)>.05 or max(angles)>1:raise ValueError('Nested transfer failed Hs/direction acceptance')
    report={'kind':'synthetic nested spectral acceptance','production_ready':False,'parent':p,'child':c,'max_hs_difference_m':max(delta),'max_direction_difference_deg':max(angles),'shared_points':len(delta),'executable_sha256':hashlib.sha256(executable.read_bytes()).hexdigest()}
    (output/'acceptance.json').write_text(json.dumps(report,indent=2))
    return report


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--executable',type=Path,required=True);p.add_argument('--library-path',type=Path);p.add_argument('--output',type=Path,required=True);p.add_argument('--smoke',action='store_true',required=True)
    a=p.parse_args();print(json.dumps(smoke(a.executable,a.output,a.library_path),indent=2))
if __name__=='__main__':main()
