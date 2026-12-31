# Nor’easter mountain atlas

This is a static map asset build. Forecast refreshes, account routes, Next builds and
the client never run these Python scripts. The existing forecast catalog and the
original terrain fields remain the authority for names, station coordinates and
elevations. The app joins the current forecast by mountain ID and level.

## Checking an existing build

Run from the repository root after npm ci, using Node 22. No GIS packages,
external requests or API keys are needed for this audit.

```sh
node_modules/.bin/tsx scripts/check-alpine.ts
node_modules/.bin/vitest run lib/alpine*.test.ts
```

The catalog audit decodes every packed asset, including its WebP. It checks
coverage of all three stations, geographic registration, nonempty path segments,
camera limits and the presence of a detailed survey for every ski area. It also checks
all flight paths, tree coverage files, road and building geometry, cable clearance,
the outer skyline, isolated elevation spikes, the registration of selected trails,
and the terrain patch budget across screen sizes and summit bearings. Pass a list
of IDs to check a subset. The full audit also rejects orphan assets. Run
`node scripts/check-field-ui.mjs http://127.0.0.1:3000 --alpine` against a running
forecast app for the browser interactions. Set CHROME_PATH or WEBKIT_PATH if needed.

For a local production preview, run the following in each engine. Use WebKit
via WEBKIT_PATH or Chrome via CHROME_PATH. Set PROOF_DIR to an existing scratch
directory for optional screenshots.

```sh
for scenario in "" --controls --journeys; do
  node scripts/check-duo.mjs http://127.0.0.1:3000 $scenario
  node scripts/check-duo.mjs http://127.0.0.1:3000 --insets $scenario
  node scripts/check-duo.mjs http://127.0.0.1:3000 --reserved $scenario
done
```

These tests resize one touch viewport through [Safari's published sizes](https://webkit.org/blog/18486/)
and separately substitute asymmetric inset values into local stylesheets.
They check tap coverage, an uninterrupted trail, the same forecast time,
lighting, folds during inspection, and preservation of the WebGL canvas.
They simulate the installed app. Validate hardware camera clearance and
system gestures on a device before claiming on-device results.

## Building new assets

Use a separate clean checkout with an empty output directory for a full rebuild.
Keep the inputs in a new private scratch directory for each revision of the
catalog, trail data, bounds or resolutions. A run may reuse partial downloads from
the **same** snapshot. A full source fetch is several GB. The checked-in build
used Python 3.13, NumPy 2.4.6, Pillow 12.2.0, Rasterio 1.5.0 and curl. Use a Python
environment separate from forecast workers. Run from the repository root.

1. Start with the existing public/data/mountains.json, public/atlas/field and
   public/atlas/trails. Download the [OpenSkiMap data](https://openskimap.org/)
   as runs.geojson and lifts.geojson from https://tiles.openskimap.org/geojson/
   into the new cache. The streaming reader expects the source export format
   with one feature per line. A gzip of those feature lines works too.
2. Match missing run networks **before** computing any raster bounds. Only use
   downhill linework associated with a matching ski area. Verify renamed IDs,
   geographic limits and any changes to coverage before proceeding.
3. Acquire just the required footprints. Run each step to completion before encoding.
   Inspect each reported coverage count. For a transient failure rerun the
   relevant step. ALPINE_EXTRA_PIXELS can vary the square sample count slightly
   when an image endpoint fails on a particular request. This leaves bounds fixed.
   overview.py retries missing satellite overviews using byte ranges.
   ALPINE_COG_RANGES=1 selects the windowed reader for the local composite.
4. Encode to public/atlas/alpine and check the new files and the generated
   components/field/alpine/pistes.json together. Compare the coverage and
   download sizes with the reviewed version before committing. Never commit
   the source cache.

```sh
export ALPINE_CACHE=workers/.scratch/alpine-new
python3 scripts/alpine/pistes.py "$ALPINE_CACHE/runs.geojson" "$ALPINE_CACHE/lifts.geojson"
python3 scripts/alpine/sources.py
python3 scripts/alpine/sources.py peaks
python3 scripts/alpine/quebec.py
python3 scripts/alpine/quebec.py peaks
python3 scripts/alpine/region.py height canada peaks satellite
python3 scripts/alpine/overview.py
python3 scripts/alpine/survey.py canada
python3 scripts/alpine/survey.py cores
ALPINE_COG_RANGES=1 python3 scripts/alpine/sentinel.py
python3 scripts/alpine/focus.py
python3 scripts/alpine/bake.py range local
python3 scripts/alpine/landcover.py
python3 scripts/alpine/canopy.py
python3 scripts/alpine/horizon.py
python3 scripts/alpine/skyline.py
python3 scripts/alpine/clearings.py "$ALPINE_CACHE/runs.geojson" "$ALPINE_CACHE/lifts.geojson"
node scripts/alpine/resort-sites.mjs --fetch-sites
node scripts/alpine/village.mjs --download
python3 scripts/alpine/boughs.py
python3 scripts/alpine/basin.py --download
python3 scripts/alpine/basin.py --regional
python3 scripts/alpine/basin.py --trees
python3 scripts/alpine/basin.py --encode
node scripts/alpine/posters.mjs
node_modules/.bin/tsx scripts/check-alpine.ts
```

For isolated repairs within a snapshot, bake.py also accepts individual mountain
IDs. The supplements argument encodes only the additional ski fields and updates
their index. Changes to geographic coverage also require the corresponding
regional tiles. Public source mosaics and ski exports can change between builds.

Run the second half of the sequence against the completed local and regional
grids. Both land cover and terrain use the original frame of each catalog ID. The canopy cache holds clipped estimates, and the range
cache holds model overviews and Mapzen source tiles. The land cover cache holds
the ESA WorldCover 2021 v200 classes. To stage a replacement for verification,
set CANOPY_OUT and RIDGE_OUT to **empty** directories outside public. The two
encoders skip existing outputs. Copy verified outputs into the corresponding
atlas directories as one version. The source cache stores no forecast data.

The optional village step uses the vector tile reader, PBF decoder and earcut
already locked by the map dependencies. It records the OpenFreeMap planet
revision in the scratch directory, limits downloads to the vicinity of
ski-area terminals, and caps the job at 3,000 tiles and 50 MB. Run without
`--download` to regenerate from a complete cache. Commit both generated
indexes in components/field/alpine with the corresponding JSON files. Verify
renamed resort identifiers against both the archived resort and current
name/terminal matches before changing the mapping. The viewer never downloads
OpenSkiMap exports or OpenFreeMap source tiles for these details.

The sites step caches grouped OSM extracts once. It needs no API server
in the app. Each named destination requires a footprint or a named point
inside an existing building. Parking outlines retain inner rings. The
directory includes nearby mapped lots and records the snapshot time.
Keep the access disclaimer and verify ambiguous names with a resort. No
opening hours, walking directions, capacity or vehicle availability are inferred.

The basin steps accept individual IDs after the flag. Use the same land-cover
and horizon source caches (ALPINE_COVER and ALPINE_RANGE can point to them).
Review missing elevations before encoding. The regional step fills Canadian
gaps using clipped blocks of [CanElevation MRDEM‑30](https://open.canada.ca/data/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da).
Mapzen supplies a continuous fallback. The embedded source and fraction
record the accepted primary coverage. BASIN_OUT selects a staging directory.

After installing the verified atlas, render the stills using local Chromium
with WebGL 2. The script intercepts requests to use only local files. Set
POSTER_OUT for a staging directory. Without IDs it skips existing images.
Pass the affected IDs explicitly to replace their images when editing a
camera, terrain, trail or material. The feed requests one static 1280 × 640
WebP under 132 KB for the selected outdoor mountain. The image illustrates
Alpine lighting. Live snow totals remain separate.

## Format and limits

- Local and regional files begin with a little-endian 32-bit JSON header length,
  the UTF-8 header, a gzip of signed elevation residuals (low and high byte
  planes), then a WebP. Close files carry elevation only. See bake.py and
  components/field/alpine/decode.ts for the paired codec and bounds checks.
- Range tiles are shared by nearby peaks. The worker assembles only the
  required 28 or 56 km square. The local file uses the field's Mercator frame.
  The optional pistes file uses the original half-metre field decoder and
  preserves all three forecast coordinates, including in wider ski fields.
- The close survey is clipped to valid coverage and requested on approach.
  The optical WebP covers the trail network's central footprint. At close range
  an optional, rate-limited USGS image can sharpen an eligible US Aerial view.
  Alpine and Contour stay on the local atlas, including during guided flights.
  Initial rendering never waits for that service. If a refinement is missing,
  the underlying survey stays in place. On reported data-saver connections
  the extra requests are skipped.
- The optional ridge layer uses shared 768 × 768 grids at zoom 10, each with a
  640 × 640 vegetation overview. The worker processes up to three requests at
  once and keeps only the displayed area. The outer 160 km square uses
  single-channel elevation at 8 m vertical increments for the skyline only.
  The offline builder averages the four zoom-9 Mapzen samples in each
  zoom-8 pixel footprint. It rechecks abrupt jumps against the median
  of the corresponding zoom-11 region before encoding the PNG. Cropping
  the mosaic retains its fractional origin in the projection.
  It has no role in forecasts, hit tests, profile calculations or pan limits.
- Terrain patches share an indexed, metre-aligned grid. Odd vertices
  meet the next coarser grid along shared edges. The decoder bounds
  small patches by elevation for conservative visibility checks.
  Dragging can reduce pixel cost without changing the survey lattice.
  A delayed 1024 × 1024 survey around each outdoor mountain page occupies
  the single neighboring survey slot. It covers all directions in one file
  under 560 KB. An explicit visit to a neighboring peak takes priority.
  Rotating in place never requires a different survey for each bearing.
- Local and regional canopy pixels encode five levels per meter with zero
  height at 30. Negative decoded values indicate water coverage. Height
  estimates are blended with independent tree-cover classifications. The
  renderer reuses one set of branch textures and varies crown density, height
  and placement deterministically. Individual trees and their species are
  illustrative. The original bare-earth elevation grid stays separate.
- The terrain shader distinguishes mapped polygons, glades and centerlines.
  A display-only curve stays near each surveyed polyline. Original linework
  supplies run lengths and pitch. Only matched aerial lifts get animated
  carriers. A flyover without a suitable lift follows the station elevations.
  It does not imply a ski route. Building footprints and nearby roads are
  mapped, while roof heights, materials, widths, lift supports, clearances
  and motion are estimates. The motion stops when the scene is at rest.
- Grid spacing is different from measurement accuracy. Terrain brightness,
  seasonal coloring and shadows are illustrative. A mapped line says nothing
  about current operations. Trail and point slopes are estimates. Keep these
  distinct from the independently timed summit, mid and base snow forecasts.

## Attribution

See the in-app [source list](../../app/about/page.tsx) for links and licensing.
The regional horizon combines Mapzen Terrain Tiles with the 2021 ESA WorldCover
Sentinel-2 composite. Local terrain uses USGS 3DEP, Natural Resources Canada HRDEM, MRDEM‑30
or the regional terrain source. Canadian data contains information licensed
under the Open Government Licence – Canada. Aerial sources are USDA NAIP via
USGS, Québec MRNF and the ESA WorldCover consortium. The latter two are modified
under CC BY 4.0. Piste and lift data are from OpenSkiMap and © OpenStreetMap
contributors, [ODbL 1.0](https://www.openstreetmap.org/copyright). The village
layer uses [OpenFreeMap](https://openfreemap.org/) planet 20261227_080001_pt,
© OpenMapTiles and © OpenStreetMap contributors (ODbL 1.0). The facilities
overlay uses [OpenStreetMap](https://www.openstreetmap.org/copyright) extracts
from December 31, 2026, with timestamps in the village files.

The forest model uses [Meta and WRI CHMv2](https://registry.opendata.aws/dataforgood-fb-forestsv2/),
2026 Version 2 High Resolution Canopy Height Maps, accessed December 30, 2026,
CC BY 4.0. Source imagery for CHM © 2016 Vantor. Heights were clipped, resampled
and combined with tree cover and water from
[Zanaga et al., ESA WorldCover 10 m 2021 v200](https://doi.org/10.5281/zenodo.7254221)
(CC BY 4.0). © ESA WorldCover project 2021 / Contains modified Copernicus
Sentinel data (2021) processed by ESA WorldCover consortium.
