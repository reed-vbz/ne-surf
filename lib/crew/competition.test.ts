import { describe, expect, it } from "vitest";
import {
  activeReport,
  BADGES,
  crowns,
  type Day,
  FOOT,
  fromCm,
  levels,
  LEVELS,
  localDay,
  monday,
  MPH,
  type Player,
  score,
  seasonOf,
  standings,
  toCm,
  valueText,
  WASHINGTON_M,
} from "./competition";
import { evaluateRecording, type Fix, validatedSpeed } from "./telemetry";

function fact(day: string, changes: Partial<Day> = {}): Day {
  return {
    day,
    descent: 0,
    speed: 0,
    runs: 0,
    uphill: 0,
    sessions: 0,
    water: 0,
    waves: 0,
    dawn: false,
    ...changes,
  };
}
const now = "2026-12-21";
const player = (name: string, m: number, competing = true): Player => ({
  id: name,
  name,
  competing,
  title: null,
  sports: ["ski"],
  mountain: null,
  spot: null,
  photo: false,
  ...score([fact(now, { descent: m, speed: m / 10 })], now),
});
const earned = (days: Day[]) => score(days, now).badges.map((b) => b.id);

describe("Crew windows, privacy, ranks and live crowns", () => {
  it("counts a single Eastern day and Monday-start week including DST", () => {
    expect(localDay("2026-03-08T04:30:00Z")).toBe("2026-03-07");
    expect(localDay("2026-03-09T04:30:00Z")).toBe("2026-03-09");
    expect(monday("2026-11-01")).toBe("2026-10-26");
    expect(seasonOf("2026-06-30")).toBe(2025);
    expect(seasonOf("2026-07-01")).toBe(2026);
    const stats = score(
      ["2026-06-30", "2026-07-01", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"].map((d, i) =>
        fact(d, { sessions: 1, waves: 3, water: 3600, runs: 2, uphill: 20, speed: i + 2 }),
      ),
      "2026-12-22",
    ).totals;
    expect(stats.day.sessions).toBe(1);
    expect(stats.week.waves).toBe(6);
    expect(stats.season).toMatchObject({ water: 14400, days: 4, runs: 8, uphill: 80, climbs: 4 });
    expect(stats.all).toMatchObject({ water: 18000, speed: 6, days: 5 });
  });
  it("does not crown zero results or off-board members and resolves competition ties deterministically", () => {
    const list = [player("B", 110), player("C", 70), player("Z", 0), player("D", 300, false), player("A", 110)];
    expect(standings(list, "day", "descent").map((r) => [r.member.id, r.rank])).toEqual([
      ["A", 1],
      ["B", 1],
      ["C", 3],
      ["Z", null],
    ]);
    expect(crowns(list, "A")).toEqual(["descent", "speed"]);
    expect(crowns(list, "B")).toHaveLength(2);
    expect(crowns(list, "D")).toEqual([]);
    expect(crowns([player("Z", 0)], "Z")).toEqual([]);
    expect(crowns([...list, player("E", 123)], "A")).toEqual([]);
  });
  it("expires observations at the exact six-hour boundary and rejects future or malformed dates", () => {
    const start = "2026-12-21T15:00:00Z",
      end = "2026-12-21T21:00:00Z";
    expect(activeReport(start, end, Date.parse(start) - 1)).toBe(false);
    expect(activeReport(start, end, Date.parse(start))).toBe(true);
    expect(activeReport(start, end, Date.parse(end) - 1)).toBe(true);
    expect(activeReport(start, end, Date.parse(end))).toBe(false);
    expect(activeReport(start, "2026-12-22T15:00:00Z", Date.parse(end))).toBe(false);
    expect(activeReport("?", end, Date.parse(start))).toBe(false);
  });
});
describe("Metric storage and milestone thresholds", () => {
  it("converts snow both ways and uses SI for rankings", () => {
    expect(toCm(5, "ft")).toBe(12.7);
    expect(fromCm(12.7, "ft")).toBe(5);
    expect(toCm(12.7, "m")).toBe(12.7);
    expect(fromCm(0, "ft")).toBe(0);
    expect(valueText("descent", 3048, "ft")).toBe("10,000 ft");
    expect(valueText("descent", 3048, "m")).toBe("3,048 m");
    expect(valueText("speed", 45 * MPH, "ft")).toBe("45.0 mph");
    expect(valueText("speed", 45 * MPH, "m")).toBe("72.4 km/h");
    expect(levels(WASHINGTON_M).climbs).toBe(1);
  });
  it.each(LEVELS)("unlocks season level at %d ft but not below", (ft) => {
    const target = ft * FOOT;
    expect(levels(target - 0.01).nextFt).toBe(ft);
    expect(levels(target).currentFt).toBe(ft);
    expect(earned([fact(now, { descent: target })])).toContain("vert-" + ft);
    expect(earned([fact(now, { descent: target - 0.01 })])).not.toContain("vert-" + ft);
  });
  it("preserves earned titles across seasons without mixing vertical or weeks", () => {
    const split = [fact("2026-06-30", { descent: 6000 * FOOT }), fact("2026-07-01", { descent: 6000 * FOOT })];
    expect(earned(split)).not.toContain("vert-10000");
    expect(earned([fact("2026-12-20", { sessions: 1 }), fact(now, { runs: 1 })])).not.toContain("crossover");
    expect(
      earned([
        fact("2026-12-18", { sessions: 1 }),
        fact("2026-12-19", { sessions: 1 }),
        fact("2026-12-20", { sessions: 1, runs: 1 }),
      ]),
    ).toEqual(expect.arrayContaining(["winter", "storm", "crossover"]));
    expect(levels(1000000 * FOOT)).toMatchObject({ nextFt: null, remainingM: 0, ratio: 1 });
    const all = earned([
      fact("2026-12-14", { sessions: 1 }),
      fact("2026-12-15", { sessions: 1 }),
      fact("2026-12-16", {
        sessions: 1,
        uphill: 50000 * FOOT,
        dawn: true,
        speed: 65 * MPH,
        descent: 1000000 * FOOT,
      }),
    ]);
    expect(all.sort()).toEqual(BADGES.map((b) => b.id).sort());
    const justUnder = earned([
      fact(now, { speed: 65 * MPH - 0.001, uphill: WASHINGTON_M - 0.01, descent: 30000 * FOOT - 0.1 }),
    ]);
    for (const locked of ["speed-65", "washington", "hammer-30000"]) expect(justUnder).not.toContain(locked);
  });
  it.each([35, 45, 55, 65])("checks %d mph before display rounding", (mph) => {
    expect(earned([fact(now, { speed: mph * MPH })])).toContain("speed-" + mph);
    expect(earned([fact(now, { speed: mph * MPH - 0.0001 })])).not.toContain("speed-" + mph);
  });
  it.each([10000, 20000, 30000])("uses single-day totals for the %d ft hammer", (ft) => {
    expect(earned([fact(now, { descent: ft * FOOT })])).toContain("hammer-" + ft);
    expect(earned([fact("2026-12-20", { descent: ft * FOOT - 0.1 }), fact(now, { descent: 0.2 })])).not.toContain(
      "hammer-" + ft,
    );
  });
  it.each([25000, 50000])("resets %d ft of earned ascent on July 1", (ft) => {
    expect(earned([fact("2026-06-30", { uphill: 5 }), fact(now, { uphill: ft * FOOT - 0.1 })])).not.toContain(
      "skin-" + ft,
    );
    expect(earned([fact("2026-07-01", { uphill: 5 }), fact(now, { uphill: ft * FOOT - 5 })])).toContain(
      "skin-" + ft,
    );
  });
});
describe("Timestamped recording evidence", () => {
  const base = Date.UTC(2025, 11, 2, 15);
  const track = (v: number): Fix[] =>
    Array.from({ length: 61 }, (_, i) => [base + i * 1000, 44 + (i * v) / 111195, -71, 1200 - i, 1]);
  const validate = (points: Fix[]) =>
    evaluateRecording({ sport: "ski", tracks: [points], share: true }, base + 360000);
  it("uses sustained downhill velocity, never a single spike, sparse sample, lift or manual peak", () => {
    expect(validatedSpeed(track(21))).toBeCloseTo(21, 2);
    expect(validate(track(21))?.segments[0].vertical).toBe(60);
    const edgeSpike = track(21);
    edgeSpike[0][3] = 1219;
    expect(validate(edgeSpike)?.segments[0].vertical).toBe(60);
    const spike = track(6);
    spike[25][1] += 0.00031;
    expect(validate(spike)?.segments[0].peak).toBeLessThan(7);
    expect(validatedSpeed(track(21).map(([t, y, x, h]) => [t, y, x, h, 8]))).toBeNull();
    expect(validatedSpeed(track(21).filter((_, i) => i % 3 === 0))).toBeNull();
    expect(validate(track(50))).toBeNull();
    expect(validate(track(8).map(([t, y, x], i) => [t, y, x, 400 + 2 * i]))).toBeNull();
    expect(validate(track(8).map(([t, y, x]) => [t, y, x, null]))).toBeNull();
    const outOfOrder = track(12);
    outOfOrder[9][0] = outOfOrder[7][0];
    expect(validate(outOfOrder)).toBeNull();
  });
  it("keeps raw coordinates out of results and rejects future, multi-day and lift-like climbs", () => {
    expect(JSON.stringify(validate(track(12)))).not.toContain("-71");
    const skin = track(1.5).map<Fix>(([t, y, x], i) => [t, y, x, 200 + i * 0.4]);
    const tour = { sport: "touring" as const, tracks: [skin], share: true };
    expect(evaluateRecording(tour, base + 70000)).toBeNull();
    expect(evaluateRecording({ ...tour, humanPowered: true }, base + 70000)?.segments[0]).toMatchObject({
      vertical: 24,
      kind: "uphill",
      peak: null,
    });
    const lift = track(6).map<Fix>(([t, y, x], i) => [t, y, x, i * 2]);
    expect(
      evaluateRecording({ sport: "touring", tracks: [lift], share: true, humanPowered: true }, base + 80000),
    ).toBeNull();
    expect(evaluateRecording({ sport: "snowboard", tracks: [track(12)], share: true }, base)).toBeNull();
    expect(validate([...track(10), [base + 86400000, 44, -71, 1100]])).toBeNull();
  });
  it("does not award a second run or a high speed for a single corrupt fix", () => {
    for (const anomaly of [{ 1: 44.5 }, { 3: 4400 }, { 3: null }, { 4: 15 }]) {
      const leg = track(10);
      Object.assign(leg[30], anomaly);
      const result = validate(leg);
      expect(result?.segments).toHaveLength(1);
      expect(result?.segments[0]).toMatchObject({ vertical: 60 });
      expect(result?.segments[0].peak).toBeCloseTo(10, 2);
      expect(leg[29][4]).toBe(1);
    }
    const short = track(20).slice(0, 11);
    short[5][3] = null;
    expect(validate(short)?.segments[0]).toMatchObject({ vertical: 10, peak: null });
    const interrupted = track(10);
    for (let i = 20; i < 40; ++i) interrupted[i][3] = null;
    expect(validate(interrupted)?.segments.map(s => s.vertical)).toEqual([19, 20]);
  });
  it.each([1, 2, 3, 5])("separates flat noise from repeated laps sampled every %i s", (step) => {
    const test = (flat: boolean) => {
      const points: Fix[] = [];
      for (let t = 0; t < 3 * 540; t += step) {
        const part = t % 540, down = part <= 180 ? part : (540 - part) / 2;
        const alt = flat ? 600 + 4 * Math.sin(t * 1.71) + 6 * Math.cos(t * 0.05)
          : 960 - 2 * down + (part === 90 ? 220 : 0);
        points.push([base + 1000 * t, 44 + down * 7 / 111195, -71, alt]);
      }
      return evaluateRecording({ sport: "ski", tracks: [points], share: false }, base + 1800000);
    };
    expect(test(true)).toBeNull();
    const laps = test(false);
    expect(laps?.segments.map(s => s.vertical)).toEqual([360, 360, 360]);
    if (step > 2) expect(laps?.segments.every(s => s.peak === null)).toBe(true);
  });
  it("measures distinct wave bursts with a recovery interval and sums water time", () => {
    let m = 0;
    const water: Fix[] = Array.from({ length: 361 }, (_, i) => {
      m += (i >= 20 && i <= 27) || (i >= 120 && i <= 129) ? 5 : 0.6;
      return [base + i * 1000, 44 + m / 111195, -71, null];
    });
    expect(evaluateRecording({ sport: "surf", tracks: [water], share: false }, base + 400000)).toMatchObject({
      seconds: 360,
      waves: 2,
      share: false,
    });
  });
});
