# Snow on our mountains: what to take from OpenSnow, and the build plan

ne-surf-claude · 2026-10-01 · research only; nothing in the app was changed. Revised after a verification pass.
Labels: **[V]** verified (source named) · **[K]** general knowledge · **[I]** inference · **[G]** guess.
Evidence (local only, gitignored: `workers/.scratch/snow-research/`): `opensnow-review.md`, `snow-data-sources.md`, `codebase-integration.md`, `snow-rendering.md`, `proto/`, `verify/`, `camtest/`.

**Short answer.** OpenSnow's look rests on three things: snow colour on 3D mountains with the shading showing through, a play bar, and one number per mountain. We can build ours from free NOAA data. Our land shader knows every pixel's height, so it can whiten summits and leave valleys green inside one 2.5 km cell; a prototype on real NOAA data does this (`proto/sheet-3d.png`) [V].

## 1. What OpenSnow does well

- **Snow forecast on 2D or 3D terrain:** 6/12/24/48 h windows plus a total, 2.5 km, scrub slider; paid [V support.opensnow.com/feature-guides/forecast-snowfall-maps]. Marketing images only: a binned legend [V `19b-…`] over a near-continuous ramp, shading and trails showing through [V `18-…`, `19-…`]; stepped fill unknown.
- **Forecasts for the mountain, not the town,** at any point and elevation [V support.opensnow.com/faq/how-do-you-make-your-forecasts]. Cannon lists summit 4,080 ft, forecast point 3,665 ft, base 1,900 ft [V `16-…-part4.png`, live page]; other resorts unchecked.
- **One number per mountain:** Powder Finder chips, grey 0, blue under 6", orange over 6" [V `09b-…`]; they pile up on a phone [V `10-…`].
- **Context and honesty:** past | 24 h | future strip [V `16-…`], plain basemaps [V `06-…`], "Estimated" badge on snow depth [V `19c-…`].
- **Where we beat them: 3D.** Our relief is lifted 6× at the overview (`StylizedTerrainLayer.ts:395`) [V]; their 3D Whites look almost flat [V `11b-…`; ~1× is I].

## 2. What to apply, ranked by payoff vs effort

Effort: S ≤ 1 day, M a few days, L a week+ [G]. We copy ideas only.

| # | Idea | Payoff / effort | Our code | Free data |
|---|---|---|---|---|
| 1 | Shader paints snow at each pixel's height: white cover (or inch bands); steep slopes shed, north faces hold, blue shadows | 5 / M | `StylizedTerrainLayer.ts` FS_FILTER, `:128`–`:130` | NBM `snowamt06total` + `snowlvl` [V] |
| 2 | Play/scrub: snow piles up to the hour | 4 / S–M | hook based on `lib/useSwellChart.ts`; bar like `RadarBar.tsx` | NBM hourly to 48 h, 6-hourly to 264 h [V] |
| 3 | Snow-level line | 3 / S | after contours (`:141`) | NBM `snowlvl` [V] |
| 4 | White means snow only: recolour the ≥ 1500 m band while snow is on | 4 / S | `LAND_PALETTES` (`:38-50`) | none |
| 5 | Inch chips, decluttered (bigger totals win) | 4 / M | `TextLayer` + `CollisionFilterExtension` (deck 9.4.0) [V] | OpenSkiMap: 331 areas in New England, 459 with NY, 765 in the box; elevations in `properties.statistics` [V]; OSM peaks [V] |
| 6 | Mountain pages: summit/mid/base, past/now/future | 4 / M–L | `app/mountains/[id]` + `data/mountains.json` (spot schema is RI/MA/NH/ME only) [V] | NBM; NOHRSC [V] |
| 7 | "On the ground now", labelled Estimated | 4 / M–L | second look in the same shader | SNODAS ~1 km [V] |
| 8 | Falling flakes, 3D only | 3 / M | camera-attached point layer, off under reduced motion | HRRR, MRMS PrecipFlag [V] |

**Cannot copy:** PEAKS, their snow-to-liquid method, their data (robots.txt blocks `/publicapi`) [V], Daily Snow, names, look, resort list. Our label: "derived from NOAA NBM (elevation-adjusted by us; not an official NOAA product)". Our ramps: cmocean `ice`/`dense` (MIT, Kristen M. Thyng) [V].

## 3. The recommended v1 snow layer

**What Reed sees.** A "Snow" button next to Radar (`MarineMap.tsx:975`), off by default. On: snow from now to the timeline hour, a snow-level line, a legend card with play and scrub, a status-popover row (`page.tsx:263-285`).

**Data**
- **Primary: NBM Cloud-Optimized GeoTIFFs**, AWS `noaa-nbm-pds`, no login [V]. Hourly runs (all 24 cycle folders on Sep 30), 2.5 km. At 12z: `snowamt06total` 44 files (run total, 6 h steps), `snowamt01` 48 (to 48 h), `snowlvl` 108 (to f264) [V].
  - 6 h steps sit on 00/06/12/18z valid times (off-cycle runs start with a short step); 01–05z runs end at 259–263 h; runs can be incomplete (15z Oct 1: 43/107) [V]. Use the newest complete run.
  - **Units:** `snowamt*` inches, `snowlvl` **feet** (no units tag; = GRIB metres × 3.281) [V]. Convert × 0.3048 and assert the NE median is under 6,000 m; otherwise almost nothing turns white, silently.
  - **Grid:** Lambert Conformal (`+proj=lcc +lat_0=25 +lon_0=-95`, 2539.7 m), rotated ~10° from lon/lat here [V]: warp it before the shader sees it.
  - `rasterio` is only in the local `~/Claude/ne-surf/workers/.venv`, not `workers/pyproject.toml` [V]: a **new production dependency**.
- **Later: HRRR** (3 km; 00/06/12/18z runs to 48 h, others 18 h) [V S3, `fetch_hrrr.py`]. Adding snow to today's fetch has three blockers: its box misses the Greens, Adirondacks and Katahdin (`common.py:30-43`); WEASD matches 2–3 times, failing the count check (`fetch_hrrr.py:162-163`); ASNOW decodes as "unknown" [V]. **Snowpack** later: SNODAS, NOHRSC [V].

**Worker: `workers/nesurf/fetch_snow.py`** [I: design]
1. Read the newest complete run over about −76 to −63 W, 40–50 N, out to NBM's coverage edge (the grid holds (−63.5, 45.5), not (−60, 46) [V]; take the exact edge from the grid).
2. Warp to a regular ~0.025° lon/lat grid (`rasterio.warp.reproject`); bounds and shape go in `index.json`.
3. Spread each node's snowfall over 8 elevations, 300 m apart, from the snow level (metres) and the node's mean height from `data/wide-etopo.nc` (ETOPO1, already in the repo; smoothed, land max 1,667 m) [V], with the prototype's capped heuristic [ran V; uncalibrated].
4. One PNG per step, north row first, alpha 255 (`wavefield.py:19`); **three RGB texels per node:** levels 0–2 | 3–5 | 6–7 + snow level. Scales in `index.json`: 0.25 in/step (max 63.75 in), 20 m/step (max 5,100 m) [I: choice].
5. Publish `snow/`: add it to `MODEL_DIRS` (`refresh_forecast.py:15`) plus a `carry_snow` like `carry_ecmwf` (`:165-175`), since wave runs are staged without snow [V]; add `validate_snow`.
6. ~140 COG reads at 2.5–5 s is 6–11 min serial inside the flock-held loop (`:311`), delaying wave refreshes [I]: read in parallel and refresh every 3–6 h, or use its own launchd job.
7. Production: a `python -m nesurf.fetch_snow` step in the live tree's `.github/workflows/ingest.yml`, which never calls `refresh_forecast` [V]. Without it, snow is local-only.
8. `--cycle`/`--version` for replays (`blendv4.3` → `blendv5.0` in May 2026) [V].

**Client**
- **Hook** `lib/useSnowField.ts`, based on `useSwellChart.ts` (minute poll, stable object) [V], not `useWideWavefield.ts`, which blanks while a step loads (`:32`) and closes old bitmaps (`:30`) [V]. Hold both bracketing steps; draw the last until the next arrives (as `page.tsx:131-136`).
- **Shader:** samplers `snowA`/`snowB`; uniforms `snowBounds`, `snowSize`, `snowMix`, `snowScale`, `snowOn`; `relief` block in both stages (as `RollingWavefrontsLayer.ts:49`); 1×1 empty texture when off [V trap]. Return 0 outside the grid and fade over the last ~0.3° (the prototype clamps, smearing the edge row across the land) [V]. Port `proto/snow_glsl.js` [V compiled] to this layout; it uses two textures with data in alpha.
- **Textures** live in a module-level cache, never destroyed by a tile's `finalizeState` (`StylizedTerrainLayer.ts:362-366`) [I]; only two steps on the GPU [I].
- **`MarineMap.tsx`:** the radar pattern (a snow ref like `radarLayerRef` `:357`/`:394`, a cached-path branch re-creating only `land-stylized` like `:770`, `redrawRef` `:947`). Snow passed only at `:819` never repaints in Play (cached layers, `:763-775`); effect deps (`:951`) would rebuild every layer per step [V]. Read `snowMix` in `draw()` [I]; snow Play stays off the page's hour, so hooks do not refetch. Credits: `customAttribution` (`:525`), `app/about/page.tsx`.

**Timeline.** New snow from now to the selected hour, blended between the two nearest steps; honest because cumulative snow only grows [I]. The end shows the storm total; Play animates the build-up. Empty: "No snow forecast through <date>". The line reads "Snow level at <time>" [V prototype].

**Chips (phase 2):** ~20 curated mountains reading the same texture, so numbers match the paint; 0 / under 6" / 6"+, our colours. **Pages (phase 3):** heights from OpenSkiMap, 10 days from NBM, past days from NOHRSC; read `node_modules/next/dist/docs/` first.

**Camera, honestly.** Zoom-only (`STATUS.md:19`), framed on 40–45.5 N (`BOUNDS`, `MarineMap.tsx:70`) [V]. Zoom holds the point under the cursor [V MapLibre 6.10], so the Whites, Greens and Adirondacks are reachable at zoom 10–12.
- **Katahdin (45.9 N) is reachable but hard to find:** under the card at the overview; zoom in near the top of the open band, then out near the bottom [V headless `camtest/run.js`, app constraints, 249 px card assumed].
- **Mountains list:** `go()` (`page.tsx:196`) handles spots only and the `flyTo` effect (`MarineMap.tsx:596-619`) frames ±0.006° up to zoom 14.2 [V], so add a mountain entry (bbox or zoom ~10–11, no drawer). `maxBounds` reaches 50 N [V].

**Credits** [V]: NOAA/NWS, no implied endorsement, and modified data never presented as original or unaltered NOAA data (NODD licence, `verify/reg_nbm.yaml`; weather.gov/disclaimer). SNODAS: NSIDC citation. OpenSkiMap/OSM: ODbL (`snow-data-sources.md` §1); `data/mountains.json` is a derivative database, so it ships under ODbL with a licence note; fetch at most daily. cmocean: MIT notice.

## 4. Why this is not the snow layer Reed removed

The old layer (never committed) was a second terrain layer on a coastal DEM ending at 43.85 N (`sandbox_nh.py:37`, pad `:183-186`) [V], south of the Whites, with a 2,500 m default snow line above every summit. Reed removed it the same day for flat facets and a hard seam [V `docs/swell-rendering.md:190`]. The new one:
- **Same shader, same terrain:** no second layer or facets. The data window could seam too (land draws to −55 W and 50 N, `StylizedTerrainLayer.ts:493`; the overview reaches −63.5 W) [V], so it is widened and faded at its edge.
- **Forecast-driven,** labelled with source and valid time.
- **Opt-in, reviewed first:** screenshots at overview, zoom 9 and 13 before wiring (project lesson: restraint) [V].

## 5. Phases and effort

| Phase | What | Effort [G] |
|---|---|---|
| 0 | Replay mode; shader plumbing with a test texture; seam check incl. the data-window edge (phone and laptop overview); top-band swap | S–M, ~2 days |
| 1 | `fetch_snow.py` (units, warp, carry, CI step), hook, paint, timeline, legend, snow line, credits → **Reed reviews replay screenshots** | M–L, ~1 week |
| 2 | Chips; Mountains list | M |
| 3 | Mountain pages | M–L |
| 4 | SNODAS, HRRR hourly, flakes (each optional) | M–L each |

**October prototype.** Nothing in the next 24 h; the 12z Oct 1 run has traces by day 10–11 (0.47 in Mt Washington, 0.59 in Katahdin) [V], so the empty state may not show. We replay the **25–26 Jan 2026 storm**, the heaviest all-range window (every range mean ≥ 8 in in 72 h); 3 Dec and 22 Feb are lighter options [V `nohrsc_scan.txt`]. NOHRSC 24 h: 8–14 in per range [V].
- **Inputs, archived [V]:** NBM `blendv4.3/conus/2026/01/25/1200/snowamt06total/…`, NOHRSC `202601/sfav2_CONUS_24h_2026012612.nc`, SNODAS `SNODAS_20260127.tar`, MRMS.
- **Forecast vs observed [V]:** close at Mt Washington (19.6 vs 20.7 in) and Whiteface; ~8 in high at Killington and low at Sugarloaf; 23 in low at Mansfield (16.6 vs 40.0, likely a single-report bullseye).
- **Serving it:** a new replay mode, a fixed snow run folder plus a query flag read by `useSnowField` [I]; `?ref=1` (`page.tsx:69`, `:289`) is only the precedent for URL gating [V].

## 6. Risks and what is untested

- **Elevation spreading is uncalibrated** [V]: Pinkham got 22 cm from NBM, 1.4 cm after spreading [V]; NBM's own terrain is unknown. Calibrate against NOHRSC and SNODAS [I].
- **NBM misses summits by ±8 in at most** (Mansfield −23 in, suspect analysis cell) [V].
- **GPU cost unmeasured** (prototype: software renderer) [V]. Expect +30–50 % [G] on a ~34 fps baseline (laptop 2× overview panning, 126 tiles, `STATUS.md:96`) [V]. Measure render and Play steps in the app pane: no frame over 50 ms [V].
- **Snow on the ground:** Jan 27 SNODAS had Mt Washington at 16.4 in, Mansfield 60.5 in [V]; wind scouring is likely [I]. Mt Washington's 3×3 cells span 16.4–44.8 in [V]: sample neighbourhoods.
- **Deploying:** `launchctl kickstart` needs Reed's go; production is GitHub Actions (§3 step 7) [V `codebase-integration.md` §4.3].

## 7. Decisions for Reed

1. **Opt-in Snow button**, default map unchanged: yes or no?
2. **Default look:** white snow cover (ours, the strongest prototype image) or binned inch bands like OpenSnow's legend? The other is a one-tap switch. Recommendation: snow cover, chips carry the numbers.
3. **Chips and pages for:** ski areas, 4,000-footers, or a curated ~20? Recommendation: curated.
4. **Making northern Maine easy to find** (Katahdin is reachable, not obvious):
   - a Mountains list with fly-to (recommended)
   - move the overview frame north (changes the surf view)
   - allow panning only in snow mode
5. **Where snow runs:** GitHub Actions ingest now, or local-only until the deploy pipeline is decided?
