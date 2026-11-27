import { angleDiff, falloff, inSector } from "./geometry";
import type { Spot, SwellTrain } from "./types";

export interface TrainAssessment {
  train: SwellTrain;
  angle_weight: number;   // 0-1 from direction vs spot window/ideal
  reach: number;          // 0-1 after island / cape shadowing
  usable_energy: number;  // hs² · angle_weight · reach  (m²)
  shadowed_by: string | null;
}

/** Directional spread of a train (1 σ, degrees): ~30° for 6 s wind swell down to ~12° for 14 s+ groundswell. Same curve as the map's shelter.ts. */
export const spreadDeg = (tp: number): number => 30 - 18 * Math.max(0, Math.min(1, (tp - 6) / 8));
/** Rays across the fan's core (±1 σ) with normal weights: a train is a fan of directions, not one beam. */
const RAYS = [-1, -0.5, 0, 0.5, 1].map((x) => ({ x, w: Math.exp(-0.5 * x * x) }));
/** Refraction past a window edge: a ray up to 25° outside the open-sea arc still bends in, with cosine falloff. */
const REFRACT_DEG = 25;
/** Focusing cap for ray-traced K² (caustics over shoals can spike far above what a surf zone sees). */
export const K2_CAP = 1.6;

/** Attenuation one shadow sector applies to a ray of period tp inside it (long-period swell refracts round obstacles: halved above the threshold). */
function sectorAttenuation(s: NonNullable<Spot["shadow_sectors"]>[number], tp: number): number {
  const fraction = s.min_period_s === undefined ? 0 : Math.max(0, Math.min(1, (tp - s.min_period_s + 2) / 4));
  const smooth = fraction * fraction * (3 - 2 * fraction);
  return s.attenuation * (1 - 0.5 * smooth);
}

/**
 * How much of one swell train's energy actually arrives at the break, and from a usable angle.
 * The train's directional spread is sampled with five rays across its core: a ray inside the spot's window is admitted,
 * one up to 25° outside bends in with cosine falloff (a 10 s train 1° past a hand-drawn window edge is mostly admitted,
 * not refused — Narragansett Town Beach on a 171° swell with a 90-170 window read 0 ft on the biggest day of the week),
 * and each admitted ray takes its own shadow (Montauk Point at 183° from Misquamicut blocks the middle of a 7 s fan, not
 * its 155-170° side). angle_weight = admitted share × the mean direction's credit against the ideal; reach = the
 * admitted rays' mean (1 − attenuation). The fan is the core, not the tails, so a train well inside its window on an
 * ideal day keeps full credit.
 */
export function assessTrain(spot: Spot, train: SwellTrain): TrainAssessment {
  const { window, ideal_deg, angle_tolerance_deg = 30 } = spot.swell;
  const sigma = spreadDeg(train.tp);
  let wAll = 0, wIn = 0, wReach = 0;
  const blocked = new Map<string, number>();
  for (const { x, w } of RAYS) {
    const dir = train.dp + x * sigma;
    wAll += w;
    const inside = inSector(dir, window.from_deg, window.to_deg);
    const admit = inside ? 1 : falloff(Math.min(angleDiff(dir, window.from_deg), angleDiff(dir, window.to_deg)), 0, REFRACT_DEG);
    if (admit <= 0) continue;
    wIn += w * admit;
    let r = 1, by: string | null = null;
    for (const s of spot.shadow_sectors ?? []) {
      if (!inSector(dir, s.from_deg, s.to_deg)) continue;
      const rr = 1 - sectorAttenuation(s, train.tp);
      if (rr < r) { r = rr; by = s.by; }
    }
    wReach += w * admit * r;
    if (by) blocked.set(by, (blocked.get(by) ?? 0) + w * admit * (1 - r));
  }
  const admitted = wIn / wAll;
  // full credit within tolerance of ideal, cosine falloff to zero 60° past it; never zero while still admitted
  const credit = Math.max(falloff(angleDiff(train.dp, ideal_deg), angle_tolerance_deg, angle_tolerance_deg + 60), 0.15);
  const angle_weight = admitted * credit;
  const reach = wIn > 0 ? wReach / wIn : 1;
  // named only when the obstacle takes an eighth or more of the admitted energy (a fan edge brushing an island is not "blocked")
  const shadowed_by = [...blocked.entries()].sort((a, b) => b[1] - a[1]).find(([, lost]) => lost / Math.max(wIn, 1e-9) > 0.12)?.[0] ?? null;

  if (train.k2 !== undefined) {
    // Ray-traced (waveray, data/nearshore.json): refraction, headland/island sheltering and bottom friction over the real
    // bathymetry, integrated over the train's own spread and period. It replaces the fan's hand-set shadow reach; the angle
    // credit (quality of the direction for this break) stays. The obstacle is still named from the hand-mapped sectors.
    const reachK = Math.max(0, Math.min(train.k2, K2_CAP));
    const by = reachK < 0.5 ? shadowed_by ?? [...blocked.keys()][0] ?? "headlands and islands" : null;
    return { train, angle_weight, reach: reachK, usable_energy: train.hs * train.hs * angle_weight * reachK, shadowed_by: by };
  }
  return { train, angle_weight, reach, usable_energy: train.hs * train.hs * angle_weight * reach, shadowed_by };
}

export interface SwellSummary {
  assessments: TrainAssessment[];
  usable_hs_m: number;      // sqrt(Σ usable energy)
  total_hs_m: number;       // sqrt(Σ hs²) — what a buoy would report
  /** sqrt(Σ hs² · K²): equivalent deep-water height that actually reaches the break (ray-traced); null unless every train has K². */
  physical_hs_m: number | null;
  angle_score: number;      // usable / total energy, 0-1
  dominant: TrainAssessment | null;
}

export function summarizeSwell(spot: Spot, trains: SwellTrain[]): SwellSummary {
  const assessments = trains.filter((t) => t.hs > 0 && t.tp > 0).map((t) => assessTrain(spot, t));
  const usable = assessments.reduce((s, a) => s + a.usable_energy, 0);
  const total = assessments.reduce((s, a) => s + a.train.hs * a.train.hs, 0);
  const dominant = assessments.reduce<TrainAssessment | null>(
    (best, a) => (best === null || a.usable_energy > best.usable_energy ? a : best), null);
  const physics = assessments.length > 0 && assessments.every((a) => a.train.k2 !== undefined);
  const physical = assessments.reduce((s, a) => s + a.train.hs * a.train.hs * a.reach, 0);
  return {
    assessments,
    physical_hs_m: physics ? Math.sqrt(physical) : null,
    usable_hs_m: Math.sqrt(usable),
    total_hs_m: Math.sqrt(total),
    angle_score: total > 0 ? usable / total : 0,
    dominant: dominant && dominant.usable_energy > 0 ? dominant : null,
  };
}

/**
 * Deep-water Hs → breaking face height. Empirical: longer period shoals higher.
 * factor = 0.75 + 0.05·Tp, clamped 0.9..1.7 (Tp 8 s → 1.15, 12 s → 1.35, 16 s → 1.55),
 * times the spot's calibratable shoaling_factor. APPROXIMATE until calibrated against buoys/reports.
 */
export function faceHeightM(usable_hs_m: number, tp_s: number, shoaling_factor = 1): number {
  const f = Math.min(1.7, Math.max(0.9, 0.75 + 0.05 * tp_s));
  return usable_hs_m * f * shoaling_factor;
}

/** 0-1: how close the usable deep-water height is to the spot's sweet spot. */
export function sizeScore(spot: Spot, usable_hs_m: number): number {
  const { min_height_m: min, ideal_height_m: ideal, max_height_m: max } = spot.swell;
  if (usable_hs_m <= min) return usable_hs_m <= 0 ? 0 : 0.1 * (usable_hs_m / min);
  if (usable_hs_m <= ideal) return 0.1 + 0.9 * ((usable_hs_m - min) / (ideal - min));
  if (usable_hs_m <= max) return 1 - 0.6 * ((usable_hs_m - ideal) / (max - ideal)); // still fun, getting heavy
  return 0.4 * falloff(usable_hs_m, max, max * 1.5);                                // maxed out / closing out
}

/** 0-1: period quality of the dominant train. */
export function periodScore(spot: Spot, tp_s: number): number {
  const { min_period_s: min, ideal_period_s: ideal } = spot.swell;
  if (tp_s <= min) return 0.1 * Math.max(0, tp_s / min);
  if (tp_s >= ideal) return 1;
  return 0.1 + 0.9 * ((tp_s - min) / (ideal - min));
}
