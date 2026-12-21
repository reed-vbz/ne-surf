import { describe, expect, it } from "vitest";
import fit from "../../data/break-fit.json";
import { faceRangeLabel, roundHeight } from "../display";
import { SPOTS } from "../spots";
import { scoreSpot, FACE_CALIBRATION, type Conditions } from "../quality";

const wall = SPOTS.find(s => s.id === "the-wall-nh")!;
const wave = (hs: number, tp: number, dp: number): Conditions => ({
  trains: [{ hs, tp, dp, kind: "swell" }], wind: null, tide: null,
});

describe("surf face estimates", () => {
  it("replays The Wall's December 14 cycle without importing its comparison ranges", () => {
    for (const [hs, tp, dp, expected] of [
      [1.33, 5.34, 157.45, 1.20],
      [2.05, 11.89, 141.71, 3.16],
      [1.865, 10.99, 134.77, 2.83],
    ]) {
      const c = wave(hs, tp, dp);
      const result = scoreSpot(wall, c);
      expect(result.face_ft).toBeCloseTo(expected, 1);
      expect(result.faceBasis).toBe("local");
      expect(result.score).toBe(scoreSpot(wall, c, FACE_CALIBRATION).score);
    }
  });
  it("replays Rye Rocks and The Wall at the same Dec 16, 2026 11 AM ET swell", () => {
    const c = wave(1.815, 10.95, 131.82);
    const reef = SPOTS.find(s => s.id === "rye-rocks-nh")!;
    const rye = scoreSpot(reef, c);
    expect(rye.faceBasis).toBe("regional");
    expect(rye.usable_hs_m).toBeCloseTo(scoreSpot(wall, c).usable_hs_m, 6);
    expect(roundHeight(rye.face_ft)).toBe(3.5);
    expect(roundHeight(scoreSpot(wall, c).face_ft)).toBe(3);
  });

  it("keeps the regional scale across every break, including above the local fit limit", () => {
    const neutral = { ...FACE_CALIBRATION, fitted: [], seed: { a: 1, b: 0, lo: 1, hi: 1 } };
    const factors: Record<string, number> = fit.factors;
    for (const spot of SPOTS) {
      const c = (hs: number) => wave(hs, 13, spot.swell.ideal_deg);
      const raw = (hs: number) => scoreSpot(spot, c(hs), neutral).face_ft;
      const atLimit = (fit.maxRawFt / raw(1)) ** 1.25;
      const face = (hs: number) => scoreSpot(spot, c(hs)).face_ft;
      const local = factors[spot.id] ?? fit.beach;
      expect(face(atLimit)).toBeCloseTo(fit.maxRawFt * local, 6);
      expect(face(atLimit * 2) - face(atLimit)).toBeCloseTo((raw(atLimit * 2) - fit.maxRawFt) * fit.beach, 6);
      expect(face(atLimit - 0.00001)).toBeCloseTo(face(atLimit + 0.00001), 3);
      expect(face(0)).toBe(0);
    }
  });
  it("uses component face heights for both range ends, including above the calibration sample", () => {
    const c = wave(2.05, 11.89, 141.71);
    c.blend = {gfs_hs: 2.3, ecmwf_hs: 1.8, factor: 2.05/2.3};
    const result = scoreSpot(wall,c);
    expect(result.faceRange?.lo).toBeCloseTo(scoreSpot(wall,wave(1.8,11.89,141.71)).face_ft,6);
    expect(result.faceRange?.hi).toBeCloseTo(scoreSpot(wall,wave(2.3,11.89,141.71)).face_ft,6);
    expect(faceRangeLabel(result.faceRange,"ft")).toBe("Models 3–3.5 ft");
    expect(faceRangeLabel(result.faceRange,"m")).toBe("Models 0.9–1.1 m");
    expect(faceRangeLabel({lo:1.99,hi:2.01},"ft")).toBeNull();
    expect(scoreSpot(wall,wave(1,9,134)).faceRange).toBeUndefined();
  });
  it("keeps height continuous through former period cutoffs and growing through larger seas", () => {
    for(const spot of SPOTS){
      for(const tp of [5.5,7.5,9.5,11.5]){
        const at=(t:number)=>scoreSpot(spot,wave(1,t,spot.swell.ideal_deg)).face_ft;
        expect(Math.abs(at(tp+0.001)-at(tp-0.001))).toBeLessThan(0.01);
      }
      const heights = [0.1,0.5,1,2,3,4,6].map(h=>scoreSpot(spot,wave(h,11,spot.swell.ideal_deg)).face_ft);
      expect(heights.every((x,i)=>Number.isFinite(x) && (i===0 || x>heights[i-1]))).toBe(true);
    }
  });
});
