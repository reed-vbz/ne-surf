"""Prepare immutable, individual elevation assets for the field view.

Run from workers: python -m nesurf.field_atlas --cache PATH --lifts lifts.geojson
The cache may contain validated <mountain-id>.tif files from the NH GRANIT
2022 bare earth DEM in EPSG:3857, and the blocks prepared by nesurf.fetch_relief.
Lift source is the ODbL OpenSkiMap lifts.geojson export. Only geometry is
published here. No historic observations or forecast data enter this atlas.
"""
from __future__ import annotations

import argparse
import gzip
import io
import json
import math
import struct
from tempfile import NamedTemporaryFile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import rasterio as rio
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from scipy.ndimage import map_coordinates
from shapely.geometry import LineString, box, shape

from .common import REPO_ROOT, make_session, load_spots

PUB = REPO_ROOT/"public"
OUT = PUB/"atlas"/"field"
EARTH = 40075016.686
W, S, E, N = -78, 35, -55, 50
ZONES = ("summit", "mid", "base")
NAMES = {
    "stowe-mountain-resort-vt": "openskimap:250dde2234669632d4f5d31783530c50b53ec9b4",
    "okemo-mountain-vt": "openskimap:d4448911efd5d54eb529fc721be379ebee786c8f",
}


def xy(lon, lat):
    return (lon+180)/360, .5-math.asinh(math.tan(math.radians(lat)))/(2*math.pi)


def write(name, meta, grid):
    grid = np.asarray(grid)
    ny, nx = grid.shape
    if not np.isfinite(grid).all() or abs(grid).max()>32767:
        raise ValueError(name)
    header = json.dumps(dict(meta, version=1, w=nx, h=ny),ensure_ascii=False,allow_nan=False,separators=(",",":")).encode()
    # Row differences, low bytes followed by high bytes. Negative values use
    # two's complement and reconstruct exactly, including under the ocean.
    delta = np.diff(np.rint(grid).astype("<i2"),axis=1,prepend=np.zeros((ny,1),dtype="<i2"))
    payload = struct.pack("<I",len(header))+header+delta.astype("u1").tobytes()+(delta >> 8).astype("u1").tobytes()
    (OUT/(name+".bin")).write_bytes(gzip.compress(payload,compresslevel=7,mtime=0))


def tile(cache, key):
    z,x,y = key
    file=cache/f"t{z}_{x}_{y}.png"
    if not file.exists():
        with make_session() as session:
            r=session.get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",timeout=24)
            r.raise_for_status()
            with Image.open(io.BytesIO(r.content)) as im:
                if im.size!=(256,256):
                    raise ValueError(key)
                im.verify()
            with NamedTemporaryFile(dir=cache,delete=False) as tmp:
                tmp.write(r.content)
            Path(tmp.name).replace(file)
    return file


def mosaic(cache, bounds, z, w, h):
    x,y,r,b=bounds
    xs=(x+(r-x)*(np.arange(w)+.5)/w)*2**z*256-.5
    ys=(y+(b-y)*(np.arange(h)+.5)/h)*2**z*256-.5
    x0,x1=math.floor(xs[0]/256),math.floor((xs[-1]+1)/256)
    y0,y1=math.floor(ys[0]/256),math.floor((ys[-1]+1)/256)
    def sample(i,j):
        with Image.open(tile(cache,(z,i,j))) as im:
            a=np.array(im).astype("f")
        return (a[:,:,0]*256+a[:,:,1]+a[:,:,2]/256)-32768
    img=np.block([[sample(i,j) for i in range(x0,x1+1)] for j in range(y0,y1+1)])
    return map_coordinates(img,np.meshgrid(ys-y0*256,xs-x0*256,indexing="ij"),order=1)


def overview_grid(grid):
    """First-paint relief only. Keep shorelines and all 720 x 640 nodes."""
    h, w = grid.shape
    blocks = np.rint(grid).reshape(h // 2, 2, w // 2, 2)
    above = blocks > 0
    majority = above.sum(axis=(1, 3), keepdims=True) >= 2
    height = np.mean(blocks, axis=(1, 3), where=above == majority)
    # Rounding this temporary background to 8 m saves ~150 KiB. Never let
    # a shallow cell cross zero. The full atlas, local DEMs and forecast
    # products are separate and retain their original precision.
    return np.sign(height) * np.maximum(1, np.rint(np.abs(height) / 8) * 8)


def regional(cache):
    w,h=1440,1280
    left,top=xy(W,N)
    right,bottom=xy(E,S)
    dem=mosaic(cache,(left,top,right,bottom),7,w,h)
    terrain=PUB/"data"/"terrain"
    feats=json.loads((terrain/"coastal-land-lo.geojson").read_text())["features"]
    land=rasterize(((f["geometry"],1) for f in feats),out_shape=(h,w),transform=from_bounds(W,S,E,N,w,h),dtype="uint8")
    lats=np.degrees(np.arctan(np.sinh((top+(bottom-top)*(np.arange(h)+.5)/h-.5)*(-2*np.pi))))
    land=land[((N-lats)/(N-S)*h).astype(int)]
    # Derivative-based shaded relief. An ocean node has negative depth.
    grid=np.where(land, np.maximum(dem,1),np.minimum(dem,-1))
    bounds = {"bounds": [W, top*360-180, E, bottom*360-180]}
    write("northeast", bounds, grid)
    write("overview", bounds, overview_grid(grid))
    limits=box(W,S,E,N)
    borders=[]
    for f in json.loads((terrain/"borders.geojson").read_text())["features"]:
        clip=shape(f["geometry"]).intersection(limits).simplify(.003)
        for g in getattr(clip,"geoms",[clip]):
            if g.is_empty or g.geom_type!="LineString":
                continue
            borders.append([f["properties"]["kind"],[[round(lon,4),round(lat,4)] for lon,lat in g.coords]])
    (OUT/"borders.json").write_text(json.dumps(borders,separators=(",",":")))


def read_lifts(file):
    lifts={}
    with open(file) as f:
        for row in f:
            if not row.startswith('{"geometry":'):
                continue
            feature=json.loads(row.rstrip(",\n"))
            props=feature["properties"]
            if props.get("status")!="operating" or feature["geometry"]["type"]!="LineString":
                continue
            path=feature["geometry"]["coordinates"]
            if not path or not W<=path[0][0]<=E or not S<=path[0][1]<=N:
                continue
            for area in props.get("skiAreas") or []:
                key="openskimap:"+area["properties"]["id"]
                lifts.setdefault(key,[]).append([props.get("name") or "",path])
    return lifts


def area(m,cache,lifts):
    sid=m["id"]
    if sid=="mcintyre-ski-area-nh" and m["lon"]==-71.42075:
        for k,p in zip(ZONES,[[-71.43888,43.00377],[-71.43942,43.00438],[-71.44092,43.00602]]):
            m[k][:2]=p
    x,y=xy(*m["summit"][:2])
    bx,by=xy(*m["base"][:2])
    metres=EARTH*math.cos(math.radians(m["summit"][1]))
    cx,cy=x*.57+bx*.43,y*.57+by*.43
    span=max(2250,math.hypot(x-bx,y-by)*metres*1.97+2600)
    size=(288 if span<7200 else 384) if m["page"] else 136
    source="Mapzen"
    lifts_here=lifts.get(NAMES.get(sid,m["source"]),[])
    trail=PUB/"atlas"/"trails"/(sid+".json")
    profile=[]
    if trail.exists():
        pack=json.loads(trail.read_text())
        tx,ty,window=[int(n)/1e9 for n in pack["frame"].split("/")]
        for _,_,coords in pack["runs"]:
            profile.extend([max(abs(tx+(i/65535-.5)*window-cx),abs(ty+(j/65535-.5)*window-cy))
                            for i,j in zip(coords[::2],coords[1::2])])
    if profile:
        span=max(span, max(profile)*metres*2.08)
    if (cache/(sid+".tif")).exists():
        with rio.open(cache/(sid+".tif")) as ds:
            if ds.crs.to_epsg()!=3857 or ds.width!=ds.height:
                raise ValueError(sid)
            a,b,c,d=ds.bounds
            cx=(a+c)/2/EARTH+.5
            cy=.5-(b+d)/2/EARTH
            span=(c-a)*metres/EARTH
            dem=ds.read(1)
            source="NH GRANIT"
            if dem.min()<=0 or dem.max()>2300:
                raise ValueError(sid)
    else:
        z=min(14,max(10,round(math.log2(size*metres/(256*span)))))
        half=span/metres/2
        dem=mosaic(cache,(cx-half,cy-half,cx+half,cy+half),z,size,size)
    def uv(point):
        u,v=xy(*point[:2])
        return [round(65535*(.5+(u-cx)*metres/span)),round(65535*(.5+(v-cy)*metres/span))]
    cables=[]
    for name,path in lifts_here:
        line=LineString([uv(p) for p in path]).intersection(box(0,0,65535,65535))
        for g in getattr(line,"geoms",[line]):
            if not g.is_empty and g.geom_type=="LineString" and g.length>30:
                cables.append([name,[round(val) for p in g.coords for val in p]])
    at=[uv(m[k]) for k in ZONES]
    if not all(0<=v<=65535 for p in at for v in p):
        raise ValueError(f"{sid} outside frame")
    write(sid,dict(id=sid,source=source,frame=[cx,cy,span/metres],span=span,at=at,lifts=cables,trails=trail.exists()),dem*2)
    return len(cables)


def coast(file):
    from .fetch_relief import coastal_window
    with rio.open(file) as ds:
        if abs(ds.res[0]-1/3600)>1e-10 or ds.bounds.left != -77 or ds.bounds.top != 46:
            raise ValueError("unexpected CRM extent")
        for spot in load_spots():
            x,y,w,h=coastal_window(spot)
            z=ds.read(1,window=rio.windows.Window(x,y,w,h),masked=True)
            if z.mask.any() or not np.isfinite(z).all() or z.min()>-2:
                raise ValueError(spot["id"]+" incomplete")
            lon0,lat0=ds.xy(y+h-1,x)
            write(spot["id"],dict(id=spot["id"],source="NOAA CRM 2023",lon0=lon0,lat0=lat0,res=ds.res[0]),
                  np.maximum(0,-z.data[::-1,:])*10)


if __name__ == "__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("--cache",type=Path,required=True)
    ap.add_argument("--lifts",type=Path)
    ap.add_argument("--regional",action="store_true")
    ap.add_argument("--coast",action="store_true")
    ap.add_argument("--peaks",action="store_true")
    args=ap.parse_args()
    args.cache.mkdir(parents=True,exist_ok=True)
    OUT.mkdir(parents=True,exist_ok=True)
    if args.coast:
        coast(args.cache/"crm_2023.tif")
    if args.regional:
        regional(args.cache)
    if args.lifts or args.peaks:
        members=read_lifts(args.lifts) if args.lifts else {}
        mts=[m for m in json.loads((PUB/"data"/"mountains.json").read_text())["mountains"]
             if (args.lifts if m["page"] else args.peaks)]
        with ThreadPoolExecutor(5) as pool:
            counts=list(pool.map(lambda m: area(m,args.cache,members),mts))
        print(len(mts),"anchors validated,",sum(counts),"lifts at",sum(bool(n) for n in counts),"locations")
