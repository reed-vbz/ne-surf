# Ocean explorer — local review, September 22, 2026

Implemented against NOAA GFS-Wave cycle **2026-09-22 12 UTC**. Nothing deployed or pushed.

## What changed

- Atlantic opens first, with World and New England views. Pan and zoom across the global ocean. Zooming into the supported New England domain opens the detailed coastal view; the New England button also opens it. Forecast valid time carries into that view.
- Color shows total significant wave height, a selected swell partition's significant height, or 10 m wind. Three independent swell partitions preserve crossing systems. Click water to inspect the native cell's numerical values.
- The forecast player advances through 29 actual model outputs, at six-hour intervals through +168 hours. It stops at the final frame. It waits for each frame to load; missing frames are never replaced with synthetic data.
- Direction glyphs use the model's FROM convention converted to propagation. Crest width indicates the selected partition's Hs. In Total waves mode, glyphs show partition 1, as stated in Model & accuracy.
- The New England model and 57 nearshore wavefields were refreshed to the same cycle. Stale HRRR runs are excluded, allowing GFS wind fallback. Forecast freshness now checks cycle age as well as download age.

## Source facts and limits

NOAA describes the global output grid as **“(interpolated from 3 above)”** and **“¼ deg”**. Its model documentation lists **“Mean wave period of first swell partition”**. These are spatial forecast statistics. We preserve the native quarter-degree values and the supplied mean periods, rather than interpreting the raster as resolved individual waves. Source: [NOAA GFS-Wave model description](https://polar.ncep.noaa.gov/waves/Model_Description.pdf).

Verified in the downloaded GRIB: 721 × 1440 cells, nominal latitude −90…90 and longitude −180…179.75, with tiny GRIB-coordinate rounding errors. The UI retains 13 fields at 0.01-unit packing precision, missing=65535. Quantization adds at most 0.005 units. The Mercator map displays approximately ±85° latitude; the polar caps remain in the data but are not visible in this projection.

**Moving glyphs are illustrative.** Their screen spacing and animation speed are not actual wavelengths, phase velocities, group velocities, arrival-time predictions, or individual waves tracked across the ocean. The timeline, color, direction and point values come from real model outputs; partition numbers are not persistent storm identities. The view shows modeled wind and wave evolution, not observed storm radar or named cyclone tracks.

**Nearshore accuracy remains limited.** The regional solver uses a uniform offshore primary-swell boundary and approximate bathymetric propagation. It is not a validated full directional spectral coastal model. Exact sandbar-scale breaking, tides/currents interacting with waves, and local surf face heights cannot be guaranteed. NOAA itself separates high-resolution nearshore guidance into its [Nearshore Wave Prediction System](https://www.emc.ncep.noaa.gov/emc/pages/numerical_forecast_systems/nwps.php); nesting and observational validation are separate work, not claims supplied by a nicer animation.

## Integrity and performance

Each immutable frame carries grid shape, cycle, valid time, forecast hour and field count in its binary header. The browser verifies SHA-256, file length and identity before displaying it. Index publication happens after all frames have been downloaded and encoded. Different cycles use different directories; file names include content hashes.

The complete local sequence is **248,340,459 bytes** compressed (about 8.5 MB/frame). A frame decodes to about 27 MB. The browser fetches frames on demand and retains at most two decoded frames, rather than preloading the week. Color rasters use a precomputed lookup table. Glyph drawing is capped at 30 Hz, pauses in hidden documents, and respects reduced motion. Nearshore bathymetry and texture loading are deferred while the ocean view is open.

Observed on this local desktop preview at 1280 × 720: approximately **27 fps**, **0.4–1.0 ms** glyph drawing, and **4.3–6.5 ms** color raster generation. These are observations from the UI's Model & accuracy performance output, not guarantees for mobile devices or slower networks.

## Refresh and release preparation

Run `npm run ingest:ocean` to download the latest complete global cycle. Run `cd workers && .venv/bin/python -m nesurf.validate_ocean` to verify every frame. The application checks its ocean index every ten minutes and on becoming visible, and labels a model cycle older than 18 hours as stale.

For local review, data live under the gitignored `public/cache/ocean/` directory. `NEXT_PUBLIC_OCEAN_CACHE_BASE` can specify a separate cache root; the application requests `<root>/ocean/index.json` and content-addressed frame paths underneath it. Serve the frame files as binary gzip files **without** a `Content-Encoding: gzip` header, because the browser explicitly decompresses them after checking their compressed-byte SHA-256. Cross-origin hosting needs CORS for GET requests. Cache immutable frame files for a long duration, while revalidating the index.

The existing live Git data-branch publisher is intentionally not expanded to store 248 MB every model cycle. Before production release, provision a suitable object-storage/CDN publication path and scheduled global ingest, retain enough prior cycles for open sessions, and verify CORS/content headers. This remains a release prerequisite; the preview is locally populated and no deployment was requested.

## Priority audit

- **P0 fixed:** regional-only data no longer stretched across the ocean; global field/time integrity; missing-cell masking; correct FROM directions; stale wind fallback; same-cycle regional refresh; clear distinction between Hs and surf face height.
- **P1 fixed:** world/Atlantic navigation, point inspector, partition selection, explicit model timeline, bounded frame memory, reduced-motion controls, quantitative color legend.
- **P1 remaining:** validated directional spectral coastal nesting; buoy skill scores by lead time, swell regime and spot; operational object-storage publication; slow-network/mobile performance testing.
- **P2:** ensemble uncertainty and confidence-aware alerts after validation; persistent storm tracks require a separate authoritative tracking source.

## Verification for this preview

- 62 frontend tests and 46 worker tests passed (108 total). TypeScript, ESLint and the production Webpack build passed.
- The 29 global frames passed full compressed-byte checksum and frame-identity verification. Regional validation passed for 57 WW3 steps, 57 wavefield textures and six buoy records. Validation of buoy structure does not imply fresh buoy observations.
- Browser checks: Atlantic/world coverage; wind/total-wave layers; numerical point inspector; playback progression; final forecast selection; New England handoff preserves September 29 12 UTC as September 29 8 AM EDT; current regional GFS/wavefield timestamps match September 22 18 UTC.
- A point selected at 36.26°N, 30.98°W sampled the native 36.25°N, 31°W cell at +12 hours. The stored values were total Hs 2.07 m and wind 4.81 m/s, displayed as 6.8 ft and 9.3 kt. Three swell periods displayed as 12.6, 6.1 and 11.7 s, matching the packed 12.63, 6.09 and 11.68 s values.
- Final regional controls no longer overlap, the partial eighth calendar day remains on one timeline row, and model indexes refresh when returning from the ocean view.

Review images: `ocean-atlantic-preview.png`, `ocean-world-wind-preview.png`, `ocean-regional-handoff.png`.
