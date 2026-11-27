import { describe, expect, it } from "vitest";
import { HUMAN_M, PROFILE, waveProfile, type WaveProfileInput } from "../waveProfile";
import { hourlySeries } from "../hourly";
import { scoreSpot } from "../quality/score";
import type { Conditions } from "../quality/types";
import { SPOTS } from "../spots";

const input: WaveProfileInput = { faceFt: 5.6, tpS: 6, wind: "onshore", windKts: 17,
  nearshore: { xi: .18, breaker: "spilling", shape: .6, method: "komar-gaughan+crm" } };

describe("forecast-linked wave profile", () => {
  it("keeps the wave and person on one vertical scale at all displayed heights", () => {
    for (const faceFt of [0,.1,.5,2,5.6,10,20,40]) {
      const v = waveProfile({ ...input, faceFt });
      expect(v.waveHeight / v.humanHeight).toBeCloseTo(faceFt * .3048 / HUMAN_M, 8);
      expect(PROFILE.troughY - v.crestY).toBeCloseTo(v.waveHeight, 2);
      expect(v.crestY).toBeGreaterThan(32);
    }
  });
  it("does not turn long-period offshore swell into a barrel over a spilling bottom", () => {
    const offshore = waveProfile({ ...input, tpS: 18, wind: "offshore", windKts: 20 });
    expect(offshore.breaker).toBe("spilling");
    expect(offshore.surfacePath).toBe(waveProfile(input).surfacePath);
    expect(offshore.roughness).toBeLessThan(waveProfile(input).roughness);
  });
  it("uses a plunging profile only when supplied by the nearshore model", () => {
    const v = waveProfile({ ...input, nearshore: { xi: 1.1, breaker: "plunging", shape: 1, method: "komar-gaughan+crm" } });
    expect(v.breaker).toBe("plunging");
    expect(v.surfacePath).not.toBe(waveProfile(input).surfacePath);
    expect(v.foamPath).not.toBe("");
  });
  it("does not draw a breaking lip on a surging wave", () => {
    const v = waveProfile({ ...input, nearshore: { xi: 4, breaker: "surging", shape: .4, method: "komar-gaughan+crm" } });
    expect(v.breaker).toBe("surging");
    expect(v.foamPath).toBe("");
  });
  it("does not invent shape when slope is unavailable, even in ideal offshore wind", () => {
    const v = waveProfile({ ...input, tpS: 18, wind: "offshore", nearshore: null });
    expect(v.breaker).toBe("unknown");
    expect(v.label).toBe("Shape uncertain");
    expect(v.foamPath).toBe("");
  });
  it("preserves flat conditions and distinguishes missing height", () => {
    const flat = waveProfile({ ...input, faceFt: 0 });
    expect(flat.flat).toBe(true); expect(flat.waveHeight).toBe(0); expect(flat.foamPath).toBe("");
    for (const faceFt of [NaN, Infinity,-1]) {
      const v = waveProfile({ ...input, faceFt });
      expect(v.available).toBe(false); expect(v.flat).toBe(false); expect(v.label).toBe("Wave unavailable");
      expect(v.surfacePath).not.toMatch(/NaN|Infinity/);
    }
  });
  it("does not label unavailable wind as calm or animate an unknown period", () => {
    const v = waveProfile({ ...input, windKts: null, tpS: null });
    expect(v.surface).toBe("Wind unavailable"); expect(v.duration).toBeNull();
    expect(v.waveHeight).toBe(waveProfile(input).waveHeight);
  });
  it("retains the selected hour's modeled breaker in the drawer data", () => {
    const spot = SPOTS.find(s => s.id === "wells-me")!;
    const cond: Conditions = { trains: [{hs:1.4,tp:12,dp:spot.swell.ideal_deg,kind:"swell"}], wind:null,tide:null,bathy:{slope_tan:.015,quality:"ok"} };
    const result = scoreSpot(spot,cond);
    const h = hourlySeries([{hour:0,valid_time:"2026-09-23T16:00:00Z",cond,result}],"2026-09-23")[0];
    expect(h.nearshore).toEqual(result.nearshore);
    expect(h.faceFt).toBe(result.face_ft);
    expect(h.hour).toBe(12);
    expect(waveProfile({...input, faceFt:h.faceFt, nearshore:h.nearshore}).breaker).toBe(result.nearshore.breaker);
  });
});
