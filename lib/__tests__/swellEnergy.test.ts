import { describe, expect, it } from "vitest";
import { conditionsFor } from "@/lib/conditions";
import { HOUR_MS } from "@/lib/faces";
import { type ForecastPoint } from "@/lib/forecast";
import { scoreSpot, type Conditions, type Spot, type SwellTrain } from "@/lib/quality";
import { SPOTS, spotById } from "@/lib/spots";
import { energyLabel, swellEnergy, swellHours } from "@/lib/swellEnergy";

const wall = spotById("the-wall-nh")!;
const open: Spot = { ...wall, shadow_sectors: [] };
const start = Date.parse("2026-11-01T05:00:00Z");
const swell: SwellTrain = { kind: "swell", hs: 1, tp: 10, dp: 120 };
const wind: SwellTrain = { kind: "windsea", hs: 2, tp: 5, dp: 120 };
function point(trains: SwellTrain[], offset = 0, spot = open): ForecastPoint {
  const cond: Conditions = { trains, wave_status: "available", tide: null, wind: null };
  return { cond, hour: offset, valid_time: new Date(start + offset * HOUR_MS).toISOString(), result: scoreSpot(spot, cond) };
}

describe("energy in a one-metre crest over ten seconds", () => {
  it("uses component Hs in metres and peak period, never breaking face height", () => {
    const p = point([swell]);
    p.result.face_ft = 100;
    expect(swellEnergy(open, p)?.kj).toBeCloseTo(42);
    expect(swellEnergy(open, point([{ ...swell, hs: 2 }]))?.kj).toBeCloseTo(168);
    expect(swellEnergy(open, point([{ ...swell, tp: 20 }]))?.kj).toBeCloseTo(84);
  });

  it("adds unrounded partitions once, keeps wind sea separate and leaves the model untouched", () => {
    const p = point([swell, wind, { ...swell, hs: 0.5 }]);
    const before = structuredClone(p);
    const energy = swellEnergy(open, p)!;
    expect(energy.kj).toBeCloseTo(136.5);
    expect(energy.hs).toBeCloseTo(Math.sqrt(5.25));
    expect(energy.sources.map(s => s.label)).toEqual(["Wind sea", "Primary", "Secondary"]);
    expect(energy.sources.reduce((sum,s) => sum + s.share, 0)).toBeCloseTo(1);
    expect(p).toEqual(before);
  });

  it("weights actual break exposure, including named shadows and blocked directions", () => {
    const sheltered = { ...open, shadow_sectors: [{ from_deg: 70, to_deg: 170, attenuation: 0.6, by: "Headland" }] };
    const e = swellEnergy(sheltered, point([swell]))!;
    expect(e.kj).toBeCloseTo(42 * 0.4);
    expect(e.sources[0].shelter).toBe("Headland");
    const blocked = swellEnergy(open, point([{ ...swell, dp: 290 }]))!;
    expect(blocked.kj).toBe(0);
    expect(blocked.sources[0].share).toBe(0);
  });

  it("distinguishes missing, malformed, very small and calm readings", () => {
    expect(swellEnergy(open)).toBeNull();
    const p = point([]);
    expect(swellEnergy(open, p)).toEqual({kj: 0, hs: 0, sources: []});
    p.cond.wave_status = "missing";
    expect(swellEnergy(open, p)).toBeNull();
    const bad = point([swell]);
    bad.result.available = false;
    expect(swellEnergy(open, bad)).toBeNull();
    expect(swellEnergy(open, { ...bad, result: { ...bad.result, available: true }, cond: { ...bad.cond, trains: [{ ...swell, tp: NaN }] } })).toBeNull();
    expect([undefined, null, NaN, 0, 0.2, 3.7, 1008].map(energyLabel)).toEqual(["—", "—", "—", "0 kJ", "<1 kJ", "4 kJ", "1,008 kJ"]);
  });

  it("labels a model fallback without inventing individual swells or adding the combined reading twice", () => {
    const p = point([]);
    const base = { hour: 0, valid_time: p.valid_time, hs: 1, tp: 10, dp: 120 };
    const from = (r: typeof base) => {
      const cond = conditionsFor(open, p.valid_time, [r], undefined, null);
      return swellEnergy(open, { ...p, cond, result: scoreSpot(open, cond) })!;
    };
    expect(from(base).sources.map(s => s.label)).toEqual(["Combined sea"]);
    const split = { ...base, swell1_hs: 0.5, swell1_tp: 10, swell1_dp: 120 };
    expect(from(split).kj).toBeCloseTo(10.5);
    expect(from(split).sources.map(s => s.label)).toEqual(["Primary"]);
  });

  it("keeps both fall-back hours and a missing hour on the actual time axis", () => {
    const points = [point([swell]), point([wind], 1), point([swell], 3)];
    const hours = swellHours(open, points, start, start + HOUR_MS * 3);
    expect(hours.map(h => h.energy?.kj ?? null)).toEqual([42, 84, null, 42]);
    expect(hours.map(h => h.t)).toEqual([start, start + HOUR_MS, start + 2*HOUR_MS, start + 3*HOUR_MS]);
  });

  it("keeps every catalog break bounded by unshielded energy", () => {
    expect(SPOTS.length).toBeGreaterThan(0);
    for (const spot of SPOTS) {
      const e = swellEnergy(spot, point([swell, wind], 0, spot))!;
      expect(e.kj).toBeGreaterThanOrEqual(0);
      expect(e.kj).toBeLessThanOrEqual(126.00001);
      expect(e.sources.every(s => s.share >= 0 && s.share <= 1)).toBe(true);
    }
  });
});
