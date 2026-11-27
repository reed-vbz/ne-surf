/**
 * Second opinions on the served swell forecast (forecast-accuracy-plan S5 and S6), read from two optional root layers:
 *
 *   <cache>/nwps/spots.json   NWS nearshore model (SWAN) at the 5 m and 20 m contours   (workers/nesurf/fetch_nwps.py)
 *   <cache>/gefs/spots.json   GEFS-Wave 31-member ensemble SPREAD at the offshore point   (workers/nesurf/fetch_gefs.py)
 *
 * Pure helpers plus one loader. Nothing here changes the served Hs or the score: callers decide what to show, after the
 * verification archive shows it helps. The GEFS mean is never used (it ran ~0.2 m high in the 2026-09-30 study), so the
 * confidence range is centred on the Hs the app already serves.
 */
import { CACHE_BASE, loadJson } from "@/lib/cache";

// ---------------------------------------------------------------- types

export interface NwpsRow {
  t: string;
  hs_5m?: number | null; tp_5m?: number | null; dir_sn_5m?: number | null; rip_prob_5m?: number | null;
  hs_20m?: number | null; tp_20m?: number | null; setup_20m?: number | null; runup_20m?: number | null; twl_20m?: number | null;
}
export interface NwpsPoint { office: string; cycle: string; lat: number; lon: number; dist_km: number }
export interface NwpsSpots {
  generated_at: string;
  offices: Record<string, { cycle: string }>;
  spots: Record<string, { points: Partial<Record<"5m" | "20m", NwpsPoint>>; series: NwpsRow[] }>;
  missing: string[];
}

export interface GefsRow { t: string; lead_h: number; hs_spread?: number | null; tp_spread?: number | null }
export interface GefsSpots { cycle: string; generated_at: string; spots: Record<string, GefsRow[]> }

export interface SecondOpinions { nwps: NwpsSpots | null; gefs: GefsSpots | null }

export async function loadSecondOpinions(base = CACHE_BASE): Promise<SecondOpinions> {
  const [nwps, gefs] = await Promise.all([
    loadJson<NwpsSpots>(`${base}/nwps/spots.json`),
    loadJson<GefsSpots>(`${base}/gefs/spots.json`),
  ]);
  return { nwps, gefs };
}

// ---------------------------------------------------------------- helpers

/** Row whose time is nearest to iso, within maxMinutes. */
export function nearestRow<T extends { t: string }>(rows: T[] | undefined, iso: string, maxMinutes: number): T | null {
  if (!rows?.length) return null;
  const want = Date.parse(iso);
  let best: T | null = null, bestD = Infinity;
  for (const r of rows) {
    const d = Math.abs(Date.parse(r.t) - want);
    if (d < bestD) { best = r; bestD = d; }
  }
  return bestD <= maxMinutes * 60_000 ? best : null;
}

/** NWPS nearshore height at a spot for a time (5 m contour preferred, 20 m as fallback). Hourly data, so ±40 min. */
export function nwpsNearshore(nwps: NwpsSpots | null, spotId: string, iso: string):
  { hs_m: number; tp_s: number | null; contour: "5m" | "20m"; rip_prob: number | null; runup_m: number | null } | null {
  const r = nearestRow(nwps?.spots[spotId]?.series, iso, 40);
  if (!r) return null;
  if (r.hs_5m != null) return { hs_m: r.hs_5m, tp_s: r.tp_5m ?? null, contour: "5m", rip_prob: r.rip_prob_5m ?? null, runup_m: r.runup_20m ?? null };
  if (r.hs_20m != null) return { hs_m: r.hs_20m, tp_s: r.tp_20m ?? null, contour: "20m", rip_prob: null, runup_m: r.runup_20m ?? null };
  return null;
}

/** GEFS spread at a spot for a time. Six-hourly, so ±3 h. */
export function gefsSpread(gefs: GefsSpots | null, spotId: string, iso: string): GefsRow | null {
  return nearestRow(gefs?.spots[spotId], iso, 180);
}

// ---------------------------------------------------------------- confidence

export type ConfidenceLevel = "high" | "medium" | "low";
export interface Confidence {
  level: ConfidenceLevel;
  /** Plausible offshore Hs range in metres: served Hs ± ensemble spread, widened to include GFS and ECMWF. */
  lo_m: number; hi_m: number;
  /** The larger of relative ensemble spread and half the relative GFS/ECMWF disagreement. */
  uncertainty: number;
  reasons: string[];
}

/** Thresholds on `uncertainty`. Starting values: tune them against the verification archive (error should rise with level). */
export const CONFIDENCE_THRESHOLDS = { high: 0.15, medium: 0.3 };
/** Seas below this are scored against it, so ±5 cm on a flat day is not "low confidence". */
export const CONFIDENCE_FLOOR_M = 0.5;

/**
 * Confidence for one valid time at one spot.
 * served: the Hs the app shows (GFS, or the GFS/ECMWF blend); gfs and ecmwf: the two members when both exist;
 * spread: GEFS-Wave Hs spread (one standard deviation across 31 members).
 */
export function confidence(served: number | null | undefined, opts: { gfs?: number | null; ecmwf?: number | null; spread?: number | null }): Confidence | null {
  if (served == null || !Number.isFinite(served)) return null;
  const { gfs, ecmwf, spread } = opts;
  const scale = Math.max(served, CONFIDENCE_FLOOR_M);
  const reasons: string[] = [];
  let u = 0;
  if (spread != null && Number.isFinite(spread)) {
    const rel = spread / scale;
    u = Math.max(u, rel);
    if (rel >= CONFIDENCE_THRESHOLDS.high) reasons.push(`ensemble spread ±${spread.toFixed(1)} m`);
  }
  if (gfs != null && ecmwf != null) {
    const dis = Math.abs(gfs - ecmwf) / scale / 2;
    u = Math.max(u, dis);
    if (dis >= CONFIDENCE_THRESHOLDS.high) reasons.push(`GFS ${gfs.toFixed(1)} m vs ECMWF ${ecmwf.toFixed(1)} m`);
  }
  if (spread == null && (gfs == null || ecmwf == null)) return null;  // no second opinion at all
  const members = [served, gfs, ecmwf].filter((v): v is number => v != null && Number.isFinite(v));
  const s = spread ?? 0;
  const lo = Math.max(0, Math.min(served - s, ...members));
  const hi = Math.max(served + s, ...members);
  const level: ConfidenceLevel = u < CONFIDENCE_THRESHOLDS.high ? "high" : u < CONFIDENCE_THRESHOLDS.medium ? "medium" : "low";
  return { level, lo_m: lo, hi_m: hi, uncertainty: u, reasons };
}
