"""Derive shoreline and 100 m ribbon segments from the shared display ocean polygon.

No depth threshold or independently simplified shoreline is introduced here.
"""
import json
import math
from pathlib import Path
from shapely.geometry import shape, mapping, box, Point
from shapely.ops import unary_union, transform, substring, linemerge
from .common import REPO_ROOT
from .offshore import DOMAIN


def build(root: Path = REPO_ROOT / 'public/data/nh'):
    ocean = unary_union([shape(f['geometry']) for f in json.loads((root/'ocean.geojson').read_text())['features']])
    sx, sy = 111320 * math.cos(math.radians(43.2)), 111320
    to_m = lambda x,y,z=None: (x*sx,y*sy)
    to_ll = lambda x,y,z=None: (x/sx,y/sy)
    wet = transform(to_m, ocean)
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
        normals = []
        distance = 0
        coords = list(dense.coords)
        window = min(30, line.length/8)
        for i, (x,y) in enumerate(coords):
            if i: distance += math.dist(coords[i-1], coords[i])
            if line.is_ring:
                a,b = line.interpolate((distance-window)%line.length),line.interpolate((distance+window)%line.length)
            else:
                a,b = line.interpolate(max(0,distance-30)),line.interpolate(min(line.length,distance+30))
            dx,dy=b.x-a.x,b.y-a.y; length=math.hypot(dx,dy)
            if length < 1e-9: normals.append(normals[-1] if normals else 0); continue
            nx,ny=-side*dy/length,side*dx/length
            normals.append(math.degrees(math.atan2(nx,ny))%360)
        if line.is_ring: normals[-1] = normals[0]
        paths.append({'type':'Feature','geometry':mapping(transform(to_ll,dense)), 'properties':{'normals':normals}})
        for start in range(0, math.ceil(line.length), 100):
            part = substring(line, start, min(start+100,line.length))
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
    print(f'{len(features)} shoreline ribbon segments, max 100 m')
    return features

if __name__ == '__main__': build()
