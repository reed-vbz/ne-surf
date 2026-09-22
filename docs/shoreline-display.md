# Shoreline display

The display shoreline is independent of the NOAA CRM bathymetry grid. The previous zero-depth contour was approximately 90 m resolution and had a five-cell morphological opening; that cannot represent small coves or an entire beach against close satellite imagery.

`workers/nesurf/shoreline.py` reads the Geofabrik public OSM extracts for New Hampshire, Maine and Massachusetts. Directed coastline ways are polygonized with water on the right; incomplete coastlines fail validation. Mapped beach, sand and shingle areas are excluded from the ocean overlay so their satellite imagery stays visible. The checked-in source metadata records extract timestamps, the ocean hash and any incomplete area relations. The OSM-derived geometry is licensed ODbL 1.0 and credited on the map.

The coastline, wind ribbon and common ocean clipping mask use that display geometry. The wind ribbon retains source vertices within its 100 m segments and draws a thinner line. The coarse wavefield distance texture now only fades crests; it no longer imposes an independent nearest-cell shoreline cutoff. Depth shading uses a continuous raster from the existing CRM measurements, fading through the coarse nearshore fringe to reveal satellite detail. The original depth grid, forecast calculation and wavefield are unchanged.

Selecting a break frames the bounds of a nearby mapped beach (within 400 m), including the break and a 120 m margin, with space for the header, dock and open drawer. Adjacent sections may belong to one continuous mapped beach. Unmapped rocky breaks use a local coast extent. The camera may zoom out from the current zoom to fit the beach.

Regeneration: install the worker `shoreline` extra; download `new-hampshire-latest.osm.pbf`, `maine-latest.osm.pbf` and `massachusetts-latest.osm.pbf` from the official Geofabrik pages; run `python -m nesurf.shoreline` with those three local paths. Generated geometry and display textures are checked in; no coastline service is queried at runtime. A CRM refresh preserves the detailed shoreline when its metadata exists and refreshes the display depth raster.

This is a mapped shoreline, not a dynamic waterline synchronized to the satellite acquisition tide. OSM defines its coastline as mean high-water springs. Beach cutouts and transparent nearshore shading make differences visible rather than concealing the beach under an opaque model boundary. Exact imagery-water agreement still depends on source survey/imagery dates and local mapping quality.

Sources: [OSM coastline definition](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dcoastline), [OSM copyright and license](https://www.openstreetmap.org/copyright), [New Hampshire extract](https://download.geofabrik.de/north-america/us/new-hampshire.html), [Maine extract](https://download.geofabrik.de/north-america/us/maine.html), [Massachusetts extract](https://download.geofabrik.de/north-america/us/massachusetts.html).
