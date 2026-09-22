"""Nest existing coastal CRM in the wider regional CRM for offshore propagation.

The outer 0.02° grid is interpolated, not a new bathymetric survey. Preserve the
coastal grid exactly except a 3 km overlap at its seaward edge (>30 m depth).
"""
import base64
import json
import math
import numpy as np
from scipy import ndimage
from PIL import Image
from .common import REPO_ROOT

DOMAIN = json.loads((REPO_ROOT/'data/ocean-domain.json').read_text())


def extend_depth(coastal, lat0, lon0, res):
    j = json.loads((REPO_ROOT/'data/bathy-grid.json').read_text())
    q = np.frombuffer(base64.b64decode(j['data_b64']), dtype=np.uint8).reshape(j['nlat'], j['nlon'])
    source = np.where(q > 0, np.expm1((q.astype(float)-1)/254*np.log1p(300)), 0)
    nx = max(coastal.shape[1], int(round((DOMAIN['east']-lon0)/res))+1)
    yy, xx = np.mgrid[:coastal.shape[0], :nx]
    coords = [(lat0+yy*res-j['lat0'])/j['res'], (lon0+xx*res-j['lon0'])/j['res']]
    wet = ndimage.map_coordinates((q>0).astype(float), coords, order=1, mode='constant')
    depth = ndimage.map_coordinates(source, coords, order=1, mode='constant')/np.maximum(wet, 1e-6)
    depth[wet < .5] = 0
    n = coastal.shape[1]
    overlap = max(1, round(3000/(res*111320*math.cos(math.radians(lat0)))))
    f = np.clip((np.arange(n)-(n-overlap))/overlap, 0, 1)
    f = f*f*(3-2*f)
    blend = f[None,:] * (coastal > 30) * (depth[:,:n] > 30)
    depth[:,:n] = coastal*(1-blend)+depth[:,:n]*blend
    return depth


def display(depth, lat0, lon0, res, root):
    """Matching offshore depth tint; detailed coastal relief draws above it."""
    stops = [0,2,5,10,20,40,80,150]
    colors = ['387477','2E666F','235665','1A4659','13384C','102C40','0D2234','091725']
    rgb = np.array([[int(c[i:i+2],16) for i in (0,2,4)] for c in colors])
    rgba = np.zeros((*depth.shape,4),np.uint8)
    for c in range(3): rgba[...,c]=np.interp(depth,stops,rgb[:,c]).round().astype(np.uint8)
    # Fade into the coastal display so the old detailed-data rectangle cannot
    # appear as a new shoreline. The outer edge is visibly a coverage boundary.
    lon = lon0+np.arange(depth.shape[1])*res
    f = np.clip((lon+70.23)/.03,0,1); f=f*f*(3-2*f)
    rgba[...,3]=np.round(225*f[None,:]*(depth>0)).astype(np.uint8)
    Image.fromarray(rgba[::-1]).save(root/'offshore-depth.png',optimize=True)
    (root/'offshore-depth.json').write_text(json.dumps({'bounds':[lon0-res/2,lat0-res/2,lon0+(depth.shape[1]-.5)*res,lat0+(depth.shape[0]-.5)*res],
        'source':DOMAIN['offshore_depth_source'],'display_only':True}))


if __name__ == '__main__':
    from .wavefield import load_depth
    d,lat,lon,res=load_depth()
    display(d[::2,::2],lat,lon,res*2,REPO_ROOT/'public/data/nh')
