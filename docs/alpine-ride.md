# Alpine Ride

## Play a trail

Open Snow, choose a mountain, and open 3D terrain. Select **Ride** at the summit to start on the summit lift. If the highest terrain is above the lifts, Ride selects the highest mapped aerial lift. At hills without a verified aerial lift, Ride starts on an upper trail or a labeled practice slope. To start directly on a trail, select it and use **Ride** beside Fly. The profile shortcut starts at the home mountain, with Cannon as the fallback.

Use **Rider** to choose skis or a snowboard, lead foot, jacket, pants, helmet and goggles. Drag the model to turn it around. The weather control cycles through simulated lighting and snowfall.

Open the map button by the trail name to pick a line by position, search by name or difficulty, and zoom to its start and finish. The white dot marks the start. The orange square marks the finish. Signed-in riders can filter for unridden lines. Separate numbered sections of a trail reflect disconnected map geometry.

Choose **Lifts** to switch to another upper terminal. Tap a dot on the map, tap again to cycle through overlapping tops, or search the list by lift name or type. The list shows the elevation of each top. The orange line previews the descent and dashed sections show simulated links. Choose **Use lift** and **Start ride**, or **Fly over** to scout it first. Share and replay return to the same start.

On a chairlift, the safety bar rises and your rider stands up and slides off the chair. A gondola or tram opens onto a short landing ramp. The game guides you through the exit turn before starting the clock and handing over steering. Pause and resume work throughout. Reduced motion skips the automatic movement.

Choose **Fly over** to scout the selected trail. Scrub the flight, pause, replay, or change speed between 0.5×, 1× and 2×. With reduced motion enabled, the flight starts paused. **Ride from here** drops you into Explore at the selected point. At the start or finish, **Ride from top** launches the complete course.

Choose **Start ride** for a full run. In **Explore**, release the controls to follow connecting trails downhill. The trail name changes at each junction while the clock and camera keep going. You can steer across the mountain or take a turn assist. Tap once to arm a turn or again to cancel. If you lose the line, pause and choose **Return to trail**. Folding or rotating the phone releases held controls. Touch again to steer.

An uninterrupted first trail can earn a personal best as you pass its end. The total descent time stays separate. Lift starts, drop-ins, changing trails or leaving the line before a split, and using **Return to trail** are unranked. You still see your elapsed time, distance and vertical drop. Flying never records a run.

Each descent aims for a reachable base on its side of the mountain. Two villages at the same resort can have different elevations. If the local terrain or survey ends first, the game shows a finish instead of claiming a base. These routes are for the game only.

**Gates** keeps the course fixed. Pass between the flags, aiming for the middle. Clean passes earn 100 points, centered passes earn 150, and chaining passes adds up to 100 per gate. A finish bonus scales with speed and successful passes. Hit 40%, 75% or all gates for one, two or three stars. Sections under 14 metres support Explore only.

| Action | Touch or mouse | Keyboard |
| --- | --- | --- |
| Turn | Drag across snow or hold either direction | A / D or left / right |
| Tuck | Hold Tuck or drag up | Hold W or ↑ |
| Brake | Hold Brake or drag down | Hold S or ↓ |
| Jump or spin | Tap Jump, holding a turn for a 360 | Space |
| Join or cancel a branch | Tap the offered turn | E |
| Chase, wide, helmet views | Camera | C |
| Wind and edge effects, initially off | Speaker | M |
| Pause or return to play | Pause or Resume | P or Escape |
| Play or pause the flight | Play or Pause | P |
| Return from the flight | Back | Escape |

For a speed run, choose **Cannon Mountain → Avalanche → Explore**. Hold Tuck from the start and let the rider follow the fall line. Both skis and boards can reach **65 mph** (about 105 km/h) on a sustained pitch above roughly 25°. The bar under the speed readout shows the build-up in a tuck. The speed turns orange at the limit. Short pitches may end before the rider builds enough speed. Turning adds drag, and Brake always takes priority over Tuck.

Tap the small map to switch between a north-up overview and upcoming turns. Pause or finish to share a public trail link. A game link opens directly, including on a first mobile visit. Ordinary forecast installation prompts still apply.

## Data boundaries

Rider joints follow the boots and hand targets. Tracks and spray stay in mountain coordinates. The renderer limits their history and reuses GPU buffers. Reduced motion disables the extra spray and the motion blur on moving gear. The same in-game speed ceiling bounds the simulation and the server's minimum completion time.

The existing mountain survey provides the elevation model, trail geometry and mapped lifts. The scene reuses the terrain renderer’s WebGL surface and returns it to the chart on exit. Speed, gates, grooming, light and snowfall are simulated. Unmapped locations offer a labeled practice slope. A simulated run conveys no information about real access, obstacles or open/closed status.

Where a trail survey ends, Explore can use a simulated link over the elevation model. These links stay inside the game.

The terrain map positions Summit and Base at the ski area's upper and lower terminals or mapped trail ends. They can belong to different lifts. Mid follows a central trail near half the vertical drop, using a mapped lift line where trail coverage is missing. An indoor run uses the midpoint along its lift because the elevation model measures the ground below the building. Without mapped geometry, the original forecast anchors remain. These display coordinates leave the three weather samples, their forecast elevations and the weather model unchanged.

The game uses mapped upper terminals and cable directions. The chair, ramp, turn and snow clearance are simulated. Obstructing buildings are hidden in the game only. No lift status is inferred.

The game and map share the [satellite-derived canopy and land-cover atlas](../scripts/alpine/README.md), branching geometry, planting coordinates, cleared areas, lift lanes and road and building footprints. Tree heights and extent are estimates. Trunk locations and species are illustrative. Forests remain passable during play. Branches can fade close to the camera to keep the rider visible. On lower graphics settings, distant trees share a silhouette and nearby trees keep a simpler outline. On a data-saving connection or during a slow download, the renderer estimates wooded patches from the existing aerial imagery. A transient failure retries the affected forest image once while the tab is visible. Returning to terrain cancels the ride without discarding the shared forest.

The game consumes at most one queued decoration per frame, without changing the course elevation survey mid-ride. A local index searches all nearby trail segments in ground metres. The selected trail can change without reloading the map or allocating another resort texture.

Guests can play without saving. Signing in allows a player to save one outfit and personal bests per mountain, line, sport and mode. Ties go to the faster time. The server validates public course identifiers, time and scoring bounds. A personal game record is client-simulated and never qualifies for actual ski totals, achievements, the GPS log or Crew rankings.

The private endpoint is `POST /api/crew/ride`. It checks the existing session and account binding. Writes require the matching profile, and gear updates require the current outfit revision. Only the owner can read their stored records. The game shares no GPS or account data in its links. Retry a failed save while the game is still open. Unsynced changes stay in memory.

## Release and checks

Apply `supabase/migrations/20261231000200_alpine_rides.sql` to the dedicated Nor’easter project before publishing the game. The existing restricted gateway calls the new `crew_api.ride` function. No new credentials are required. The migration is additive and uses owner-only row policies. Account exports include both new sections. The existing identity deletion cascades to both new tables.

Use the project lint, typecheck, Vitest, SQL and production build checks. The catalog audit requires tsx. Run it without flags to check all courses, terminal approaches, tree clearance, camera paths and the committed indexes. Add `--steering` to test left and right button presses on skis and boards on ski-area descents at least 60 metres long. After changing the survey, use `--catalog` to refresh the lift index, then `--stations` to rebuild ski-area display pins from those lift matches. Run `--catalog` again to update any practice starts that depend on the new pins. Verify by running the audit without generation flags.

```sh
node_modules/.bin/tsx scripts/check-alpine.ts
node_modules/.bin/tsx scripts/check-ride.ts
node_modules/.bin/tsx scripts/check-ride.ts --steering
```

For local browser checks pass the running local origin. Use the installed Chrome channel, a Chrome executable via `CHROME_PATH`, or Playwright WebKit via `WEBKIT_PATH`. The mobile Chromium check includes simultaneous touches. The checks use an isolated guest browser. Use `--duo` for [Duo Safari viewport sizes](https://webkit.org/blog/18486/webkit-features-for-safari-27-1/), `--keyboard` for search when the keyboard is open and `--lift-run` for a full lift-to-base descent, replay and sharing.

```sh
node scripts/check-ride-ui.mjs http://127.0.0.1:3000
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --duo --lift-run --keyboard
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --insets
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --desktop
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --tuck
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --desktop --tuck
```
