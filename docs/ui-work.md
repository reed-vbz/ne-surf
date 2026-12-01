# UI work log (branch claude/project-thread-d088y7)

Branch for Reed's UI iteration, based on `live-site-code`. Each push redeploys the Vercel branch preview
`ne-surf-git-claude-project-thread-d088y7-vbz-s-projects.vercel.app`, so changes can be reviewed live.
Never merge to `main` from here without Reed's explicit OK (Vercel builds production from `main`).

## Changes
- 2026-11-27: branch opened.
- 2026-11-27: previews now read forecast data from `NEXT_PUBLIC_CACHE_BASE` =
  https://ne-surf-git-forecast-data-vbz-s-projects.vercel.app (Vercel env, Preview scope, all branches; baked at build).
  Radar, snow, weather frames and seafloor tiles are not served there yet, so those layers show as paused on previews.
- 2026-11-27: phone sheet says "No surf forecast right now" when the forecast is missing (was "Loading…" forever).
- 2026-11-27: desktop rail: the six layer icons become one Layers button (badge = layers on) opening a labelled list of switches.
- 2026-11-27: first-run hint is one small tip in the lower-left corner (was a three-step card over the middle of the map).

## 2026-11-29: surf cams and phone speed

- Every surf cam checked in a browser at 10 PM ET on Nov 28 (39 published). Rockport Long Beach (the Nest player says the camera is gone), Hampton North Beach 1 (the YouTube stream has ended) and Aquinnah (the owner's stream shows "no signal") are marked offline; Higgins Beach was already offline. The rest play.
- ipcamlive players (Goose Rocks, Alouette, On the Beach, Southwest Harbor) now start on their own instead of waiting for a second tap.
- A beach whose name has no room on the map still shows its camera chip beside the pin, so its cams can be opened at any zoom. On phones, a group of breaks with cams among them gets a small amber dot.
- Free-standing camera marks keep their camera glyph and a larger dot below zoom 8.
- Phones: the swell animation updates at 20 fps, and 8 fps while a finger pans or pinches, so the gesture gets the phone's time. Desktop stays at 30 fps.
