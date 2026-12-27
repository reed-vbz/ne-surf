import { describe, expect, it } from "vitest";
import {
  adjacentStop,
  calendarPeriod,
  clockStart,
  closestFrame,
  fieldCursor,
  fieldPeriod,
  fieldStops,
  fieldUrl,
  inspectTime,
  intervalSnow,
  readFieldLink,
  reportTotals,
  reportUrl,
  restoreAnchor,
  sourceIntervals,
  ZONE,
} from "../fieldClock";
import { HOUR_MS as H } from "../faces";
import { snowPointSeries, snowRange, type SnowPoints, type SnowIndex } from "../snow";
import { snowDay } from "@/components/feed/model";
import { forecastDestination } from "../forecastLink";

const origin = "2026-12-27T04:00:00Z";
const anchor = Date.parse(origin);
const at = Date.parse("2026-12-28T21:00:00Z");
const hours = [0, 1, 12, 24, 36, 37, 38, 39, 40, 41, 42, 44, 50, 56, 62, 168, 192];
const c = [0, 0, 0, 0, 1, 2, 3, 4, 5, 7, 9, 12, 21, 38, 41, 60, 70];
const pts: SnowPoints = {
  run: "run",
  origin,
  hours,
  scale: 0.1,
  version: 1,
  points: {
    cannon: {
      flag: 85,
      z: [1200, 900, 600],
      cum: [c, c, c],
      sl: hours.map(() => -1),
      pct: { "24h": [[0, 0, 0]], "72h": [[9, 9, 9]] },
    },
  },
  windows: {
    "24h": { start: origin, end: new Date(anchor + 24 * H).toISOString() },
    "72h": { start: origin, end: new Date(anchor + 72 * H).toISOString() },
  },
};
describe("one clock, independent forecast periods", () => {
  it("preserves report selections on share and drops unrelated account and snow settings", () => {
    const snow = new URL(reportUrl("cannon", false, at, "rolling", 2, anchor, pts.run), "https://example.org");
    snow.searchParams.set("account", "1");
    snow.hash = "#join=private";
    const shared = new URL(forecastDestination(snow)!, snow);
    expect(shared.pathname).toBe("/mountains/cannon");
    expect(readFieldLink(shared.searchParams)).toMatchObject({ at, span: "rolling", anchor, level: 2, revision: pts.run });
    expect(shared.searchParams.has("account")).toBe(false);
    expect(shared.hash).toBe("");
    const coast = new URL(reportUrl("rye-rocks-nh", true, at, "elapsed", 1, anchor, "waves"), snow);
    expect(coast.pathname).toBe("/spots/rye-rocks-nh");
    expect(coast.searchParams.has("window")).toBe(false);
    expect(coast.searchParams.has("level")).toBe(false);
    expect(readFieldLink(coast.searchParams)).toMatchObject({ at, anchor, revision: "waves" });
  });
  it("carries the unrounded 4 PM hour and daily total through app links, all three views and the installation gate", () => {
    for (const v of ["map", "terrain", "storm"] as const) {
      const url = new URL(fieldUrl("cannon", false, v, at, "day", 2, anchor, pts.run), "https://example.org");
      const link = readFieldLink(new URL(forecastDestination(url)!, url).searchParams);
      expect(link).toMatchObject({ at, view: v, span: "day", anchor, level: 2, revision: "run", id: "cannon" });
      const period = fieldPeriod(link.span, link.at!, link.anchor, ZONE, pts)!;
      expect(intervalSnow(pts, link.id!, link.level, period)).toBeCloseTo(snowDay(pts, "cannon", at)!.newIn[2]);
      expect(intervalSnow(pts, "cannon", 0, period)).not.toBe(
        intervalSnow(pts, "cannon", 0, fieldPeriod("elapsed", at, anchor, ZONE, pts)),
      );
    }
  });
  it("does not silently trim a rolling total or count a missing place as zero", () => {
    expect(fieldPeriod("rolling", anchor + 169 * H, anchor, ZONE, pts)).toBeNull();
    expect(fieldPeriod("day", anchor, anchor, ZONE, pts)).toMatchObject({
      partial: true,
      start: anchor,
      end: anchor + H,
    });
    const z = fieldPeriod("elapsed", anchor, anchor, ZONE, pts);
    expect(intervalSnow(pts, "cannon", 0, z)).toBe(0);
    expect(intervalSnow(pts, "unknown", 0, z)).toBeNull();
    expect(intervalSnow(pts, "cannon", 0, { start: anchor - H, end: at, partial: false })).toBeNull();
    expect(clockStart(anchor - 2000, origin)).toBe(anchor);
  });
  it("distinguishes a full calendar day from 24h across DST and half-hour zones", () => {
    for (const [day, len] of [
      ["2026-03-08", 23],
      ["2026-11-01", 25],
    ] as const) {
      const x = Date.parse(day + "T12:00Z");
      const p = calendarPeriod(x);
      expect(p.end - p.start).toBe(len * H);
      expect(fieldPeriod("rolling", p.start, x)!.end - p.start).toBe(24 * H);
      expect(calendarPeriod(x, "America/St_Johns").start % H).toBe(H / 2);
    }
  });
  it("preserves exactly flat snowfall at a Newfoundland half-hour boundary", () => {
    const p = structuredClone(pts);
    const row = p.points.cannon.cum[0];
    row.fill(11);
    for (let a = 1; a < 168; a++) {
      const b = anchor + (a + 0.5) * H;
      expect(intervalSnow(p, "cannon", 0, { start: anchor, end: b, partial: false })).toBe(0);
    }
  });
  it("keeps half-hour snow intervals and uses the valid surf hour across sport changes", () => {
    const midnight = calendarPeriod(at, "America/St_Johns").start;
    expect(fieldCursor(midnight, anchor, false)).toBe(midnight);
    expect(fieldCursor(midnight, anchor, true)).toBe(midnight - H / 2);
    expect(fieldCursor(at + 1, anchor, true)).toBe(at);
    expect(fieldCursor(NaN, anchor, true)).toBe(anchor);
    expect(fieldCursor(anchor + 200 * H, anchor, true)).toBe(anchor + 168 * H);
  });
  it("has 97 stops, honors in-between links, and refuses distant source frames", () => {
    const ts = fieldStops(anchor);
    expect(ts).toHaveLength(97);
    expect([ts[72], ts[73], ts[88], ts[89], ts[96]].map((t) => (t - anchor) / H)).toEqual([72, 75, 120, 126, 168]);
    expect(adjacentStop(ts, anchor + 76 * H, -1)).toBe(anchor + 75 * H);
    expect(adjacentStop(ts, anchor + 76 * H, 1)).toBe(anchor + 78 * H);
    expect(closestFrame(ts, anchor + 210 * H, 3 * H)).toBe(-1);
  });
  it("reports rates over native windows and distinguishes a verified dry range from missing data", () => {
    const idx = { run: "run", inputs: { nbm: { cycle: "2026-12-27T00:00:00Z", hourly_end: 36 } } } as SnowIndex;
    const rows = sourceIntervals(idx, pts, "cannon", 0);
    const row = inspectTime(rows, anchor + 40 * H)!;
    expect(row.end - row.start).toBe(6 * H);
    const series = snowPointSeries(structuredClone(pts), "cannon")!;
    expect(snowRange(series, "72h", 0)).toBeNull();
    series.windows["24h"].source = { product: "qpf24", cycle: origin };
    series.pctMask = { "24h": 1, "72h": 0 };
    expect(snowRange(series, "24h", 0)).toEqual([0, 0, 0]);
    expect(snowRange(series, "24h", 1)).toBeNull();
  });
});

describe("report and map alignment", () => {
  const series = snowPointSeries(pts, "cannon");
  it("keeps a shared link anchored to the named run and advances when the run changes", () => {
    expect(restoreAnchor(at, anchor, anchor, "run", "run")).toBe(anchor);
    expect(restoreAnchor(at, anchor, anchor, "old", "run")).toBe(at);
    for (const invalid of [anchor + 1, anchor - 1, at + H, undefined]) {
      expect(restoreAnchor(at, invalid, anchor, "run", "run")).toBe(at);
    }
  });
  it("uses the same totals and missing-data rules on all three elevations", () => {
    for (const span of ["week", "day", "rolling", "elapsed"] as const) {
      const period = fieldPeriod(span, at, anchor, ZONE, pts);
      for (const level of [0, 1, 2] as const) {
        expect(reportTotals(series, period)![level]).toBeCloseTo(intervalSnow(pts, "cannon", level, period)!);
      }
    }
    expect(reportTotals(series, fieldPeriod("elapsed", anchor, anchor, ZONE, pts))).toEqual([0, 0, 0]);
    expect(reportTotals(series, { start: anchor - H, end: anchor, partial: false })).toBeNull();
    expect(reportTotals(series, { start: anchor, end: anchor + 193 * H, partial: false })).toBeNull();
  });
});
