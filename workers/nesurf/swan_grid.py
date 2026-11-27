"""Prepare georeferenced SWAN grids and export native solver output, without fitting phase."""
from dataclasses import dataclass
from pathlib import Path
import base64,json
import numpy as np
import xarray as xr
from scipy.ndimage import map_coordinates
from .common import REPO_ROOT

@dataclass(frozen=True)
class Grid:
    west:float
    south:float
    east:float
    north:float
    resolution:float
    @property
    def xs(self):return np.linspace(self.west,self.east,round((self.east-self.west)/self.resolution)+1)
    @property
    def ys(self):return np.linspace(self.south,self.north,round((self.north-self.south)/self.resolution)+1)
    @property
    def nx(self):return len(self.xs)-1
    @property
    def ny(self):return len(self.ys)-1
    def command(self):return f'{self.west} {self.south} 0 {self.east-self.west:.8f} {self.north-self.south:.8f} {self.nx} {self.ny}'

def bottom(grid:Grid,detail=False):
    with xr.open_dataset(REPO_ROOT/'data/wide-etopo.nc') as ds:
        h=-ds.altitude.interp(longitude=grid.xs+360,latitude=grid.ys).values
    if not np.isfinite(h).all():raise ValueError('Bathymetry does not cover grid')
    if detail:
        j=json.loads((REPO_ROOT/'public/data/nh/depth.json').read_text())
        a=np.frombuffer(base64.b64decode(j['data_b64']),dtype='<u2').reshape(j['nlat'],j['nlon']).astype(float)/10
        iy=(grid.ys-j['lat0'])/j['res'];ix=(grid.xs-j['lon0'])/j['res']
        yy,xx=np.meshgrid(iy,ix,indexing='ij');inside=(yy>=0)&(xx>=0)&(yy<=a.shape[0]-1)&(xx<=a.shape[1]-1)
        sampled=map_coordinates(a,[yy,xx],order=1,mode='nearest')
        wet=map_coordinates((a>0).astype(float),[yy,xx],order=0,mode='nearest')>.5
        h[inside]=np.where(wet,sampled,0)[inside]
    return np.where(h>0,h,-999)

def write_bottom(directory:Path,g:Grid,detail=False):
    depth=bottom(g,detail);np.savetxt(directory/'bottom.txt',depth,fmt='%.3f')
    return depth

def export_grid(table:Path,g:Grid):
    """Expected TABLE: XP YP DEP HS DIR RTP DSPR. DIR is nautical FROM.
    Preserve native values and verify coordinates instead of relying on output order.
    """
    rows=np.loadtxt(table,comments='%');cells=[None]*((g.nx+1)*(g.ny+1));seen=set()
    if rows.ndim!=2 or rows.shape[1]!=7 or len(rows)!=len(cells):raise ValueError('Wrong SWAN output shape')
    for row,(lon,lat,depth,hs,direction,tp,spread) in enumerate(rows):
        # SWAN's default TABLE formatter rounds coordinates. On the .005° child
        # grid adjacent longitudes can print identically; verify documented
        # COMPGRID row-major order and allow half-cell formatting error.
        i=row%(g.nx+1);j=row//(g.nx+1)
        if abs(g.xs[i]-lon)>1.1*g.resolution or abs(g.ys[j]-lat)>1.1*g.resolution:raise ValueError('Misregistered model coordinates')
        k=j*(g.nx+1)+i
        if k in seen:raise ValueError('Duplicate model node')
        seen.add(k)
        if depth<=0:continue
        if not np.isfinite([hs,tp,direction,spread]).all() or hs<0 or hs>40 or tp<=0 or tp>50 or not 0<=direction<=360:
            raise ValueError('Invalid wet SWAN model output')
        cells[k]=[round(float(hs),5),round(float(tp),4),round(float(direction%360),3),round(float(depth),3)]
    if not any(cells):raise ValueError('No wet model results')
    return {'shape':[g.ny+1,g.nx+1],'lon0':g.west,'lat0':g.south,'resolution':g.resolution,'cells':cells,'direction_convention':'FROM true north','source':'SWAN native output','wave_measure':'total significant wave height, peak period, mean direction'}
