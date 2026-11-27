The local map now carries swell and depth coverage south around Cape Ann and Massachusetts Bay and farther east across the offshore approach. Preview: http://localhost:3001/. Nothing has been pushed or deployed.

Verified from the repository: the previous domain said `"south":42.8` and `"east":-69.45` (commit 0360ecf, data/ocean-domain.json). The new domain uses 42–44° N and 71.25–68.25° W. The screenshot's old southern and eastern cutoffs were data limits, not merely camera limits.

Changes:

- Expanded depth sampling in all four directions, returning the correct geographic origin. Original coastal land and depths ≤30 m remain unchanged. Deeper patch borders blend over 3 km.
- Regenerated all 57 forecast textures at 1,201 × 1,801 cells. This is a calculated field over the larger region, not a stretched version of the old image.
- Replaced two separate depth backgrounds with one continuous surface. Added 187 regional depth contours and retained 742 detailed coastal contours. Removed the old dashed rectangle.
- Rebuilt the mapped ocean and shoreline. The render mask uses 607 smaller polygons with equivalent water geometry; tiling does not simplify the shoreline. Connected ribbon paths retain the reviewed Wall waterline.
- Framed the camera inside the coverage extent. Crest width and color still encode modeled significant swell height, with the existing shoaling, friction and depth-limited breaking calculation.
- Fingerprinted physical geometry and bathymetry, required the matching domain version, and added a separate image revision key. A cache from the old rectangle cannot silently pass as the expanded field.
- Defaulted forecast generation to two independent worker processes. Removed the very slow global coastline-buffer validation; the optimized staged shoreline build took 59.8 seconds locally. Reduced tooltip shoreline data from the full regional dataset to a 1.6 MB subset while verifying every displayed spot keeps its nearest shore segment.

Validation:

- 57 frontend tests and 42 Python tests passed, including coverage controls in added water, land exclusions, four-edge depth nesting, continuous shading across the former boundary, exact render-mask equivalence, shoreline continuity, cache invalidation and image ownership.
- Typecheck and production build passed. Lint has no errors; the existing Next.js font warning remains.
- Cache validation passed for 57 WW3 steps, 57 wave textures and six buoy records. Maximum encoded travel time is 29,915.2 seconds, within the current encoding capacity.
- Browser checks covered the expanded view, Tuesday versus Saturday swell styling, pause, and the detailed Wall forecast. No browser warnings or errors were reported in the final inspected state. This is not an FPS benchmark.

Source limits: `"offshore_depth_source"` explicitly says `"NOAA CRM, regional 0.02 degree grid; coastal 3 arc-second CRM retained inside original domain"`. Resampling does not add bathymetric survey detail. The wavefield metadata describes a `"spatially uniform boundary"` and `"not validated surf height"`; those limitations still apply. The existing September 21 forecast cycle was retained and remains visibly marked stale. Expanding coverage does not refresh the weather observations.

Reproduction sources: data/ocean-domain.json; workers/nesurf/{offshore,wavefield,shoreline,coastal_geometry,display_tiles,validate_cache}.py; components/map/MarineMap.tsx; lib/wavefield.ts; app/page.tsx. Checks and exact asset sizes are saved alongside this note in expanded-ocean-checks.json.

