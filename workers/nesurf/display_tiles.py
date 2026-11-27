"""Bound polygon tessellation work without simplifying the authoritative shoreline."""
import json
from pathlib import Path
import numpy as np
from shapely.geometry import box, mapping, shape
from shapely.ops import unary_union
from .common import REPO_ROOT


def tile_ocean(ocean, step=.1):
    west,south,east,north=ocean.bounds
    features=[]
    for y in np.arange(south,north,step):
        for x in np.arange(west,east,step):
            bounds=[float(x),float(y),min(float(x+step),east),min(float(y+step),north)]
            clipped=ocean.intersection(box(*bounds))
            pieces=list(clipped.geoms) if hasattr(clipped,'geoms') else [clipped]
            for part in pieces:
                if part.geom_type=='Polygon' and part.area>0:
                    features.append({'type':'Feature','geometry':mapping(part),'properties':{}})
    return {'type':'FeatureCollection','features':features}


def build(root: Path = REPO_ROOT/'public/data/nh'):
    doc=json.loads((root/'ocean.geojson').read_text())
    ocean=unary_union([shape(f['geometry']) for f in doc['features']])
    tiles=tile_ocean(ocean)
    (root/'ocean-mask.geojson').write_text(json.dumps(tiles,separators=(',',':')))
    print(f"{len(tiles['features'])} exact ocean mask pieces")
    return tiles


if __name__=='__main__':build()
