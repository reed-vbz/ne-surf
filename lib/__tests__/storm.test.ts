import { snowExpired } from "../useSnowExpiry";
import { describe, expect, it } from "vitest";
import {
  advance,
  crossing,
  decodeFrame,
  height,
  latitude,
  matchingFrame,
  north,
  snowTotal,
  snowJump,
  stormTimes,
} from "../../components/storm/model";
import type { SnowPoints } from "../snow";
import { windAt, tempAt, type Weather } from "../weatherGrid";
import { HOUR_MS as H } from "../faces";
const start = Date.parse("2026-12-15T05:00:00Z");
const snow = {
  origin: new Date(start - 6 * H).toISOString(),
  scale: 0.1,
  hours: [0, 6, 30, 33, 78],
  points: {
    cannon: {
      flag: 170,
      cum: [
        [0, 20, 20, 47, 72],
        [0, 0, 0, 14, 40],
        [0, 0, 0, 0, 30],
      ],
    },
    absent: { flag: 0 },
  },
} as unknown as SnowPoints;
describe("Storm Mode", () => {
  it("excludes earlier accumulation and never credits Wednesday to Tuesday", () => {
    const times = stormTimes(start + 15 * 60000);
    expect(times).toHaveLength(25);
    expect(times[24] - times[0]).toBe(72 * H);
    expect(snowTotal(snow, "cannon", start, times[8])).toBe(0);
    expect(snowTotal(snow, "cannon", start, times[9])).toBeCloseTo(2.7);
    expect(snowTotal(snow, "cannon", start, times[9], 1)).toBeCloseTo(1.4);
    expect(snowTotal(snow, "cannon", start, times[9], 2)).toBe(0);
    expect(snowTotal(snow, "cannon", start, times[24])).toBeCloseTo(5.2);
  });
  it("distinguishes dry, missing, out of horizon and no source", () => {
    expect(snowTotal(snow, "cannon", start, start)).toBe(0);
    expect(snowTotal(snow, "absent", start, start)).toBeNull();
    expect(snowTotal(snow, "missing", start, start + H)).toBeNull();
    expect(snowTotal(snow, "cannon", start, start + 73 * H)).toBeNull();
    expect(snowTotal(null, "cannon", start, start)).toBeNull();
  });
  it("jumps at the selected elevation and excludes snow before start", () => {
    const series = (level: 0 | 1 | 2) =>
      stormTimes(start).map((t) => snowTotal(snow, "cannon", start, t, level));
    expect(snowJump(series(0))).toEqual({ kind: "inch", index: 9 });
    expect(snowJump(series(1))).toEqual({ kind: "inch", index: 9 });
    expect(snowJump(series(2))).toEqual({ kind: "inch", index: 14 });
  });
  it("uses unrounded inches and distinguishes peak, dry, and missing data", () => {
    expect(snowJump([0, 0.99, 1, 1.7])).toEqual({ kind: "inch", index: 2 });
    expect(snowJump([0, 0.3, 0.75, 0.75])).toEqual({ kind: "peak", index: 2 });
    expect(snowJump([0, 0, 0])?.kind).toBe("dry");
    expect(snowJump([null, 1])).toBeNull();
    expect(snowJump([0, null, 1.2])).toBeNull();
    expect(snowJump([0, 0.9, null])).toBeNull();
  });
  it("matches the feed units", () => {
    expect(height(2.7, false, "m")).toBe("6.9 cm");
    expect(height(2.7, true, "ft")).toBe("2.5 ft");
    expect(height(0, true, "ft")).toBe("Flat");
    expect(height(null, false, "ft")).toBe("—");
  });
  it("never fills a missing weather interval with an old or future reading", () => {
    const w = { frames: [0, 3, 9].map((i) => ({ t: start + i * H })) } as Weather;
    expect(matchingFrame(w, start - H)).toBeNull();
    expect(matchingFrame(w, start + 2 * H)?.t).toBe(start);
    expect(matchingFrame(w, start + 6 * H)).toBeNull();
    expect(matchingFrame(w, start + 9 * H)?.t).toBe(start + 9 * H);
    expect(matchingFrame(w, start + 10 * H)).toBeNull();
  });
  it("preserves NOAA grid orientation, temperature and signed vector scaling", () => {
    const grid = { west: -72, south: 43, nlon: 2, nlat: 2, res: 1 };
    const field = decodeFrame(grid, new Int8Array([40, 38, 30, 20, 4, 4, 4, 4, -10, -10, -10, -10]).buffer);
    expect(tempAt(field, -71, 44)).toBe(20);
    expect(windAt(field, -71.5, 43.5)).toEqual([2, -5]);
    expect(tempAt(field, -71, 45)).toBeNull();
    expect(() => decodeFrame(grid, new ArrayBuffer(10))).toThrow();
    expect(latitude(north(44.2))).toBeCloseTo(44.2);
  });
});

describe("Storm controls and contour sampling", () => {
  it("advances through all 25 positions, looping only when requested", () => {
    for (let k = 0; k < 24; k++) expect(advance(k, false)).toBe(k + 1);
    expect(advance(24, false)).toBeNull();
    expect(advance(24, true)).toBe(0);
  });
  it("places the freezing contour between valid cells and leaves gaps unpainted", () => {
    expect(crossing(28, 36, 32)).toBe(0.5);
    expect(crossing(33, 29, 32)).toBe(0.25);
    expect(crossing(32, 32, 32)).toBeNull();
    expect(crossing(NaN, 35, 32)).toBeNull();
    expect(crossing(32, 30, 32)).toEqual(-0);
  });
});

it("retires live snow at 18 hours, regardless of the selected forecast time", () => {
  const start = "2026-12-20T00:00:00Z";
  const cutoff = Date.parse("2026-12-20T18:00:00Z");
  expect(snowExpired(start, cutoff - 1)).toBe(false);
  expect(snowExpired(start, cutoff)).toBe(true);
  expect(snowExpired("invalid", cutoff)).toBe(true);
  expect(snowExpired(undefined, cutoff)).toBe(false);
  expect(snowExpired("2026-12-20T17:00:00Z", cutoff)).toBe(false);
});
