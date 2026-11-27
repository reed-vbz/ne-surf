"""Build NOAA ETOPO1 overview seabed: python -m nesurf.wide_ocean subset.nc.
Subset: https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo360.nc?altitude[(35):1:(50)][(282):1:(305)]
"""
import sys,json,hashlib
from pathlib import Path
import numpy as np
import xarray as xr
from scipy import ndimage
from PIL import Image
from shapely.geometry import shape,box
from shapely.ops import unary_union
from .common import REPO_ROOT
from .depth_contours import isobaths

def build(path):
    ds=xr.open_dataset(path); z=ds.altitude.values.astype(float)
    ys=ds.latitude.values; xs=ds.longitude.values-360
    assert z.shape==(len(ys),len(xs)) and np.all(np.diff(ys)>0) and np.all(np.diff(xs)>0)
    if np.any(z==32767): raise ValueError('Missing bathymetry')
    depth=np.maximum(-z,0); wet=depth>0
    smooth=ndimage.gaussian_filter(depth,.6)
    gy,gx=np.gradient(smooth,1855,1855*np.cos(np.deg2rad(42.5)))
    light=(.46*gx*9-.46*gy*9+.76)/np.sqrt(1+81*(gx*gx+gy*gy))
    relief=np.clip(1+(light-.76)*1.8,.55,1.4)
    levels=[0,20,80,200,500,1000,2500,5000,7000]
    colors=['376d73','2a5c6a','204e62','193e56','163650','132e48','132e40','10263a','0c2033']
    rgb=np.array([[int(c[i:i+2],16) for i in (0,2,4)] for c in colors])
    rgba=np.zeros((*z.shape,4),np.uint8)
    for c in range(3): rgba[...,c]=np.clip(np.interp(depth,levels,rgb[:,c])*relief,0,255)
    rgba[...,3]=255
    out=REPO_ROOT/'public/data/wide-ocean';out.mkdir(exist_ok=True)
    Image.fromarray(rgba[::-1]).save(out/'depth.png',optimize=True)
    land=unary_union([shape(f['geometry']) for f in json.loads((REPO_ROOT/'public/data/terrain/coastal-land.geojson').read_text())['features']])
    contours=isobaths(xs,ys,depth,wet,box(-78,35,-55,50).difference(land),levels=(50,100,200,500,1000,2000,3000,4000,5000),min_length_m=12000)
    (out/'contours.geojson').write_text(json.dumps(contours,separators=(',',':')))
    (out/'source.json').write_text(json.dumps({'source':'NOAA ETOPO1','source_url':'https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo360.graph','input_sha256':hashlib.sha256(Path(path).read_bytes()).hexdigest(),'bounds':[float(xs[0]-1/120),float(ys[0]-1/120),float(xs[-1]+1/120),float(ys[-1]+1/120)],'resolution_deg':1/60,'vertical_units':'metres','display_only':True,'note':'Relief vertically exaggerated; coastal CRM retains higher resolution.'},indent=2))
    print(z.shape,len(contours['features']))
if __name__=='__main__': build(sys.argv[1])
