# ne-surf snow mode: build-ready design (Stage 1 synthesis)

Status: COMPLETE, 2026-10-02; revised the same day by review pass 3 (38 corrections, change log in section 8). Design only. Nothing in `~/Claude/ne-surf-claude` or `~/Claude/ne-surf` was edited;
nothing was committed, pushed or deployed. Everything below runs locally.

Inputs synthesised (all in this folder, each read in full): `science.md`, `coverage.md`, `backtest-protocol.md`
(+ `events.json`, `stations.json`), `frontend-design.md`, `backend-design.md`. New evidence produced for this synthesis:
`design_checks/spectral.py` -> `spectral_out.json`, `design_checks/imprint.py` -> `imprint_out.json` and (pass 3)
`design_checks/imprint_v50.py` -> `imprint_v50_out.json` (section 1.3).
Exact schemas, codes, uniform names and file layouts are in **`CONTRACTS.md`** (same folder); where this file and
CONTRACTS.md differ, CONTRACTS.md wins.

Labels: [V] verified (source named) / [K] general knowledge / [I] inference or design choice / [G] guess.
Short names: `W/` = `/Users/vbz/Claude/ne-surf-claude/workers/`; `App/` = `/Users/vbz/Claude/ne-surf-claude/`;
`E` = solve grid (0.0125 x 0.008 deg, 1841 x 1876); `N` = node grid (0.02 x 0.015 deg, 1151 x 1001); LT = Smith & Barstad
(2004) linear theory of orographic precipitation; NBM = NOAA National Blend of Models.

---

## 0. Decisions in one page

| # | Topic | Decision | Main evidence |
|---|---|---|---|
| 1 | Base precipitation | NBM v5.0 CONUS liquid QPF (`qpf01` to f100, `qpf06` to f264). Never replaced, only adjusted. | QMD maps every member to URMA 2.5 km QPE and expert-weights them [V science §1, Blend_Precip_QMD_v5.0.txt:14, :257-268, :412-414] |
| 2 | Mountain effect | Add LT on the terrain NBM cannot see: `Q = max(0, Q_nbm + inc)`, `inc = alpha*steady*wet*LE*F_fr*dP*dt`, `dP = LT(h - G(h, heff))`, increment capped so Q never exceeds max(Q_nbm, kcap x window P95); alpha in {0, 0.25, 0.5, 1} and the form (additive, ratio, redistribute, climatology ratio) chosen only by the backtest | LT summit ratios 2-4x on the Whites [V lt_demo]; NBM v4.3 already carries a +8..14% ridge imprint in winter storms [V §1.3]. No evidence yet favours additive over a ratio (the earlier Whites comparison was circular, §1.3); additive is the default candidate only because it runs first |
| 3 | Lake and sea effect | LT off inside a per-step open-water convection mask (any ice-free water: Lakes Ontario and Erie, Lake Champlain, Gulf of St. Lawrence, off Cape Cod); NBM or the fill unchanged there. Default variant `shallow` also needs a dry 700 hPa layer over the source water, so deep synoptic storms over the ocean do not switch LT off; `spec` / `shallow` / `lakes` scored by family L+ow (1.4) | LT assumptions exclude convective boundary-layer bands [I from science §4]; the rule as first written masked Mt Washington through E09's storm core (1.4) [V] |
| 4 | Phase (rain/snow) | Per level: NBM cell P(snow) shifted by the snow-level ramp difference between the level height and the NBM cell height; ramp = prototype's (SL-200 m .. SL+100 m) | NBM snow level definition [V Blend_Winter snow-level section]; prototype ramp [V proto/build_snow.py] |
| 5 | Snow ratio | NBM `snowlr` at the cell, + Kuchera height delta (backtest switch), + Kuchera fallback where `snowlr == 0`; sleet at 2:1 | NBM 1-h snow = QPF x SLR x P(snow), sleet 2:1 [V Blend_Winter_v5.0:646-650] |
| 6 | Uncertainty | Points only (chips/pages): p10/p50/p90 for the first full NBM 24 h and 72 h windows after now, from NBM `qpf24p*`/`qpf72p*` x our phase x SLR (one function, `compose.window_percentiles`), widened by one factor fitted leave-one-event-out | NBM snowfall percentiles stop at f054 [V coverage §2, protocol §0.3] |
| 7 | Orographic lift layer | LT condensation source term S_lt (mm/h) on grid E, shown only in moist air; ships only if the backtest check passes (stations grouped by lift advected downwind, event-block bootstrap) | corr(S_lt, upslope w) 0.88 but corr(LT precip, w) 0.03: lift and snowfall are different places [V science §6] |
| 8 | Outside NBM (Cape Breton Highlands, western Newfoundland) | ECMWF IFS 0.25 `tp` (GFS `APCP` as fallback, choice by backtest) + same LT/phase/SLR, feathered over 75 km at the NBM edge, flagged lower confidence. If Reed's CaSPAr registration confirms 2025-26 HRDPS, an HRDPS family is scored against both | NBM east edge -62.42 W at 46 N, -61.32 at 49 N [V coverage §1]; HRDPS is not on Datamart for 2025-26 (about one month kept) [V coverage §4]; CaSPAr archives HRDPS, CaLDAS and CaPA-fine but its 2025-26 coverage is unchecked (§2) [V Mai et al. 2020 BAMS] |
| 9 | Upper-air forcing | GFS 0.25 for every lead and the whole extent (NOMADS subregion; S3 byte ranges as fallback and for archives) | 181/181 archived for 2025-26 [V protocol §0.1]; 0.115 MB, 0.69 s per step [V coverage §6]; one source = no seam |
| 10 | Snow on the ground | SNODAS masked (US) + ECCC CaLDAS (Canada), 40 km border blend, labelled Estimated | SNODAS masked is US-only; CaLDAS covers all land [V coverage §5]; 2025-26 CaLDAS only via CaSPAr, unchecked |
| 11 | Accuracy gate | The backtest runs the shipped code path (same fetchers, `compose_run`, `sample.points`, PNG bytes) and a 6-part bar; production refuses an unscored method; no pass = raw NBM | protocol §5.3 [V]; backend §8 |
| 12 | Grids | Snow on N with 9 levels **per node** spread over that node's own ground range (zlo..zhi); lift on E | Fixed 225 m bands: 22-29% error on a coastal tile; per-node: 0.04-5% [V be/levels_out2.json]; lift loses 44-46% at 1.75 km [V frontend res_test] |
| 13 | Frontend | Opt-in Snow button; panning on in snow mode; k-3d-midnight-ramp default, White as a switch; play/scrub; snow-level line; lift overlay; chips; Mountains list; mountain pages; flakes in 3D; credits | frontend-design.md [V code refs re-checked there] |
| 14 | Operations | Local only. Snow runs in its own loop (`python -m nesurf.snow.run`), by hand until Reed approves a launchd plist | backend §5.3 |

---

## 1. Accuracy method stack

### 1.1 The per-step pipeline (the only place science is applied: `compose.compose_run`)
Internal step dt = 1 h to f048, 3 h to f192, 6 h to f264 [I; hourly `snowlvl`/`snowlr` exist to f048 and 3-hourly to f192,
V coverage §2]. All internal units SI (mm, m, degC, m/s); inches only at output.

1. **QPF on E.** `Q_nbm` = NBM liquid precipitation over dt (mm), warped bilinear from the NBM LCC grid to E. Sources: `qpf01`
   summed to dt (to f100), then `qpf06` split evenly over its 6 h. Units: NBM COGs are in **inches** (x 25.4) [I strong:
   extent mean 0.017 vs GFS 0.483 kg m-2 for the same window, ratio about 1/25, V backend appendix].
2. **Orographic increment on E** (mode `lt_additive`, the default candidate only because it runs first; section 1.3):
   `inc = alpha * steady * wet * LE * F_fr * dP * dt` (capped per window, below), then `Q = max(0, Q_nbm + inc)`
   - `dP` (mm/h) = LT precipitation response to the terrain residual `h_E - G(h_E, heff)` (`G` = Gaussian low-pass with FWHM
     `heff`), solved per 512 x 512 window of E (stride 384, cosine blend; a 256 x 256 / stride 192 variant is backtest family
     L+win), forced by the window-mean GFS wind, T and RH at the steering level. Because LT is linear before its clip, `LT(h) - LT(G h) = LT(h - G h)`: one FFT solve per window [V science §3,
     backend §2.1].
   - `wet` = 1 where `Q_nbm/dt > 0.05 mm/h` and steering-level RH >= 85%, else 0 [I thresholds; LT assumes saturated,
     precipitating flow, science §3]. LT never creates precipitation in a dry NBM step.
   - `LE` = 0 inside the open-water convection mask (1.4), else 1.
   - `F_fr` = Froude handling per range, Fr as defined in 1.2a (`off`: 1; `scale`: min(1, Fr / Fr_c); `gate`: 0 if
     Fr < Fr_c / 2), `Fr_c` = `froude_crit`, 1.0 start, swept 0.75 / 1.0 / 1.25 [V Muccilli: Fr about 1 critical, < 0.5 reaches
     the Champlain Valley, refs/muccilli_froude.txt:18-30; from 25 NW-flow cases in the Greens only, :21, so Greens-specific].
   - `steady` = flow-steadiness taper. `st = |mean wind vector| / mean wind speed` over the window at the steering level;
     `steady = clip((st - 0.5) / 0.2, 0, 1)` (1 at st >= 0.7, 0 at st <= 0.5) [G thresholds; I: LT assumes uniform flow, and a low
     centre inside a 450-525 km window can shrink or turn the mean wind]. `st` per window goes to `diag`; "taper off" is reported
     as a sensitivity.
   - **Cap on the increment only.** `P95_w` = 95th percentile of wet `Q_nbm` in window w. A window with fewer than 100 wet E pixels
     gets no increment (P95 undefined there). Per window, `inc_w = min(inc_w, max(0, kcap * P95_w - Q_nbm))`; the capped window
     increments are then cosine-blended. A convex blend of capped increments keeps `Q <= max(Q_nbm, kcap * P95)`, and NBM's own
     value is never cut (a non-wet pixel has inc = 0 and keeps exactly `Q_nbm`). `kcap` = 3 [G] guards LT runaway in warm, fast,
     saturated flow.
   - LT is solved only at forcing times (3-hourly to f192, 6-hourly after); `dP` is linearly interpolated in time to each
     internal step [I: the forcing does not change faster than that, and it cuts cost 3x for production and backtest alike].
3. **Fill outside NBM** (section 2): `Q = w * Q + (1 - w) * Q_fill`, `w = smoothstep(0, 75 km, distance inside the NBM edge)`,
   applied per step on increments, never on totals [I, coverage §8 A3].
4. **Node QPF**: area mean of Q from E onto each N cell (reconstruction error 1-2% at 1.75 km [V backend §2.1, frontend §3.1]).
5. **Snow at each node level** k = 0..8, height `z_k = zlo + (zhi - zlo) * k / 8` (zlo/zhi as quantised in the geometry texture,
   CONTRACTS C3):
   `dS_k = Q_N * [ Psnow(z_k) * SLR(z_k) + Psleet * 2 ] / 25.4`  (inches)
   with `Psnow`, `SLR` from 1.5 and `Psleet` = NBM conditional P(sleet) at the cell. This mirrors NBM's own 1-h snow
   ("Multiplies 1-hour QPF by the SLR and the conditional probability of snow"; "Sleet ... fixed 2:1 ratio")
   [V Blend_Winter_v5.0:646-650]; NBM's four ptype probabilities are normalised to sum to at most 100% [V :720-723].
6. **Cumulative** snow since the run origin = cumsum of dS over internal steps, sampled at output hours (CONTRACTS C2).
   Invariant: non-decreasing per node and level.
7. **Snow level** per node (instantaneous, m) and **lift** S_lt on E with flags, at output hours.

The other modes are the backtest's alternatives, implemented in the same function: `nbm_raw` (NBM `snowamt`, all 9 levels equal),
`proto` (the prototype heuristic, protocol §4 b), `lapse` (`Q_nbm * (1 + beta * max(dz, 0))`, protocol f1), `phys0`
(steps 1, 3-7 with alpha = 0: phase and SLR at height but no LT), `lt_redistribute` (additive, then rescaled so each `heff` block
keeps NBM's mean), `clim` (climatology ratio, 1.3b), and `lt_ratio`, which replaces protocol §4 c's unguarded formula:
`Q = Q_nbm * R`, `R = max(P_bg + P_LT(h), 0) / max(P_bg + P_LT(G h), 0.25 * P_bg)`, with `P_bg = Q_nbm / dt` and `P_LT` the
unclipped LT orographic term; `R = 1` where `P_bg < 0.05 mm/h` or `P_bg + P_LT(G h) < 0.25 * P_bg`; then `R` is clipped to
[`r_min` 0.5, `r_max` 2]. The guard matters: with the reference's 1e-3 mm/h denominator floor (`lt_reference.py:164`), R jumps to
the upper clip in the lee wherever the fine-terrain term is slightly positive, doubling NBM precipitation where full-resolution LT
says it is dry. Ratio mode needs `LT(h)` and `LT(G h)` separately (two solves per window).

### 1.2 Parameters: starting values and what the backtest sweeps
| parameter | start | backtest values | source |
|---|---|---|---|
| alpha | 0.5 | 0, 0.25, 0.5, 1 (free post-multiplier: one LT solve serves all) | double-count evidence §1.3 [V/I] |
| tau_c = tau_f | 1000 s | 600, 1000, 1600 | 0-1000 s [V Barstad & Smith 2005 abstract]; 1600 s best on a 2.5 km low-mountain grid [V Kunz 2011 abstract]; dominant knob: Mt Washington ratio 8.1x (500 s) to 2.1x (2000 s) [V lt_demo] |
| heff (FWHM) | 15 km to f036, 50 km after | one scale factor s in {2/3, 1, 2} on both (10/33, 15/50, 30/100 km) | [I] NBM structure is HRRR/NAMNest-weighted early, 0.2-0.25 deg ensembles later [V Blend_Winter weights]; spectral check §1.3 |
| steering level | 850 hPa | 850, 700, mean(850, 700) | Muccilli used the crest-level cross-ridge wind (~4000 ft) [V muccilli_froude.txt:563-575]; 850 hPa is the nearest standard level [K] |
| Nm | 0.005 s-1 | 0.005, diagnosed from the 850-700 layer | summit ratio 4.40/4.87/4.30/2.99 for Nm 0/0.003/0.005/0.01 [V lt_demo] |
| Cw, Hw | derived from window T and lapse rate | not swept | Cw 2.67 g m-3, Hw 1964 m at 263 K, 850 hPa [V lt_demo] |
| Froude | off, Fr_c 1.0 | handling {off, scale, gate} x Fr_c {0.75, 1.0, 1.25} | [V Muccilli form, Greens only]; definition 1.2a |
| mode | lt_additive | + lt_ratio, lt_redistribute, clim | decided only by the backtest; no evidence yet favours one form (1.3) |
| window | 512, stride 384 | 512; 256, stride 192 | [I] LT's uniform-flow assumption |
| steadiness taper | on (0.5..0.7) | on; off as sensitivity | [G] |
| clim exponent gamma | 1 | 0.5, 0.75, 1 | 1.3b |
| phase ramp | SL-200 .. SL+100 m (W 300, offset -50) | W 150, 300, 450 | prototype [V proto]; finite melting layer [K] |
| Kuchera height delta | off | off, on | [V VLab Kuchera formula; Alcott & Steenburgh 2010 abstract] |
| open-water mask dT threshold | 13 degC | 13 (10 and 16 as sensitivity only) | [K, unverified] |
| open-water mask variant (`owmask`) | shallow (RH700 < 60% at the source) | spec, shallow, lakes (family L+ow) | 1.4; 60% [G] |
| wet RH | 85% | fixed (sensitivity 75/95 reported) | [I] |
| fill source | ecmwf | ecmwf, gfs (+ hrdps if CaSPAr confirms 2025-26, family h1) | protocol f2 [V archived 181/181] |
| uncertainty widen | 1.0 | fitted LOEO | protocol §4 e |

**1.2a Froude number (definition; stored in CONTRACTS C10 and C12 `diag`).** Muccilli's form [V refs/muccilli_froude.txt eq. 1-2
and :563-575]: `Fr = U / (N h)`, U = wind component perpendicular to the Green Mountain spine at summit level (taken at 270 deg), h =
spine height (fixed at 4000 ft), N = Brunt-Vaisala frequency from the potential temperature at the surface and at mountain top (dry
stability). Generalised per range [I]: ranges = connected components of `G(h_E, 20 km FWHM) >= 500 m` with area >= 400 km^2 [G],
written by B1 to `ranges.npz` (label map on E, spine axis from the principal axis of the component's pixels, `h_crest` = 90th
percentile of h in it). At each forcing time: `h = h_crest - h_base`, `h_base` = median terrain height in a 30-60 km ring upwind of the
range along the steering wind; `U` = magnitude of the GFS wind component perpendicular to the spine at crest height (interpolated
between the 13 pressure levels); `N^2 = (g / theta_mean) * (theta_crest - theta_base) / (z_crest - z_base)` from GFS temperatures (base =
lowest above-ground level of 1000/975/950/925 hPa upwind); `N^2 <= 0` gives Fr = inf (unblocked). Never computed from LT's moist `Nm`
or from the window-mean wind: a moist N is roughly half the dry value, which roughly doubles Fr and voids the thresholds [I]. `F_fr`
applies inside each range mask dilated by 40 km and is 1 elsewhere.

Before the backtest has run, production serves `nbm_raw` (section 4.7). `--allow-unscored` (dev only) runs the start values and
writes `"unscored": true` into `index.json`.

### 1.3 Double-counting rule (and the new evidence behind alpha)
**Rule.** NBM is the base. We add only `LT(h - G(h, heff))`, the response to terrain finer than NBM's effective resolution, scaled by
alpha, only where NBM is precipitating in moist air, and clipped at zero. The orographic term is applied to QPF only, before phase
and SLR, so the QPF step and the height step for phase/SLR are each applied once [V science §3]. `snowamt` is never multiplied.

**Additive, ratio, redistribute or climatology ratio: not decided by evidence yet.** An earlier draft cited the Whites window
(additive returned the full-resolution LT summit value, 1.16 -> 2.15 mm/h; ratio 1.44) as the main evidence for additive. That
comparison is circular: its stand-in "NBM" background is itself LT on the smoothed terrain (`lt_reference.py:286`,
`q_bg = lt_precip(h_eff)["P"]`), so additive = LT(h_eff) + [LT(h) - LT(h_eff)] = LT(h) by linearity, and LT(h) was also the reference
truth. It is kept only as the linearity unit test in `test_snow_orographic`. Real NBM fields carry URMA/QMD structure, not LT
structure. The form is decided only by the backtest (family L+mode, and `clim`, 4.3); `lt_additive` is the default candidate only
because it is first in the run order.

**New check 1: what NBM already contains at small scales** (`design_checks/imprint.py`, run 2026-10-02). NBM v4.3 `qpf06` on a
512 x 512 in-grid window (lon -79.74..-61.94, lat 37.84..50.52; 6 storm valid times from E04, E07, E09, E10; leads 12/48/120 h),
compared with the terrain anomaly `t = h - G(h, 30 km)` from despiked Terrarium z7 [V `imprint_out.json`]:

| lead | corr(QPF / its 30 km mean - 1, t) | ridges (t > 150 m) | valleys (t < -150 m) | per 100 m of t |
|---|---|---|---|---|
| f012 | 0.215 | +13.9% | -9.4% | +6.2% |
| f048 | 0.266 | +11.5% | -6.2% | +4.7% |
| f120 | 0.258 | +7.6% | -7.9% | +3.7% |

Reading [I]: NBM already puts a modest, wind-independent ridge enhancement into its QPF at every lead (the URMA-calibrated
climatology that quantile mapping imprints, science §1). LT summit ratios of 2-4x [V lt_demo] are far larger, so the missing
signal is real, but alpha = 1 would re-add part of what NBM has. That is why alpha 0.25 and 0.5 are in the sweep and why the start
value is 0.5.

**New check 1b: the same imprint on NBM v5.0** (`design_checks/imprint_v50.py` -> `imprint_v50_out.json`, run 2026-10-02). For
CONUS, v5.0 "reintroduced supplemental locations" to its quantile mapping: up to 49 per grid point, chosen by similar MSWEP
climatology and terrain [V refs/Blend_Precip_QMD_v5.0.txt:242-253, :265-268], so the point-wise climatology that QMD imprints can
differ from v4.3, the whole backtest winter. Same window (identical grid) and method on the 6 wettest of 94 v5.0 lead-12 valid times
in May-Sep 2026 (05-26, 06-19, 07-19, 07-22, 08-24, 09-14, all 00Z) [V]:

| lead | corr | ridges (t > 150 m) | valleys (t < -150 m) | per 100 m of t |
|---|---|---|---|---|
| f012 | 0.043 | +1.5% | -4.8% | +1.4% |
| f048 | 0.097 | +6.1% | -5.2% | +2.8% |
| f120 | 0.150 | +4.1% | -4.7% | +2.1% |

v4.3 files no longer exist on S3 for those times (0 of 18 read) [V], so this mixes version with season (summer convective rain
against winter storms) [I]. The ridge anomaly differs from v4.3 by more than 3 percentage points at f012 (+13.9 vs +1.5) and f048
(+11.5 vs +6.1). Decision: `method.json` records both imprints and `"v5_imprint_differs": true` (CONTRACTS C10). Before the first
production build that serves an LT method, B5 re-runs `imprint_v50.py` and `spectral.py` on the first 6 cool-season v5.0 stratiform
storms (October-November 2026). If the ridge anomaly is still more than 3 pp from v4.3 at any lead, alpha is adjusted with
`1 - alpha_v50 = (1 - alpha_v43) * I_v50 / I_v43` (I = lead-mean ridge anomaly; this treats `1 - alpha` as the share of the
sub-`heff` signal NBM already carries) [I], clipped to [0, 1], written as `alpha_v50` and noted in `index.json.method.id`; within
3 pp, alpha stays.

**New check 2: does NBM lose fine structure with lead?** (`design_checks/spectral.py`, same window, fixed valid time, leads 12-168 h,
4 valid times) [V `spectral_out.json`]:
- Power in the 15-40 km band relative to the 100-200 km band: 0.0075-0.022 at f012-f036; 0.0035-0.0068 at f120. NBM loses its
  mesoscale structure by a factor of about 2-4 by day 5 [V numbers, I reading]. This supports a larger `heff` at long lead.
- Power in the 5-15 km band stays 2.4e-4 to 7.5e-4 at every lead [V]: a lead-independent small-scale component, consistent with
  the static imprint of check 1 [I].
- A single "effective resolution" could not be read off: the small-scale tail stays above the extension of the 80-400 km power law
  at every lead, so the knee test returned the smallest bin every time [V]. `heff` therefore remains a backtest parameter, anchored at
  15 km (short) and 50 km (long).

**1.3b Climatology-ratio candidate (`clim`).** Lewis, Steenburgh, Alcott & Rutz (2017, Wea. Forecasting 32, 1007-1028,
doi:10.1175/WAF-D-16-0179.1) describe PRISM-based statistical downscaling as "an approach frequently used by operational
forecasters"; on GEFS QPF in the western US it improved biases, ETSs and hit rates, but 47% of downscaled day-1 QPFs for
upper-quartile events were false alarms [V Crossref abstract]. Applied only at the residual scale it has the same double-count
logic as the LT residual: where wet, `Q = Q_nbm * clip((C / G(C, heff))^gamma, r_min, r_max)`, else `Q_nbm`; `C` = cool-season
(Nov-Mar) mean precipitation climatology on E; `heff` as in L; gamma in {0.5, 0.75, 1} is its one free parameter; no LT solve and no
wind forcing (so no window-mean-wind problem). science.md's "No for QPF (double counts NBM/URMA)" was about a full-resolution
regression; the residual ratio removes everything coarser than `heff`, which NBM already carries [I]. Sources: PRISM 1991-2020
normals for the US (terms: data "may be freely reproduced and distributed"; attribution "PRISM Group, Oregon State University,
https://prism.oregonstate.edu, accessed [date]" [V prism.oregonstate.edu/terms]; availability of the 800 m monthly normals not yet
checked) and Daymet V4 (1 km, continental North America including Canada, public domain per ORNL DAAC [V search summary of the
daac.ornl.gov Daymet V4 guides; B5 confirms on the guide page]) for Canada and the fill region, blended over 40 km at the border. B5
builds `C` once (`W/.scratch/snow/clim/`) and scores `clim` in the same bar; if it ties L, parsimony (one parameter) picks it. If it
ships, C14 gains the PRISM and Daymet credit lines.

### 1.4 Lake- and sea-effect rule (open-water convection mask)
- LT is a stable, saturated, steady-flow model; lake-effect bands are convective boundary-layer features fed by surface fluxes
  [I from LT assumptions, science §4]. So **`LE = 0` (no LT, NBM unchanged) inside the mask**.
- Mask (**open-water convection**, not only the Great Lakes), per forcing time [I design; thresholds K/G]: water cells of the GFS
  forcing subgrid (`LAND:surface` = 0) that are ice-free (`ICEC:surface` < 0.5) [V both fields in bt_work/gfs_f048.idx] with
  `T_sfc - T850 >= 13 degC` (T_sfc = GFS `TMP:surface` over those cells [I proxy], backend §10.3), an over-water fetch along the
  850 hPa wind of at least 80 km [G] and RH850 >= 70% [G]. The forcing subgrid reaches -80.5 W (CONTRACTS C11) so eastern Lake Erie
  (Buffalo about -78.9 W [K]) is inside. This covers Lakes Ontario and Erie, the Gulf of St. Lawrence onto western Newfoundland and
  Cape Breton before ice-up, ocean-effect bands off Cape Cod, and Lake Champlain when its long-axis fetch qualifies [K]. Masked area
  = land within 150 km downwind of the shore along the 850 hPa wind, plus 30 km either side. LT, a stable-flow model, is therefore
  never applied to a convective boundary layer, inside or outside NBM.
- **Variants (`SnowConfig.owmask`, CONTRACTS C10; Stage 2 change, 2026-10-02).** B3 and review-2 found that the rule as written fires
  over the open ocean during synoptic winter storms. On B2's E09 L0 bundle (2026-01-24 12z) it has 476-3,254 source cells per forcing
  time to f096 and masks 24-61% of E. At the storm core it masks Mt Washington from 01-26 03Z to 15Z (f039-f051) in SE/E onshore flow
  off the Gulf of Maine (GFS 850 hPa wind at the summit from 95-150 deg [V]), so LT is off at the Presidentials during their heaviest snow. The orchestrator's decision [I]: lake- and
  sea-effect snow is shallow convection under a dry mid-troposphere, while synoptic storms are deep and saturated. Three variants:
  - `spec`: the rule above as written.
  - `shallow` (**default**): the rule above AND RH700 < 60% [G] at the source cell (`orographic.OW_SHALLOW_RH700_PCT`). A cold
    outbreak with a dry 700 hPa layer still masks the lee of the lakes and the ocean-effect bands.
  - `lakes`: the rule above, with source cells only on the Great Lakes (eastern Erie, Ontario, Georgian Bay) and Lake Champlain
    (`orographic.OW_LAKE_BOXES`, lon/lat boxes checked against GFS `LAND` [V `.scratch/snow/owmask/landmask.py`]). There are no ocean,
    Gulf of St. Lawrence or Cape Cod sources.
  E09 evidence. Storm core = forcing times 01-26 00Z-21Z (f036-f057), where NBM QPF at Mt Washington is 0.76-1.38 mm/h. Masked share
  of the solve grid E, with Mt Washington masked or not [V `W/.scratch/snow/owmask/e09_masks.json`]:

  | variant | E masked, storm core | E land masked, storm core | E masked, f000-f096 | source cells, storm core | Mt Washington masked |
  |---|---|---|---|---|---|
  | spec | 24-49% | 15-20% | 24-61% | 476-2,088 | f039-f051 (5 of 8 core times) |
  | shallow | 1-22% | 0-7% | 1-48% | 6-940 | never |
  | lakes | 0-1.4% | 0-3% | 0-1.4% | 0-7 | never |

  Land = GFS `LAND` (0.25 deg) warped bilinear to E, >= 0.5 [V `e09_land.json`, same folder].

  At the core, 2-46% of the spec candidate cells have RH700 < 60%. Their median RH700 is 64-98%, and 95-98% at f042-f051.
  `shallow` still masks 25-48% of E before and after the storm (f009-f015, f063-f096), when the domain-mean 850 hPa wind blows from
  275-301 deg; 95-100% of that masked area is over water.
  `lt_additive` (START, alpha 0.5) on the same bundle to h72 gives these totals at station elevation, in inches
  [V `e09_compose_*.json`]. Mt Washington (1,912 m): 22.75 with `spec`, 27.50 with `shallow` and `lakes`; NBM `snowamt` alone gives
  17.7 (B3). Gray Knob: 17.25 / 19.14. Pinkham Notch: 22.30 / 25.07. Carter Notch: 22.68 / 26.03. Burlington: 13.98 in all three.
  Share of NBM land nodes flagged 85 (LT off) at h24-h72: `spec` 6-15%, `shallow` 0.1-3%, `lakes` 0-4%. These are not scores; the
  backtest decides (4.5).
  Family L+ow (4.3) scores owmask x alpha. The mask is a post-factor on the cached LT solve, so it needs no extra solve set.
- Flag: in `lt_*` modes, a node where LT is off by place at the forcing time nearest an output hour (open-water mask, or a Froude
  factor of 0) is flagged 85 (NBM), not 170 (CONTRACTS C2).
- No Tug Hill multiplier by default. During OWLeS IOP2b the 24-h liquid total rose from 33.5 mm at a lowland site (145 m) to 62.5 mm
  at an upland site (385 m), and the upland/lowland ratio was smallest in organised long-lake-axis bands and largest in nonbanded
  broad-coverage periods (Campbell et al. 2016, Mon. Wea. Rev., doi:10.1175/MWR-D-15-0412.1) [V Crossref abstract]; URMA calibration
  already carries Tug Hill's climatological excess [I]. The backtest scores E03/E05/E08 (Tug Hill) as one stratum and sea- or
  ocean-effect steps (E13 and any masked Gulf of St. Lawrence or Cape Cod steps) as another; only if NBM is biased low there in
  masked steps is a single factor added, in a later method version.

### 1.5 Phase and snow-ratio rule
**Snow level.** NBM `snowlvl`: height where the wet-bulb first exceeds 0.5 degC searched top-down on 25 hPa levels, includes below-
ground levels, 9-point smoothed, in **feet** [V Blend_Winter snow-level section; feet V PLAN]. Converted x 0.3048 and asserted
(median < 6000 m) on every read. Outside NBM the fill snow level uses the same definition on ECMWF's 6 levels (1000/925/850/700/
600/500 hPa [V work/ec_f24.index]): a coarse-level approximation of NBM's 25 hPa search [V Blend_Winter_v5.0:595-596] (section 2).

**Ramp.** `f(z) = smoothstep(SL + off - W/2, SL + off + W/2, z)`, start W = 300 m, off = -50 m, i.e. exactly the prototype's
`smoothstep(SL - 200, SL + 100, z)` [V protocol §4 b].

**Psnow at a level (delta rule)** [I]: `Psnow(z) = clip(Pcell + f(z) - f(z_cell), 0, 1 - Psleet)`, where `Pcell` = NBM conditional
P(snow) (`prbsnow`/100) and `z_cell` = the NBM-cell height stand-in (area mean of Terrarium z8 over the 2.5 km cell; NBM's own model
terrain is not published [V protocol §4]). At `z = z_cell` this returns NBM's value exactly; above it, snow fraction rises with the
ramp; below it, it falls. Cold-air damming and warm noses stay NBM's, because the shift is relative to NBM's own cell value, which
already includes inversion handling ("Inversion Preservation" [V Blend_Winter_v5.0:47-50]).

**SLR at a level** [I]:
- `SLR(z) = snowlr_cell + kappa * [Ku(Tmax above z) - Ku(Tmax above z_cell)]`, kappa in {0, 1} (backtest switch).
- `Ku` = Kuchera: 12 + (271.16 - Tmax) for Tmax <= 271.16 K, else 12 + 2 (271.16 - Tmax), Tmax = warmest temperature in the column
  above the height [V VLab "NWP Snow Accumulation Products"]. Column temperatures from all 13 GFS levels 1000-500 hPa (1000, 975, 950,
  925, 900, 850, 800, 750, 700, 650, 600, 550, 500 [V bt_work/gfs_f048.idx]), interpolated in height, so 750-800 hPa warm noses are
  resolved.
- Fallback where `snowlr_cell == 0` (NBM sees no snow at its own height, e.g. a summit above it [V backend §4.1]) and `Psnow(z) > 0`:
  `SLR = Ku(Tmax above z)`, clipped to the range of non-zero NBM `snowlr` within 50 km, else to [5, 20] [G].
- Clip SLR to [3, 30] [G].

### 1.6 Uncertainty
- Map paint is the deterministic composite only. Chips and pages carry p10/p50/p90 for two NBM accumulation windows: the first
  full 24 h and 72 h windows after the run origin (`end` = first NBM percentile valid time V with V - span >= origin,
  `start = end - span`; CONTRACTS C6). Labels name the span ("Sat 6 PM to Sun 6 PM"), never "next 24 h" from now.
- Method (protocol candidate e1), in **one owned function** `compose.window_percentiles` (CONTRACTS C12), called by both B4
  (`points.json`) and B5 (scoring): `p_k(z) = Pk_nbm * LTf * rho(z)`, where `Pk_nbm` = NBM `qpf24p10/p50/p90` or `qpf72p*` at the
  point [V exist to f276, coverage §2, protocol §0.3]; `LTf` = `Q / Q_nbm` of the deterministic run summed over the window where
  `Q_nbm >= 0.5 mm`, else 1, clipped to [r_min, kcap]; `rho(z)` = the deterministic run's snow per liquid over the window at that
  level (`dS(z) / Q`, in/mm) where `Q >= 0.5 mm`, else `[Psnow(z) * SLR(z) + 2 * Psleet] / 25.4` at the window's middle internal step
  [I]. So a dry deterministic window with a wet p90 gives a finite value, never 0/0. Then widened about p50 by the fitted factor:
  `p10' = p50 - widen (p50 - p10)`, `p90' = p50 + widen (p90 - p50)`, floored at 0.
- Percentiles are never summed across windows ("summing 6-h percentiles is not a percentile of the sum" [K]).
- Targets: [p10, p90] coverage 80%, PIT histogram, pinball loss (protocol §4 e). NDFD `snow24e10/e90` is scored as a reference if its
  archive check passes (protocol §7 step 1).

### 1.7 Orographic-lift field
- **Definition**: `S_lt = IFFT( Cw * i * sigma * h^ / (1 - i * m * Hw) )`, the column condensation rate (mm/h of liquid) from
  terrain-forced ascent of saturated air: the LT source term before the cloud and fallout delays [I from the LT transfer function,
  science §6]. Same window FFT as the precipitation solve, on the **full** terrain `h_E` (not the residual: lift is a physical
  diagnosis, not an increment), so it costs one extra multiply-and-inverse per window [I].
- Shown only where steering-level RH >= 85%; dry upslope is written as "no lift" [I]. Code 0 ("not estimated") inside the open-water
  convection mask and inside a range mask whose Froude number (1.2a) is below `Fr_c / 2` (blocked flow) [I].
- Wording (from science §6, frontend §4.2): "Orographic lift: where today's winds force moist air up the mountains (diagnosed by
  ne-surf from NOAA GFS winds and humidity). It shows where mountains squeeze extra snow out of passing storms, not a snowfall
  amount." / "Lift is where clouds are made; the snow lands downwind." (HRRR is removed from the wording: v1 forcing is GFS only.)
- **Ship gate** (backtest section 4.6): the advected windward-vs-lee check must pass, otherwise the switch is hidden.

---

## 2. Data stack per region of the map (-78..-55 W, 35..50 N)

Coverage facts: NBM CONUS covers 63.0% of the extent and 94.4% of land >= 300 m; its east edge runs -65.78 W at 35 N, -63.10 at 44 N,
-62.42 at 46 N, -61.32 at 49 N, -60.92 at 50 N [V coverage §1]. GFS and ECMWF are global; CaLDAS covers all land in the extent [V
coverage §5]; masked SNODAS stops at the US border [V].

| Region | Snowfall base | Orographic increment | Forcing (LT, lift, Kuchera) | Phase / SLR | On the ground now | Past snowfall (pages) | Paint flag |
|---|---|---|---|---|---|---|---|
| **US ranges inside NBM**: Adirondacks, Tug Hill, Catskills, Poconos / N + central PA, Berkshires, Greens, Whites, W Maine | NBM v5.0 QPF | LT on `h - G(h, heff)`; off in the open-water convection mask (Tug Hill, the E Lake Ontario shore and eastern Lake Erie when active) | GFS 0.25 | NBM `snowlvl`, `prbsnow`, `prbsleet`, `snowlr` + section 1.5 | SNODAS masked, daily | NOHRSC `sfav2` 24 h [V archived, protocol §2] | 85 (NBM) or 170 (NBM + LT) |
| **Canada inside NBM**: Quebec Appalachians (Sutton, Megantic), Laurentians, Charlevoix, Cote-Nord to 50 N, Gaspe / Chic-Chocs, Anticosti, New Brunswick, PEI, mainland Nova Scotia west of about -62.4 | NBM v5.0 QPF | same | GFS 0.25 | same | CaLDAS 2.5 km, newest 3-hourly analysis; 40 km blend across the border | none: `sfav2` is masked over Canada [V protocol §2]; page says "observed snowfall not available" | 85 / 170 |
| **Outside NBM**: Cape Breton Highlands, Cape Breton Island, mainland NS east of the edge, western Newfoundland (Long Range, Lewis Hills, Gros Morne) | ECMWF IFS 0.25 `tp` (00/12z runs, to 360 h [V coverage §3 listing], reused by 06/18z builds); GFS `APCP` if ECMWF is missing or if the backtest picks GFS; HRDPS only if CaSPAr confirms 2025-26 and family h1 wins | LT on `h - G(h, heff_fill)` (off in the open-water mask: Gulf of St. Lawrence onto western Newfoundland and Cape Breton before ice-up), `heff_fill` 60 km start (sweep 60/100; + 30 km once a free 9 km IFS feed exists) [I: IFS native about 9 km, effective resolution several grid lengths, K; the free open-data subset is 0.25 deg] | GFS 0.25 | snow level from the fill model's own T/RH profile on ECMWF's 6 levels (1000/925/850/700/600/500 hPa [V work/ec_f24.index]): a coarse-level approximation of NBM's 25 hPa top-down wet-bulb 0.5 degC search [V Blend_Winter_v5.0:595-596]; `Psnow = f(z)`; no sleet term; SLR = Kuchera from the fill column, clipped [5, 20] [I] | CaLDAS | none | 255 (lower confidence) |
| Open Atlantic SE corner | none (ocean) | none | none | none | none | none | 0 |

Rules that apply everywhere:
- **Feathering** at the NBM edge: `w = smoothstep(0, 75 km, d)`, d = distance inside NBM, on increments only. Diagnostic: the median
  fill/NBM QPF ratio in the 75 km band per run (written to `status.json`; integrity test bound 0.5-2) [I, coverage §8 A3].
- **Fill horizon and tail**: B2 asserts that the fill's last step reaches the NBM run end (ECMWF 00/12z runs reach 360 h [V coverage
  §3], so a reused run covers NBM f264 of an 18z cycle, run +282 h). If files are missing, GFS `APCP` takes over for the remaining
  steps with a 12 h linear time feather, recorded as `index.json.inputs.fill.tail_from` (CONTRACTS C4).
- **HRDPS / RDPS / GDPS are not used for display in v1.** They are not on the MSC Datamart for 2025-26 (about one month kept [V
  coverage §4]). **CaSPAr**, the Canadian Surface Prediction Archive (caspar-data.ca; Mai et al. 2020, BAMS 101, E341-E356,
  doi:10.1175/BAMS-D-19-0143.1), archives ECCC operational forecasts and analyses, online since June 2017, 2.5-50 km [V Crossref
  abstract]; HRDPS, CaLDAS and CaPA-fine (2.5 km) are among them [V search snippet of the paper; the product list itself not read].
  It is free but needs a user account (Globus for bulk, per the review) [not verified here]; caspar-data.ca did not answer from this
  machine. Claude cannot create accounts, so **Reed registers** and confirms that HRDPS (APCP, 4 runs a day, 1-48 h), CaLDAS and
  CaPA-HRDPA (6-h analysis) exist for 2025-11-01..2026-03-31. If they do, B5 adds: (1) family `h1` = HRDPS APCP + residual LT at
  `heff` about 10 km, scored against ECMWF `tp` and GFS `APCP` at the 109 outside-NBM station-events and in the feather band (the
  fill gate of 4.6 becomes a 3-way choice); (2) HRDPA as extra gridded precipitation truth for Canada (regional bias check and
  spatial tie-breaker, like `sfav2` in the US); (3) a CaLDAS ground layer for the replays. Until then the status is "not on Datamart;
  CaSPAr unchecked". B2 still starts an **archive-forward job** for HRDPS (`WEASN-Accum6h`, `APCP-Accum6h`, `HGTSNLVL`, 850/700
  winds, 00z, 0-48 h, about 12-15 MB/day [I]) and CaLDAS daily, so both can be scored next winter whatever CaSPAr holds.
- **HRRR** is a backtest diagnostic forcing only (L0, at most 48 h); it covers 58.6% of the extent and misses Newfoundland, Cape
  Breton, 39% of Cote-Nord and 12% of the Gaspe [V coverage §3].
- **Snowpack choice in Canada** (CaLDAS only vs unmasked SNODAS west of -62.25 + CaLDAS east) is settled by 2 weeks of live comparison
  against ECCC daily snow on the ground (section 7). v1 starts with CaLDAS for all of Canada.
- **Replays of 2025-26** have no Canadian snowpack unless CaSPAr's CaLDAS is confirmed (CaLDAS for last winter is not on Datamart [V
  coverage §5]); `replay.json` says so and the ground layer is US-only there.

### 2.1 Licences and credits (exact strings in CONTRACTS C14)
| Source | Used for | Terms | Credit | Status |
|---|---|---|---|---|
| NOAA/NWS NBM (via NODD on AWS) | base QPF, snow level, P(type), SLR, percentiles | US government data; NODD: "not permissible to state or imply endorsement by or affiliation with NOAA. If you modify NOAA data, you may not state or imply that it is original, unaltered" [V frontend §9, verify/reg_nbm.yaml:24] | "NOAA/NWS National Blend of Models, adjusted by ne-surf for terrain; derived from NOAA data, not an official NOAA product, and NOAA does not endorse ne-surf" | V |
| NOAA GFS 0.25 | forcing; fill fallback | public domain [K] | "NOAA GFS" (already on About [V frontend §9]) | K |
| ECMWF IFS open data | fill QPF and its column | CC BY 4.0 and the ECMWF Terms of Use, "subject to appropriate attribution" [V work/ecmwf_open.html]. Since 1 October 2025 the whole real-time catalogue is CC-BY-4.0 with no data cost; full high-volume delivery "may involve service charges"; the free subset is 25 km, and "later in 2026" it adds the 9 km forecasts [V ecmwf.int news "ECMWF makes its entire Real-time Catalogue open to all"]. v1 uses the free 0.25 deg subset | "ECMWF IFS open data, (c) ECMWF, CC BY 4.0; modified by ne-surf" | licence V; ECMWF's preferred attribution string not verified [I], builder D checks the ECMWF open-data terms page before shipping |
| ECCC CaLDAS (display); HRDPS (archive only); CaSPAr copies (backtest only, if Reed registers) | snow on the ground, Canada | ECCC Data Server End-use Licence v2.1 [V coverage §4]; CaSPAr's own terms are read at registration [unverified] | "Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada." [V eccc/licence.html, the statement products must use] | V |
| SNODAS (NOHRSC, via NSIDC G02158) | snow on the ground, US | NSIDC citation | copied verbatim by builder D from `workers/.scratch/snow-research/verify/g02158.html` [V frontend §9] | V |
| NOHRSC National Snowfall Analysis (`sfav2`) | past 7 days on pages (US) | public domain [K] | "NOAA NOHRSC National Snowfall Analysis" [I wording] | K |
| OpenSkiMap + OpenStreetMap | mountains catalogue | ODbL [V snow-data-sources via backend §4.5] | "(c) OpenStreetMap contributors, OpenSkiMap" + `public/data/mountains-ATTRIBUTION.txt` | V |
| GHCN-Daily, ECCC climate-daily | backtest truth (About accuracy table only) | NOAA public domain [K]; ECCC terms not checked | "Verified against NOAA NCEI GHCN-Daily and ECCC station reports" | ECCC terms to check by B5 before the table is published |
| Open-Meteo (GEM point archive) | backtest control f3 only, never displayed | CC BY 4.0 [V coverage §8] | none unless shown | V |
| PRISM normals (US), Daymet V4 (North America) | climatology `C` of the `clim` candidate | PRISM: "may be freely reproduced and distributed", attribution with name, URL and access date [V prism terms page]; Daymet: public domain per ORNL DAAC [V search summary] | only if `clim` ships (C14 item 9) | PRISM V; Daymet to confirm (B5) |

`index.json.credits` lists only the sources a run actually used (CONTRACTS C4).

---

## 3. Backend architecture

`backend-design.md` stays the detailed reference for module internals (§4.1 NBM reads and the unit table, §4.2 idx parser,
§4.3-4.5, §5 cadence, §6 replay). This section is binding; the overrides O1-O10 below replace the matching parts of
backend-design.md.

### 3.1 Package and modules (`W/nesurf/snow/`)
New package, own CLI and loop (`python -m nesurf.snow.run`), own lock (`W/.scratch/snow-refresh.lock`), own published tree
(`public/cache/snow/`). `refresh_forecast.py` and `fetch_hrrr.py` are not modified [V backend §0, §4.2].

| module | role |
|---|---|
| `config.py` | frozen `SnowConfig` (CONTRACTS C10), `presets()` = backtest candidates and sweep, `load_method()` |
| `grid.py` | `EXTENT`, `SOLVE` (E), `NODES` (N), `LEVELS = 9`, index maps, E->N area mean, `windows(512, 384)` + cosine weights |
| `dem.py` | Terrarium z8 (E) and z9 (node geometry) fetch/cache, despike (3x3 median, > 250 m), lake check/fill, `heff()` Gaussian, `nbm_cell_height()`, `ranges.npz` for the Froude number (1.2a) |
| `bundle.py` | `InputBundle`, `StepInputs`, `Forcing`, `StepFields` dataclasses + the lazy per-step store (one uncompressed `.npy` per array, opened with `mmap_mode='r'`; CONTRACTS C11, C12): the only interface between fetchers, science and consumers |
| `nbm.py` | NBM run discovery, windowed COG reads (thread pool), native-window cache, warp to E, unit table + assertions, GRIB2-core fallback |
| `atmos.py` | GFS (NOMADS subregion first, S3 ranges fallback/archives), ECMWF `.index` ranges, idx parser keyed on (VAR, level, fcst), forcing reduction per window |
| `canada.py` | fill QPF (ECMWF/GFS, GFS tail) on E + fill column for phase/SLR; HRDPS + CaLDAS archive-forward job; CaSPAr readers only after Reed confirms access |
| `snowpack.py` | SNODAS masked + CaLDAS, border blend, per-node depth-vs-elevation fit -> 9 levels; `past()` from `sfav2` |
| `orographic.py` | LT port of `snow2/lt_reference.py` (keep its two departures from fastscape [V science §2]; replace its ratio floor, 1.1); `solve(window, forcing, cfg) -> dP, S_lt`; per-range Froude (1.2a); steadiness; open-water convection mask |
| `phase.py` | ramp, `psnow_at()` (delta rule), `slr_at()` (+ Kuchera, fallback), `snow_level_from_profile()` |
| `compose.py` | `compose_run(bundle, statics, cfg, windows=None, out_hours=None) -> Iterator[StepFields]` (section 1.1); `window_percentiles(...)` (1.6, CONTRACTS C12) |
| `encode.py` | PNG encode/decode (geometry, step, lift, ground) and `eval_levels()`, the exact shader mirror (CONTRACTS C3) |
| `sample.py` | `points(source, [(lon, lat, z)], hours, path="float"|"paint")` |
| `mountains.py` | catalogue from OpenSkiMap + Overpass peaks (at most one download per day) -> `public/data/mountains.json` |
| `products.py` | `points.json`, `past/<id>.json`, `recent.json` |
| `publish.py` | stage -> `validate_run` -> atomic rename -> `manifest.json` -> prune to 3; replay writer (never pruned) |
| `run.py` | CLI, watch loop, lock, `status.json`, provenance guard |
| `fixture.py` | writes the golden vectors and the small client fixture (CONTRACTS C13) |
| `backtest.py`, `backtest_score.py` | harness on the production path (section 4) |
| `headline.json`, `method.json` | curated headline ids; frozen winning method (written by the backtest only) |

### 3.2 Overrides of backend-design.md
- **O1 Geometry texture**: one `geometry-<dem_hash>.png`, 1151 x 1001 RGBA8: R = floor(zlo/10 m), G = ceil(zhi/10 m), B = 255 land
  node / 0 ocean-only node, A = 255. Single-byte values (no cross-byte packing), range 0-2550 m (highest ground in the extent about
  1917 m [K] + 25 m pad). The engine computes `z_k` from these **quantised** values so shader and engine agree to the bit.
- **O2 LT cadence**: LT solved at forcing times only (3-hourly to f192, 6-hourly after), `dP` interpolated in time (section 1.1).
- **O3 Phase**: the delta rule of section 1.5 replaces "below the NBM-cell height use `prbsnow`".
- **O4 `points.json`**: one compact file (integers in tenths of an inch; CONTRACTS C6). Budget 3 MB raw; no split.
- **O5 `ground.png`**: same 4-layer, 9-level per-node layout as a step (valley and summit depths differ); aux B = ground source flag.
- **O6 Fill**: `heff_fill` 60 km start; fill column feeds the phase and SLR (section 2).
- **O7 Forcing**: GFS only (all leads); ECMWF only for the fill; HRRR not fetched in production.
- **O8 Percentiles**: the first full NBM 24 h and 72 h accumulation windows after the origin only (section 1.6, CONTRACTS C6).
- **O9 Origin and output hours** (same rule as CONTRACTS C4): origin = first whole UTC hour at or after build start (replays: the
  NBM cycle time). Output hours are cycle-aligned internal step boundaries expressed as hours since origin: hourly to origin + 36 h,
  then 3-hourly (multiples of 3 h from the cycle) to the first internal boundary >= origin + 48 h, then every NBM 6-hourly boundary to
  the run end (about 76 steps); step file `step_HHH.png`, HHH = hours since origin. A test asserts that every output hour is an
  internal step boundary.
- **O11 Streaming compose**: `compose_run` yields one `StepFields` per output hour (CONTRACTS C12) instead of returning whole-run
  arrays (9 levels x 76 steps x 1151 x 1001 float32 would be about 3.2 GB [I computed]); consumers encode and sample step by step.
- **O10 Cadence**: build every 3 h on a newer complete NBM cycle (trigger A) or a newer GFS cycle than the served pairing (trigger B);
  pairing = newest complete GFS at build time, never newer than the NBM cycle [V backend §5.1].
- **O12 Lazy bundle and memory**: one E field is 1841 x 1876 x 4 B = 13.8 MB; 108 internal steps x 6 mandatory arrays = 8.95 GB
  (11.9 GB with `qpf_fill_mm` and `nbm_snowamt_in`) [V arithmetic], so a materialised bundle does not fit beside other processes on
  18 GB. Every per-step array is its own uncompressed `.npy` opened with `mmap_mode='r'` (an `.npz` cannot be memory-mapped);
  `InputBundle.steps` is a sequence of loaders (CONTRACTS C11). Budget: **peak RSS < 2 GB per process**, tested, logged in
  `status.json`. This replaces backend-design.md:435's "about 1 GB", which counted only a per-step working set.
- **O13 Forcing levels**: all 13 GFS levels 1000-500 hPa (adds 975, 950, 900, 800, 750, 650, 550 [V bt_work/gfs_f048.idx]) plus
  `LAND`/`ICEC:surface`; adjacent idx records are merged into one byte range per level block. ECMWF fill column: 1000/925/850/700/
  600/500 hPa [V work/ec_f24.index].

### 3.3 Outputs
```text
public/cache/snow/
  manifest.json                      {"revision","generated_at","nbm_cycle","index"}
  status.json                        state, timings per stage, seam ratio, sizes, errors
  static/geometry-<dem_hash>.png     1151 x 1001 RGBA8 (O1)
  runs/<YYYYMMDDHH-xxxxxxxx>/        keep 3
    index.json  step_HHH.png  lift_HHH.png  ground.png  points.json
  past/<id>.json                     last 7 days per page mountain, rebuilt once per 12Z cycle
  recent.json                        summit snowfall for the same 7 days, page mountains with sfav2 readings (CONTRACTS C7)
  replay/<event_id>/                 same layout + replay.json + obs.json; never pruned, never in the manifest
public/data/mountains.json  public/data/mountains-ATTRIBUTION.txt
```
Sizes [V where marked]: step PNG 0.10 MB on a synthetic storm with ocean and empty levels zeroed [V frontend size_test_storm], budget
0.4 MB [G] -> about 30 MB per run; lift R8 50-200 KB per step [G] -> 4-15 MB; `points.json` <= 3 MB; total about 40-50 MB per run,
about 150 MB for 3 runs [I]. `validate_run` limits: steps <= 40 MB, lifts <= 20 MB, points <= 3 MB, run <= 80 MB.

### 3.4 Runtime budget per build (M3 Pro, 12 cores, 18 GB [V backend appendix])
| stage | estimate |
|---|---|
| NBM windowed COG reads (about 670-780 x 0.2 MB: `snowlvl`, `prbsnow`, `prbsleet`, `snowlr`, `t2m` at 108 internal step ends = 540, `qpf01` to f100 = 100, `qpf06` f100-f264 = about 28, 6 percentile grids, + 108 `snowamt` when `nbm_raw`/diagnostics need it; 16 threads) | 20-50 s [I from 0.46-1.0 s per read V]; B2 logs the real count per build in `status.json` |
| GFS via NOMADS subregion (76 forcing times, 13 levels + surface fields, about 0.3-0.5 MB each [I], 4 parallel) | about 20-40 s [I from 0.69 s per step V at 2 levels] |
| ECMWF fill (00/12z only, cached between builds) | about 5 min twice a day [I from 5.4 s per step V] |
| SNODAS daily / CaLDAS 3-hourly | 30-40 s each [V CaLDAS 35 s] |
| warp to E | about 1.5 min serial [G], pooled |
| LT: about 76 forcing times x 25 windows x 2 inverses (precip residual + lift) x 15 ms | about 1 min serial [V 15 ms solve; I total] |
| node levels, encode steps + lifts + ground | about 30 s [I] |
| **total** | **3-6 min wall** with a 6-process pool; 100-150 MB download per build (+ ECMWF twice a day) [I] |

The first live build records every stage and the peak RSS in `status.json`; pools are added only where a stage is measured slow,
and the pool size is set from measured RSS (budget < 2 GB per process, O12).

### 3.5 Replay mode
`python -m nesurf.snow.run --cycle 2026012412 --version blendv4.3 --replay E09 --lead L0 [--gfs-cycle ...] [--config ...]` (E09's L0
cycle is 2026-01-24T12Z, L24 01-23, L48 01-22 [V events.json]; replay origin = the cycle time) writes
`public/cache/snow/replay/E09/` from archived inputs (NBM COG/GRIB2, GFS S3, ECMWF S3, SNODAS: all 181/181 [V protocol §0.1]),
plus `replay.json` and `obs.json` (station storm totals from `stations.json`). The client opens it with `?snowReplay=E09`. A replay at
fixed cached inputs is deterministic; a test pins `sha256` of its PNGs unless `method.json` or `encode.py` changed.

### 3.6 How it runs
By hand now (`cd W && /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m nesurf.snow.run [--watch]`). A launchd plist template
(`W/.scratch/snow/ops/com.nesurf.claude.snow.plist`) is written but **not installed**: installing it is persistent configuration and
needs Reed's explicit go. Production deploy (GitHub Actions) is out of scope and not authorised.

### 3.7 Tests (`W/tests/`, unittest, no network, fixtures under 200 KB each in `W/tests/fixtures/snow/`)
`test_snow_grid`, `test_snow_dem`, `test_snow_encode`, `test_snow_nbm`, `test_snow_atmos`, `test_snow_canada`, `test_snow_snowpack`,
`test_snow_orographic`, `test_snow_phase`, `test_snow_compose`, `test_snow_publish`, `test_snow_products`, `test_snow_mountains`,
`test_snow_backtest`, `test_snow_integrity` (live-data integrity, skipped when no run exists). What each pins is listed per builder in
section 6.1. Run with `cd W && /Users/vbz/Claude/ne-surf/workers/.venv/bin/python -m unittest discover -s tests` [V STATUS.md:457 via
backend §1].

---

## 4. The backtest (winter 2025-26), on the shipped code path

`backtest-protocol.md` (pre-registered metrics and bar) is adopted verbatim except where this section is more specific.

### 4.1 Events and inputs [V protocol §1-2, events.json]
14 events chosen from station data, each bounded by near-dry days, covering every range, three Tug Hill lake-effect events
(E03, E05, E08), one Canada-only event (E06), one event outside the NBM grid (E13: Gaspe + western Newfoundland), and two
snow-level-sensitive events (E01 early season, E14 spring). Cycles scored per event: L0 (12Z at the window start), L24, L48; longest
hour needed f168. Inputs archived 181/181 for every 12Z cycle of the winter: NBM GRIB2, GFS 0.25, HRRR, ECMWF IFS, NOHRSC `sfav2`,
SNODAS; NBM COGs miss 2 days and 3 files, hitting only E02-L24 and E04-L0, which read the GRIB2 core instead. The whole winter is
**NBM v4.3** (v5.0 went live "On or about Thursday, April 30, 2026" [V refs/scn26-24_Updated_NBM_V5.0_aac.txt:22-24]).

### 4.2 Truth [V protocol §3, stations.json]
- 2,276 core GHCN-Daily stations (>= 90 daily SNOW values): < 300 m 2,042; 300-600 m 222; 600-900 m 8; 900-1200 m 2; >= 1200 m 2.
  9,113 station-events >= 2.5 cm; 135 at >= 600 m; 1,095 Canadian; 109 outside the NBM grid.
- High stations: Mt Washington (USW00014755, 1911.7 m), Gray Knob, Hermit Lake, Carter Notch, Lonesome Lake, Zealand Falls, Pinkham
  Notch and five 600-700 m sites; Mt Mansfield has no 2025-26 SNOW in GHCN-D.
- QC: Mt Washington summit reported separately and excluded from ranking (wind losses: E09 summit 39 cm vs Gray Knob 53, Pinkham 51,
  Carter Notch 38 [V GHCN-D: USW00014755 01-25..01-28 = 193 + 188 + 5 + 5 mm; USC00273535 53.4, USC00276818 50.8, USC00271190 38.1 cm;
  Hermit Lake lacks 01-26/27]). The truth builder keeps the first obs day of midnight-observing first-order stations (44 `USW`
  stations in the core set [V stations.json]); a test pins E09 MWO = 39.1 cm. Buddy rule
  for false zeros; event totals only (obs-time mismatch); qflag blank; trace = 0; every window day present. `sfav2` (US only, not
  independent of the stations) is used only as a spatial tie-breaker.
- Station elevation = GHCN-D/ECCC metadata elevation. Each station is evaluated at its own (lon, lat, elevation) through the node
  levels, clamped to the node's [zlo, zhi]; stations outside the range by more than 50 m are listed (DEM/location mismatch check).

### 4.3 Candidates (families; each family has at most 3 free parameters, chosen inside each training fold)
Inside the L+X families, tau is fixed at L's in-fold winner (so their solve-set counts below hold); freeing tau there would need
about 21 solve sets (4.8).
| family | config | free parameters | LT solve sets |
|---|---|---|---|
| a | `nbm_raw` (reference) | 0 | 0 |
| b | `proto` | 0 | 0 |
| f1 | `lapse` | beta in {2, 5, 10, 20}% per 100 m of dz > 0 | 0 |
| p0 | `phys0` (phase + SLR at height, no LT) | W in {150, 300, 450} m | 0 |
| L | `lt_additive`, heff 15/50 km, steer 850, Nm 0.005, Froude off, W 300, kappa 0 | alpha {0.25, 0.5, 1} x tau {600, 1000, 1600} | 3 |
| L+heff | L + heff scale s in {2/3, 1, 2} applied to (15 km, 50 km) | 2 (alpha, s) | +2 |
| L+steer | L + steer {850, 700, mean} | 2 | +2 |
| L+Nm | L + Nm {0.005, diagnosed} | 2 | +1 |
| L+Fr | L + per-range Froude (1.2a): handling {off, scale, gate} x Fr_c {0.75, 1.0, 1.25} | 3 (alpha, handling, Fr_c) | 0 (post-factor) |
| L+mode | L with mode {additive, ratio (guarded R, r_min 0.5, r_max 2; 1.1), redistribute} | 2 | +2 (ratio: two solves per window) |
| L+win | L with 256 x 256 windows, stride 192 (100 windows) | 1 (alpha) | +1 |
| L+W | L + W {150, 300, 450} | 2 | 0 |
| L+ku | L + kappa {0, 1} | 2 | 0 |
| L+ow | L + open-water mask variant `owmask` {spec, shallow, lakes} (1.4) | 2 (alpha, owmask) | 0 (post-factor) |
| clim | `clim` (1.3b), gamma {0.5, 0.75, 1}, heff = L's | 1 | 0 |
| h1 (only if CaSPAr confirms 2025-26 HRDPS, section 2) | HRDPS APCP + residual LT at heff about 10 km, fill region and feather band | 1 (alpha) | +1 (fill windows only) |
| e1 | uncertainty widening factor on the winner | 1 | 0 |
| f2 | ECMWF IFS `sf` at stations; and the fill choice ECMWF `tp` vs GFS `APCP` (vs HRDPS if h1 exists) outside NBM | 0 | 0 |
| f3 | GEM via Open-Meteo previous runs at Canadian stations (only after its terms and snowfall variable are checked) | 0 | 0 |

Diagnostics only (never adopted): HRRR forcing at L0; an "oracle" forced by GFS f000 analyses (separates method error from forcing
error); NDFD `snow24e10/e90` if step 1 of the run finds them archived.

### 4.4 One code path
For each event x lead x config, the harness (`backtest.py`) calls exactly what production calls:
1. `nbm.fetch`, `atmos.fetch`, `canada.fill_qpf` on the archive cycle (same npz cache as live and replay). GFS pairing = the
   **production pairing** (GFS C-6 for NBM C) for ranking; the same-cycle pairing is reported as a sensitivity.
2. `compose.compose_run(bundle, statics, cfg, windows=windows_covering(stations), out_hours=window hours)`: same windows, blend
   weights, node aggregation and level heights as production.
3. Score two things through `sample.points` at each station: (i) **primary** the float path that produces `points.json` (chips and
   pages); (ii) the paint, from `encode.quantize_step()` uint8 arrays (the exact bytes the PNG writer stores; a test asserts PNG
   round-trip equality). (ii) must stay within 2% MAE of (i), or the code range or level count is changed before adoption.
4. Storm total = S(window end) - S(window start), cm. The e1 percentiles come from `compose.window_percentiles` (the function
   `products.py` calls), and the call-count spy covers it too.
Extra honesty runs: (a) scored both through our pipeline (warp to E, area mean to N, levels) and by direct bilinear from the NBM grid; a
gap above 2% MAE is a regridding loss that must be fixed before any comparison. A `test_snow_backtest` identity check (the harness holds
the same function objects as `run.py`, with a call-count spy) enforces the single path.

### 4.5 Metrics, hold-out, adoption bar [V protocol §5]
- Unit: station-event storm total (cm) per lead. Metrics: MAE, bias (mean error and sum ratio), RMSE, MAE of log1p, CSI at 15 and
  30 cm. Strata: band (< 300, 300-600, >= 600 m) x lead x region x regime (synoptic, lake effect, upslope tail, spring marginal) x dz
  tercile.
- **Primary metric**: band-balanced MAE (mean of the three band MAEs), averaged over L0/L24/L48, on held-out predictions; skill =
  1 - MAE_X / MAE_a.
- **Hold-out**: leave-one-event-out (14 folds; all selection inside the fold, including the family's grid search), a chronological split
  (fit E01-E07, test E08-E14) and leave-Canada-out. Event-block bootstrap, 10,000 resamples.
- **Bar** (all six): (1) lower LOEO band-balanced MAE than (a) at each lead, >= 5% lower on average; (2) for stations >= 300 m the 90%
  bootstrap CI of dMAE lies below 0; (3) no band, and no region with >= 20 station-events, worse than (a) by > 5%; (4) |bias| <= 15% of
  mean obs in each band >= 300 m; (5) the chronological split improves with the same sign; (6) Presidentials check (Gray Knob, Hermit
  Lake, Carter Notch, Harvard Cabin; MWO excluded): not worse on at least 3 of 4.
- **Parsimony**: among passing families, the fewest free parameters wins unless a larger one beats it with a 90% CI excluding 0.
- **Lake effect**: E03/E05/E08 are scored as their own stratum; an LT family may pass overall and still be switched off inside the mask
  (that is the default, section 1.4). A Tug Hill factor is proposed only if (a) is biased low there by > 15% in lake-effect steps.
- **Pre-registration**: sha256 of `backtest-protocol.md` and of this section are written to the run log before the first scoring run;
  metrics and bars do not change afterwards.

### 4.6 Separate gates
- **Lift layer check** (decides whether the lift switch is shown) [I test design]. Snow lands downwind of where it condenses: in
  lt_demo, Pinkham Notch sits in the lee with S_lt -7.94 mm/h yet gets 3.03 x P_inf [V lt_demo_output.txt]. So stations are grouped
  by the **advected** lift `S_up(x) = S_lt(x - U (tau_c + tau_f))` (U = daily-mean steering wind; the lift where the snow reaching x
  was made), not by local S_lt. Windward group S_up > +0.2 mm/h, lee group S_up < -0.2 mm/h; for each region-day with >= 3 stations
  in each group, d = median(windward) - median(lee) of log((obs + 0.5) / (NBM + 0.5)). Pass if d > 0 on >= 60% of region-days and
  the event-block bootstrap (10,000 resamples, as in 4.5; region-days within one event are correlated) gives a 90% CI of mean d with
  lower bound > 0. The same test grouped by the sign of the LT increment dP is reported as a cross-check.
- **Fill source**: ECMWF `tp` vs GFS `APCP` (vs HRDPS family h1 if CaSPAr confirms it) at the 109 station-events outside NBM plus
  those in the 75 km feather band. ECMWF stays the default unless another source is better with a 90% CI excluding 0. These areas are flagged lower confidence whatever the result.
- **Uncertainty**: e1 widening factor fitted LOEO; report [p10, p90] coverage (target 80%), PIT and pinball loss per lead.
- **Snowpack (live, not 2025-26)**: CaLDAS vs unmasked SNODAS in Canada over 2 weeks of live data against ECCC daily snow on the ground
  (section 7).

### 4.7 What production serves
- `method.json` holds the winning config, its `config_sha256`, the skill table and the report sha256. `run.py` refuses a `method.json`
  whose hash is not in a results file (`--allow-unscored` overrides it for development only and is written into `index.json`).
- If no family passes: `{"mode": "nbm_raw"}`. The map still draws the snow level line, and the pages say totals are NBM cell values.
- The About page "Accuracy" paragraph shows the backtest table (MAE by band and lead; Canada separately) from `scores.json`.
- v4.3-fitted method on v5.0: `method.json` carries the v4.3 and v5.0 imprint checks and `v5_imprint_differs` (1.3 check 1b); the
  cool-season v5.0 re-check and the alpha rule run before the first LT build; the harness re-scores on `--version blendv5.0` once
  2026-27 events exist.

### 4.8 Runtime [V measured parts from protocol §6, backend §2.1; totals I]
- First run: fetch and cache 45-75 min before the level change (NBM COGs about 5,500 reads, ECMWF, `sfav2`, DEM); GFS now reads 13
  levels + surface fields as merged per-level ranges, so the pilot re-measures GFS fetch time before the full cache [I].
- LT: one solve set = 42 event-cycles x about 25 forcing times x 25 windows x 15 ms = about 6.6 CPU-min. Solve-set equivalents: L 3,
  L+heff 2, L+steer 2, L+Nm 1, ratio 2, L+win 1, h1 1 (if any) = 11-12, about 75-80 CPU-min. Process count = floor(12 GB / measured
  peak RSS), at most 10; with the < 2 GB lazy bundle that is 6 processes, about **13-15 min wall** [I]. Freeing tau inside the L+X
  families would raise this to about 21 sets, about 140 CPU-min. Phase/SLR/quantise/sample per config: under 1 min each, about 35
  configs.
- Total first run about 60-90 min; any re-score from cache under 2 min. Cache 1-3 GB in `W/.scratch/snow-backtest/`.
- Run order: (1) NDFD archive check; (2) pilot E09 (all families at L0) and check timings; (3) full cache; (4) all families; (5) QC,
  scoring, hold-outs, bar; (6) gates of 4.6; (7) write `scores.json`, `report.md`, `method.json`.

---

## 5. Frontend architecture

`frontend-design.md` stays the detailed reference (its file:line refs were re-checked on 2026-10-02). This section is binding; the
overrides F1-F9 replace the matching parts of frontend-design.md.

### 5.1 Snow mode and panning [V frontend §1]
- Rail button "Snow" after Radar (`aria-pressed`, label "Show snow forecast", six-armed flake icon). **Snow and Radar are mutually
  exclusive in v1** (one bottom bar and one legend on a phone [I]); `?snow=1` opens snow mode.
- ON: `dragPan.enable()`, `keyboard.enable()` + `keyboard.disableRotation()` (exists [V node_modules/maplibre-gl/dist/maplibre-gl.d.ts:12255]), `setMinZoom(0)`
  so `maxBounds [[-78,35],[-55,50]]` becomes the zoom-out floor; the camera stays where it is.
- OFF: disable both, re-fit the New England overview (the agreed surf product: fixed overview, zoom only, no panning).
- Guards so the three snap-back paths do not undo pans: `zoomend` and `resized` skip `fitRegion()` in snow mode; the "New England"
  button stays the deliberate way home; `dragend` sets the view to "custom".
- Tilted + snow: the tilt floor maths runs on every `moveend` (MapLibre ignores pitch in `maxBounds`), and the far edge is kept at or
  south of 50 N.
- Swell, buoy, cam and spot layers are hidden in snow mode; seabed, isobaths, land, borders, towns and lake names stay. The swell
  animation loop idles unless flakes are visible.

### 5.2 The look: k-3d-midnight-ramp port [V frontend §2]
- Ported 1:1 from `proto/index.html:87-92` and `proto/snow_glsl.js`: stepped cmocean `ice` ramp on dark land (`dense` on light),
  `rampAlpha` 0.85, relief factor `mix(1, 0.62 + 0.55 * lam, 0.85)`, light band lines; breaks 0.1, 1, 2, 4, 6, 9, 12, 18+ in (18+ is
  the top colour as in the prototype; chips carry the number). Inserted in `FS_FILTER` after the cel/smooth shading and before the
  contours; lakes still paint over snow.
- "White" look (prototype snow cover) is a switch in the snow card; while it is on, the palette's near-white top elevation band is
  replaced by the band below it so high ground never reads as snow.
- Derivative trap: gate only on uniforms (`snow.on`, `snow.look`), never on texture values; multiply by `hasData`.
- **F1 Per-node levels** (backend evidence, section 0 #12): the shader evaluates the exact formula of CONTRACTS C3: for each of the 4
  surrounding nodes, `texelFetch` its zlo/zhi from `snowGeom`, find its bracketing levels, decode both codes to inches, interpolate in
  height; then blend the 4 node values bilinearly, then blend steps A and B by `mixT`. Uniforms `z0/dz/nLevels` are removed; sampler
  `snowGeom` is added (5 snow samplers + 5 existing = 10 of WebGL2's minimum 16 [K]).
- **F2 Cost control**: 20-28 `texelFetch` per pixel with both steps (per node 1 geometry fetch, and per step 1 flag fetch + 1-2 level
  fetches, since levels k and k+1 sit in different layers when k mod 3 = 2), plus 2-4 filtered taps for aux R/G. F-A reuses each
  node's geometry fetch across steps and skips step B when `mixT` is 0 or 1. If the real-GPU pass misses the budget during Play, Play
  samples step B only (`mixT` forced to 1 while playing; the blend returns at rest). This keeps the paint bit-equal to the formula at
  every displayed step.
- **F10 Redraw path**: deck 9.4 `TileLayer.updateState` sets `tile.layers = null` for every tile on any prop change that is not a data
  change, so `renderSubLayers` re-runs for all 80-140 terrain tiles [V node_modules/@deck.gl/geo-layers/dist/tile-layer/tile-layer.js:
  61-85]. So `snowKey`, the snow uniforms and the step textures are **never TileLayer props**. The `snowGpu` singleton owns three
  fixed ring textures (stable identities); A and B are slot indices. The terrain sublayer's `draw()` reads uniforms and bindings from
  `snowGpu` (as it already reads the terrain uniforms through `model.terrainKey`, StylizedTerrainLayer.ts:368-378 [V]), and each Play
  frame or upload calls `map.triggerRepaint()`. TileLayer props change only when snow mode turns on or off or the palette changes,
  which regenerates every tile sublayer once.

### 5.3 Textures and data client (CONTRACTS C2-C5)
- One whole-extent texture per step: `rgba8unorm` 2d-array, 1151 x 1001 x 4 layers (18.4 MB), uploaded one layer per animation frame.
  luma 9.4.2's `copyExternalImage` throws on `sourceX`/`sourceY` and sets no `UNPACK_SKIP_ROWS` (only `flipY`) [V node_modules/
  @luma.gl/webgl/dist/adapter/resources/webgl-texture.js:146-175], so one 1151 x 4004 bitmap can fill only all 4 layers at once. The
  Worker therefore crops each step PNG into **4 per-layer ImageBitmaps** (`createImageBitmap(blob, 0, L*1001, 1151, 1001,
  {premultiplyAlpha: "none", colorSpaceConversion: "none"})`); the uploader copies one per frame with `z: L, depth: 1` (luma's layer
  prop is `depth` [V @luma.gl/core/dist/adapter/resources/texture.d.ts:22]) and calls `bitmap.close()` right after. Ring of 3 (A, B,
  prefetch) = 55 MB; geometry 4.6 MB once per `dem_hash`; lift 3.45 MB (r8) or 13.8 MB (rgba8 fallback, **F3**: r8 upload from an
  ImageBitmap is the one remaining runtime check; NEAREST sampling for lift so code 0 never blends); ground uses the step layout
  (**F4**, 18.4 MB), allocated only while "On the ground" is shown. Snow mode refuses to start if `maxTextureDimension2D < 2048`.
- iPhone gate: snow assets peak at about 120-140 MB (ring 55.3 + ground 18.4 + geometry 4.6 + lift 3.45 + up to 2-3 steps of decoded
  bitmaps, 18.4 MB each, before `close()`), on top of the ~128 MB terrain tile cache [I arithmetic; frontend-design.md:290-291 counted
  55 MB and ground at 4.6 MB]. Three Plays + a pan to Newfoundland + tilt without `webglcontextlost` on Reed's iPhone Safari; otherwise a
  2-texture ring with a short hold at each step boundary, and ground takes the ring's prefetch slot instead of its own texture.
- `lib/useSnowField.ts`: reads `/cache/snow/manifest.json` -> run `index.json` (or `/cache/snow/replay/<id>/index.json` with
  `?snowReplay=<id>`), validates `version` and grid sizes, keeps object identity stable across polls, LRU of compressed blobs.

### 5.4 Play / scrub, snow line, lift overlay
- `SnowBar.tsx` (modelled on `RadarBar.tsx`): play/pause, time "Sat 7 AM" + "new snow from 10 AM", continuous range input (hours since
  origin), 8-swatch ramp key, a card with: Show (New snow | On the ground, Estimated), Look (Inches | White), Snow level (on), Orographic
  lift (off; hidden if the gate failed), Mountains, About this layer. Empty state: "No snow forecast through <date>".
- Clock: the time state lives in `app/page.tsx` (`hoverIso -> mapTime` [V app/page.tsx:127-128]); MarineMap receives `forecastTime`,
  which is snapped to WW3 steps and may end before the 11-day snow run, and `onPickTime` exists only on ForecastDrawer/SwellTimeline
  [V ForecastDrawer.tsx:21]. So MarineMap owns `snowT`: it starts at `forecastTime` when that lies inside the snow run, else at the snow
  origin; SnowBar scrubs it over the whole run; MarineMap calls the new prop `onSnowPickTime(t)` (CONTRACTS C12) only for times inside
  the hourly graph's range, so the surf graph follows when it can. Play advances 12 forecast hours per second and waits for uploads;
  no autoplay.
- Snow-level line: decoded aux R (20 m units) blended A->B, drawn only where the aux rate > 0.02-0.1 mm/h, ice-white over a 1 px dark
  casing; legend "Snow level: rain below this height, snow above (shown where precipitation is falling)."
- Lift overlay: nearest step (instantaneous), world-anchored hatch: amber = rising (windward), grey-violet = sinking (lee), flat grey wash
  = not estimated; wording from section 1.7.

### 5.5 Chips, Mountains list, pages, flakes, credits
- **Chips**: `TextLayer` + `CollisionFilterExtension` in their own group `snow-chips`; candidates = curated headline set at every zoom +
  catalogue entries from their `minZoom`; priority `min(1000, round(10 x inches))`, zero chips -100 (bigger totals win); background =
  the ramp colour of the total; number only below z9, "Name 14 in" from z9; position `[lon, lat, summit_m + 30]` with the water z-scale in
  3D; tap -> mountain page. **F5**: values from `points.json` (float path, summit level) blended in time exactly like the paint.
- **Mountains list**: sheet grouped by region (White Mtns, Greens, Adirondacks, Tug Hill, Catskills, Poconos/central PA, Berkshires,
  W Maine, Quebec Appalachians, Laurentians, Gaspe/Chic-Chocs, New Brunswick, Nova Scotia, Cape Breton, western Newfoundland); row =
  name, summit ft, total by the selected time; tap = `flyToMountain` (fitBounds +-0.08 x 0.06 deg, maxZoom 11, keeps pitch, duration 0
  under reduced motion).
- **Pages** `app/mountains/[id]` (copy of the `app/spots/[id]` pattern: `dynamicParams = false`, `generateStaticParams`, awaited params;
  Next 16 docs in `node_modules/next/dist/docs/` read first). **F6**: static pages for catalogue entries with `page: true` (operating ski
  areas + curated peaks, expected <= 650 [I]); other peaks show the chip tooltip and link to the nearest page. Header: summit/mid/base (ft
  and m), "Estimated snow on the ground" with an Estimated badge. Chart: past 7 days (US: NOHRSC analysis, hatched; Canada: "observed
  snowfall not available"), now rule, next days (forecast) as summit/mid/base bars, cumulative line, snow-level band, 24 h / 72 h window
  ranges (p10-p90, labelled by their span). Times in the mountain's `tz`. Footer: "derived from NOAA NBM, adjusted by ne-surf for terrain; not an official NOAA
  product". Lower-confidence banner where the source flag is 255.
- **Flakes**: `SnowFlakesLayer.ts`, 30,000 stateless point sprites in a camera-attached volume, kept where the decoded aux G rate
  > 0.1 mm/h and the snow fraction `smoothstep(SL - 200, SL + 100, zmid)` > 0.5 at the flake's ground node (SL = decoded aux R, zmid =
  (zlo + zhi) / 2 from the geometry texture; aux has no snow-fraction channel and no terrain texture is needed; CONTRACTS C3); textures
  come from `snowGpu.getSnowTextures()` (C12); only in 3D, snow mode on, `!prefers-reduced-motion`; 30 fps tick only while visible.
- **Credits**: About "Data" and "All sources" gain a Snow entry with the strings of CONTRACTS C14; map attribution gains "Snow: NOAA NBM,
  SNODAS, ECCC"; the About "Accuracy" paragraph shows the backtest table.
- **F7** Snow uses its own manifest (`/cache/snow/manifest.json`), not the wave run's.
- **F8** Fixture: frontend tests use the backend golden vectors (`W/tests/fixtures/snow/golden_eval.json`) and the client fixture written by
  `python -m nesurf.snow.fixture` into `public/snow-fixture/` (CONTRACTS C13); no JS fixture generator.
- **F9** Mountains list regions and `tz` come from the catalogue, not from client code.

### 5.6 Performance budget [V bar from STATUS via frontend §10]
0 frames > 50 ms during zoom/pan, tilt, Play, step uploads and entering/leaving snow mode; >= 30 fps during Play; >= 34 fps panning the
laptop overview; layer-update CPU p95 < 4 ms in Play (`?perf`). Judge fps only in a real GPU pane; headless playwright-core
(`App/node_modules/playwright-core`) is for screenshots and console checks only.

---

## 6. Build breakdown

Ground rules for every builder: work only inside `App/` (never `~/Claude/ne-surf`, never launchd, never git commit/push/deploy);
own only the files listed for your task (the tree is not a git repo, so disjoint ownership is the only conflict guard); talk to other
tasks only through CONTRACTS.md; never pip/npm install anything; Python = `/Users/vbz/Claude/ne-surf/workers/.venv/bin/python` run from
`W/`; HTTP User-Agent `ne-surf-research/1.0` (via `common.USER_AGENT`/`NESURF_USER_AGENT`), no personal identifiers; every new
number, URL or field name verified before use and labelled in code comments where it is a guess. Files not listed for anyone
(`W/nesurf/refresh_forecast.py`, `W/nesurf/fetch_hrrr.py`, `W/nesurf/common.py`, `scripts/dev-with-forecast.mjs`, `next.config.ts`,
`package.json`, `vitest.config.mts`) are read-only for everyone. Parallel builders share one non-git tree, so each runs
`npm run typecheck` and accepts only an empty result for the files it owns (`npm run typecheck 2>&1 | grep -F -e <owned paths>`);
the orchestrator runs the whole-project typecheck after each wave.

### 6.1 Stage 2: backend (order: B1 -> B2 || B3 -> B4 || B5)

**B1 Foundation** (first; interfaces frozen at the end of B1)
- Owns: `W/nesurf/snow/{__init__,config,grid,dem,bundle,encode,sample,fixture}.py` (`bundle.py` also defines `StepFields`, C12); `W/pyproject.toml` (one added line
  `rasterio>=1.4` under dependencies; rasterio 1.5 is already in the venv [V backend §1]; do not install); `W/tests/test_snow_{grid,dem,encode}.py`;
  `W/tests/fixtures/snow/dem/`, `W/tests/fixtures/snow/golden_eval.json`; cache `W/.scratch/snow/dem/`.
- Produces: C1 grids; C10 `SnowConfig` + `presets()` + `load_method()`; C11 dataclasses and the lazy step store; C12 `StepFields`;
  C2/C3 codecs and `eval_levels()`; C13 golden vectors; `engine_E.npy`, `geometry_N.npz`, `dem_hash`; `ranges.npz` (1.2a); the
  lake-surface check (Terrarium values at the centres of Lake
  Ontario and Lake Champlain; if below the lake surface, fill lakes to the surface level before LT).
- Tests: lon/lat <-> index round trip < 1e-6 deg; E 1841 x 1876, N 1151 x 1001, every texture side <= 2048; windows cover E, weights sum
  to 1; despike removes a planted 3548 m spike and keeps a 1917 m plateau; zlo <= zhi, zhi includes the 25 m pad; geometry
  quantisation floor/ceil; sqrt-code round-trip bounds; A = 255; row 0 = north; `eval_levels` (paint path) equals a float evaluation
  within one code step at node centres and within the bilinear bound between nodes; clamping above zhi and below zlo; golden vectors
  regenerate bit-identically; a synthetic 108-step store opens lazily (RSS under 300 MB after touching one step [G]).
- Acceptance: all three test files pass; the node `zhi` within 1.75 km of Mt Washington's summit is >= 1904 m (z9 reads 1904 [V]);
  `encode.py` docstring states the shader formula of C3 verbatim.

**B2 Inputs** (after B1; parallel with B3)
- Owns: `W/nesurf/snow/{nbm,atmos,canada,snowpack}.py`; `W/tests/test_snow_{nbm,atmos,canada,snowpack}.py`;
  `W/tests/fixtures/snow/{nbm,idx,ecmwf,caldas,snodas}/`; caches `W/.scratch/snow/cache/`, archive-forward store `W/.scratch/snow/archive/`.
- Consumes C1, C11. Produces `InputBundle` (C11) for live and archived cycles (`blendv4.3`, `blendv5.0`).
- Tests: unit table (snowlvl ft, qpf in, temp degF; the median assertion aborts on unconverted feet; snowlr 0 where no snow) on fixture
  windows cut from `snow2/timing/*.tif`; NBM completeness rules (incomplete cycle detection, last lead present); warp alignment (4 NBM
  grid points from the GRIB2 core vs the COG transform, < 0.01 deg); idx parser keeps the fcst column, selects `42-48 hour acc` not
  `0-2 day acc`, picks one of the WEASD triplicate, raises on a missing triple; ECMWF `.index` parse; NOMADS URL builder; CaLDAS
  rotated-pole -> E index map on a fixture; SNODAS tar member read on a fixture.
- Acceptance: one live cycle and the archived 2026-01-24 12Z cycle (E09 L0) fetched into bundles with timings, read counts and peak
  RSS (< 2 GB) logged; 13 GFS levels + `LAND`/`ICEC`; GFS fallback to S3 works with NOMADS blocked; ECMWF fill for one live 00z run
  with the last-step assertion (GFS tail otherwise); HRDPS + CaLDAS archive-forward job runs once and writes about 12-15 MB.

**B3 Science core** (after B1; parallel with B2; develops on synthetic bundles)
- Owns: `W/nesurf/snow/{orographic,phase,compose}.py`; `W/tests/test_snow_{orographic,phase,compose}.py`.
- Consumes C1, C10, C11, B1's `dem` statics. Produces `Iterator[StepFields]` (C12) from `compose_run()` and
  `window_percentiles()`.
- Tests: LT linearity `LT(a) - LT(b) = LT(a - b)` before the clip; flat terrain -> 0; Gaussian hill gives a windward maximum and lee
  minimum; larger tau lowers the summit ratio; no seam > 1% across window joins; dry step adds nothing; open-water convection mask zeroes the
  increment; alpha = 0 equals NBM QPF; redistribute conserves block means; cumulative monotone; feather weight 1 deep inside NBM and 0
  outside; `nbm_raw` gives 9 equal levels; delta rule returns NBM's P(snow) at `z_cell`; SLR fallback where `snowlr == 0`; snow level from
  a synthetic profile matches the NBM definition. New: the lee of a Gaussian hill never gets ratio R > 1; an all-dry window adds
  nothing and returns no NaN; a single extreme NBM pixel keeps its value (the cap never cuts `Q_nbm`); a window with < 100 wet pixels
  gets no increment; per-range Fr on a synthetic ridge uses the dry N and the cross-ridge wind; the steadiness taper is 0 for a
  closed-low wind field; the open-water mask switches on over a synthetic ice-free lake and off with `ICEC` = 1; `shallow` needs
  RH700 < 60% at the source and `lakes` drops an ocean patch's lee (1.4); nodes inside the mask are flagged 85, not 170;
  `window_percentiles` with a dry deterministic window and a wet p90 is finite and uses LT factor 1.
- Acceptance: port fidelity: on the same z7 input `orographic.solve` matches `snow2/lt_reference.py` within max(1% relative,
  0.01 mm/h absolute) at Mt Washington, Mt Mansfield, Burlington and North Conway (lt_demo: 4.30x, 3.09x, 1.07x, 0.00 mm/h [V]); a whole-extent forcing time (25 windows, residual + lift)
  under 2 s single process; all modes of C10 run on a synthetic bundle.

**B4 Products, publish, CLI** (after B2 and B3; parallel with B5)
- Owns: `W/nesurf/snow/{mountains,products,publish,run}.py`, `W/nesurf/snow/headline.json`, `W/nesurf/snow/mountain_ids.json`; `W/tests/test_snow_{publish,products,mountains,integrity}.py`;
  `public/data/mountains.json`, `public/data/mountains-ATTRIBUTION.txt`; everything under `public/cache/snow/` (local output) and
  `public/snow-fixture/` (written by running B1's `fixture.py`); `W/.scratch/snow/ops/com.nesurf.claude.snow.plist` (template, not
  installed); `docs/snow-engine.md`.
- Consumes C1-C13. Produces C4-C9 files.
- Calls `compose.window_percentiles` for `pct` (never re-derives it).
- Tests: `windows.*.end - start` is exactly 24 h / 72 h and `start >= origin`; every output hour is an internal step boundary;
  `validate_run` rejects a missing step, non-monotone cumulative, wrong dims, A != 255, snow level in feet, missing credits, size
  over budget; manifest written only after validation; prune keeps 3 and never touches `replay/`; every `points.json` value comes from the
  float path and lies within max(0.5 in, 10%) of the paint path at that point; p10 <= p50 <= p90; base <= mid <= summit; ODbL attribution
  present; catalogue clipped to the extent and deduped (ski area vs peak within 2 km); integrity test on the newest run (seam ratio
  0.5-2, snow-level median < 6000 m when any node has snow, lift flag consistency, method hash matches `method.json`).
- Acceptance: one live local build published and validated with sizes and timings in `status.json`; replay E09 written with
  `replay.json` + `obs.json`; catalogue counts per region reported; `docs/snow-engine.md` explains how to run, replay and read status.

**B5 Backtest** (after B2 and B3; parallel with B4)
- Owns: `W/nesurf/snow/{backtest,backtest_score}.py`, `W/nesurf/snow/method.json`; `W/tests/test_snow_backtest.py`;
  `W/.scratch/snow-backtest/**` (inputs copied from `snow2/events.json`, `snow2/stations.json`, `snow2/backtest-protocol.md` with sha256).
- Consumes the production modules (never re-implements them). Produces `scores.json`, `report.md`, `method.json` (C10).
- Tests: identity check (the harness holds the same function objects as `run.py`, call-count spy on `compose_run`, `sample.points` and
  `window_percentiles`); E09 MWO truth = 39.1 cm (first midnight day kept);
  scores come from paint-path bytes as well as the float path; metric maths on a tiny hand-made case; LOEO selection never sees the
  held-out event; PNG round trip equals `quantize_step` arrays.
- Acceptance: pilot E09 with timings and peak RSS; full run per section 4 (incl. `clim`, and `h1` if Reed confirms CaSPAr); the gates
  of 4.6; the cool-season v5.0 imprint/spectral re-check (1.3 check 1b); `method.json` with provenance (or `nbm_raw`); both GFS
  pairings and the pipeline-vs-native gap reported.

### 6.2 Stage 3: frontend (order: F-B contract check -> F-A || F-E -> F-C -> F-D; orchestrator last)
Only the orchestrator runs `next build` or the dev server (port 3002). Builders run `npm run typecheck` (owned-file errors only, see
the ground rules), `npm run lint` on their files and `npm test` (vitest) only. vitest collects only `lib/**/*.test.ts` [V
App/vitest.config.mts], so **every frontend test lives in `lib/__tests__/`** (importing the pure helpers from `components/map/*`),
and each builder's acceptance includes the vitest output listing its test files.

**F-A Terrain shader**
- Owns: `components/map/StylizedTerrainLayer.ts`; new `components/map/snowShader.ts` (GLSL strings + `snowUniforms` module);
  new `components/map/snowGpu.ts` (fixed 3-texture ring, 1x1 placeholders, per-layer-bitmap upload one layer per frame with
  `bitmap.close()`, the C12 `snowGpu` API: `setSnowFrame`, `getSnowTextures`, `subscribeSnow`);
  new `lib/__tests__/snowShader.test.ts`; new `scripts/snow-shader-check.mjs`.
- Consumes C2, C3, C5 (geometry), C12 uniforms/samplers, F-B's `SnowFrame`.
- Tests: the uniform block has one field per line and exactly the names of C12; all five samplers declared and always bound (placeholders);
  `scripts/snow-shader-check.mjs` renders the golden crop (C13) in headless Chromium through the real shader and reads pixels back:
  decoded inches equal the golden values within one code step. It launches Chromium exactly as `scripts/pixel-diff.mjs:12-14` does
  (explicit `executablePath` to the installed `chromium-1234`, because playwright-core expects revision 1243, which is not installed
  [V node_modules/playwright-core/browsers.json, ~/Library/Caches/ms-playwright], plus `--use-gl=angle --use-angle=swiftshader
  --enable-unsafe-swiftshader`) and asserts a WebGL2 context before reading pixels.
- Acceptance: midnight-ramp and White looks visible on the fixture; no "Binding not set" warnings; snow textures never destroyed by tile
  `finalizeState`; the F10 redraw path (no snow TileLayer props) keeps layer-update CPU p95 < 4 ms during Play (`?perf`); r8 upload from
  an ImageBitmap works (else rgba8).

**F-B Snow data client** (first, short: freezes the TS side of the contracts)
- Owns: new `lib/snow.ts`, `lib/useSnowField.ts`, `lib/snowDecode.worker.ts`, `lib/__tests__/snow.test.ts`, and (moved from F-D,
  because F-E and F-C need it first) new `lib/mountains.ts` (C12 `Mountain` type + `loadMountains`) and `lib/__tests__/mountains.test.ts`.
- Consumes C2-C9, C13. Produces the TS types of C12 (`SnowIndex`, `SnowFrame`, `SnowTex`, `SnowPoints`, `useSnowField`, `Mountain`).
- Tests: decoding the golden vectors reproduces the Python paint-path values within 1e-4 in (no TS float path: `points.json` is
  precomputed); the Worker crops 4 per-layer bitmaps per step; index validation rejects wrong version/dims; step pick and `mixT`; chip
  value blend; points parsing (tenths -> inches; `windows` span exactly 24/72 h); catalogue parsing; replay base path.
- Acceptance: hook returns stable object identities across polls; decode happens in the Worker; LRU bound respected.

**F-C Map integration**
- Owns: `components/map/MarineMap.tsx`, `components/map/map.css`; new `components/map/SnowBar.tsx`, `components/map/MountainsSheet.tsx`,
  `components/map/snowMode.ts` (pure helpers: tilt floor, snap-back guards, fly-to bounds), `lib/__tests__/snowMode.test.ts`; and the
  **snow wiring edit in `app/page.tsx`** (the C12 MarineMap props, `?snow=1&m=<id>` parsed with the existing `useSearchParams`, and
  `onSnowPickTime` feeding the page's time state). After F-C's acceptance `app/page.tsx` passes to F-D, which keeps that wiring.
- Consumes F-A (`stylizedTerrain(..., snow?)` and the `snowGpu` API), F-B hook and `lib/mountains.ts`, F-E factories.
- Tests: helper maths (tilt floor keeps the near edge >= 35.15 N and the far edge <= 50 N; guards skip `fitRegion` in snow mode; fly-to
  bounds and padding).
- Acceptance (orchestrator screenshots): pan to Newfoundland and to PA at overview and z8; New England button returns home; tilt + pan;
  Snow/Radar exclusive; swell layers hidden; reduced motion respected.

**F-D Pages and copy**
- Owns: `app/page.tsx` (after F-C's snow wiring edit), `components/screen/OverviewScreen.tsx`, new `app/mountains/[id]/page.tsx`, new
  `components/mountains/**`, new `lib/__tests__/mountainPages.test.ts`, `app/about/page.tsx`.
- Consumes C6-C9, C14 and F-B's `lib/mountains.ts`. Reads `node_modules/next/dist/docs/` before writing the route.
- Tests: `page: true` set drives `generateStaticParams`; local-time day grouping per `tz`; past/forecast join; percentile window labels
  name the span.
- Acceptance: a mountain page renders for a US ski area, a Canadian peak and a western Newfoundland entry (lower-confidence banner);
  credits strings match C14 exactly; ECMWF attribution wording checked against the ECMWF open-data terms page.

**F-E Chips and flakes**
- Owns: new `components/map/snowChips.ts`, `components/map/SnowFlakesLayer.ts`, `lib/__tests__/snowChips.test.ts`.
- Consumes C6, C8 (via F-B's `lib/mountains.ts`), F-B blend helpers, and the C12 `snowGpu` API (`getSnowTextures()`), coded against
  the contract while F-A builds it in parallel.
- Tests: priority maths (bigger totals win, zero chips -100), minZoom filtering, label format by zoom.
- Acceptance: chips never overlap (collision group `snow-chips`), chip value equals the page value for the same time; flakes only in 3D,
  off under reduced motion.

**Orchestrator (after F-A..F-E)**: owns `docs/STATUS.md` (snow section); runs `next build`, the dev server on 3002 and the headless
screenshot sweep (overview / z9 Whites / z13 Washington, flat and tilted, Ramp and White, lift on, Newfoundland and PA after a pan,
phone 390 x 844 and laptop 1440 x 900, replay E09 at +12 h and +36 h); prepares the real-GPU checklist for Reed (fps, Play twice, iPhone
memory gate).

---

## 7. What remains uncertain and how the build settles it

| # | Uncertainty | Settled by | Owner |
|---|---|---|---|
| 1 | tau, alpha, heff, steering level, Nm, Froude handling, mode, ramp width, Kuchera delta | backtest families and bar (4.3-4.5) | B5 |
| 2 | Summit truth: 4 stations >= 900 m, all in the Presidentials; MWO under-reports in wind (E09: 39 cm vs Gray Knob 53) [V] | bar part 6 + SLR and kcap clips; "not worse" is the realistic claim above 900 m | B5 |
| 3 | URMA/NBM summit fidelity in the Northeast [K/I] | NBM bias by band in the backtest (>= 600 m stratum) | B5 |
| 4 | Effective resolution of NBM: knee not measurable; mesoscale power falls 2-4x by day 5 [V §1.3] | `heff` family in the backtest | B5 |
| 5 | NBM skill in Quebec/NB (inside the grid, sparse US-style observations) | leave-Canada-out + region strata; Canada shown separately on About | B5 |
| 6 | Outside NBM: 109 station-events; HRDPS not on Datamart; CaSPAr (HRDPS, CaLDAS, HRDPA) unchecked | Reed registers at CaSPAr; if 2025-26 is there: family h1, HRDPA truth, CaLDAS replays; else fill-source gate + lower-confidence flag; HRDPS archive-forward for 2026-27 | Reed, B2, B5 |
| 7 | Open-water convection mask thresholds (13 degC [K], fetch 80 km [G], RH 70% [G], ICEC 0.5 [G]) and the GFS-surface-temperature proxy [I] | Tug Hill stratum + sea/ocean-effect stratum + 10/16 degC sensitivity | B3, B5 |
| 8 | Lakes in Terrarium: surface or bed [G] | B1 samples Lake Ontario and Lake Champlain centres; fill if needed | B1 |
| 9 | Terrarium single-pixel spikes (3548 m near -73.09, 42.05 at z7 [V]); the live 3D land layer may show them [I] | despike in the engine; the client layer is out of scope here and is reported separately | B1 |
| 10 | v4.3-fitted method on v5.0 production: the summer v5.0 ridge imprint differs from v4.3 winter by > 3 pp (1.3 check 1b), season-confounded | cool-season v5.0 imprint/spectral re-check before the first LT build; alpha rule; `v5_imprint_differs` in `method.json`; re-score next winter with `--version blendv5.0` | B5 |
| 11 | Canada snowpack: CaLDAS only vs unmasked SNODAS + CaLDAS; unmasked SNODAS reliability unverified [G] | 2 weeks of live comparison against ECCC daily snow on the ground | B2 (after build) |
| 12 | Uncertainty calibration of qpf-percentile x phase x SLR | e1 widening factor, coverage/PIT/pinball per lead; NDFD reference if archived | B5 |
| 13 | Lift check design (advected grouping, bootstrap) is a design choice [I] | run as specified in 4.6; dP-sign grouping reported; failing hides the switch | B5 |
| 14 | `kcap` = 3, SLR clips [3, 30] and [5, 20], wet thresholds [G/I] | sensitivity runs reported with the backtest; changed only through a new scored method | B5 |
| 15 | Shader cost of per-node 4-tap evaluation (20-28 texelFetch + 2-4 filtered taps per pixel) [I] | real-GPU pass; fallback F2 (no time blend during Play) | F-A, orchestrator |
| 16 | r8 upload from an ImageBitmap in luma 9.4.2 (closed: layer prop is `depth`/`z` [V]; deck re-runs `renderSubLayers` on any prop change [V], hence F10; `keyboard.disableRotation()` exists [V]) | F-A runtime check; rgba8 fallback | F-A |
| 17 | iPhone Safari memory (snow assets about 120-140 MB + ~128 MB tile cache) | Reed's device test; 2-texture fallback with ground in the prefetch slot | orchestrator + Reed |
| 18 | ECMWF preferred attribution string; ECCC climate-daily terms; Open-Meteo terms | checked before the credit/table/control is shipped | F-D, B5 |
| 19 | NDFD `snow24e10/e90` archive for the event cycles | step 1 of the backtest run | B5 |
| 20 | Ocean mask may vanish around Newfoundland at beach zoom (cosmetic in snow mode) | screenshot sweep | orchestrator |
| 21 | Mountain catalogue size and the `page: true` count | B4 reports counts; F-D checks `next build` time | B4, F-D |
| 22 | Reed's preferences (not blockers): Snow/Radar exclusive; 18+ in as the top ramp colour vs 24/36 in bands; launchd plist go | defaults as designed; Reed may change them later | Reed |
| 23 | Effective sample size is 14 events: only improvements of roughly 10% or more are likely to be significant [I protocol §5.2] | the bar is conservative; if nothing passes, raw NBM ships (4.7) | B5 |
| 24 | Froude per range: Muccilli's 1.0/0.5 are Greens-only; range masks and the base ring are design choices [I/G] | L+Fr sweep of Fr_c 0.75/1.0/1.25; per-range Fr in `diag` | B3, B5 |
| 25 | Flow steadiness taper thresholds 0.5/0.7 and the 512 km window [G] | L+win family; taper-off sensitivity | B5 |
| 26 | `clim` inputs: PRISM 800 m monthly normals availability, Daymet terms on the guide page [K/unverified] | B5 checks before building `C`; credit lines only if `clim` ships | B5 |
| 27 | Free 9 km ECMWF subset ("later in 2026" [V]) | if it appears, `heff_fill` 30 km joins the sweep | B2, B5 |
| 28 | Peak RSS of build and backtest processes (budget < 2 GB) | measured in B2/B5 acceptance; pool size from measured RSS | B2, B5 |

---

## 8. Change log: review pass 3 (2026-10-02)
Applied (each re-verified where marked in the text): CaSPAr as an unchecked 2025-26 HRDPS/CaLDAS/HRDPA archive (0 #8, 2, 4.3 h1, 7 #6);
the Whites additive-vs-ratio demo relabelled as circular (0 #2, 1.2, 1.3); guarded `lt_ratio` with `r_min` (1.1, C10); increment-only cap
with an empty-window rule (1.1); Froude defined per range with dry N and a swept Fr_c (1.2a, C10, C12); advected lift gate with an
event-block bootstrap (4.6, C10); v5.0 imprint re-run (1.3 check 1b) and the alpha rule; `clim` candidate (1.3b, 4.3); 13 GFS levels and
ECMWF 600 hPa (1.5, O13, C11); open-water convection mask incl. eastern Erie, Gulf of St. Lawrence and Cape Cod (1.4, C11); MWO E09 =
39 cm and the first-day rule (4.2); percentile factor guards and one `window_percentiles` (1.6, C6, C12); flow-steadiness taper and the
256 window family (1.1, 4.3); ECMWF native-resolution/free 9 km note (2, 2.1); OWLeS cited from Campbell et al. 2016 (1.4); replay cycle
2026012412 (3.5, C9); sphere dx/dy (C1); lazy bundle and RSS budget (O12, C11); F10 redraw path; per-layer bitmaps (5.3, C12); vitest
paths; `lib/mountains.ts` to F-B; MarineMap props and the `app/page.tsx` hand-off (5.4, C12); flake snow fraction and the `snowGpu` API
(5.5, C3, C12); C6 windows; iPhone memory; Chromium launch recipe; solve-set budget (4.3, 4.8); `StepFields` in `bundle.py`; one TS
paint tolerance; O9 = C4 output hours; texelFetch count; North Conway tolerance; closed uncertainty items; fill horizon guard;
owned-file typecheck; NBM read count.

Stage 2 change (2026-10-02, after B3 and review-2): open-water mask variants `owmask` {spec, shallow (default), lakes} and family L+ow
(0 #3, 1.2, 1.4, 4.3, C10); flag 85 where LT is off by place (1.4, C2); C11 records B2's native bundle store (`nbm.open_bundle`).
