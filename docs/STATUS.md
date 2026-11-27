# ne-surf — working status (2026-10-18)

One page for everything in flight on this app: what exists, what was changed in the last two days, what is verified,
what is still broken, and what we keep trying to fix. Local only. Nothing here has been pushed, deployed or published.

## Where things live

| Thing | Location |
|---|---|
| This working tree (Claude) | `~/Claude/ne-surf-claude`, dev server port 3002 (moved 2026-09-27 out of the iCloud-synced Documents folder, where macOS had put it under "Documents - Reed’s MacBook Pro - 1/Codex/…") |
| Codex agent's tree | `~/Documents/Documents - Reed’s MacBook Pro - 1/Codex/2026-09-21/act-as-a-panel-of-world/work/ne-surf`, port 3001 — a concurrent agent edits it; none of the fixes below are in it |
| Original project | `~/Claude/ne-surf`, live at https://ne-surf.vercel.app (untouched by this work) |
| Rendering notes | `docs/swell-rendering.md` (one section per pass, newest first) |
| Forecast cache | `public/cache/runs/<run>/…` (`wide-wavefield`, `swell-chart`, `wavefield`, `ww3`, `hrrr`), storms at `public/cache/storms/latest.json` |
| Screenshots from verification | scratchpad `shots/` (final-*, surface-*, fix-*, fix2-*) |

## What the map is supposed to show (the agreed picture)

- Fixed New England overview, zoom only, no panning. Real coastline, bathymetry visible under the swell.
- **Direction streaks**: NOAA propagation direction per grid cell for the selected hour (regional 3-hourly field inside
  the ocean domain, global 0.25° chart outside). They change with the forecast hour. Motion shows direction, not speed.
- **Crests** from zoom 8 near the coast only: one refracted travel-time system (backend eikonal on ETOPO1 + client CRM
  refinement at 185 m), width by Hs, faded in island lees and beyond ~30 km from shore. No white fill, no foam.
- **3D** button: tilts the map and lifts the land relief. The 3D swell surface (striped wave mesh at zoom ≥ 10) was
  REMOVED 2026-09-28 at Reed's request ("does not work properly"); the tilted view shows the same wave-height colour and
  swell arrows as the flat map. Layer archived at workers/.scratch/SwellSurfaceLayer.ts.bak (never tracked in git).
- **Radar** button: off until clicked; no face turns it on (2026-10-15). NOAA MRMS radar image every 2 minutes with a
  2-hour loop (see the 2026-09-29 evening section). In the 3D view: Storm tops only, with snow, mix and ice in the flat
  radar's colours (the other eight looks were retired 2026-10-15). Hidden when the newest frame is older than 30 min, and
  the bar then says "radar paused · newest scan N min old".
- Clear source/valid-time metadata under the legend; reference frames are labelled, never silently shown as exact.

## The phone layout: D · "A + C" (2026-10-18) — LIVE in production; phones only; desktop and tablets unchanged

Reed (/design:design-system, 2026-10-17): the mobile version "has way to much going on… I want options". The canvas
https://claude.ai/artifact/BCDxQBfxSZjwFA12GA4782 had A Quiet map, B My spots, C Best now; he asked for "a hybrid of A and C"
(row D), then "go with D", then "push to live once complete". Below 744 px (`usePhone`) the app is now:

- **A time chip** (top left; the forecast data details, units and high contrast as before) and **two map buttons** (top
  right): Layers and Locate. The 11-button rail, the top card, the week sheet, the bottom pills and the first-run hint are not
  rendered on phones.
- **One sheet, only as tall as its answer**, above a **Surf · Snow · Weather tab bar**. Drag or tap its grabber to fold it to
  its first line (the map re-frames into the room). It glides to a new height when the content changes and steps aside for the
  drawer, a place or mountain panel, the Places list, the Mountains list and the Layers sheet. It publishes `--d-foot`; every
  map framing (region, coast, beach, cluster, mountain) clears it. Max 64 % of the screen; under 760 px tall it tightens.
- **Surf**: "When it’s good this week" + the week's best window (day, hour, rating word and colour, wind words, which breaks,
  the height), "ALSO GOOD" (the soonest other Good day) and a 7-day strip (each day's best; today counts only daylight hours
  still to come, and after dark the cell is NOW). No Good window: "Nothing Good this week" + a BEST CHANCE card. A phone opens on
  the answer's hour (unless a link or the viewer chose one); Surf keeps its own hour across visits to the other faces.
- **The map lights the answer**: the breaks at the shown hour's best rating (none when that is Poor) get a halo and a name
  pill; the rest are quiet dots; a group is a word ("4 breaks", or "Ogunquit Rivermouth + 2" when it holds a lit break); the
  open break is a 46 px pin with its height. Buoys are hollow rings on phones. Callouts are off on phones.
- **A break** opens in the same sheet (tap the answer card, a pin, or a Places row): back, name, area, webcams, star, the
  break's best this week, swell / wind / tide at the shown hour, its own 7-day strip, water, Hours · Charts · Share · More
  (More = the full place panel, which closes back to the break). No peek card on phones.
- **Snow**: one sentence for New England's ranges through the run's end (lib/answers.ts `snowWords`: "No new snow in New
  England's mountains through …", "A dusting in 3 New England ranges by Wed Oct 28, the most at Mount Washington.", "Up to
  N in at … by …"); when New England is dry, "MOST IN THE REGION" (the biggest total anywhere on the map, by range); when it
  is not, the days with New England's new snow. The map frames New England's mountains and the clock goes to the run's end,
  so the paint, the chip ("New snow by Wed Oct 28") and the sentence agree. "Tell me when it’s coming" is preview-only (the
  Sign up sheet). MOUNTAINS opens the Mountains list.
- **Weather**: the radar in words (lib/radarWords.ts + lib/useRadarWords.ts): the newest frame's New England crop is read
  back through the key's own colours, a quarter size and unsmoothed, into wet areas named with the map's towns ("Light snow
  on the radar, from Saratoga Springs to Pittsfield."); strength from what three in four of an area's samples show, "heavy in
  places" for a heavy core; New England first, weather only beyond it said as that; a frame over 30 min old is not described
  as now ("No live radar right now: the newest scan is N hours old."). WIND AT THE COAST (lib/answers.ts `coastWindWords`
  from the breaks' winds at the hour). "Show the radar" turns the layer on (it stays off until then, Reed 2026-10-15); the
  time bar sits in the sheet. The map frames the whole region.
- **Layers sheet** (components/d/DLayers.tsx): Swell, Radar, Wind, Temperature, Snow, Ocean depth as named switches (any
  together); snow options when snow is on; Flat / 3D; New England / The coast; swell motion; swell colours; Install on short
  phones.

Files: components/d/{DPhone,DLayers,slot}.tsx + d.css; lib/answers.ts, lib/radarWords.ts, lib/useRadarWords.ts (+ tests);
lib/snowSummary.ts (per-range totals, per day too); MarineMap (phoneD, litIds, onPalette props; the time bar is portaled into
the sheet's slot; label rules; framing pads; a `nesurf-fit-coast` event; credits folding re-lays the pins); page.tsx builds
the phone model from the same points as the pins; OverviewScreen renders DPhone instead of the phone chrome; Glyph gained
layers, search, back, close, cloud, cam, clock, chevron.

Checked (2026-10-18, dev server): tsc, eslint on all source (the 28 errors left are in `.vercel/output`), vitest 40 files
/ 358 tests; phone screenshots at 320x568, 375x667, 390x844, 430x932 and 393x852 with a notch inset for every face, a break,
Layers, Places, radar on, folded, the Mountains list and a mountain card, the drawer, the full panel and Back; the
no-overlapping-words check: 0 covered texts over 20 desktop/tablet screens and over every phone state; a face-switching run
(Surf → Weather → Surf → a day → Snow → Surf) with no page errors.

Traps found on the way: a phone name tag sat 20 px from its pin while the pin still claimed 44 px, so every name collided
with its own pin (pins now claim what is drawn); the map credits open full width for 5 s right above the sheet and hid the
south end of the coast, and nothing laid the pins out again when they folded (they do now); the Mountains list and the
mountain card live inside the map, which stacks under the page's chrome, so the sheet steps aside for them (`:has()`); the
radar frames' light echoes fade with alpha but keep the key's colour, so the colour (not the alpha) gives the dBZ.

Not done: the canvas mockups named Old Orchard and Popham, which are not app breaks (the app's 14 are). "YOUR MOUNTAINS"
(D3) needs stars for mountains, which do not exist (stars are for breaks), so the row opens the Mountains list instead.

**Production (2026-10-18, 1:45 AM)**, Reed: "push to live once complete". Preview first: ne-surf-qewa0doh0 (build
e49d9cf-mvde8d9f), e2e 36/36, 0 covered texts. Then ne-surf.vercel.app → ne-surf-d0kw6jxnx (build e49d9cf-mvdeii88, swell
and snow runs 2026101800) through the scratchpad deploy-prod.sh; `NEXT_PUBLIC_ACCOUNTS` set nowhere. Checked on production:
e2e 36/36; 0 covered texts over 30 phone screens (320, 390, 430 wide) and 10 desktop/tablet screens (1440x900, 834x1194);
Surf, a break, Snow, Weather and Layers at 390x844 with no page errors; "Tell me when it’s coming" and Sign up absent (Snow
sheet, installed phone, Layers on a short phone, installed desktop) and present on the preview, the control. Rollback:
ne-surf-hyfdkus3c (807793e-mvcsw1c8, checked still serving). The data is frozen at deploy time, so from 30 min after it the
Weather sentence says "No live radar right now: the newest scan is … old." until the data host is live.

## Nor’east: the new name, and a Sign up placeholder (2026-10-17, afternoon) — name LIVE in production; Sign up preview-only

**Production (2026-10-17, 3:40 PM)**, Reed: "push to live". ne-surf.vercel.app → ne-surf-hyfdkus3c (build 807793e-mvcsw1c8,
snow run 2026101718), the production steps of the 2:40 PM release; `NEXT_PUBLIC_ACCOUNTS` set nowhere in that build (env
file, script, shell). Checked on production: no Sign up button anywhere (installed phone, 320 px, desktop; Install in Safari),
titles and manifest say Nor’east, e2e 36/36, 11 screens with 1,841 requests none failed, the notice on the new build.
Rollback: ne-surf-ibgcw0vtl (3d7b452). Seen in the real-update watch on production: the page's own 1-minute check ran 3 s
before it was brought back, while the deploy was landing, and got the old build; the wake reused that answer (the 10 s "one
question per flick" window in AppShell) and the page reloaded only at the next switch-back, ~20 s later. It needs a check
in the 10 s before the return (on a phone a page in the background has its timers suspended); the update arrives one
switch later. Not changed; the watch script now waits past the window.

Reed: "rename the app - Nor’east", and a placeholder for a free account he can look at on his phone (he picked "Free sign-up
screen in NE Surf" over a native iPhone app; Xcode isn't on this Mac anyway, only the Command Line Tools). Commit 699971a.

**The name** is in every place the app shows one: the titles and their template, the manifest (name, short_name) and Apple's
home-screen title, the install steps, the "updated" and "installed" notices, the offline and error screens, the About page,
the spot/mountain page headers and share text, the Ocean explorer's eyebrow, the brand lockup SVG and the link-preview
picture. Written "Nor’east" (U+2019); the wordmark styles upper-case it to NOR’EAST. Storage keys (`ne-surf-*`), class names
(`nesurf-*`), file names and the web address stay, so nobody's settings reset. The link picture was re-rendered with the
2026-10-16 recipe (map at 1200x630 @2x from `next dev`, which alone exposes `window.__map`, the gradient, mark and lines);
the longer word at 46 px ran into the map's own "Concord" label (part of the basemap imagery, not a layer we can filter), so
it is 42 px at .1em and ends clear of it as the old word did. An iPhone keeps the home-screen label it was given at install:
the icon still says NE Surf until it is removed and added again.

**Sign up** (`components/app/AccountButton.tsx`): "Sign up free" takes the Install button's place in the bottom row once that
is gone (installed, "Not now", or no install offered), so the row stays three on a phone ("Sign up" under 375 px, the icon
under 360). The sheet (the Install sheet's dialog and card): COMING SOON, "Your free Nor’east account", two promises (starred
spots and mountains on every device; a heads-up for good surf or new snow), then Continue with Apple, Google (their marks and
Google's dark button colours) and email; each only answers "Sign-up isn't open yet. Nothing was sent." Nothing is sent or
kept. Compiled in only when `NEXT_PUBLIC_ACCOUNTS=preview` at build time (and in `next dev`): the preview's
`.vercel/.env.preview.local` and the preview redeploy set it; production builds must not.

**Checked:** tsc, eslint, vitest 331/331; 0 covered words in 72 screens with Sign up showing (phones 320-430 wide, tablets,
desktops, a notched iPhone upright and sideways; overlap.mjs `ACCOUNT=1` = running installed); on the live preview
(ne-surf-govg0rofq, build 699971a-mvcrxmbu, snow run 2026101718): the button on an installed phone, at 320 px and on a
desktop, Install instead of it in Safari, the sheet and its answer, no errors; 11 screens, 1,865 requests, none failed; and
a real update: a phone-size page on the old build reloaded itself onto the new one, kept its place and said "Nor’east
updated to the latest version". Production (3d7b452) untouched: its manifest still says NE Surf.

## Installable app + auto-update (2026-10-17) — LIVE in production (ne-surf.vercel.app), frozen data; code in local commits

Reed: "prepare to turn this into an application that forms to your phone or can be turned into an app. Make a button that is
easy to click on that help you add to home screen. I also want an auto update mode on so when I push updates it gets updated
for all users." The manifest, icons and iPhone tags were already there (2026-10-12 app shell); this adds the rest.

**Install button** (`components/app/InstallButton.tsx`, `installState.ts`, `lib/install.ts`): third pill in the map's bottom
row, "Install app" ("Install" under 375 px, the icon alone under 360 px, where the map credits' (i) leaves 72 px). Where
Chromium offers its install dialog (Android Chrome, Samsung Internet, desktop Chrome/Edge, after ~30 s and a tap) one tap opens
it; the dialog can arrive before React runs, so a one-line head script in `app/layout.tsx` keeps it (and keeps Chrome's own
mini-bar away). Everywhere else the button opens that browser's steps in a sheet (a native modal `<dialog>`): iPhone Safari
(••• beside the address bar, Share, Add to Home Screen, keep Open as Web App on; or Share in the toolbar on older layouts),
Chrome/Firefox/Edge on iOS, a link opened inside Instagram/Facebook/the Google app (open it in Safari first, Copy link), Android
browsers without the dialog, Android in-app browsers, Safari on a Mac (File, Add to Dock). Gone when running installed
(`display-mode` or iOS `navigator.standalone`), after an install on this device, for 30 days after "Not now" or "Done", and
while the drawer or a place panel is open (beside a phone's notch the drawer reached it). Desktop Firefox and a desktop Chrome
that hasn't offered its dialog get no button. Preview in `next dev` only: `?install=ios-safari` (or ios-browser, ios-inapp,
android, android-inapp, mac-safari) shows the button and that sheet in any browser, the preview pane included. iOS 26 steps checked against two current guides (sources in the session); not
tried on a real iPhone.

**Auto-update** (`components/app/AppShell.tsx` in the root layout, rules in `lib/appUpdate.ts`, endpoint `app/api/version`):
every build gets an id (commit + build time, `next.config.ts` NEXT_PUBLIC_BUILD_ID, the same in every build worker); open
copies ask `/api/version` (dynamic, no-store) when the app is brought back to the screen, every 5 minutes while open, when back
online, a minute after loading, and when a part of the page fails to load (the old build's files are gone after a deploy; also
from `app/error.tsx`). On a new build: reload at once on a wake or a failed chunk; while in use, never under the viewer's
hands: when the app goes into the background (unseen), or after 10 minutes untouched. One reload per new build per 10 minutes
(sessionStorage guard; no storage, no auto reload), so a cache that still serves the old page can't loop it. The view survives
(URL state), and "NE Surf updated to the latest version" shows when the viewer next looks. The build is printed in the data
details ("About this model": App …) to check a friend's phone. Production builds only; `next dev` keeps Fast Refresh.

**Service worker** (`public/sw.js`, served no-cache via next.config `headers()`): navigations network-first with navigation
preload (no wait added), `public/offline.html` (self-contained, reloads itself when back online) when there is no network;
nothing else is touched or cached, so data and deploys are never stale. Installs at once (skipWaiting + claim). Kill switch:
ship a version whose activate calls `self.registration.unregister()`. Chrome's install prompt needs this fetch handler
(Chrome blog "Revisiting Chrome's installability criteria"; the menu install doesn't).

**Fits the phone.** Installed on an iPhone the status bar is see-through over the map (black-translucent): the top card and
everything else already cleared it; a soft shade under the clock keeps it readable over bright water. Next writes only
`mobile-web-app-capable`; `apple-mobile-web-app-capable` is now added too (iOS reads the status-bar style with Apple's own tag).
Phone on its side: the notch's side insets were ignored, so the top card, the rail, the Places panel, the drawer, the Mountains
list, the cam viewer, the place panels, the time bar beside a panel, the credits beside the drawer and the spot/mountain pages
ran under the camera cutout; all now step in by `env(safe-area-inset-left/right)`; the rail also clears a top inset when the
card doesn't reach it (an iPad's status bar). The bar's room beside the pills follows the row's measured edge
(`--nesurf-pills-r`, OverviewScreen) now that the row is longer.

**Verified** (headless Chrome 151 against a production build on port 3007; scratchpad `pwa/`):
- e2e 36/36: worker active and controlling; manifest parses; Chrome reports no installability errors (normal profile:
  Playwright's contexts are incognito, where Chrome never installs); offline navigation shows the offline screen and coming back
  online loads the map by itself; same build + wake = no reload; new build + wake = reload, view kept, notice shown; a reload
  that still brings the old page doesn't loop; new build while in use = no reload until the page is hidden, notice when back;
  a ChunkLoadError reloads onto the new build; desktop: no button until Chrome's dialog, one tap opens it, "no" = snoozed,
  install = gone + "NE Surf is installed", both remembered over a reload; installed on an iPhone (navigator.standalone): no
  button, the shade fills the 59 px inset. A deploy is simulated by answering /api/version with another build.
- Safe areas (CDP `Emulation.setSafeAreaInsetsOverride`): iPhone landscape 852x393 (59/59/21), portrait 393x852 (59/34) and an
  iPad 834x1194 (24/20), 13 states each: no text or control inside a notch or home-indicator band (scrolling sheets and pages
  scroll under it by design).
- No covered words: 0 in 96 screens (16 sizes x 6 states incl. the first-run card, with the button shown; desktop sizes get a
  synthetic install dialog so the button is there). Bottom-row boxes clear at 320, 359, 360, 375 px and on sides/desktops.
- tsc, eslint (one old font warning), vitest 331/331 (new: `install.test.ts`, `appUpdate.test.ts`), production pages without
  console errors.
- Not verified: a real iPhone or Android phone (the install steps, the status bar, the offline screen in the installed app).

**Phone-test preview (2026-10-17, 2 PM).** https://ne-surf-preview.vercel.app, an alias on a Vercel *preview* deployment of the
`ne-surf` project (team vbz-s-projects; first one ne-surf-f245yblt4, build e636962-mvcotjzg). Production (ne-surf.vercel.app)
untouched. Built here, not by Vercel: the project's preview env points `NEXT_PUBLIC_CACHE_BASE` at the private repo's raw files
(404), so `.vercel/.env.preview.local` says `/cache` and the build bundles a frozen copy of `public/cache`, trimmed to what the
app reads (157 MB: the newest swell and snow runs; no ocean, snow replay, older runs or the legacy top-level folders; list from
a crawl of every face). Being frozen, its radar reads "paused" half an hour after the deploy and the forecast pill turns amber
("late") 12 h after the run was published. Vercel Authentication was switched OFF on the project with Reed's OK (ssoProtection
was `{"deploymentType":"all_except_custom_domains"}`, now null): an app on an iPhone's home screen keeps cookies apart from
Safari's, so it could never get past Vercel's login. Every ne-surf preview link is public now. To lock them again, PATCH
`/v9/projects/ne-surf?teamId=team_0LQU8zBnj1S9hh0ezFQcpJ86` (`vercel api … -X PATCH --input -`) with that object back.
Checked on the live preview: e2e 36/36 (installable, worker, offline screen, every update rule); 11 screens at phone and desktop
size, 1,836 requests, none failed, no console errors, pages under 1 s; `/sw.js` no-cache as JavaScript, `/api/version`
no-store and never served from Vercel's cache. A new build for the update test: `vercel build` (as above), the same trim in
`.vercel/output/static/cache` (hard links to `public/`: the real data stays), `vercel deploy --prebuilt`, then
`vercel alias set <new url> ne-surf-preview.vercel.app` (all `--scope vbz-s-projects`).

**Update pushed for real (2026-10-17, 2:13 PM)**, Reed: "push the update". ne-surf-fpgwi1v3o (build ddbcf4d-mvcprwrg, same
swell run 2026101712, radar to 2:10 PM); build + trim + deploy + alias took 52 s, and the alias served the new build within
seconds. Nothing simulated: a phone-size page that had loaded the old build (e636962-mvcotjzg) stayed open in the background
through the deploy; on coming back it reloaded itself onto ddbcf4d-mvcprwrg, kept its place (`?spot=…`), no page errors, and a
later wake reloaded nothing. The notice, recorded on the real new build in the state that reload leaves: shown 1.3 s after the
page starts, on screen 3.5 s, once (a reload by hand shows nothing). (A first test run looked for it 8 s after the wake, after
it had gone.) Skew protection doesn't pin `/api/version` to the old deployment, so an open copy sees a new deploy at once.
Recheck of the new deployment: 11 screens, 1,825 requests, none failed, no console errors.

**Production (2026-10-17, 2:40 PM)**, Reed: "it is updated push to live production" (his installed preview app had updated
itself). https://ne-surf.vercel.app → ne-surf-ibgcw0vtl (build 3d7b452-mvcqr517: the approved code plus doc commits), built
here with `vercel build --prod` and `deploy --prebuilt --prod`, the same trimmed frozen data (swell + snow runs 2026101712).
Only `.vercel/.env.production.local` (local, git-ignored) says `/cache`; the project's stored Production variable still points
at the private repo. It replaced ne-surf-r1xz5k02e (dpl_H8Mt2P3Tqyw8P31jyLXytiAf3tsk, built by Git from 318c9a6 on
2026-09-22), which showed no data (`/cache` 404). Checked on production: e2e 36/36; 11 screens, 1,876 requests, none failed.
Traps: (1) the data is frozen: the radar pauses half an hour after a deploy and the forecast pill turns amber ~1:20 AM
2026-10-18 unless it is deployed again (or the data host of docs/go-live.md takes over); (2) the project's Git integration
still builds production from reed-vbz/ne-surf `main`: a push there replaces this with a build that has no data; until the data
host exists, production goes out from here (scratchpad `pwa/deploy-prod.sh` this session: the preview steps with `--prod`);
(3) Reed's home-screen app is the preview (ne-surf-preview.vercel.app); production is a separate install.

Open, not done: the peek card can sit 11 px over the time bar on an iPhone on its side (the card's 140 px floor is more than
the 131 px between the card and the bar there; older than this work). App-store packages (Play Store via a Trusted Web
Activity, App Store via a wrapper) start from this manifest (e.g. PWABuilder); not started.

## Speed and layout pass (2026-10-16) — local commit, nothing deployed

Reed: "make the entire software for both mobile and desktop extremely fast and fluid no lags. No overlapping words on screens
... Go through the entire software and search for issues causing lags." Measured with headless Chrome (desktop 1440x900; phone
390x844, DPR 3, CPU slowed 4x), checked for overlaps at 11 window sizes x 7 states (scratchpad `pw/layout.mjs`).

**Speed** (what each frame and each step no longer does)
- Drawing: deck's canvas at most 2x the screen (was 3x on phones), MapLibre's basemap at 1x, no preserved drawing buffer.
  Zooming no longer rebuilds every terrain and seafloor tile (zoom-only values moved into draw, zRange memoised).
- Parsing: date formatters built once (`lib/fmt.ts`), series times parsed once per array (`lib/seriesTimes.ts`), tide extremes
  once per list; a poll whose file has the same ETag reuses the parsed object (`lib/cache.ts`); swell-chart frames cached by
  content name, their pictures for the last 8 frames, blur in running sums, contours visit only crossed cells.
- Work skipped: the coastal solve and SWAN preview only when a mode needs them; the wavefield per step, not per run.
- Interaction: the time-bar drag seeks once per frame and the clock message is throttled; the header re-fits only when its
  edge moves; pin labels measure the panels once per gesture; pin markup is diffed; the Mountains list rows are memoised
  and `content-visibility: auto`; backdrop blur gone; the near-me pulse runs on the compositor; hidden foam paused.
- Text layers: the town and lake layout keys on where the pins stand, not on the hour's numbers, and reuses its result while
  unchanged: a new data array re-lays every glyph (it cost 900 ms of blocking per weather Play on a phone in the first try).
- iOS before 17.4: `AbortSignal.any` / `AbortSignal.timeout` threw there, so the swell chart or snow never loaded (`lib/abort.ts`).

**No overlapping words** (layout audit: 0 text overlaps in 77 screens. The first run flagged 208 pairs in 66, many of them
text merely hidden under a solid panel, which that first checker counted; the real ones are fixed below)
- Place panels stand under the top widget and left of the rail (`--nesurf-rail-w`, MarineMap); up to 900 px a solid bottom
  sheet (was 96 % opaque, and a side panel squeezed the time bar to nothing). One right-side panel at a time.
- Time bar: clear of the spot list (`--nesurf-places-w`, OverviewScreen), beside it from 1400 px, else under it at its width
  with the list ending above it; its top edge re-measured when a panel opens (it moves without resizing). Its insides follow
  its own width (a size container). Day labels are laid out in pixels: one that would touch another is left out.
- Peek card: flips only to a side where it fits, the map moves to bring all of it into view (the app's own moves only), and
  on a phone on its side it drops its camera row to fit. Rail hidden under phone cards and sheets.
- Phone on its side (844x390): the card starts folded, the rail starts at the top when the card does not reach it
  (`--nesurf-rail-top`), the bar comes down to the bottom row; the rail never collapses under one button (it was a 552 px strip).
- Small fixes: "10+ ft" no longer ran back over the "6"; the rail and the credits step 444 px beside the drawer (404 overlapped
  it by 28 px); the week chart's top number stays inside its column; long Places names wrap to two lines instead of "...";
  "Link copied" shows above the panels; the open credits are solid; under 1100 px the week cards start folded (the card was
  502 px of a 768 px window).
- Map names (`components/map/labelDeclutter.ts`): towns by rank, then lakes, each only where its whole box clears every name
  kept before it, the beach pins and their tags, and on the Snow face the mountains' labels (deck's collision pass tests one
  point per label, so Norfolk and Virginia Beach, Manchester and McIntyre overlapped). The text layers wait for Barlow
  (deck builds a font's glyph atlas once and never rebuilds it), the fonts' hosts are preconnected.

**Speed, before and after.** The last commit (9dc22a5) and this one, both production builds on the same live data, run back to
back, two rounds each (mean); phone = 390x844, DPR 3, CPU 4x slower. fps / visible hitches (> 50 ms) / main-thread blocking (ms):

| Phone | 9dc22a5 | this pass |
|---|---|---|
| Radar on | 36 fps · 51 · 3 795 | 78 fps · 43 · 990 |
| Weather Play | 37 fps · 13 · 2 040 | 72 fps · 12 · 697 |
| Swell Play | 29 fps · 38 · 2 088 | 41 fps · 29 · 1 076 |
| Snow Play | 68 fps · 13 · 285 | 89 fps · 3 · 3 |
| Pan and zoom | 60 fps · 16 · 212 | 71 fps · 5 · 49 |
| Snow pan and zoom | 55 fps · 30 · 878 | 67 fps · 18 · 263 |
| Weather pan and zoom | 70 fps · 7 · 260 | 77 fps · 2 · 16 |
| 3D radar | 39 fps · 96 · 2 114 | 41 fps · 79 · 1 431 |
| Load, first 15 s blocking (Surf / Snow / Weather) | 3 978 / 4 105 / 3 668 | 3 191 / 3 772 / 2 954 |

| Desktop (1440x900, one round) | 9dc22a5 | this pass |
|---|---|---|
| Swell Play | 110 fps · 5 · 178 | 118 fps · 0 · 0 |
| Weather Play | 106 fps · 8 · 345 | 115 fps · 1 · 22 |
| Radar on | 102 fps · 5 · 86 | 112 fps · 2 · 3 |
| Day cards (tap three days) | 95 fps · 3 · 163 | 109 fps · 1 · 16 |
| 3D radar | 115 fps · 0 · 0 | 114 fps · 1 · 11 |
| Load, first 15 s blocking (Surf / Snow / Weather) | 546 / 609 / 493 | 427 / 381 / 365 |
| Largest paint, Surf / Snow | 672 / 792 ms | 492 / 552 ms |
| JavaScript on first load | 1 047 KB | 969 KB |

(The "day cards" run is background work on a phone, where the cards are in a closed sheet: 0 and 59 ms before, 327 and
19 ms after, i.e. noise. The first baseline, taken the night before, had loaded half the Snow and Weather data in its
window, so its numbers for those faces were not comparable; this table replaces it.)

**Not done** (measured, left for later): MapboxOverlay draws deck twice per frame while the map moves (deck redraws on the
map's render and again in its own loop); radar frames are uploaded as full textures (26 MB); the 18 MB of GeoJSON is parsed
on the main thread at load (most of the phone's load-time blocking).

**Traps found**
- deck.gl's font atlas is keyed on the family string alone: built before the web font arrives, it stays in the fallback.
- A new `data` array on a TextLayer regenerates every glyph; keep the array identical when the content is.
- towns.json was fetched into state only with the temperature on; the name layout needs it always.
- `window` in a `useState` initializer outside a try broke the server render ("Switched to client rendering").
- The React Compiler lint treats a DOM node held in state as immutable: write through the marker's `getElement()`.
- A ResizeObserver does not fire when an element only moves: the bar's edge needed a MutationObserver on the panel switches.

## Going live for friends: data host, bucket, app fixes (2026-10-15) — nothing deployed

Reed: "the radar is always on it needs to only be turned on when clicked. I do not want topographical lines on the radar in
3d view. It needs to look the same in 3d view for snow as well. This version needs to ready across the entire app to be good
to push live for mobile and desktop for friends to use". Picks: Snowstorm colours only · Storm tops only · Cloud job +
storage · Preview link first. Design and checklist: `docs/go-live.md`; server setup: `deploy/README.md`. Local commits only.

- **ca10ad6, radar:**
  - The radar is off until clicked.
  - The 3D radar is Storm tops alone: no option bar and no height lines.
  - Snow, mix and ice tops take the flat radar's colours. Snow and sleet tops are read at 11 dBZ.
  - The storm cells are retired.
- **754ef5a, app ready for friends:**
  - Error screens, and a map boundary when WebGL 2 is off.
  - Stale and failure notes for radar, weather and snow, and a late-run flag.
  - The phone rail wraps into columns: 4 buttons fell off an iPhone SE.
  - Credits fold away.
  - Day cards never cut words.
  - The live-buoy pass is capped at 12 s, with plain timers: in Node 22.11 a garbage-collected `AbortSignal.timeout`
    inside `AbortSignal.any` never fires.
  - Touch fixes.
  - A link preview image, and clean titles.
  - Test links are off in production.
- **08131d7, data pipeline:**
  - `publish_bucket.py` mirrors the data to an S3-compatible bucket: data first, index last, deletes 20 min late, a year's
    cache only on stamped names.
  - `deploy/` holds the Docker image, which runs the worker tests at build, the compose file with six services, and the
    `host.env` template.
  - The jobs were made safe to leave alone: one bad radar scan is skipped; weather frames get per-cycle names; Linux
    gets an atomic run swap; buoy and tide failures stay contained; snow caches are pruned.
  - `forecast-backfill` (manual) replaces the data-branch schedule.
- **Snow outage:** NOAA's NBM COG bucket has had nothing after 2026-10-13 11Z, which froze the snow forecast at the
  2026-10-13 06Z cycle. The job now accepts a cycle whose GRIB2 core is complete. A trial build of 2026101512 finished ok.
- **Verified:**
  - A production build reading every file from a stand-in bucket on another origin, at phone and desktop sizes: no failed
    requests and no errors.
  - tsc and eslint clean.
  - vitest 310 passed.
  - pytest 476 passed: 467, plus the 9 geometry tests, run with `contourpy` from a scratch folder because the Mac's
    `workers/.venv` lacks it.
- **Not verified:**
  - The Docker image: there is no Docker on this Mac.
  - The real bucket and server: Reed's accounts.
  - A real iPhone.
  - Bytes per typical visit.
- **Cost:** about $53 a month (8 GiB droplet $48 + Space $5). The "few dollars" first said in chat was wrong.
- **Open, needs Reed:**
  - The accounts and keys (checklist in `docs/go-live.md`).
  - A push of the branch.
  - The Vercel Preview variable and its protection exception.
  - Done 2026-10-15 22:16-22:20: the local radar and snow watchers were restarted onto this code. By then NOAA's NBM COGs
    were back: the 2026-10-16 00Z snow run built from COGs before the restart.

## 3D radar lighting: Storm tops as sunlit cloud, shafts and cloud unlit (2026-10-14, late night) — current

Reed: "fix the lighting. I want this to visually pleasing and fun to look at". Sheet: `docs/options/radar3d-lighting.png`
(before / new light in the key's colours / new light as cloud tops, July 28 close and wide; live; shafts and cloud). Local only.

- **Storm tops** (`fetch_radar3d.tops_light`, `sun_visibility`, `tops_colour`, `shade_tops`): a sun from the west-south-west
  38° up (a side light for the north-looking camera, `TOPS_LIGHT`), a sky fill (`TOPS_SKY_SUN` 0.85 / 0.55: shade ~0.7 of the
  key), soft cast shadows ray-marched over the drawn heights on every other texel (`TOPS_SHADOW_SOFT_M`), ambient occlusion at
  4 and 15 km (`TOPS_AO`), warm sun / cool shade (`TOPS_TINT`, small: twice it turned sunlit light greens toward the key's
  yellow-green). Heavy rain glows: from 38 to 46 dBZ the shade fades off, so a core keeps the key's colour in a shadow.
- **Cloud tops** (`tops_colour`): the surface is cloud white (`TOPS_CLOUD`) and takes the key's colours where the composite is
  heavy, from its yellow (36.5 dBZ) up (`TOPS_HEAVY_DBZ`, never through the greens: white over dark green made grey). In the
  key's colours the 30-35 dBZ dark greens shaded to a muddy olive whatever the light (a brighter sky only lifted the darkest
  tenth from 52 to 56 of 255). Hint: "coloured where the rain under it is heavy". Lines now slate (white vanished on white).
- **Rain shafts and Rain cloud** now `material: UNLIT`: `material: false` left them lit by luma's default material (darker,
  duller than the key) — the same trap as the tops.
- **Performance bug, since the first round**: the tops' TerrainLayer got a new `elevationDecoder` literal and `bounds` array every
  frame, and TerrainLayer reloads on either by reference → the height picture was re-fetched and re-meshed every frame (hundreds
  of requests). Now `TOPS_DECODER` (module constant) and `vol.bounds` (stable per scan): 2 fetches per load, one per layer.

## 3D radar: Storm tops rebuilt from "Top of the rain" (2026-10-14, night) — current, the default look

Reed: "I like the top of rain can we make it look even better and would a meteorologist approve?" Before/after sheet:
`docs/options/radar3d-storm-tops.png` (July 28 overview and close-up, tonight's live rain off Nova Scotia). Local commit only.

**What a meteorologist would have flagged in the old surface, and what changed** (`fetch_radar3d.top_field`,
`soften_tops`, `storm_tops`; `radar3d.ts` "tops"):
- Heights came straight from NOAA's EchoTop_18 grid with no check on how low a beam reached → now read from the same QC'd 3D
  cube as the other looks (`top_field`): the 18 dBZ top found as NOAA finds it (linear between the levels around 18 dBZ), but
  only for rain that rises unbroken from at or below 3 km (`TOP_START_KM`), only where a beam reaches within 3 km
  (`TRUST_KM`). A low break (drier air under the cloud) does not end a column if the rain starts again below 3 km.
- 9 km softening + a coverage taper took about a third off a small storm's top → an edge-preserving (bilateral) softening:
  neighbours within ~1 cell whose tops agree to ~1.5 km are averaged, towers keep their height (test: a 6 km-wide 12 km core
  keeps > 11.9 km; a plain 3 km gaussian took 3.5 km off it). Unsoftened, the 3 km tops drew a bed of spikes at 2.5×
  (July 28: neighbouring tops differ by 230 m in half the cells, 1.1 km in a tenth, 3.1 km in a hundredth).
- Every top was drawn 400 m low (heights stored as is, decoded with -400) → stored 400 m up (`TOPS_UNDER_M`), decoded exact.
- Lit per triangle by deck (facets) → no mesh lighting (`UNLIT`; note `material: false` does NOT turn deck 9 lighting off,
  luma's phong module falls back to its default material); the light is baked into a 2049² colour picture from a cubic
  B-spline of the heights (from the south-west 45° up that night; a north-west light left every side facing the north-looking
  camera in shadow; superseded by the lighting section above).
- Height lines every 10,000 ft from 20,000 (`TOPS_LINE_FROM_FT`; the 10,000 ft line only traced the rain's edge), over measured
  tops only, 150 m over their height.
- The edge outside the measured tops (eased to the ground over 5 km) is not data: drawn as glass fading to the flat radar, in
  a second pass that does not write depth (`AlphaSplit` extension: the solid pass discards texels under alpha 255, the glass
  pass the rest).
- Name "Top of the rain" → "Storm tops" (above the freezing level the radar sees snow and ice, not rain); first in the switch,
  the default. Hint: what it is, the 18 dBZ definition, colour = heaviest rain in the column, the lines.

**Still true and said in the answer to Reed**: an echo top is not the cloud top (cloud tops can be thousands of feet higher);
the colour is the column's maximum (composite), not the reflectivity at the top; heights ×2.5 (the 3D view's lift) are not
labelled on screen; far from a radar the beam is wide (about 1 km at 60 km) and the top less certain.

Live tonight: tallest tops 11.1 km over West Virginia, 10.2 km off Nova Scotia (33,000 ft label); lines 20k and 30k ft only.

## 3D radar, second round: storm cores, curtain, height scan, contour rings, rain cloud (2026-10-14, late evening) — retired 2026-10-15 (Storm tops only)

Reed (/design-critique): "review the 3d view of the radar I want other options for this". Comparison sheet:
`docs/options/radar3d-options-2.png` (same camera; July 28 storms, tonight's live rain, and the first round). Local commit only.

**New looks** (`components/map/radar3d.ts`, switch shows them first, default `cores` until Storm tops above; `?r3d=` picks):
- **Storm cores** — the 36 / 45 / 50 dBZ isosurfaces of the MRMS 3D mosaic, nested; 36 and 45 see-through, 50 solid; the flat
  radar dimmed to 0.75. Built in the worker by marching tetrahedra (`isosurface`, tested on a ball: closed, round, normals
  and winding out). No 20 dBZ shell: 1.1 million triangles (18 MB) on July 28.
- **Curtain** — a vertical cut through the cube across the middle of the open map, facing the camera, on a near-solid dark
  sheet with 5 / 10 / 15 km lines; follows the camera. At 0.65 sheet opacity the flat radar behind read as part of the cut;
  light rain laid in place cut holes in the sheet (now composited over it).
- **Height scan** — one level at a time sweeping from 0.5 km to just over the highest echo and back (10 s), flat radar dimmed
  to 0.35; the note under the switch shows the height in km and ft. Levels softened a cell so 3 km cells do not draw as squares.
- **Contour rings** — the outline of 20 / 36 / 50 dBZ at every whole kilometre (`rings`, marching squares; half-kilometre
  rings drew as one band at 2.5×). The strongest new look on July 28: each storm reads as a tower.
- **Rain cloud** — a point per 3 km cell of 28+ dBZ (18 drew a speckled carpet), jittered inside its cell. Weakest.
- **Tallest tops** in feet over every look but the prisms (worker `tallest`).

**Worker** (`fetch_radar3d.py`): levels now to 19 km (28); a cube of 3 km cells (Z-averaged) → `{tag}.shell{36,45,50}.bin.gz`,
`{tag}.rings.bin.gz`, `{tag}.cube.png` (grey = dBZ × 3, level by level), `tallest`. Two accuracy rules, both from tonight's
data: (1) a column is in 3D only if some radar beam reaches within 3 km of sea level (`TRUST_KM`): off Nova Scotia the first
reached level was 6 km and the smeared echo read 18 dBZ to 14.9 km; (2) a storm top needs unbroken rain from the lowest
level up: two "tops" of 15-17 km over steady October rain (Lake Erie, Montreal) were echoes 10-18 km up with nothing under
them. MRMS: -999 = no beam at that height, -99 = beam found nothing (86% / 26% of the 0.5 / 10 km levels on July 28).

**Behaviour**: the 3D stands only over the flat radar frame within 10 min of its scan (not over the loop's earlier frames
or the forecast); the note says so, says when the live 3D is stale ("3D paused…") and when the radar itself is paused.
`@deck.gl/mesh-layers` is now a declared dependency (it was only transitive). The running radar watcher predates the 3D
refresh in its loop, so the live volume goes stale 20 minutes after each hand run (`cd workers && python -m
nesurf.fetch_radar3d`) until the watcher is restarted (Reed's go).

## Weather face: temperature and wind · 3D radar looks · radar over the whole map (2026-10-14, evening) — current

Reed: "continue the build. The weather radar still feels incomplete and needs to be 100 percent coverage for the entire
visual screen", then mid-build: "the 3d view for the radar makes a weird view of the radar. I want cool options that are
accurate". Commits e0e993e, 49197e5 and the one after them (local only).

**Radar over the whole map** (`fetch_radar.py`, render rev 10). Beyond every radar's reach the frame shows NOAA RAP's
simulated reflectivity, probability-matched each frame to the radar's own rain area and values (RAP alone drew about twice
the radar's rain area). Measured on scratch renders: rev 6 drew a hard arc and a dry gap at the coverage edge, and faceted
13/32 km model shapes. Fixed by handing over INSIDE coverage over its outer 60 km (all model at the edge), Clough-Tocher
interpolation plus a 6 km softening, and a 100 km blend from RAP's 13 km grid into its 32 km grid. Two more seams found and
fixed: MRMS "no coverage" over the Gulf of St. Lawrence west of 60 W where Canada's radars do see (each network is now used
where only it reaches), and MRMS "covered, no echo" east of 64 W where Canada's radars see rain (the stronger echo draws, as a
mosaic's maximum). MRMS coverage now stops at its own grid: the clipped sampling repeated its last column eastward as
stripes. **The live watcher still runs rev 5** until it is restarted (Reed's go).

**Snow headline + one search** (as listed earlier today): the Snow face's card body; phones get the days as a list in the
week sheet; the run's end reads with its date when six or more days out ("new by Sat Oct 24"), in the card and the peek.
Places finds mountains, the mountain sheet finds breaks. Bug fixed on the way: every bottom sheet shared one style block whose
transform baked in its own open state, so the closed Places sheet kept the phone week sheet off screen on every face.

**3D radar looks** (`components/map/radar3d.ts`, `workers/nesurf/fetch_radar3d.py`). The old 3D view drew hex prisms on a
5 km grid in four flat colours, lost the flat radar under the lifted relief, and had nothing east of 60 W. Now, from MRMS's
3D mosaic (23 altitudes, 0.5-14 km), its 18 dBZ echo top and its composite, in the flat radar's colours:
A rain shafts (ground to echo top, fading up) · B the top of the rain (a lit surface at the echo top) · C the storm volume
(slices at their altitudes; opacity rises with reflectivity, so cores stand out of a haze) · and the old prisms to compare.
With the radar on in 3D the relief's lift is capped at 2.5x and the rain shares it (at the 6x overview a 12 km storm drew
72 km tall and walled off the view). The flat radar draws over the relief in 3D. `?r3d=` picks, the switch under the card
remembers it; `?r3dsrc=demo` shows 2026-07-28 19:30Z (the summer's largest 50 dBZ area over New England, a 13 km core),
regenerated by the command in fetch_radar3d's header. Comparison sheet: `docs/options/radar3d-options.png`. **Reed has not
picked**; the default is A. The radar watcher refreshes the volume every 6 minutes once restarted; a live volume older than
20 minutes is not drawn (until then the live 3D looks show nothing above the flat radar).

**Temperature and wind** (`workers/nesurf/fetch_weather.py`, `lib/useWeather.ts`, `components/map/windFlow.ts`). HRRR 3 km
2 m temperature and 10 m wind for hours 0-48 of its synoptic cycle, blended into GFS 0.25 degree over the outer 150 km of
HRRR's grid (HRRR ends 67.4 W at 35 N, 61.4 W at 47 N) and alone after hour 48, to five days. Measured where both reach:
median temperature difference 0.33 F (p95 4 F), wind components within 0.1 m/s (so HRRR's grid-relative winds are rotated
right). One pass: 72 frames in 2 min 19 s, 16 MB on disk, about 470 MB downloaded per new cycle. The map: wind as comets
along the wind's streamlines (a TripsLayer; 3 px a second per m/s at any zoom), temperature under the state lines at 68% with
each named town's temperature under its name, Wind and Temp switches on the rail, the temperature key in the bar. The Weather
face starts with radar and wind. Both follow the one clock (the radar frame's hour, or the thumb's). Also fixed: a page opened
on a future hour (`?t=`) now starts the bar on the forecast side (it showed the live radar under a Friday card).
**No job runs fetch_weather yet**: one manual pass at 19:28 (frames from 21Z today to Oct 19 18Z). A launchd job needs Reed's go.

Traps found this pass:
- `frame_times` aligned backwards to the 3-hour mark and looped forever when a pass started on 22Z (the first run started
  on 21Z and finished). Rewritten; a test starts at 22Z.
- deck's MapboxOverlay here is not interleaved: a separate particle canvas would sit under the radar or over the pins. Wind
  is a deck TripsLayer instead.
- TerrainLayer re-meshes when `elevationDecoder` changes: scale height by `modelMatrix` (z only) for the zoom-dependent lift,
  and give it 1025 x 1025 height images (Martini's fast path).
- The worker test suite needs `contourpy`, which the shared venv lacks (test_display_geometry, test_shoreline); everything
  else passes (434).

## Radar to the edge of the map: the type-flag cut, and Environment Canada east of 60 W (2026-10-14, late morning) — current

Reed (with a screenshot of a straight diagonal cut through Nova Scotia): "the radar is still cut off and does not extend to
full screen". Measured, not guessed (`workers/nesurf/fetch_radar.py`, the live frames and the live MRMS grids):

- The frames' paint stopped at a fixed stepped line (−61.06 W at 45 N, −61.54, −62.04 further south), identical from frame to
  frame, a full degree short of the frame's edge at −60. The MRMS reflectivity grid itself runs to −59.995 and HAD echoes east
  of −61 (29,816 cells > 5 dBZ in the −61..−60 band at 15:12Z). Its PrecipFlag product, though, is −3 "no coverage" for every
  one of those cells (it ends where the model inputs end), and the renderer multiplied alpha by "something is falling", which
  excluded −3. So the cut was OUR rule, not the data. Fix: an echo with flag −3 draws (as rain, type unknown); flag 0 still
  gates clutter out.
- Beyond −60 there is no MRMS at all. Environment Canada's composite (MSC GeoMet WMS `RADAR_1KM_RRAI`: all Canadian and US
  radars, 1 km, a mosaic every 6 min, domain to −50; verified live) fills east of the seam: the WMS serves pictures only (no
  WCS, no GetStyles), so the worker requests the discrete 14-class style, maps each class colour back to its rain-rate bin
  (legend sampled: 0.1, 1, 2, 4, 8, 12, 16, 24, 32, 50, 64, 100, 125, 200 mm/h; 13-14 exact colours in a live picture, alpha
  0/255) and the bin's geometric middle to dBZ by Marshall-Palmer (Z = 200 R^1.6). `EC_BBOX` (−64..−54, 38..52) at 0.01°;
  slots cached as class grids in `OUT/ec/*.npz`; per frame the newest slot at or before its time within 20 min; MRMS alone
  west of −60.3, the composite alone east of −60.0, a linear blend between (`EC_SEAM`); the composite's snow layer is the
  same echo in cm/h, so there is no type east of the HRRR domain (drawn as rain). The frame now spans −82..−54 (BBOX E was
  −60; 2800 × 2368 px), `RENDER_REV 5`; `NESURF_RADAR_OUT` renders into another folder for a check before the watcher restart.
- Tests: 13 in `workers/tests/test_fetch_radar.py` (5 new: the −3 echo draws, the class decode, Marshall-Palmer per class,
  the 6-minute slot, the fill beyond the grid with a seam that never opens).

The live watcher (`com.nesurf.claude.radar`) still runs the old code until it is restarted (Reed's go; it deletes the r4 frames
and renders the r5 window, 2-3 minutes). Limits that remain: no radar covers the open Atlantic more than ~250 km from any
radar (every product stops there, The Weather Channel's included); the composite steps every 6 min while MRMS steps every 2
(the loop's slide carries the Canadian part between its updates); snow east of the HRRR domain shows in rain colours.

## The ecosystem: three faces, one clock, one place sheet (2026-10-14, ~1 AM) — current

Reed: "do my picks and make the updates" on the ecosystem research page (artifact CNXamJJdxeTMwWfUdUvCZJ, local
`scratchpad/ecosystem`). The page saved nothing, so "my picks" was read as its three recommendations: **1 C three faces on one
map · 2 B one clock for everything · 3 A one sheet, two data shapes.** All three are built, verified in the pane (desktop and the
375 px preset), committed locally (0690886, then the sheet commit). Nothing pushed or deployed.

**Faces** (`lib/faces.ts`, `components/screen/chrome/VariantD.tsx` `.d-faces`, `app/page.tsx` `face`, `MarineMap` `face` prop):
Surf · Snow · Weather as a row of text tabs under the top card's header, in the card's cyan signal; stays when the card is
folded. `?face=snow|weather` in the address; the old `?snow=1` still opens the Snow face. A face sets its STARTING layers
(Surf = swell on; Snow = mountain snow on; Weather = live radar on; the others off) and nothing else: the camera, the places
and the clock stay; the rail's Swell / Radar / Snow / Depth switches stay independent afterwards (Reed 2026-10-13), so a face
is a starting set, never a lock. Weather opens on the live radar and sets the clock to this hour (the one time a face moves the
clock; a future hour with the radar as the only layer showed an empty map).

**One clock** (`WeatherBar.tsx` rewritten; `MarineMap` `clockTime` / `onPickTime` / `swellRange`; `page.tsx` `pickClock`,
`hoverIso` falls back to the raw hour): the weather bar is on every face and is the app's only time control: radar −2 h | Now |
the forecast run (the snow run's span when it is on screen, else from this hour to the end of the swell run; both → whichever
ends later). The forecast side shows the page's hour and sets it (whole hours; the radar side sets it too, to the frame's hour),
so the top card's days, the drawer's hours, the pins, the swell and the snow read one time. The day columns and the drawer still
set the same state. Steps: snow 1 h, swell 3 h (keyboard); Play = the radar loop on the left, the snow frames on the right (the
page's clock catches up when it stops), or with the swell alone one 3-hour step every 700 ms (`SWELL_PLAY_MS`). Key: radar colours
on the left; inches of new snow with the snow run on screen; else the swell chart's heights (`.nesurf-swell-key`, 0 · 3 · 6 · 10+ ft
or 0 · 1 · 2 · 3+ m). Echo rule: the hour this bar sent up is not taken back from the page's answer; any other change of the page's
clock takes the thumb along (`sent` state, `snowPick` = the thumb's own hour while scrubbing/playing).

**One place sheet** (`components/map/BeachPanel.tsx`, `BeachPlace` built in `page.tsx`, mounted by `MarineMap` beside
`MountainPanel`): a tap on a break (pin, list row, hotspot card) opens the beach sheet in the mountain panel's shape and slot
(`.nesurf-mpanel`: right panel on wide screens, bottom sheet on phones; ×, Esc, a tap on the map close it; opening a mountain
closes it and vice versa). Order: hero camera + LIVE pill, camera strip, "Surf · Wed 1 AM" tiles (faces in the swell chart's
colour + rating chip + swell; wind with its alignment colour; tide height, rising/falling, next high/low), the day's best window
line, the week as bars in the swell colours (tap a bar = set the day, i.e. the clock), Water and buoy (the resort-report slot),
foot: Fly here · Hours · Charts (the drawer's tabs; the drawer takes the sheet's place) · Forecast page. The drawer no longer
opens on a pin tap; it opens from the sheet or the top card's Spot forecast button. `data-sheet` on the map root moves the
weather bar to the left, above the pills, while a sheet or the drawer holds the right side.

**Follow-up (2026-10-14, morning; Reed: "make all the adjustments you want to build")**: the beach PEEK (`BeachPeek` in
`BeachPanel.tsx`): a tap on a break, a Places row, the hotspot card or a shared `?spot=` link opens the mountain peek's card on
the pin (kicker + facing, name, the face height in the swell colour, rating · hour, two camera thumbs + "N cams", the day's
best window, Open → the panel); it rides the same MapLibre marker as the mountain peek (`peekAt`: summit or pin, flips under
the header) and is a foot card on phones, lifted above the weather bar (`data-lift="bar"` 186 px, `"snow"` 232 px with the snow
switches row; the mountain peek uses the same levels). Beach CAMERA MARKS (the pin's chip, the top card's mark, `?cams=1`)
now open the sheet's panel on that camera without moving the map (`onOpenPlace`); the CamViewer remains for free cameras
only. The bottom-left pill is "Places": the breaks list on Surf and Weather, the Mountains list on Snow (a `nesurf-open-mountains`
event; the catalogue loads for it). On a phone a place sheet closes the week and places sheets (`placeOpen` in OverviewScreen).
The bar's day ticks space by the track's MEASURED width (ResizeObserver, < 430 px), not only the viewport. Both lists already
had a search box (seam 7 was half-true: there is no single box for beaches AND mountains).

Still open: a snow headline in the top card on the Snow face (seam 8, "Minor"; the card is surf-only on every face); one
list for beaches and mountains together; the Weather face is radar + cams only until wind and temperature join it; the
five-person check (section 4 of the page) is Reed's to run. Traps: a tap on a cluster lead pin zooms to its breaks first (a
second tap opens the peek); the pane's seed tab can keep stale Turbopack errors in its console (a fresh tab is clean).

## Radar in The Weather Channel's colours, with ice and mix (2026-10-14, after midnight) — current

Reed (`/design:user-research`, three TWC screenshots): "I want the weather radar to be this exact color format, the Weather Channel's
palette, the same accuracy; the entire app needs to function like a little ecosystem (weather, detailed snow forecast, swell charts);
the UI and UX need to flow seamlessly." Two parts. The palette is BUILT and LIVE (watcher restarted under his go, pass 00:15:46,
`RENDER_REV 4`); the ecosystem is a research page with three decisions for him to pick by letter in chat
(https://claude.ai/artifact/CNXamJJdxeTMwWfUdUvCZJ; local copy localhost:3098/ecosystem/ via the `button-options` launch entry).

- The four ramps are the app's own key, sampled across each bar of the Fort Worth screenshot (`TWC_RAIN` 22 stops green → yellow →
  red → dark red over 5-65 dBZ; `TWC_ICE` 25 lavender → purple, `TWC_MIX` 25 pink → magenta, `TWC_SNOW` 25 cyan → dark teal, each
  over 5-45 dBZ). Solid like the original, with a five-stop fade-in (alpha 0 → 255 over 5-16 dBZ) because solid alphas on a
  one-cell edge brought the stair-steps back; the reflectivity is blurred twice (about 1.5 cells). Hail is just the red top of the
  rain ramp, as in the original; the pink hail swatch is gone.
- ICE and MIX: the MRMS type product knows only rain and snow, so they come from the HRRR analysis's surface categorical type
  (`hrrr_ptype_masks`: the nearest valid hour from `ptype_candidates`, the four messages CSNOW / CICEP / CFRZR / CRAIN byte-ranged
  from the AWS mirror in one request (they sit together in the .idx), decoded with `decode_hrrr_messages`, snapped onto a 0.03°
  grid with scipy's cKDTree, kept in `ptype.npz`; refreshed when a newer hour's .idx appears; a cached hour older than 3 h is not
  used). In the render each mask is blurred ON ITS OWN 3 km GRID then bilinear-sampled to the 1 km pixels (nearest sampling drew the
  HRRR cells as stair-stepped tiles), and the classes stack ice over mix over snow over rain as 0..1 shares: ice = CFRZR, mix = CICEP
  or (CSNOW and CRAIN), snow = MRMS flag 3 or CSNOW. Tonight's live hour (03Z f01, valid 04Z) had 544 freezing-rain, 523 sleet and
  7,472 snow cells in the box.
- index.json legend is now `{order, ramps, words, source}`; `useRadar` reads the old shape too; the bar's key draws whatever ramps
  the index lists, uppercase like the TWC key; `ptype` in the index names the HRRR hour used.
- Frames are 256-colour palette PNGs (`quantize FASTOCTREE`, mean error ~2/255): ~230 KB each, 14 MB for the window instead of 76.
- Tests: `test_fetch_radar.py` 8 green (palette verbatim, the type blend, the hour order, soft edges, motion, names).
- Research page sections: three people and their questions; eight seams in tonight's app (three clocks, modes-as-layers, Breaks vs
  Mountains, two place sheets, three keys, surf-only charts, no search, surf-only today); patterns (Windy map-spine + one timeline,
  Surfline and OpenSnow place-spine, TWC radar-as-layer, Apple one-place modules); Decision 1 spine (A one map and layers · B places
  first · C three faces one map, recommended); Decision 2 clock (A days + minutes · B one clock, recommended · C Now/Ahead);
  Decision 3 place sheet (A one sheet two data shapes, recommended · B align the chrome); a five-person test plan. NOTHING of the
  ecosystem is built; picks are to be said in chat (the page saves nothing, by design, after the last ballot's picks were lost).

## Snow + radar: one timeline, quiet palette, motion-matched loop (2026-10-14, night) — current

Reed: "I chose them" (the picks never saved: made on the local copy of the page), then "do all the steps after the in 4", then
"the radar does not full view when zoomed out, it cuts off, we need the radar to fill the entire screen". Built the page's
recommended set under that stated assumption (Time B · Look B · Motion C) plus the extent fix:

- ONE bar, `components/map/WeatherBar.tsx` (RadarBar.tsx and SnowBar.tsx deleted): Play, the clock and its subtitle, one track
  (`lib/weatherTimeline.ts`: the radar's last 2 h take 30 % of the track, a cyan Now mark, the forecast days the rest; piecewise
  `tToX` / `xToT`; ticks "−2 h / −1 h / now / weekday at each local midnight", a `minGap` skip rule 0.06, 0.11 on phones which also
  drops "−1 h"), the key for the side the thumb is on (the radar colours with the worker's words, or the inch ramp), then the snow
  switches row. Keyboard: arrows step 2 min on the radar side and 1 h on the forecast side, Home / End.
- The map paints ONE side at a time (`side` in MarineMap: `wxSide` state when both layers are on, forced otherwise). Radar side =
  the radar frames plus the snow-level LINE only (`SnowView.paintOn=false` → `SnowPaintState.rampOn=false` → look forced to the ramp
  with `rampAlpha` 0, because the white look ignores rampAlpha; the field follows the radar frame's hour via `clampSnowTime`).
  Forecast side = the forecast snow and the poi chips, NO radar (a live radar under Monday's snow says two times at once). `nowT` =
  the newest frame, else a wall clock kept to the minute. A scrub routes by time: ≤ now → the nearest frame (newest = follow live),
  later → the snow pick. Play runs the side the thumb is on; at the end of the forecast it starts over from Now. One `wxPlaying`;
  toggling Snow or Radar stops it.
- Motion C: the WORKER measures the storm motion (`fetch_radar.py`: each frame's alpha block-averaged ×4, FFT cross-correlation
  against the frame 15 steps / 30 min earlier, parabolic sub-pixel refine, `MOTION_MAX` 25 field px, `MOTION_MIN_COVER` 400 cells,
  per step from the real time difference, cached in `motion.json`, the first frames take the earliest measured value) and publishes
  `frames[].motion` = [dx, dy] image px per 2-minute step in index.json (`useRadar` parses it; null when absent). The client loop
  (MarineMap) is rAF at 167 ms a frame with an 8-frame hold on the newest; `radarLayers()` draws frame A and, mid-fade, frame B with
  `fadeOpacities` (coverage held at 0.86 so nothing pulses) and slides both along the vector with `shiftBounds` (exact in the
  Mercator rows the frames are sampled in); a missed scan doubles the slide. An index without `motion` = a plain cross-fade. Dry run
  tonight: 2.6 px/step east ≈ 78 km/h; the 5- and 15-step baselines agree within 2 %. The client-side block matcher from the research
  was DROPPED: 55 pairs cost 0.5–1.4 s on the main thread on every first load.
- Look B and the extent, as shipped after Reed's two screenshots ("still does not show for the full map", "sections are
  blocky", "the snow looks weird"): `BBOX (-82, 35, -60, 52)` = everything the map can show that MRMS covers (the MRMS grid
  ends at 60 W, so Newfoundland and the open Atlantic never get radar), `SCALE 1` (2200 × 2368 px), `MIN_DBZ 5` with a zero-alpha
  stop at 5 dBZ so weak echo fades in, RAIN alpha 30 at 8 dBZ (was 70), SNOW a plain pale blue-white (the look-B dot lattice was
  built and DROPPED the same night: zoomed in it read as a polka-dot screen), HAIL pink, legend `words`. Edges: the sampled
  reflectivity and the type masks (falling / snow / hail shares) go through a 5-tap binomial `blur` (about one 1-km cell), and the
  masks multiply alpha as 0..1 shares instead of nearest-cell cut-outs, so echo edges are curves, not 1-km stair-steps
  (`test_render_edges_are_soft_not_stair_steps`). `RENDER_REV 3` is in the frame names (`…Z.r3.png`): the first pass re-renders
  the window and deletes older-rev frames. Watcher restarted twice tonight on Reed's go ("g", "go ahead and restart"); a pass
  over the full 2-hour window takes about 2 minutes. Scratch renders: scratchpad/radar-r3 (`whole.jpg`, `snow-eagle-lake.jpg`,
  `edges-portland.jpg`).
- CSS: `.nesurf-radar` is `min(640px, 100% − 680px)` wide on desktops and moves above the pills at ≤ 1200 px (fixes finding 7);
  `.nesurf-wx` column; the custom track (`.nesurf-wx-track / -past / -now / -thumb / -ticks`); forecast subtitles amber
  (`.nesurf-wx-fcast`); with snow on, a stale radar shows as a `notice` in the bar instead of a second bar.
- Two fixes from my own walkthrough (docs/snow-radar-usability-test.md): a tap within 12 px of the Now mark snaps to Now
  (`NOW_SNAP_PX`; aiming at the mark had landed on "Wed 6 PM"), and on phones the radar key and the inch key sit on their own row
  under the track (beside it they squeezed the track to ~90 px at 288 px; the inch key is no longer hidden on phones).
- Verified in the pane, desktop 1280 × 720 and phone 375 × 812: Play advances the radar clock, a scrub onto the forecast side swaps
  the subtitle, key and chips and hides the radar, "−2 h" shows (5-min tolerance for the 118-min window), 0 new runtime errors.
  The console and dev log still repeat a STALE Turbopack "Can't resolve ./RadarBar" from the file deletion while the page renders
  the new bar; a dev-server restart clears it (not done: Reed's rule on restarting what works). `tsc`, eslint, vitest 39 green (new:
  weatherTimeline 4, radarMotion 4), pytest `workers/tests/test_fetch_radar.py` 5 green.
- Section 4 of the page (the five-person usability check): the kit and my own walkthrough are in `docs/snow-radar-usability-test.md`;
  the five people are Reed's to recruit.
- NOT built from the research page: the motion arrows, the 30-min extrapolated nowcast, smoothing as a setting, and the picks were
  never written to the page's db.

## Snow forecast + radar redesign — research and ballot (2026-10-14, night) — built from, see above

Reed (`/design:user-research`): the radar + snow screen is confusing; snow must read on the radar; the motion must be easy to read and
pleasing; everything accurate; he wants options. Page https://claude.ai/artifact/ChpjHnPA7gT5yLVehHbZZ6 (picks in its db
`picks/snow-radar` = {time, look, motion, notes}; local copy under the `button-options` launch entry at localhost:3098/radar/).
Contents: three jobs on two clocks (now ±1 h vs days ahead); eight findings off his screenshot (two timelines + two "now"s and two
blues for snow are the critical ones; 8 dBZ rain at 27-59 % alpha carpets the map; the loop is a 6 fps flipbook; the key explains
little; inch chips read as radar values; Breaks/Charts collide with the snow bar below ~1,100 px; both layers at 86 %); patterns with
sources (one palette family per type, "snow is estimated", one slider past+forecast with a Now mark, smoothing as a setting);
Decision 1 time (A two bars · B one timeline with NOW, recommended · C Now/Ahead tabs); Decision 2 look, LIVE on tonight's MRMS frames
(A today · B quiet rain + white stippled snow, recommended · C NWS classic · D one hue per type); Decision 3 motion, live (A step ·
B cross-fade · C motion-matched morph, recommended; arrows + 30-min extrapolated nowcast toggles); a 5-person test plan.
Recipe (scratchpad/radar): `frames.py` inverts the coloured cache PNGs back to dBZ + type by nearest legend colour (bounds are
[W, S, E, N]), crops lon -73..-64 / lat 43..47.6 at half res; block matching on 1/8 thumbnails over a 10-min baseline gives the
storm vector (tonight ~13 px / 10 min east on the halved grid ≈ 65 km/h). Built the next night as the section above; the
pills/snow-bar collision (finding 7) went with it.

## Map buttons: "C · Cyan signal" (2026-10-13, late night) — current

Reed, on the overview screenshot: "look at the buttons like at the top and others and the graphics to those buttons, show me options
that could look better". Ballot https://claude.ai/artifact/PCCKah3RoG88qkFw28BWhr (five treatments at true size over his map; pick
in db `picks/map-buttons`, written as `c` from his chat "Do c"; the page is also served locally by the `button-options` launch entry,
port 3098, where picks cannot save). Built C:

- ONE icon family, `components/ui/Glyph.tsx`: 24-unit grid, 1.6 px stroke, round caps, fills only on play/pause. Top widget 15 px,
  rail 19 px, snow/radar play 15 px, dock pills 13 px. New glyphs: cube for 3D (the word is gone), palette for the chart colours
  (the rainbow swatch is gone), three day cards for the days, panel-open for the spot forecast, locate arrow for Near me, ring +
  sweep for radar, a sounding gauge (surface wave over a tick gauge) for depth, the Lucide-style snowflake. Add glyphs there, never
  an inline svg.
- Nothing boxed: rail buttons and the top trio are bare glyphs on the glass; on = cyan glyph (#91edff) plus a 2 × 18 px cyan bar at
  the rail's inner edge (the pressed button grows 5 px into the rail's padding so the bar sits on the edge and the glyph stays put;
  4 px on phones) or a 4 px cyan dot under a top button (`::before`; `.hit44` owns `::after`). The date pill lost its box too.
- Snow bar switches are text tabs: grey, cyan with a 2 px underline when on, 24 px (32 on touch). Play is a cyan disc on both the
  snow and radar bars. Breaks / Charts pills keep their glass and turn cyan when open.
- Verified in the pane (desktop overview) and headless desktop + phone, 0 errors; 282 tests green. The ballot's own note: the
  on-state leans on colour alone, so it is the hardest of the five to read in sun; if that bites, B's white tile is the fallback.

## The "0" chips → one mark per mountain, "poi" style (2026-10-13, evening → night) — current

Reed (`/design:ux-copy`): in October every headline mountain reads "0" on the snow map, which looks nothing like a high-level app; he wants a few options, mobile and desktop. Ballot https://claude.ai/artifact/Wa3Nw9vK9kN3WfTP8416Km (private; its db pick `picks/snow-dry-chips` still says "names"): A zeros · B dots · C names · D dash · E one mark. All are LIVE behind `?chips=zeros|hide|names|dash|merge|poi` (`SnowChipStyle` in snowChips.ts). Reed picked **C · Names**, then "you're missing mountain names for ski areas" (every ski area is labelled from its own zoom: `skiNameZoom` = vertical ≥ 300 m → 7.5, ≥ 150 → 8.5, else 10; curated always), then, seeing names stacked over camera pins with count badges, "find me a better looking less cluttered way of showing these" → the default is now **`"poi"`**:

- One mark per mountain: the camera pin (or a summit dot where it has no cameras) sits EXACTLY on the summit; the short name
  (`shortMountainName`: "Loon Mountain", "Stowe", "Bretton Woods", "Kanc") reads beside it; no count badge in snow mode; a
  mountain with snow gets its inch chip beside the mark instead of the name.
- A mountain whose camera pin is on screen is always named (`pinned` in `buildSnowChips`), whatever its zoom gates say: a pin
  with no name was the first complaint (King Pine at z8.6 earns its label only from z10 otherwise).
- `placePoiChips` (pure, zoom-bound) lays the labels out in pixel space: highest priority first (curated −100, ski areas by
  vertical), each takes the right of its mark, else the left, else is dropped, so no label runs under a pin, a dot or another
  label (Cannon flips left of Mount Lafayette's pin; Mount Washington left of Wildcat's). Label widths are canvas-measured
  (`labelWidthPx`, cached once Barlow has loaded; per-character estimate in tests), turned into degrees with `lonPerPx`.
- Kept from C: the bar's dry line (`snowDryLine`: "Dry through Sat 2 AM" / "Dry now · first snow Wed 8 PM at Mount
  Washington"), "no new snow through …" tooltips, the peek's "No new snow" headline.
- Verified headless at desktop (center −71.55, 43.95, z8.6) and phone (−71.5, 44.0, z8.2): `scratchpad/chips/verify-ski.mjs`,
  0 errors; 281 tests green (33 chip tests incl. the layout rules).

deck 9.4 traps met on the way (all verified 2026-10-13, no error logged for any of them):
- `getTextAnchor` other than `"middle"` on these layers — constant OR accessor — blanks EVERY TextLayer on the map (towns, lakes,
  chips). The label's POSITION is shifted by its measured half-width instead.
- `getPixelOffset` on the chip layers draws nothing (already known); same workaround.
- A TextLayer pushed with EMPTY data blanks the other TextLayers too: every push is guarded (`if (rows.length)`).
- deck's `CollisionFilterExtension` tests only a label's centre point (5×5 px fade around it): partial overlaps draw as faint
  ghost text. Hence the pure placement pass; the collision pass stays on behind it.

## Mountain weather + the panel's loose ends (2026-10-13, afternoon) — current

Reed: "fix all of those" (the open list under the mountain panel). Done, verified headless (desktop) and in the pane, zero console errors on fresh loads:

- **Weather, live, in the panel and on the mountain page.** `lib/mountainWeather.ts` reads the official point forecast when a panel or page asks (no worker: 1,295 points would be fetched for nothing; 20-min memory cache per mountain, HTTP cache behind it). US: NWS API (`points/{lat},{lon}` → the grid cell's 12-hour `forecast` + `forecast/hourly`; CORS `*`; the response names the cell's elevation and the block says "forecast for its 2.5 km grid cell at 5,650 ft, not the summit"). Canada (catalogue region, else id suffix qc/nb/nl/ns/pe/on after a trailing digit): Environment Canada's city page nearest the mountain from the MSC GeoMet OGC API `collections/citypageweather-realtime/items?bbox=` (every leaf is `{en, fr}`; `forecastGroup.forecasts[]`, `hourlyForecastGroup.hourlyForecasts[]`, `url.en` = the weather.gc.ca page; the block says "the nearest city page, in the valley"). `components/mountains/WeatherBlock.tsx` (+ `weather-block.css`) = current hour (temp, condition, wind, precip %), the next 6 (panel) / 12 (page) periods, source + issue time + "Full forecast ↗". Hook `useMountainWeather.ts` holds no AbortController: the request is shared through the module cache and React's dev double-mount aborted the promise the second mount already held ("signal is aborted without reason") — a stale result is ignored instead.
- **Snow level in feet** everywhere (`snowLevelWord` → "9,974–11,877 ft"); the hero's LIVE pill moved into the caption (YouTube's title bar owns the top-left while paused).
- **Snow launchd agent installed**: `~/Library/LaunchAgents/com.nesurf.claude.snow.plist` bootstrapped beside forecast + radar (`launchctl list | grep nesurf` → three jobs). TRAP: its first build died with `OSError: [Errno 24] Too many open files` — launchd gives a user agent 256 open files (the shell has 1,048,576) and one NBM bundle reads ~760 COG tiles; the plist now sets `SoftResourceLimits`/`HardResourceLimits` NumberOfFiles 8192 (`launchctl print` shows "maxfiles (soft) => 8192"). After the restart it published run `2026101306-f84b7ad1` from NBM 06Z in 169 s (peak RSS 1.66 GB) and `status.json` is `ok` (log `workers/.scratch/snow-watch.log`). Remove: `launchctl bootout gui/$(id -u)/com.nesurf.claude.snow`.
- **Early-seafloor leftovers**: nothing listened on 3005 and the scratch copy was already gone; the dead `ne-surf-early` entry was removed from `~/Claude/.claude/launch.json`.
- **Resort snow reports — BUILT.** Three agents ran a read-only census of the 61 ski areas that are curated or have cameras (`scratchpad/reports/census-*.json`): every one has an official report page; 14 publish a machine-readable report with snow numbers AND terms that allow automated reads; 5 forbid it in their terms (Jiminy, Cape Smokey, Cranmore, Killington/Pico, Alterra's Sugarbush/Stratton); 8 block automated reads outright (Vail's Stowe/Mount Snow/Okemo/Hunter, ORDA's Whiteface/Gore, Tremblant, Pats Peak); the rest are server-rendered pages without a parser yet. `data/resort-reports.json` (= `public/data/resort-reports.json`) is the registry: page for all 61, `adapter` for the 14. `workers/nesurf/snow/reports.py` reads them hourly (adapters `boyne` ×4 = Loon/Sugarloaf/Sunday River/Pleasant Mountain via `/api/reportpal`, `cannon` + `bromley` = `__NEXT_DATA__`, `wachusett` = its JSON API, `snowreport` = the white-label dl/dt/dd pages: King Pine, Gunstock, Waterville, Jay (printable), Bolton (value-first layout), Camelback, Wentworth (cm)) and publishes `public/cache/snow/reports.json` atomically (a failed fetch keeps the last record as `stale`); launchd agent `com.nesurf.claude.reports` installed (four nesurf jobs now; log `workers/.scratch/reports.log`). TRAP: the python.org interpreter's urllib trusts no roots → `ssl_context()` loads certifi + the Mac system-roots keychain (Wentworth's chain needs the latter). UI: `components/mountains/ResortReportBlock.tsx` in the panel and the page for ski areas — tiles (new 24 h, base, trails/lifts open, surface) ONLY while lifts or trails are open and the resort's own stamp is < 48 h old; otherwise one line ("Closed / No lifts running · last report Oct 11 · season total 119 in · base 20 in"); terms-excluded and blocked resorts get the link to their own page with the reason. Pre-season every resort reads closed/idle, so the tile layout is verified on shape only; the first real season report is the real test. Verified: `scratchpad/reports/verify.mjs` (Loon panel; Sunday River, Pleasant Mountain, Killington, Stowe pages; a peak shows no card).

Verification: `scratchpad/wx/probe.mjs` (the module in node against both APIs: Mount Washington via NWS GYX, Killington via BTV, Mont-Tremblant via ECCC qc-167) and `scratchpad/wx/verify.mjs` (panel deep link → weather section; `/mountains/mount-washington-nh` and `/mountains/mont-tremblant-resort-station-mont-tremblant-qc` weather cards through the browser). Trap in the verify script: pressing Escape after a `?m=&cams=1` load closes the deep-linked panel.

## Mountain panel: cams + snow report in one place (2026-10-13, late night) — current

Reed (after the snow + cams build): "find me a better way that allows for the webcams and the mountains' snow reports to show … visually stunning and modern … open up, make it easy to see." Design canvas https://claude.ai/artifact/7K4z7SMAcQfSrn8fon52hG (4 artboards: Main, Peek, Phone, Parts); then "build it". BUILT, verified headless on desktop (1280×800) and phone (390×844), zero console errors. Not pushed, not deployed.

**Two steps.** A tap on a snow chip, a mountain camera mark (surf map ≥ z8.5 or snow mode) or a Mountains-list row opens the **peek** on the mountain's point: eyebrow (kind · region · summit ft), name, the headline new-snow number in its chip-ramp colour ("2.9 in · new by Fri 8 PM"), the two best cameras as thumbnails with LIVE/STILL pills, an "N cams" tile, one context line (on-the-ground depth · the best day), Open. Open, a thumbnail, the cams tile, or the list's camera mark brings the **panel**: hero camera (the owner's player, as in CamViewer), the other cameras as a strip of tabs, the snow report as three tiles (new through the run summit/mid/base · on the ground with its NOHRSC date · snow level), past 7 days + week ahead bars (hatched = analysis, NOW rule, ramp-coloured forecast), nearby mountains with cameras (swap in place), Fly here, Forecast page. Esc, × or a bare-map tap closes; **the map never moves** for either (only a list row flies first, as before). `?m=<id>&cams=1` (the mountain page's camera mark) opens the panel directly.

**Files.** `components/map/MountainPanel.tsx` (`MountainPeek`, `MountainPanel`), `components/map/mountain-panel.css`, `components/mountains/useMountainSnow.ts` (run + past loader hook), `components/mountains/mountainLoad.ts` (loaders factored out of MountainView so the page and the panel read the same files), MarineMap wiring (`mtnSel {id, stage: peek|panel, cam}`, `pickMountain` → peek, `openGroupRef` routes mountain groups to the peek, MountainsSheet onPick → fly + peek / onCam → panel, root `data-mtn`).

**How the peek is placed.** Desktop: a MapLibre `Marker` (anchor bottom, offset −24) carries a portal host div above the summit, so it follows the map; it flips below the point (`data-flip`, caret on top) when the card would run under the header (the header sits over the map at z-index 7 and would take the taps; measured after paint, re-measured on moveend). The host div stops click/dblclick/mousedown/pointerdown/touchstart/wheel/contextmenu from reaching the map: MapLibre fires map `click` for taps on markers, and that handler closes the card (Open was being swallowed). Phone (≤ 700 px, `useSyncExternalStore` on matchMedia): the peek is a fixed card at the foot of the screen (`data-sheet`; `data-lift` raises it above the snow bar) and the panel is a bottom sheet; the rail hides under either (`.nesurf-map[data-mtn]`). A 400 px card centred on a point runs off a 390 px screen.

**Traps.** (1) The panel is a flex column that scrolls: `.nesurf-mpanel>*{flex-shrink:0}` or the hero's aspect box squashes to zero in the phone sheet (it did). (2) The map `click` handler now skips hits on layers `cam*` and `snow-chip*`; otherwise the chip's own onClick and the map close race. (3) The React Compiler lint refuses `useState` state declared after an effect that reads it (TS2448 + "memoization could not be preserved" cascade): declare `mtnSel` beside the catalogue state. (4) setState in an effect is a lint error: the deep link is decided in render with a `deepLinked` flag. (5) `joinDays` yields a past row AND a forecast row for today; the panel drops the past one when it is empty (it only printed a dash) and keys bars by kind+date.

**Verification.** `scratchpad/mpanel/verify.mjs [phone]`: chip → peek (text, cams, context) → Open → panel (head, hero, 7 tabs, 3 tiles, 13–14 bars, 6 nearby) with the camera unchanged; tab 2 swaps the hero; nearby swaps the mountain in place; Esc; list row → fly + peek; list camera mark → panel; map tap / × closes; snow OFF: camera mark on the surf map → peek → thumbnail → panel. Screenshots in `scratchpad/mpanel/`.

**Open.** The LIVE pill sits over YouTube's own title bar while the embed is paused (clears once it plays); snow level reads in metres like the mountain page (switch both if Reed wants feet); the panel overlaps the header's day strip on desktop (by design, the header is a layer under); weather (NWS/ECCC) and resort snow reports are still not built; whether the peek step should be skipped for mountains with no cameras.

## Depth v2: one seafloor for the whole map + independent switches (2026-10-13, night) — current
Reed, on the early seafloor at zoom 7 (screenshot): "looks very bad … find a solution that looks good that a professional would
use to view the depth and topography of the ocean floor, one that works at all zooms and consistently looks the same", and
"the swell and the snow should be able to run together or one on one off, not a button that is one or the other." Both built,
verified headless (scratchpad/depth2/*.jpg), not pushed, not deployed. The /code-review findings (15) are in the session.

**Switches.** Swell (NEW rail button, wave icon, on by default, localStorage `ne-surf-swell`), Snow, Radar and Depth are four
independent switches. `snowMode.ts` `swellLayer(id)` names the swell picture (swell-*, wide-swell, wavefronts, buoys, buoy-pings,
ribbon); Swell off filters those and hides the break pins (`.nesurf-map[data-swell="off"]`); snow hides nothing; the flow block
follows `swellOn`; Radar and Snow bars stack when both are on (`[data-snow][data-radar]`). Snow off keeps the camera where it is
and only restores the surf zoom floor (re-fits only if zoomed out past it).

**Depth.** `workers/nesurf/seafloor_tiles.py` → `public/tiles/seafloor/{z}/{x}/{y}.png` (1,372 tiles, 512 px, **110 MB**):
zooms 4-8 from NOAA ETOPO 2022 15" (six 15° files named by their NW corner, N45/N60 × W090/W075/W060, lat axis DESCENDING in
the files), zoom 9 from NOAA CRM vol. 1 3" where it covers (x -80..-64, y 40..48; 990 per-tile OPeNDAP pulls, ~15 min total),
ETOPO elsewhere; deck overzooms 9. Encoding = depth only, two bytes: depth m = (R·256 + G) · B/100, B = 25 (0.25 m, shelf tiles)
or 100 (1 m, tiles whose water is all deeper than 500 m, smoothed one cell); land 0. The three-byte 0.1 m Terrain-RGB form was
289 MB (land relief and slope canyons are entropy); `--reencode` converts in place.
`components/map/SeafloorLayer.ts` = ONE renderer for every zoom and place: log-depth tint (0 / 5 / 20 / 60 / 200 / 1,000 /
5,000 m stops in the cyan family), hillshade from the PHYSICAL slope (m/m from the tile's metres per texel, relief ×28, light
320°/45°; eases to ×0.55 past zoom 10 where CRM's 90 m texture would magnify into blobs), isobaths from the same data (chart
levels 2/5/10/15/20/30/40/50/75/100/150/200/500/1,000 close in = the CRM label levels; 50/100/…/4,000 far out; cross-faded
8.5-9.5), clamped edge taps (no reflected-tap seams), no feather. Clipped by the whole-extent land mask inverted (`terrainClip`),
NOT the regional ocean mask (that clipped it to a rectangle at zoom 6). Two modes: `base` under everything; `relief` = shade +
isobaths only, drawn OVER the swell colour when Swell and Depth are both on (the GIS hillshade-overlay convention: the forecast
keeps its hue, the floor its topography). Depth on hides wide-seabed, offshore-depth, wide-isobaths, both CRM contour PathLayers
and the regional/wide label layers (one label per contour loop was the "100 m" spam); the coastal CRM labels (≥ 9.5, now Barlow)
stay and sit on levels the shader draws.
Known data artefact: TIN facets in the ETOPO/CRM source off SW Nova Scotia (large straight-edged triangles at zoom 7-8) — the
data, not the renderer.
Open: 110 MB of tiles in `public/` is too heavy for the repo/Vercel as-is (ship via the `data` branch like `public/cache`, or
drop zoom 9 to the shelf only); the drawer Legend still shows the old depth ramp; no depth key for wide zooms (Reed to say
whether he wants numbers or a key); zoom-6 contour density to be judged in the pane.
Traps: any `getPixelOffset` on the snow-chip TextLayer stops it drawing (deck 9.4); `next dev <dir>` keeps the launcher's cwd;
ETOPO 2022 15" is 15° tiles, not one file; deck's TileLayer draws nothing for a missing tile (write every tile in the extent).

## Depth setting = the early "3D floor" seafloor (2026-10-12, night) — superseded by Depth v2 above
Reed: "we had one in the earliest versions of this app that I liked a lot" → found as `~/Claude/ne-surf` commit 0bb2597
(2026-09-21 "3D floor"), run from a scratch worktree on port 3005 and captured; Reed picked it ("Early seafloor only":
the swell drawing stays as it is). Built as `components/map/SeafloorLayer.ts`: one deck TileLayer over the Terrain-RGB
tiles that commit baked (`public/tiles/nh-dem`, z8-13, NH box only), each tile a BitmapLayer with a fragment shader that
decodes the DEM per texel (Catmull-Rom in metres) and reproduces the early MapLibre style: the isobath fill as stepped
cyan bands at 0/2/5/10/20/40/80/150 m (#00E5FF … #0B192C, .85 over the dark sea), the .10 band-edge line, and MapLibre's
own hillshade formula (shadow #03101d, highlight #bff4ff, accent #00E5FF, light 320°, exaggeration .55) with a ×3 slope
multiplier (`RELIEF`, `?relief=` to try others): 3 matched the early close-up, 6 turned the CRM noise into wrinkles.
Feathered over the outer 0.035° of the box into the regional CRM shading. Depth on now draws it in place of the coastal
`depth-display.png` relief; the coastal contour lines are quieter over it (labels unchanged); Depth off is untouched.
Verified headless (Depth on, zoom 8.6 / 9.9 / 11.3, Depth off): 63 DEM tiles, no shader or console errors, tsc + eslint
clean. Not reproduced: the ×6 seabed lift of the original (deck's flat ocean layers would hide a seabed below z = 0) and
its satellite land. Open: the swell-height colour (0.3 in Depth mode) tints the cyan floor green/yellow on bigger days;
the depth labels are dense at zoom 10; coverage is the NH box only (ME/MA/RI would need the same tiles baked).
Scratch: worktree `<scratchpad>/ne-surf-early` (git worktree of ~/Claude/ne-surf, detached 0bb2597) and the
"ne-surf-early" entry in `~/Claude/.claude/launch.json` are still there; remove both when Reed is done with port 3005.
Trap: Turbopack refuses a `node_modules` symlink pointing outside the project ("Symlink [project]/node_modules is
invalid"); `rsync -a --link-dest` hardlink copies work. The pane launcher reads the workspace-level launch.json.

## Coast hero + accuracy pass (2026-10-12, evening) — current

Reed: "integrate 2 and the coast hero preview … easy to zoom in and out … clear which has cams … locations 100 percent accurate and on the exact spot". Built, verified headless (desktop 1440×900, phone 390×844) + tsc/eslint/vitest 232/`next build` green. NOT deployed, no git.

- **Pins** (`components/map/MarineMap.tsx` markers + `layoutLabels`, `map.css`): a 44 px circle on the break's EXACT coordinates (MapLibre marker anchor "center"), rating colour fill, the size inside (`heightNumber`, follows the ft|m unit), amber camera badge when the beach has webcams, name tag (or callout) to the right with the camera chip; selected = white ring + ice tag. Dark digits on every fill (dark on Poor grey is 5.3:1, white would be 3.6:1; the critique's "white digits on Poor" was wrong).
- **Clusters**: pins whose circles would overlap (< 48 px) share one pin led by the best-ranked member, still on ITS coordinates, showing the count in the best member's rating colour with a halo; label "N breaks"; tap = `zoomToBreaks` (fitBounds, maxZoom 14.2; Jenness/Rye Rocks 0.69 km part above zoom ~12). Greedy by lead: visible circles are always ≥ 48 px apart. Nothing is dropped; a pin hides only under chrome.
- **Camera**: `dragPan: true` (it was false — the map could not be dragged). Initial framing = the region's breaks' coast (`coastBounds(spots)`, re-fit once when the spots arrive if the viewer has not moved); rail = New England · **Frame the coast** · **Near me** · + · − · 3D · radar · pause. `modeRef` offshore|coast|custom: a pick sets custom (else the card's resize snapped the map back to the coast — fixed). Near me: page `locate()` (geolocation, toast on failure) → `here` → blue dot (z 7, no pointer events) + easeTo zoom ≥ 9.6.
- **Spot list** (`components/screen/SpotList.tsx` + `spot-list.css`): search, chips Near me / Starred / Best now / With cams, grouped ME→NH→MA→RI by score, rows = dot · name · cam tag · size · rating-or-miles · star. A position arriving switches to Near me (sorted by miles). Desktop: `.nesurf-spots` aside at the left under the card (open by default ≥ 1100×640, remembered in `ne-surf-spots`); phones: a WeekSheet titled "Breaks", exclusive with the week sheet and the drawer. Bottom-left pills: **Breaks** · Charts. Cams per spot = `groupCams` (the map's 1.2 km rule) in page.tsx.
- **Accuracy pass** (subagent): dev-only `/verify-spots` (404 in production) — Esri World Imagery at zoom 16, OSM overlay toggle, draggable 44 px pin + 1 m / 10 m arrow nudges, cams within 2 km, Confirm writes `data/spots.json` BYTE-PRESERVING (`app/api/verify-spots/spliceSpot.ts` splices only location/confidence/verification; the file has `124.0`-style numbers that JSON.stringify would mangle). Finding: the dev server was started from `~/Claude`, so `process.cwd()` is the parent — `projectRoot.ts` walks up from `import.meta.url`.
- **Satellite review (contact sheets, all 29)**: every spot is still `approximate`. Clearly INLAND: Misquamicut (~250 m), Ruggles (~300 m, it is a reef off the Cliff Walk), Horseneck (~150 m in the dunes), Old Orchard (downtown, ~200 m), Narragansett Town Beach (parking lot, ~60 m). OFFSHORE > 100 m: Nobadeer, Second Beach, Salisbury (~150 m). The active 14 (Salisbury→Higgins) are otherwise on the sand/waterline. Gooch's Beach: the spot is on the beach but its cam "Seaside Inn" is recorded 1.7 km away (outside the 1.2 km attach rule) → fix the CAM coordinate. Cams at Narragansett and Nauset sit on the spot's own coordinates (copied). Reed does the drag/confirm; nothing was moved.
- **Data fixes applied (Reed: "make all the fixes", 2026-10-12 evening)**: 8 pins moved in `data/spots.json` onto the waterline from Esri imagery (byte-preserving edit; `confidence` stays `approximate`, `verification.location` says "moved N m … peak not confirmed on site"): Misquamicut 1,921 m (now by the Atlantic Ave cams, which attach), Ruggles 1,230 m (rocks at the end of Ruggles Ave), Horseneck 1,137 m (bathhouse waterline), Old Orchard 490 m (just north of the pier), Second Beach 167 m, Salisbury 106 m, Narragansett 75 m, Nobadeer 67 m. The Gooch's "Seaside Inn" cam lat/lon moved from Mother's Beach (−70.502) to the inn on Beach Ave (43.3482, −70.478) in BOTH `data/webcams.json` and `public/data/webcams.json` (its `lookAt`/`shore` were already right, so attachment never depended on it; the critique's "cam 1.7 km away, not attached" was wrong — `groupCams` attaches by `shore`). `public/_previews/` deleted (copies in the session scratchpad).
- **Camera mark everywhere a break is named (Reed, 2026-10-12 late)**: `components/screen/CamMark.tsx` + `cam-mark.css` = amber chip (glyph + count). Top card beside the star (VariantD, `m.spot.cams`, `h.onCams`), drawer header (`cams`/`onCams` props), starred chips in the day cards (`stars[].cams`), spot list (its own `.sl-cam`), spot page top row (TopBar `cams`, a link to `/?spot=<id>&cams=1`). Opening: the card/drawer marks dispatch `nesurf-open-cams` {spotId} → MarineMap opens that spot's cam group in the viewer; `?cams=1` → `openCamsFor` prop opens it once the cams are known. Map pin badge grew to 20 px with an 11 px glyph. Cams per break come from `groupCams` (page.tsx `camCount`, SpotView for its one spot).
- Dev server note: the launcher-started server (`.claude/launch.json` "ne-surf-claude", node next dev --port 3002 --hostname 127.0.0.1) is the only listener on 3002 as of the late session; the earlier hand-started one (from ~/Claude, cwd = parent) had already exited.
- **Ocean depth setting (Reed, 2026-10-12 late)**: rail toggle "Depth" (after Radar; `bathy` state, remembered in `ne-surf-bathy`). On: the regional CRM shading at full opacity + the coastal `depth-display.png` shaded relief (bounds from `depth-display.json`, now read with the geometry), the swell colour bitmap at 0.36 instead of 0.92, isobaths brighter/wider (wide ETOPO, regional, coastal), and depth labels from the region zoom down: coastal from z 9.5 (was 12), regional CRM labels z 7–12.5, ETOPO labels below z 9 (`/data/wide-ocean/contours.geojson` fetched on first use). Legend (Charts tab) already carries the depth ramp. Also: `fitCoast` skips a canvas under 240 px (the collapsed pane logged "cannot fit").
- **Seafloor look ballot (Reed: "a few options… very detailed seafloor and topography", 2026-10-12 late)**: artifact XaRTyBBmDvCMTtQKVCoJNX = five looks rendered from `public/data/nh/depth.json` (CRM 3") by the scratchpad `depth-options/render.py` (numpy/scipy/PIL in workers/.venv): A Chart (stepped bands), B Relief (multidirectional hillshade ×12), C Topo (1/2/5 m contours + index lines), D Structure (slope-lit), E 3D concept (perspective mock). Two windows: Hampton–Rye coast and Jenness/Rye Rocks close-up. NOT picked yet; the Depth setting still shows the existing relief raster. Honest ceiling: 93×68 m cells; finer needs NOAA CUDEM 1/9" (unverified coverage, a data job).
- Traps: headless SwiftShader fires rAF ~2×/s, so animated camera moves take > 1.5 s (the Coast button looked dead; it is not); the Browser pane collapsed mid-session (map height 0, screenshots a thumbnail) — verify headless. `getByRole("button", { name: "Breaks" })` also matches "N breaks here" pins: use `exact: true`.

## Finished-product pass (2026-10-12, afternoon) — current

Reed ran a design critique (desktop + phone) and said "fix all of those besides 2; show me a preview of what 2 would look
like". 2 = make the coast the hero (default framing on RI–ME, 44 px pins with size + rating, spot list / search / near me,
quieter offshore field): NOT built, previewed only (see below). Everything else from the critique is built, local only
(`tsc` / `eslint` (1 pre-existing font warning) / 232 vitest / `next build` green; headless Chrome checks at 1440×900 and
390×844 with zero page or console errors).

What changed
- **One design system.** `lib/colors.ts` TIER tokens are now the day cards' palette (Good `#3FE08A`, Fair `#FFC247`, Poor
  `#7C8A94`): pins, chips, bars, drawer, cards and the spot page all agree. One rating vocabulary (Good / Fair / Poor + the
  score, `TIER_WORD`); the seven bands (`BAND_LABEL`) no longer print anywhere a viewer sees. One size vocabulary
  (`faceLabel` points, no "1–2 ft" ranges). Heights in the viewer's unit: `lib/units.ts` (`useUnit` / `setUnit`, ft | m,
  localStorage + event) and `lib/display.ts` (`faceLabel(ft, unit)`, `heightLabel`, `heightNumber`, `tempLabel`).
- **Spot page re-cut in glass** (a subagent, components/spots/SpotView.tsx, SpotPanel.tsx, new TopBar.tsx + spot-page.css;
  ForecastChart.tsx deleted): top bar (← Map to `/?spot=<id>`, logo, star, share, ft | m), header card with a VISIBLE title
  and a big now-readout, the week as day cards, the open day hour by hour, "Why this score" column. The amber developer note
  ("Edit data/spots.json") is gone. About page: a ~150-word human intro, the documentation in `<details>` folds, licences and
  credits kept in a closed fold, three-word scale sentence.
- **One surface at a time.** `ForecastDrawer` has three tabs: 24-Hour · 7-Day · Charts (swell radar, buoy spectra, legend,
  moved from the bottom dock; `ChartPanel variant="drawer"`). The bottom dock and its duplicate "Surf quality hotspot" card
  exist only for the reference-fixture page (`?ref=1`). "Panels" → a "Charts" button that opens the drawer on that tab
  (`onCharts`, `chartsOpen`). The data-details popover closes on a click outside. The drawer's rating line is a chip + score
  (the "estimated, not locally validated" caveat moved into About this model).
- **Top card.** With the day cards open the widget's seven-day strip folds away and "now" lines take its place (water temp,
  wind with its alignment colour, tide height + next high/low: `ScreenModel.spot.now`); the strip (compact mode) prints each
  day's rating word in its colour instead of "▸ 8s"; a star next to the break's name. Phones (<744 px): the card is header +
  hero only and the week lives in a bottom sheet (`components/screen/WeekSheet.tsx`, peek / full snap, swipe, grows to full
  when a day opens via the `nesurf-day-detail` window event); the chart-icon button toggles it; the sheet and the drawer never
  show together (`usePhone` in `lib/useMedia.ts`). DayCards: starred-breaks quick-switch chips, Share, the open day's hour
  strip centres the map's hour (or now), the selected card scrolls into view, 12 px type floor (hour labels, meta, key).
- **App shell.** Linkable state: `/?spot=<id>&day=YYYY-MM-DD&t=<iso>` seeds the view (lazy state from `useSearchParams`) and
  follows it (`history.replaceState`, 150 ms debounce). Share: `navigator.share`, else clipboard + a "Link copied" toast
  (`OverviewScreen` `toast`, aria-live). Favourites: `lib/stars.ts` (`useStars` / `toggleStar`, localStorage), star in the
  widget, the cards' strip, the drawer and the spot page. Units switch in the data-details popover (Feet | Metres) and the spot
  page's top bar. `app/manifest.ts` (standalone, icons 192 / 512 / maskable in public/icons, rendered from app/icon.svg),
  layout metadata (title template, appleWebApp, openGraph). First-run hint (`components/screen/FirstRun.tsx`, three steps,
  dismissed for good by "Got it", Escape, or opening any surface).
- **Payload.** MarineMap fetches the mid (0.6 MB) land outline from zoom 8 and the full one (2.1 MB) from zoom 10.5, each
  once (`lodNeed`, set on zoomend); the overview draws from the light outline. The pane's first load fell from about 12 MB to
  about 6 MB uncompressed; the drawer's charts render only when their tab is open.

Preview of 2 (then built, see the coast-hero section above): artifact A4EDrTYxRUj3SMoo6mfC3a; the mock files left the project (scratchpad previews-backup).

Traps met: `react-hooks/set-state-in-effect` and `react-hooks/refs` reject setState in an effect body and `++ref.current`
in a `useState` initialiser (use render-time "previous value" adjustments, `useSyncExternalStore` stores, lazy state from
the URL); Playwright's `networkidle` never arrives on the map page (tiles, polls) — wait for `load` plus a settle; Next's dev
overlay `<nextjs-portal>` can sit over the bottom-left button in headless dev runs (click with `force`).

## Top card: day cards (2026-10-12, morning)

Reed picked variant C, "Day cards", of the four chart cuts (canvas artifact `4r5DQMWtWCWin5fC26oXBg`; the local preview
page `public/_previews/chart-variants.html` was deleted from the project on 2026-10-12 evening; a copy sits in the session scratchpad) and asked for
it in the app "with a matching glass style look, very modern", each day opening on a click "so that you can see the full
day hourly swell forecast", with "time of the tides and water temp as well".

Built, local only: `components/screen/DayCards.tsx` + `day-cards.css` replace `SwellTimeline` in the top card's
`timeline` slot (`app/page.tsx`; `SwellTimeline.tsx` stays, the `BuoyTrace` type still comes from it).
- One glass card per forecast day (gradient + hairline + inset light, **no backdrop-filter** over the map): day and date,
  rating chip, the best hour's size in Barlow Condensed ("2.5 ft at 4pm"), a sparkline with the night shaded, buoy
  observations as yellow dots, a now line; then the best hour's swell (ft @ s, compass, travel arrow), wind (kt, compass,
  alignment word, dot coloured off/cross/on) and the day's tide highs and lows timed, two per row.
- Click a card: picks that day on the map (`onPickDay`) and opens the day under the row (`grid-template-rows` 0fr→1fr):
  header (date, best hour + size + rating, sunrise and sunset, water temp, every tide with height and time), then one
  button per hour (hour, face bar coloured by rating with the number on top, swell ft, period + arrow, wind kt + arrow
  coloured by alignment, tide ft), the tide curve with each high/low dotted and timed, buoy observed dots, night hours
  dimmed, the map's hour outlined. Click an hour → `onPickTime` moves the map. A second click on the open card folds it.
  Phone: the card row and the hour strip scroll sideways; no page overflow at 375 px.
- Data: `timelineDays(hours, dayKeys, loc?)` now carries `sun` (via `sunTimes`) and `bestT`, and picks the best hour with
  the widget's held-score rule (each hour's score held down to its consecutive neighbours', as `windowScores` in
  `lib/forecast.ts`), so the day chip, its bar and the card print the same number (Tue at Wallis Sands read 2.5 on the
  chip and 3 on the card before; test added in `lib/__tests__/timeline.test.ts`). `app/page.tsx` builds `tideEvents`
  from the spot's tide station `hilo` (× M_TO_FT, from the timeline start) and `water` from the live-buoy station's latest
  `wtmp_c`, falling back to the NDBC nearest buoy's `wtmp_c`, shown in °F with the buoy id.
- Verified in the pane at its own width, at 1480×860 and at 375×812: cards for Wallis Sands and Salisbury Beach, clicking
  TUE picked Tuesday and opened it, clicking 3 PM moved the map (status "Oct 12, 3 PM EDT"), water 56 °F from buoy 44098,
  tide times match the station's highs and lows. `tsc` / `eslint` / 232 vitest / `next build` green.
- **Rating palette** (Reed, after seeing it: "a better colour palette to easily see when swells are good or bad, it
  needs to be simple, and also aesthetically pleasing"): three colours, local to the cards (`RATING` in DayCards.tsx:
  Good `#3FE08A`, Fair `#FFC247`, Poor `#7C8A94`; brighter than the map's TIER tokens, which are unchanged). A card
  wears its rating lightly: a 15→6→2 % wash over the glass, a lit top edge, the border at 36 %, the big size number
  in the colour with a faint glow, a tinted outlined chip, and the sparkline filled with a top-down gradient of the
  colour (SVG `<defs>` once per palette entry). Poor cards stay dark glass and step back (number at 55 % white, grey
  chip). A Good / Fair / Poor dot legend sits in the strip; the hourly bars use the same three colours. The first cut
  (30 % wash, solid chips) read brown and heavy, so it was lightened. No real Good day existed at Wallis Sands this
  week; the green card was checked by setting a card's tier in the DOM for one screenshot.
- Known, pre-existing: today's timeline starts at the current hour, while the widget's chip considers the whole day, so
  today's card can name a different best hour than the chip when the best hour has already passed.

## Forecast accuracy: match the other swell forecasts (2026-10-11, night)

Reed: compare our NH forecast with the other forecasters, fix the differences, then "fix all of it" for every coast we
forecast, and "it needs to use the same forecasts that other swell forecasts use, it needs to be pretty similar". The
scale we match is **Surfline's daily surf height**. Compared Sun Oct 11 ~9:45 PM EDT (our run 18Z): Surfline LOTUS
(The Wall, then Good Harbor, Second Beach, Nauset, Misquamicut), Surf-forecast.com, NOAA coastal waters ANZ154, the NWS
surf-zone forecasts (Gray ME `SRFGYX`: NH + ME zones; Boston/Norton `SRFBOX`: MA + RI zones), NDBC 44098. Deep-water
partitions matched LOTUS almost exactly (0.8 ft @ 8 s ESE 122° vs 0.7 ft @ 8 s ESE 111°), tides matched to the minute;
every difference was downstream of the model.

| The Wall, faces ft | Sun | Mon | Tue | Wed | Thu | Fri |
|---|---|---|---|---|---|---|
| ours BEFORE | 1.5–2 | ~4 Poor | **~6 "best of week"** | ~5 | ~2 | ~5 |
| Surfline | 0–1 | 0–1 | 3–4 | 2–3 | 0–1 | 1–2 |
| NWS Gray surf zone | – | 2 | 3 | 4 | 2 | 2 |
| ours AFTER | ~1 | ~3 Fair (5 PM, glassy, SE 9 s) | ~3 Poor to Fair | ~2.5 | ~1 | ~2.5 |

Coast-wide after the pass (daytime-max face vs Surfline's number for the same day): Second Beach 5.6 vs 4–5 Mon, 2.7 vs
2–3+ Wed; Nauset 4.7 vs 3–4 Mon, 3.8 vs 2–3+ Tue; Misquamicut 5.2 vs 3–4 Mon, 1.5 vs 1–2 Wed; Good Harbor 2.9 vs 2–3 Tue,
1.8 vs 1–2 Wed. Within about a foot everywhere, a touch high on the biggest day. Full table: `npm run calibrate:faces`.

What changed (all local, `tsc` / `eslint` / 232 vitest / `next build` / 403 worker unittest green):
1. **Face calibration** (`lib/quality/breaking.ts` `faceCalibration`, `data/face-calibration.json`): Komar-Gaughan Hb is the
   largest breaker; the surf height everyone quotes is lower, much lower for wind sea. Seed k = clamp(0.2 + 0.05·Tp, 0.4,
   0.8): 0.45 at 5 s, 0.55 at 7 s, 0.65 at 9 s, 0.8 from 12 s. Applies to every spot. Scores use usable Hs, not the face, so
   this changed every "~N ft" and nothing else.
2. **Bottom slope from the surf zone** (`workers/nesurf/bathy.py`): fitted over 0.5–4 m (widening to 6/8 m when the profile
   crosses it in under four 50 m samples; `band_m` records it), was 1–8 m, which at The Wall reached 1 km out onto the flat
   shelf and read 1:156 (shape 0.5 = every hour halved). Now 1:83. `data/bathymetry.json` regenerated for all 29 spots; the
   8 without a transect (Seabrook, Hampton, Plaice Cove, Rye Rocks, Wallis Sands, Ogunquit, Wells, Fortunes Rocks) have
   one. Spilling floor in `shapeFactor` 0.5 → 0.7 (the 90 m CRM cannot see the inner bar), ramp to 1 by ξ0 0.3.
3. **Size vs cleanliness**: the six NH beach breaks' ideal usable Hs 1.5 → 1.0 m, max 3 → 2.5 m (`data/spots.json`).
   Monday's glassy SE 9 s went Poor 17 → Fair 48 at The Wall. MA/RI/ME beaches keep 1.5/3: the outer Cape and the RI south
   shore hold 5–8 ft surf as a normal day (NWS Barnstable "4 to 8 feet" Monday), so the NH values would be wrong there.
   `bestWindow` judges an hour by the worst of itself and its neighbours (`windowScores`): a one-hour lull between two
   onshore blows is not a session.
4. **Swell trains are fans, not beams** (`lib/quality/swellMatch.ts` `assessTrain`): five rays across ±1σ of the directional
   spread (30° at 6 s → 12° at 14 s, the map's `shelter.ts` curve); a ray inside the window is admitted, one up to 25°
   outside bends in with cosine falloff, and each ray takes its own shadow. Found on the south coast: Narragansett Town
   Beach read 0 ft on the biggest day of the week because the 171° swell sat 1° outside its 90–170 hand window (now ~5 ft,
   Surfline's nearby "2–3 ft+"), and Misquamicut read 0.7 ft on Wednesday because Montauk Point (183° from the spot) took
   95 % of a 7 s train whose fan is 55° wide (now 1.5 ft, Surfline 1–2). "Partly blocked by X" is said only when X takes
   an eighth or more of the admitted energy. The scoreSpot "ideal" test fixture moved from 175° to 160° because a 175° fan
   at Matunuck genuinely brushes Block Island (180–192).
5. **Spot page opens on the hour nearest now** (`SpotView.tsx`; was the run's first hour). A reader's pick survives the
   minute re-poll. **Wind source named**: rows and the panel say GFS when the HRRR's 48 h are over.

**The method from here (the "best way", built tonight):** a daily reference, archived, paired, fitted.
- `workers/nesurf/fetch_surfzone.py` fetches both NWS surf-zone products every refresh, parses zones / periods / "Surf
  Height" lines (coast splits like Barnstable "East Coast", extended-day inline form, holiday period names) into
  `public/cache/reference/surfzone.json`, and appends each new issue to `workers/.verification/surfzone/<office>-YYYY-MM.jsonl`.
  Tests: `workers/tests/test_surfzone.py` on the two saved products. Every spot carries `nws_surf_zone` (`data/spots.json`,
  schema + zod updated).
- `scripts/calibrate-faces.ts` (tsx; `npm run calibrate:faces`) computes our daytime-max face per spot per day from the served
  run, pairs it with the reference for that spot's zone and day, appends to `workers/.verification/faces/pairs.jsonl`
  (unique on spot+day+issue), writes `public/cache/reference/face-fit.json` (diagnostics + today's table), and refits the
  period bins of `data/face-calibration.json`. A bin replaces the seed only with ≥ 10 zone-day samples over ≥ 7 issue days,
  leads 0–2 days, reference ≥ 2 ft, one sample per zone-day when the reference is the NWS (the seven NH spots share one
  number). Runs from `refresh_forecast.best_effort()` → `update_reference()` (fetch, then `pair_faces()`), best effort like
  the other steps.
- **The reference is Surfline's scale, the collectible proxy is the NWS.** Cross-checked tonight: NWS Boston/Norton quotes
  ~2–3× Surfline on the same day (Second Beach Mon 7–9 vs 4–5, Good Harbor Tue 5–7 vs 2–3; median ratio 3.0 over 20
  pairs), Gray ~1.6× with a "2 ft" floor on flat days. `office_scale` {gyx 0.8, box 0.5} in `data/face-calibration.json`
  converts; `face-fit.json` reports the measured ratio per office from pairs that carry both, the evidence to refine it.
  Surfline has no API and is not scraped: `workers/.verification/faces/surfline.jsonl` holds hand-noted daily heights
  (36 tonight, 5 spots × 7–8 days); a note wins over the NWS for its spot-day. Add more whenever you look at Surfline.
- Day one of pairs (145, one issue day): the direct Surfline pairs put k at 0.4–0.58 for 6–10 s with no clear period slope;
  the seed keeps its slope because no long-period swell has been seen yet (Komar-Gaughan says 12 s+ transfers higher). Not
  re-tuned on one day; the bins take over when the evidence is there.

Also: `workers/.venv` was a dead symlink into the deleted Codex tree; it now points at `~/Claude/ne-surf/workers/.venv`
(the launchd python; `pytest` added there, though the suite runs with `unittest discover`). The python.org interpreter's
`urllib` has no CA bundle (NOAA TLS fails); fetchers use `common.make_session()` (certifi). `tsx` added as a devDependency.
The face column prints one number when the spread rounds the same.

Open: Friday's S wind sea still a touch high; the calibration is one week of one coast plus one night of cross-checks;
Surfnerd (403) and Swellinfo (bot wall) unreadable; Windy/Windguru not checked; the GLOBE ray-cast shadows are coarse
(2° rays, 1 km mask) and a 95 % sector for a point like Montauk is only right across the fan.

## Snow mode + mountain webcams (2026-10-13, night) — current
Reed: "all New England, any web cams on the mountains; one location can open two cam options; as clean as the ocean ones; and
finish the snow mode." Both built in the Claude tree, verified headless (scratchpad/snow/*.jpg), not pushed, not deployed.

**Snow mode** (docs/snow-design.md §5, docs/snow-contracts.md): rail button after Radar (six-armed flake; Swell, Snow, Radar and Depth are INDEPENDENT switches since 2026-10-13, see the Depth v2 section),
`?snow=1`, `&m=<id>` flies to a mountain, `&cams=1` opens its webcams. `components/map/snowMode.ts` (run range, clock, Play 12 h/s,
`swellLayer`: the set the rail's Swell switch hides — swell field, crests, buoys, ribbon; snow hides nothing), `SnowBar.tsx` (play/scrub, 8-swatch key,
New snow | On the ground, Inches | White, Snow level, Lift when shipped, Mountains, About), `MountainsSheet.tsx` (1,295 entries by
region, new-snow chip, camera mark, page link), chips (`snowChips.ts`: curated headline mountains at every zoom, the rest from their
`minZoom` AND only while they read ≥ 0.1 in — a dry range no longer wears a wall of "0 in"; the chip sits on the summit point and
the mountain's camera mark steps 16 px south of it in snow mode, because ANY `getPixelOffset` on the chip TextLayer stops it drawing
(deck 9.4 + CollisionFilterExtension + modelMatrix, verified)), flakes in 3D, paint from `snowGpu`. Fix that made it load: the snow client reads
`/cache/snow` itself (`snowSourceBase(params)`), never the wave run's folder that `forecastBase` names (that was the "404").
Snow build: `cd workers && ~/Claude/ne-surf/workers/.venv/bin/python -u -m nesurf.snow.run` (~4 min, nbm_raw, publishes atomically);
`workers/com.nesurf.claude.snow.plist` (`--watch`) is written, NOT installed (Reed's go; install line in its comment).
Mountain pages `/mountains/<id>` (316 static, `app/mountains/[id]`, `components/mountains/*`): heights, estimated ground (SNODAS),
run totals, 7-day past + forecast chart, 24/72 h windows, C14 credits, camera mark → the map. Data paths resolve from the page file,
not `process.cwd()` (`next dev <dir>` keeps the launcher's cwd = the workspace folder; the page 500'd until then).

**Mountain webcams**: census by four agents (NH, VT, ME, MA/CT/RI) from the owners' own pages, every player URL curl-checked →
`data/mountain-cams.json` (172 cameras: 98 verified / 64 likely / 10 unsure; 128 mountains checked with no camera; 13 blocked
sites listed inside) → `node scripts/check-webcams.mjs --mountains` → `public/data/mountain-cams.json` (155 published: 57 iframe,
39 stills, 59 YouTube live + 8 YouTube channels not live now; `link` and `unsure` stay out). `lib/mountainCams.ts`: one `CamGroup`
per mountain (`mtn:<mountainId>`, stable whether or not the catalogue is loaded; the cameras are the viewer's tabs, summit → mid →
base → pass → view, playable first), clusters within 1.5 km for pass cameras. MarineMap: same marks, viewer, tip and census as the
beach cameras — drawn in snow mode at every zoom (beach cameras sit out there) and on the surf map from zoom 8.5 (`MOUNTAIN_CAM_ZOOM`);
CamViewer "Nearby mountains"; Mountains list rows carry the camera mark; mountain page header counts them (build-time read).
Census facts worth keeping: NHDOT has no notch cameras (nh511 is gone; newengland511 lists 26 NH cams, all southern highways);
Mass511 returns zero cameras on Route 2 / Greylock / Wachusett; CT DEEP haze cams are dead; Vail (Stowe, Mount Snow, Okemo,
Wildcat, Attitash, Sunapee, Crotched) + Stratton + Pats Peak block curl (read in the pane, player URLs then curl-verified; a
re-checker needs a headless browser for those pages); Saddleback/Sunday River Skiesta/Jay Peak are script players (`link`);
most lift/lodge cameras carry the catalogue coordinate, not the camera's (said in each `evidence`).
Open: nothing in the app yet shows per-mountain WEATHER (NWS api.weather.gov / ECCC) or resort snow reports — the research plan
is in chat only; decide after Reed looks at the cams. The surf hero card stays on screen in snow mode (design says nothing;
Reed to say). Chip density at z10+ when it snows is the collision filter's (see the 3D capture) — Reed to judge.
Merge recipe: scratchpad/merge/merge_cams.py (where-heuristic, duplicate-player drop) over scratchpad/cams/cams-*.json.

## Snow forecast research (2026-10-01) — superseded by the build above
## Fold the top card + swell-direction style trial (2026-09-29, night) — current

- **Fold the top card** (VariantD.tsx): tap the card anywhere that is not a control, or swipe it up, to fold it to its header
  row; tap or swipe down to open. A grab handle on the bottom edge (a real button, keyboard-accessible) shows it. Swipes are
  pointer events on `.d-main` (touch-action none there); a swipe that starts on a day never also selects it (the click is
  swallowed); a mouse drag never counts as a tap. Hourly on a folded card opens it with the graph. Remembered per viewer
  (localStorage `ne-surf-top`, in-memory fallback). Phone 198 → 58 px, desktop 245 → 68 px. Verified headless (touch via CDP).
- **Swell fronts is the map's swell-direction style** (Reed picked B, 2026-09-30; default `anim`, the old arrows / lines /
  trails still reachable with `?anim=`). `components/map/swellStyles/fronts.ts` on the plug-in interface (`types.ts`,
  registry `index.ts`; MarineMap swaps a "swell-x-marker" for the style's layers every frame). Groups of bowed crests
  across the travel direction roll forward on the arrows' nested lattice: spacing/speed ~ period (shorter in shallow
  water), crest length ~ height, quiet where trains cross (seed alpha, now the same as the arrows). Three IconLayers fed
  binary attributes (fresh subarray views each frame): deck cost 0.85-1.5 ms/frame vs arrows 0.4-0.9 (was 1.4-2.3).
  Verified headless: phone, desktop, paused, 3D tilt (crests lie flat), zoom 7.0/7.45/7.9 stable, no console errors.
  Known, accepted: a little busy at whole zoom levels; pause/play makes packets jump once to their rest pose.
  The unpicked trial styles (comets, chevrons, needles) are kept in workers/.scratch/swellStyle-*.ts.not-picked.
- **Land shelters the swell** (Reed: "make the swell interacting with the islands and land as real as possible"):
  `components/map/shelter.ts` rasterises the drawn coastline once (~0.5 km, NJ to Nova Scotia; one fill per polygon) and,
  per swell packet, casts 13 rays up-swell across the directional spread (1σ 30° at 6 s → 12° at 14 s+), up to 100 km.
  k = spread-weighted share of rays reaching open water (energy; crest height ~ √k), direction = mean of the open rays
  (crests wrap round island ends into the shadow). fronts.ts: packets calm below k 0.06, fade in to k 0.5, rebuild when
  the raster arrives (`shelterVersion`). Visible: Cape Cod Bay calm under an E swell, Nantucket's lee thins, harbours,
  Long Island Sound behind the forks, Casco Bay islands. No reflection; refraction stays with the flow field. Zoom/pan
  sweeps: 0 frames > 50 ms. Only the fronts style uses it (arrows/lines/trails unchanged). The terrain tile-skip raster
  (StylizedTerrainLayer setLandCoverage) now also fills one polygon at a time.
- **Surf zone** (`components/map/surfZone.ts`, drawn with the fronts): the land outline (mid LOD, `setSurfCoast`) cut
  into ~600 m stretches with the sea on the right; per stretch a breaking height from the swell 0.6/1.2/2.5 km offshore ×
  √shelter × how squarely it meets the shore; three lines roll in across a 16-44 px surf zone (swell line → breaking →
  whitewater), a pale wash band and a foam line that flares as each wave lands; timing follows the swell's travel (headlands
  first, peeling along oblique beaches). Fades in from zoom 8.8. PathLayer + PathStyleExtension offset (sea side = +);
  per-frame accessors with updateTriggers, 15 % view margin. Fronts packets can shrink to 0.5 near shore.
  Cost at z9-12: deck 1.6-2.4 ms/frame (fronts alone ~0.9), 0 frames > 50 ms in zoom/pan sweeps.
- **Coastline smoothed** (`workers/smooth_coastal_land.py`): the CRM-traced coast (vertices on the 1/2400° lattice) was a
  90 m staircase at beach zoom; runs of stair vertices get a [1,2,1]/4 kernel twice, vertices shared between land pieces
  are pinned (seams stay closed), OSM coast untouched; 182 outlines; LODs rebuilt (lo 1.72 → 1.30 MB). Originals in
  workers/.scratch/coastal-land*.pre-smooth.geojson.
- **Updaters are login jobs now** (Reed's go, 2026-09-30): `~/Library/LaunchAgents/com.nesurf.claude.{forecast,radar}.plist`
  run `refresh_forecast --watch` and `fetch_radar --watch` from this tree (KeepAlive, restart throttle 60 s, logs appended to
  workers/.scratch/{forecast,radar}-watch.log). fetch_radar now takes a per-pass flock (radar-refresh.lock) like the forecast
  worker, so a second copy (dev launcher) skips instead of racing. Restart with `launchctl kickstart -k gui/$(id -u)/com.nesurf.claude.<kind>`.
  (Before this, ad-hoc watchers died with each Claude session restart: twice on 2026-09-30, ~4 h stale.)

## Top bar into the toolbar — tried and REVERTED (2026-09-29, night)

- Tried: the header row (logo, data status, colours, Hourly, Forecast) portalled onto the map rail and the card flush
  against the top, in four layouts (rail stack / corner rail / logo stays / slim strip), then "slim strip with logo".
  Reed: "go back to how we had it before the changes. I like that the best." Restored the pre-rail files exactly
  (workers/.scratch/*.before-rail); the tried versions are kept as workers/.scratch/*.strip-rejected (incl. railSlot.ts).
  Do not redo without asking. Current = header row in the card + swell line (phone card 198 px, desktop 249 px).

## Neon bands colours + phone week options (2026-09-29, late) — current

- **Neon bands** (`PALETTES.bands`, swellChartLook.ts) replaces Classic in the widget's colour list: one FLAT colour per foot
  to 10 ft (then 10-12/12-15/15-20/20-25/25+), neighbours alternating dark/bright, every neighbour pair ΔE 30-108. Built
  with `bands()` (each edge listed twice, 0.001 ft apart); heightImage dedupes the contour levels. A stored or linked
  `palette=classic` now opens Neon bands (app/page.tsx readPalette). Classic stays defined: it is the helpers' default ramp.
- **Week = swell line on every screen** (Reed picked D, then "for desktop as well"): an SVG Catmull-Rom curve through each
  day's best face height, scaled to the week's own range (a foot under its smallest day), stroked and fade-filled with the
  palette's colour for each height; the day's size on its point, swell arrow (travel direction) + period under its name.
  Points sit 9 % inside the chart (LINE_INSET ↔ the CSS dot `bottom`), so curve and dots agree at any chart height. The
  bars, the per-day size row, the hour knob and `knobFraction` are gone; the trial layouts A-C and `?week=` removed.
  Phone card is now ~198 px tall (was 123); a picked beach still lands between the card and the sheet (checked: Jenness).
  Days carry tp/dp/rating (ScreenModel.days).
- Terrain: finer tiles now from 1.5× (the pane's 2× phone view was still soft); open-sea tiles at zoom ≤ 11 are never
  fetched (`setLandCoverage`, a 2048-px land raster from the first land outline); tile workers 2 → up to 4.
  Laptop 2× overview: 126 tiles / 90 fetched, ~9.5 s to full relief, ~34 fps panning (was 35 tiles, ~3-7 s, ~53 fps).

## Full detail on every screen + clearer borders (2026-09-29, late) — current

- **Why the phone overview looked low-detail:** the deck overlay was capped at 1.5× device pixels (a 3× phone got a
  half-sharp image scaled up 2×), and the relief slope came from screen-space dFdx/dFdy, which the GPU shares across each
  2×2 pixel block: the hills drew as small squares. Fixes:
  - overlay at the screen's own density, up to 3× (`overlayPixelRatio()` in StylizedTerrainLayer.ts, used by MarineMap);
  - slope from the Catmull-Rom elevation surface itself (`terrainHeightGrad`, same 16 texel fetches), blended back to the
    screen-space slope where a pixel spans ≥ 2 texels (far off in the tilted view) so it does not shimmer;
  - elevation tiles one zoom finer on screens denser than 2× (`zoomOffset`; lake-label zooms corrected by the offset);
  - contour/isobath widths × `pxScale` (= density / 1.5) so lines keep their on-screen width; the 0 m contour is gone
    (it retraced the shore in specks).
- Measured headless on this Mac while panning: zoom 8 and 11 stay 60 fps at 3×; the full overview drops 56 → 44 fps
  (phone) and 51 → 43 (desktop 2×). The swell animation runs at 30 fps, so it is unaffected. Real phones not measured.
- **Borders:** now OpenStreetMap (every admin-4 way in the region incl. the US–Canada line; `workers/nesurf/build_borders.py`,
  Overpass response cached in workers/.scratch/osm-borders.json, 22 k points, 463 kB). Natural Earth's 1:10M lines were up
  to ~1 km off at zoom 10 (NH–VT crossed the Connecticut River valley); old file kept at workers/.scratch/borders.geojson.natural-earth.
  Drawn as a bright 1.6–2.4 px line over a dark casing (light palettes: dark line, white casing); still hidden in 3D.
- Privacy: `verify_spots.py` sent Reed's email in its Nominatim User-Agent (the earlier leak); removed here. **The live
  tree `~/Claude/ne-surf` (public GitHub repo) still has that line** — needs Reed's go to change.
- Backups: workers/.scratch/{MarineMap.tsx,StylizedTerrainLayer.ts}.before-detail, verify_spots.py.before-ua.

## UI rebuild, webcams, logo, radar (2026-09-29, evening) — current

Nothing committed, pushed or deployed. Backups of every replaced file are in `workers/.scratch/` (`*.before-*`).

- **Top widget = layout D "Widget card"** (`components/screen/chrome/VariantD.tsx`, `variant-d.css`): black glossy glass
  (`.nesurf-glass` in globals.css: opaque layers + solid base, never backdrop-filter). Reed picked D out of four;
  A/B/C are parked in `workers/.scratch/layout-options/`. Readout = the Forecast tool's own numbers for the same break
  (`lib/hourly.ts pickHour`, shared with ForecastDrawer), week bars = that break's best face height per day, bar colour
  = the swell-chart ramp (`hsCss`). Colour options (swatch in the widget): Forecast / Classic / Bioluminescent / Sunset
  storm (`SWELL_THEMES`), one choice recolours map + widget (page.tsx store, `?palette=` or localStorage).
  Phones get a compact ~118 px card. `--nesurf-top` = the card's bottom edge.
- Removed at Reed's request: the wave-height legend panel, the ☰ menu (About is linked from the credits and has an
  "All sources" section listing all 28 lake surveys), the layout switcher, the Cams toggle (cams always on).
- **Map controls**: vertical glass icon rail on the right (`.nesurf-rail`), steps left of the desktop drawer.
- **Beach labels** (MarineMap `layoutLabels`): every beach always shows (dot below z 9.75, pin above); names always to
  the RIGHT of the pin, only where they fit (zooming in makes room); beaches with webcams claim room first. A stacked
  column-with-leaders version was tried and rejected by Reed ("too big that far out"): `workers/.scratch/*columns-rejected`.
- **Webcams**: census + two-agent frame verification (`data/webcams.json` source, 48 verified beach-with-waves cams, no
  Surfline). `scripts/check-webcams.mjs` re-checks live status, follows restarted YouTube streams, drops players that
  refuse framing, and PUBLISHES ONLY cams that play in the app (39 today) to `public/data/webcams.json`.
  `workers/nesurf/webcam_shore.py` snaps each cam onto the drawn open-ocean waterline (`data/webcam-shore.json`).
  Cams at a forecast spot ride on its name tag (camera chip); others are one waterline marker with a view cone.
  Owner-terms notes to review before deploying: Boston and Maine Live descriptions ("use by permission only"), GOMV
  asks embeds to link gomarthasvineyard.com (done via the cam's page link).
- **Logo**: "Ridge Crest" shield, black and white (`components/brand/LogoMark.tsx`, `app/icon.svg`, `app/favicon.ico`,
  `app/apple-icon.png`, `public/brand/`). Old favicon in `workers/.scratch/old-icons/`.
- **Radar option C** (Reed's pick from `scratchpad/radar-weather/board/radar-options.png`): `workers/nesurf/fetch_radar.py`
  renders NOAA MRMS MergedReflectivityQCComposite + PrecipFlag (NOAA code table verified) every 2 min into
  `public/cache/radar/` (60 frames = 2 h, 2400×2370 Mercator-row PNGs, ~5.5 MB), NE Surf colours, rain / snow / hail.
  Map: flat BitmapLayer under the names + `RadarBar` (play the 2 h loop, scrub, live age, key); storm columns now show
  only in 3D. Runs with `--watch` (started by `npm run dev` via scripts/dev-with-forecast.mjs). PRODUCTION GAP: the live
  site's GitHub Actions cron cannot run every 2 min; decide the radar pipeline before deploying.
- Weather-source research (models, obs, satellite) is still running; its report goes to `scratchpad/radar-weather/options.md`.

## Live data, hourly graph, live buoys, lakes (2026-09-29) — in progress
- Data was 2 days stale: workers/.venv is a dangling symlink (the Codex tree moved into iCloud "Documents - Reed's MacBook
  Pro - 1"), and the :3002 launch config runs `next dev` directly, bypassing scripts/dev-with-forecast.mjs. Refresh with
  the ~/Claude/ne-surf venv FROM THIS TREE'S workers dir (from anywhere else it loads the live project's code):
  `cd ~/Claude/ne-surf-claude/workers && ~/Claude/ne-surf/workers/.venv/bin/python -u -m nesurf.refresh_forecast [--watch]`.
  Reed chose: updater runs alongside the app (--watch), not a launchd job.
- Reed chose true hourly NOAA swell: GFS-Wave atlocn is hourly to f120 then 3-hourly (137 steps); other products stay
  3-hourly (validation = subset). Run 2026092906-4bd656d0 is the first hourly run.
- Hourly graph (components/screen/SwellTimeline.tsx, lib/timeline.ts, lib/sun.ts): replaces the 7-day row (folds back
  to it via "Hide graph", remembered per viewer). Focus break = selected pin, else the day's best. Bars = est. face
  (rating colour), cyan = model swell Hs √Σhs² at the spot's WW3 cell, yellow = the break's curated buoy observed live
  (data/spots.json buoys order), swell period/direction row, wind row coloured by how it hits the beach, tide band,
  night from real sunrise/sunset (NOAA equations, ±2 min vs sunrise-sunset.org). Click/drag/arrow keys set the map
  hour; the map keeps the last loaded step of the same run while the next loads (no blanking). Header height is
  measured into --nesurf-top; every overlay offset and the map fit derive from it.
- Correctness fixes found on the way: the day row showed WIND direction next to swell period ("8 s · NNE") → now swell
  period + direction; best windows were mostly at night (ties → earliest hour) → daylight only, ties to bigger surf;
  a 3-hour night stub day at the end of the run is dropped; each hour's wind now carries its source (HRRR/GFS).
- Live buoys: /api/buoys (app/api/buoys/route.ts, lib/liveBuoys/*) merges NDBC realtime2 (server side: no CORS), CDIP
  THREDDS and NERACOOS ERDDAP for ~36 curated ocean buoys (lakes/bays and dead stations excluded), 5 min CDN cache; the
  map shows every one (was 2 of 6), the cached NDBC snapshot is the fallback.
- HRRR WIND WAS ~17° OFF (pre-existing, found by review 2026-09-29): fetch_hrrr published HRRR's grid-relative u/v as
  if earth-relative (uvRelativeToGrid=1, Lambert LoV 262.5, Latin 38.5). Fixed here: rotate with A = sin(38.5°)·(lon −
  LoV); index.json carries "wind_components": "earth-relative" and validate_hrrr requires it. After the fix HRRR−GFS
  median +0.4° (n=787), vs NDBC +2.0° (n=18). THE LIVE SITE (~/Claude/ne-surf, GitHub Actions) STILL HAS THE BUG —
  port workers/nesurf/fetch_hrrr.py when merging.
- Updater: refresh_forecast --watch runs alongside the app (started 2026-09-29 15:00Z, log workers/.scratch/forecast-
  watch.log); HRRR refreshes independently of wave cycles and still updates when a wave build fails; runs pruned to 3.
- Buoy route review: NDBC-owned hull times now from the .spec record (were ~10 min late), NERACOOS from actual_time
  (were ~20 min late), ambiguous decimal periods kept whole, MWD -99 = missing. Map labels age from each reading's time.
- Lakes/rivers (exact): OpenStreetMap water from OpenFreeMap vector tiles (OpenMapTiles schema; no key, CORS *, credit
  "OpenFreeMap © OpenMapTiles, OpenStreetMap" added). components/map/terrainTile.worker.ts fetches each land tile's
  Terrarium PNG AND the matching OSM tile (z6-14; z<6 composed from z6 children because OMT z0-5 is Natural Earth; z15
  magnifies z14), rasterises water (lake/river/pond polygons, no sea/pools/intermittent; river/canal centre lines as a
  thin symbol, never a guessed width) into a 512² R8 mask; the land shader paints water where the mask is set, so the
  shoreline is pixel-exact and lifts with the relief in 3D. Research: OSM tile vs raw OSM 0.1-0.3 m at z14; Winnipesaukee
  OSM ≈ NHD within ~0.6 m; the old Natural Earth outlines were 260-370 m off and missed 21 km of Champlain (removed).
  Lake names come from the tiles' water_name (class lake), first-seen zoom as min zoom. Known gap: around Quebec City the
  map's SEA outline is still Natural Earth and covers the St. Lawrence coarsely.
- Lake depth (Reed: all measured sources): the shader shades surveyed water with the ocean's CRM ramp (offshore.py stops
  0/2/5/10/20/40/80/150 m), bed relief and isobaths at the ocean's levels (fade in zoom 10-12); unsurveyed water stays the
  flat surface colour ("depth not surveyed"), never estimated. Data: public/data/lake-depth/{z}/{x}/{y}.png (z6-12,
  dm = R*256+G, B = source, A = measured) + index.json with per-source method/year/datum/credit — built by
  workers/nesurf/lake_depth/ (NCEI Ontario grid, CHS NONNA, Seneca multibeam, Champlain chart soundings, Quabbin
  pre-flood contours, NHDES Winnipesaukee/Squam contours, Maine IF&W map-traced points; contour/point sources quantised
  to their native interval so they read as stepped bands).
  Built 2026-09-29: 28 lakes, 951 tiles (9.3 MB). z10-12 coverage = nearest 1/1200° survey cell measured (never filled
  from a neighbour); value bilinear between that survey's measured cells, stepped surveys returned to the nearest band
  floor (removes 3-px staircases: the grid is ~65-90 m, z12 px ~28 m); z6-9 lower median of the footprint. Independent
  self-check: 25.4 M pixels within 0.05 m (the 0.1 m encoding). Reviews fixed: Sebago read in the wrong unit (ft/3.3),
  flat-triangle artefact on Winnipesaukee/Squam (one band too deep), Quabbin likewise. The worker tags stepped pixels
  (A = 100 + band ft) and keeps z>12 tiles unmagnified (uv transform) so the shader smooths on the survey's own texels.
  LICENCE QUESTIONS BEFORE PUBLISHING (Reed): Seneca (NYSDEC) states no licence; NHDES says "distribution is discouraged";
  CHS NONNA clause 2 forbids passing CHS copyright to third parties and clause 7 requires its notice "in a prominent
  location"; Lake Champlain (VCGI) has a disclaimer only; Maine IF&W/DEP LakeDpth no licence text found. Credits are
  shown in the map legend ("Lake depth sources") and attribution line.

## Rendering + smoothness pass (2026-09-28) — current
Measured in the app's Chromium pane (120 Hz display; frame time p50 / p95 / max). Before → after:
- 3D pan at zoom 10: 16.6 / 25 / 42 ms (60 fps) → 8.4-9.4 / 17 / 26 ms (~110-120 fps). Idle 8.3 ms flat and 3D.
  Fly-in, tilt, un-tilt, flat pan: p50 8.3 ms; zoom in/out while tilted p95 25 ms; no frame over 50 ms anywhere.
- Causes found and fixed:
  1. Backdrop blur over the always-animating map (header 24 px, forecast button, drawer, dock cards) was re-rendered by
     the compositor every frame: alone it held the tilted view at 60 fps. Now solid (header 0.9 alpha, was 0.72 + blur).
  2. deck re-renders a mask every camera frame once it is larger than twice the view, drawing every triangle: the full
     land (311 k pts) + ocean (265 k pts) outlines. `workers/build_mask_lods.py` writes `-lo` (zoom < 9) and `-mid`
     (zoom < 11.5) copies, simplified under a pixel there; all three stay tessellated and the active one is visible.
     Re-run the script after rebuilding coastal-land.geojson or the region ocean mask.
  3. Terrain tiles re-sent ~20 uniforms each per draw (~80 tiles when tilted): now only when their key changes.
  4. deck built a 9-level mip chain for every elevation tile texture: tiles now make a single-level texture.
  5. Hidden MapLibre layers (region vector tiles, DEM hillshade, three zero-opacity fills) downloaded tiles and re-drew
     the hillshade every frame under deck's opaque layers: style is now background only.
  6. The minute data check re-created every forecast object: all spots recomputed and the swell flow rebuilt, a
     150-260 ms hitch each minute. `useForecastData`, `useSwellChart` and the wavefield index keep unchanged objects.
- Rendering fixes: swell colour covered the land for the first ~2 s (ocean layers drew before the land mask existed:
  they now wait for it; "Could not find a mask layer" gone); town labels used characterSet "auto" (0-px atlas before
  the data loaded: "texSubImage2D: no canvas" gone); terrain tiles load from both S3 addresses of the bucket
  (12 in flight, was 6); the deck canvas was stretched from its 300×150 default for its first ~0.4 s (a blurry,
  oversized flash): it now stays hidden until its buffer matches its size, then fades in (3 s fallback); tiles still
  loading show the palette's 80-150 m band instead of the darkest (sea-level) band, so they blend in; the crest layer
  bound a local-mode-only texture in eikonal mode (luma "Binding coastalPeriodTexture not set").
- Phone 3D: at 55° the near edge sits ~1.19× further from the centre than top-down; a tall phone at the overview showed
  an empty strip past the data's south edge (35° N). Tilting now zooms just enough to keep the near edge ≥ 35.15° N and
  holds that zoom as the floor while tilted (desktop and tablet unchanged).
- Coverage sweep (headless, 30 states: zoom 6-14 flat, 7-12 tilted, radar, day switch, legend, 3 motion styles,
  7 swell + 8 land palettes, phone flat/tilted): every expected layer present and loaded, no failed requests, no
  console errors or warnings. Radar verified with the local storm snapshot re-stamped fresh (7,390 columns flat and
  tilted); the committed snapshot and forecast in this working tree are ~2 days old, so the app shows "Stale forecast"
  and hides radar here. Headless Chrome stalls rAF during camera moves: measure smoothness in the app pane, not headless.
- Zoom stand-in artifacts (Reed's screenshots 2026-09-28: zebra stripes, checkerboards, blocks while zooming in 3D): a
  coarser parent tile magnified while the sharp ones load. Cause: the GPU's bilinear filter blends Terrarium's packed
  R/G/B bytes at low precision before decoding (1-2 m noise), which shading and 10-20 m contours amplify. Fix: elevation
  textures are NEAREST and the shaders decode each texel exactly and interpolate in metres with Catmull-Rom (16
  texelFetch, taps past the tile edge point-reflected so seams keep their slope) in both the fragment colour and the
  3D vertex lift. Held-back-tile test: stand-ins are now clean and smooth; native-scale look unchanged (mean diff
  2.8/255). Also faster: 3D pan and zoom p95 8.4-8.8 ms (was 17-25). TileLayer `debounceTime: 120` so a zoom gesture
  only requests the level it rests on. Loading itself is bandwidth-bound (~130 KB per tile, ~2 MB/s from S3 here;
  60-70 tiles per tilted view).
- Test-script trap: `page.evaluate(() => map.jumpTo(...))` returns the Map; Playwright serializes it and crashes
  (">0x1fffffe8 characters") once the map state is large. Wrap the call in braces.

## Stylized land (2026-09-27, late night) — current
Reed: town names cut off at the ocean; wants topographic lines with shading, "high-def but slightly cartoonish".
- `components/map/StylizedTerrainLayer.ts`: deck TileLayer over AWS Terrain Tiles (Terrarium PNG, z ≤ 15, CORS *),
  rendered by a BitmapLayer subclass whose fragment shader decodes elevation and draws, per pixel: 10 stepped pastel
  elevation bands (0/15/40/80/150/300/500/800/1200/1500 m, antialiased edges), cel-shaded NW relief (3 tones + 35 %
  smooth, cool shadows, exaggeration 4.5× overview → 2.5× beach), and antialiased contours (200/100/50/20/10 m by zoom,
  index every 5th, faded where they crowd). Screen-space derivatives keep tiles seamless. Land mask clips it.
  Replaces the USGS 3DEP hillshade/contour tiles (TerrainLayers.ts now unused). Trap: luma.gl parses uniform blocks
  line by line — one field per line or "Expected 4 fields, found 1".
- Town names moved above the ocean colour; dark ink + white SDF halo (no box); characterSet auto.
- Land palettes (`LAND_PALETTES`, `?land=`, legend chips): sage, sage vivid, sage bold, stone, mono (slate ink), riso, terracotta,
  toon, midnight (default since 2026-09-28; dark mode; labels swap to light ink + dark halo). Bands/ink/shadow tint/highlight are shader uniforms
  (one vec4 per line). Midnight (Reed's pick 2026-09-28) uses wide teal→moss→bronze band steps, an additive moonlit highlight, deep blue shadow tint and mint contours, because multiplied shading barely shows on dark bands.
- Verified: flow lines 0 knots, 60 fps Mon/Sat, 18–39k pulse vertices (was 115–277k); field: Sat pills ESE within
  2–14°, Nantucket 0 % null (was 26 %), loud >90° seams 8–12 of ~9 000 pairs; arrows keep positions within a level.
- Note: iCloud's first Desktop & Documents sync (cloudd/fileproviderd ~100 % CPU each) stalled 3 parallel headless
  verifier agents for hours; run browser checks sequentially while it lasts.

## Swell styles v4 (2026-09-27, night) — current
A 5-agent style review (4 artifact hunters + judge) ranked arrows > lines > trails > crests and found the worst errors in
the SHARED field: Saturday drew a 3–5 s wind chop instead of the 8–11 s ESE groundswell (hs² vote incl. wind sea), the
collar averaged unrelated trains, a 25×30 km no-flow hole on Nantucket Shoals (crossing rays treated as sheltered),
straight contour segments at beach zoom, and every glyph re-seeding on any zoom step. Fixed:
- Field: dominant SWELL train by energy flux hs²·Tp, swells (≥ 6 s) first, wind sea only if > 2× their energy; collar
  0.5° smoothstep that never averages trains > 45° apart; nearest-cell train + lower clarity at switches (no blended
  directions or interpolated periods); secondary crossing train kept; rays that reached but disagree → offshore direction.
- Arrows (default): nested world lattice per integer zoom (arrows never move on zoom; next level fades in over the top
  40 % of the level), glyph must lie over water, Hs²-weighted mean along the shaft, alpha = min(agreement, clarity), thin
  secondary arrow in crossed seas, length 14–40 px over 5–16 s, width 1.2–4.5 px over 0–15 ft, legend key, halo 160.
- Flow lines: own tracer (turn > 35°/step and clarity < 0.35 end a line; quarter-spacing stop; never re-enters itself;
  world-anchored lattice per half level, rebuilt only after the camera settles), pulses sliced per copy (was
  copies × full path → 8–16 fps), phase anchored along the travel direction, 9 px/s with ≤ 2× shoal slowing.
- Trails: 9 px/s, 2.5 s trails, 10–16 s lives, reset on big view changes, capped births, navy on light water, no blink-outs.
- Crest bands removed. Contours fade out z8.5→10.
- CPU per frame: arrows/lines 0.1–0.3 ms, trails 4–5 ms.
- Project moved to ~/Claude/ne-surf-claude (out of iCloud-synced Documents).

## Swell motion v3 (2026-09-27, evening) — current
Reed: "lines moving in all different directions", "some fast some slow", "too fast", "odd lines". A 6-agent diagnosis
(3 investigators + 3 adversarial verifiers; 12 of 14 findings upheld) found:
- The trails mixed wave SYSTEMS: inside the regional box they followed `swell1` (a 1.3 m S train, 16 % of the energy),
  outside the chart's dominant partition (the 3.2 m E sea the spot pills show) → a ~90° seam at the box edge.
- The chart's dominant partition flips cell to cell where two trains are near-equal (33 % of cells) → collision lines/holes.
- Refraction rays ran up to 663 km with no pull-back below 60 m → shelf trails overriding NOAA, some heading out to sea;
  unreached water fell back to h = 200 m (full speed, even on land); 4.8 s main-thread freeze on load/day change.
- "Fast vs slow" in open water was rendering (a third of trails young/short/fading), head speed uniform at 42 px/s.
Fixes (components/map/swellFlow.ts, swellFlow.worker.ts, useSwellFlow.ts, app/page.tsx `regionalWaves`):
- ONE rule: dominant train everywhere (regional WW3 partitions with a 3×3 energy vote; chart outside, 0.3° collar);
  Tp/Hs from the same train; `clarity` fades crossed seas; nearest-cell instead of holes.
- Rays locked to the model direction ≥ 60 m, free ≤ 20 m, ≤ 40/80 km; weak resultants rejected; unreached shallow = no flow;
  land never spawns; true depth always. Runs in a worker (~0.7 s, no freeze); previous sampler draws until ready.
- Particles born full length, time-based trails, per-latitude speed, fade on strong convergence (no collision lines).
- Vector contours (marching squares, joined polylines) replace the pixel-stair contour shading.
- Four motion styles, legend switcher, `?anim=`: lines (default: evenly spaced flow lines + slow pulses), crests, arrows
  (static; length = period, width = height), trails (14 px/s). Legend closed by default; light land restored.
- Style review workflow (4 artifact hunters + judge): see below when complete.

## Surf-chart look v2 (2026-09-27, later) — current default
Reed's reference: a surf-app "Charts" wave-height map (saturated 1-ft ramp, charcoal land, white flow trails).
- Palette `forecast` (default): new colour every foot to 10 ft, then 15/20/…/40, contoured at every stop; legend = equal
  block per stop. Land charcoal in the chart look (except the paper palette).
- Animation `components/map/swellFlow.ts` replaces the arcs AND the coastal crest lines in the chart look (Reed: crests
  "condense at weird spots, not fluid with the open-ocean swell"). Direction grid = NOAA offshore direction refracted by
  rays over depth, headings AVERAGED per cell (fine 0.0025° on NH CRM 90 m, coarse 0.033° on backend ETOPO); particles
  respawn uniformly, speed ∝ c(h,Tp)/c0, whitewater (wider, brighter) where depth < 1.3·Hs. 56–60 fps headless at 1200×820.
- Colour thins to ~45 % by zoom 11 so the CRM contours show (the 25 km field cannot vary along a beach).
- Open: bright convergence line where the E and SSW swell regimes meet SE of Cape Ann (trails pile onto it); outside NH the
  refraction is only 7 km ETOPO; Hs near shore is still NOAA's cell value (no shoaling/shelter in the colour).

## Swell-chart look (2026-09-27) — superseded by v2
`components/map/swellChartLook.ts`: total Hs colour field on a classic chart ramp (0–30 ft, contoured at each stop),
storm-peak labels (local maxima ≥ 8 ft), and travelling `)))` crest arcs that face and move along NOAA's propagation
direction (away from the storm, toward the coast); spacing and speed scale with period. Arcs fade out 8.5→10 where the
refracted coastal crests take over; the colour thins to 30 % by zoom 10. The old streaks remain at `?look=streaks`.
Verified in the pane: storm day (Sun, 13 ft peak, E swell in the Gulf bowing west, SSW swell south bowing north), calm day
(Sat), zoom 8.6 and 10, 375 px phone. Open: peak labels clip at the screen edge.

Palettes (2026-09-27): six ramps in `PALETTES` (classic, glow, sunset, magma, aurora, ink), switchable in the legend,
kept in `?palette=`. Arcs flip white/navy by the luminance underneath — reads patchy on Classic/Aurora; make it per palette.

## Coastal "swell meets the shore" — prototype, NOT in the app (2026-09-27)
`workers/.scratch/ray_crests_prototype.py` (numpy + PIL, system python3): 1,400 wave rays from 22 km offshore over the NH
CRM grid (Eckart dispersion, ~200 m depth smoothing, lateral angle diffusion against caustics); crests = ray positions at
equal times, height from ray spacing × shoaling, breaking at 0.78 × depth drawn as foam. Close-up is clean (crests wrap
into coves, shore-break line); open: crossing seas in the Isles of Shoals lee (draw first arrival strong, second faint)
and one caustic band at Hampton Harbor inlet. Why this can work where the shader level sets did not: crests are real
polylines, so nothing aliases where travel time jumps between texels.

## Done in the previous pass and verified

1. **Coastal solver bug (the big one).** `refineCoastal` fast sweeping left cells unsolved whenever the Godunov
   discriminant was negative. Columns of false dry cells walled the surf zone off from the offshore anchors; travel time
   detoured ~1,800 s around them. This was the "chaos band" behind every bad crest and 3D picture. Fixed in
   `lib/swellField.ts`; regression test "no false dry columns" in `lib/swellField.test.ts` (fails on the old code with 174
   dry cells). Solved cells on the NH grid 15,420 → 16,110.
2. **Coastline.** Land outside the NH domain was Natural Earth 1:10m (blobby Cape Cod, seam at 42°N). Rebuilt from the
   CRM 90 m coastline everywhere it exists; NH domain unchanged. Shipped as 1° hole-free pieces
   (`workers/.scratch/rebuild_coastal_land.py`). Cape Cod 98 → 3,241 vertices.
3. **Box seam around the domain.** Domain-shaped water tint removed; regional depth raster now feathers out at its edges
   (`components/map/FeatheredBitmapLayer.ts`).
4. **State-border line running out to sea** from Plaice Cove: borders masked to land.
5. **Long straight lines across the water at beach zoom**: tier-0 streak comets (63 km trails). Streaks now fade out
   between zoom 8.5 and 10; the dense tier thins with distance outside the domain instead of stopping at a box.
6. **Ribbon blobs on the Isles of Shoals**: shorelines under 4 km across are skipped.
7. **3D surface preview** (`components/map/SwellSurfaceLayer.ts`): mesh in degree offsets, sized from the map centre
   (never from `getBounds()` when tilted), troughs at z ≥ 0, bilinear depth, displacement faded at the mesh edge and where
   the field cannot resolve the phase.
8. Backend: `wide_wavefield.py` per-run eikonal (dominant component per cell, shore carry ≤ 4 cells, SCALE 10 s),
   `refresh_forecast.py` runs it and swaps ocean frames atomically, `fetch_storms.py` MRMS.

Checks green at the end of the pass: `tsc`, `eslint`, 89 vitest tests, `next build`.

## NOT working / unresolved

### 1. Land-coloured rectangles over the Gulf of Maine — FIXED 2026-09-27
Reproduced on load in the pane. Both rectangles sat exactly in the 67–66°W column. Cause: the CRM land file
(`public/data/coast-land.geojson`) carries no-data as land along its eastern edge — three polygons filled Georges Bank and
the outer Gulf of Maine (0.46–0.62 deg² of "land" per open-sea 1° cell). `rebuild_coastal_land.py` now keeps CRM detail
east of 68.5°W only where it agrees with the Natural Earth coast (±0.03°), and takes the committed file as explicit input
(it used to read its own output). Those cells now match the real coast (0.00–0.16); Cape Cod keeps 3,241 vertices.

### 2. Coastal field is only as good as its inputs
- Backend travel time is quantised to 10 s (`SCALE=10`) — one full period for 10 s swell; the B-spline smooths it but
  it is a real precision loss. Encoding needs more bits or a relative origin.
- The regional 3-hourly field and the global chart can disagree in direction at the domain edge (seen once as
  vertical dashes inside the box, diagonal outside). Not reproduced later; watch for it when frames change.
- Eikonal cusps behind islands (crests meeting in the lee) are real behaviour and are left as is; some read as hooks.

### 3. 3D view limitations (preview quality)
- Fixed 2026-09-28 (tilted view): swell arrows/lines/trails were invisible (z-fighting on the shared z = 0 plane);
  town names and the "11 ft" chips lost their lower half to the ground in front of them; terrain shading changed
  with distance (screen-space slope, now solved against the tile uv derivatives, identical when flat: mean diff 0.05);
  buoys/selection were squashed ellipses (now billboards); the 3D swell surface ended on a hard straight edge where
  the coastal field or its window ends (colour and height now fade over 8 % of the window).
- Lifted relief (2026-09-28): the 3D view now raises the land. Each Terrarium tile is a 64×64 mesh + skirts
  (`StylizedTerrainTile`, a SimpleMeshLayer) placed on the tile's Mercator rows and lifted by its decoded elevation
  × `reliefExaggeration(zoom)` (6× overview → ~3× at zoom 9.6 → 1.6× beach) × tilt (live viewport pitch / 55), so it
  rises and settles with the tilt animation and is exactly flat top-down (flat z9 render vs the BitmapLayer version:
  mean diff 1.7/255, band edges only). Land is drawn after the flat ocean layers with depthCompare less-equal, so hills
  hide the water behind them; mesh lighting is neutralised (ambient 1, no diffuse/specular) so the stylized colour
  passes through. State borders are hidden while tilted (they lie at sea level and would float off the hills).
  60 fps at zoom 7.4–11.5, ~81 tiles at full tilt.
- The mask cut-off along a diagonal (seen once at zoom 9.4 tilted) did not reproduce in a 9-view tilted sweep
  (zoom 8–12.3, 60 fps) on 2026-09-28. Watch for it.
- Every displayed crest stands for several real crests (`crestEvery` = 4 at beach zoom); real wavelengths would need a
  ~15 m mesh.
- Performance not measured on a real GPU frame-by-frame (the pane's rAF loop stalls while hidden, which makes deck's
  fps metric meaningless).

### 4. Things tried and abandoned this week (do not retry blindly)
- Per-partition wave trains and the "local directional vector field" phase mode: produced a worse, Moiré-ridden overview
  ("a disaster"). Kept behind `?phase=trains|local`; default is the single eikonal field.
- Whitewater fill + foam outline: smeared white along every shoreline. Removed.
- Snow-capped terrain layer: removed at Reed's request. Radar made opt-in.
- Island lee fade at 90°: erased real cove refraction; narrowed to near-reversals (>~100°).

### 5. Data / ops gaps
- The regional wavefield product (`wavefield/`) is the fallback when the backend wide field has no step within 3 h;
  its look is not curated.
- FIXED 2026-09-30: "Stale forecast" for a day. `wavefield.py` refused any step whose travel time outgrew its fixed
  0.5 s × 16-bit scale (9.1 h); 3-5 s wind sea crosses the domain in up to ~18 h (24-43 % of cells over), so every
  build failed at that last step from Sep 29 6:47 PM (only the 00z run slipped through). Now each step carries its own
  `t_scale_s` (coarser only when needed, never clipped; `stepTimeScale` in `lib/wavefield.ts`), and `refresh_forecast`
  publishes without the coastal texture if its solver ever fails again. The status pill no longer says "Stale" or turns
  amber for age (amber = the forecast can't be read); the run's age is in the dropdown (Model run, Updated).
  The `refresh_forecast` change loads when the updater restarts; the `wavefield.py` fix is live for the next build.
- FIXED 2026-09-30 (same evening): the global ocean download (57 × 10 MB frames, serial) ran ~10× slower than usual
  and hit the build's 40-min subprocess limit 3 frames short, then every retry started from zero. `fetch_ocean.py` now
  keeps finished frames per cycle in `workers/.scratch/ocean-frames/<cycle>/` (sidecar written last, sha256 re-checked
  on reuse, other cycles pruned) and downloads 4 at a time; output is byte-identical to before (same content hashes).
  Seeded that night from 28 verified frames left by killed builds.
- Review of those fixes (10-agent adversarial pass, 4 confirmed, all fixed the same night): cached ocean frames carry an
  encoding stamp (`FORMAT` = hash of MAGIC/version/FIELDS/SCALES) and their gzip header is checked, so a frame packed by
  older code is never reused; `refresh_forecast --force` clears the frame cache once at start; pruning takes an
  exclusive lock on `ocean-frames/.lock` (every download holds it shared), `.part` names are per writer; solver pool
  workers (`wavefield`, `wide_wavefield`) exit when their parent dies (`exit_with_parent`), since a timeout kill used to
  orphan them; a coastal field that exits 0 but fails validation is also dropped at publish; the dropdown says
  "Offshore field only" instead of "Waiting…" when a run was published without it. Not fixed (inactive): the PINN
  texture path (`workers/pinn/texture.py`) still packs at the fixed 0.5 s scale.
- 2026-09-30 18:05 EDT: 12z run published (2026093012-c58d18aa); forecast updater restarted at 18:06 on Reed's go
  (pid 66368 → 77121) so the loop runs the new `refresh_forecast.py`.
- 2026-09-30 evening: **ECMWF WAM 9 km blend** (Reed approved Open-Meteo's non-commercial CC BY 4.0 terms).
  `nesurf/fetch_ecmwf.py` fetches the newest settled 00/12Z run (meta.json + 10 min settle; single-runs API, marine
  API fallback) for 29 spots + 15 `VERIFY_BUOYS` in one request into `<run>/ecmwf/spots.json`; `refresh_forecast`
  swaps it in place like HRRR, carries it into new runs, never lets it block a publish, and only keeps an ECMWF run
  within 12 h of the GFS cycle (`MAX_CYCLE_GAP_H`, same rule as the app's `acceptEcmwf`). The app blends spot Hs 50/50
  (every train scaled; periods/directions and the map stay GFS-Wave) and credits Open-Meteo + CC BY + "blended" in the
  dropdown, spot pages, map attribution and About. Offline evaluation (scratchpad eval-blend): the blend beat GFS at
  every production buoy even with ECMWF 12 h or 24 h older (6-buoy MAE 0.189 → 0.164 m with a 12 h-older run); watch
  44098 0-24 h and 44090 12-24 h. Leads > 117 h untested.
- **S0 archive** `workers/.verification/` (`nesurf/verification.py`, gitignored): every served run's buoy series +
  ECMWF + NDBC obs, seeded from the study (92 GFS cycles, 10 ECMWF runs). **Fading buoy correction** (calibrate.py
  `taper`): per buoy, f from the prior 72 h, applied f^w (full to 12 h, none from 48 h), trained AND gated on the basis
  users see (blend vs GFS), gate = >= 7 UTC days walk-forward, day-averaged MAE < 0.95 × raw, decided on days before
  today; app uses only the spot's first-listed buoy. Starts OFF everywhere (3 days of blended history); it can switch
  itself on per buoy after about a week. Two adversarial reviews (8 + 8 confirmed defects) fixed the same night.
- Python tests: `python -m unittest discover -s tests` from `workers/` (76 pass; `test_display_geometry` and
  `test_shoreline` need `contourpy`, not in the venv).
- Storm snapshot is a 2-minute product fetched on refresh; "hidden when stale" means Radar can look empty.
- 3DEP contour tiles (zoom ≥ 13) fail CORS from localhost; blank tiles are drawn silently.
- Python tests need pytest in `workers/.venv` (not installed there); they were run earlier with another interpreter.

## Traps learned (so the next pass does not relearn them)

- deck bundles its own earcut (2.2.4). Test tessellation with that one.
- A raw lat/lon grid is not a "water" test; inland Maine lies inside the Gulf of Maine window. Filter by polygon.
- `SimpleMeshLayer` with `_instanced:false` adds mesh offsets to lng/lat unprojected: mesh must be in degrees.
- A tilted map's `getBounds()` reaches the horizon: never size a mesh from it (10 M vertices froze the page).
- Every flat deck layer lies at z = 0: the overlay draws with `depthCompare: "always"` (stack by draw order) and only
  the 3D surface and storm columns opt back into `less-equal`. Without it, tilting z-fights layers away and clips labels.
- The app's animation loop stops while the browser pane is hidden; front the tab, screenshot, then dispatch
  `visibilitychange` in a separate short call. Long JS awaits hide the pane.
- Turbopack refuses symlinked `node_modules`; use a real copy.
- deck 9.4 TextLayer: `getTextAnchor` ≠ "middle" (constant or accessor) blanks every TextLayer on the map; a TextLayer with
  empty data does the same; `getPixelOffset` with a collision extension + modelMatrix draws nothing. Shift positions instead
  (snowChips.ts `poiLabelPosition`) and guard every text-layer push. The collision filter only tests a label's centre point.
- Offline reproduction of the coastal field: vitest probe loading `public/data/nh/depth.json`, the swell-chart step and
  the backend `f012.png` (pngjs), then `coastalSeed → refineCoastal → smoothTravelTime` exactly as the worker does.

## Immediate next steps

1. ~~Rectangles~~ fixed. Tune the swell-chart look with Reed (palette, arc density, label clipping).
2. Decide the tilt policy: pitch only at zoom ≥ 10, or no masks when pitched.
3. Raise the backend travel-time precision (SCALE 10 s → ≤ 1 s with a relative origin or 24-bit packing).
4. Only then: merge into `~/Claude/ne-surf` and deploy, on Reed's go.
