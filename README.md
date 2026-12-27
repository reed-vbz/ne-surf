# Nor’easter

[Open the app](https://ne-surf.vercel.app) · [Source](https://github.com/reed-vbz/ne-surf)

Surf, mountain snow and weather forecasts for New England. The current app runs in a browser or from the Home Screen.

**Building a feature?** Keep it usable in the web app and a future packaged phone app.
Read the [mobile portability guide](docs/mobile-portability.md). Device access goes through
[`lib/platform`](lib/platform/index.ts). Forecast calculations belong in shared modules.

## Folder layout

```
ne-surf/
├── README.md · LICENSE (MIT)
├── ops/                           # ingest.sh + launchd plist for a local 4×/day schedule
├── .github/workflows/ingest.yml   # cron: run the Python workers 4×/day, commit the JSON cache
│
├── app/                           # Next.js 16 App Router (client-rendered map page)
│   ├── layout.tsx
│   ├── page.tsx                   # feed, map and Storm Mode entry point
│   ├── spots/[id]/page.tsx        # 7-day chart + day tables for one spot
│   └── about/page.tsx             # methodology + sources
├── components/
│   ├── field/FieldConsole.tsx     # seven-day surf/snow map, 3D seafloor/terrain and Storm Mode (WebGL 2, canvas fallback)
│   ├── surf/                      # daily surf cards, swell energy, swell sources and hourly charts
│   ├── map/SurfMap.tsx            # MapLibre GL: satellite (Esri) / light (OpenFreeMap) basemap, markers, buoys, callouts, rasters
│   ├── map/SwellParticles.tsx     # canvas overlay: time-based streamlines coloured by swell quality + pulsing hotspot rings
│   ├── spots/SpotPanel.tsx        # score breakdown, trains, wind, tide, bottom profile, live buoys
│   ├── spots/ForecastChart.tsx    # 7-day SVG strip: score, face, wind, tide
│   └── timeline/Timeline.tsx      # 0–168 h slider with play
├── lib/
│   ├── quality/                   # Surf Quality Score engine (TypeScript, pure functions, unit-tested)
│   │   ├── swellMatch.ts          # angle match + island shadowing
│   │   ├── windAlign.ts           # offshore / cross / onshore vector math
│   │   ├── tideWindow.ts          # tide state vs spot preference
│   │   └── score.ts               # weighted 0–100 + colour band
│   ├── spots.ts                   # zod-validated loader for data/spots.json
│   ├── cache.ts                   # typed readers for public/cache/* (all optional layers null-safe)
│   ├── conditions.ts              # cache records → Conditions (trains, wind, tide state/phase, calibration)
│   ├── forecast.ts                # whole-horizon series per spot, best window, by-day grouping
│   ├── fieldClock.ts              # shared seven-day clock, forecast steps and snow periods
│   ├── swellEnergy.ts             # per-break swell energy estimate (kJ)
│   ├── useForecastData.ts         # one hook that loads every cache layer
│   ├── grid.ts                    # flat-grid sampling, wind colour ramp, raster → data URL
│   └── overlays.ts                # per-step rasters: swell-quality ocean shading (cut on the land mask), coastal wind band
│
├── data/
│   ├── spots.schema.json          # JSON Schema (draft 2020-12) for a surf spot  ← step 1
│   └── spots.json                 # the New England spot catalogue               ← step 1
│
├── public/atlas/field/            # committed elevation scenes: regional overview, each break's seafloor, each mountain's terrain
├── public/cache/                  # SMALL JSON written by the workers, served statically by Next
│   ├── ww3/index.json             #   run metadata + list of steps
│   ├── ww3/steps/f000.json …      #   one gridded step per file (lazy-loaded by the slider)
│   ├── ww3/spots.json             #   per-spot deep-water time series (what the score engine reads)
│   ├── hrrr/{index,spots}.json + steps/fHH.json   # 10 m wind, 0–48 h hourly
│   ├── ndbc/latest.json           #   latest buoy obs + 24 h history, swell/wind-sea split
│   ├── tides/{index,<station>}.json #   8-day hi/lo + hourly curve + latest observed level
│   └── calibration/latest.json    #   per-buoy obs/model Hs ratio (rolling 14-day history.jsonl)
│
└── workers/                       # Python data pipeline (runs in GitHub Actions or any cron box)
    ├── pyproject.toml
    ├── .venv/                     # uv-managed, git-ignored
    └── nesurf/
        ├── __init__.py
        ├── common.py              # bbox, paths, HTTP session, GRIB decode, JSON writers  ← step 1
        ├── fetch_ww3.py           # GFS-Wave (WaveWatch III) deep-water swell            ← step 1
        ├── fetch_hrrr.py          # step 2
        ├── fetch_ndbc.py          # step 2
        ├── fetch_tides.py         # step 2
        ├── fetch_relief.py        # NOAA CRM 2023 source blocks for the coastal atlas
        └── field_atlas.py         # builds public/atlas/field
```

## How it is hosted

- Vercel serves the Next.js interface, prerendered reports and request-time services for accounts, buoy observations and web updates.
- Python workers publish forecast and radar data separately. See the [forecast workflow](.github/workflows/ingest.yml)
  and [radar workflow](.github/workflows/radar.yml). The web app reads public data using `NEXT_PUBLIC_CACHE_BASE`
  and `NEXT_PUBLIC_RADAR_BASE` through [the cache module](lib/cache.ts).
- With no remote base configured, the app uses the git-ignored `public/cache/`. Account storage stays private on the server.

## Run it

Alternative to GitHub Actions: `ops/ingest.sh` runs the pipeline locally and `ops/com.nesurf.ingest.plist` schedules it with launchd.

```sh
npm install            # also copies the MapLibre worker into public/vendor/maplibre (postinstall)
npm run ingest         # ww3 + hrrr + ndbc + tides + calibrate → public/cache  (needs workers/.venv)
npm run bathy          # NOAA CRM transects → data/bathymetry.json (only when spots change)
npm run verify:spots   # chart-check spots.json (add -- --apply to rewrite it)
npm run dev            # http://localhost:3000
npm test               # score-engine unit tests (vitest)
```

## Map engine

Map links open the forecast console in `components/field/FieldConsole.tsx`: the surf and snow maps, 3D seafloor and
terrain, and Storm Mode on one seven-day clock (`lib/fieldClock.ts`). It draws with WebGL 2, decodes forecast grids in a
web worker (`components/field/field.worker.ts`), and falls back to a canvas basic map or wireframe when WebGL fails.
The engine below opens for the weather map, cameras, ocean charts and other specialty links (`app/page.tsx`).

MapLibre satellite imagery with a standalone deck.gl overlay. The detailed coastal domain remains
42.80–43.60 N, −70.85–−70.20 W. The default offshore view and solver extend east to −69.45 W
(about 61 km farther offshore at 43.2 N); `data/ocean-domain.json` is the shared domain definition.

| Layer | Current implementation |
|---|---|
| Ocean floor | NOAA CRM depth tint, coastal relief and labeled isobaths. Detailed coastal cells are retained; offshore uses the existing regional 0.02° CRM grid. Interpolation is not additional surveyed resolution. |
| Swell | Solver v3: metric fast marching, linear dispersion/shoaling, JONSWAP bottom friction and depth cap. 16 decoded samples reconstruct phase/height and 4 reconstruct geometry. Crest width/color encode modeled local significant height (Hs); premultiplied blending preserves the palette. |
| Wind sea | Faint short WW3 wind-sea direction trails, separate from swell crests. |
| Shoreline | One continuous wind-colored path per connected coastline. OSM beaches and reviewed imagery traces define the common ocean mask; no domain perimeter is treated as a beach. |
| Annotations | Stable selection ring, buoy status, collision-managed spot labels, forecast drawer, radar and spectra cards. Offshore/Coast framing, pause control, and a collapsible height key. |

Animation is accelerated 20×, with representative crest spacing adjusted to zoom. Width is a visual
encoding of Hs, not a wave's physical footprint. The shader uses the local height field, including shoaling
and breaking loss. It does not replace the spot-level estimated surf-face calculation.

The drawer starts closed to expose the ocean and opens on spot selection. Forecast-time changes use the
labeled slider; clicking the illustration does not scrub time. Hidden tabs and reduced motion stop animation.
Static deck layers are reused; animation updates are limited to 30/s and rendering density to 1.5 device pixels
per CSS pixel. Development-only `?perf=1` reports layer-update CPU time, excluding GPU work.

See [forecast contract](docs/forecast-model-contract.md), [offshore audit](docs/offshore-audit.md),
[shoreline display](docs/shoreline-display.md), and [wave profile](docs/wave-profile.md).

## Workers — quick start

```sh
cd workers
uv venv .venv && uv pip install -p .venv/bin/python -e . 
.venv/bin/python -m nesurf.fetch_ww3 --hours 0:168:3        # full 7-day run (~57 requests)
.venv/bin/python -m nesurf.fetch_ww3 --hours 0:24:6 --source aws
```

Data sources (verified reachable 2026-09-21):

| Layer | Source | Access |
|---|---|---|
| Swell (WW3 / GFS-Wave) | `gfswave.tHHz.atlocn.0p16.fFFF.grib2` — NOMADS + AWS `noaa-gfs-bdp-pds` mirror | NOMADS `filter_gfswave.pl` subregion (~1–15 KB/step) or AWS `.idx` byte-range |
| Wind (HRRR) | `hrrr.tHHz.wrfsfcfFF.grib2` — NOMADS `filter_hrrr_2d.pl` subregion (~160 KB/h) or AWS `noaa-hrrr-bdp-pds` `.idx` | 10 m U/V + gust, 0–48 h hourly, resampled from 3 km Lambert to 0.03°/0.05° lat-lon |
| Buoys | `https://www.ndbc.noaa.gov/data/realtime2/<id>.txt` + `.spec` (swell / wind-sea split) | 44097 · 44008 · 44013 · 44098 · 44090 · 44007 (waves only on :20/:50 rows); 44018 & 44005 are 404 |
| Tides | `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter` predictions `interval=hilo` + `interval=h` (reference stations only; subordinates get a cosine curve from hi/lo) + `water_level` latest | station ids in `data/spots.json` |
| Bathymetry | NOAA CRM vol. 1 (Northeast), 3″, `https://www.ngdc.noaa.gov/thredds/dodsC/crm/crm_vol1.nc` OPeNDAP | per-spot 3 km transects → slope, profile, sandbar flag |
| Land mask | `global-land-mask` (GLOBE 1 km) | shoreline normal, shadow ray-casting, wind-raster paint mask |
| Geocoding | OSM Nominatim (1 req/s) | spot coordinate check only |

## Field atlas and checks

The console's elevation scenes in `public/atlas/field/` are committed geometry, not forecast data. Rebuild them from
`workers/` only when breaks, mountains or relief sources change. `PATH` is a local cache directory.

```sh
.venv/bin/python -m nesurf.fetch_relief --cache PATH                  # byte ranges of NOAA CRM 2023 around each break
.venv/bin/python -m nesurf.field_atlas --cache PATH --coast --regional --lifts lifts.geojson --peaks
```

`--coast` builds each break's seafloor from `PATH/crm_2023.tif`, `--regional` the overview, `--lifts` mountains with
report pages (lift lines from the OpenSkiMap `lifts.geojson` export) and `--peaks` the other mountains. A mountain uses
`PATH/<mountain-id>.tif` (NH GRANIT 2022 bare earth, EPSG:3857) when present, otherwise AWS Terrain Tiles. No script
fetches the GRANIT files.

Run the checks from the repository root. The browser checks need a running dev server or preview:

```sh
npx tsx scripts/check-field-atlas.ts                                  # decode and validate every atlas scene
npx tsx scripts/check-field-runs.ts <snow root> <ww3 root>            # or one base URL of the data site
node scripts/check-field-ui.mjs http://127.0.0.1:3000 [--sweep] [--layers]   # console journeys, screen sizes, layers
node scripts/check-surf-forecast.mjs http://127.0.0.1:3000            # surf cards, energy and hour controls on a phone
```

The browser checks use Chrome, or the browser in `CHROME_PATH` or `WEBKIT_PATH`. `check-surf-forecast.mjs` accepts only a
local preview. `check-field-ui.mjs` also accepts `https://ne-surf.vercel.app`, and `SNOW_DIR` and `WW3_DIR` serve local
forecast files to it before publication.
