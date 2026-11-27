"""Nest detailed coastal CRM in the regional CRM on all four sides.

The outer 0.02° grid is interpolated, not a new bathymetric survey. Detailed
land and depths <=30 m are retained; deeper patch edges blend over 3 km.
"""
import base64
import hashlib
import json
import math
import numpy as np
from scipy import ndimage
from PIL import Image
from .common import REPO_ROOT

DOMAIN = json.loads((REPO_ROOT/'data/ocean-domain.json').read_text())


def source_fingerprint():
    # Camera framing does not change the calculation grid or invalidate fields.
    geometry={k:DOMAIN[k] for k in ('west','south','east','north','version')}
    sources=b''.join((REPO_ROOT/p).read_bytes() for p in
        ('public/data/nh/depth.json','data/bathy-grid.json'))
    return hashlib.sha256(sources+json.dumps(geometry,sort_keys=True).encode()).hexdigest()


def regional_depth():
    j = json.loads((REPO_ROOT/'data/bathy-grid.json').read_text())
    q = np.frombuffer(base64.b64decode(j['data_b64']), dtype=np.uint8).reshape(j['nlat'], j['nlon'])
    depth = np.where(q > 0, np.expm1((q.astype(float)-1)/254*np.log1p(300)), 0)
    return j, depth


def extend_depth(coastal, lat0, lon0, res):
    """Return (depth, south, west, resolution), aligned to original coastal cells."""
    j, source = regional_depth()
    # Integer offsets preserve every original sample's geographic location.
    y0 = math.floor(round((DOMAIN['south']-lat0)/res, 7))
    x0 = math.floor(round((DOMAIN['west']-lon0)/res, 7))
    y1 = math.ceil(round((DOMAIN['north']-lat0)/res, 7))
    x1 = math.ceil(round((DOMAIN['east']-lon0)/res, 7))
    south, west = lat0+y0*res, lon0+x0*res
    ny, nx = y1-y0+1, x1-x0+1
    ys = (south+np.arange(ny)*res-j['lat0'])/j['res']
    xs = (west+np.arange(nx)*res-j['lon0'])/j['res']
    if ys.min() < 0 or xs.min() < 0 or ys.max() > j['nlat']-1 or xs.max() > j['nlon']-1:
        raise ValueError('Ocean domain exceeds available regional bathymetry')
    coords = np.broadcast_arrays(ys[:,None],xs[None,:])
    wet = ndimage.map_coordinates((source>0).astype(float),coords,order=1,mode='nearest')
    depth = ndimage.map_coordinates(source,coords,order=1,mode='nearest')/np.maximum(wet,1e-6)
    depth[wet < .5] = 0
    cy,cx = coastal.shape
    patch = depth[-y0:cy-y0,-x0:cx-x0]
    if patch.shape != coastal.shape:
        raise ValueError('Ocean domain must include the detailed coastal grid')
    dy = res*111320; dx = dy*math.cos(math.radians(lat0+cy*res/2))
    iy,ix = np.mgrid[:cy,:cx]
    distance = np.minimum(np.minimum(iy,cy-1-iy)*dy,np.minimum(ix,cx-1-ix)*dx)
    blend = np.clip(1-distance/3000,0,1); blend *= blend*(3-2*blend)
    blend *= (coastal > 30) & (patch > 30)
    patch[:] = coastal*(1-blend)+patch*blend
    return depth, south, west, res


def display(depth, lat0, lon0, res, root):
    """One continuous, shore-faded depth surface with no inner rectangle."""
    stops = [0,2,5,10,20,40,80,150]
    colors = ['387477','2E666F','235665','1A4659','13384C','102C40','0D2234','091725']
    rgb = np.array([[int(c[i:i+2],16) for i in (0,2,4)] for c in colors])
    wet = depth>0
    weights = ndimage.gaussian_filter(wet.astype(float),1)
    smooth = ndimage.gaussian_filter(depth,1)/np.maximum(weights,1e-6)
    dy=res*111320; dx=dy*math.cos(math.radians(lat0+depth.shape[0]*res/2))
    gy,gx=np.gradient(smooth,dy,dx); gx*=14; gy*=14
    light=(.46*gx-.46*gy+.76)/np.sqrt(1+gx*gx+gy*gy)
    relief=np.clip(1+(light-.76)*1.4,.65,1.3)
    rgba = np.zeros((*depth.shape,4),np.uint8)
    for c in range(3): rgba[...,c]=np.clip(np.interp(smooth,stops,rgb[:,c])*relief,0,255).round().astype(np.uint8)
    shore=ndimage.distance_transform_edt(wet,sampling=(dy,dx))
    fade=np.clip((shore-90)/270,0,1); fade*=fade*(3-2*fade)
    # Fade only the outer data perimeter, never the former coastal rectangle.
    iy,ix=np.mgrid[:depth.shape[0],:depth.shape[1]]
    edge=np.minimum(np.minimum(iy,depth.shape[0]-1-iy)*dy,np.minimum(ix,depth.shape[1]-1-ix)*dx)
    outer=np.clip(edge/6000,0,1); outer*=outer*(3-2*outer)
    rgba[...,3]=np.round(225*fade*wet*outer).astype(np.uint8)
    Image.fromarray(rgba[::-1]).save(root/'offshore-depth.png',optimize=True)
    (root/'offshore-depth.json').write_text(json.dumps({'bounds':[lon0-res/2,lat0-res/2,lon0+(depth.shape[1]-.5)*res,lat0+(depth.shape[0]-.5)*res],
        'source':DOMAIN['offshore_depth_source'],'domain_version':DOMAIN['version'],'display_only':True}))


def build_regional_contours(root):
    """Coarse offshore isobaths; detailed contours retain their existing source."""
    from shapely.geometry import box, shape
    from shapely.ops import unary_union
    from .depth_contours import isobaths
    j,depth=regional_depth()
    ocean=unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
    coast=json.loads((root/'depth-display.json').read_text())['bounds']
    outside=ocean.difference(box(*coast))
    ys=j['lat0']+np.arange(j['nlat'])*j['res'];xs=j['lon0']+np.arange(j['nlon'])*j['res']
    contours=isobaths(xs,ys,depth,depth>0,outside,levels=(20,50,100,150,200),min_length_m=2000)
    for feature in contours['features']:
        feature['properties']['source_resolution_deg']=j['res']
    (root/'offshore-contours.geojson').write_text(json.dumps(contours,separators=(',',':')))
    print(f"{len(contours['features'])} regional depth contours")


if __name__ == '__main__':
    from .wavefield import load_depth
    d,lat,lon,res=load_depth()
    display(d,lat,lon,res,REPO_ROOT/'public/data/nh')
    build_regional_contours(REPO_ROOT/'public/data/nh')
