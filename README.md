# ne-surf — New England surf forecast (open source)

**Live:** https://ne-surf.vercel.app · **Source:** https://github.com/reed-vbz/ne-surf

Free, open-source regional surf forecast for RI · MA · NH · ME.
Bounding box: **40.0°N–45.0°N, 72.5°W–66.0°W**.

## Folder layout

```
ne-surf/
├── README.md · LICENSE (MIT)
├── ops/                           # ingest.sh + launchd plist for a local 4×/day schedule
├── .github/workflows/ingest.yml   # cron: run the Python workers 4×/day, commit the JSON cache
│
├── app/                           # Next.js 16 App Router (client-rendered map page)
│   ├── layout.tsx
│   ├── page.tsx                   # the map + ranked list + spot panel + timeline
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

Design rule: **Python writes small static JSON; Next.js only reads it.** No database, no
server-side model parsing at request time, so the whole thing hosts free on Vercel/Netlify
and the workers run free on GitHub Actions.

## How it is hosted

- **Site**: Vercel, auto-deploys from `main` (Next.js static build; every route is prerendered).
- **Data**: GitHub Actions cron (`.github/workflows/ingest.yml`, 4×/day after each GFS-Wave cycle) runs the workers and
  force-pushes `public/cache` to the orphan **`data`** branch as a single commit, so `main` never grows.
  The site reads the cache from `raw.githubusercontent.com/reed-vbz/ne-surf/data/public/cache` via
  `NEXT_PUBLIC_CACHE_BASE` (see `.env.example`). Locally, without that variable, it reads `public/cache` written by `npm run ingest`.
- `public/cache/` is git-ignored on `main` for that reason.
- **Accounts**: `app/api/account` keeps members and their saved places in a private Vercel Blob store. See
  [Accounts and invitations](#accounts-and-invitations).

## Accounts and invitations

Guests star spots and mountains in one browser. A member signs in with a username and password and gets the same saved
places on every device. Membership is by invitation only: there are 11 single-use invitations (slots `0` to `10`), no
public sign-up, and no email or password reset. Until someone signs in, the feed header shows **Create profile**. It and
**My feed** open the account panel, which offers **Create profile** and **Sign in**.

Production stores everything under `v1/` in the Blob store. Preview deployments and `npm run dev` write under a separate
`testing/` prefix, and those test files expire a day after their last write. Without both variables below, guest
favourites still work and signing in reports that account sync is unavailable.

### Set up accounts

1. In the Vercel project, open **Storage**, select **Create Storage**, choose **Blob**, and set its access to **Private**.
2. Select **Add a read-write token env var to this connection**. The account route reads `BLOB_READ_WRITE_TOKEN`, which
   the dashboard adds only when this option is selected.
3. Generate the account secret, at least 43 characters:

   ```sh
   openssl rand -base64 48
   ```

4. Add it to the project's environment variables as `NOREAST_ACCOUNT_SECRET` for Production and Preview.
5. Optional. To use accounts in `npm run dev`, add both variables to `.env.local`, or connect the store to Development and
   run `vercel env pull`.

Keep `NOREAST_ACCOUNT_SECRET` unchanged once members exist. Passwords, sign-ins and invitations are all derived from it,
so a new secret locks every member out and invalidates every invitation.

### Send invitations

Each invitation is a link to the site whose `#join=` fragment holds the slot and its signature. With the production secret
in your shell, print all 11 links:

```sh
NOREAST_ACCOUNT_SECRET='<production secret>' node -e '
const { createHmac } = require("node:crypto");
for (let slot = 0; slot <= 10; slot++) {
  const signature = createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET).update("invite:" + slot).digest("base64url");
  console.log(`https://ne-surf.vercel.app/#join=${slot}.${signature}`);
}'
```

Invitation `10` also has a short code for someone who will type it rather than open a link. The code is 10 letters
and digits, shown as two groups of five. Print it with the same secret:

```sh
NOREAST_ACCOUNT_SECRET='<production secret>' node -e '
const { createHmac } = require("node:crypto");
const invite = "10." + createHmac("sha256", process.env.NOREAST_ACCOUNT_SECRET).update("invite:10").digest("base64url");
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const bytes = createHmac("sha256", invite).update("noreaster:short-invite:v1").digest();
const code = Array.from(bytes.subarray(0, 10), (b) => alphabet[b & 31]).join("");
console.log(code.slice(0, 5) + "-" + code.slice(5));'
```

Send each link or code privately to one person, and keep them out of the repository. Opening a link shows **Create your
profile**. To register somewhere else, such as in the app installed on a home screen, select **Create profile**. Then
enter the short code or paste the link in **Invitation code or link**. The short code ignores capitalization and accepts
a hyphen or a space between its groups. A username is 3–30 letters, digits, underscores or hyphens, and a password
is at least 15 characters. A guest who registers can copy the places saved in that browser into the new profile. Once someone registers, that slot
is spent, and its link reports that the invitation was used and offers sign-in. The short code and the link share slot
`10`, so either one spends it.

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
