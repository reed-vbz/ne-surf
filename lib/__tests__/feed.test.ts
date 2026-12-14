import { describe, it, expect } from "vitest";
import { feedDays, snowfall } from "@/components/feed/model";
import type { SnowPoints } from "@/lib/snow";
import { dayKeyOf } from "@/lib/forecast";
import { HOUR_MS } from "@/lib/faces";

describe("personal forecast", () => {
  it("includes only the remaining hours today, across Eastern daylight saving changes", () => {
    const spring = feedDays(Date.parse("2026-03-08T04:00Z"));
    expect(spring.map((d) => d.length)).toEqual([1, 23, 24, 24]);
    const fall = feedDays(Date.parse("2026-11-01T03:00Z"));
    expect(fall.map((d) => d.length)).toEqual([1, 25, 24, 24]);
    for (const day of [...spring, ...fall]) expect(new Set(day.map(dayKeyOf)).size).toBe(1);
  });
  it("keeps the map hour when returning beyond the first four days", () => {
    const now = Date.parse("2026-12-14T15:00Z");
    const sunday = Date.parse("2026-12-20T21:00Z");
    const strip = feedDays(now, sunday);
    expect(strip).toHaveLength(7);
    expect(strip[6]).toContain(sunday);
    expect(feedDays(now, now + HOUR_MS)).toHaveLength(4);
    expect(feedDays(now, now + 240 * HOUR_MS)).toHaveLength(4);
    expect(feedDays(now, NaN)).toHaveLength(4);
  });
  it("subtracts accumulated snow and declines incomplete totals", () => {
    const origin = "2026-01-04T13:00:00Z",
      t = Date.parse(origin);
    const points = {
      origin,
      hours: [0, 12, 24, 36],
      scale: 0.1,
      points: {
        peak: {
          cum: [
            [0, 18, 20, 54],
            [0, 1, 3, 4],
            [0, 1, 1, 1],
          ],
        },
      },
    } as unknown as SnowPoints;
    expect(snowfall(points, "peak", t + 12 * HOUR_MS)).toBeCloseTo(3.6);
    expect(snowfall(points, "peak", t + 12 * HOUR_MS, 2)).toBe(0);
    expect(snowfall(points, "peak", t + 13 * HOUR_MS)).toBeNull();
    expect(snowfall(points, "peak", t - HOUR_MS)).toBeNull();
    expect(snowfall(points, "unknown", t)).toBeNull();
  });
});
