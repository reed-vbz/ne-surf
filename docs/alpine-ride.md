# Alpine Ride

## Play a trail

Open Snow, choose a mountain, and open 3D terrain. Select **Ride** at the summit, or choose a trail and use **Ride** beside Fly. The profile shortcut starts at the home mountain, with Cannon as the fallback.

Use **Rider** to choose skis or a snowboard, lead foot, jacket, pants, helmet and goggles. Drag the model to turn it around. The weather control cycles through simulated lighting and snowfall.

Open the map button by the trail name to pick a line by position, search by name or difficulty, and zoom to its start and finish. The white dot marks the start. The orange square marks the finish. Signed-in riders can filter for unridden lines. Separate numbered sections of a trail reflect disconnected map geometry.

**Explore** follows the chosen line, with optional turns onto nearby downhill sections. Choose a junction once to arm a turn or again to cancel. Momentum and held controls carry over to the new section. On a small connecting section you can choose another trail at the finish.

**Gates** keeps the course fixed. Pass between the flags, aiming for the middle. Clean passes earn 100 points, centered passes earn 150, and chaining passes adds up to 100 per gate. A finish bonus scales with speed and successful passes. Hit 40%, 75% or all gates for one, two or three stars. Sections under 14 metres support Explore only.

| Action | Touch or mouse | Keyboard |
| --- | --- | --- |
| Turn | Drag across snow or hold either direction | A / D or left / right |
| Accelerate or brake | Hold Tuck or Brake | W / S or up / down |
| Jump or spin | Tap Jump, holding a turn for a 360 | Space |
| Join or cancel a branch | Tap the offered turn | E |
| Chase, wide, helmet views | Camera | C |
| Wind and edge effects, initially off | Speaker | M |
| Pause or return to play | Pause or Resume | P or Escape |

Tap the small map to switch between a north-up overview and upcoming turns. Pause or finish to share a public trail link. A game link opens directly, including on a first mobile visit. Ordinary forecast installation prompts still apply.

## Data boundaries

The existing mountain survey provides the elevation model, trail geometry and mapped lifts. The scene reuses the terrain renderer’s WebGL surface and returns it to the chart on exit. Trail widths, junctions, speed, gates, grooming, trees, light and snowfall are simulated. Unmapped locations offer a labeled practice slope. A simulated run conveys no information about real access, obstacles or open/closed status.

Guests can play without saving. Signing in allows a player to save one outfit and personal bests per mountain, line, sport and mode. Ties go to the faster time. The server validates public course identifiers, time and scoring bounds. A personal game record is client-simulated and never qualifies for actual ski totals, achievements, the GPS log or Crew rankings.

The private endpoint is `POST /api/crew/ride`. It checks the existing session and account binding. Writes require the matching profile, and gear updates require the current outfit revision. Only the owner can read their stored records. The game shares no GPS or account data in its links. Retry a failed save while the game is still open. Unsynced changes stay in memory.

## Release and checks

Apply `supabase/migrations/20261231000200_alpine_rides.sql` to the dedicated Nor’easter project before publishing the game. The existing restricted gateway calls the new `crew_api.ride` function. No new credentials are required. The migration is additive and uses owner-only row policies. Account exports include both new sections. The existing identity deletion cascades to both new tables.

Use the project lint, typecheck, Vitest, SQL and production build checks. The catalog audit requires tsx. Regenerate the private course validation index with the same script and `--catalog` only after changing terrain or trail geometry. Run it without flags to check all courses and the committed index.

```sh
node_modules/.bin/tsx scripts/check-ride.ts
```

For local browser checks pass the running local origin. Use the installed Chrome channel, a Chrome executable via `CHROME_PATH`, or Playwright WebKit via `WEBKIT_PATH`. The mobile Chromium check includes simultaneous touches. The checks use an isolated guest browser.

```sh
node scripts/check-ride-ui.mjs http://127.0.0.1:3000
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --insets
node scripts/check-ride-ui.mjs http://127.0.0.1:3000 --desktop
```
