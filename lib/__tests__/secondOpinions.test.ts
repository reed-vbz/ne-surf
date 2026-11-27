import { describe, expect, it } from "vitest";
import { confidence, gefsSpread, nearestRow, nwpsNearshore, type GefsSpots, type NwpsSpots } from "@/lib/secondOpinions";

const nwps: NwpsSpots = {
  generated_at: "",
  offices: { box: { cycle: "2026-11-26T00:00:00Z" } },
  missing: ["ruggles-ri"],
  spots: {
    "hampton-beach-nh": {
      points: { "5m": { office: "box", cycle: "2026-11-26T00:00:00Z", lat: 42.9105, lon: -70.804, dist_km: 0.48 } },
      series: [
        { t: "2026-11-26T00:00:00Z", hs_5m: 0.73, tp_5m: 8.95, rip_prob_5m: 90.7, hs_20m: 0.647, runup_20m: 0.41 },
        { t: "2026-11-26T01:00:00Z", hs_5m: null, hs_20m: 0.631, tp_20m: 8.9 },
      ],
    },
  },
};
const gefs: GefsSpots = {
  cycle: "2026-11-26T18:00:00Z", generated_at: "",
  spots: { "hampton-beach-nh": [{ t: "2026-11-26T18:00:00Z", lead_h: 0, hs_spread: 0.1 }, { t: "2026-11-27T00:00:00Z", lead_h: 6, hs_spread: 0.12 }] },
};

describe("NWPS nearshore", () => {
  it("prefers the 5 m contour and falls back to 20 m", () => {
    expect(nwpsNearshore(nwps, "hampton-beach-nh", "2026-11-26T00:20:00Z")).toMatchObject({ hs_m: 0.73, contour: "5m", rip_prob: 90.7 });
    expect(nwpsNearshore(nwps, "hampton-beach-nh", "2026-11-26T01:00:00Z")).toMatchObject({ hs_m: 0.631, contour: "20m" });
  });
  it("returns null off the end of the run or for uncovered spots", () => {
    expect(nwpsNearshore(nwps, "hampton-beach-nh", "2026-11-26T03:00:00Z")).toBeNull();
    expect(nwpsNearshore(nwps, "ruggles-ri", "2026-11-26T00:00:00Z")).toBeNull();
    expect(nearestRow([], "2026-11-26T00:00:00Z", 60)).toBeNull();
  });
});

describe("GEFS spread", () => {
  it("matches six-hourly rows within three hours", () => {
    expect(gefsSpread(gefs, "hampton-beach-nh", "2026-11-26T22:00:00Z")?.hs_spread).toBe(0.12);
    expect(gefsSpread(gefs, "hampton-beach-nh", "2026-11-27T04:00:00Z")).toBeNull();
    expect(gefsSpread(null, "hampton-beach-nh", "2026-11-27T00:00:00Z")).toBeNull();
  });
});

describe("confidence", () => {
  it("is high when the models agree and the spread is small, centred on the served Hs", () => {
    const c = confidence(1.5, { gfs: 1.5, ecmwf: 1.55, spread: 0.1 })!;
    expect(c.level).toBe("high");
    expect(c.lo_m).toBeCloseTo(1.4); expect(c.hi_m).toBeCloseTo(1.6);
  });
  it("drops with a wide spread or GFS/ECMWF disagreement and says why", () => {
    const wide = confidence(0.9, { spread: 0.59 })!;
    expect(wide.level).toBe("low"); expect(wide.reasons[0]).toMatch(/spread/);
    const split = confidence(1.6, { gfs: 2.0, ecmwf: 1.2, spread: 0.1 })!;
    expect(split.level).toBe("medium"); expect(split.reasons.join()).toMatch(/ECMWF/);
    expect(split.lo_m).toBeCloseTo(1.2); expect(split.hi_m).toBeCloseTo(2.0);
  });
  it("does not call flat days uncertain, and needs at least one second opinion", () => {
    expect(confidence(0.2, { gfs: 0.2, ecmwf: 0.15, spread: 0.05 })!.level).toBe("high");
    expect(confidence(1.0, {})).toBeNull();
    expect(confidence(1.0, { gfs: 1.0 })).toBeNull();
    expect(confidence(null, { spread: 0.1 })).toBeNull();
  });
});
