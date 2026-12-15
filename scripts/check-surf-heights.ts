/**
 * Compare saved, matched face estimates against independent time-stamped
 * face-height ranges. No fetching, fitting, or changes to served coefficients.
 * npx tsx scripts/check-surf-heights.ts snapshots.jsonl
 * Each line is {spot, published, valid, cond, lo_ft, hi_ft} with forecastFor's
 * Conditions saved at publication and the observed range at that valid UTC
 * hour. One forecast run per spot and hour. Use a separate file per source.
 * Never substitute daily summaries, offshore Hs, or forecasts for observations.
 */
import { readFileSync } from "node:fs";
import { SPOTS } from "@/lib/spots";
import { FACE_CALIBRATION } from "@/lib/quality/breaking";
import { scoreSpot } from "@/lib/quality/score";
import type { Conditions } from "@/lib/quality/types";

interface Sample {
  spot: string; published: string; valid: string; cond: Conditions; lo_ft: number; hi_ft: number;
}
const variants = {
  current: undefined,
  legacy: FACE_CALIBRATION,
  smooth: { ...FACE_CALIBRATION, smoothTransitions: true },
  seed: { ...FACE_CALIBRATION, fitted: [] },
};
const seen = new Set<string>();
const results = new Map<string, { count: number; within: number; high: number; low: number }>();
const rows = readFileSync(process.argv[2], "utf8").split(/\r?\n/).filter(row => row.trim());
if (!rows.length) throw new Error("No matched observations");
for (const line of rows) {
  const { spot, published, valid, cond, lo_ft, hi_ft }: Sample = JSON.parse(line);
  const s = SPOTS.find(x => x.id === spot);
  const t = Date.parse(valid);
  const key = spot + " " + t;
  if (!s || !published.endsWith("Z") || !valid.endsWith("Z") || !(Date.parse(published) < t)
    || !Number.isFinite(lo_ft) || !Number.isFinite(hi_ft) || lo_ft < 0 || hi_ft < lo_ft
    || cond.wave_status !== "available" || !Array.isArray(cond.trains)
    || !cond.trains.every(w => w.hs > 0 && w.tp > 0 && Number.isFinite(w.hs + w.tp + w.dp))) {
    throw new Error("Invalid comparison or missing forecast for " + key);
  }
  if (seen.has(key)) throw new Error("Duplicate observation for " + key);
  seen.add(key);
  for (const [name, cal] of Object.entries(variants)) {
    const ft = scoreSpot(s, cond, cal).face_ft;
    if (!Number.isFinite(ft)) throw new Error("Invalid estimate for " + key);
    const group = spot + " " + name;
    const total = results.get(group) ?? { count: 0, within: 0, high: 0, low: 0 };
    total.count++;
    if (ft >= lo_ft && ft <= hi_ft) total.within++;
    total.high += Math.max(0, ft - hi_ft);
    total.low += Math.max(0, lo_ft - ft);
    results.set(group, total);
  }
}
console.table([...results].map(([group, r]) => ({
  group, hours: r.count, within: r.within,
  meanOutsideFt: +((r.high + r.low) / r.count).toFixed(3),
  signedOutsideFt: +((r.high - r.low) / r.count).toFixed(3),
})));
