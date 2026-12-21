# Forecast and rendering contract

Implementation version: 3. This is an empirical forecasting app, not a validated local surf model or navigation chart.

## Selected state and publication

The forecast drawer, spot pins and swell radar use the same selected UTC hour. New York time is a presentation layer; the fall-back hour has two distinct UTC instants. Forcing is interpolated before scoring, using variance for wave heights, wrapped wave bearings and vector wind interpolation. Numbered swell partitions with large direction/period changes are treated as different systems rather than blended. Missing wave inputs do not become a flat-ocean measurement.

Daily cards and the hotspot are explicitly best-window summaries. The animation is the nearest three-hour **regional primary swell** field, labeled with its own valid time in the data disclosure. It is not the spot-height calculation. HRRR and GFS wind sources are identified there. NDBC charts show **latest observed** time and age, independently of the selected forecast day; forecast partition markers are not drawn over those observations.

The publisher retains data commits and atomically advances `manifest.json`. Every product is loaded from that immutable commit. During migration, the client can resolve the legacy data branch to a commit through GitHub's public refs API; if neither source can be pinned it fails closed. Successful source refreshes are atomic, failures remain retryable, and unavailable fields are hidden by their request key. NDBC wave observations older than three hours are not presented as current. Model updates run four times daily; buoy-only refreshes run hourly.

## Wave physics

The domain extends offshore to −69.45° W. Coastal 3″ CRM and regional 0.02° CRM overlap over 3 km in water deeper than 30 m; the original shallow cells and land mask are preserved. One variance-averaged regional height and energy-weighted representative period/direction force the current field. It is not a spatial boundary spectrum.

The regional field solves a monotone eikonal approximation with metric `(dy, dx)` spacing and phased inflow boundaries. Disconnected water has no injected energy. JONSWAP bottom friction, `Cb σ² / (g² sinh²(kh))` with default `Cb = 0.038 m²/s³`, is integrated along local upstream characteristics at group speed. Seabed orbital influence decays exponentially in deep water. This coefficient is not locally calibrated; no global sorted-cell cumulative loss is used. See [SWAN technical documentation, Eq. 2.59](https://swanmodel.sourceforge.io/download/zip/swantech.pdf). Linear dispersion supplies phase/group velocities, shoaling and a depth cap. Texture encoding reserves zero for land/unreachable cells and rejects travel times beyond the encoding range. The shader reconstructs decoded data, antialiases crests and suppresses unresolved frequencies. This is a single primary-swell visualization: it does not resolve spectral diffraction, reflection, currents or ray focusing.

Spot height uses period-dependent empirical transfers weighted by each partition's usable variance. Transfer factors share total offshore height so splitting an equal-period system does not increase the resulting estimate. Bottom slope informs shape, not a surveyed reef-depth model. Tides use supplied hourly predictions where available. Existing local orientation/exposure preferences remain provisional. A rounded estimate is shown instead of inventing a set-height range.

## Spectra and calibration

NDBC frequency centers are serialized to six decimals and must be finite, positive and strictly increasing. Densities must be nonnegative. Midpoint frequency-bin edges are used, with half-bin endpoint extrapolation. Period bars integrate overlap with each 1-second period interval; data outside 2.5–21.5 seconds are not silently redistributed. Total spectral Hs includes all supplied frequency bins. Model spectra are labeled synthetic estimates, not measured spectral densities.

Buoy diagnostics deduplicate observation instants, count independent days and evaluate a chronological two-day holdout once seven days exist. Bulk-height skill does **not** validate applying one ratio to every partition or every nearby break. Automatic corrections remain gated off until representative per-partition/spot validation is supplied. A 12-hour cluster of 25 samples is no longer full-trust calibration.

Surrogate checkpoints require matching geometry/teacher versions, finite held-out metrics and matching training/validation provenance. A teacher-trained model is labeled teacher emulation. SWAN training is not evidence of SWAN accuracy when validation still uses the teacher. The repository supplies no real SWAN benchmark or local wave-face observations, so commercial accuracy and predictive alert reliability cannot be asserted.

## Geometry and UX

The published ocean polygon is the common render mask for depth, crests and particle trails. It is derived from detailed OSM coastline ways with mapped beach areas excluded, independently of the coarse CRM depth grid. Deck's standalone overlay is used so its mask effect executes. A separate coastline omits the bounding-box edge; that edge is drawn as a dashed coverage limit. Ribbon paths follow the same polygon and retain bends within each at-most-100 m segment; 100 m describes **segment length**, not offshore width. Continuous depth shading fades near shore to reveal beach imagery. This is mapped high-water geometry, not a surveyed waterline matched to the satellite image's tide. See [shoreline display](shoreline-display.md) for provenance and regeneration.

The map marker layer stays above the ocean canvas. The dock scrolls horizontally on phones; charts expand into native modal dialogs. Hour selection works with keyboard and touch. Hidden drawers are inert. Contrast preferences persist locally; reduced-motion and hidden-tab states pause animation. Selection uses a stable ring. Offshore/Coast buttons frame the region, with the drawer initially closed; a spot opens its forecast. The height key collapses on phones. Animation is 20×, with representative crests; their color and width show local modeled swell Hs, not surf-face height.

## Validation and release

Run `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, and `cd workers && .venv/bin/python -m unittest discover -s tests`. The optional PINN tests require the `pinn` dependency extra. After ingestion, run `python -m nesurf.validate_cache` before publication. CI performs the worker tests and cache checks before publishing.

First release should create version-3 textures and the retained manifest. The ingestion workflow regenerates fields on either a new model cycle or a solver-version change, including buoy-only runs. Until then, legacy publication fallback is commit-pinned and incompatible textures are omitted. Existing data-branch history will grow; an immutable object store with an explicit retention policy is the long-term storage path.

Still requiring external evidence: chart/survey review of reef depth and shoreline/orientation; held-out storm and local face-height observations by spot/lead/period band; validated calibration transfer; real SWAN target/holdout runs; predictive-alert false-alarm/miss calibration. Do not enable confident notifications or claim these scientific validations are complete based on unit tests.

### Breaking face comparison

The default scorer uses continuous Komar–Gaughan transfers. Each wave train contributes to breaking height according to its period, direction and exposure. Every break uses the pooled reporting scale from `data/break-fit.json` unless it has a provisional local adjustment. The sample contains only beaches, so applying the pooled scale to reefs, points and river mouths is an unvalidated regional estimate. The old period bins remain available to the offline replay. Their zone forecasts exclude small reference days and can change abruptly across bins. Raw mixed-wave calibration now recomputes a neutral transfer for every partition. Existing archived pairs still use the old method.

Reproduce the reviewed candidate with `npx tsx scripts/fit-breaks.ts workers/.verification/runs/2026101112 workers/.verification/faces/surfline.jsonl` using the local archive. The script reads matching cycles of GFS-Wave and ECMWF and manually recorded daily forecast ranges. Only six full daylight dates across five beaches qualify. The target is the midpoint of each forecast range divided by that day's peak unscaled breaking height. The regional beach fit uses the pooled median. A local median receives six parts weight to seven parts regional prior. To qualify, the adjustment must reduce mean absolute midpoint error versus the continuous regional curve on best-window estimates when holding out each date across all five beaches. Leaving out each entire beach in turn checks transfer of the pooled estimate. Replays use GFS wind without archived tide timing, HRRR or buoy adjustments. Above the maximum raw training height, only the additional height uses the pooled factor. This keeps the local offset continuous without switching back to the steeper period curve. The same mapping applies to each model endpoint, even when the range crosses the training limit.

The October sample shares one model run and is too small to validate storm or seasonal skill. The observed-range check in `scripts/check-surf-heights.ts` requires independent, matched beach readings. Keep those separate from forecast comparisons. No inference about actual wave sizes follows from agreement between forecasts.

The Models label and face-chart whiskers compare two input-height scenarios at the same hour, holding partition mix, exposure, direction, period and any accepted buoy multiplier fixed. GEFS spread describes offshore wave height only. The NWS nearshore cross-check remains at its stated water depth. Neither supplies measured breaking faces.
