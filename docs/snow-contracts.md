# ne-surf snow mode: shared contracts (frozen for Stage 2 and Stage 3)

Status: FROZEN 2026-10-02 (design stage); revised the same day by review pass 3 (DESIGN section 8). Companion of `DESIGN.md`. A builder that needs a change writes it up for the orchestrator;
nobody edits a contract unilaterally.

**Change after freeze (B1 adversarial review, 2026-10-02):** C1 `ranges (Froude)` definition changed from `G(h_E, 20 km FWHM) >= 500 m`,
area >= 400 km^2 to `G(h_E, 10 km FWHM) >= 450 m`, area >= 150 km^2 (reason in the C1 row; `ranges.npz` rebuilt, 15 -> 41 ranges;
`dem_hash` and every other static unchanged). No other contract text changed. Version fields start at 1 and are checked by every reader.
Labels as in DESIGN.md ([V]/[K]/[I]/[G]); values marked [G] are defaults that the first live build or the backtest may tune
through a new contract version.

Contents: C1 grids - C2 byte codes - C3 evaluation formula (shader mirror) - C4 `index.json` - C5 `manifest.json`, `status.json`,
geometry - C6 `points.json` - C7 `past/<id>.json` - C8 `mountains.json` - C9 replay files - C10 `SnowConfig` + `method.json` -
C11 `InputBundle` - C12 `StepFields`, GLSL uniforms/samplers, TS types - C13 golden vectors + client fixture - C14 credit strings -
C15 paths, URLs and query flags.

---

## C1. Grids
| name | definition |
|---|---|
| EXTENT | west -78, south 35, east -55, north 50 (degrees, WGS84 lon/lat) |
| N (snow nodes) | node-centred; `lon_i = -78 + 0.02*i`, i = 0..1150 (nx 1151); `lat_j = 50 - 0.015*j`, j = 0..1000 (ny 1001); row 0 = north. Compute with float64 `i*dlon`, never by accumulation |
| E (solve / lift) | node-centred; `lon_i = -78 + 0.0125*i`, i = 0..1840 (nx 1841); `lat_j = 50 - 0.008*j`, j = 0..1875 (ny 1876); row 0 = north |
| E -> N | area mean: node (i, j) owns the cell `[lon_i - 0.01, lon_i + 0.01) x (lat_j - 0.0075, lat_j + 0.0075]`, clipped to EXTENT; mean of the E pixels whose centres fall inside |
| windows on E | size 512 x 512, stride 384, last window flush with the far edge (5 x 5 = 25 windows); weights = separable raised cosine over the overlap, normalised so the weights at every E pixel sum to 1. Variant `window_px = 256`: stride 192, 10 x 10 = 100 windows (backtest family L+win) |
| ranges (Froude) | `ranges.npz` on E (B1): int16 label map (0 = no range) of 8-connected components of `G(h_E, 10 km FWHM) >= 450 m` with area >= 150 km^2 [G]; per label: `axis_deg` (spine principal axis, degrees from north), `h_crest_m` (90th percentile of h), `area_km2` (also `ids`, `lon_c`, `lat_c`). **Revised by the B1 review (2026-10-02); supersedes DESIGN 1.2a's 20 km / 500 m / 400 km^2**, which left Mt Mansfield (44 km), Jay Peak, Tug Hill, Katahdin, Sutton, Cape Breton and western Newfoundland outside the 40 km F_fr dilation (9 of 26 DESIGN section 2 range points; now 1 of 26), so the Greens case Muccilli's Froude evidence comes from was never scaled |
| levels | `LEVELS = 9`, `z_k = zlo + (zhi - zlo) * k / 8`, k = 0..8, with `zlo`, `zhi` the **decoded** geometry values of C5 (multiples of 10 m) |
| dx, dy for LT | per window, at the window's centre latitude, on the sphere of the distance rule: `dx = 0.0125 * (pi / 180) * 6371000 * cos(lat_c)` m, `dy = 0.008 * (pi / 180) * 6371000` m (111,194.9 m per degree; the ellipsoid meridian degree at 35-50 N is about 110.95-111.23 km, within about 0.2% [K]) |
| distances | great-circle on a sphere R = 6371 km [K] (feathering, lake-effect zone, dedupe) |

## C2. Byte codes (PNG payloads)
All PNGs: 8-bit, no `gAMA`/`cHRM`/`sRGB`/`iCCP` chunks (Pillow writes none by default [K]); RGBA PNGs always have A = 255 ("data never
rides in alpha", `W/nesurf/wavefield.py:19` [V via frontend §3.2]).

**Step PNG** `step_HHH.png`: 1151 x 4004 RGBA = 4 layers of 1151 x 1001 stacked vertically; layer L occupies rows `[L*1001, (L+1)*1001)`.
- Level k (0..8) lives in layer `floor(k/3)`, channel `k mod 3` (0 = R, 1 = G, 2 = B).
- Snow code (cumulative new snow since origin, inches): `b = round(255 * sqrt(min(max(in, 0), maxIn) / maxIn))`, `maxIn = 150`;
  decode `in = maxIn * (b/255)^2`.
- Layer 3 (aux): R = snow level `round(min(max(SL_m, 0), 5100) / 20)`, decode `20 * R` m; G = liquid precipitation rate, mean over the
  interval between the previous output step and this one (step 0: the hour ending at origin), `G = round(255 * sqrt(min(r, rateMax) / rateMax))`,
  `rateMax = 25 mm/h` [G], decode `rateMax * (G/255)^2`; B = source flag: 0 no forecast, 85 NBM, 170 NBM + LT terrain adjustment,
  255 fill outside NBM (lower confidence; used where the feather weight w < 0.5). In `lt_*` modes a node where LT is off by place at
  the forcing time nearest the output hour (open-water mask, or a Froude factor of 0; majority of the node's E pixels) is 85, not 170.
- Ocean zeroing: nodes whose geometry B = 0 (ocean-only) and with no land node within one node: all 4 layers' R, G, B = 0.

**Ground PNG** `ground.png`: the step layout; levels = estimated snow depth on the ground (inches, same snow code); aux R = 0, G = 0,
B = ground source: 0 none, 64 SNODAS, 128 border blend, 192 CaLDAS.

**Lift PNG** `lift_HHH.png`: 1841 x 1876, 8-bit greyscale (PNG colour type 0). `L = 0` not estimated (open-water convection mask, or
inside a range mask with Fr < `froude_crit` / 2, DESIGN 1.2a);
`L = 128` no lift (includes dry air below the RH threshold); otherwise
`L = clamp(128 + sign(S) * round(127 * sqrt(min(|S|, Smax) / Smax)), 1, 255)`, S = condensation rate in mm/h (positive = rising/windward),
`Smax = index.lift.sMaxMmH` (default 20 [G]); decode `S = sign(L - 128) * Smax * (|L - 128| / 127)^2`.

**Geometry PNG** `geometry-<dem_hash>.png`: 1151 x 1001 RGBA; R = `floor(zlo / 10)`, G = `ceil(zhi / 10)` where `zhi` already includes the
+25 m pad, B = 255 if any land pixel lies in the node's bilinear support else 0, A = 255. Decode `zlo = 10 * R`, `zhi = 10 * G` (m).
`zlo`/`zhi` = min/max of despiked Terrarium z9 (sea clamped to 0, lakes filled if B1 finds lake beds) over the node's bilinear support
(the 2 x 2 node cells around it, 0.04 x 0.03 deg).

## C3. Evaluation formula (the shader mirror; `encode.eval_levels`, `lib/snow.ts evalSnow`, GLSL `snowAt`)
Inputs: point (lon, lat), true terrain height h (m, unexaggerated), step bytes, geometry bytes. `nx = 1151`, `ny = 1001`.
```text
h' = max(h, 0)
gx = (lon + 78) / 0.02            gy = (50 - lat) / 0.015
if gx < 0 or gy < 0 or gx > nx-1 or gy > ny-1:  value = 0, has = 0, stop
i0 = min(floor(gx), nx-2)         j0 = min(floor(gy), ny-2)
fx = gx - i0                      fy = gy - j0
value = 0; has = 0
for (di, dj, w) in ((0,0,(1-fx)(1-fy)), (1,0,fx(1-fy)), (0,1,(1-fx)fy), (1,1,fx fy)):
    n    = (i0+di, j0+dj)
    zlo  = 10 * geomR[n];  zhi = 10 * geomG[n]
    t    = clamp((h' - zlo) / max(zhi - zlo, 1), 0, 1) * 8
    k    = min(floor(t), 7);  f = t - k
    v    = (1-f) * dec(code[n, level k]) + f * dec(code[n, level k+1])
    on   = (flag[n] > 0) ? 1 : 0          # flag = aux B of that node
    value += w * v * on;  has += w * on
result inches = value;  hasData = has (0..1, multiplies the paint alpha)
time blend: S(t) = (1 - m) * S_A + m * S_B,  m = (t - tA) / (tB - tA), A = last step <= t, B = next step
```
- **Paint path**: `dec` = the snow-code decode of C2 on the stored bytes. GLSL uses `texelFetch` (no hardware filtering) for level bytes
  and geometry; aux R/G (snow level, rate) may use hardware LINEAR (single-byte monotone codes).
- **Float path** (`points.json`, backtest primary): the same formula with unquantised cumulative inches per node and level (`dec` =
  identity), the same decoded geometry, at the exact point (lon, lat, z).
- Snow level at a point = bilinear of decoded aux R; rate = bilinear of decoded aux G.
- Tolerances (tests): float vs paint at the same point within max(0.5 in, 10%); TS paint path vs Python paint path within 1e-4 in (the
  only TS tolerance; there is no TS float path); GLSL readback vs Python paint path within one code step at that value.
- Flake snow fraction (F-E, display only): at the nearest node, `frac = smoothstep(SL - 200, SL + 100, (zlo + zhi) / 2)` with SL =
  decoded aux R (m) and zlo/zhi decoded geometry; flakes drawn where `frac > 0.5` and decoded aux G > 0.1 mm/h.

## C4. `runs/<rev>/index.json` (and `replay/<id>/index.json`)
```json
{
  "version": 1,
  "run": "2026100213-1a2b3c4d",
  "origin": "2026-10-02T14:00:00Z",
  "end": "2026-10-13T12:00:00Z",
  "built_at": "2026-10-02T13:52:11Z",
  "source": "NOAA NBM v5.0, adjusted by ne-surf for terrain",
  "inputs": {
    "nbm":    {"version": "blendv5.0", "cycle": "2026-10-02T12:00:00Z", "hourly_end": 36,
               "percentiles": {"qpf24": {"valid": "2026-10-03T18:00:00Z", "start": "2026-10-02T18:00:00Z",
                                         "cycle": "2026-10-02T12:00:00Z", "lead": 30}}},
    "gfs":    {"cycle": "2026-10-02T06:00:00Z", "via": "nomads"},
    "fill":   {"source": "ecmwf", "cycle": "2026-10-02T00:00:00Z", "tail_from": null},
    "ground": {"snodas": "2026-10-01", "caldas": "2026-10-02T09:00:00Z"}
  },
  "method": {"id": "lt_additive-a0.5-t1000", "config_sha256": "<64 hex>", "unscored": false,
             "backtest": {"report_sha256": "<64 hex>", "passed": true, "skill_band_balanced": 0.07}},
  "grid":   {"west": -78, "south": 35, "east": -55, "north": 50, "nx": 1151, "ny": 1001},
  "levels": {"kind": "per-node", "n": 9, "geometry": "../../static/geometry-<dem_hash>.png", "dem_hash": "<64 hex>", "zUnitM": 10},
  "code":   {"maxIn": 150, "snowLevelStepM": 20, "rateMaxMmH": 25},
  "lift":   {"grid": {"west": -78, "south": 35, "east": -55, "north": 50, "nx": 1841, "ny": 1876}, "sMaxMmH": 20, "shown": true},
  "steps":  [{"h": 0, "valid_time": "2026-10-02T14:00:00Z", "file": "step_000.png", "lift": "lift_000.png", "max_in": 0.0,
              "field": "field_000.bin", "line": "line_000.bin"}],
  "ground": {"valid_time": "2026-10-02T09:00:00Z", "file": "ground.png", "sources": ["SNODAS", "CaLDAS"]},
  "points": "points.json",
  "atmosphere": {"version": 1, "cycle": "2026-10-02T06:00:00Z",
                 "grid": {"west": -88, "north": 55, "step": 0.25, "nx": 153, "ny": 97},
                 "frames": [{"h": 6, "file": "met_006.bin", "valid_time": "2026-10-02T12:00:00Z"}],
                 "tracks": [[{"h": 6, "lon": -74.5, "lat": 38.25, "pressure": 1004.2}]]},
  "credits": ["NOAA NBM", "NOAA GFS", "ECMWF IFS open data (CC BY 4.0)", "ECCC CaLDAS", "NOAA NOHRSC SNODAS"]
}
```
Rules: `run` matches `^\d{10}-[0-9a-f]{8}$` (same shape as the wave runs, `refresh_forecast.py:25` [V backend §1]); all times ISO 8601
UTC with `Z`; file paths relative to the folder holding `index.json`; `steps` sorted by `h`, `steps[0].h = 0`; **clients read `h` and never
assume spacing** (engine rule, = DESIGN O9: output hours are cycle-aligned internal step boundaries expressed as hours since origin:
hourly to 36, or to NBM lead `inputs.nbm.hourly_end` when that is later, then 3-hourly to the first internal boundary >= 48,
then every NBM 6-hourly boundary to the run end; replays: origin = the NBM cycle time); `inputs.fill.tail_from` = ISO time from which GFS `APCP` replaced a short fill run (12 h time feather), else null;
`method.unscored = true` only with `--allow-unscored`, and then `backtest` is absent; `lift.shown = false` hides the lift switch (gate
failed); `lift = null` if lift was not produced; `ground = null` if no snowpack source was available; `credits` lists only sources used,
using exactly the short names above (the long strings are in C14). Optional fields absent rather than null except `lift` and `ground`.
`steps[].field`, `steps[].line` and `atmosphere` are optional: replays and runs built before they existed have none of them.

**NBM inputs.** Live builds use `blendv5.1` for NBM cycles from 2026-11-09 12Z, the first CONUS cycle in its archive.
`inputs.nbm.hourly_end` is the last NBM lead, in hours from the NBM cycle, with hourly snowfall. The GRIB2 core has hourly
`qpf01` and `snowamt01` to f036. A `blendv5.1` cycle extends both to f048 when every hourly pair from f037 to f048 is posted
and reads cleanly. Otherwise the build keeps the core schedule, with six-hour windows after f036, and `hourly_end` is 36.
`inputs.nbm.percentiles` holds, for each percentile product the build read (`qpf24`, `qpf72`), the window it used: `valid`,
`start`, and the source `cycle` and `lead`. A product with no complete, ordered p10/p50/p90 set is absent. A `method.json` built
on another NBM version does not serve a `blendv5.1` run: the build refuses it and serves `nbm_raw` until `method.json` records
`"nbm_version": "blendv5.1"`.

**Snow frames.** Live builds write two compact frames for every step, next to its PNG. Each is a gzip file. Its decoded bytes
start with a 16-byte little-endian header: a 4-byte magic, then the origin and the step's valid time as uint32 epoch seconds,
then uint16 `nx` and `ny` of `grid`. Row-major values for the whole grid follow:
- `field_HHH.bin` (magic `NES1`): uint16 cumulative new snow since origin on the central per-node level (level 4 of 9).
  Units are 0.02 in (code x 0.02 = inches), and `65535` marks a node with no estimate. Mountain labels read `points.json`,
  not this field.
- `line_HHH.bin` (magic `NSL1`): uint8 snow-level code from the step PNG (C2, `snowLevelStepM` units), `255` where the node is
  dry (aux rate < 0.02 mm/h), has no snow level, or is off scale. `0` is a valid level.

Publication rejects a run that advertises either key when any step's frame has the wrong name, valid time, decoded length or
header.

**Storm charts (`atmosphere`).** Live builds add GFS display frames for the paired GFS cycle when at least one frame reads. They
are display data, independent of the snow physics, and never copied from another cycle. `cycle` equals `inputs.gfs.cycle`.
`frames[].h` are GFS leads, strictly increasing: 3-hourly from 3 to 6 h before origin to f084, then 6-hourly from f090, about
198 h in all. A lead that fails to read is absent. Each `met_HHH.bin` has magic `NEA1`, and its header times are the GFS cycle
and the valid time. It holds these int16 planes on `grid`, in order, each north to south and row-major:
- mean sea-level pressure, tenths of hPa
- 10 m U wind and 10 m V wind, tenths of m/s
- 0 C isotherm height, gpm
- phase code: 0 none, 1 snow, 2 ice pellets or mixed rain and snow, 3 freezing rain, 4 rain

The grid reaches west to the Great Lakes so an approaching storm is tracked before it reaches the snow extent.
`tracks` lists sea-level pressure lows that move consistently from frame to frame. A low is a closed interior minimum below
1015 hPa, and a track has at least three points and a minimum below 1012 hPa. GEFS member positions are added at up to six
6-hourly leads to f168 near New England, and only when all 31 members read. There a point adds `checked` (31) and `members`:
`[member, lon, lat, pressure]` for each GEFS member with a low within 400 km. Pressure minima are model features, not warnings
or tropical cyclone forecasts. Publication rejects a run whose `atmosphere` has another cycle, version or grid, non-increasing
leads, or a frame that fails the frame checks above.

For a six-hour `nbm_raw` step with a high final snow level, `steps[].sl_check` may record the number of snowing
nodes (`nodes`) and median snow-level heights above their upper terrain bounds in metres at the midpoint and end
(`mid_m`, `end_m`). Publication compares these with the start and end maps to check for warming during the
accumulation window. The map still shows the instantaneous level. Missing evidence keeps the original unit check.

## C5. `manifest.json`, `status.json`, static geometry
```json
{"version": 1, "revision": "2026100213-1a2b3c4d", "index": "runs/2026100213-1a2b3c4d/index.json",
 "generated_at": "2026-10-02T13:52:30Z", "nbm_cycle": "2026-10-02T12:00:00Z"}
```
`manifest.json` is written atomically after `validate_run` passes; it never points at `replay/`.
```json
{"version": 1, "state": "ok", "checked_at": "…Z", "last_success": "…Z", "nbm_cycle": "…Z", "gfs_cycle": "…Z",
 "timings": {"nbm": 41.2, "gfs": 16.0, "fill": 0.0, "snowpack": 35.3, "warp": 70.1, "lt": 58.4, "encode": 27.9, "points": 6.1, "total": 255.0},
 "sizes": {"steps_mb": 21.4, "lifts_mb": 6.2, "points_mb": 1.1, "run_mb": 29.0},
 "seam_ratio_median": 1.04, "error": null}
```
`state` in {"ok", "building", "error"}; `error` is a short string or null. Static geometry lives at
`public/cache/snow/static/geometry-<dem_hash>.png` (C2), `dem_hash` = sha256 hex of the bytes of `geometry_N.npz` arrays (zlo, zhi as
int16, C order) concatenated.

## C6. `runs/<rev>/points.json`
```json
{
  "version": 1, "run": "2026100213-1a2b3c4d", "origin": "2026-10-02T14:00:00Z",
  "hours": [0, 1, 2, 3],
  "scale": 0.01,
  "windows": {"24h": {"start": "2026-10-02T18:00:00Z", "end": "2026-10-03T18:00:00Z",
                      "source": {"product": "qpf24", "cycle": "2026-10-02T12:00:00Z"}},
              "72h": {"start": "2026-10-02T18:00:00Z", "end": "2026-10-05T18:00:00Z", "source": null}},
  "points": {
    "mt-washington-nh": {
      "z":    [1917, 1290, 663],
      "cum":  [[0, 12, 31, 58], [0, 4, 19, 41], [0, 0, 7, 12]],
      "sl":   [52, 50, 48, -1],
      "pct":  {"24h": [[204, 451, 803], [97, 302, 548], [0, 98, 251]], "72h": [[58, 58, 58], [41, 41, 41], [12, 12, 12]]},
      "pctMask": {"24h": 7, "72h": 0},
      "flag": 170
    }
  }
}
```
- `hours` = `index.steps[].h` in the same order; `cum[e][s]` = cumulative new snow since origin at elevation e (0 summit, 1 mid, 2 base)
  and step s, integer hundredths of an inch (`scale` 0.01), **float path** (C3), evaluated at the catalogue's own
  `summit`/`mid`/`base` coordinates (C8).
- `sl[s]` = snow level at the summit point, integer decametres (m / 10), `-1` where the aux rate < 0.02 mm/h (no precipitation).
- `scale` converts every integer amount to inches. Runs published before hundredths carry `scale` 0.1 (tenths) and still
  validate, so clients multiply by `scale` and never assume it.
- `pct.<window>[e]` = [p10, p50, p90] in hundredths of an inch for that window, after widening, written from
  `compose.window_percentiles` (C12; DESIGN 1.6). Windows are NBM accumulation windows: `end` = the first NBM percentile valid time V
  (6-hourly from the NBM cycle) with `V - span >= origin`, `start = end - span` (span 24 h or 72 h). In the example (cycle 12Z, origin
  14Z) that is 18Z to 18Z. Clients label the span ("Fri 2 PM to Sat 2 PM" in local time), never "next 24 h". Test: `end - start` is
  exactly 24 h / 72 h and `start >= origin`.
- `windows.<window>.source` = the NBM percentile product and cycle behind that window (`cycle` no later than `start`), or null
  when the run has no distribution for it.
- `pctMask.<window>` = bit e set (1 summit, 2 mid, 4 base) where `pct` is an estimate from the NBM distribution. A clear bit means
  the triple repeats the deterministic window total: every point still has integer triples, but clients must not show them as
  quantiles. A nonzero mask requires a window `source`.
- `flag` = source flag at the summit point (C2).
- Every catalogue mountain is present. Budget <= 3 MB raw.

## C7. `past/<id>.json` (pages; rebuilt daily for `page: true` mountains)
```json
{"version": 1, "id": "mt-washington-nh", "tz": "America/New_York", "generated_at": "2026-10-02T13:00:00Z",
 "days": [{"date": "2026-09-26", "window": "24 h ending 2026-09-26T12:00Z",
           "new_in": [0.0, 0.0, 0.0], "new_source": "NOHRSC sfav2",
           "depth_in": [0.0, 0.0, 0.0], "depth_source": "SNODAS"}]}
```
7 days, oldest first; `new_in`/`depth_in` = [summit, mid, base] inches (one decimal) or null; `new_source` null in Canada (sfav2 masked
[V]); `depth_source` in {"SNODAS", "CaLDAS", "blend", null}. Snowfall days follow the observation convention (24 h ending 12Z [V protocol §1]).

## C8. `public/data/mountains.json` (static catalogue, ODbL)
```json
{"version": 1, "generated_at": "2026-10-02T12:00:00Z", "licence": "ODbL-1.0",
 "attribution": "© OpenStreetMap contributors, OpenSkiMap",
 "mountains": [{
   "id": "mt-washington-nh", "name": "Mount Washington", "kind": "peak", "region": "White Mtns",
   "lon": -71.3033, "lat": 44.2706,
   "summit": [-71.3033, 44.2706, 1917], "mid": [-71.2800, 44.2700, 1290], "base": [-71.2530, 44.2570, 663],
   "summit_m": 1917, "mid_m": 1290, "base_m": 663,
   "curated": true, "page": true, "minZoom": 6, "prominence_m": null,
   "tz": "America/New_York", "source": "osm:node/<id>"}]}
```
(numbers in the example are illustrative, not data)
- `id`: lowercase slug of name + state/province code, unique, stable across rebuilds via `W/nesurf/snow/mountain_ids.json` (source id ->
  id map, owned by B4).
- `kind` in {"ski", "peak"}; `region` in {"White Mtns", "Greens", "Adirondacks", "Tug Hill", "Catskills", "Poconos / central PA",
  "Berkshires", "W Maine", "Quebec Appalachians", "Laurentians", "Gaspe / Chic-Chocs", "Cote-Nord", "New Brunswick", "Nova Scotia",
  "Cape Breton", "Western Newfoundland", "Other"}.
- `summit`/`base`: peaks: summit = OSM node with its `ele`; base = lowest z9 DEM pixel within 3 km. Ski areas: summit = highest and base
  = lowest z9 pixel within the area (OpenSkiMap geometry, else 3 km of its point) whose heights are closest to OpenSkiMap
  `maxElevation`/`minElevation`; `*_m` = the source heights. `mid` = the z9 pixel closest to the mean height on the line summit-base.
- `tz` (IANA) [K]: US -> America/New_York; Ontario and Quebec -> America/Toronto (America/Blanc-Sablon east of -63 W on the Cote-Nord);
  NB, NS, PE -> America/Halifax; NL -> America/St_Johns.
- `curated`: ids listed in `W/nesurf/snow/headline.json` (about 30 across the extent); `page`: operating ski areas + curated peaks;
  `minZoom`: curated 0, ski areas 7, peaks >= 1200 m 8, other peaks 9 [G].
- Inclusion: operating ski areas (OpenSkiMap) + named OSM peaks with `ele` >= 900 m + the highest named peak with `ele` >= 400 m in each
  0.5 x 0.5 deg cell; deduped (ski area vs peak within 2 km: keep the ski area, copy the peak's summit); capped at 1,500 entries.
- `public/data/mountains-ATTRIBUTION.txt`: "© OpenStreetMap contributors, OpenSkiMap. This file is a derivative database of OpenStreetMap
  and OpenSkiMap data, available under the Open Database License (ODbL) 1.0."

## C9. Replay files (`public/cache/snow/replay/<event_id>/`)
Same layout as a run (C4, C6; `ground` may be US-only), plus:
```json
{"version": 1, "event": "E09", "lead": "L0", "cycle": "2026-01-24T12:00:00Z", "label": "Nor'easter, 25-28 Jan 2026", "now": "2026-01-24T12:00:00Z",
 "window_utc": ["2026-01-24T12:00:00Z", "2026-01-28T12:00:00Z"], "obs": "obs.json",
 "notes": ["Canadian snow on the ground is not available for winter 2025-26."]}
```
```json
{"version": 1, "event": "E09", "units": "cm",
 "stations": [{"id": "USC00273535", "name": "GRAY KNOB NH", "lon": -71.31, "lat": 44.34, "elev_m": 1332.9, "network": "COOP",
               "total_cm": 53.4}]}
```
(`now` = replay origin = the NBM cycle of the chosen lead; E09 cycles: L0 2026-01-24T12Z, L24 01-23, L48 01-22 [V events.json].
Gray Knob USC00273535 1332.9 m, 53.4 cm [V stations.json, GHCN-D]; other station values come from `stations.json` and the GHCN-D extract.
The `notes` line is replaced by a CaLDAS ground note if CaSPAr supplies 2025-26 CaLDAS.)

## C10. `SnowConfig` and `method.json`
```python
@dataclass(frozen=True)
class SnowConfig:
    version: int = 1
    mode: str = "nbm_raw"            # nbm_raw | proto | lapse | phys0 | lt_additive | lt_ratio | lt_redistribute | clim
    alpha: float = 0.5               # LT strength (lt_* modes)
    tau_c: float = 1000.0            # s
    tau_f: float = 1000.0            # s
    nm: float | str = 0.005          # s-1, or "diagnose"
    steer: str = "850"               # "850" | "700" | "mean"
    heff_short_km: float = 15.0      # FWHM, leads <= 36 h
    heff_long_km: float = 50.0       # FWHM, leads > 36 h
    heff_fill_km: float = 60.0       # FWHM, fill model
    froude: str = "off"              # off | scale (min(1, Fr/froude_crit)) | gate (0 if Fr < froude_crit/2); Fr per range, DESIGN 1.2a
    froude_crit: float = 1.0         # Muccilli's Greens value [V]; swept 0.75 / 1.0 / 1.25
    window_px: int = 512             # 512 (stride 384) | 256 (stride 192)
    steady: bool = True              # flow-steadiness taper on alpha
    steady_lo: float = 0.5           # |mean vector| / mean speed at which the taper reaches 0 [G]
    steady_hi: float = 0.7           # ... and 1 [G]
    r_min: float = 0.5               # lt_ratio, clim, and the percentile LT factor
    r_max: float = 2.0               # lt_ratio, clim
    clim_gamma: float = 1.0          # clim exponent on C / G(C, heff)
    kcap: float = 3.0                # caps the INCREMENT only: Q <= max(Q_nbm, kcap * window P95 of wet NBM QPF)
    min_wet_px: int = 100            # windows with fewer wet E pixels get no increment
    pct_min_qnbm_mm: float = 0.5     # window Q_nbm below this -> percentile LT factor 1
    wet_qpf_mm_h: float = 0.05
    wet_rh_pct: float = 85.0
    ramp_w_m: float = 300.0
    ramp_offset_m: float = -50.0
    kuchera: bool = False            # kappa
    slr_min: float = 3.0
    slr_max: float = 30.0
    lapse_beta_per_100m: float = 0.0 # lapse mode, fraction per 100 m
    lake_dt_c: float = 13.0          # open-water convection mask (any ice-free water, DESIGN 1.4): T_sfc - T850 threshold
    lake_fetch_km: float = 80.0
    lake_rh_pct: float = 70.0
    lake_icec_max: float = 0.5
    lake_zone_km: float = 150.0
    owmask: str = "shallow"          # open-water mask variant (DESIGN 1.4): spec | shallow | lakes
    fill_source: str = "ecmwf"       # ecmwf | gfs | hrdps (hrdps only if family h1 exists)
    feather_km: float = 75.0
    widen: float = 1.0
    lift_rh_pct: float = 85.0
    lift_smax_mm_h: float = 20.0
```
`owmask` (added 2026-10-02, orchestrator decision after B3 and review-2 found the DESIGN 1.4 rule firing over the open ocean in
synoptic storms; DESIGN 1.4): `"spec"` = the DESIGN 1.4 rule as written; `"shallow"` (default) = that rule AND RH700 < 60% [G] at the
source cell (`orographic.OW_SHALLOW_RH700_PCT`); `"lakes"` = that rule with source cells only inside `orographic.OW_LAKE_BOXES`
(Great Lakes + Lake Champlain; no ocean, no Gulf of St. Lawrence). It is a post-factor on the cached LT solve (no extra solve set);
backtest family `L+ow` = owmask x alpha (DESIGN 4.3). `method.id` carries it only when not the default (`-owspec`, `-owlakes`).
Adding the field changed every `config_sha256` (no `method.json` existed yet).

`config_sha256` = sha256 hex of `json.dumps(asdict(cfg), sort_keys=True, separators=(",", ":"))`. `method.id` = mode + the non-default
parameters, e.g. `lt_additive-a0.5-t1000` (+ `-a50v<alpha>` when the v5.0 alpha rule of DESIGN 1.3 applies).
Froude definition (frozen; DESIGN 1.2a): per range of `ranges.npz` and forcing time, `Fr = U / (N h)`, U = magnitude of the GFS wind
component perpendicular to the range's spine axis at crest height, `h = h_crest - h_base` (h_base = median terrain in a 30-60 km ring
upwind along the steering wind), `N^2 = (g / theta_mean) (theta_crest - theta_base) / (z_crest - z_base)` from GFS temperature (dry),
`N^2 <= 0` -> Fr = inf. Never the moist `nm` and never the window-mean wind.

`W/nesurf/snow/method.json` (written by B5 only):
```json
{"version": 1, "config": {"mode": "lt_additive", "alpha": 0.5}, "config_sha256": "<64 hex>",
 "fitted_on": {"nbm_version": "blendv4.3", "events": ["E01", "E14"], "protocol_sha256": "<64 hex>", "design_s4_sha256": "<64 hex>"},
 "results": "W/.scratch/snow-backtest/results/<timestamp>/scores.json", "report_sha256": "<64 hex>",
 "skill": {"band_balanced": 0.0, "ge300m": 0.0, "by_lead": {"L0": 0.0, "L24": 0.0, "L48": 0.0}},
 "passed": true, "lift_gate": {"passed": true, "grouping": "advected", "frac": 0.0, "ci90": [0.0, 0.0], "n_region_days": 0},
 "nbm_imprint": {"v43": {"season": "winter 2025-26", "ridges": [0.139, 0.115, 0.076]},
                 "v50": {"season": "May-Sep 2026", "ridges": [0.015, 0.061, 0.041]},
                 "leads_h": [12, 48, 120], "v5_imprint_differs": true, "alpha_v50": null},
 "fill_source": "ecmwf", "widen": 1.0}
```
(`config` holds the full `SnowConfig` dict; shortened here; `events` lists all 14. `nbm_imprint` values are the verified check outputs
of DESIGN 1.3 [V imprint_out.json, imprint_v50_out.json]; B5 replaces `v50` with the cool-season re-check and sets `alpha_v50` by the
DESIGN 1.3 rule, or null when within 3 pp.) If nothing passes:
`{"version": 1, "config": {"mode": "nbm_raw"}, "passed": false, ...}` with the same provenance fields.

## C11. `InputBundle` (B2 -> B3; `W/nesurf/snow/bundle.py`)
```python
@dataclass(frozen=True)
class RunId:
    nbm_version: str                 # "blendv4.3" | "blendv5.0" | "blendv5.1"
    nbm_cycle: datetime              # UTC
    gfs_cycle: datetime
    fill_source: str                 # "ecmwf" | "gfs" | "hrdps" | "none"
    fill_cycle: datetime | None

@dataclass
class StepInputs:                    # one internal step [t0, t1]; arrays float32 on E (1876, 1841), read-only; NaN outside NBM
    t0: datetime
    t1: datetime
    qpf_mm: np.ndarray               # NBM liquid precipitation over the step, mm
    snowlvl_m: np.ndarray            # NBM snow level at t1, m (converted from ft, asserted)
    psnow: np.ndarray                # NBM conditional P(snow) at t1, 0..1 (from %)
    psleet: np.ndarray               # NBM conditional P(sleet) at t1, 0..1
    snowlr: np.ndarray               # NBM snow-liquid ratio at t1 (0 where NBM has no snow)
    t2m_c: np.ndarray                # NBM 2 m temperature at t1, degC (from degF)
    qpf_fill_mm: np.ndarray | None   # fill liquid precipitation over the step, mm; NaN where not computed
    nbm_snowamt_in: np.ndarray | None  # NBM snowamt over the step, inches (nbm_raw, proto, diagnostics)

@dataclass
class Forcing:                       # one forcing time; GFS 0.25 subgrid lon -80.5..-54.5, lat 34.5..50.5 (EXTENT + 0.5 deg, west to -80.5 for eastern Lake Erie)
    valid: datetime
    lat: np.ndarray                  # (nlat,) descending
    lon: np.ndarray                  # (nlon,) ascending, degrees east in -180..180
    levels_hpa: tuple                # (1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500)
    u: np.ndarray                    # (13, nlat, nlon) m/s
    v: np.ndarray
    t_k: np.ndarray
    rh_pct: np.ndarray
    gh_m: np.ndarray
    t_sfc_k: np.ndarray              # (nlat, nlon) TMP:surface (open-water temperature proxy)
    land: np.ndarray                 # (nlat, nlon) LAND:surface, 0/1
    icec: np.ndarray                 # (nlat, nlon) ICEC:surface, 0..1
    fill_levels_hpa: tuple | None    # ECMWF: (1000, 925, 850, 700, 600, 500)
    fill_t_k: np.ndarray | None      # fill-model column (len(fill_levels_hpa), nlat, nlon) for phase/SLR outside NBM
    fill_rh_pct: np.ndarray | None
    fill_gh_m: np.ndarray | None

class StepLoader(Protocol):         # lazy: nothing is read until load()
    t0: datetime
    t1: datetime
    def load(self) -> StepInputs: ...   # native store: decompress one step .npz + warp to E (B1 .npy store: mmap per array)

@dataclass
class InputBundle:
    run: RunId
    steps: Sequence[StepLoader]      # contiguous, increasing; dt 1 h to f048, 3 h to f192, 6 h to f264 (108 steps)
    forcing: list[Forcing]           # 3-hourly to f192, 6-hourly after
    pct: dict                        # {"qpf24": {10: arr, 50: arr, 90: arr, "valid": datetime}, "qpf72": {...}} on E, mm
    nbm_mask: np.ndarray             # bool (1876, 1841): inside the NBM grid with data
    edge_dist_km: np.ndarray         # float32 distance inside the NBM edge (0 outside)
    timings: dict                    # stage -> seconds
```
**Storage (B2 deviation, recorded 2026-10-02).** The E-grid store first specified here (one uncompressed `.npy` per array per step)
would be about 9-12 GB per bundle (13.8 MB per E field x 108 steps x 6-8 arrays [V arithmetic]), and the disk had about 15 GB
free [V B2 log], so B2 stores bundles **natively** under
`W/.scratch/snow/cache/bundle/<nbm_version>/<YYYYMMDDHH>/` and keeps the `InputBundle` / `StepLoader` API unchanged:
- `inputs.json`: `{"version": 1, "store": "native", "run": RunId, "steps": [{"t0", "t1", "file"}], "forcing": [{"valid", "dir",
  "levels_hpa", "fill_levels_hpa"}], "pct": {"qpf24"|"qpf72": {"valid", "start", "cycle", "lead"}}, "timings", "meta"}`.
- `native/step_<HHH>.npz` (`np.savez_compressed`, HHH = step end lead): the NBM step fields already in SI (`qpf_mm`, `snowlvl_m`,
  `psnow`, `psleet`, `snowlr`, `t2m_c`, optional `nbm_snowamt_in`), float32 on the native NBM LCC window rows 224..1015, cols
  1818..2344 (792 x 527; `nbm.WIN_*`), not on E.
- `fill/fill_mm.npy` (steps, nlat, nlon) float32 + `fill_lat.npy`, `fill_lon.npy`: fill QPF per step on its own subgrid (absent
  when the bundle has no fill).
- `forcing_<HHH>/<name>.npy` (uncompressed, memory-mapped): `lat`, `lon`, `u`, `v`, `t_k`, `rh_pct`, `gh_m`, `t_sfc_k`, `land`,
  `icec` (+ `fill_t_k`, `fill_rh_pct`, `fill_gh_m`).
- `pct/qpf24_p10.npy` .. `pct/qpf72_p90.npy` (E, float32, mm) and `static/nbm_mask.npy`, `static/edge_dist_km.npy` (E).
Open with **`nbm.open_bundle(root)`**, which reads either store (`inputs.json` = native; `bundle.json` = B1's E-grid `.npy` store via
`bundle.open_bundle`). `StepLoader.load()` (`nbm.NativeStepLoader`) decompresses one `.npz`, warps it bilinear LCC -> E (`nbm.warp()`) and
warps the fill step to E, so `StepInputs` arrays are in-memory float32 copies (read-only), not mmap views. Measured: E09 bundle 318 MB,
live bundle 310 MB on disk; 0.12 s per `load()`; consumer peak RSS 528 MB over all 108 loads [V B2 log]. `nbm.materialise(bundle, root)`
still writes B1's E-grid `.npy` store when wanted (tested). Budget: **peak RSS < 2 GB per process** for a build or one backtest
worker, tested by B1 (synthetic store) and measured by B2/B5 (`status.json`, backtest log).

## C12. `StepFields`, GLSL interface, TS types
**Python (B3 -> B4/B5)**: `StepFields` is defined in `W/nesurf/snow/bundle.py` (B1, frozen at the end of B1). `compose_run(bundle,
statics, cfg, windows=None, out_hours=None, pct_windows=None) -> Iterator[StepFields]`, yielded in order of `h` (the cumulative state is
internal; one step in memory at a time):
```python
@dataclass
class StepFields:
    h: int                           # hours since origin
    valid: datetime
    cum_in: np.ndarray               # (9, 1001, 1151) float32, cumulative new snow since origin per level, inches
    snowlevel_m: np.ndarray          # (1001, 1151) float32
    rate_mm_h: np.ndarray            # (1001, 1151) float32, mean liquid rate over the interval ending at h
    flag: np.ndarray                 # (1001, 1151) uint8 source flag (C2)
    lift_mm_h: np.ndarray | None     # (1876, 1841) float32, NaN = not estimated, 0 = no lift
    window_sums: dict | None         # only on the step whose valid == a pct window end: {"24h"|"72h": {"q_nbm_mm": (1001,1151),
                                     #   "q_mm": (1001,1151), "ds_in": (9,1001,1151)}} summed over [start, end] (C6 windows)
    diag: dict                       # {"froude": {range_id: {"fr", "u_perp", "n_dry", "h_m"}}, "steady": [per window],
                                     #  "wet_px": [per window], "openwater_frac", "seam_ratio", ...}
```
`compose.pct_windows(bundle, origin) -> {"24h": (start, end), "72h": (start, end)}` (C6 rule) and
`compose.window_percentiles(bundle, sf_end: StepFields, statics, cfg, points: list[tuple[str, float, float, float]]) ->
dict[str, dict[str, list[float]]]` (point id + elevation key -> window -> [p10, p50, p90] in inches, after widening; DESIGN 1.6) are the
only percentile code; B4 (`products.py`) and B5 (scoring) both call them, and the backtest call-count spy covers them.
`encode.quantize_step(sf) -> uint8 (4, 1001, 1151, 3)` is the only path to step bytes (the PNG writer calls it; the backtest scores it).

**GLSL** (F-A, fragment stage, one field per line):
```glsl
layout(std140) uniform snowUniforms {
  float on;
  float look;
  float mixT;
  float codeMax;
  float slStep;
  float rateMax;
  float liftMax;
  float lineOn;
  float liftOn;
  float groundOn;
  float dark;
  float rampAlpha;
  vec4 bounds;
  vec4 size;
  vec4 liftBounds;
  vec4 liftSize;
} snow;
precision highp sampler2DArray;
uniform sampler2DArray snowA;      // step A (levels + aux)
uniform sampler2DArray snowB;      // step B
uniform sampler2DArray snowGround; // ground (same layout)
uniform sampler2D snowGeom;        // geometry RGBA8
uniform sampler2D snowLift;        // lift, NEAREST
```
Values: `on` 0/1; `look` 0 ramp / 1 white; `mixT` 0..1; `codeMax` = `code.maxIn`; `slStep` = `code.snowLevelStepM`; `rateMax` =
`code.rateMaxMmH`; `liftMax` = `lift.sMaxMmH`; `lineOn`, `liftOn`, `groundOn` 0/1 (`groundOn` = 1 paints `snowGround` instead of the A/B
blend); `dark` 1 on the Midnight palette; `rampAlpha` 0.85; `bounds` = (west, south, east, north) = (-78, 35, -55, 50); `size` = (nx, ny,
1/nx, 1/ny) = (1151, 1001, ...); `liftBounds`/`liftSize` likewise for E. All five samplers are bound on every draw (1 x 1 placeholders
when absent). Uniform key: `snowKey = on|look|mixT.toFixed(3)|stepA|stepB|lineOn|liftOn|groundOn|palette`, used only inside `snowGpu` /
the sublayer `draw()` to skip redundant uniform uploads. **Neither `snowKey`, the uniforms nor the snow textures are ever deck TileLayer
props** (any prop change re-runs `renderSubLayers` for every tile [V deck 9.4 tile-layer.js:61-85]); a frame change calls
`map.triggerRepaint()`. TileLayer props change only on snow mode on/off and palette change.

**TypeScript** (`lib/snow.ts`, F-B):
```ts
export interface SnowGrid { west: number; south: number; east: number; north: number; nx: number; ny: number }
export interface SnowStep { h: number; valid_time: string; file: string; lift?: string; max_in: number }
export interface SnowIndex {
  version: 1; run: string; origin: string; end: string; built_at: string; source: string;
  inputs: { nbm: { version: string; cycle: string }; gfs: { cycle: string; via: "nomads" | "s3" };
            fill: { source: "ecmwf" | "gfs" | "hrdps" | "none"; cycle?: string; tail_from?: string | null }; ground: { snodas: string | null; caldas: string | null } };
  method: { id: string; config_sha256: string; unscored: boolean;
            backtest?: { report_sha256: string; passed: boolean; skill_band_balanced: number } };
  grid: SnowGrid;
  levels: { kind: "per-node"; n: 9; geometry: string; dem_hash: string; zUnitM: 10 };
  code: { maxIn: number; snowLevelStepM: number; rateMaxMmH: number };
  lift: { grid: SnowGrid; sMaxMmH: number; shown: boolean } | null;
  steps: SnowStep[];
  ground: { valid_time: string; file: string; sources: string[] } | null;
  points: string; credits: string[];
}
export interface SnowPoint { z: [number, number, number]; cum: [number[], number[], number[]]; sl: number[];
  pct: { "24h": [number, number, number][]; "72h": [number, number, number][] }; flag: 0 | 85 | 170 | 255 }
export interface SnowPoints { version: 1; run: string; origin: string; hours: number[]; scale: number;
  windows: { "24h": { start: string; end: string }; "72h": { start: string; end: string } }; points: Record<string, SnowPoint> }
export interface SnowTex { id: string; layers: (ImageBitmap | null)[] }   // steps/ground: 4 per-layer bitmaps (Worker-cropped,
  // rows L*1001..L*1001+1000 of the PNG); geometry/lift: 1. The uploader calls bitmap.close() right after each upload.
export interface SnowFrame {
  key: string; index: SnowIndex; t: number; mix: number;          // t = epoch ms of the displayed time
  a: SnowTex; b: SnowTex; geometry: SnowTex; lift: SnowTex | null; ground: SnowTex | null;
  look: "ramp" | "white"; show: "new" | "ground"; showLine: boolean; showLift: boolean; playing: boolean;
}
export function useSnowField(on: boolean, base: string, time: number | null):
  { index: SnowIndex | null; frame: SnowFrame | null; points: SnowPoints | null; error: string | null };
export function evalSnow(lon: number, lat: number, h: number, step: Uint8Array, geom: Uint8Array, idx: SnowIndex):
  { inches: number; has: number };                                  // C3 paint path, for tests and tooltips
// lib/mountains.ts (F-B; used by F-C, F-D, F-E)
export interface Mountain { id: string; name: string; kind: "ski" | "peak"; region: string; lon: number; lat: number;
  summit: [number, number, number]; mid: [number, number, number]; base: [number, number, number];
  summit_m: number; mid_m: number; base_m: number; curated: boolean; page: boolean; minZoom: number;
  prominence_m: number | null; tz: string; source: string }
export function loadMountains(url?: string): Promise<Mountain[]>;   // default "/data/mountains.json"; validates version 1

// components/map/snowGpu.ts (F-A; consumed by the terrain sublayer draw() and by F-E flakes)
import type { Texture } from "@luma.gl/core";
export interface SnowGpuTextures { a: Texture; b: Texture; ground: Texture | null; geom: Texture; lift: Texture | null;
  mixT: number; key: string }                                       // a/b are the fixed ring textures bound to the A/B slots
export function setSnowFrame(frame: SnowFrame | null): void;        // queues per-layer uploads (one layer per animation frame)
export function getSnowTextures(): SnowGpuTextures | null;          // null until geometry and step A are resident
export function subscribeSnow(cb: () => void): () => void;          // fires after an upload or mix change; owner calls map.triggerRepaint()

// components/map/MarineMap.tsx additions (F-C; wired in app/page.tsx by F-C, kept by F-D)
export interface MarineMapSnowProps {
  snowOn?: boolean;                               // from ?snow=1
  initialMountain?: string | null;                // from ?snow=1&m=<id>; fly to it once on load
  onSnowToggle?: (on: boolean) => void;           // page keeps ?snow in the URL
  onSnowPickTime?: (t: number | null) => void;    // epoch ms; called only for times inside the hourly graph's range
}
```

## C13. Golden vectors and client fixture
- `W/tests/fixtures/snow/golden_eval.json` (B1 writes with `python -m nesurf.snow.fixture --golden`; F-B and F-A read):
```json
{"version": 1, "code": {"maxIn": 150, "snowLevelStepM": 20, "rateMaxMmH": 25},
 "crop": {"i0": 0, "j0": 0, "nx": 4, "ny": 4},
 "geometry_rgba": [[0, 0, 0, 255]],
 "stepA_rgba": [[[0, 0, 0, 255]]], "stepB_rgba": [[[0, 0, 0, 255]]],
 "samples": [{"lon": -71.30, "lat": 44.27, "h": 1500.0, "mixT": 0.25,
              "paint_in": 0.0, "has": 1.0, "snowlevel_m": 0.0, "rate_mm_h": 0.0}]}
```
The file holds paint-path values only (no float-path inputs); F-B and F-A test against `paint_in` within 1e-4 in (F-A's GLSL readback
within one code step). `geometry_rgba` = 16 nodes row-major; `stepX_rgba` = 4 layers x 16 nodes; crop = the 4 x 4 nodes around Mt Washington (`i0`, `j0`
filled in by B1). At least 60 samples: node centres, cell interiors, h below zlo and above zhi, every level boundary, mixT 0/0.25/1, a
node with flag 0. Lon/lat in the file are relative to the full grid (C1), so evaluators use the real constants.
- Client fixture `public/snow-fixture/` (B4 runs `python -m nesurf.snow.fixture --client --from-replay E09 --hours 0,6,12,24,36,48`):
  a full-format run (C4 index with 6 steps, step/lift PNGs at full size, ground, points, `static/geometry-<hash>.png` inside the fixture
  folder with `levels.geometry` pointing at it). Served at `/snow-fixture/`.

## C14. Credit strings (exact; F-D copies them, B4 uses the short names of C4)
- Static credits describe the inputs. Use the run’s C4 `source` for any terrain adjustment claim. Mesh detail alone
  never implies a forecast correction. On a report or map, use the point flag first, then the method.
  - Flag 255: "Lower confidence. This location relies on secondary coverage outside the NOAA blend."
  - Flag 85, `nbm_raw`: "NBM baseline. Summit, mid and base sample the grid at separate locations. This run adds no local elevation correction to NBM snowfall."
- About, Snow entry:
  1. "NOAA/NWS National Blend of Models (NBM) supplies snowfall guidance where covered. Nor’easter derives local estimates from the available grids. This is not an official NOAA product, and NOAA does not endorse ne-surf."
  2. "NOAA GFS supplies atmospheric fields, including wind, temperature and pressure."
  3. "Precipitation for Cape Breton and western Newfoundland (outside the NBM grid): ECMWF IFS open data, © ECMWF, licensed CC BY 4.0;
     modified by ne-surf (terrain adjustment and snow ratio). Lower confidence: few stations to check against." (F-D verifies ECMWF's
     preferred attribution wording on its open-data terms page before shipping [I].)
  4. "Snow on the ground in Canada (Estimated): ECCC CaLDAS analysis. Contains information licenced under the Data Server End-use Licence
     of Environment and Climate Change Canada." [V eccc/licence.html]
  5. "Snow on the ground in the US (Estimated): NOAA NOHRSC SNODAS, distributed by NSIDC." followed by the NSIDC citation copied verbatim
     from `workers/.scratch/snow-research/verify/g02158.html`.
  6. "Past snowfall on mountain pages (US): NOAA NOHRSC National Snowfall Analysis."
  7. "Mountains and ski areas: © OpenStreetMap contributors, OpenSkiMap (ODbL)."
  8. Accuracy: "Checked against NOAA NCEI GHCN-Daily station reports for winter 2025-26 (14 storms)." followed by the table from
     `scores.json`.
  9. Only if the `clim` method ships: "Precipitation climatology: PRISM Group, Oregon State University, https://prism.oregonstate.edu,
     accessed <date>" [V wording required by the PRISM terms page] and the Daymet V4 citation copied by B5 from the ORNL DAAC guide.
- Map attribution (folded behind the (i)): "Snow: NOAA NBM · SNODAS · ECCC · ECMWF".
- Lift legend: "Orographic lift: where today's winds force moist air up the mountains (diagnosed by ne-surf from NOAA GFS winds and
  humidity). It shows where mountains squeeze extra snow out of passing storms, not a snowfall amount." / "Amber: air rising
  (windward). Violet: air sinking and drying (lee)." / "Lift is where clouds are made; the snow lands downwind." / Grey: "Not estimated
  here: lake-effect bands or air too stable to rise over the ridges."
- Snow-level legend: "Snow level: rain below this height, snow above (shown where precipitation is falling)."
- Pages footer: "Nor’easter estimates are derived from model data. This is not an official NOAA product."

## C15. Paths, URLs, query flags
| what | value |
|---|---|
| published snow root (disk) | `App/public/cache/snow/` (`common.CACHE_DIR` = `public/cache` [V backend §1]) |
| client base | `/cache/snow/` -> `manifest.json` -> `index` |
| replay | `?snowReplay=E09` -> `/cache/snow/replay/E09/index.json`; timeline "now" = `replay.json.now` |
| fixture (dev) | `?snowFixture=1` -> `/snow-fixture/index.json` |
| snow mode deep link | `/?snow=1`, with a mountain: `/?snow=1&m=<id>` (fly to it on load) |
| mountain page | `/mountains/<id>` (static, `page: true` only) |
| engine caches | `W/.scratch/snow/{dem,cache,archive,ops}/`; backtest `W/.scratch/snow-backtest/` |
| lock / log | `W/.scratch/snow-refresh.lock`; `W/.scratch/snow-watch.log` |
