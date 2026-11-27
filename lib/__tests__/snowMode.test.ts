import { describe, expect, it } from "vitest";
import { clampSnowTime, swellLayer, initialSnowTime, isEmptySnowRun, mountainBounds, snowPlayNext, snowRunRange, HOUR_MS } from "@/components/map/snowMode";
import type { SnowIndex } from "@/lib/snow";

const index = { origin: "2026-10-13T04:00:00Z", steps: [{ h: 0, max_in: 0 }, { h: 3, max_in: 0 }, { h: 6, max_in: 2.5 }, { h: 12, max_in: 4 }] } as unknown as SnowIndex;
const o = Date.parse("2026-10-13T04:00:00Z");

describe("snow mode helpers", () => {
  it("runs from the origin to the last step", () => { expect(snowRunRange(index)).toEqual([o, o + 12 * HOUR_MS]); });
  it("starts the clock at the forecast time when it lies inside the run, else at the origin", () => {
    expect(initialSnowTime(index, "2026-10-13T10:00:00Z")).toBe(o + 6 * HOUR_MS);
    expect(initialSnowTime(index, "2026-10-12T10:00:00Z")).toBe(o);
    expect(initialSnowTime(index, "2026-10-20T10:00:00Z")).toBe(o);
    expect(initialSnowTime(index, null)).toBe(o);
  });
  it("clamps a scrub into the run", () => { expect(clampSnowTime(index, o - 1)).toBe(o); expect(clampSnowTime(index, o + 99 * HOUR_MS)).toBe(o + 12 * HOUR_MS); });
  it("plays 3 h at a time and stops at the end", () => {
    expect(snowPlayNext(index, o)).toBe(o + 3 * HOUR_MS);
    expect(snowPlayNext(index, o + 11 * HOUR_MS)).toBe(o + 12 * HOUR_MS);
    expect(snowPlayNext(index, o + 12 * HOUR_MS)).toBeNull();
  });
  it("knows an empty run", () => {
    expect(isEmptySnowRun(index)).toBe(false);
    expect(isEmptySnowRun({ ...index, steps: index.steps.map((s) => ({ ...s, max_in: 0 })) } as SnowIndex)).toBe(true);
    expect(isEmptySnowRun({ ...index, steps: [] } as SnowIndex)).toBe(false);
  });
  it("frames a mountain ±0.08 × 0.06°", () => { const b = mountainBounds({ lon: -71.3, lat: 44.27 }); expect(b[0][0]).toBeCloseTo(-71.38, 9); expect(b[0][1]).toBeCloseTo(44.21, 9); expect(b[1][0]).toBeCloseTo(-71.22, 9); expect(b[1][1]).toBeCloseTo(44.33, 9); });
  it("hides the surf picture, keeps the mountains", () => {
    for (const id of ["swell-height", "swell-x-fronts", "swell-streaks-0", "swell-train-swell1", "wide-swell", "wavefronts", "buoys", "buoy-pings", "ribbon"]) expect(swellLayer(id), id).toBe(true);
    for (const id of ["land-stylized", "terrain-towns", "lake-names", "snow-chips", "snow-flakes", "cams", "cam-hit", "cam-cones", "wide-seabed", "depth-contours", "seafloor", "radar", "storm-columns"]) expect(swellLayer(id), id).toBe(false);
  });
});
