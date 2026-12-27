import { HOUR_MS } from "./faces";
import type { ForecastPoint } from "./forecast";
import { assessTrain } from "./quality/swellMatch";
import type { Spot, SwellTrain } from "./quality/types";

/**
 * A fixed comparison window, NOT a daily sum or an energy density mislabeled kJ.
 * Approximate deep-water power per metre of crest for a Bretschneider spectrum:
 * 0.420 Hm0² Tp kW/m (DOE/EPRI, Mapping and Assessment of the United States
 * Ocean Wave Energy Resource, Appendix A, p. 115 of the PDF).
 * https://www1.eere.energy.gov/water/pdfs/mappingandassessment.pdf#page=115
 * We have partition peaks, not a full frequency spectrum. Apply the approximation
 * to each, discounted by the same directional / shelter weights as the break.
 * kW/m × 1 m × 10 s = kJ. This is an estimate, not measured breaker power.
 */
const KJ_PER_M2_S = 0.420 * 10;

export interface SwellSource {
  train: SwellTrain;
  label: string;
  kj: number;
  share: number;
  exposure: number;
  shelter: string | null;
}

export interface SwellEnergy {
  kj: number;
  /** Offshore significant height of the components together, in metres. */
  hs: number;
  sources: SwellSource[];
}

export function swellEnergy(spot: Spot, p?: ForecastPoint): SwellEnergy | null {
  if (!p || p.result.available === false || p.cond.wave_status === "missing") return null;
  const { trains } = p.cond;
  if (!trains.length && p.cond.wave_status !== "available") return null;
  let kj = 0, variance = 0;
  const sources: SwellSource[] = [];
  for (const train of trains) {
    if (train.hs === 0) continue;
    if (train.hs < 0 || train.tp <= 0 || !Number.isFinite(train.hs + train.tp + train.dp)) return null;
    // The model blend and any buoy correction are already in train.hs.
    const a = assessTrain(spot, train);
    const energy = KJ_PER_M2_S * a.usable_energy * train.tp;
    if (!Number.isFinite(energy) || energy < 0) return null;
    variance += train.hs ** 2;
    kj += energy;
    sources.push({ train, label: "", kj: energy, share: 0, exposure: a.angle_weight * a.reach, shelter: a.shadowed_by });
  }
  // Rank swells at this hour only. A wind sea can supply the most energy
  // without being called the primary swell. Model partitions can swap order.
  sources.sort((a, b) => b.kj - a.kj || b.train.hs - a.train.hs);
  let rank = 0;
  for (const s of sources) {
    s.share = kj > 0 ? s.kj / kj : 0;
    s.label = p.cond.combinedSea ? "Combined sea" : s.train.kind === "windsea" ? "Wind sea"
      : ["Primary", "Secondary", "Tertiary"][rank++] ?? "Swell";
  }
  return { kj, hs: Math.sqrt(variance), sources };
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export function energyNumber(kj?: number | null): string {
  if (kj == null || !Number.isFinite(kj) || kj < 0) return "—";
  return kj > 0 && kj < 1 ? "<1" : integer.format(kj);
}

export function energyLabel(kj?: number | null): string {
  const value = energyNumber(kj);
  return value === "—" ? value : value + " kJ";
}

export interface SwellHour {
  t: number;
  point?: ForecastPoint;
  energy: SwellEnergy | null;
}

/** Keep the real hourly spacing, including a gap and both 1 AMs on a fall-back day. */
export function swellHours(spot: Spot, points: readonly ForecastPoint[], start: number, end: number): SwellHour[] {
  const byTime = new Map<number, ForecastPoint>();
  for (const p of points) {
    const t = Date.parse(p.valid_time);
    if (t >= start && t <= end) byTime.set(t, p);
  }
  return Array.from({ length: 1 + Math.floor((end - start) / HOUR_MS) }, (_, i) => {
    const t = start + i * HOUR_MS, point = byTime.get(t);
    return { t, point, energy: swellEnergy(spot, point) };
  });
}
