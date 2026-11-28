# Data host: running NE Surf's data jobs in the cloud

The app on Vercel is only the website. Everything it draws (wave forecast, radar, 3D radar, wind and temperature, snow, buoys,
tides) is made by the Python jobs in `workers/` and read from a public storage bucket. Today those jobs run on the Mac and only
the dev server can see their output. This folder moves them to one always-on Linux server that publishes to a bucket.

```
NOAA / ECCC / Open-Meteo ──► data host (6 jobs, Docker) ──► /data/cache ──► publisher ──► bucket (public, CORS *) ──► browsers
                                                                                                     ▲
                                                             Vercel (the Next.js app) ── NEXT_PUBLIC_CACHE_BASE = bucket URL
```

| Service | What it makes | How often | Peak memory |
|---|---|---|---|
| `radar` | MRMS radar frames (a 2-hour loop) and the 3D storm tops | checks every minute (MRMS posts every 2); 3D every 6 min | ~2.5 GB |
| `forecast` | waves (GFS-Wave + ECMWF), wind (HRRR), buoys, tides, calibration | checks every 10 min, a full build per 6-hourly cycle | ~1.8 GB |
| `weather` | HRRR + GFS temperature and wind frames | checks every 10 min | ~0.8 GB |
| `snow` | the NBM snow forecast (from the GRIB2 core while NOAA's COG feed is out) | polls every 15 min | ~2.0 GB |
| `reports` | resort snow reports | hourly | small |
| `publish` | mirrors `/data/cache` to the bucket: data first, index files last, deletes 20 min late | every 20 s | small |

Peaks were measured on the Mac (Apple M3 Pro). A cloud CPU is slower, so builds take longer; they should not need more memory.

## What you need (you create these; nothing here signs up for anything)

1. **A server**: Ubuntu 24.04, **8 GB RAM, 4 vCPU**, in the eastern US (NOAA's data is on AWS us-east-1). DigitalOcean's
   Basic droplet with 8 GiB / 4 vCPUs / 160 GiB SSD is **$48/month**. The 4 GiB / 2 vCPU one ($24) would need swap and would
   likely slow the radar while a snow or forecast build runs (their peaks add up to more than 4 GB). Disk is not the limit: on the Mac, the data plus every download
   cache is under 10 GB.
2. **A bucket** with public read: a DigitalOcean Space, **$5/month** for 250 GiB stored and 1 TiB of downloads. Use its
   plain endpoint, `https://<bucket>.<region>.digitaloceanspaces.com`, not the CDN endpoint: the CDN keeps files an hour by
   default, which would freeze the radar.
   Cloudflare R2 also works (free up to 10 GB, 1M writes and 10M reads a month, no download fees), but production use needs
   a domain added to Cloudflare; its free `r2.dev` address is rate-limited and meant for development.
3. **A key for the bucket only**, for the publisher. Its uploads, public-read marks, listings and deletes all work with
   Spaces' "Read/Write/Delete" permission.

## One-time setup

**Bucket** (DigitalOcean control panel):
1. Spaces Object Storage → create a bucket in `nyc3`, e.g. `nesurf-data`.
2. The bucket → Settings → CORS Configurations → Add: Origin `*`, Allowed Methods `GET` and `HEAD`, then Save CORS
   Configuration. Browsers need this because the radar pictures become WebGL textures. Do it here, in the control panel:
   the publisher's limited key cannot change CORS, which Spaces reserves for full-access keys.
   Check it (expect an `access-control-allow-origin` line; if there is none, replace `*` with `https://*.vercel.app`):
   `curl -s -o /dev/null -D - -H "Origin: https://example.com" https://<bucket>.nyc3.digitaloceanspaces.com/radar/index.json | grep -i access-control`
   (run this once the publisher has uploaded something).
3. Spaces Object Storage → Access Keys → Create Access Key → Limited Access → select the bucket with **Read/Write/Delete**.
   Keep the secret: it is shown once.

**Server** (as root over SSH):
```bash
curl -fsSL https://get.docker.com | sh
```
```bash
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
```
```bash
git clone https://github.com/reed-vbz/ne-surf.git /opt/ne-surf
```
The repository is private: clone with a GitHub deploy key or a fine-grained read-only token. Then check out the branch
being deployed, and create the publisher's settings from the template:
```bash
cp /opt/ne-surf/deploy/host.env.example /opt/ne-surf/deploy/host.env && chmod 600 /opt/ne-surf/deploy/host.env
```
Fill in `host.env` (bucket, endpoint `https://nyc3.digitaloceanspaces.com`, region `nyc3`, the key, `NESURF_S3_ACL=public-read`),
then start everything:
```bash
cd /opt/ne-surf && docker compose -f deploy/compose.yml up -d --build
```
The image build installs the libraries and runs the worker tests; nothing starts unless they pass. Radar reaches the bucket
within minutes. A full wave run takes about 12 minutes on the Mac and longer on the server. Snow arrives with its next NBM
cycle.

**Seafloor tiles** (the Depth layer, 88 MB, not in git): upload them once from the Mac that has `public/tiles/seafloor/`.
Put a filled copy of `host.env` at `deploy/host.env` on the Mac too (it is git-ignored), then:
```bash
cd ~/Claude/ne-surf-claude/workers && set -a && . ../deploy/host.env && set +a && .venv/bin/python -m nesurf.publish_bucket --once --sources tiles
```
The server's publisher never deletes them: it manages only the folders it publishes.

**Vercel**: Project → Settings → Environment Variables: `NEXT_PUBLIC_CACHE_BASE` = `https://<bucket>.nyc3.digitaloceanspaces.com`,
scoped to the environment being deployed (Preview first). It is read at build time, so redeploy after setting it.

## Running it

- What is running: `docker compose -f deploy/compose.yml ps`
- Follow one job: `docker compose -f deploy/compose.yml logs -f radar` (radar, forecast, weather, snow, reports, publish)
- Update after `git pull`: `docker compose -f deploy/compose.yml up -d --build` (each job restarts with the new code)
- Health from anywhere (open these in a browser):
  `<bucket URL>/radar/index.json`: `generated_at` a few minutes old.
  `/manifest.json`: `generated_at` under about 7 hours old (one wave run per 6-hourly cycle).
  `/refresh-status.json`: `state` is `current` or `checking`, not `error`.
  `/snow/status.json`: `state` is `ok` (or `building`), and `nbm_cycle` is under about 12 hours old.
- Disk: the jobs prune their own output; the snow download cache keeps 4 cycles (`NESURF_PRUNE_SNOW_CACHE=1`); Docker logs
  rotate at 5 × 20 MB per service.

## If the server is down

The bucket keeps serving the last files, so the app shows a stale forecast and says the radar is paused. The GitHub workflow
`forecast-refresh` (`.github/workflows/ingest.yml`, scheduled from the default branch, or run by hand) builds a forecast run
on a GitHub runner. It publishes the run to the `forecast-data` branch, which Vercel serves without the bucket (README,
"How it is hosted"). The bucket settings are optional repository secrets (names in `.github/workflows/ingest.yml`). When they are set, the
workflow also adds the run to the bucket and prunes bucket runs the app no longer reads.

The `radar` workflow (`.github/workflows/radar.yml`) publishes radar frames to the `radar-data` branch without the server.
The app reads them there when `NEXT_PUBLIC_RADAR_BASE` points at that branch. That path needs a public repository: while
the repository is private, the workflow's schedule does nothing.
