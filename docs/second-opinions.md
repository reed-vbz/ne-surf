# Second opinions: NWPS nearshore (S5) and GEFS spread (S6)

Added 2026-11-27 on top of `live-site-code`. Two new root cache layers, written by new workers from
`refresh_forecast.best_effort()` and read by `lib/secondOpinions.ts`. Neither changes the served Hs or the score yet:
wiring them in waits for the verification archive (S0) to show they help.

The break report (`lib/report.ts`, shown by `BreakReport`) displays both. GEFS spread is the ± "offshore spread" under
"Conditions & model agreement". It is offshore Hs only. The hour-by-hour whiskers show the face model range instead:
the GFS-Wave and ECMWF heights carried through the same break transfer (`faceRange` from `scoreSpot`). NWPS gives the
rip-current risk and the nearshore height under "In the water". `lib/report.ts` still computes a confidence word from
spread over served Hs, but no view shows it, and it does not call `confidence()` below.
`components/report/useSecondOpinions.ts` reads both files from the cache root, also when the data base is a versioned
`runs/` folder.

| Layer | Worker | What it holds | Plan step |
|---|---|---|---|
| `nwps/spots.json` | `fetch_nwps.py` | NWS nearshore model (SWAN), hourly to 144 h, per spot: Hs, Tp, direction and rip-current probability at the nearest point on the 5 m depth contour; Hs, setup and runup from the 20 m contour | S5 |
| `gefs/spots.json` | `fetch_gefs.py` | GEFS-Wave ensemble spread (Hs, Tp), every 6 h to 240 h at each offshore point. Spread only: the mean runs ~0.2 m high | S6 |

## How NWPS is read, and how it differs from the S5 plan

The plan proposed the gridded CG files through the NOMADS filter. This reads the offices' shoreline tables instead
(`er.YYYYMMDD/{box,gyx}/HH/CG1/nwps.tHHz.{5m_cg1_ripprob,20m_cg1_runup}.<office>.txt`): plain text, no GRIB, points
about 0.5 km apart right at the beach, already at 5 m and 20 m depth. On 2026-11-26, 26 of 29 spots had a point within
2.5 km. Ruggles, Second Beach and Horseneck (inside Narragansett and Buzzards Bays) had none. The gridded route stays
the way to get NWPS at buoy positions for scoring and for spots the tables miss.

NOMADS listings can come back empty (plan, S5), so when a day's listing is empty the worker builds the file names for
18/12/06/00z and checks them with HEAD. Both workers exit at once when they already hold the newest cycle, so calling
them every check is cheap.

## Confidence (S6)

`confidence(served, {gfs, ecmwf, spread})` centres on the Hs the app already serves (GFS or the GFS/ECMWF 9 km blend).
It returns high, medium or low, a range (served ± spread, widened to include both members), and the reasons. Seas under
0.5 m are scored against a 0.5 m floor so flat days don't read as uncertain. `CONFIDENCE_THRESHOLDS` are starting values;
tune them on the archive so error rises with the level.

## Parked: per-period-band buoy correction

A flat per-band ratio was built and then dropped from this branch. The plan measured that flat ratios hurt past 12 h,
and that a correction trained on GFS must not be applied to the blend. The right version is `calibrate.py`'s taper, per
band: f_b trained on the served basis, faded over lead time, and enabled by the same walk-forward gate. That needs the
verification archive to keep each run's partitions, plus the buoys' band energies from NDBC `.data_spec`, which it does
not store yet.
