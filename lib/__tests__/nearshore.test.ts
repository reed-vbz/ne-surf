import { describe, expect, it } from "vitest";
import { attachK2 } from "../nearshore";
import { summarizeSwell, assessTrain } from "../quality/swellMatch";
import type { Spot, SwellTrain } from "../quality/types";

const spot = {
  id: "test", swell: { window: { from_deg: 60, to_deg: 180 }, ideal_deg: 110, angle_tolerance_deg: 30,
    min_height_m: 0.5, ideal_height_m: 1.5, max_height_m: 3, min_period_s: 6, ideal_period_s: 10 },
  shadow_sectors: [{ from_deg: 150, to_deg: 200, attenuation: 0.9, by: "Cape Test" }],
} as unknown as Spot;

const rec = (trains: Array<Partial<SwellTrain> & { k2: number }>) => ({
  hour: 0, valid_time: "2026-11-27T00:00:00Z", hs_eq_m: 0, face_m: 0,
  trains: trains.map((t) => ({ kind: "swell" as const, hs: 1, tp: 10, dp: 110, ...t })),
});

describe("attachK2", () => {
  it("matches by kind, then nearest period/direction", () => {
    const trains: SwellTrain[] = [
      { hs: 1.2, tp: 12, dp: 100, kind: "swell" },
      { hs: 0.8, tp: 5, dp: 60, kind: "windsea" },
      { hs: 0.4, tp: 8, dp: 170, kind: "swell" },
    ];
    const out = attachK2(trains, rec([
      { tp: 8, dp: 170, k2: 0.1 }, { tp: 12, dp: 100, k2: 0.9 }, { kind: "windsea", tp: 5, dp: 60, k2: 0.6 },
    ]));
    expect(out.map((t) => t.k2)).toEqual([0.9, 0.6, 0.1]);
  });
  it("leaves trains untouched without a nearshore record", () => {
    const t: SwellTrain[] = [{ hs: 1, tp: 10, dp: 110, kind: "swell" }];
    expect(attachK2(t, null)).toBe(t);
  });
  it("does not force a match onto a very different train", () => {
    const out = attachK2([{ hs: 1, tp: 14, dp: 20, kind: "swell" }], rec([{ tp: 6, dp: 180, k2: 0.2 }]));
    expect(out[0].k2).toBeUndefined();
  });
});

describe("ray-traced reach", () => {
  it("replaces the hand-set shadow sectors when K² is present", () => {
    const hand = assessTrain(spot, { hs: 1, tp: 10, dp: 170, kind: "swell" });
    expect(hand.reach).toBeLessThan(0.5);   // the fan of rays, mostly inside the hand-set sector
    const rays = assessTrain(spot, { hs: 1, tp: 10, dp: 170, kind: "swell", k2: 0.7 });
    expect(rays.reach).toBeCloseTo(0.7);
    expect(rays.shadowed_by).toBeNull();
    const blocked = assessTrain(spot, { hs: 1, tp: 10, dp: 170, kind: "swell", k2: 0.05 });
    expect(blocked.shadowed_by).toBe("Cape Test");
  });
  it("gives a physical height only when every train carries K²", () => {
    const withK = summarizeSwell(spot, [{ hs: 2, tp: 10, dp: 110, kind: "swell", k2: 0.25 }]);
    expect(withK.physical_hs_m).toBeCloseTo(1.0);
    const without = summarizeSwell(spot, [{ hs: 2, tp: 10, dp: 110, kind: "swell" }]);
    expect(without.physical_hs_m).toBeNull();
  });
  it("caps focusing", () => {
    expect(assessTrain(spot, { hs: 1, tp: 10, dp: 110, kind: "swell", k2: 9 }).reach).toBe(1.6);
  });
});
