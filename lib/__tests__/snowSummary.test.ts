// The Snow face's card headline (lib/snowSummary.ts): the leader through the run, one column per local day, dry days named dry.
import { describe, expect, it } from "vitest";
import { nyDayKey, snowEndWord, snowSummary } from "../snowSummary";
import type { SnowPoints } from "../snow";

const HOUR = 3_600_000;
// a run from Tue Oct 13 2026, 2 PM EDT (18Z), hourly for 72 hours
const origin = Date.UTC(2026, 9, 13, 18);
const hours = Array.from({ length: 73 }, (_, i) => i);
/** cumulative inches per hour: `adds` = [hour, inches] steps */
const cum = (adds: Array<[number, number]>) => hours.map((h) => adds.filter(([at]) => h >= at).reduce((s, [, v]) => s + v, 0));
const pt = (c: number[]) => ({ z: [1000, 800, 600] as [number, number, number], cum: [c, c, c] as [number[], number[], number[]], sl: [], pct: { "24h": [], "72h": [] }, flag: 0 as const });
const points = (p: Record<string, number[]>): SnowPoints => ({
  version: 1, run: "x", origin: new Date(origin).toISOString(), hours, scale: 1,
  windows: { "24h": { start: "", end: "" }, "72h": { start: "", end: "" } },
  points: Object.fromEntries(Object.entries(p).map(([k, c]) => [k, pt(c)])),
});
const mtns = [{ id: "loon", name: "Loon Mountain" }, { id: "sugarloaf", name: "Sugarloaf" }];

describe("snowSummary", () => {
  it("names the leader through the run and each day's biggest total", () => {
    // Loon: 2 in at hour 30 (Wed evening); Sugarloaf: 1 in at hour 30, 4 in at hour 55 (Thu evening)
    const s = snowSummary(points({ loon: cum([[30, 2]]), sugarloaf: cum([[30, 1], [55, 4]]) }), mtns, origin + 2 * HOUR)!;
    expect(s.runEnd).toBe(origin + 72 * HOUR);
    expect(s.leader).toEqual({ id: "sugarloaf", name: "Sugarloaf", inches: 5 });
    expect(s.days.map((d) => d.name)).toEqual(["TUE", "WED", "THU", "FRI"]);
    const wed = s.days[1], thu = s.days[2];
    expect(wed.top).toBe("Loon Mountain"); expect(wed.inches).toBeCloseTo(2, 5);
    expect(thu.top).toBe("Sugarloaf"); expect(thu.inches).toBeCloseTo(4, 5);
    expect(s.days[0].top).toBeNull();                                     // Tuesday is dry
    for (const d of s.days) { expect(nyDayKey(d.t)).toBe(d.key); expect(d.t).toBeGreaterThanOrEqual(origin); expect(d.t).toBeLessThanOrEqual(s.runEnd); }
  });
  it("starts at today, not at the run's origin, and has no leader on a dry run", () => {
    const s = snowSummary(points({ loon: cum([]), sugarloaf: cum([]) }), mtns, origin + 30 * HOUR)!;
    expect(s.leader).toBeNull();
    expect(s.days[0].name).toBe("WED");
    expect(s.days.every((d) => d.top === null && d.inches === 0)).toBe(true);
  });
  it("gives each range its most new snow and where, and none when it is dry", () => {
    const s = snowSummary(points({ loon: cum([[30, 2]]), sugarloaf: cum([[30, 1], [55, 4]]) }),
      [{ id: "loon", name: "Loon Mountain", region: "White Mtns" }, { id: "sugarloaf", name: "Sugarloaf", region: "W Maine" }], origin)!;
    expect(s.ranges).toEqual([{ region: "White Mtns", inches: 2, top: "Loon Mountain" }, { region: "W Maine", inches: 5, top: "Sugarloaf" }]);
    const dry = snowSummary(points({ loon: cum([]) }), [{ id: "loon", name: "Loon Mountain", region: "White Mtns" }], origin)!;
    expect(dry.ranges).toEqual([{ region: "White Mtns", inches: 0, top: null }]);
    // each day per range: Thursday's 4 in is Sugarloaf's (western Maine); the White Mountains are dry that day
    expect(s.days[2].regions["W Maine"]).toEqual({ inches: 4, top: "Sugarloaf" });
    expect(s.days[2].regions["White Mtns"].top).toBeNull();
  });
  it("is null without listed mountains", () => {
    expect(snowSummary(points({ loon: cum([]) }), [{ id: "nowhere", name: "X" }], origin)).toBeNull();
  });
});

describe("snowEndWord", () => {
  const start = Date.parse("2026-10-13T18:00:00Z");
  it("names a weekday and hour inside the coming week", () => {
    expect(snowEndWord(Date.parse("2026-10-17T06:00:00Z"), start)).toBe("Sat 2 AM");
  });
  it("adds the date when the run reaches further", () => {
    expect(snowEndWord(Date.parse("2026-10-24T06:00:00Z"), start)).toBe("Sat Oct 24");
  });
});
