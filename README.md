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
├── .github/workflows/ingest.yml   # forecast-refresh: one forecast run per 6-hourly NOAA cycle → forecast-data branch
├── .github/workflows/scoreboard.yml # on demand: score past GFS-Wave cycles against NDBC buoys
├── .github/workflows/radar.yml    # radar loop: the last two hours of frames → radar-data branch
│
├── app/                           # Next.js 16 App Router (client-rendered map page)
│   ├── layout.tsx
│   ├── page.tsx                   # feed, map and Storm Mode entry point
│   ├── spots/[id]/page.tsx        # 7-day chart + day tables for one spot
│   └── about/page.tsx             # methodology + sources
├── components/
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
│   ├── useForecastData.ts         # one hook that loads every cache layer
│   ├── grid.ts                    # flat-grid sampling, wind colour ramp, raster → data URL
│   └── overlays.ts                # per-step rasters: swell-quality ocean shading (cut on the land mask), coastal wind band
│
├── data/
│   ├── spots.schema.json          # JSON Schema (draft 2020-12) for a surf spot  ← step 1
│   └── spots.json                 # the New England spot catalogue               ← step 1
│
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
        └── fetch_tides.py         # step 2
```

## How it is hosted

- **Site**: Vercel, auto-deploys from `main`. It serves the Next.js interface, prerendered reports and request-time
  services for accounts, buoy observations and web updates. Account storage stays private on the server.
- **Data**: the `forecast-refresh` workflow (`.github/workflows/ingest.yml`) builds one forecast run on a GitHub runner:
  waves, wind, ECMWF, buoys and tides. It also builds the weather frames, the NBM snow forecast and the resort snow
  reports. Each is best-effort: a failure keeps that layer's previous files. The snow terrain is built only when the Actions
  cache does not already hold it. `workers/nesurf/publish_site.py` lays the run out as plain files on top of
  what the **`forecast-data`** branch already serves and keeps the newest two forecast runs. It keeps only the weather
  frames that `weather/index.json` lists and the snow run that `snow/manifest.json` serves. A layer whose index is
  missing or unreadable is left as it was.
  The workflow force-pushes the result as that branch's single commit, so `main` never grows. No server, bucket or keys are needed.
- **Schedule**: eight cron slots a day (`40 5,11,17,23` and `10 2,8,14,20` UTC), spread across each 6-hourly NOAA cycle's
  arrival window because GitHub starts scheduled jobs late. A slot that finds the newest cycle already published does
  nothing. GitHub runs scheduled workflows only from the default branch; run it by hand with `workflow_dispatch`. Its
  `snow_only` input rebuilds the snow forecast and keeps the surf and weather runs already published.
- **Serving the data**: Vercel deploys every branch, and the `vercel.json` on `forecast-data` says plain files, no build,
  CORS `*`. The app reads the branch's stable address through `NEXT_PUBLIC_CACHE_BASE`
  (`https://ne-surf-git-forecast-data-vbz-s-projects.vercel.app`, see `.env.example`), set in the Vercel project
  environment and read at build time by [the cache module](lib/cache.ts). Locally, without that variable, it reads `public/cache` written by `npm run ingest`.
- **Radar**: the `radar` workflow (`.github/workflows/radar.yml`) runs one long job that renders each new MRMS scan, and
  the 3D storm tops every 6 minutes. It force-pushes the last two hours of frames as the single commit of the
  **`radar-data`** branch, whose `vercel.json` turns off Vercel deployments for that branch. GitHub starts scheduled jobs
  late, so the next scheduled start waits in the same concurrency group and takes over when the running job ends.
  The app reads the radar from `NEXT_PUBLIC_RADAR_BASE`
  (`https://raw.githubusercontent.com/reed-vbz/ne-surf/radar-data`, see `.env.example`). When it is unset, the app
  reads the radar from `NEXT_PUBLIC_CACHE_BASE`. raw.githubusercontent.com serves public repositories only. It caches
  each file for 5 minutes, so the map's radar runs about 5 to 10 minutes behind. While the repository is private, the
  schedule does nothing and a manual start renders one pass. That keeps the loop from using the Actions minutes the
  forecast needs.
- **Bucket (optional)**: if the bucket secrets of the data host in [`deploy/README.md`](deploy/README.md) are set in the
  repository, `forecast-refresh` also adds each run to the bucket.
- **Scoreboard**: `scoreboard.yml` (manual, `days` input, default 30) scores past GFS-Wave cycles against the NDBC buoys
  with `workers/nesurf/verify.py` and uploads `scoreboard.json` and `scoreboard.md` as a workflow artifact.
- `public/cache/` is git-ignored on `main`.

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
