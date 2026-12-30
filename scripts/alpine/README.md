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
node_modules/.bin/vitest run lib/alpine.test.ts
```

The catalog audit decodes every packed asset, including its WebP. It checks
coverage of all three stations, geographic registration, nonempty path segments,
camera limits and the presence of a detailed survey for every ski area. Pass a list
of IDs to check a subset. The full audit also rejects orphan assets. Run
`node scripts/check-field-ui.mjs http://127.0.0.1:3000 --alpine` against a running
forecast app for the browser interactions. Set CHROME_PATH or WEBKIT_PATH if needed.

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
node_modules/.bin/tsx scripts/check-alpine.ts
```

For isolated repairs within a snapshot, bake.py also accepts individual mountain
IDs. The supplements argument encodes only the additional ski fields and updates
their index. Changes to geographic coverage also require the corresponding
regional tiles. Public source mosaics and ski exports can change between builds.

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
  an optional, rate-limited USGS image can sharpen an eligible US view.
  Initial rendering never waits for that service. If a refinement is missing,
  the underlying survey stays in place. On reported data-saver connections
  the extra requests are skipped.
- Grid spacing is different from measurement accuracy. Terrain brightness,
  seasonal coloring and shadows are illustrative. A mapped line says nothing
  about current operations. Trail and point slopes are estimates. Keep these
  distinct from the independently timed summit, mid and base snow forecasts.

## Attribution

See the in-app [source list](../../app/about/page.tsx) for links and licensing.
The regional horizon combines Mapzen Terrain Tiles with the 2021 ESA WorldCover
Sentinel-2 composite. Local terrain uses USGS 3DEP, Natural Resources Canada HRDEM
or the regional terrain source. Canadian data contains information licensed
under the Open Government Licence – Canada. Aerial sources are USDA NAIP via
USGS, Québec MRNF and the ESA WorldCover consortium. The latter two are modified
under CC BY 4.0. Piste and lift data are from OpenSkiMap and © OpenStreetMap
contributors, [ODbL 1.0](https://www.openstreetmap.org/copyright).
