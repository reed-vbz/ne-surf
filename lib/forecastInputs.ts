/** Forecast data schema, run validation and time selection. No transport or host configuration. */
import { rowTimes } from "./seriesTimes";

export type Flat = Array<number | null>;

export interface GridIndex {
  cycle: string; generated_at: string; lat: number[]; lon: number[]; shape: [number, number];
  steps: Array<{ hour: number; valid_time: string; file: string }>;
}
export interface Ww3Index extends GridIndex { model: string; grid: string; regional?: "NEW1"; outer?: "global.0p25" }
export interface Ww3Step { hour: number; valid_time: string; fields: Record<string, Flat> }
export interface Ww3SpotRecord {
  hour: number; valid_time: string; cell?: { lat: number; lon: number; snap_km: number };
  hs?: number | null; tp?: number | null; dp?: number | null;
  wind_hs?: number | null; wind_tp?: number | null; wind_dp?: number | null;
  swell1_hs?: number | null; swell1_tp?: number | null; swell1_dp?: number | null;
  swell2_hs?: number | null; swell2_tp?: number | null; swell2_dp?: number | null;
  swell3_hs?: number | null; swell3_tp?: number | null; swell3_dp?: number | null;
  wind_speed?: number | null; wind_dir?: number | null;
}
export interface Ww3Spots {
  cycle: string; spots: Array<{ id: string; name: string; series: Ww3SpotRecord[] }>;
  buoys?: Array<{ id: string; position: { lat: number; lon: number }; series: Ww3SpotRecord[] }>;
}
/** ECMWF WAM 9 km (Open-Meteo, CC BY 4.0) sampled at the same offshore points, written into the run's ecmwf/ folder. Optional. */
export type EcmwfSpotRecord = Pick<Ww3SpotRecord, "hour" | "valid_time" | "cell" | "hs" | "tp" | "dp"> & { tm?: number | null };
export interface EcmwfSpots {
  model: string; provider?: string; attribution?: string; cycle: string; generated_at: string;
  spots: Array<{ id: string; name?: string; series: EcmwfSpotRecord[] }>;
  buoys?: Array<{ id: string; position: { lat: number; lon: number }; series: EcmwfSpotRecord[] }>;
}

export interface HrrrIndex extends GridIndex { model: string; paint_mask?: number[] }
export interface HrrrStep { hour: number; valid_time: string; fields: { u10: Flat; v10: Flat; gust: Flat } }
export interface HrrrSpotRecord { hour: number; valid_time: string; speed_ms: number | null; dir_from_deg: number | null; gust_ms: number | null }
export interface HrrrSpots { cycle: string; spots: Array<{ id: string; series: HrrrSpotRecord[] }> }

export interface TideStation {
  id: string; kind: string; hilo: Array<{ t: string; v: number; type: "H" | "L" }>;
  series: Array<{ t: string; v: number }>; latest_obs: { t: string; v: number } | null; range_m?: number;
}
export interface TidesIndex { generated_at: string; stations: Array<{ id: string; kind: string; file: string }> }

export interface NdbcBuoy {
  status: "ok" | "offline" | "no_waves" | "stale"; obs_time?: string; wave_time?: string;
  wvht_m?: number | null; dpd_s?: number | null; apd_s?: number | null; mwd_deg?: number | null;
  wspd_ms?: number | null; wdir_deg?: number | null; gst_ms?: number | null; wtmp_c?: number | null;
  swell?: { hs_m: number | null; tp_s: number | null; dir_deg: number | null };
  windsea?: { hs_m: number | null; tp_s: number | null; dir_deg: number | null };
  /** raw NDBC spectral density (realtime2 .data_spec), newest hour */
  spectrum?: { time: string; freqs_hz: number[]; density_m2_hz: number[] } | null;
}
export interface NdbcLatest { generated_at: string; buoys: Record<string, NdbcBuoy> }

/** Per-buoy fading correction: multiplies the served spot Hs by factor ** w(lead); only `enabled` when a held-out test improved. */
export interface CalibrationTaper {
  factor: number; factor_raw?: number; n_train: number; basis?: "blend" | "gfs" | "mixed"; enabled: boolean; full_h?: number; zero_h?: number;
  holdout?: { days: number; n: number; raw_mae_m: number; corrected_mae_m: number } | null;
}
export interface Calibration {
  generated_at: string; cycle: string; method?: string; taper_method?: string;
  buoys: Record<string, { n_pairs: number; independent_days?: number; first?: string; last?: string; validated?: boolean; low_confidence: boolean; ratio_hs: number; obs_hs_mean: number; model_hs_mean: number; mae_hs: number; period_bias_s: number | null; dir_bias_deg: number | null; taper?: CalibrationTaper }>;
}
export interface BathySpot {
  slope_tan: number | null; slope_r2?: number | null; quality: string; has_bar?: boolean; shore_offset_m?: number; marker_note?: string;
  depth_at_m?: Record<string, number | null>; profile?: Array<[number, number | null]>; facing_used?: number;
}
export interface Bathymetry { generated_at: string; source: string; spots: Record<string, BathySpot> }

/** The ECMWF companion is used only when well formed and from a run within 12 h of the GFS cycle it is blended with; else null (GFS-Wave only). */
export function acceptEcmwf(es: EcmwfSpots | null | undefined, gfsCycle: string): EcmwfSpots | null {
  const dt = Date.parse(es?.cycle ?? "") - Date.parse(gfsCycle);
  return es && Array.isArray(es.spots) && Number.isFinite(dt) && Math.abs(dt) <= 12 * 3_600_000 ? es : null;
}

export function fresh(iso: string | undefined, maxHours: number, now = Date.now()): boolean {
  const age = now - Date.parse(iso ?? "");
  return Number.isFinite(age) && age >= -300_000 && age <= maxHours * 3_600_000;
}
export const buoyFresh = (b: NdbcBuoy | undefined | null, now = Date.now()) =>
  !!b && b.status === "ok" && fresh(b.wave_time ?? b.obs_time, 3, now) && b.wvht_m != null;

export function validGrid(index: GridIndex | null): index is GridIndex {
  return !!index && Array.isArray(index.shape) && index.shape.length === 2 &&
    index.shape.every((n) => Number.isInteger(n) && n > 0) &&
    index.lat?.length === index.shape[0] && index.lon?.length === index.shape[1] &&
    [index.lat, index.lon].every((xs) => xs.every((v, i) => Number.isFinite(v) && (!i || v > xs[i - 1]))) &&
    Number.isFinite(Date.parse(index.cycle)) && Array.isArray(index.steps) && index.steps.length > 0 &&
    index.steps.every((s) => Number.isFinite(Date.parse(s.valid_time)) && /^steps\/f\d+\.json$/.test(s.file));
}
export function validStep(index: GridIndex, step: Ww3Step | HrrrStep | null, time: string): boolean {
  return !!step && step.valid_time === time && ("hs" in (step.fields ?? {}) || ("u10" in (step.fields ?? {}) && "v10" in (step.fields ?? {}))) && Object.values(step.fields ?? {}).every((xs) =>
    Array.isArray(xs) && xs.length === index.shape[0] * index.shape[1] && xs.every((x) => x === null || Number.isFinite(x)));
}

/** Nearest-in-time record lookup by valid_time (cycles differ between models, so never match on hour). */
export function atTime<T extends { valid_time: string }>(series: T[] | undefined, iso: string, maxMinutes = 90): T | null {
  if (!series?.length) return null;
  const t = Date.parse(iso), ms = rowTimes(series, "valid_time");
  let best: T | null = null, bestDt = Infinity;
  for (let k = 0; k < series.length; k++) {
    const dt = Math.abs(ms[k] - t);
    if (dt < bestDt) { best = series[k]; bestDt = dt; }
  }
  return bestDt <= maxMinutes * 60_000 ? best : null;
}
