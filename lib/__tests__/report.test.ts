import { describe, expect, it } from "vitest";
import { buildReport, componentWord, compass16, pointAt, trainsOf } from "@/lib/report";
import { forecastFor, type ForecastData } from "@/lib/forecast";
import { SPOTS } from "@/lib/spots";

const spot = SPOTS.find((s) => s.id === "fortunes-rocks-me")!;
// 18 hourly records from 2026-11-30 12Z: a SE windsea, then a W (offshore at Fortunes Rocks) wind
const rec = (h: number) => ({ hour: h, valid_time: new Date(Date.UTC(2026, 10, 30, 12 + h)).toISOString(), hs: 1.6, tp: 8, dp: 150,
  wind_speed: 8, wind_dir: h < 6 ? 140 : 280, swell1_hs: 1.4, swell1_tp: 8, swell1_dp: 150, wind_hs: 0.6, wind_tp: 4, wind_dp: 200 });
const series = Array.from({ length: 18 }, (_, h) => rec(h));
const data = { ww3: { index: { cycle: series[0].valid_time, steps: series }, spots: { spots: [{ id: spot.id, series }] } },
  hrrr: null, tides: {}, cal: null, bathy: { spots: {} } } as unknown as ForecastData;
const points = forecastFor(spot, data);

describe("break report", () => {
  it("has points to report on", () => { expect(points.length).toBeGreaterThan(10); });

  it("picks the hour nearest the clock, the first hour without one", () => {
    expect(pointAt(points, null)).toBe(0);
    expect(pointAt(points, Date.parse(points[7].valid_time) + 20 * 60_000)).toBe(7);
    expect(pointAt([], 0)).toBe(-1);
  });

  it("reports the picked hour with the engine's own score and reasons", () => {
    const r = buildReport(spot, points, Date.parse(points[8].valid_time))!;
    expect(r.idx).toBe(8);
    expect(r.ft).toBe(points[8].result.face_ft);
    expect(r.score).toBe(Math.round(points[8].result.score));
    expect(r.reasons).toEqual(points[8].result.reasons.slice(0, 3));
    expect(r.why.map((w) => w.label)).toEqual(["Size", "Period", "Direction", "Wind", "Tide"]);
  });

  it("calls a west wind offshore at a southeast-facing beach, and a southeast one onshore", () => {
    expect(buildReport(spot, points, Date.parse(points[10].valid_time))!.wind!.rel).toBe("offshore");
    expect(buildReport(spot, points, Date.parse(points[1].valid_time))!.wind!.rel).toBe("onshore");
  });

  it("starts the chart at `from` and marks local midnights", () => {
    const r = buildReport(spot, points, null, { from: Date.parse(points[10].valid_time), span: 10 })!;
    expect(r.hours[0].i).toBe(10);
    expect(r.hours.length).toBeLessThanOrEqual(10);
    // 2026-12-01 05Z is midnight in New York
    expect(r.hours.find((h) => h.dayStart)?.t).toBe(Date.parse("2026-12-01T05:00:00Z"));
  });

  it("says nothing about spread, rip risk or nearshore height without the second opinions", () => {
    const r = buildReport(spot, points, null)!;
    expect(r.spreadFt).toBeNull(); expect(r.rip).toBeNull(); expect(r.nearshore).toBeNull(); expect(r.confidence).toBeNull();
  });

  it("reads GEFS spread and NWPS rip risk when they exist", () => {
    const iso = points[4].valid_time;
    const second = { gefs: { cycle: "", generated_at: "", spots: { [spot.id]: [{ t: iso, lead_h: 4, hs_spread: 0.3 }] } },
      nwps: { cycle: "", generated_at: "", spots: { [spot.id]: { series: [{ t: iso, hs_5m: 0.9, tp_5m: 9, rip_prob_5m: 72 }] } } } } as never;
    const r = buildReport(spot, points, Date.parse(iso), { second })!;
    expect(r.spreadFt).toBeCloseTo(0.98, 1);
    expect(r.rip).toMatchObject({ pct: 72, word: "High" });
    expect(r.nearshore?.contour).toBe("5 m depth");
    expect(r.sources).toContain("GEFS spread");
  });

  it("orders swell trains by energy and gives each its share", () => {
    const t = trainsOf([{ hs: 0.6, tp: 4, dp: 200, kind: "windsea" }, { hs: 0.5, tp: 12, dp: 150, kind: "swell" }]);
    expect(t[0].kind).toBe("swell"); expect(t[0].primary).toBe(true);
    expect(t[0].share + t[1].share).toBeCloseTo(1, 5);
  });

  it("words compass points and score components", () => {
    expect(compass16(0)).toBe("N"); expect(compass16(161)).toBe("SSE"); expect(compass16(-10)).toBe("N");
    expect(componentWord(0.9).word).toBe("Ideal"); expect(componentWord(0.1).word).toBe("Against it");
  });
});

describe("forecast continuity", () => {
  it("keeps a late selection inside a shorter chart", () => {
    const t = Date.parse(points[16].valid_time);
    const result = buildReport(spot, points, t, {from: Date.parse(points[0].valid_time), span: 5})!;
    expect(result.hours.some(h=>h.t===t)).toBe(true);
  });
  it("does not present a finished daylight window as upcoming", () => {
    const from=Date.parse(points[15].valid_time);
    expect(buildReport(spot, points, from, {from})!.days).toEqual([]);
  });
});
