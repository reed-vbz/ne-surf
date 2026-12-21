import { describe, expect, it } from "vitest";
import { FACE_CALIBRATION, breakingHeightM, breakerType, faceCalibration, iribarren, nearshore, shapeFactor } from "../quality/breaking";

describe("breaking", () => {
  it("Komar-Gaughan: 1.5 m @ 10 s breaks around 2.1 m", () => {
    expect(breakingHeightM(1.5, 10)).toBeCloseTo(2.14, 1);
    expect(breakingHeightM(1, 8)).toBeCloseTo(1.42, 1);
    expect(breakingHeightM(0, 8)).toBe(0);
  });
  it("Iribarren classifies a flat beach as spilling and a steep reef as plunging", () => {
    const flat = iribarren(0.01, 1.5, 10)!, steep = iribarren(0.08, 1.5, 10)!;
    expect(breakerType(flat)).toBe("spilling");
    expect(breakerType(steep)).toBe("plunging");
    expect(shapeFactor(steep)).toBeGreaterThan(shapeFactor(flat));
  });
  it("reported faces sit below Komar-Gaughan, most for wind sea (fit to Surfline + NWS surf zone, NH, 2026-10-11)", () => {
    const seedCal = { seed: { a: 0.2, b: 0.05, lo: 0.4, hi: 0.8 }, fitted: [], min_pairs: 10, min_days: 7 };
    expect(faceCalibration(5, seedCal)).toBeCloseTo(0.45, 5);
    expect(faceCalibration(7, seedCal)).toBeCloseTo(0.55, 5);
    expect(faceCalibration(12, seedCal)).toBe(0.8);
    expect(faceCalibration(3, seedCal)).toBeGreaterThanOrEqual(0.4);
    // 1.5 m at 7 s E wind sea (Tue 2026-10-13 at The Wall): 6.1 ft before, Surfline 3-4 ft, NWS 3 ft
    expect(nearshore(1.5, 7, { slope_tan: 0.012, quality: "ok" }, 1, seedCal).face_m * 3.281).toBeGreaterThan(3.0);
    expect(nearshore(1.5, 7, { slope_tan: 0.012, quality: "ok" }, 1, seedCal).face_m * 3.281).toBeLessThan(4.0);
    // 1.3 m at 5 s S wind sea (Fri 2026-10-16): Surfline 1-2 ft, NWS 2 ft
    expect(nearshore(1.3, 5, { slope_tan: 0.012, quality: "ok" }, 1, seedCal).face_m * 3.281).toBeLessThan(2.5);
    // live calibration file stays within valid bounds
    for (const tp of [3, 5, 7, 10, 12, 16]) {
      const k = faceCalibration(tp);
      expect(k).toBeGreaterThanOrEqual(0.3);
      expect(k).toBeLessThanOrEqual(1.2);
    }
    // a fitted bin with enough evidence replaces the seed for its period range only
    const cal = { seed: { a: 0.2, b: 0.05, lo: 0.4, hi: 0.8 }, fitted: [{ tp_lo: 5.5, tp_hi: 7.5, k: 0.7, n: 12, days: 8 }, { tp_lo: 7.5, tp_hi: 9.5, k: 0.9, n: 3, days: 2 }], min_pairs: 10, min_days: 7 };
    expect(faceCalibration(6, cal)).toBe(0.7);
    expect(faceCalibration(8, cal)).toBeCloseTo(0.6, 5);
    // the spilling floor no longer halves a CRM-flat beach
    expect(shapeFactor(0.1)).toBeCloseTo(0.7, 5);
    expect(shapeFactor(0.3)).toBeCloseTo(1, 5);
  });
  it("falls back to shoaling_factor without bathymetry", () => {
    const n = nearshore(1.5, 10, null, 1.2);
    expect(n.method).toBe("shoaling_factor");
    expect(n.face_m).toBeCloseTo(breakingHeightM(1.5, 10) * faceCalibration(10) * 1.2, 5);
    expect(nearshore(1.5, 10, { slope_tan: 0.02, quality: "ok" }).method).toBe("komar-gaughan+crm");
  });
});

describe("experimental period transitions", () => {
  it.each([5.5, 7.5, 9.5, 11.5])("keeps face heights continuous around %s seconds", edge => {
    const height = (tp: number) => nearshore(1.7, tp, null, 1, { ...FACE_CALIBRATION, smoothTransitions: true }).face_m;
    const middle = height(edge);
    expect(Math.abs(height(edge - 0.01) - middle) / middle).toBeLessThan(0.01);
    expect(Math.abs(height(edge + 0.01) - middle) / middle).toBeLessThan(0.01);
  });

  it("uses the seed for an under-sampled neighbor, with no overshoot", () => {
    const cal = { smoothTransitions: true, seed: { a: 0.5, b: 0, lo: 0.4, hi: 0.8 }, fitted: [
      { tp_lo: 0, tp_hi: 7.5, k: 0.9, n: 12, days: 8 },
      { tp_lo: 7.5, tp_hi: 99, k: 1.2, n: 15, days: 2 },
    ], min_pairs: 10, min_days: 7 };
    expect(faceCalibration(7.5, { ...cal, smoothTransitions: false })).toBe(0.5);
    expect(faceCalibration(7, cal)).toBe(0.9);
    expect(faceCalibration(7.5, cal)).toBeCloseTo(0.7);
    expect(faceCalibration(8, cal)).toBe(0.5);
    const samples = Array.from({ length: 101 }, (_, i) => faceCalibration(7 + i / 100, cal));
    expect(samples).toEqual([...samples].sort((a, b) => b - a));
  });
});
