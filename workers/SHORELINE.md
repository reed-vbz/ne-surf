# Display shoreline and seabed

`nesurf.shoreline` builds `public/data/nh/ocean.geojson` from the adjoining
NH, Maine and Massachusetts OSM extracts. Beach cutouts remove sand from the
water overlay. Reviewed traces in `shoreline-traces.geojson` are applied last.
The same resulting ocean polygon clips depth colors, contours and wavefronts,
and supplies the wind ribbon boundary.

The first trace covers the visible wet-sand edge at The Wall / North Beach
(42.92073–42.94097° N). It was reviewed against the app's Esri World Imagery
basemap on September 22, 2026. It follows that image, not a live tidal edge.
The rest of the coast uses the mapped OSM geometry. Trace provenance and
patch bounds travel with each feature; neither imagery dates nor survey
accuracy are implied. A future basemap update may require retracing.

Trace coordinates must run north to south with open ocean east of the line.
The patch must contain the complete old shoreline and no islands. The 120 m
end transitions join the trace to the adjacent mapped shoreline. Invalid
joins fail rather than silently making a second boundary. Applying a trace
again is idempotent. Other coastal orientations need their own patch method.

`nesurf.coastal_geometry` merges connected boundaries and emits one path per
continuous coast, preserving source vertices. `ribbon-paths.geojson` has
per-vertex sea-facing normals for continuous deck.gl colors; `ribbon.geojson`
retains 100 m segments for spot wind metadata. Do not draw both datasets.
The map no longer draws the additional white `land-edge` stroke.

`shoreline.depth_image` regenerates the display raster and contours from
`depth.json`. Water-weighted smoothing, cubic contour interpolation and
exaggerated relief are display treatments only. Contours are 2, 5, 10, 15,
20, 30, 40, 50, 75, 100 and 150 m; major contours receive meter labels.
The original approximately 90 m CRM grid and wave-model inputs remain
unchanged. These treatments cannot resolve individual sandbars absent from
that grid. The transparent shore fringe preserves the satellite sand and rock.

Install worker dependencies from `pyproject.toml`, including the `shoreline`
extra when rebuilding from OSM PBF extracts. Run `python -m nesurf.shoreline`
with all three extract file paths from the workers directory to rebuild the
shared ocean, ribbon, display raster and contours together.

Regression coverage in `tests/test_display_geometry.py` checks trace end joins,
idempotence, one boundary across The Wall, and contour depths on an analytic
slope. `tests/test_shoreline.py` covers mapped coves, islands, beaches, source
depth preservation and whole-beach camera bounds.
