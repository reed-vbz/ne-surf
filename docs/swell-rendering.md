## Swell-chart look (2026-09-27)

The overview now reads like a forecaster's swell chart instead of streaks over the seabed (`swellChartLook.ts`):
Hs colour field (CPU canvas from the 0.25° frame: coastal gaps filled from wet neighbours, ×8 bilinear, two half-cell box
blurs, contour where the ramp stop changes), peak labels, and crest-arc glyphs at world-anchored jittered seeds re-laid per
quarter zoom. Each glyph is three arcs bowed forward along the seed's direction, fading in/out over a 3.2 s life; the arc
positions are recomputed per frame (≈ 1–2 k short paths). Direction uses the streaks' sampler (regional field inside the
domain, chart outside). The "land rectangles" were the CRM file's no-data edge, not rendering — see STATUS.

## Land-fill "blocks" over water (2026-09-26, late) — FIXED 2026-09-27 (CRM no-data edge, see STATUS)

Reed's screenshot (632 px wide, legend collapsed) shows two uniform rectangles in the exact land-fill colour
(230,235,225) over the Gulf of Maine off the Wells–Portland coast, the lower one with a coast-shaped notch; no crests are
drawn in that frame. Not reproduced on this build in ~15 views (2D and tilted, wide and 632 px viewports, several zooms).
Ruled out with evidence: the land polygon (valid, no water inside it at 0.02° sampling; CRM water cells inside the NH
region that the file calls land: 56 shoreline-fringe pixels only), the regional and ETOPO rasters (no light pixels),
deck's tessellation (deck bundles **earcut 2.2.4** nested under `@deck.gl/layers`, not the top-level 3.2.3 — tested with
that version, Web Mercator input and true-water points: 0 triangles over water, both for the single big polygon and the
split one), MapLibre `bathy` (opacity 0), storm columns (green, and stale-hidden), text backgrounds (different colour).
Hardening kept anyway: the land file is now 1° grid pieces with no holes (`workers/.scratch/rebuild_coastal_land.py`),
checked by `workers/.scratch/earcut2-check.mjs`. Lesson: test tessellation with the library version the bundle actually
uses, and never test "water" with a raw grid (inland Maine is inside the Gulf window).

## Graphic-error pass (2026-09-26, evening)

Reed sent five screenshots. Root causes and fixes, in order of impact:

1. **Coastal field chaos band / straight offshore crests stopping at a line / 3D spikes.** `refineCoastal`'s fast-sweeping
   update set `tn = Infinity` when the Godunov discriminant was negative and the causality fallback only ran for finite
   `tn`, so any cell whose two neighbours differed by more than ~s·dx was never solved. Those false dry cells formed
   columns that walled the surf zone off from the offshore anchors; travel time detoured ~1,800 s around them. Fixed in
   `lib/swellField.ts` (fallback also on `disc < 0`); regression test in `lib/swellField.test.ts` ("no false dry columns",
   fails on the old update with 174 dry strip cells). Solved cells on the NH grid 15,420 → 16,110; remaining >25 s jumps
   are all in 0–6 m water where they are physical. Offline reproduction: a vitest probe that loads `public/data/nh/depth.json`,
   the swell-chart step and the backend `f012.png` (pngjs) and runs the worker's eikonal path.
2. **Blobby Cape Cod + horizontal seam at 42°N.** `public/data/terrain/coastal-land.geojson` used Natural Earth 1:10m
   outside the ocean domain. Rebuilt (`workers/.scratch/rebuild_coastal_land.py`): CRM 90 m coastline
   (`public/data/coast-land.geojson`, −72.5…−66 × 40…45) outside the domain, the OSM complement inside it unchanged,
   Natural Earth only beyond CRM coverage, with a 0.03° overlap strip along the CRM edge. Cape Cod 98 → 3,241 vertices.
3. **Rectangular darker box around the domain.** The `ocean-tint` polygon fill (domain-shaped) is gone; the regional
   `offshore-depth` raster is now a `FeatheredBitmapLayer` (alpha fades over the outer 12 % of the image).
4. **Straight line running out to sea from Plaice Cove.** Natural Earth admin-1 lines include maritime boundaries;
   `terrain-borders` is now masked to land.
5. **Long straight lines across the water at zoom 9–13.** Tier-0 direction streaks (7 × 9 km comets) spanned the
   view; both streak tiers now fade out between zoom 8.5 and 10 (the crests carry direction there). Tier 1 is seeded over
   the domain widened by 1.2° and thinned with distance, so its density is a gradient rather than a box.
6. **Ribbon blobs on the Isles of Shoals.** `chunkShore` skips shorelines by extent (< 4 km) instead of vertex count.
7. **3D cut faces at the mesh window edge.** Displacement fades over the outer 12 % of the mesh (texCoords).

Not changed: the eikonal cusp behind each island (wavefronts meeting in the lee) is real eikonal behaviour and stays.

## 3D swell surface (preview, 2026-09-26)

`components/map/SwellSurfaceLayer.ts` — a `SimpleMeshLayer` (`_instanced:false`, mesh in **degree offsets** from its SW
corner, z in metres) displaced in the vertex shader by the same refracted travel-time phase the flat crest layer draws
(`φ = ω·(t − time·speed)/crestEvery`), amplitude `Hs/2 × 15`, capped at `0.78·depth`, Gerstner-style profile
`2·((1+cos φ)/2)^1.8` so troughs sit at z = 0 (the flat seabed/relief layers write depth there; anything below is
clipped). Shown only when the `3D` button is on, zoom ≥ 10 and the coastal field exists; it replaces `wide-swell` while
visible. The mesh covers ~1.6 × 2.4 viewports around the map centre at ~4 px per vertex (≤ ~200 k vertices), rebuilt on
`moveend` — a tilted map's `getBounds()` reaches the horizon, so never size it from the bounds. Fragment stage: flat-shaded
(no normals in the mesh), depth colour bands, crest band, breaking caps where depth < 1.3·Hs, shoreline glow by SDF.

Lesson: the coastal texture's travel time is unresolvable in a band between the surf zone and open water (cell-to-cell
jumps of several crest periods; the flat crest shader hides it through its `resolved` fade on `fwidth(phase)`). The
surface mirrors that with a `resolved` factor from the travel-time span across the 4×4 B-spline footprint (fades between
2.5 and 5 crests) — flat water there instead of aliasing spikes. That band is a property of the field, not the renderer.

## Direction streaks + coast-only crests (September 26, final of this session)

Agreed with the owner after the crest-only map still showed three mistakes (white shoreline fill, bullseyes round
islands, one direction for the whole ocean):

- **Direction streaks** (`swell-streaks-0/1`, `TripsLayer`): evenly spaced streamlines of NOAA's propagation direction
  per grid cell for the selected hour — the regional 3-hourly WW3 field (`swell` prop, primary partition) inside the
  ocean domain, blended over a 0.2° collar into the global 0.25° chart (dominant component) outside. Two seed tiers
  (0.42° everywhere, 0.09° inside the domain from zoom 7). Short streaks (7 points) move along the lines at a constant
  screen speed (~40 px/s at any zoom); the legend says motion shows direction, not wave speed. Colour = Hs on the legend
  anchors. Direction is exact per cell by construction and changes with every forecast step.
- **Crests only near the coast**: the single refracted field fades in from zoom 8, fades out beyond 12–30 km from the
  shoreline, and fades wherever the local propagation (∇t in screen space) turns more than ~75° from the frame's
  incoming direction, which removes the rings in island lees. The whitewater fill and the foam outline are gone.
- The wind ribbon skips islets and ledges (< 300 shoreline vertices, ~6 km), which had become coloured blobs.

## Default reset to one clean crest system (September 26, later)

The owner judged the multi-train picture worse than the single field, and it was: four full-strength crest systems
and 13 px crest spacing read as a tangle. The default is back to the single backend eikonal field with the coastal
continuation (the "origin fix" look), one octave sparser (`crestLod` uses 13 − zoom) and thinner (half-width
0.35 + 0.26·√ft px), with lower opacity at the overview. `?phase=trains` and `?phase=local` remain available for
comparison; nothing else from the later work (stale-data handling, refresh pipeline, foam line, radar toggle) is lost.

## Wave trains: no-sacrifice architecture (September 26, `ne-surf-claude`, default mode)

The three earlier approaches each gave something up: the least-squares potential of the dominant component looped
where trains switch; one representative direction per frame lost NOAA's spatial variation; per-cell plane waves
could not refract. The train architecture keeps everything by solving one field **per NOAA partition**
(swell 1–3 and wind sea, from the global 0.25° frame in `/cache/ocean`):

1. `lib/swellTrains.ts` — `cropOceanFrame` gives each partition as a grid; `trainGrid` attaches ETOPO depth (deepest
   water in the cell footprint, since NOAA's own mask decides what is water); `deepPotential` fits the least-squares
   travel-time potential on the **whole** train with 5×5 energy-weighted direction smoothing and keeps only the
   deep-water values (≥ 80 m). Within one train the direction field is smooth, so the fit follows NOAA cell by cell
   without loops; a loop guard (median angle between ∇t and NOAA's direction > 25°) falls back to a plane wave.
   Fitting the whole train, not just its deep cells, matters: deep cells alone split the Gulf of Maine basins from
   the Atlantic into components with unrelated time origins.
2. Worker (`lib/swellField.worker.ts`, `trains` request): per train the shelf is re-solved by the eikonal on the
   ETOPO grid (`refineCoastal` with anchors at ≥ 80 m taken from the potential), then the coast on the 185 m CRM grid
   (anchors from the deep potential, rim from the shelf solution). Solved fields get a one-cell wet-weighted
   Gaussian to remove first-order sweeping ripple. A dominance texture holds the per-cell maximum Hs over trains.
3. Rendering: one `RollingWavefrontsLayer` per train (same toon shader), its own celerity (ω = 2π/Tp of the train)
   and a period tint (wind sea white, mid cyan, long-period blue). Offshore, a train's alpha scales with its share of
   the dominant Hs — sharp at the overview (only the strongest system per area shows), soft close in; inside the
   coastal domain all trains draw, because crossing systems are the real picture at the beach.
   `?phase=eikonal` and `?phase=local` keep the two earlier single-field modes for comparison.
4. Data: the refresh pipeline now runs `wide_wavefield` per run (its geometry texture supplies shelf depth and the
   shoreline distance), swaps the global ocean frames into the cache root atomically after each publish (they are
   ~750 MB per cycle, too big to copy per run), and fetches MRMS storm cells as an independent product.

What is still approximate: the offshore direction inside one train is the least-squares fit (median disagreement
with NOAA is printed per train in the legend, typically 7–20°); the potential is fitted at 0.25° so the shelf
eikonal starts from a 28 km-scale phase; Hs is NOAA's per cell (γ·h capped, shoaled on the CRM grid), never
invented. The legend lists every drawn train with period, direction, maximum Hs and fit quality.

## Local directional phase mode (September 26, `ne-surf-claude`)

Requested after the origin fix: draw crests from the raw NOAA field rather than a travel-time texture. Two facts
shaped the implementation. The concentric loops came from the least-squares potential, not from the eikonal (which
was already the offshore source at that point), and a single global plane-wave phase `k·d(x)·x − ωt` with a
spatially varying `d` is not a phase function: its gradient carries a term `(∇d)·x` that grows with distance from
the reference point, which is exactly what produces Moiré. The mode therefore works per cell, the way wave textures
are blended in real-time ocean rendering:

- `lib/swellField.ts` `encodeLocalField` packs each NOAA 0.25° cell (and the SWAN nest when exact) into two
  textures: FROM bearing (16-bit) + Hs, and Tp (16-bit) + cell depth. The last empty cell before a coast copies its
  nearest wet neighbour, matching the backend's one-cell carry.
- `components/map/shaders/wavefront-local.frag.glsl`: each of the four cells around the pixel is a plane wave
  `φ_c = k_c·d_c·(x − x_c) − ω_c·t` referenced to its own centre (`k_c` from the dispersion relation at the cell
  depth, `d_c` the reversed bearing, `ω_c = 2π/Tp_c`). The cells are blended as phasors `Σ w_c e^{iφ_c}`; the
  argument is the drawn phase and the modulus (coherence) fades crests where neighbouring trains disagree, so
  disagreement produces a soft gap, never a jagged mesh. Anti-aliasing uses the analytic pixel phase
  `k·(metres per pixel)/crestEvery` — no `atan2` wrap issue. Cel bands, foam line and shore taper are the same as
  the eikonal shader; depth for the foam comes from the backend geometry texture.
- `RollingWavefrontsLayer` takes `mode: "local"` with `periodImage` / `coastalPeriodImage` bindings; the map uses
  the local mode by default and `?phase=eikonal` restores the travel-time field. The legend line `data-line="phase"`
  says which is active.

What the local mode gives up, stated in the legend: refraction. A plane wave cannot bend, so crests follow NOAA's
0.25° direction to the shore and only the wavelength shortens with cell depth. The eikonal mode keeps the
bathymetric bending; both stay selectable so the two can be compared on the same frame.

## Offshore source of truth: the backend eikonal (September 26, `ne-surf-claude`)

**Bug.** The offshore crests were level sets of `lib/continuousSwell.ts`, a least-squares potential fitted to the
NOAA direction field. That field is not curl-free, so the potential could close level sets on itself: concentric
loops offshore and crests that appeared to radiate out of bays instead of arriving from the open sea.

**Fix.** `useWideWavefield` (`/cache/wide-wavefield/index.json`, produced by `workers/nesurf/wide_wavefield.py`)
now feeds `wide-swell` directly: a metric eikonal on the ETOPO1 water mask with plane waves injected from the
deep-ocean boundary along NOAA's energy-weighted incoming direction. Level sets of a boundary-driven arrival time
cannot close, so every crest propagates from offshore toward the coast. The client worker no longer solves the wide
field (`wantWide: false`); it solves only the coastal continuation (SWAN nest when exact, else the CRM refinement),
anchored to the backend travel time sampled with a wet-weighted cubic B-spline (`boundary` in the request), so the
coastal collar joins one field to itself. The toon/foam fragment shader is unchanged.

Two backend changes were needed to make that usable: the solver picked only the `swell1` partition, which this run
lacks across most of the Gulf of Maine, leaving the whole Gulf dry — it now takes the dominant component per cell
(three swell partitions or wind sea), as the offshore chart does; and NOAA's last cell before every coast is missing,
so the nearest modelled Hs/Tp is carried at most four ETOPO cells (≈ one NOAA cell) to the shoreline (the eikonal is
solved to the shore regardless). Encoding step raised from 16 s to 10 s of travel time (max frame ≈ 401 000 s).
Direction and period remain one representative incoming train per frame; Hs is NOAA's per cell. The legend prints
the source, the train's direction/period and `REFERENCE FRAME` when the nearest frame is not the map time
(`data-offshore-source="backend-eikonal"`, `data-offshore-exact`).

## Stylized diorama pass (September 26, `ne-surf-claude` snapshot)

Built in a snapshot of the tree (`work/ne-surf-claude`, preview on port 3002) because a second agent was editing
`work/ne-surf` at the same time. Local only; nothing pushed.

1. **Purge.** The streamline `PathLayer` and the `groundswell` `TripsLayer` are gone (already removed in the source
   snapshot); `RollingWavefrontsLayer` is the only swell visual.
2. **Cel-shaded crests** (`components/map/shaders/wavefront.frag.glsl`, rebuilt into `generated.ts` by
   `scripts/build-wave-shaders.mjs`). The eikonal travel-time phase is unchanged. `crestAt` now measures
   |2 sin(φ/2)| against a hard band edge with a one-pixel `smoothstep` anti-alias (no gaussian falloff): each crest is
   a solid stripe plus an equally hard outer rim. Colour is four flat steps at the legend anchors (3, 6, 10, 16 ft).
   Breaking uses `step(depth − 1.3·Hs)`: the break line is drawn as a 3 px solid white outline (a contour of
   depth − 1.3·Hs, anti-aliased over one pixel) with a cyan glow rim; inside the zone the crests turn near-white.
3. **Buoy pings.** Active NDBC stations (`ok`) get a `buoy-pings` `ScatterplotLayer`: a stroked ring whose radius grows
   6 → 30 px and fades out on a 2.4 s cycle, each station phase-offset by a hash of its id; the core dot is a brighter
   green. Stale/unavailable stations stay grey and do not ping. The ring is re-cloned per animation frame.
4. **Topographic snow** — REMOVED the same day at the owner's request (flat-shaded facets and a hard DEM-bbox seam in top-down view); the notes below describe the deleted layer. (`components/map/SnowTerrainLayer.ts`, deleted.) A deck.gl `TerrainLayer` on the region's Terrain-RGB
   DEM tiles (`/tiles/nh-dem`, the same tiles MapLibre's hillshade reads) with a shader injection on the mesh sublayer:
   `vs:#main-end` exports the raw mesh elevation (metres) and world xy; `fs:DECKGL_FILTER_COLOR` paints four flat green
   steps by elevation, an ice fringe 40 m below the snow line and solid white above it, discards sea cells (z < 0.5 m)
   and fades to transparent over 0.08° inside the DEM bbox so no rectangle shows. `TerrainLayer` forwards only the
   sublayer class from `_subLayerProps.mesh`, so the configuration is captured in a memoised subclass. The snow line is
   a display setting (`?snow=<m>` or `NEXT_PUBLIC_SNOW_LINE_M`, default 2500 m): no forecast freezing level is
   ingested, so September New England stays snow-free unless you ask for a lower line. Opacity ramps in from zoom 7.5.
5. **Volumetric storm radar (opt-in: the `Radar` button; the snapshot is fetched only while it is on).** `workers/nesurf/fetch_storms.py` pulls the latest NOAA MRMS `EchoTop_18` (18 dBZ
   echo-top height, km) and `MergedReflectivityQCComposite` (dBZ) from the public `noaa-mrms-pds` bucket, checks the
   two timestamps agree within 5 min, crops to the overview bbox, block-reduces to 0.05° cells (max) and writes
   `public/cache/storms/latest.json` for cells ≥ 18 dBZ (`[lon, lat, echo_top_m, dbz]`). `lib/useStorms.ts` reloads it
   every 5 min and blanks cells older than 2 h (the label stays). `storm-columns` is a `ColumnLayer` of hexagonal
   prisms extruded to the echo-top height with flat toon colours by reflectivity. MRMS publishes no cell motion, so
   the cells are a snapshot and the map does not animate drift; column height is the 18 dBZ echo top, not cloud top.
   The worker is not yet wired into the refresh loop or CI — run it by hand:
   `cd workers && PYTHONPATH=. .venv/bin/python -m nesurf.fetch_storms`.
6. **3D button.** The map keeps its top-down default; the `3D` button tilts to 55° (`maxPitch` 60) so the relief and
   the storm prisms read as a diorama. Rotation stays disabled.

The legend gains `Radar · …` and `Terrain · …` lines (`data-line="radar"` / `"terrain"`).

## Worker field, composite streamlines and the refined SWAN nest (September 26)

**Audit before the change.** The runtime layer list showed the fitted travel-time contours (`wide-swell`,
RollingWavefrontsLayer at opacity 0.8) drawn at every zoom as 2–6 px bands, 113 sparse WW3 streamlines
underneath, a separate 0.05° SWAN-parent streamline set that replaced them inside a rectangle above zoom 7.5,
the 140k-vertex wind ribbon at all zooms (a 2 px per-vertex-coloured path that rendered as two parallel
green/pink bands and collapsed into blobs at the overview), and the SWAN nest (valid 03 UTC) blended in for a
06 UTC map time with no reference marker. `continuousSwell` itself was cheap (all three solves finished inside a
134 ms test run) but ran on the map thread inside `useSwellChart`/`useSwanPreview`, re-ran every minute on the
index poll, and `alignCoastalPhase` read the textures back through a canvas. Long tasks on a fresh load added
up to ≈3.5 s in the first five seconds; ≈0.5 s recurred every 60 s.

**What runs now.**

- `lib/swellField.worker.ts` (a module Web Worker, `new Worker(new URL(...), import.meta.url)`) receives the
  NOAA WW3 0.25° chart, the SWAN parent and nest grids and the CRM depth grid and returns transferable
  `ImageBitmap`s plus streamlines. The map thread only uploads textures. `useSwellChart` keeps the previous grid
  object when the frame file is unchanged, so the minute poll no longer recomputes anything.
- `lib/swellField.ts`
  - `compositeField`: one direction field, SWAN nest (0.005°) → SWAN parent (0.05°) → WW3 (0.25°), each finer
    source weighted 0→1 across a geographic collar inside its own domain, so nothing ends on a rectangle.
    Directions are NOAA "from" bearings converted to propagation vectors; circular means; opposing trains
    return no sample.
  - `tieredStreamlines`: RK2 integration with a step of ≈0.45 source cells (300 m – 9 km), Jobard–Lefer occupancy
    so lines stay evenly spaced instead of piling up where they converge, three seed tiers (WW3 domain / parent /
    nest) that own rank ranges. The renderer keeps `rank < (zoom − 4.5)/6` (minimum 0.15), so the overview is
    sparse and long, and density rises with zoom. Colour = peak period (white ≤ 6 s wind sea → cyan 10 s → blue
    ≥ 13 s groundswell), width = Hs. Comets on the same paths drift at 0.9× at the overview and up to 3.6× close in.
  - `refineCoastal`: the SWAN nest re-solved on the CRM bathymetry at 1/600° (≈185 m). Cells deeper than 25 m
    and the grid rim keep the SWAN travel-time potential; shallower cells get the eikonal arrival time
    |∇t| = 1/c(h, Tp) by Gauss–Seidel fast sweeping, i.e. refraction and slowing on the fine depth. Wet/dry follows
    the CRM grid (true shoreline) where it exists; SWAN values reach cells the 500 m nest left dry through a
    ≤ 2-cell nearest-wet fill inside the nest domain only. Heights are SWAN's, capped by γ·h = 0.78·h. A unit
    test checks that rays on a sloping beach turn toward the shore normal while the deep-water direction is kept.
  - `phaseOffset` aligns the coastal and wide textures on the nest rim from the raw arrays (no canvas readback).
- The animated crest system (`wide-swell`) is the wave visual at every zoom (45 % strength at the overview, full
  from zoom 8, spacing follows zoom). The evenly spaced streamlines are static direction guides shown only at the
  overview and gone by zoom 8, so the two orthogonal families never plaid; there are no particle trails. The shader
  taper was loosened (`smoothstep(−60, 40 m)` on the shoreline distance, water weight 0.02–0.35) so crests run to
  the land mask instead of stopping a texel short; the mask (OSM shoreline inside the ocean domain) does the exact
  clipping. Crest half-width is 0.45 + 0.36·√ft px.
- The wind ribbon is drawn as ~800 m chunks with one wind-alignment colour each (per-vertex colours on the long
  path produced the doubled band), fades in from zoom 9 to 10.5, and is a single continuous stroke.
- Frames and labels: the offshore chart is six-hourly while regional steps are three-hourly, so a step without an
  exact chart borrows the nearest frame within 3 h and the legend prints `REFERENCE FRAME for <requested time>`.
  The SWAN snapshot (a single stationary run) is used within ±6 h and labelled `REFERENCE FRAME (n h from map
  time)`, or `older run` when its cycle differs; exact matches carry no flag. The legend block
  `.nesurf-swell-source` exposes `data-offshore` (`ww3|none`), `data-coastal`
  (`swan|swan-reference|crm|none`), `data-loading` and `data-reference` for scripted checks, and prints model,
  resolution, run and valid time. Nothing in this path is validated against observations; the coastal line says so.

**Shader integration (Next.js App Router + deck.gl).** `components/map/MarineMap.tsx` is the `"use client"`
component: MapLibre basemap (keyless; `@deck.gl/mapbox`'s `MapboxOverlay` drives the deck canvas over it),
data state from `useSwellChart` / `useSwanPreview` / `useSwellField` (NOAA cache JSON, not a database) and the
CRM depth grid. `components/map/RollingWavefrontsLayer.ts` is the custom layer: a `BitmapLayer` subclass with its
own vertex shader (`VS`), fragment shader (`FS`), a std140 uniform block (`rollingUniforms`) and extra texture
bindings (`geomTexture` = bathymetry + shoreline distance, `coastalTexture`/`coastalGeomTexture` = the nest).
Uniforms in use: `time` (seconds, animated), `omega` = 2π/10, `speed` = 20, `tScale` / `hMax` from the texture
encoding, `crestEvery` = 2·max(1, 2^(12−zoom)), `crestWidth` = 0.018, coastal bounds/scale/offset from the worker.
Shoaling and refraction are not approximated per fragment: they are exact properties of the travel-time field the
worker solves with c(h, T) from the dispersion relation, and the fragment shader draws its level sets; the
whitewater transition is `1 − smoothstep(1.3, 1.9, depth / Hs)`.

**Still limited.** The SWAN snapshot is one stationary cycle (2026-09-25 18 UTC, valid 26 03 UTC) and the refresh
worker does not regenerate it; when the map time is more than 6 h away the coastal source falls back to the CRM
eikonal field (uniform boundary) for the exact step, or to the offshore field alone. Outside the nest the crest
phase is the 0.25° WW3 potential, coarse near other coasts (Cape Ann, Casco Bay). The eikonal refinement keeps
SWAN's direction only down to the 25 m isobath; inside it the direction is the ray solution from that contour.
Guides in WW3-only water end about half a cell (≈12 km) from shore because the 0.25° grid has no data
closer. USGS exportImage tiles intermittently come back without CORS headers (the browser logs a CORS error);
`TerrainLayers` returns a blank tile in that case, so the map stays usable. Land outside the ocean domain is Natural Earth 1:10 m, so the
shoreline is exact only inside −71.25…−68.25 / 42…44.

## Coastal integration update

The connected renderer now samples the matching-time coastal wavefield as a second
texture. `coastalPhase.ts` aligns arbitrary travel-time origins using wet overlap
samples. A 0.25-degree smooth collar blends travel time and height before evaluating
one crest function, avoiding doubled independently animated line sets. The interior
uses the existing CRM eikonal travel time, shoaling/friction height and breaking cap;
coastal geometry controls shore fade and the breaking highlight. Density is 1.5× the
previous connected preview. The bathymetry has no forecast color wash.

This is a rendering integration, not a newly coupled hydrodynamic solver. Offshore
uses a fitted dominant-wave field; coastal uses the existing representative primary
swell with a spatially uniform boundary. The collar can alter gradients/directions;
nearshore interiors retain the coastal field gradients. Full diffraction, reflection,
multiple interacting swell partitions and exact surf face heights are not modeled.
No claim of exact observational accuracy is made. Coastal data must match valid time;
otherwise the renderer stays offshore-only and labels that limitation.

Verified in the browser at regional overview and Wells Beach zoom. Tests cover origin
alignment, missing/land samples and preservation of interior travel-time differences.

## Connected contour preview (September 25)

The active wide map now uses `continuousSwell.ts`, a least-squares scalar travel-time
potential fitted to adjacent NOAA dominant-component direction and dispersion-speed
samples. The GPU draws continuous contours of that field; no independently seeded
strokes, packet fades, or colored height raster are drawn. Bathymetric relief and
contours remain underneath transparent troughs. Crest width/color encode component Hs.

This is a display approximation: a spatially varying dominant-component direction
field is not necessarily curl-free, so fitting a scalar field changes some local
directions/speeds. It is not phase-resolved physics, and cannot guarantee exact
agreement everywhere. Missing forecast cells and land remain boundaries. Source
period affects dispersion, while contour spacing is illustrative and zoom dependent.
The same wide field stays active when zooming to avoid unrelated offshore/coastal
phase seams. Consequently the old detailed coastal refraction layer is only a
fallback when this field is unavailable; this preview does not claim fine-scale
nearshore refraction. A physically validated, coupled spectral nearshore solution
would be separate work.

Validation: analytic uniform northward phase gradient, east-origin propagation,
missing-cell separation, empty coverage, typecheck, tests, and browser inspection.

The following sections describe earlier iterations and pipeline background.

# Offshore swell rendering

The active offshore layer uses NOAA GFS-Wave height, period, and direction for the largest available wave component (wind sea or one of three swell partitions) at each native 0.25° grid cell. The component ID is retained in the exported JSON. This is necessary because the September 25 run has wind sea but no separate swell partition across much of the Gulf of Maine. It no longer uses the wide-domain mean direction or the wide eikonal texture.

Run `npm run dev` to start the preview and the local updater together, or `npm run forecast:watch` for the updater alone. It checks NOAA and buoys at ten-minute intervals between builds while the computer is awake and online. A model rebuild can take longer; the previous complete publication remains visible during that work. A lock prevents duplicate workers. Complete regional, offshore and coastal runs are validated in staging and published through one local manifest; a failed update leaves the last complete run in place. The browser checks for publications every minute and on return to the tab. The data-status panel shows updater status; model runs older than 18 hours are marked stale. `npm run forecast:refresh` performs one update. The GitHub workflow is prepared to generate the offshore chart but these changes are not deployed.

The offshore cache now uses the same three-hour forecast steps as the regional cache. The offshore layer requires the same run and exact model valid time as the regional map; it shows an explicit awaiting-data message instead of substituting a different time. Selected hourly UI times still resolve to the regional native model step; no intervening forecasts are manufactured. JSON files retain source height, period, and direction to their existing 0.01-unit cache precision. The subtle **total** significant-wave-height wash is smoothed for display and does not add forecast resolution. Missing cells remain unavailable.

Crest centers follow local propagation direction (opposite NOAA's FROM bearing), integrated with a midpoint step. Velocity uses the existing finite-depth linear dispersion solver and ETOPO depth. Direction interpolation uses circular components; missing coastal cells and strongly conflicting directions terminate a trajectory. Short trajectories are illustrative in a frozen forecast and do not identify or track storm systems. Crest motion uses phase velocity, not the slower energy/group velocity. Time runs at 20× offshore and near shore, with the same acceleration at every zoom.

Crest width/color encode the selected component height; the tint encodes total significant wave height. Crest length, spacing and fade are display choices. They are not individual physical wavefronts, exact phase, spectral energy packets, or breaking surf height. A geographically anchored crest remains anchored when zooming. The close coastal view still uses a representative boundary swell and its bathymetric eikonal solution, not a full spatial spectral wave model. NDBC observations are refreshed separately; unvalidated bulk buoy corrections are not applied to swell partitions.

Reference verified on September 25, 2026: NOAA MAG GFS-Wave Atlantic, cycle September 25 18 UTC, forecast hour 006 valid September 26 00 UTC, `swell1_dir_per`. Also compare `sig_wv_ht` for total height and `wsea_dir_per` for wind-sea direction/period. The corresponding primary-height product is `swell1_wv_ht`; total significant wave height is a different quantity. Chart selection: https://mag.ncep.noaa.gov/model-guidance-model-parameter.php?area=ATLANTIC&group=Model%20Guidance&model=GFS-WAVE&ps=area

No phase-averaged forecast can establish 100% agreement with observed individual ocean waves. This implementation improves fidelity to the supplied forecast; it is not a validated hydrodynamic hindcast.

Verification for this change: 101,835 wet cells across 29 frames were compared with the decoded NOAA cache; selected-component Hs, period, direction and total Hs matched exactly at cache precision. This verifies extraction, not forecast skill. Six browser-side rendering/physics tests and three worker component-selection tests cover FROM/TO conversion, circular interpolation, missing data, shallow-water slowing and wind-sea fallback.

Display crests now extend up to 96 km along the local direction field, stopping at missing coverage or sharp direction changes. This replaces short straight glyphs with longer curved strokes; their length still does not represent coherent physical wave phase. Motion uses one fixed 20× clock at all zooms, so it is subtle in the overview and naturally more visible close up.
