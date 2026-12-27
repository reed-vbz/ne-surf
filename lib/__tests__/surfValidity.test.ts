import { describe, expect, it } from "vitest";
import { currentWaves, olderWaves, surfInputsPending, usableSurf } from "../surfValidity";
import type { LoadedData } from "../useForecastData";
import type { Ww3Index } from "../forecastInputs";
import { feedDays } from "@/components/feed/model";

const h = 3600000, now = Date.parse("2026-12-27T07:00:00Z");
const iso = (age: number) => new Date(now - age*h).toISOString();
const index = {cycle:iso(7), generated_at:iso(3)} as Ww3Index;
const data = {ww3:{index}, cal:{generated_at:iso(2)}, hrrr:{index:{cycle:iso(7)}}, tides:{}, stale:false} as unknown as LoadedData;

describe("forecast carryover", () => {
  it("waits only for the scoring inputs at the selected break and settles on missing tides", () => {
    const first = { ...data, loading: true, tidesPending: true };
    expect(surfInputsPending(first, "local")).toBe(true);
    const wind = { ...first, loading: false };
    expect(surfInputsPending(wind, "local")).toBe(true);
    const tides = { local: { id: "local", kind: "reference", hilo: [], series: [], latest_obs: null } };
    expect(surfInputsPending({ ...first, tides }, "local")).toBe(true);
    expect(surfInputsPending({ ...wind, tides }, "local")).toBe(false);
    expect(surfInputsPending({ ...wind, tides }, "remote")).toBe(true);
    expect(surfInputsPending({ ...wind, tidesPending: false }, "remote")).toBe(false);
    expect(surfInputsPending({ ...wind, ww3: null }, "remote")).toBe(false);
  });
  it("expires the old model even when just republished, or on a failed offline wake", () => {
    expect(currentWaves({...index,cycle:iso(19)},now)).toBe(false);
    expect(currentWaves({...index,generated_at:iso(13)},now)).toBe(false);
    expect(currentWaves({...index,cycle:iso(-1)},now)).toBe(false);
    expect(usableSurf(data,now)).toBe(data);
    expect(usableSurf(data,now+2*h)).toMatchObject({ww3:{index},hrrr:null});
    expect(usableSurf(data,now+10*h)).toMatchObject({ww3:null, cal:null, ecmwf:null, stale:true, tides:{}});
  });
  it("does not regress to an older cached cycle or build", () => {
    expect(olderWaves(index,{...index,cycle:iso(13),generated_at:iso(0)})).toBe(true);
    expect(olderWaves(index,{...index,generated_at:iso(4)})).toBe(true);
    expect(olderWaves(index,{...index,cycle:iso(1),generated_at:iso(0)})).toBe(false);
  });
  it("retains an exact seven-day map stop on an eighth local date", () => {
    expect(feedDays(now, undefined, "America/New_York", true)).toHaveLength(7);
    expect(feedDays(now,now+168*h,"America/New_York",true).at(-1)).toContain(now+168*h);
    expect(feedDays(now,now+170*h,"America/New_York",true)).toHaveLength(7);
  });
});
