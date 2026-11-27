"""Derive shoreline and 100 m ribbon segments from the shared display ocean polygon.

No depth threshold or independently simplified shoreline is introduced here.
"""
import json
import math
import numpy as np
from pathlib import Path
from shapely import prepare
from shapely.geometry import shape, mapping, box, Point, LineString
from shapely.ops import unary_union, transform, linemerge
from .common import REPO_ROOT
from .offshore import DOMAIN


def build(root: Path = REPO_ROOT / 'public/data/nh'):
    ocean = unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
    sx, sy = 111320 * math.cos(math.radians(43.2)), 111320
    to_m = lambda x,y,z=None: (x*sx,y*sy)
    to_ll = lambda x,y,z=None: (x/sx,y/sy)
    wet = transform(to_m, ocean)
    prepare(wet)
    # The domain perimeter is a coverage limit, never a coastline.
    interior = box(DOMAIN["west"]*sx+10,DOMAIN["south"]*sy+10,DOMAIN["east"]*sx-10,DOMAIN["north"]*sy-10)
    coast = wet.boundary.intersection(interior)
    if coast.geom_type == 'MultiLineString': coast = linemerge(coast)
    lines = list(coast.geoms) if hasattr(coast, 'geoms') else [coast]
    features = []
    paths = []
    for line in lines:
        if line.geom_type != 'LineString': continue
        # A connected boundary has one wet side. Vote along local tangents so
        # rounded normals at tight coves do not flip color at individual vertices.
        votes = []
        for fraction in (.13,.31,.53,.71,.89):
            d = line.length*fraction
            a,b = line.interpolate(max(0,d-.1)),line.interpolate(min(line.length,d+.1))
            q = line.interpolate(d); dx,dy=b.x-a.x,b.y-a.y; length=math.hypot(dx,dy)
            if length: votes.append(wet.covers(Point(q.x-dy/length*.2,q.y+dx/length*.2)))
        side = 1 if sum(votes) >= len(votes)/2 else -1
        # One path per connected coast, with no independent 100 m end caps.
        # Retain every source bend; add vertices only on longer edges.
        dense = line.segmentize(20)
        coords=np.asarray(dense.coords)
        distances=np.r_[0.,np.cumsum(np.hypot(*np.diff(coords,axis=0).T))]
        window=min(30,line.length/8) if line.is_ring else 30
        before=distances-window; after=distances+window
        if line.is_ring:
            before%=line.length; after%=line.length
        a=np.column_stack([np.interp(before,distances,coords[:,i]) for i in (0,1)])
        b=np.column_stack([np.interp(after,distances,coords[:,i]) for i in (0,1)])
        delta=b-a
        normals=(np.degrees(np.arctan2(-side*delta[:,1],side*delta[:,0]))%360).tolist()
        if line.is_ring: normals[-1] = normals[0]
        paths.append({'type':'Feature','geometry':{'type':'LineString','coordinates':np.round(np.asarray(transform(to_ll,dense).coords),9).tolist()}, 'properties':{'normals':np.round(normals,3).tolist()}})
        for start in range(0, math.ceil(line.length), 100):
            end=min(start+100,line.length)
            inside=coords[np.searchsorted(distances,start,side='right'):np.searchsorted(distances,end,side='left')]
            ends=np.array([[np.interp(d,distances,coords[:,i]) for i in (0,1)] for d in (start,end)])
            # Local slices retain every bend, without repeatedly traversing a
            # many-kilometre LineString for each 100 m ribbon segment.
            part=LineString(np.vstack([ends[0],inside,ends[1]]))
            if part.geom_type != 'LineString' or part.length < 0.01: continue
            mid = part.interpolate(0.5, normalized=True)
            a, b = part.interpolate(0.2, normalized=True), part.interpolate(0.8, normalized=True)
            dx,dy=b.x-a.x,b.y-a.y; length=math.hypot(dx,dy)
            if length < 1e-9: continue
            nx,ny=-side*dy/length,side*dx/length
            geom = mapping(transform(to_ll, part)); m = [mid.x/sx,mid.y/sy]
            features.append({'type':'Feature','id':len(features),'geometry':geom,
                             'properties':{'n':math.degrees(math.atan2(nx,ny))%360,'e':0,'m':m,'length_m':part.length}})
    fc=lambda fs:{'type':'FeatureCollection','features':fs}
    (root/'coastline.geojson').write_text(json.dumps(fc([{'type':'Feature','properties':{},'geometry':mapping(transform(to_ll,coast))}]),separators=(',',':')))
    (root/'ribbon.geojson').write_text(json.dumps(fc(features),separators=(',',':')))
    (root/'ribbon-paths.geojson').write_text(json.dumps(fc(paths),separators=(',',':')))
    # Hover lookup only serves the detailed-region spots. Do not make every
    # browser download all 37,000 regional segments for fourteen tooltips.
    depth=json.loads((root/'depth.json').read_text())
    west,south=depth['lon0']-.03,depth['lat0']-.03
    east=depth['lon0']+(depth['nlon']-1)*depth['res']+.03
    north=depth['lat0']+(depth['nlat']-1)*depth['res']+.03
    local=[f for f in features if west<=f['properties']['m'][0]<=east and south<=f['properties']['m'][1]<=north]
    (root/'ribbon-spots.geojson').write_text(json.dumps(fc(local),separators=(',',':')))

    print(f'{len(features)} shoreline ribbon segments, max 100 m')
    return features

if __name__ == '__main__': build()
