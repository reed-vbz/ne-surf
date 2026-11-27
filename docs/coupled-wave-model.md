# Coupled spectral model: implementation status

## Implemented locally

- Official SWAN 41.51 macOS arm64 executable runs in project scratch storage.
  Its missing GCC runtime was downloaded from Homebrew's public bottle registry,
  checksum-verified and loaded per process. No system installation or service restart.
- `workers/nesurf/directional_spectra.py` reads NOAA WW3 directional spectra,
  retains all frequency/direction bins, converts oceanographic TO radians to
  nautical FROM degrees and variance per radian to variance per degree, and writes
  native SWAN spectral input. It rejects truncated data, mixed times and invalid axes.
- Downloaded NOAA station 44005 from the same 2026-09-25 18 UTC cycle as the app:
  385 native times, 50 frequencies × 36 directions. The 2026-09-26 03 UTC frame
  integrates to Hs 2.7998 m over the supplied frequency bins (no extrapolated tail).
  This is MODEL output at a buoy location, not a buoy observation.
- `workers/nesurf/swan_pipeline.py` runs isolated parent and nested child SWAN jobs,
  transfers complete directional spectra with NGRID/NESTOUT/BOUNDNEST1, checks exit
  status, diagnostic errors and convergence, and compares common grid locations.
- Boundary validation refuses to relabel interior buoy points as edge spectra,
  refuses uncovered edges and gaps over 0.25 degrees (an initial coverage screen,
  not a scientifically validated accuracy threshold).

## Measured acceptance results

1. Official SWAN shoaling case A21sho01, 2–20 m depth: max relative Hs difference
   from supplied analytical reference 0.001331 (0.1331%); mean 0.000626 (0.0626%).
2. Synthetic constant-depth parent/child spectral transfer: both converged at 100%
   versus the requested 99.5%; 81 common interior points, max Hs difference 0.001 m,
   max mean-direction difference 0 degrees.
3. Seven unit tests cover spectral ordering, units, direction conversion, malformed
   records, time mismatch and incomplete boundary coverage.

These checks establish numerical plumbing, NOT New England observational skill.

## Local preview integration

The local preview now includes a generated SWAN snapshot at
`public/data/swan-current.json` and its depth/shoreline geometry at
`public/data/swan-current-geometry.png`. The snapshot is sourced from the NOAA
GFS-Wave NW-GYX native directional spectra for the 2026-09-25 18 UTC cycle,
valid at 2026-09-26 03 UTC, then run through a regional parent and a finer
coastal nest. The map loads it only when the selected forecast time exactly
matches that valid time, so an old model run cannot silently masquerade as a
current SWAN result.

The child preview covers approximately longitude -70.85 to -70.40 and latitude
42.75 to 43.50. Its Hs, Tp and mean FROM direction drive the continuous display
contours, while the exported geometry supplies the bathymetry and land mask.
The map labels this as an experimental SWAN spectral nest and keeps the prior
renderer as a fallback for other forecast times.

## Production limitations

The current app cache provides bulk Hs/Tp/direction and partitions, not complete
spectra along an enclosing computational boundary. This preview uses the native
NW-GYX edge spectra for its bounded parent domain. Fourteen wet edge nodes were
unforced by the supplied edge coverage and are recorded in the snapshot
metadata. It is a stationary local preview with no tide/current coupling or
held-out observation validation, and it does not claim to place exact individual
crest positions. The refresh service and public deployment are unchanged.

Required to finish the production implementation:

1. Obtain a same-cycle, time-dependent spectral boundary mesh enclosing the target
   regional domain. Use purpose-generated WW3 boundary output or a documented source
   with adequate edge coverage. The available station list has not been established
   as adequate boundary coverage. A WW3 parent run may be required.
2. Build and sensitivity-test regional ETOPO and nested CRM computational grids;
   reconcile vertical datum, shoreline wet mask, tides and currents. Existing local
   ETOPO/CRM files are available but are not yet SWAN-ready validated model grids.
3. Add time-dependent regional winds, water levels and currents with provenance;
   spin up a nonstationary regional run and nest finer coastal runs using full spectra.
   The current acceptance runner is stationary and synthetic, not this production run.
4. Validate height, period and circular direction errors at held-out NDBC observations
   across several swell/storm cases. Agree tolerances from demonstrated model skill,
   rather than hardcoding a claim of accuracy.
5. Export spectrum partitions and resolved direction/energy to the map. SWAN predicts
   random-phase spectral energy, not exact individual crest positions. Do not force
   unrelated systems into a single scalar phase or portray continuous glyphs as truth.
6. Integrate staged, provenance-checked publication with the existing refresh worker;
   retain the previous run on failure and show coverage, valid time and validation state.

## Reproduce local acceptance

Run from the repository root. Choose a new output directory on each run; the runner
refuses to overwrite an earlier result.

```sh
PYTHONPATH=workers workers/.venv/bin/python -m nesurf.swan_pipeline --executable workers/.scratch/swan-runtime/SWAN-41.51-macOS-Silicon/bin/swan.exe --library-path workers/.scratch/swan-runtime/gcc-runtime/gcc/16.2.0/lib/gcc/current --output workers/.scratch/swan-nested-acceptance-2 --smoke
```

```sh
PYTHONPATH=workers workers/.venv/bin/python -m unittest workers/tests/test_spectral_coupling.py -v
```

## Primary references

- SWAN distributions and analytical test cases: https://swanmodel.sourceforge.io/download/download.htm
- SWAN nesting: https://swanmodel.sourceforge.io/online_doc/swanuse/node27.html
- SWAN spectral format: https://swanmodel.sourceforge.io/online_doc/swanuse/node50.html
- NOAA exporter conventions: https://github.com/NOAA-EMC/WW3/blob/develop/model/src/ww3_outp.F90
- Actual input: https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20260925/18/wave/station/bulls.t18z/gfswave.44005.spec
