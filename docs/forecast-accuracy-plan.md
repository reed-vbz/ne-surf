# NE Surf: forecast accuracy and auto-update plan

Written 2026-09-30, 21:55 UTC (17:55 EDT). It draws on four investigations run today, plus my own re-check of the updater at 21:55 UTC.

## Short answer

1. **Does it update itself?** Partly. On this Mac the radar refreshes every 2 minutes, and the wind refreshed to the 18Z run. But no new swell run has been published since the 00Z run (published 05:50 UTC), because every build since then has failed. The live website rebuilds 4 times a day, but GitHub starts those jobs a median 3.3 hours late and skipped 3 of the last 36. The live site has no radar at all.
2. **Best tools?** Radar: yes. It uses NOAA's merged national radar (MRMS): about 1 km detail, a new image every 2 minutes. Swell: good, but not the best available. NOAA's GFS-Wave model is solid offshore. In testing, blending it with ECMWF's 9 km wave model and adding a buoy correction that fades out over two days cut the error by about 15% (0.233 to 0.197 m). No nearshore model feeds the surf numbers.
3. **How close to Surfline?** We cannot measure that directly: we may not use their data, and buoys measure open-water waves, not breaking surf. At the buoys, our wave height misses by about half a foot for the first 2 days and about 1 ft by days 4-7. It reads about 10% low on the buoys in front of the beaches when seas are over 1 m, and too high in sheltered water. Surfline says it adds nearshore models, per-spot correction against observed surf, cameras and human forecasters.
4. **How close to The Weather Channel?** On published refresh rate and detail, we match or beat them. Their developer docs say 5 minutes and 5 km for radar layers; ours is 2 minutes and about 1 km. They have future radar, lightning, storm tracks and warnings, and we have none of these. Their phone app's refresh rate is not published.
5. **What the plan changes:** First, make updating reliable: finish the build fix, publish the surf numbers even when map drawing fails, have the live site check for new NOAA runs every 30 minutes, and host the radar on an always-on server. Then blend in ECMWF and NOAA's nearshore model with a fading buoy correction. Then fix a radar flicker bug and add a 0-2 hour rain projection, HRRR future radar, lightning and warnings.

## How to read this

- **Sources.** Every number comes from one of the four reports or from my own check today. Report folders are under `/private/tmp/claude-502/-Users-vbz-Claude/1a59ea8b-076a-46d3-8abe-20a46111eea1/scratchpad/forecast-accuracy/`:
  - [skill] `swell-skill/`: 92 past runs rebuilt and scored against 15 buoys (35,433 pairs), 16 Aug to 30 Sep.
  - [sources] `swell-sources/results/`: 10 runs of 7 models scored against 12-13 buoys, 26-30 Sep storm swell.
  - [radar] `radar/`
  - [ops] `ops/`
  - [check] My own re-check at 21:55 UTC.
- **Confidence labels.** "Verified" means measured or read from a fetched source. "Inference" means my reasoning, not measured. "Unverified" means we tried and could not confirm.
- **Terms.**
  - Wave height (Hs): what buoys report, roughly the average of the biggest third of the waves.
  - Average miss (MAE): the typical size of an error.
  - RMSE: like the average miss, but big misses count more.
  - Shelf buoys: the buoys 5-30 km off the beaches. Offshore buoys are far out at sea. Sheltered buoys sit in bays and sounds.
  - Run or cycle: one model forecast. NOAA starts one at 00, 06, 12 and 18 UTC.
- **Owner's go.** A step needs your go if it changes anything persistent on the Mac, deploys to the live site, needs an account or costs money.

## Where things stand right now (verified)

- **Local forecast.** It still serves the 00Z run (manifest generated 05:50:40 UTC). refresh-status.json shows `last_success: null`. The log has 27 "Refresh failed" lines, and 25 of the first 26 died in the map-drawing step (`wavefield.py`, "Travel time exceeds texture capacity"). The app labels a run older than 18 hours as "Stale forecast", so it is showing that label now [skill; check]. The label is an inference from the 18-hour rule and the current time.
- **A fix is already underway (new since the reports).**
  - `wavefield.py` (17:15 EDT) and `lib/wavefield.ts` (17:16 EDT) were changed so that a slow step is packed at its own coarser time scale instead of failing. The newest failure, at 17:40 EDT, was different: `fetch_ocean` timed out after 2,400 s on the 12Z run. `fetch_ocean.py` was edited at 17:43 EDT. A new 12Z build started at 17:52 EDT, and its outcome was unknown when I wrote this [check: file times, forecast-watch.log].
  - `refresh_forecast.py` was edited at 17:18 EDT, but the updater process started at 16:59 EDT. The running loop therefore still uses its old code until it is restarted; each step it launches loads fresh code (inference from how Python processes load code).
- **Local wind.** HRRR wind was refreshed in place to the 18Z run at 17:40 EDT [check].
- **Local radar.**
  - The newest frame was 21:52:40 UTC, 2.4 minutes old [check].
  - Over 19.3 hours it was down 5.25 hours (27%), mostly before today's login-job install [radar].
  - Both updaters have run as macOS login jobs (LaunchAgents) since 16:58-16:59 EDT today, with your go [ops; STATUS.md].
- **Live site.**
  - It still serves the 06Z forecast (generated 11:13 UTC). The 16:50 UTC job failed at `fetch_tides`, which blocked the whole publish, and the 17:20 slot never ran [ops].
  - The live site has no radar.
  - It applies a buoy correction that makes forecasts beyond 12 hours worse (see S1).

## The plan

The tracks run in parallel. Within each track, steps are in priority order. The suggested overall order is at the end.

### Track A: Always-on updating (do first: nothing else reaches the screen without it)

**A1. Get the local forecast publishing again.**
- **What:** Let the 12Z build that started at 17:52 EDT finish. If it fails, fix whatever failed. The known candidates are the `fetch_ocean` 2,400 s timeout and the wavefield packing. Then restart the forecast login job so the loop runs the edited `refresh_forecast.py`.
- **Why:** 27 failed refreshes. The 29 Sep 18Z and 30 Sep 06Z runs were never published. Each retry downloads the whole run again, about 0.5 GB [skill; ops; check].
- **Effort:** Small if the on-disk fixes work. Unknown if a third failure appears.
- **Owner's go:** No for the code, which is local. Yes for the restart. **Warning: restarting the forecast login job stops the running updater and kills any build in progress (about 1 hour of work lost). Please confirm before this is done.**

**A2. Never let map drawing block the surf numbers.**
- **What:** Publish the spot data (wave model, wind and tides) first. Treat the map layers (`wavefield`, `wide_wavefield`, `fetch_ocean`) as best-effort, and label a map layer that is older than the numbers. After repeated failures on the same run, back off instead of re-downloading every 10 minutes. Show the last error in refresh-status.json.
- **Why:** 25 of the first 26 logged failures were the drawing step. The newest one is also a drawing-side step (`fetch_ocean`). The spot numbers never depended on these steps [skill: lib/conditions.ts reads ww3/spots.json only].
- **Effort:** Small (hours).
- **Owner's go:** No (local code).
- **Also:** Three orphaned build folders hold 547 MB [ops]. Deleting them is safe in principle, because they are leftovers of killed builds (inference). They are still deletions, so they will be removed only on your yes.

**A3. Live site: check for new NOAA runs every 30 minutes instead of 4 fixed times.**
- **What:**
  - Run the GitHub job at minutes 7 and 37 of every hour, behind the gate script `ops/ci/check_new_cycle.py`. The gate took 1.5 s and correctly reported that a newer run existed.
  - Build only when NOAA has a newer complete run.
  - Make tides best-effort.
  - Fetch hourly wave steps: 0-120 h hourly, then 3-hourly to 168 h. The live site fetches 3-hourly today.
  - The draft workflow is `ops/ci/ingest-poll.yml`.
- **Why:**
  - GitHub started the 33 scheduled runs a median 196 minutes late (max 353) and skipped 3 of 36 [ops: gh-ingest-runs.json].
  - A model of those start times says the live forecast averaged 11.6 hours old (max 17.8) and was behind NOAA 71% of the time. Publishing about 15 minutes after each run lands would average about 7.6 hours (inference, based on the measured start times).
  - NOAA's wave run is complete to hour 168 about 4.2-5.3 hours after the run starts [ops; skill].
  - One tides failure blocked a whole publish today [ops].
- **Effort:** 2-4 hours.
- **Owner's go:** Yes (deploy to the live repo).
- **Decision for you:**
  - The small version keeps the live pipeline and changes only the schedule, the gate and tides handling.
  - The larger version ships the working tree's pipeline to live. The ops draft builds with `refresh_forecast`, which needs the working-tree workers committed to main. The working tree also carries a lot of unmerged UI work.
  - I recommend the small version first (inference: fewer moving parts).
- **Note:** GitHub disables scheduled jobs on public repos after 60 days without repo activity [ops: GitHub docs].

**A4. Put the radar on an always-on host so the live site can have it.**
- **What:** Run the existing `fetch_radar --watch` loop on a small always-on Linux server (2 GB RAM or more, ideally US-East). Upload frames and `index.json` to Cloudflare R2 behind a custom domain, and point the app at a radar base URL.
- **Why:**
  - GitHub Actions cannot run more often than every 5 minutes, delays runs under load, and its terms say not to use it as a content delivery network [ops; radar: GitHub docs].
  - Vercel's free plan allows cron once a day [ops: Vercel docs].
  - The laptop sleeps. On the power adapter it is set to sleep after 1 idle minute, and right now only the Claude app is holding it awake [ops: pmset].
  - R2's free tier includes 1M writes a month. Radar needs about 43,800, and downloads are free [ops: Cloudflare docs].
- **Effort:** About half a day to 2 days [ops says half a day; radar says 1-2 days].
- **Owner's go:** Yes (new accounts; server cost not priced, so unverified). Oracle's free server can be reclaimed if it sits idle [ops: Oracle docs].
- **Interim options, both at $0:**
  - (a) The Mac's radar job uploads to R2 while the Mac is awake. That takes 1-2 hours and still needs a Cloudflare account, so it needs your go. The app already hides radar older than 30 minutes, so gaps show as "no radar" rather than old rain [radar: lib/useRadar.ts].
  - (b) Show NOAA's own radar image service in the browser. It updates every 5 minutes, and its CORS settings allow ne-surf.vercel.app. It uses NOAA's styling and has no rain/snow mask of ours [ops]. It still needs your go, because it is a deploy.

**A5. Optional: the Mac nudges the live build when it sees a new run.**
- **What:** When the Mac's forecast job sees a new NOAA run, it triggers the GitHub job directly, using a token limited to this repo and kept in the Keychain.
- **Why:** This gives the live site a fast path that skips GitHub's delayed queue whenever the Mac is awake [ops].
- **Effort:** 1 hour.
- **Owner's go:** Yes (a token).

**A6. Optional: harden the login jobs.**
- **What:** Apply the drafts in `ops/launchd/`:
  - Set PYTHONPATH so the jobs can never import the live tree's code.
  - Run at lower priority.
  - Trim the logs daily.
  - Give the working tree its own Python environment.
- **Why:** Without its working directory set, the shared Python environment imports `nesurf` from the live tree, `/Users/vbz/Claude/ne-surf` [ops: verified by test]. The working tree's `workers/.venv` symlink is dangling [ops].
- **Effort:** 5 minutes for the plists. More for a new environment, which needs package installs.
- **Owner's go:** Yes. **Warning: reinstalling the login jobs stops both updaters and kills any forecast build in progress. Please confirm first.** The Mac's sleep setting is a system setting, and you would change it yourself if you want the Mac to stay the local host.

### Track S: Swell accuracy (the "as close to Surfline as possible" track)

**How good is it today (verified)?**

Wave height, all buoys pooled [skill: analysis.txt]:

| Lead time | Average miss | RMSE |
|---|---|---|
| 0-12 h | 0.14 m | 0.19 m |
| 12-48 h | 0.16 m | 0.22 m |
| 48-96 h | 0.20 m | 0.29 m |
| 96-168 h | 0.32 m | 0.49 m |

- **Against holding the buoy reading constant:** the model is better from hour 6 on. Holding the buoy reading has RMSE 0.58-0.89 m beyond 12 h [skill].
- **Near the coast:**
  - At 0-12 h: Boston (44013) runs 16% low, Buzzards Bay (44085) 11% low, and Nantucket Sound (44020) 42% high.
  - Storm peak (late Sep), forecast divided by observed: 0.85-0.92 at shelf buoys, 1.00-1.01 offshore, and 1.22-1.30 in sheltered water [skill: bybuoy.txt, events_smoothed.txt].
  - NOAA's own point output scores the same (shelf RMSE 0.196 m in both). The error is in the model, not in how NE Surf reads it [skill: point_vs_grid.txt].
- **Period:**
  - The average miss is 1.4 s.
  - Long-period groundswell (12 s and longer) comes out about 3.3 s too short at 0-12 h [skill: errors.txt].
- **Direction:** Within 22.5 degrees 72% of the time, and 91% on bigger shelf days [skill].
- **Surf face height** (the app's breaking-wave formula applied at the shelf buoys):
  - The average miss is 0.56 ft at 0-12 h and 0.97 ft beyond 48 h.
  - 5-8 ft days come out about 0.6 ft small [skill: face_bigdays.txt].
  - Nobody has checked this against real surf.

**S0. Keep a verification archive (do this first; the other steps depend on it).**
- **What:** Save each run's buoy forecast series. Rerun `swell-skill/analysis.py` and `errors.py` weekly.
- **Why:** The updater keeps only 3 runs. Today's scoring needed a 2,852-file rebuild from NOAA's archive [skill]. No correction below should go live without a holdout check on this archive.
- **Effort:** Small.
- **Owner's go:** No (local).

**S1. Fix the live site's buoy correction: make it fade out with lead time.**
- **What:** Replace the flat observed/model ratio with a correction trained on the last 72 hours of buoy error. It applies at full strength to 12 h and fades to zero at 48 h. Switch it on only if a day-block holdout test improves. Extend `calibrate.py` for this.
- **Why (both swell reports agree):**
  - The live flat ratio improves 0-12 h (RMSE 0.188 to 0.170 m) but worsens 12-48 h (0.217 to 0.239) and 48 h+ (0.451 to 0.483) [skill: live_calibration_test.txt].
  - The fading version cut overall RMSE from 0.233 to 0.218 m on GFS alone. Combined with the S2 blend it reached 0.197, and 0.196 with NWPS added (S5) [sources: taper.md].
- **Effort:** Small to medium.
- **Owner's go:** Yes for live (deploy). No for building and testing it locally.
- **Risk:** It was tested on one autumn and one storm. Winter nor'easters are untested.

**S2. Blend in ECMWF's 9 km wave model.**
- **What:** Add ECMWF's 9 km wave model (WAM) from Open-Meteo as a point fetch: one request per run with `cell_selection=sea`. Show the 50/50 average with GFS-Wave as the spot wave height. The map stays GFS-Wave.
- **Why:**
  - Alone, ECMWF 9 km slightly beat GFS-Wave: RMSE 0.266 vs 0.275 m, with better correlation, period and direction.
  - The 50/50 blend cut RMSE 10% (0.275 to 0.248 m) on 2,398 coastal samples.
  - ECMWF's own free 0.25-degree download did worse (0.298), so the 9 km detail matters [sources: analysis.md].
- **Effort:** Small (JSON, no new file formats).
- **Owner's go:** Yes. Open-Meteo's free tier is non-commercial only, needs a CC BY 4.0 credit on the site and allows under 10,000 calls a day [sources: open-meteo.com licence and terms]. NE Surf is non-commercial, so it fits, but that is your call.
- **Risk:** Scored on one 5-day event.

**S3. Use the live buoy for the first hours at spots that sit on a buoy's model cell.**
- **What:** Blend the latest buoy reading into 0-6 h wave height, and into 0-12 h period, for:
  - Nantasket (44013)
  - Good Harbor (44029)
  - Old Orchard and Higgins (44007)
  - Horseneck (44085)
- **Why:**
  - At hour 3, the buoy reading beats the model (RMSE 0.17 vs 0.19 m).
  - For period at 0-12 h, the buoy has an average miss of 1.10 s vs the model's 1.40 s [skill].
  - These four spots read exactly the cell verified at those buoys [skill].
- **Effort:** Small to medium.
- **Owner's go:** No locally. Yes for live.
- **Risk:** Buoys go offline. 7 New England buoys returned 404 today [skill], so a stale-reading fallback is required.

**S4. Show separate swell trains with their own peak periods.**
- **What:** Use NOAA's per-train (partition) peak periods instead of the single "primary" period, and show a second long-period swell line when one exists.
- **Why:** The partition peak period has an average miss of 1.09 s, vs 1.40 s for the single value [skill: point_vs_grid.txt].
- **Watch out:** NOAA's point-bulletin directions point where waves travel toward. They differ from the gridded direction by a median 176 degrees, so they must be flipped [sources: partitions.py]. Groundswell stays about 2.3 s short even with partitions, so do not advertise exact long periods [skill].
- **Effort:** Small.
- **Owner's go:** No locally.

**S5. Add NOAA's nearshore model (NWPS) as a third blend member in its own waters.**
- **What:**
  - Pull NWPS for Boston (BOX), Gray ME (GYX) and Caribou (CAR) from the NOMADS filter, wave height, period and direction only (5-12 MB per run). Use the Boston office's 500 m Massachusetts Bay grid.
  - Weight NWPS up for sheltered spots.
  - Do not use the New York office's (OKX) grid at offshore points.
  - Optionally add its 5 tracked swell systems.
- **Why:**
  - NWPS is NOAA's nearshore model (SWAN), run by the local weather offices with forecaster-drawn winds: 1.8 km-500 m detail, hourly to 144 h [sources: NOAA EMC page; grids measured from the files].
  - Cape Cod Bay (44090): NWPS 0.146 vs GFS 0.225 m RMSE. Boston (44013): 0.234 vs 0.303. The 3-way blend reached 0.242 overall.
  - The New York grid ran 0.21-0.27 m high at its offshore buoys [sources].
  - Today every spot reads a model cell a median 18.5 km offshore in 53 m of water. Salisbury, Seabrook, Hampton and Plaice Cove share one cell 26 km out, in 115 m [skill: spot_cells.txt].
- **Effort:** Medium. The offices run 2-4 times a day, files land 5.7-7.4 hours after the run starts, and NOMADS keeps only 5 days. Its directory listings come back empty, so file names must be built [sources].
- **Owner's go:** No locally. Yes for live.
- **Not fixed by this:** Nantucket Sound (44020). Every model tested ran 0.31-0.39 m high there [sources].

**S6. Show confidence for days 4-7.**
- **What:** Show the spread of NOAA's 31-member wave ensemble (GEFS-Wave) as a band. Never show its mean.
- **Why:**
  - RMSE roughly doubles from hour 48 to hour 120 [skill].
  - Storm peaks at 96-168 h arrived about 15-20 hours off [skill].
  - The ensemble mean ran 0.19-0.21 m high at every lead [sources].
- **Option:** Extend the outlook to 384 h (GFS-Wave) and 15 days (ECMWF 9 km), labelled low confidence. Skill beyond 120 h was not tested [sources].
- **Effort:** Medium.
- **Owner's go:** No locally. Yes for live.

**S7. Later: run our own nearshore model, driven by local winds.**
- **What:** Schedule the existing SWAN code (`swan_forecast.py`, whose own docstring says "not field-validated") for NH/ME, fed with HRRR 3 km winds.
- **Why:** On the shelf the low bias grows with wind: -0.20 m at 8-11 m/s and -0.27 m above 11 m/s. Offshore stays unbiased [skill: errors.txt]. HRRR is already fetched, but today it is used only for the rating.
- **Effort:** Large (weeks).
- **Owner's go:** Yes (compute and a new failure point).
- **When:** Only if S5 is not enough.

**S8. Later: calibrate each spot against real surf (Surfline's biggest published gain).**
- **What:** Collect surf-height observations from licensed webcams or user reports, never Surfline data. Fit per-spot corrections by swell direction, period and size band.
- **Why:**
  - Surfline says this took one NJ spot from a 1.56 ft to a 0.51 ft average miss [sources: archived Surfline page]. Buoys cannot supply this.
  - The breaking formula gives about 1.32 times buoy wave height and has never been checked [skill].
  - The spots' shelter settings may cut the same directions the model grid already shelters (inference, not measured).
- **Effort:** Medium to large.
- **Owner's go:** Yes (licensing).

**Tested and not worth adopting** [sources]:

| Model | Result |
|---|---|
| DWD GWAM | RMSE 0.480 m |
| NECOFS Gulf of Maine | Direction off by 64 degrees |
| GEFS ensemble mean | 0.21 m high |
| Météo-France MFWAM | 0.372 vs 0.303 for ECMWF 9 km on the same samples; arrives 12 hours later; needs a Copernicus account |

Switching NE Surf to bilinear sampling did not help [skill].

### Track R: Radar (the "as close to The Weather Channel" track)

**How it compares today (verified unless noted):**

| | NE Surf (local) | The Weather Channel |
|---|---|---|
| Source | NOAA MRMS merged radar | "NOWRad" plus more than 300 radar sites, with meteorologist QC around the clock |
| Detail | 0.01 degree (about 1 km) | 5 km for the rain/snow layer (developer docs) |
| Refresh | Every 2 min. A frame is ready a median 77 s after radar time; the newest is typically under 2 min old | "Every 5 minutes" (developer docs). Consumer app rate: unverified |
| Past loop | 2 hours (60 frames) | Unverified (a search snippet says 2 h) |
| Future radar | None | 24 h free, 72 h paid |
| Lightning, storm tracks, warnings | None | Yes; paid tier has a 30-mile lightning alert |

Sources: [radar: developer.weather.com/docs/weather-imagery, weathercompany.com blog, App Store and weather.com pages, parse_log.py]. We did not compare pixel accuracy against theirs, because we may not download their radar.

**R1. Fix the radar flicker bug.**
- **What:** In `fetch_radar.run_once`, when the matching rain/snow/no-rain mask (PrecipFlag) is not yet posted, skip that frame this pass. Render without the mask only once the frame is about 6 minutes old. Also write `index.json` after each frame, not only at the end of a pass.
- **Why:**
  - 2 of 60 frames today were drawn without the mask. Each was confirmed byte-for-byte. They painted 2.3-3.2 times the area of neighbouring frames, and a mask-less quiet frame paints 187,759 pixels instead of 1,380.
  - The reflectivity image posted before its mask in 485 of 628 pairs, and about 10% of frames are exposed (modelled) [radar: verify_race.py, pair_race.py].
  - After a sleep or restart, the map stayed stale about 8 minutes because the index is written only at the end of a pass [ops].
- **Effort:** Small (a few lines).
- **Owner's go:** No for the code. Yes for restarting the radar login job to load it. **Warning: restarting the radar login job stops radar updates for about a minute. Please confirm first.**

**R2. Poll smarter.**
- **What:** List new files starting after the newest known one, and check about every 15 s.
- **Why:** Each pass now downloads the whole day's listing, 255,258 bytes per product, when a start-after listing is 2,021 bytes [radar]. Faster checks should move the median from 77 s toward about 55-60 s, the floor set by when NOAA posts the mask (inference from measured posting times).
- **Effort:** Small. Handle the midnight UTC day change.
- **Owner's go:** Same restart as R1.

**R3. Add a 0-2 hour "radar projection".**
- **What:** Measure rain motion from the last two radar images, slide the newest image forward in 10-minute steps, and label the result "projection".
- **Why:**
  - Future radar is The Weather Channel's biggest visible advantage.
  - On a 0-1 match score for rain areas (FSS at 20 dBZ over 21 km; 1 is perfect), this beat both "no change" and the HRRR model at 30-90 minutes. Plains case: 0.97 / 0.91 / 0.86 vs HRRR 0.79 / 0.80 / 0.78.
  - It costs 0.28 s per update using libraries already installed [radar: nowcast/evaluate.py].
- **Effort:** Medium (1-2 days including the UI).
- **Owner's go:** No locally. Yes for live, which also needs A4.
- **Honest limit:** Only two cases were scored, one day, both outside New England (Plains and Florida). It cannot create new storms or grow them. Run a longer New England check before claiming accuracy.

**R4. Add HRRR future radar out to 18 hours.**
- **What:** Byte-range download HRRR's 15-minute simulated radar plus rain/snow/ice type (the `wrfsubhf` files, to 18 h). Optionally add the hourly radar to 48 h from the 00/06/12/18Z runs. Blend with R3 between +90 and +180 minutes.
- **Why:**
  - HRRR overtook the projection at about 2 hours in storms and about 3 hours in steady rain [radar].
  - It posts 50-55 minutes after the run starts, at about 35-40 MB per hourly run [radar: hrrr/list_subh.py].
  - This covers most of The Weather Channel's free 24-hour future radar. It does not reach their paid 72 hours.
- **Effort:** Medium (1-2 days).
- **Owner's go:** No locally. Yes for live.
- **Risk:** HRRR drew 20-30% less rain area than observed in both cases.

**R5. Add lightning.**
- **What:** Read the GOES-19 lightning mapper (GLM) files, one every 20 s. Keep good-quality flashes inside our map box for the last 15-30 minutes as fading dots, and add a "lightning within 10/30 miles of this beach" badge.
- **Why:**
  - The Weather Channel shows strikes and a 30-mile alert. For people on a beach, lightning is the highest-stakes signal (judgement).
  - GLM files reach NOAA's public storage a median 9 s after each window [radar: glm/latency.py].
- **Effort:** About 1 day. It reads about 76 MB/hour (about 1.8 GB/day) to keep only New England flashes.
- **Owner's go:** No locally. Yes for live.
- **Limit:** GLM is about 8 km detail and counts all lightning, not only ground strikes. Skip NOAA's MRMS ground-strike (NLDN) layer until its redistribution terms are checked.

**R6. Add rain start/stop times per beach, storm motion arrows and NWS warnings.**
- **What:**
  - Rain start and stop times per beach, from the R3 and R4 frames.
  - Motion arrows on storm cells.
  - NWS warnings from `api.weather.gov/alerts/active`. It answered in 1.1 s with 6.9 kB [radar].
- **Why:** These match The Weather Channel's rain timeline, storm tracks and warnings.
- **Effort:** Small to medium, after R3 and R4.
- **Owner's go:** Yes for live.

**R7. Optional:** hail size (MRMS MESH), NEXRAD storm tracks and single-site radar near Boston, Portland and New York.
- **Why:** These match paid Storm Radar features but add little for beach-goers [radar].
- **Effort:** Medium each.
- **Caveat:** The product meanings are general knowledge, not checked against NOAA's product spec.

## Where the reports disagree, and how I resolved it

1. **Bias.**
   - [sources] says GFS-Wave had "almost no bias" (+0.010 m) in the storm test.
   - [skill] says shelf buoys run 9-16% low.
   - Resolution: both agree buoy by buoy. [sources] also shows Boston's GFS error (0.303 m) above the pooled 0.275, and every model 0.31-0.39 m high at Nantucket Sound. The pooled figure hides a low shelf and a high sheltered bay cancelling out (inference). Trust the per-buoy numbers.
2. **Size of the error.**
   - [skill] 0-48 h RMSE is 0.19-0.22 m over 46 mostly calm days.
   - [sources] RMSE is 0.275 m over one 5-day storm, all leads to 120 h.
   - These are different samples, not a conflict. Storm days have bigger errors.
3. **Period error.**
   - [skill] average miss is 1.40 s (NOAA's primary period vs buoy peak period, 0-12 h).
   - [sources] error is 0.99 s (storm period, all leads).
   - [sources] also says the biggest swell train was within 2 s 84% of the time, while [skill] says 12 s+ swell is about 3.3 s short.
   - Different samples and period definitions. Not fully reconciled. The planning conclusion is the same in both: use partition periods (S4).
4. **Can NWPS be downloaded?** [skill] said unverified. [sources] found the files, downloaded 40 runs and scored them. Resolved: yes, it can.
5. **What Surfline does.** [skill] got HTTP 403 and verified nothing. [sources] read Surfline's own pages through web.archive.org copies. Resolved: Surfline's claims are quoted from their own archived pages. Neither report measured Surfline's actual accuracy.
6. **Weather Channel refresh rate.** [ops] says it is not documented. [radar] quotes their developer docs: "every 5 minutes". Resolved: the API refresh rate is documented; the phone app's rate is not.
7. **Radar single-copy lock.** [ops] recommends adding one. [radar] and STATUS.md say `fetch_radar.py` got a per-pass lock at 16:58 EDT today. I confirmed `locked_pass` in the file. Dropped from the plan.
8. **Radar cost per frame.** [radar] measured about 6 s; [ops] measured about 10 s. Both say the network dominates. This does not change the plan.
9. **Cause of the forecast failure.** All reports blamed the wavefield overflow. Since they finished, that code was changed, and the newest failure is a `fetch_ocean` timeout [check]. A1 covers both.

## What nobody could verify

- How close NE Surf is to Surfline. No Surfline data was used, and no surf-zone ground truth exists.
- Winter skill. The data covered late summer and autumn, with one big storm and no nor'easter. The storm test covered 5 days.
- Skill beyond 120 h, and whether the S1-S5 gains hold in other seasons.
- The Weather Channel app's refresh rate and past-loop length. How they make future radar (probably their GRAF model, inference). Their lightning source.
- The radar projection in New England weather (tested only in the Plains and Florida).
- Server prices for A4. Why the radar processes stopped before today's login-job install.

## Suggested overall order

1. A1: finish the build fix. Restart the forecast job on your go.
2. A2: publish the numbers even if drawing fails.
3. R1 and R2: radar flicker fix and smarter polling. Restart the radar job on your go.
4. S0: start the verification archive.
5. S1, S2, S3 and S4, built and holdout-tested locally.
6. A3: live polling. Include S1 in the same deploy on your go, because the live correction currently hurts beyond 12 h.
7. A4: radar host (account and cost, on your go). Use the interim option (a) or (b) until it is ready.
8. R3, then R4, then R5, then R6.
9. S5, then S6.
10. Later: S7 and S8.

## Decisions I need from you

1. Restart the forecast and radar login jobs to load fixes (A1, R1). Each restart interrupts the running job; see the warnings above.
2. Deploy to the live site: the polling schedule, tides best-effort and the calibration fix (A3, S1). Also choose the small live-only change or shipping the working-tree pipeline.
3. Radar hosting: which server, plus a Cloudflare R2 account. Or one of the $0 interim options (A4).
4. Whether Open-Meteo's non-commercial terms and CC BY credit are acceptable for ECMWF data (S2).
5. Whether to delete the 547 MB of orphaned build folders (A2).
6. Optional: a GitHub token for the Mac-triggered build (A5); the hardened login jobs (A6); and your Mac's sleep setting, which is yours to change.
7. Later: a source of surf-height observations and its licence (S8).
