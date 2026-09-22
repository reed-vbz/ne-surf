"""Build the display shoreline from OSM coastline ways and mapped beach areas.

Download the NH, ME and MA public .osm.pbf extracts from download.geofabrik.de,
then run python -m nesurf.shoreline FILE... (requires the `shoreline` extra).
The NOAA depth grid remains unchanged: display geometry is not surveyed depth.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage
from shapely.geometry import LineString, Point, box, mapping, shape
from shapely.ops import polygonize, unary_union, transform
from shapely.strtree import STRtree

from .common import REPO_ROOT, load_spots
from .depth_contours import measured_surface, build as build_contours
from .shoreline_traces import apply_traces

from .offshore import DOMAIN
BOUNDS = tuple(DOMAIN[k] for k in ("west","south","east","north"))
OUT = REPO_ROOT / 'public/data/nh'
BEACH_TYPES = {'beach', 'sand', 'shingle'}


def ocean_from_coastlines(lines, domain):
    """Polygonize complete directed OSM ways: sea is to their right, land left."""
    coast = unary_union(lines).intersection(domain)
    cells = list(polygonize(unary_union([coast, domain.boundary])))
    if not cells:
        raise ValueError('Coastline does not partition the display domain')
    used = unary_union([p.boundary for p in cells])
    # Polygonization reuses the noded coastline coordinates exactly. Buffering
    # every boundary creates millions of unnecessary arcs on the wider coast.
    if coast.difference(used).length > 1e-7:
        raise ValueError('Unclosed coastline inside domain; supply complete adjoining extracts')
    tree = STRtree(lines)
    wet = []
    for cell in cells:
        p = cell.representative_point()
        line = lines[int(tree.nearest(p))]
        d = line.project(p)
        a = line.interpolate(max(0, d - 1e-7))
        b = line.interpolate(min(line.length, d + 1e-7))
        q = line.interpolate(d)
        cross = (b.x - a.x) * (p.y - q.y) - (b.y - a.y) * (p.x - q.x)
        if cross < 0:
            wet.append(cell)
    ocean = unary_union(wet)
    if ocean.is_empty or not ocean.is_valid:
        raise ValueError('Invalid ocean polygon')
    return ocean


def extract(paths, domain):
    import osmium
    factory = osmium.geom.GeoJSONFactory()
    coast, beaches = {}, {}
    skipped_areas = set()
    timestamps = {}

    class Handler(osmium.SimpleHandler):
        def way(self, obj):
            if obj.tags.get('natural') != 'coastline': return
            line = LineString([(n.lon, n.lat) for n in obj.nodes])
            if line.intersects(domain): coast[obj.id] = line

        def area(self, obj):
            if obj.tags.get('natural') not in BEACH_TYPES: return
            try:
                area = shape(json.loads(factory.create_multipolygon(obj)))
            except RuntimeError:
                # A state extract can contain incomplete cross-border relations.
                # Valid copies from adjacent extracts are still collected below.
                skipped_areas.add(obj.id)
                return
            if area.intersects(domain): beaches[obj.id] = area.buffer(0).intersection(domain)

    for path in paths:
        with osmium.io.Reader(str(path)) as reader:
            timestamps[path.name] = reader.header().get('osmosis_replication_timestamp')
        Handler().apply_file(str(path), locations=True)
        print(f'{path.name}: {len(coast)} coast ways, {len(beaches)} beach areas', flush=True)
    return list(coast.values()), list(beaches.values()), timestamps, sorted(skipped_areas - beaches.keys())


def depth_image(root=OUT):
    """Continuous display colors from measured CRM cells; fade the uncertain shore fringe.

    No extrapolated nearshore depth is inserted into the forecasting grid. A water-weighted
    convolution avoids zero-valued land depressing adjacent measurements. Alpha fades over
    90–360 m of the coarse grid so satellite sand/rock detail remains visible near shore.
    """
    j, wet, smooth = measured_surface(root)
    stops = np.array([0, 2, 5, 10, 20, 40, 80, 150])
    colors = ['387477','2E666F','235665','1A4659','13384C','102C40','0D2234','091725']
    rgb = np.array([[int(c[i:i+2],16) for i in (0,2,4)] for c in colors])
    rgba = np.zeros((*smooth.shape,4),np.uint8)
    dy=j['res']*111320; dx=dy*math.cos(math.radians(j['lat0']+j['nlat']*j['res']/2))
    # Illuminate the measured seabed slopes. Display-only vertical exaggeration
    # brings out shoals without changing the underlying depth or forecast grid.
    gy,gx = np.gradient(smooth,dy,dx)
    gx,gy = gx*14,gy*14
    illumination = (0.46*gx-0.46*gy+0.76)/np.sqrt(1+gx*gx+gy*gy)
    relief = np.clip(1+(illumination-0.76)*1.4,0.65,1.3)
    for channel in range(3): rgba[...,channel] = np.clip(np.interp(smooth,stops,rgb[:,channel])*relief,0,255).round().astype(np.uint8)
    distance=ndimage.distance_transform_edt(wet,sampling=(dy,dx))
    fade=np.clip((distance-90)/270,0,1);fade=fade*fade*(3-2*fade)
    rgba[...,3]=np.round(225*fade*wet).astype(np.uint8)
    Image.fromarray(rgba[::-1]).save(root/'depth-display.png',optimize=True)
    bounds=[j['lon0']-j['res']/2,j['lat0']-j['res']/2,
            j['lon0']+(j['nlon']-.5)*j['res'],j['lat0']+(j['nlat']-.5)*j['res']]
    (root/'depth-display.json').write_text(json.dumps({'bounds':bounds,'source':'NOAA CRM; display interpolation and shaded relief only; shore fringe transparent'}))
    if (root/'ocean.geojson').exists(): build_contours(root)


def beach_views(beach, spots):
    """Frame a whole mapped beach when the break is within 400 m of it."""
    sx,sy=111320*math.cos(math.radians(43.2)),111320
    polys=list(beach.geoms) if hasattr(beach,'geoms') else [beach]
    polys=[g for g in polys if g.geom_type=='Polygon' and not g.is_empty]
    metric=[transform(lambda x,y,z=None:(x*sx,y*sy),g) for g in polys]
    result={}
    for spot in spots:
        lon,lat=spot['location']['lon'],spot['location']['lat']
        if not box(*BOUNDS).covers(Point(lon,lat)) or not polys: continue
        distance,i=min((g.distance(Point(lon*sx,lat*sy)),i) for i,g in enumerate(metric))
        if distance>400: continue
        w,s,e,n=polys[i].bounds
        result[spot['id']]=[min(w,lon)-120/sx,min(s,lat)-120/sy,max(e,lon)+120/sx,max(n,lat)+120/sy]
    return result


def exclude_beaches(ocean, beach, domain):
    """Keep open coastal water after beach cutouts, dropping stranded tidal slivers."""
    cut=ocean.difference(beach).buffer(0)
    polygons=list(cut.geoms) if cut.geom_type=='MultiPolygon' else [cut]
    return unary_union([p for p in polygons if p.intersects(domain.boundary)])


def build(paths, root=OUT):
    domain=box(*BOUNDS)
    lines, beaches, timestamps, skipped=extract(paths,domain)
    ocean=ocean_from_coastlines(lines,domain)
    beach=unary_union(beaches).intersection(domain)
    ocean=exclude_beaches(ocean,beach,domain)
    ocean=apply_traces(ocean,root)
    assert ocean.contains(Point(-70.3,43.2)), 'Offshore control point must remain water'
    assert not ocean.contains(Point(-70.8,43.0)), 'Inland control point must remain land'
    def write(name,geometry):
        doc={'type':'FeatureCollection','features':[{'type':'Feature','properties':{},'geometry':mapping(geometry)}]}
        (root/name).write_text(json.dumps(doc,separators=(',',':')))
    write('ocean.geojson',ocean)
    write('land.geojson',domain.difference(ocean))
    write('beaches.geojson',beach)
    (root/'beach-views.json').write_text(json.dumps(beach_views(beach,load_spots()),separators=(',',':')))
    write('shoreline-source.geojson',unary_union(lines).intersection(domain))
    (root/'shoreline-source.json').write_text(json.dumps({
        'source':'OpenStreetMap contributors via Geofabrik public extracts',
        'license':'ODbL 1.0','attribution_url':'https://www.openstreetmap.org/copyright',
        'download_base':'https://download.geofabrik.de/north-america/us/',
        'timestamps':timestamps,'bounds':BOUNDS,'coast_ways':len(lines),'beach_areas':len(beaches),
        'incomplete_beach_area_ids_in_state_extracts':skipped,
        'coastline_definition':'Mapped mean high-water springs with beach cutouts; reviewed imagery waterline overrides in shoreline-traces.geojson',
        'ocean_sha256':hashlib.sha256((root/'ocean.geojson').read_bytes()).hexdigest(),
    },indent=2))
    from .coastal_geometry import build as build_ribbon
    build_ribbon(root)
    depth_image(root)
    from .display_tiles import build as build_display_tiles
    build_display_tiles(root)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('extracts',nargs='+',type=Path)
    build(parser.parse_args().extracts)
