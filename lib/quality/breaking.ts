/**
 * Nearshore transformation: deep-water (H0, T) + bottom slope → breaking height and breaker type.
 *
 * Breaking height: Komar & Gaughan (1972), Hb = 0.39 · g^(1/5) · (T · H0²)^(2/5). Empirical, well
 * established for beaches, needs no bathymetry beyond "it shoals". We use it whenever we have a period.
 *
 * Breaker type: deep-water Iribarren number ξ0 = tanβ / sqrt(H0 / L0), L0 = g T² / 2π.
 *   ξ0 < 0.5   spilling (mushy, crumbling)    0.5–3.3 plunging (hollow, the good stuff)   > 3.3 surging (no real break)
 * Surfers want the upper end of spilling through mid plunging, so the shape factor peaks around 0.35–1.2.
 *
 * Slope comes from data/bathymetry.json (NOAA CRM transects). Without a usable slope we fall back to the
 * spot's hand-tuned shoaling_factor and report shape as unknown.
 */
import calibration from "@/data/face-calibration.json";

const G = 9.81;

export interface Bathy { slope_tan: number | null; quality: string; has_bar?: boolean }

export function breakingHeightM(h0: number, tp: number): number {
  if (h0 <= 0 || tp <= 0) return 0;
  return 0.39 * Math.pow(G, 0.2) * Math.pow(tp * h0 * h0, 0.4);
}

export interface FaceCalibration {
  seed: { a: number; b: number; lo: number; hi: number };
  fitted: Array<{ tp_lo: number; tp_hi: number; k: number | null; n: number; days: number }>;
  min_pairs: number; min_days: number;
  /** Offline comparison only, pending independent beach observations. */
  smoothTransitions?: boolean;
}
export const FACE_CALIBRATION = calibration as FaceCalibration;

/**
 * Reported-face calibration on top of Komar & Gaughan. Hb is the height of the largest breakers; the "surf height" that
 * surfers, Surfline and the NWS surf-zone forecast quote is lower, and much lower for short-period wind sea, which shoals
 * little and breaks ragged. Seed (data/face-calibration.json, hand-fitted 2026-10-11 to Surfline LOTUS and the NWS Gray
 * surf-zone forecast at The Wall over one week, where ours ran 1.5-2x both): k = clamp(0.2 + 0.05·Tp, 0.4, 0.8) =
 * 0.45 at 5 s, 0.55 at 7 s, 0.65 at 9 s, 0.8 from 12 s. A period bin refit by scripts/calibrate-faces.ts from the
 * archived NWS pairs replaces the seed for that bin once it has enough pairs over enough days (min_pairs / min_days).
 */
export function faceCalibration(tp: number, cal: FaceCalibration = FACE_CALIBRATION): number {
  const { a, b, lo, hi } = cal.seed;
  const seed = Math.min(hi, Math.max(lo, a + b * tp));
  const factor = (bin: FaceCalibration["fitted"][number]) =>
    bin.k !== null && bin.n >= cal.min_pairs && bin.days >= cal.min_days
      ? Math.min(1.2, Math.max(0.3, bin.k)) : seed;

  // Sorted, contiguous period bins from calibrate-faces. Blend over at most
  // one second around each shared edge so a tiny period change cannot switch
  // the entire transfer at once. Unsupported neighbors contribute only the seed.
  const bins = cal.fitted;
  const i = bins.findIndex(bin => tp >= bin.tp_lo && tp < bin.tp_hi);
  if (i < 0) return seed;
  const current = bins[i];
  const value = factor(current);
  if (!cal.smoothTransitions) return value;
  const lower = tp - current.tp_lo < current.tp_hi - tp;
  const neighbor = bins[lower ? i - 1 : i + 1];
  const edge = lower ? current.tp_lo : current.tp_hi;
  if (!neighbor || (lower ? neighbor.tp_hi : neighbor.tp_lo) !== edge) return value;
  const width = Math.min(0.5, (current.tp_hi - current.tp_lo) / 2, (neighbor.tp_hi - neighbor.tp_lo) / 2);
  const distance = Math.abs(tp - edge);
  if (distance >= width) return value;
  const t = (1 - distance / width) / 2;
  return value + (factor(neighbor) - value) * t * t * (3 - 2 * t);
}

export function iribarren(slopeTan: number, h0: number, tp: number): number | null {
  if (h0 <= 0 || tp <= 0 || slopeTan <= 0) return null;
  const l0 = (G * tp * tp) / (2 * Math.PI);
  return slopeTan / Math.sqrt(h0 / l0);
}

export type BreakerType = "spilling" | "plunging" | "surging" | "unknown";

export function breakerType(xi: number | null): BreakerType {
  if (xi === null) return "unknown";
  return xi < 0.5 ? "spilling" : xi < 3.3 ? "plunging" : "surging";
}

/**
 * 0.4–1: how surfable the breaker shape is. Peaks for strong-spilling to mid-plunging.
 * The spilling floor is 0.7, not 0.5: the slope comes from the 90 m CRM, which cannot see the inner bar that makes
 * NH beach breaks (The Wall, Jenness) peel at ξ0 0.13-0.2; at 0.5 the factor halved every hour at those spots.
 */
export function shapeFactor(xi: number | null): number {
  if (xi === null) return 0.85; // unknown: mild penalty only
  if (xi < 0.12) return 0.7;                                   // barely breaking mush
  if (xi < 0.3) return 0.7 + 0.3 * ((xi - 0.12) / 0.18);       // ramps up to 1
  if (xi <= 1.2) return 1;                                     // hollow / ideal
  if (xi <= 3.3) return 1 - 0.5 * ((xi - 1.2) / 2.1);          // increasingly dumpy / heavy
  return 0.4;                                                  // surging: no wall to ride
}

export interface Nearshore { face_m: number; xi: number | null; breaker: BreakerType; shape: number; method: "komar-gaughan+crm" | "komar-gaughan" | "shoaling_factor" }

export function nearshore(h0: number, tp: number, bathy: Bathy | null, shoalingFactor = 1, cal: FaceCalibration = FACE_CALIBRATION): Nearshore {
  const usable = bathy && bathy.slope_tan !== null && bathy.slope_tan > 0 && bathy.quality !== "no_water";
  if (tp <= 0 || h0 <= 0) return { face_m: 0, xi: null, breaker: "unknown", shape: 0.85, method: "shoaling_factor" };
  const hb = breakingHeightM(h0, tp) * faceCalibration(tp, cal);
  if (usable) {
    const xi = iribarren(bathy!.slope_tan!, h0, tp);
    return { face_m: hb, xi, breaker: breakerType(xi), shape: shapeFactor(xi), method: "komar-gaughan+crm" };
  }
  // no slope: still use the (calibrated) breaking formula for height (it does not need slope), shape unknown
  return { face_m: hb * shoalingFactor, xi: null, breaker: "unknown", shape: 0.85, method: shoalingFactor === 1 ? "komar-gaughan" : "shoaling_factor" };
}
