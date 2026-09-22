# UI, wave forecast and performance audit — 22 September 2026

Local review only. No deployment or push. Audited against local baseline `f745b28`, supplied screenshots, source code, cached NOAA inputs and the running preview.

**Confidence:** “verified” below means source inspection, local measurements or tests. Model behavior is not field validation. Actual forecast error, device GPU frame rate and real-time shoreline accuracy remain unknown.

## 1. Visual and rendering critique

| Verified defect | Implemented correction |
|---|---|
| The original domain ended at `east: -70.2`; zooming out could not reveal additional wave data. | Extended ocean geometry and the propagation grid to −69.45° W, approximately 61 km farther east at 43.2° N. Default Offshore framing shows the approach; Coast and spot framing retain beach access. Camera padding is cleared before reframing, so returning from a drawer does not shrink the region a second time. |
| The shader used `clamp(hs / 1.5, 0.0, 1.0)`: height styling saturated above 1.5 m. | Fixed height-to-width/color encoding in feet, using the local packed Hs field. Crests retain travel-time refraction and tighten with local phase speed; shallower breaking cells receive a foam highlight. A visible legend separates Hs from surf-face estimates. |
| A desktop drawer obscured much of the offshore area; the whole drawer body handled `onPointerDown={onMove}`. | Drawer starts closed, opens on selecting a beach, and uses its explicit slider for time changes. Illustration clicks no longer scrub time. Added pause and responsive, collapsible height key. |

Files: `components/map/MarineMap.tsx`, `RollingWavefrontsLayer.ts`, `map.css`, `components/screen/ForecastDrawer.tsx`, `app/page.tsx`, `data/ocean-domain.json` and the coastal geometry workers.

Animation is accelerated **20×**. Displayed crests are representative, with zoom-dependent spacing; line width is a height encoding, not a scaled physical footprint. Crests fade at the published domain edge rather than ending in a hard luminous seam. The selected marker uses a stable ring, not an expanding circle that could be mistaken for wave motion.

The high-resolution display water polygon remains the common mask. Expanded geometry retains the reviewed Wall waterline and continuous ribbon; tests check ribbon placement, domain-edge exclusion and ≤100 m segment length. Coastal contours remain measured CRM isolines. The additional offshore depth surface is sourced from the existing **0.02° regional CRM**, interpolated into the calculation grid. It does not add surveyed offshore resolution.

## 2. Forecast and data modeling critique

### Fixed: artificial offshore energy loss

The old worker applied `CF / depth` across a broad depth cutoff. In an expanded-domain trial, its f108 field decreased from 10.42 ft at 155.9 m depth to 6.95 ft at 95.9 m depth on the 42.933° N transect. That prompted a check of the friction equation, not a cosmetic amplification of the drawing.

Solver v3 uses the JONSWAP energy damping rate `Cb σ² / (g² sinh²(kh))`, with default `Cb = 0.038 m²/s³`. The seabed orbital term vanishes in deep water; attenuation is still integrated along local characteristics at group velocity. This is the documented formulation and default coefficient in [SWAN technical documentation, Eq. 2.59](https://swanmodel.sourceforge.io/download/zip/swantech.pdf), not a claim that this app runs SWAN or that the coefficient is locally calibrated.

The corrected f108 packed field is 11.06 ft at 155.9 m and 10.94 ft at 95.9 m on that transect. Nearshore height can then decrease through intermediate-depth de-shoaling/friction, increase through shoaling, and fall under the depth-limited cap. **Waves do not need to grow monotonically toward every beach.** Tests verify negligible bottom loss over 100 km of 200 m water, shoaling followed by breaking on a slope, and finite gradients in the matching PyTorch formulation. These are numerical checks, not observed forecast skill.

### Fixed: forcing, version and resource integrity

Regional representative Hs now uses `sqrt(mean(Hs²))`; period and circular direction are energy weighted. This preserves variance in the spatial summary, consistent with [NDBC's definition of Hs from spectral variance](https://www.ndbc.noaa.gov/faq/wavecalc.shtml). It remains a single regional representative swell, including bulk fallback where partition inputs are unavailable; it does not reconstruct a boundary spectrum.

The optional PINN path shares the extended depth grid and forcing aggregation, uses the same friction law, fingerprints all depth/domain inputs, and requires teacher version 3. Old checkpoints fail the gate. The frontend requires solver v3, validates metadata and texture dimensions, and rejects mixed-cycle/invalid fields. Travel-time packing now holds about 9.1 hours; generation fails rather than silently clipping a field beyond capacity.

Decoded ImageBitmaps have explicit ownership and are closed on replacement or canceled requests. The bounded request cache holds compressed blobs. Cycle-specific URLs avoid returning an earlier model cycle's image for the same forecast-hour filename.

### Still limited by data and model scope

- The map is a monochromatic eikonal approximation with a spatially uniform boundary. It does not solve spectral interactions, diffraction, reflection, currents or ray focusing. A fuller model would solve the spectral action balance, as described in the [SWAN introduction](https://swanmodel.sourceforge.io/online_doc/swantech/node1.html).
- Configured swell windows can zero out a spot while swell exists offshore. For example, `data/spots.json` gives Gooch’s a 140–220° window; E/ESE input outside that window is rejected. The UI can consequently say Flat. That is a model exposure assumption, not a flat-ocean observation; these windows need local validation before treating zeros as reliable.
- Spot face-height and quality estimates remain empirical. Unit tests protect partition variance, period-dependent transfer and wind alignment, but cannot establish local forecast accuracy. Reef/bar surveys, tide-aware depth and held-out local observations are still needed.
- Buoy calibration code deliberately retains `validated: False` for bulk-only fits. Applying that ratio to every swell partition and beach would assert an unvalidated transfer; the audit did not enable it.
- OSM/beach polygons and the reviewed imagery trace are not an instantaneous tidal waterline. Only the reviewed trace has image-specific alignment evidence.
- The local source cycle is **2026-09-21 18:00 UTC**. Regenerating physics did not fetch fresher weather. The preview correctly retains its stale-forecast label.

## 3. Prioritized roadmap and performance evidence

| Priority | Status | Work |
|---|---|---|
| P0 | Implemented | Correct offshore friction; require compatible solver/checkpoint versions; validate packed-field metadata/dimensions and overflow; regenerate 57 local fields. |
| P1 | Implemented | Expand offshore coverage, fixed height styling/legend, preserve coast masking/contours, simplify default map view, explicit timeline control and pause. |
| P1 | Implemented | Reuse static deck layers, preserve the animation scheduler during camera motion, cache daily forecast groups, reuse the time formatter, close owned bitmap resources. |
| P1 | Requires external evidence | Validate forecasts against independent local observations across spots, storm conditions, period bands and lead times; assess bathymetry/shoreline uncertainty and calibration transfer. |
| P2 | Future work | Spatial directional spectra with a validated SWAN nest; GPU timing on representative mobile hardware; alert reliability and uncertainty bands after validation. |

Verified performance changes and limits:

- Shader lookups decreased from **32 to 20 per fragment** while retaining the 16-sample smooth phase reconstruction. This is a count from the code, not a measured 37.5% frame-rate improvement.
- Rendering is capped at 1.5 device pixels per CSS pixel. On a 2× display that bounds deck's pixel area at 56.25% of its former size; the basemap and DOM text retain their own resolution.
- Static layer instances persist across animation ticks. Only animated layer uniforms/time are cloned. Updates remain capped at 30/s and stop while hidden, paused or under reduced-motion preference.
- The old seven-day header regrouped 14 spot forecasts for each of seven days on every render (98 `byDay` calls). Grouping is now performed once per forecast revision and reused across hour/selection changes.
- Development-only `?perf=1` measures layer construction and `setProps` CPU time over 120 updates. Observed means ranged from 0.07–0.20 ms and p95 from 0.10–0.30 ms in tested views. It excludes deferred rendering and GPU completion; it does not establish frame rate. The old narrow view sampled 0.09 ms mean/0.20 ms p95, so no comparable speedup claim is made.
- The field grew from **481×391 to 481×841** cells. A local fixed-forcing solve took 1.00 s for the coastal grid and 2.92 s for the expanded grid in one trial. Full v3 generation took **170.6 s after the first texture** through index completion. This is local timing; CI hardware may differ. Unchanged hourly publications reuse complete current fields with `--if-needed`.

Validation: 56 JavaScript tests; 35 Python tests including the optional PINN checks; TypeScript and production webpack build pass; 57 WW3 steps, 57 textures and six buoy records pass cache validation. Lint has zero errors and the existing font-loading warning in `app/layout.tsx`. Desktop and 390×844 layouts, spot framing, drawer illustration clicks and map controls were inspected in the local browser.

For release after review: publish compatible v3 cache data and app code together. The ingestion workflow now regenerates outdated physics even on buoy-only runs. No workflow was dispatched and no remote push or deployment was performed during this audit.
