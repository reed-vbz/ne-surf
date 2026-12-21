import { describe, it, expect } from "vitest";
import { feedDays, feedHour, firstSnowWindow, snowDay, snowfall } from "@/components/feed/model";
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

describe("summit snow windows", () => {
  const origin = "2026-12-14T23:00:00Z";
  const t = Date.parse(origin);
  function run(hours: number[], cum: number[]): SnowPoints {
    const triples = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    return {
      origin,
      hours,
      scale: 0.1,
      points: {
        peak: {
          cum: [cum, cum.map((n) => n / 2), cum.map((n) => n / 3)],
          sl: hours.map(() => -1),
          pct: { "24h": triples, "72h": triples },
        },
      },
    } as unknown as SnowPoints;
  }
  // Key steps from the Mt Washington summit series, run 2026121418-be66892f.
  const p = run([0, 6, 29, 30, 37, 40, 43, 46, 49, 55, 61], [0, 0, 0, 0, 0, 2, 5, 14, 24, 27, 27]);
  it("keeps Wednesday's storm off Tuesday even at 11 PM and separates the rolling window", () => {
    const tue = t + 29 * HOUR_MS;
    const wed = tue + HOUR_MS;
    expect(snowDay(p, "peak", t)?.clippedStart).toBe(true);
    expect(snowDay(p, "peak", tue)?.newIn).toEqual([0, 0, 0]);
    expect(snowfall(p, "peak", tue)).toBeCloseTo(2.6);
    expect(snowfall(p, "peak", tue, 0, 1)).toBe(0);
    expect(snowfall(p, "peak", t + 4.25 * HOUR_MS)).toBe(0);
    const daily = snowDay(p, "peak", wed)!;
    expect(daily.newIn[0]).toBeCloseTo(2.65);
    expect(daily.newIn[1]).toBeCloseTo(1.325);
    expect(daily.newIn[2]).toBeCloseTo(2.65 / 3);
    expect(firstSnowWindow(p, "peak", daily)).toEqual({ start: wed + 7 * HOUR_MS, end: wed + 10 * HOUR_MS });
    expect(firstSnowWindow(p, "peak", snowDay(p, "peak", tue))).toBeNull();
    expect(snowDay(p, "peak", wed + 23 * HOUR_MS)).toBe(daily);
    expect(snowDay(p, "peak", wed + 24 * HOUR_MS)?.clippedEnd).toBe(true);
    expect(snowDay(p, "peak", wed + 48 * HOUR_MS)).toBeNull();
    expect(snowDay(p, "absent", wed)).toBeNull();
    expect(snowDay(null, "peak", wed)).toBeNull();
  });
  it.each([
    ["2026-03-08T05:00:00Z", 23],
    ["2026-11-01T04:00:00Z", 25],
  ] as const)("uses real midnight boundaries on %s", (origin, n) => {
    const data = { ...run([0, 26], [0, 260]), origin };
    expect(snowDay(data, "peak", Date.parse(origin))?.newIn[0]).toBeCloseTo(n);
  });
  it("does not carry a half hour of tomorrow into Newfoundland's last hour", () => {
    const zone = "America/St_Johns";
    const time = feedHour(Date.parse("2026-12-16T03:17Z"), zone);
    expect(new Date(time).toISOString()).toBe("2026-12-16T02:30:00.000Z");
    const days = feedDays(time, undefined, zone);
    expect(days[0]).toEqual([time]);
    expect(days[1][0]).toBe(time + HOUR_MS);
    expect(snowDay(p, "peak", time, zone)?.date).toBe("2026-12-15");
    expect(snowDay(p, "peak", days[1][0], zone)?.date).toBe("2026-12-16");
  });
  it("uses the mountain's local day and invalidates its totals on a new run", () => {
    const time = t + 29 * HOUR_MS;
    expect(snowDay(p, "peak", time, "America/Halifax")?.date).toBe("2026-12-16");
    expect(snowDay(p, "peak", time)?.date).toBe("2026-12-15");
    expect(snowDay(run([0, 30], [0, 30]), "peak", time)?.newIn[0]).toBeCloseTo(2.4);
  });
});
