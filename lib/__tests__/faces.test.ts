// The three faces (lib/faces.ts): how a link names one, which layers each starts with, and the shared clock's steps.
import { describe, expect, it } from "vitest";
import { faceFromSearch, faceLayers, forecastStepMs, roundHour } from "../faces";

describe("faceFromSearch", () => {
  it("reads ?face=, honours the old ?snow=1 link, and defaults to Surf", () => {
    expect(faceFromSearch(new URLSearchParams("face=weather"))).toBe("weather");
    expect(faceFromSearch(new URLSearchParams("snow=1&m=loon"))).toBe("snow");
    expect(faceFromSearch(new URLSearchParams("face=snow&snow=1"))).toBe("snow");
    expect(faceFromSearch(new URLSearchParams("face=moon"))).toBe("surf");
    expect(faceFromSearch(new URLSearchParams(""))).toBe("surf");
    expect(faceFromSearch(null)).toBe("surf");
  });
});

describe("faceLayers", () => {
  it("starts exactly one layer per face, and never the radar (it comes on only when the viewer turns it on)", () => {
    expect(faceLayers("surf")).toEqual({ swell: true, snow: false, radar: false, wind: false, temp: false });
    expect(faceLayers("snow")).toEqual({ swell: false, snow: true, radar: false, wind: false, temp: false });
    expect(faceLayers("weather")).toEqual({ swell: false, snow: false, radar: false, wind: true, temp: false });
  });
});

describe("the shared clock", () => {
  it("steps an hour with snow on screen and three hours without", () => {
    expect(forecastStepMs(true)).toBe(3_600_000);
    expect(forecastStepMs(false)).toBe(3 * 3_600_000);
  });
  it("rounds a scrubbed time to the nearest whole hour", () => {
    const h = Date.UTC(2026, 9, 15, 14);
    expect(roundHour(h + 29 * 60_000)).toBe(h);
    expect(roundHour(h + 31 * 60_000)).toBe(h + 3_600_000);
  });
});
