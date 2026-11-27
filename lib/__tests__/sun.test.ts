import { describe, expect, it } from "vitest";
import { sunTimes } from "../sun";
import { bestWindow, isDaylight, type ForecastPoint } from "../forecast";

// references: api.sunrise-sunset.org (NOAA-based), fetched 2026-09-29
describe("sunTimes", () => {
  it("matches Boston on 2026-09-29 within 3 min", () => {
    const s = sunTimes("2026-09-29", 42.3601, -71.0589)!;
    expect(Math.abs(s.rise - Date.parse("2026-09-29T10:38:01Z"))).toBeLessThan(180_000);
    expect(Math.abs(s.set - Date.parse("2026-09-29T22:30:55Z"))).toBeLessThan(180_000);
  });
  it("matches Portland ME at the winter solstice within 3 min", () => {
    const s = sunTimes("2026-12-21", 43.66, -70.25)!;
    expect(Math.abs(s.rise - Date.parse("2026-12-21T12:09:38Z"))).toBeLessThan(180_000);
    expect(Math.abs(s.set - Date.parse("2026-12-21T21:08:40Z"))).toBeLessThan(180_000);
  });
});

describe("bestWindow with a location", () => {
  const loc = { lat: 43.0, lon: -70.8 };
  const mk = (iso: string, score: number, face = 2): ForecastPoint => ({ hour: 0, valid_time: iso, cond: { trains: [], wind: null, tide: null },
    result: { score, band: "fair", color: "yellow" as const, face_ft: face, face_m: face / 3.28084, components: { swell_angle: 1, swell_size: 1, swell_period: 1, wind: 1, tide: 1 }, dominant: null, usable_hs_m: 1, nearshore: { xi: null, breaker: "unknown", shape: 1, method: "x" }, reasons: [] } });
  it("keeps the best window in daylight", () => {
    // 04Z = midnight EDT (night, higher score) vs 17Z = 1 PM EDT (day)
    expect(isDaylight(Date.parse("2026-09-29T04:00:00Z"), loc)).toBe(false);
    expect(isDaylight(Date.parse("2026-09-29T17:00:00Z"), loc)).toBe(true);
    expect(bestWindow([mk("2026-09-29T04:00:00Z", 50), mk("2026-09-29T17:00:00Z", 30)], loc)!.valid_time).toBe("2026-09-29T17:00:00Z");
  });
  it("breaks ties by the bigger surf, and falls back to night when there is no daylight hour", () => {
    expect(bestWindow([mk("2026-09-29T15:00:00Z", 30, 2), mk("2026-09-29T17:00:00Z", 30, 3)], loc)!.valid_time).toBe("2026-09-29T17:00:00Z");
    expect(bestWindow([mk("2026-09-29T04:00:00Z", 10)], loc)!.valid_time).toBe("2026-09-29T04:00:00Z");
  });
});
