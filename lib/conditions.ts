import { atTime, fresh, type BathySpot, type Calibration, type CalibrationTaper, type EcmwfSpotRecord, type HrrrSpotRecord, type TideStation, type Ww3SpotRecord } from "./forecastInputs";
import { tideStateFromFraction } from "./quality/tideWindow";
import type { Conditions, Spot, SwellTrain, TidePhase } from "./quality/types";
import { byValidTime, firstAtOrAfter, firstAtOrAfterInOrder, rowTimes } from "./seriesTimes";

const MS_TO_KTS = 1.943844;

function waveSystems(r: Ww3SpotRecord | null) {
  if (!r) return { trains: [], combinedSea: false };
  const out: SwellTrain[] = [];
  const add = (hs?: number | null, tp?: number | null, dp?: number | null, kind: SwellTrain["kind"] = "swell") => {
    if (hs != null && tp != null && dp != null && hs > 0 && tp > 0 && Number.isFinite(hs + tp + dp)) out.push({ hs, tp, dp, kind });
  };
  add(r.swell1_hs, r.swell1_tp, r.swell1_dp);
  add(r.swell2_hs, r.swell2_tp, r.swell2_dp);
  add(r.swell3_hs, r.swell3_tp, r.swell3_dp);
  add(r.wind_hs, r.wind_tp, r.wind_dp, "windsea");
  // Partition-less fallback: if the model gave only the combined fields, use them as one train.
  const combinedSea = out.length === 0;
  if (combinedSea) add(r.hs, r.tp, r.dp);
  return { trains: out, combinedSea: combinedSea && out.length > 0 };
}

export function trainsFrom(r: Ww3SpotRecord | null): SwellTrain[] {
  return waveSystems(r).trains;
}

export function windFrom(hrrr: HrrrSpotRecord | null, ww3: Ww3SpotRecord | null): Conditions["wind"] {
  if (hrrr && hrrr.speed_ms != null && hrrr.dir_from_deg != null && Number.isFinite(hrrr.speed_ms + hrrr.dir_from_deg)) {
    return { speed_kts: hrrr.speed_ms * MS_TO_KTS, dir_from_deg: hrrr.dir_from_deg, gust_kts: hrrr.gust_ms != null ? hrrr.gust_ms * MS_TO_KTS : undefined, source: "hrrr" };
  }
  if (ww3 && ww3.wind_speed != null && ww3.wind_dir != null && Number.isFinite(ww3.wind_speed + ww3.wind_dir)) {
    return { speed_kts: ww3.wind_speed * MS_TO_KTS, dir_from_deg: ww3.wind_dir, source: "gfs" };
  }
  return null;
}

/** A station's highs and lows in time order with their times, once per list (tideAt runs for every spot at every hour). */
const hiloSorted = new WeakMap<readonly object[], { list: Array<{ t: string; v: number; type: string; ms: number }>; ms: Float64Array }>();
function byTime<E extends { t: string; v: number; type: string }>(hilo: readonly E[]): { list: Array<E & { ms: number }>; ms: Float64Array } {
  let o = hiloSorted.get(hilo);
  if (!o) {
    const list = hilo.map((e) => ({ ...e, ms: Date.parse(e.t) })).sort((a, b) => a.ms - b.ms);
    o = { list, ms: Float64Array.from(list, (e) => e.ms) };
    hiloSorted.set(hilo, o);
  }
  return o as { list: Array<E & { ms: number }>; ms: Float64Array };
}

/** Interpolate the predicted height at `iso` and classify it against the surrounding high/low pair. */
export function tideAt(station: TideStation | null, iso: string): Conditions["tide"] {
  if (!station?.hilo?.length) return null;
  const t = Date.parse(iso);
  const events = byTime(station.hilo);
  const nextIdx = firstAtOrAfter(events.ms, t);
  if (nextIdx <= 0) return null;
  const prev = events.list[nextIdx - 1], next = events.list[nextIdx];
  // cosine interpolation between successive extremes is a good match for a tidal curve
  const f = (t - prev.ms) / (next.ms - prev.ms);
  const rows = station.series ?? [], rms = rowTimes(rows, "t");
  const j = firstAtOrAfterInOrder(rms, t), i0 = Math.max(0, j - 1), r1 = rows[j], r0 = rows[i0];
  const span = r0 && r1 ? rms[j] - rms[i0] : Infinity;
  const height_m = r0 && r1 && t >= rms[i0] && span <= 2 * 3_600_000
    ? span === 0 ? r1.v : r0.v + (r1.v - r0.v) * (t - rms[i0]) / span
    : prev.v + (next.v - prev.v) * (1 - Math.cos(Math.PI * f)) / 2;
  const lo = Math.min(prev.v, next.v), hi = Math.max(prev.v, next.v);
  const range_fraction = hi > lo ? (height_m - lo) / (hi - lo) : 0.5;
  const phase: TidePhase = next.type === "H" ? "rising" : "falling";
  return { state: tideStateFromFraction(range_fraction), phase, height_m, range_fraction };
}

/** 50/50 GFS-Wave + ECMWF total Hs as a multiplier on the GFS height; null (= leave GFS alone) when either value is unusable. */
export function blendFactor(gfsHs: number | null | undefined, ecmwfHs: number | null | undefined): number | null {
  if (gfsHs == null || ecmwfHs == null || !Number.isFinite(gfsHs) || !Number.isFinite(ecmwfHs) || gfsHs <= 0 || ecmwfHs < 0) return null;
  return (0.5 * gfsHs + 0.5 * ecmwfHs) / gfsHs;
}

/** Lead-time weight of the buoy correction: full strength to 12 h, fading linearly to none at 48 h (the tested rule). No lead, no correction. */
export const taperWeight = (leadH: number) => (!Number.isFinite(leadH) ? 0 : leadH <= 12 ? 1 : Math.max(0, (48 - leadH) / 36));

/** A buoy decides its spots' correction when the gate left it a taper (on or off) and it still reports (last pair within 24 h). */
const taperHeld = (b: Calibration["buoys"][string] | null | undefined, now: number) => !!b?.taper && fresh(b.last, 24, now);
/** ...and the correction is on only when its held-out test switched it on with a usable factor. */
const taperOn = (t: CalibrationTaper) => t.enabled === true && Number.isFinite(t.factor) && t.factor > 0;

/**
 * Everything the heights take from a calibration file at `now`: the cycle and, for every buoy that decides a spot (a taper and a
 * pair within 24 h), its gate, factor and basis. Equal keys give equal heights; a buoy going quiet changes the key (memo deps).
 */
export const taperKey = (cal: Calibration | null, now = Date.now()) => !cal?.buoys || !fresh(cal.generated_at, 12, now) ? "" :
  `${cal.cycle}|${Object.keys(cal.buoys).filter((id) => taperHeld(cal.buoys[id], now)).sort().map((id) => {
    const t = cal.buoys[id].taper!; return taperOn(t) ? `${id}:${t.factor}:${t.n_train}:${t.basis}` : `${id}:off`; }).join(",")}`;

/**
 * The fading buoy correction at one lead, from a fresh file. Only the spot's first-listed buoy in data/spots.json decides; the next
 * listed buoy is used only when that one has no taper at all or has stopped reporting, never when its held-out test switched it off
 * (then the spot gets no correction: a factor is never carried to a spot its own buoy's test rejected). The file's cycle must be the
 * served GFS cycle (useForecastData / forecastFor check it), and conditionsFor applies it only on the basis it was trained on
 * (basisServed). The retired flat validated ratio (`validated`, `ratio_hs`) is diagnostics only and never applied.
 */
export function calibrationFor(spot: Spot, cal: Calibration | null, leadH = Number.NaN, now = Date.now()): Conditions["calibration"] {
  if (!cal?.buoys || !fresh(cal.generated_at, 12, now) || !Number.isFinite(leadH)) return null;
  const id = spot.buoys.find((b) => taperHeld(cal.buoys[b], now));
  const taper = id ? cal.buoys[id].taper : undefined;
  if (!id || !taper || !taperOn(taper)) return null;
  const factor = Math.max(0.6, Math.min(1.6, taper.factor)), weight = taperWeight(leadH);
  return { buoy: id, factor, weight, applied: factor ** weight, lead_h: leadH, n_train: taper.n_train, basis: taper.basis };
}

/**
 * A correction multiplies only heights of the kind it was trained and gated on: 'blend' only at an hour where the ECMWF blend is
 * applied, 'gfs' only at an hour of GFS-Wave alone; 'mixed' or unlabelled never.
 */
export const basisServed = (basis: CalibrationTaper["basis"] | undefined, blended: boolean) => basis === (blended ? "blend" : "gfs");

/** Interpolate the forcing, never a score. Reject gaps and extrapolation. */
export function waveAt(series: Ww3SpotRecord[] | undefined, iso: string): Ww3SpotRecord | null {
  if (!series?.length) return null;
  const t = Date.parse(iso), { rows: pts, ms } = byValidTime(series);
  const i = firstAtOrAfter(ms, t);
  if (i < 0) return null;
  const b = pts[i]; if (ms[i] === t) return b;
  if (!i) return null;
  const a = pts[i - 1], dt = ms[i] - ms[i - 1];
  if (dt > 3 * 3_600_000 || dt <= 0) return null;
  const f = (t - ms[i - 1]) / dt;
  const out: Ww3SpotRecord = { hour: a.hour + (b.hour - a.hour) * f, valid_time: iso };
  const lerp = (x: number, y: number) => x + (y - x) * f;
  const dir = (x: number, y: number) => (x + (((y - x + 540) % 360) - 180) * f + 360) % 360;
  for (const prefix of ["", "swell1_", "swell2_", "swell3_", "wind_"] as const) {
    const hk = `${prefix}hs` as keyof Ww3SpotRecord, tk = `${prefix}tp` as keyof Ww3SpotRecord, dk = `${prefix}dp` as keyof Ww3SpotRecord;
    const ah = a[hk], bh = b[hk], at = a[tk], bt = b[tk], ad = a[dk], bd = b[dk];
    if (typeof ah === "number" && typeof bh === "number" && Number.isFinite(ah + bh)) Object.assign(out, { [hk]: Math.sqrt(lerp(ah * ah, bh * bh)) });
    if (![ah, bh, at, bt, ad, bd].every((v) => typeof v === "number" && Number.isFinite(v))) continue;
    // Numbered partitions can exchange rank. Do not blend unrelated systems across a swap.
    const stable = Math.abs((bd as number) - (ad as number) + 540) % 360 - 180;
    const near = f < 0.5 ? a : b;
    Object.assign(out, Math.abs(stable) > 90 || Math.abs((bt as number) - (at as number)) > 5
      ? { [hk]: near[hk], [tk]: near[tk], [dk]: near[dk] }
      : { [hk]: Math.sqrt(lerp((ah as number) ** 2, (bh as number) ** 2)), [tk]: lerp(at as number, bt as number), [dk]: dir(ad as number, bd as number) });
  }
  if (a.wind_speed != null && b.wind_speed != null && a.wind_dir != null && b.wind_dir != null) {
    const u = lerp(a.wind_speed * Math.sin(a.wind_dir * Math.PI / 180), b.wind_speed * Math.sin(b.wind_dir * Math.PI / 180));
    const v = lerp(a.wind_speed * Math.cos(a.wind_dir * Math.PI / 180), b.wind_speed * Math.cos(b.wind_dir * Math.PI / 180));
    out.wind_speed = Math.hypot(u, v); out.wind_dir = (Math.atan2(u, v) * 180 / Math.PI + 360) % 360;
  }
  return out;
}

/**
 * `opts.ecmwf`: the spot's ECMWF series (50/50 total-Hs blend; periods, directions and the partition split stay GFS).
 * `opts.leadH`: hours from the GFS cycle, for the fading buoy correction (none without it). `opts.now`: the clock for the
 * correction's freshness checks (the page's poll time, so heights and the disclosure judge liveness at the same instant).
 */
export function conditionsFor(
  spot: Spot, iso: string,
  ww3Series: Ww3SpotRecord[] | undefined, hrrrSeries: HrrrSpotRecord[] | undefined, tide: TideStation | null,
  cal: Calibration | null = null, bathy: BathySpot | null = null, opts: { ecmwf?: EcmwfSpotRecord[]; leadH?: number; now?: number } = {},
): Conditions {
  const w = waveAt(ww3Series, iso);
  const h = atTime(hrrrSeries, iso, 45);
  // combined GFS Hs (HTSGW) against ECMWF at the same valid time; no value, a gap over 3 h or no GFS height = GFS unchanged
  const e = opts.ecmwf ? waveAt(opts.ecmwf, iso) : null;
  const k = blendFactor(w?.hs, e?.hs);
  // the buoy correction multiplies after the blend, and only heights of the basis it was trained on (blended this hour or not)
  const c = calibrationFor(spot, cal, opts.leadH, opts.now);
  const calibration = c && basisServed(c.basis, k !== null) ? c : null;
  const scale = (k ?? 1) * (calibration?.applied ?? 1);
  const systems = waveSystems(w);
  const trains = systems.trains.map((t) => (scale !== 1 ? { ...t, hs: t.hs * scale } : t));
  return { wave_status: w && (w.hs === 0 || trains.length > 0) ? "available" : "missing", trains, wind: windFrom(h, w), tide: tideAt(tide, iso), calibration,
           ...(systems.combinedSea ? { combinedSea: true } : {}),
           ...(opts.ecmwf ? { blend: k === null ? null : { gfs_hs: w!.hs!, ecmwf_hs: e!.hs!, factor: k } } : {}),
           bathy: bathy ? { slope_tan: bathy.slope_tan, quality: bathy.quality, has_bar: bathy.has_bar } : null };
}
