# Going live for friends: design and checklist (2026-10-15)

Reed, 2026-10-15: "This version needs to be ready across the entire app to be good to push live for mobile and desktop
for friends to use." Decisions taken that day: data from a **cloud job + storage**, and a **preview link first**
(ne-surf.vercel.app stays as it is until the preview is approved).

State: the app and the data pipeline are built, tested and committed locally (ca10ad6, 754ef5a, 08131d7). Nothing is pushed,
deployed or published. What remains needs accounts and keys that only Reed can create (the checklist at the end).

Interim, 2026-10-17 on Reed's go: production (ne-surf.vercel.app) serves the installable-app build with a FROZEN copy of the
data bundled into the deployment, built and deployed from this Mac (no bucket, no data host yet); details and traps in
docs/STATUS.md, "Production". The data host and bucket below are still what keeps the data live.

## 1. Requirements

**What friends get** from one link, on a phone or a computer:
- Surf: the swell chart, every spot's forecast, live buoys and tides.
- Weather: radar (off until clicked; a 2-hour loop, and in 3D the Storm tops, with snow, mix and ice in their own colours),
  plus temperature and wind.
- Snow: the mountain forecast, resort reports and webcams.

**How fresh** (each job's own schedule):
- Radar: checked every minute; MRMS posts every 2 minutes. 3D every 6 minutes.
- Waves: one run per 6-hourly NOAA cycle.
- Weather: checked every 10 minutes.
- Snow: one build per NBM cycle.
- Reports: hourly.

**When something fails**, the last good data keeps showing with an honest note ("radar paused · newest scan N min old", a
late-run flag). The app never shows a blank page: error screens, and a map boundary for phones without WebGL 2.

**Constraints:**
- The data jobs are Python with GRIB and GeoTIFF readers. They run for minutes, and the four big ones peak at 0.8 to
  2.5 GB each.
- Vercel only serves the app; its functions cannot run multi-minute builds or keep files.
- The repository is private, so GitHub cannot serve the data.
- Until now the jobs ran only on the Mac, which sleeps.

## 2. High-level design

```
 NOAA (MRMS, HRRR, GFS, GFS-Wave, NBM, NDBC, CO-OPS)       ┌──────────── data host (one Linux server, Docker) ─────────────┐
 Environment Canada radar · ECMWF via Open-Meteo     ───►  │ radar · forecast · weather · snow · reports  ──►  /data/cache  │
 resort snow-report pages                                  │                                      publish ◄────────┘        │
                                                           └──────────────────────────────┬────────────────────────────────┘
                                                                                          │ S3 API, every 20 s
                                                                                          ▼
 phone / desktop browser ◄── data (JSON, PNG, binary frames) ─────────  bucket (public read, CORS *, DigitalOcean Space)
          ▲
          └── app (pages, JS, /api/buoys live fetch) ──  Vercel  (NEXT_PUBLIC_CACHE_BASE = the bucket's URL, set at build)
```

- **The app** (Vercel) is unchanged in kind. It already read everything from `NEXT_PUBLIC_CACHE_BASE`, which pointed at the
  dev server's `public/cache` until now. It now points at the bucket.
- **The data host** runs every worker as its own always-restarting service on one shared volume (`deploy/compose.yml`).
- **The publisher** (`workers/nesurf/publish_bucket.py`) is the only process holding the bucket key. It mirrors the served
  part of the volume to the bucket.
- **Seafloor tiles** (88 MB, not in git) are uploaded once from the Mac. The host never touches them.

## 3. Deep dive

### Publishing without a reader ever seeing half an update
- **Data first, index last.** Each pass uploads changed data files, eight at a time, then the index files that name them,
  deepest first. A browser never reads an index naming a file that isn't up yet.
- **Late deletes.** A file that left the volume is deleted from the bucket 20 minutes later. A browser mid-loop on the old
  index still finds its frames.
- **Caching by name.** A year, immutable, only on names whose content never changes:
  - radar frames (time plus render revision);
  - weather frames (time plus the HRRR and GFS cycles they came from);
  - wave-run folders;
  - snow runs and static files.

  Everything else, such as the index files, keeps 30 seconds.
- **Weather frames** used to be overwritten in place, and unnamed ones were deleted before the new index went live. Now each
  cycle writes new names, and the old files go only after the new index is live.
- **Scope.** The publisher uploads only the files the app reads (an allowlist), never temp files, locks, logs or the jobs'
  working files. It deletes only inside the folders it publishes, so the Mac's tile upload is safe. A state file remembers what is
  uploaded, so an unchanged pass makes no requests. `--reconcile` lists the bucket when in doubt.

### Making the jobs safe to leave alone (08131d7)
- **Radar:** one MRMS file that would not read used to abort the pass before the index, freezing the radar until that scan
  left the 2-hour window. Now that scan is skipped, retried twice more, then given up on.
- **Forecast:**
  - A buoy or tide failure no longer fails the whole check.
  - On Linux the run folder is swapped in one atomic call (`renameat2`), as macOS already did.
  - The Node-only face calibration is skipped on a host without Node. It tunes a file of the app's source, not published
    data.
  - The 538 MB global ocean copy, which only a development view reads, is off on the host.
- **Snow:**
  - Download caches are pruned to 4 cycles on the host. Each cycle is 100 to 200 MB at four cycles a day.
  - A retired bundle is deleted on a server; on a Mac it still goes to the Trash.
  - The resort-report output follows the data folder.

### Snow: NOAA's outage and the fallback (08131d7)
NOAA's NBM COG bucket (`noaa-nbm-pds`) has had no data after the 2026-10-13 11Z cycle, while the GRIB2 core
(`noaa-nbm-grib2-pds`) is current. The snow job waited for COGs, so the forecast stopped at the 2026-10-13 06Z cycle.

It now accepts a cycle whose GRIB2 core is complete: the core's last-lead `.idx` lists the products the build needs. The
core path downloads about 7 MB a lead, roughly 700 MB a cycle. A full trial build on the Mac finished: run
`2026101512-44c1e307`, state ok.

### App, for friends (754ef5a)
- Error screens.
- Failure and stale notes.
- A phone rail that wraps into columns instead of shrinking buttons to 21 px.
- Credits that fold away.
- Day cards that never cut words.
- A 12-second cap on the live-buoy pass. A dead CDIP endpoint cost 40 s, and the old per-request timeout never fired
  (a Node 22.11 `AbortSignal.any` bug).
- Touch fixes.
- A link-preview image, and titles without "NE Surf · NE Surf".
- Test links are off in production.

Verified against a local stand-in bucket on another origin, with a production build at phone and desktop sizes:
- All views load: forecast, radar, 3D radar, weather, snow, seafloor, and the spot, mountain and About pages.
- No failed requests and no errors (the last check was 2026-10-15 after the final fix).

### On the home screen, and updates on every push (2026-10-17)
- **Install:** an "Install app" button in the map's bottom row. Android and desktop Chrome open their own install dialog
  in one tap; iPhones and the rest get their browser's steps (iOS 26: ••• beside the address bar, Share, Add to Home
  Screen). Installed, it opens full screen with its own icon, below the status bar, clear of the notch on its side.
- **Updates:** nothing to do after a push. Every open copy asks `/api/version` which build the server runs and reloads
  itself onto a new one: at once when it's brought back to the screen, otherwise when it goes into the background, or
  after 10 untouched minutes; never under someone's thumb. It says "NE Surf updated to the latest version" afterwards.
  Nobody reinstalls; the home-screen app is the website.
- **Offline:** a small service worker shows NE Surf's own offline screen and reopens the map when the network is back.
  It caches nothing else, so no one ever sees an old forecast or an old build from it. If it ever misbehaves, deploy a
  `public/sw.js` whose activate step unregisters it.

## 4. Scale and reliability

**Load** (measured 2026-10-15 on the Mac):
- The whole published set is about 0.55 GB: two wave runs, the 2-hour radar loop (4.7 MB, 59 frames), 72 weather frames
  (16 MB), the snow runs and the seafloor tiles. Spaces includes 250 GiB.
- A full wave run is about 75 MB, and a visit loads only the hours it shows. Even if every visit loaded a whole run plus the
  radar loop (about 80 MB), the included 1 TiB a month covers over 13,000 visits.
- Not measured: the bytes of a typical visit, and the Vercel plan's own transfer allowance.

**Failure modes:**

| What breaks | What friends see | What recovers it |
|---|---|---|
| One job crashes | That product goes stale, with its note; the rest stay live | Docker restarts it (`restart: unless-stopped`) |
| The server is down or rebooting | The last data, stale notes, "radar paused" | Docker starts the services again on boot. For a long outage, run the `forecast-backfill` workflow (one wave run from GitHub) |
| NOAA is late or out | A late-run flag; the previous run stays | The jobs retry each check. Snow falls back to the GRIB2 core |
| The publisher's key is revoked | Everything stale | A new key in `host.env`, then `docker compose up -d` |
| The disk fills | Jobs fail to write | Pruning in every job; logs capped at 100 MB a service |

**Monitoring:** none is automatic yet. Health is four public files, listed in `deploy/README.md`. This is the first thing
to add (section 7).

**Security:**
- The bucket key lives only in `deploy/host.env` on the server (mode 600, git-ignored), and only the publisher gets it.
- It is a Spaces Limited Access key: Read/Write/Delete on this one bucket. That covers uploads, public-read marks, listing
  and deletes. Changing CORS needs a full-access key, so CORS is set once in the control panel.
- The bucket holds only public forecast data.

## 5. Trade-offs

| Option | Monthly cost | For | Against |
|---|---|---|---|
| **DigitalOcean Droplet 8 GiB / 4 vCPU + Space (chosen)** | **$53** ($48 + $5) | One bill; memory for every job's peak at once; plain Docker | The cost |
| Same, 4 GiB / 2 vCPU droplet | $29 | Half the price | The memory peaks add up past 4 GB, so it swaps and the radar would likely lag during builds |
| Cloudflare R2 instead of a Space | $0 at this size | No download fees | Production use needs a domain on Cloudflare; the free `r2.dev` address is rate-limited, for development |
| Hetzner (cheaper per GB of RAM) | not verified | Price | Its US plan showed "currently unavailable" when checked |
| GitHub Actions on a schedule (the old setup) | free minutes | No server | Cannot serve a private repository; committed ~0.6 GB a run to the `data` branch and never pruned; schedules run at most every 5 minutes and often late, too slow for the radar |
| Keep the Mac running, with a tunnel | $0 | Nothing new | The Mac sleeps and travels; friends would depend on a laptop lid |
| Vercel cron and functions | included | No server | Function time limits and no persistent disk; the builds take minutes |

My first estimate in the chat, "a few dollars a month", was wrong: the server is most of the cost.

## 6. Assumptions

Labelled by how sure each one is.
- (assumption) The audience is tens of friends, not thousands.
- (verified) DigitalOcean's prices as listed on its pricing pages on 2026-10-15: Droplets, and Spaces at $5 for
  250 GiB + 1 TiB.
- (inference) The Docker image builds on Linux x86-64, because eccodes and rasterio publish wheels for it. It has not been
  built: there is no Docker on the Mac. The image runs the worker tests at build, so a broken image fails before it starts.
- (inference) Memory peaks on Linux are close to the Mac's measurements.
- (verified) Vercel Shareable Links and Deployment Protection Exceptions are available on all plans. Hobby allows one
  shareable link in total.

## 7. What to revisit as it grows

1. **Staleness alerts.** For example, a free uptime monitor reading `radar/index.json` and alerting when `generated_at` is
   old.
2. **Server upkeep.** Ubuntu's unattended upgrades on the droplet, and `docker compose pull` and `up -d --build` after each
   `git pull`.
3. **A custom domain.** It enables R2, a cleaner link, and a CDN with a short cache time on the index files.
4. **NBM.** Back to COGs when NOAA restores them; the code already prefers them.
5. **More servers** only if friends become many. Reads are served by the bucket, so the server's load does not grow with
   visitors.

## Go-live checklist

Claude cannot create accounts, enter keys or deploy without Reed's go. Each step says who does it.

1. **Reed: DigitalOcean.**
   - A Space in `nyc3`, with its CORS rule.
   - A Limited Access key with Read/Write/Delete.
   - A Basic 8 GiB / 4 vCPU droplet in New York.

   Steps: `deploy/README.md`, "One-time setup".
2. **Reed's go, Claude does: push the branch** `fix/forecast-rendering-integrity` to GitHub (private). The server clones
   it.
3. **Reed (Claude can walk through it): the server.** Docker, swap, clone, `host.env`, then
   `docker compose -f deploy/compose.yml up -d --build`.
4. **Reed: on the Mac**, a filled `deploy/host.env`, then the one-time seafloor upload (command in the README).
5. **Check the data.** The four health files are fresh, and CORS answers. Commands are in the README.
6. **Reed: Vercel.**
   - Set `NEXT_PUBLIC_CACHE_BASE` = `https://<bucket>.nyc3.digitaloceanspaces.com` for **Preview**.
   - Then a preview deploy of the branch, on Reed's go: the push creates one if the project is connected to the GitHub
     repository, otherwise `vercel deploy` from this folder after linking it to the `ne-surf` project.
   - Then Deployment Protection → Deployment Protection Exceptions → add the branch's preview domain. Friends can then
     open it without a Vercel login, and messaging apps can fetch the link preview. All later deployments of that domain
     stay open.
7. **Check on real devices** (an iPhone in Safari, and a desktop):
   - Radar off on load and on when tapped.
   - 3D Storm tops, including snow.
   - The rail fits.
   - The snow panel.
   - The link preview in Messages.
   - Install: on the iPhone, Install app → follow the steps → open NE Surf from the Home Screen (full screen, status bar
     over the map, nothing under the notch, also on its side; it opens on today's map: forum reports say iOS starts an
     added site at the manifest's start_url, not at the page it was added from, and a past `?day=` falls back to today
     anyway); on an Android phone, Install app → Chrome's dialog.
   - Offline: airplane mode, open the installed app → NE Surf's offline screen; airplane mode off → the map comes back.
   - Updates: leave the installed app open, deploy again, switch back to it → it reloads and says "NE Surf updated to
     the latest version"; the data details' "About this model" shows the new App build.
8. **Reed decides: production.** Set the same variable for Production, then promote, on Reed's go. ne-surf.vercel.app
   changes only then.

**On the Mac, separately (needs Reed's go, because it restarts running jobs):** the local snow watcher
(`com.nesurf.claude.snow`) still runs the old code that waits for NOAA's COGs, so the local snow forecast stays stuck at
2026-10-13. The local radar watcher predates the 3D pass, so the local 3D radar is stale. Restarting both picks up the
fixes.

## Sources

- [DigitalOcean Droplet pricing](https://www.digitalocean.com/pricing/droplets)
- [DigitalOcean Spaces pricing](https://www.digitalocean.com/pricing/spaces-object-storage)
- [Spaces access keys](https://docs.digitalocean.com/products/spaces/how-to/manage-access/)
- [Spaces CORS](https://docs.digitalocean.com/products/spaces/how-to/configure-cors/)
- [Spaces S3 API permissions](https://docs.digitalocean.com/reference/api/spaces/)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [Vercel Shareable Links](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/sharable-links)
- [Vercel Deployment Protection Exceptions](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/deployment-protection-exceptions)
