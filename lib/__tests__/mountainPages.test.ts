// Mountain pages (F-D): docs/snow-design.md 5.5 "Pages" and 6.2 "F-D"; docs/snow-contracts.md C6-C8, C14, C15.
// The `page: true` set drives generateStaticParams; local-time day grouping per tz; past / forecast join; window labels name
// the span; daily new = cumulative differences. The real public/cache/snow run and public/data/mountains.json are used where
// they exist (skipped otherwise).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Mountain } from "../mountains";
import { parseSnowIndex, parseSnowManifest, parseSnowPoints, snowPointSeries, type SnowPointSeries, type SnowPoints } from "../snow";
import {
  LOWER_CONFIDENCE, NO_OBSERVED_SNOWFALL, PAGE_FOOTER, SNOW_CREDITS, chartTopIn, clockLabel, cumAt, dayLabel, feet, forecastDays,
  inches, joinDays, latestDepth, localDayKey, localMidnight, mountainStaticParams, nextDayKey, nowFraction, pageMountains,
  parseMountainPast, snowSamplingNote, spanLabel, tzOffsetMs, whenLabel, windowLabel, type MountainPast,
} from "@/components/mountains/mountainData";

const ROOT = join(__dirname, "..", "..");
const CATALOGUE = join(ROOT, "public", "data", "mountains.json");
const SNOW = join(ROOT, "public", "cache", "snow");
const HOUR = 3_600_000;
const NY = "America/New_York", NL = "America/St_Johns";

const washington: Mountain = {
  id: "mount-washington-nh", name: "Mount Washington", kind: "peak", region: "White Mtns", lon: -71.3033, lat: 44.2706,
  summit: [-71.3033, 44.2706, 1917], mid: [-71.28, 44.27, 1373], base: [-71.267, 44.264, 878],
  summit_m: 1917, mid_m: 1373, base_m: 878, curated: true, page: true, minZoom: 0, prominence_m: 1874,
  tz: NY, source: "osm:node/1",
};
const catalogue = (mountains: unknown[]) => ({
  version: 1, generated_at: "2026-10-02T23:22:57Z", licence: "ODbL-1.0", attribution: "© OpenStreetMap contributors, OpenSkiMap", mountains,
});

/** A points.json series (C6) with the given hours and summit cumulative tenths; mid = half, base = quarter. */
function series(origin: string, hours: number[], cumSummit: number[], over: Partial<SnowPoints["points"][string]> = {}): SnowPointSeries {
  const points: SnowPoints = {
    version: 1, run: "2026100218-fd7fdc8f", origin, hours, scale: 0.1,
    windows: { "24h": { start: "2026-10-03T00:00:00Z", end: "2026-10-04T00:00:00Z" }, "72h": { start: "2026-10-03T00:00:00Z", end: "2026-10-06T00:00:00Z" } },
    points: { m: { z: [1917, 1373, 878], cum: [cumSummit, cumSummit.map(v => v / 2), cumSummit.map(v => v / 4)], sl: hours.map(() => -1),
      pct: { "24h": [[0, 1, 7], [0, 1, 4], [0, 0, 1]], "72h": [[2, 9, 16], [1, 6, 11], [0, 2, 5]] }, flag: 85, ...over } },
  };
  const s = snowPointSeries(points, "m");
  if (!s) throw new Error("series");
  return s;
}

describe("page set (C8 page: true) drives generateStaticParams", () => {
  it("keeps only page: true entries, in catalogue order", () => {
    const cat = catalogue([
      washington,
      { ...washington, id: "mount-adams-nh", name: "Mount Adams", page: false },
      { ...washington, id: "wildcat-mountain-nh", name: "Wildcat", kind: "ski" },
    ]);
    expect(pageMountains(cat).map(m => m.id)).toEqual(["mount-washington-nh", "wildcat-mountain-nh"]);
    expect(mountainStaticParams(cat)).toEqual([{ id: "mount-washington-nh" }, { id: "wildcat-mountain-nh" }]);
  });
  it("rejects a broken catalogue rather than building zero pages silently", () => {
    expect(() => mountainStaticParams({ version: 2, mountains: [] })).toThrow();
    expect(() => mountainStaticParams(null)).toThrow();
  });
  describe.skipIf(!existsSync(CATALOGUE))("the real catalogue", () => {
    it("yields one static param per page: true entry, unique slug ids", () => {
      const raw = JSON.parse(readFileSync(CATALOGUE, "utf8")) as { mountains: { page: boolean; id: string }[] };
      const want = raw.mountains.filter(m => m.page === true).map(m => m.id);
      const params = mountainStaticParams(raw);
      expect(params.map(p => p.id)).toEqual(want);
      expect(new Set(params.map(p => p.id)).size).toBe(params.length);
      expect(params.length).toBeGreaterThan(0);
      for (const p of params) expect(p.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    });
  });
});

describe("local time per tz", () => {
  it("knows the offsets, including Newfoundland's half hour", () => {
    expect(tzOffsetMs(Date.parse("2026-10-03T12:00:00Z"), NY)).toBe(-4 * HOUR);           // EDT
    expect(tzOffsetMs(Date.parse("2026-12-03T12:00:00Z"), NY)).toBe(-5 * HOUR);           // EST
    expect(tzOffsetMs(Date.parse("2026-10-03T12:00:00Z"), NL)).toBe(-2.5 * HOUR);         // NDT
    expect(tzOffsetMs(Date.parse("2026-10-03T12:00:00Z"), "America/Halifax")).toBe(-3 * HOUR);
    expect(tzOffsetMs(Date.parse("2026-10-03T12:00:00Z"), "America/Toronto")).toBe(-4 * HOUR);
  });
  it("groups by the local calendar day, not the UTC day", () => {
    expect(localDayKey(Date.parse("2026-10-03T03:59:00Z"), NY)).toBe("2026-10-02");
    expect(localDayKey(Date.parse("2026-10-03T04:00:00Z"), NY)).toBe("2026-10-03");
    expect(localDayKey(Date.parse("2026-10-03T02:29:00Z"), NL)).toBe("2026-10-02");
    expect(localDayKey(Date.parse("2026-10-03T02:30:00Z"), NL)).toBe("2026-10-03");
    expect(localDayKey(Date.parse("2026-10-03T02:30:00Z"), "UTC")).toBe("2026-10-03");
  });
  it("finds local midnight across a DST change", () => {
    expect(localMidnight("2026-10-03", NY)).toBe(Date.parse("2026-10-03T04:00:00Z"));
    expect(localMidnight("2026-11-01", NY)).toBe(Date.parse("2026-11-01T04:00:00Z"));    // DST ends at 2 AM this day
    expect(localMidnight("2026-11-02", NY)).toBe(Date.parse("2026-11-02T05:00:00Z"));
    expect(localMidnight("2026-10-03", NL)).toBe(Date.parse("2026-10-03T02:30:00Z"));
    expect(localMidnight("2026-03-08", NY)).toBe(Date.parse("2026-03-08T05:00:00Z"));    // DST begins at 2 AM this day
    expect(localMidnight("2026-03-09", NY)).toBe(Date.parse("2026-03-09T04:00:00Z"));
    expect(nextDayKey("2026-10-31")).toBe("2026-11-01");
    expect(nextDayKey("2026-12-31")).toBe("2027-01-01");
  });
  it("labels days and clocks in the mountain's tz", () => {
    expect(dayLabel("2026-10-03")).toBe("Sat 3");
    expect(clockLabel(Date.parse("2026-10-03T18:00:00Z"), NY)).toBe("2 PM");
    expect(clockLabel(Date.parse("2026-10-03T18:00:00Z"), NL)).toBe("3:30 PM");
    expect(clockLabel(Date.parse("2026-10-03T04:00:00Z"), NY)).toBe("12 AM");
    expect(whenLabel(Date.parse("2026-10-03T18:00:00Z"), NY)).toBe("Sat 2 PM");
  });
});

describe("window labels name the span (C6), never 'next 24 h'", () => {
  it("writes 'Fri 2 PM to Sat 2 PM' in local time", () => {
    expect(windowLabel("2026-10-02T18:00:00Z", "2026-10-03T18:00:00Z", NY)).toBe("Fri 2 PM to Sat 2 PM");
    expect(windowLabel("2026-10-02T18:00:00Z", "2026-10-05T18:00:00Z", NY)).toBe("Fri 2 PM to Mon 2 PM");
    expect(windowLabel("2026-10-02T18:00:00Z", "2026-10-03T18:00:00Z", NL)).toBe("Fri 3:30 PM to Sat 3:30 PM");
    expect(windowLabel(Date.parse("2026-10-03T00:00:00Z"), Date.parse("2026-10-04T00:00:00Z"), NY)).toBe("Fri 8 PM to Sat 8 PM");
  });
  it("never says 'next'", () => {
    const label = windowLabel("2026-10-03T00:00:00Z", "2026-10-04T00:00:00Z", "America/Toronto");
    expect(label.toLowerCase()).not.toContain("next");
    expect(spanLabel("2026-10-03T00:00:00Z", "2026-10-04T00:00:00Z")).toBe("24 h");
    expect(spanLabel("2026-10-03T00:00:00Z", "2026-10-06T00:00:00Z")).toBe("72 h");
  });
});

describe("forecast grouped by local day: daily new = cumulative differences", () => {
  // origin 23Z Oct 2 = 7 PM EDT; hourly steps; the summit gains a tenth of an inch every hour
  const hours = Array.from({ length: 31 }, (_, i) => i);
  const s = series("2026-10-02T23:00:00Z", hours, hours.map(h => h));

  it("cuts at local midnight and sums back to the run total", () => {
    const days = forecastDays(s, NY);
    expect(days.map(d => d.date)).toEqual(["2026-10-02", "2026-10-03", "2026-10-04"]);
    expect(days[0].start).toBe(Date.parse("2026-10-02T23:00:00Z"));
    expect(days[0].end).toBe(Date.parse("2026-10-03T04:00:00Z"));
    expect(days[1].end).toBe(Date.parse("2026-10-04T04:00:00Z"));
    expect(days[2].end).toBe(Date.parse("2026-10-04T05:00:00Z"));
    expect(days[0].newIn[0]).toBeCloseTo(0.5, 9);     // 5 hours
    expect(days[1].newIn[0]).toBeCloseTo(2.4, 9);     // 24 hours
    expect(days[2].newIn[0]).toBeCloseTo(0.1, 9);     // 1 hour
    expect(days[1].newIn[1]).toBeCloseTo(1.2, 9);     // mid = half
    expect(days[1].newIn[2]).toBeCloseTo(0.6, 9);     // base = quarter
    const total = days.reduce((a, d) => a + d.newIn[0], 0);
    expect(total).toBeCloseTo(s.cumIn[0][s.cumIn[0].length - 1], 9);
    expect(days[2].cumIn[0]).toBeCloseTo(3.0, 9);
    expect(days[0].clippedStart).toBe(true); expect(days[0].clippedEnd).toBe(false);
    expect(days[2].clippedStart).toBe(false); expect(days[2].clippedEnd).toBe(true);
    // each day's new snow is the difference of the cumulative at its boundaries
    for (const d of days) for (const e of [0, 1, 2]) expect(d.newIn[e]).toBeCloseTo(cumAt(s, d.end)[e] - cumAt(s, d.start)[e], 9);
  });
  it("uses the mountain's tz, so the same run cuts differently in Newfoundland", () => {
    const nl = forecastDays(s, NL);
    expect(nl.map(d => d.date)).toEqual(["2026-10-02", "2026-10-03", "2026-10-04"]);
    expect(nl[0].end).toBe(Date.parse("2026-10-03T02:30:00Z"));
    expect(nl[0].newIn[0]).toBeCloseTo(0.35, 9);      // 3.5 hours, blended between the 02Z and 03Z steps
  });
  it("blends between coarse steps at midnight like the paint (C3)", () => {
    // 6-hourly steps from 21Z: 1.2 in falls between the 03Z and 09Z steps; local midnight (04Z) takes a sixth of it
    const c = series("2026-10-02T21:00:00Z", [0, 6, 12, 18], [0, 0, 12, 12]);
    const days = forecastDays(c, NY);
    expect(days.map(d => d.date)).toEqual(["2026-10-02", "2026-10-03"]);
    expect(days[0].newIn[0]).toBeCloseTo(0.2, 9);
    expect(days[1].newIn[0]).toBeCloseTo(1.0, 9);
    expect(days[0].steps).toEqual([0, 1]);
    expect(days[1].steps).toEqual([2, 3]);
  });
  it("carries the snow level over the day's steps and reports none where there is no precipitation", () => {
    const sl = series("2026-10-02T23:00:00Z", [0, 1, 2, 3, 4, 5, 6], [0, 0, 1, 2, 3, 3, 3], { sl: [-1, 200, 180, -1, -1, 150, -1] });
    const days = forecastDays(sl, NY);
    expect(days[0].snowLevelM).toEqual({ min: 1500, max: 2000 });   // steps 0..5: the 04Z step closes the local day
    expect(days[1].snowLevelM).toBeNull();                            // only the 05Z step, no precipitation
    const dry = series("2026-10-02T23:00:00Z", [0, 1, 2], [0, 0, 0]);
    expect(forecastDays(dry, NY)[0].snowLevelM).toBeNull();
  });
  it("is empty for a run with one step", () => {
    expect(forecastDays(series("2026-10-02T23:00:00Z", [0], [0]), NY)).toEqual([]);
  });
});

const pastDay = (date: string, over: Partial<MountainPast["days"][number]> = {}) => ({
  date, window: `24 h ending ${date}T12:00Z`, new_in: [0.3, 0.2, 0.0] as [number, number, number], new_source: "NOHRSC sfav2",
  depth_in: [4.0, 2.0, 0.0] as [number, number, number], depth_source: "SNODAS" as const, ...over,
});
const past = (days: unknown[], over: Record<string, unknown> = {}) => ({ version: 1, id: "mount-washington-nh", tz: NY, generated_at: "2026-10-02T23:42:49Z", days, ...over });

describe("past file (C7) and the past / forecast join", () => {
  it("parses a US file and a Canadian one (no observed snowfall)", () => {
    const us = parseMountainPast(past([pastDay("2026-09-27"), pastDay("2026-09-26")]), "mount-washington-nh");
    expect(us.days.map(d => d.date)).toEqual(["2026-09-26", "2026-09-27"]);   // oldest first even if the file is not
    const ca = parseMountainPast(past([pastDay("2026-09-26", { new_in: null, new_source: null, depth_source: "CaLDAS" })], { id: "marble-mountain-nl", tz: NL }));
    expect(ca.days[0].new_in).toBeNull();
    expect(ca.days[0].depth_source).toBe("CaLDAS");
    expect(latestDepth(us)?.date).toBe("2026-09-27");
    expect(latestDepth(parseMountainPast(past([pastDay("2026-09-26", { depth_in: null, depth_source: null })])))).toBeNull();
    expect(latestDepth(null)).toBeNull();
  });
  it("keeps a per-elevation gap as null (a base point outside the analysis, as lonesome-pine-trails-me.json has)", () => {
    const p = parseMountainPast(past([pastDay("2026-09-26", { new_in: [0.0, 0.0, null], depth_in: [null, null, null] })]));
    expect(p.days[0].new_in).toEqual([0, 0, null]);
    expect(latestDepth(p)).toBeNull();                       // no elevation analysed: nothing to show as depth
    expect(chartTopIn(joinDays(p, []))).toBe(1);
    const rows = joinDays(p, []);
    expect(rows[0].kind === "past" && rows[0].newIn).toEqual([0, 0, null]);
  });
  it("rejects what breaks the contract", () => {
    expect(() => parseMountainPast(past([], { version: 2 }))).toThrow(/version/);
    expect(() => parseMountainPast(past([]), "other-id")).toThrow(/id/);
    expect(() => parseMountainPast(past([pastDay("26-09-2026")]))).toThrow(/date/);
    expect(() => parseMountainPast(past([pastDay("2026-09-26", { new_in: [1, 2] as unknown as [number, number, number] })]))).toThrow(/new_in/);
    expect(() => parseMountainPast(past([pastDay("2026-09-26", { depth_source: "GHCN" as unknown as "SNODAS" })]))).toThrow(/depth_source/);
    expect(() => parseMountainPast(null)).toThrow();
  });
  it("joins past days first, then the forecast days, and keeps Canada's null snowfall as a column", () => {
    const p = parseMountainPast(past([pastDay("2026-09-26"), pastDay("2026-09-27", { new_in: null, new_source: null })]));
    const f = forecastDays(series("2026-10-02T23:00:00Z", [0, 1, 2, 3, 4, 5, 6], [0, 0, 2, 4, 6, 8, 10]), NY);
    const rows = joinDays(p, f);
    expect(rows.map(r => r.kind)).toEqual(["past", "past", "forecast", "forecast"]);
    expect(rows.map(r => r.date)).toEqual(["2026-09-26", "2026-09-27", "2026-10-02", "2026-10-03"]);
    expect(rows[1].newIn).toBeNull();
    expect(rows[2].kind === "forecast" && rows[2].cumIn[0]).toBeCloseTo(0.8, 9);
    expect(rows[3].kind === "forecast" && rows[3].newIn[0]).toBeCloseTo(0.2, 9);
    expect(joinDays(null, f)).toHaveLength(2);
    expect(joinDays(p, [])).toHaveLength(2);
    // the chart's top covers the biggest bar or total, whole inches, at least 1
    expect(chartTopIn(rows)).toBe(1);
    expect(chartTopIn(joinDays(parseMountainPast(past([pastDay("2026-09-26", { new_in: [7.2, 3, 1] })])), []))).toBe(8);
    expect(chartTopIn([])).toBe(1);
  });
  it("places the now rule inside the forecast day that holds now", () => {
    const f = forecastDays(series("2026-10-02T23:00:00Z", [0, 1, 2, 3, 4, 5, 6], [0, 0, 2, 4, 6, 8, 10]), NY);
    const rows = joinDays(parseMountainPast(past([pastDay("2026-09-26")])), f);   // 1 past + 2 forecast columns
    expect(nowFraction(rows, Date.parse("2026-10-03T01:30:00Z"))).toBeCloseTo((1 + 2.5 / 5) / 3, 9);
    expect(nowFraction(rows, Date.parse("2026-10-02T20:00:00Z"))).toBeCloseTo(1 / 3, 9);   // before the origin: the boundary
    expect(nowFraction(rows, Date.parse("2026-10-05T00:00:00Z"))).toBeNull();            // after the run
    expect(nowFraction(rows, 0)).toBeNull();
    expect(nowFraction([], Date.now())).toBeNull();
  });
});

describe("display", () => {
  it("describes the published snow method without assigning NBM skill to secondary coverage", () => {
    expect(SNOW_CREDITS.nbm + PAGE_FOOTER).not.toMatch(/adjusted by|downscaling/);
    expect(snowSamplingNote("nbm_raw", 85)).toContain("no local elevation correction");
    expect(snowSamplingNote("nbm_raw", 255)).toContain("secondary coverage");
    expect(snowSamplingNote("nbm_raw", 255)).not.toContain("NBM baseline");
    expect(snowSamplingNote("nbm_raw", 0)).toBe("");
    expect(snowSamplingNote("lt_additive-a0.5-t1000", 170)).toBe("");
  });
  it("prints feet, metres, inches and the C14 strings", () => {
    expect(feet(1917)).toBe("6,289");
    expect(inches(0.04)).toBe("0.0");
    expect(inches(12.449)).toBe("12.4");
    expect(SNOW_CREDITS.nbm).toContain("not an official NOAA product, and NOAA does not endorse ne-surf.");
    expect(SNOW_CREDITS.ecmwf).toContain("© ECMWF, licensed CC BY 4.0");
    expect(SNOW_CREDITS.caldas).toContain("Data Server End-use Licence of Environment and Climate Change Canada");
    expect(SNOW_CREDITS.snodas).toBe("Snow on the ground in the US (Estimated): NOAA NOHRSC SNODAS, distributed by NSIDC.");
    expect(SNOW_CREDITS.snodasCitation).toContain("https://doi.org/10.7265/N5TB14TC");
    expect(SNOW_CREDITS.nohrsc).toBe("Past snowfall on mountain pages (US): NOAA NOHRSC National Snowfall Analysis.");
    expect(SNOW_CREDITS.mountains).toBe("Mountains and ski areas: © OpenStreetMap contributors, OpenSkiMap (ODbL).");
    expect(PAGE_FOOTER).toBe("Nor’easter estimates are derived from model data. This is not an official NOAA product.");
    expect(LOWER_CONFIDENCE.toLowerCase()).toBe("outside the noaa blend: lower confidence");
    expect(NO_OBSERVED_SNOWFALL).toBe("observed snowfall not available");
  });
});

// vitest still runs a skipped describe's body to collect its tests, so the reads sit behind the same check: on a checkout
// without the generated cache (CI), nothing is opened and the block is reported as skipped.
const HAVE_REAL_RUN = existsSync(join(SNOW, "manifest.json")) && existsSync(CATALOGUE);
function loadRealRun() {
  const manifest = parseSnowManifest(JSON.parse(readFileSync(join(SNOW, "manifest.json"), "utf8")));
  const dir = join(SNOW, ...manifest.index.split("/").slice(0, -1));
  const index = parseSnowIndex(JSON.parse(readFileSync(join(dir, "index.json"), "utf8")));
  const points = parseSnowPoints(JSON.parse(readFileSync(join(dir, index.points), "utf8")), index);
  const pages = pageMountains(JSON.parse(readFileSync(CATALOGUE, "utf8")));
  return { points, pages, index };
}

describe.skipIf(!HAVE_REAL_RUN)("the real run in public/cache/snow", () => {
  const { points, pages } = HAVE_REAL_RUN ? loadRealRun() : ({} as ReturnType<typeof loadRealRun>);

  it("has a point forecast for every page mountain and the day totals close on the run total", () => {
    for (const m of pages) {
      const s = snowPointSeries(points, m.id);
      expect(s, m.id).not.toBeNull();
      const days = forecastDays(s!, m.tz);
      expect(days.length, m.id).toBeGreaterThan(1);
      expect(days[0].date).toBe(localDayKey(s!.times[0], m.tz));
      expect(days[days.length - 1].date).toBe(localDayKey(s!.times[s!.times.length - 1] - 1, m.tz));
      for (const e of [0, 1, 2]) {
        const total = days.reduce((a, d) => a + d.newIn[e], 0);
        expect(total, `${m.id} elev ${e}`).toBeCloseTo(s!.cumIn[e][s!.cumIn[e].length - 1], 6);
      }
      for (let k = 1; k < days.length; k++) expect(days[k].start, m.id).toBe(days[k - 1].end);
    }
  });
  it("names the windows by their span in each mountain's local time", () => {
    for (const w of ["24h", "72h"] as const) {
      const label = windowLabel(points.windows[w].start, points.windows[w].end, NY);
      expect(label).toMatch(/^[A-Z][a-z]{2} \d{1,2}(:\d{2})? [AP]M to [A-Z][a-z]{2} \d{1,2}(:\d{2})? [AP]M$/);
      expect(spanLabel(points.windows[w].start, points.windows[w].end)).toBe(w === "24h" ? "24 h" : "72 h");
    }
  });
  it("joins every page mountain's past file (C7) with its forecast", () => {
    let seen = 0;
    for (const m of pages) {
      const file = join(SNOW, "past", `${m.id}.json`);
      if (!existsSync(file)) continue;
      seen++;
      const p = parseMountainPast(JSON.parse(readFileSync(file, "utf8")), m.id);
      expect(p.tz, m.id).toBe(m.tz);
      expect(p.days, m.id).toHaveLength(7);
      for (let k = 1; k < p.days.length; k++) expect(p.days[k].date > p.days[k - 1].date, m.id).toBe(true);
      const rows = joinDays(p, forecastDays(snowPointSeries(points, m.id)!, m.tz));
      expect(rows.slice(0, 7).every(r => r.kind === "past"), m.id).toBe(true);
      expect(rows.slice(7).every(r => r.kind === "forecast"), m.id).toBe(true);
      // Canada: no observed snowfall; US: the NOHRSC analysis, or nothing yet for a day not analysed (today's 12Z day)
      const canada = m.tz !== NY;
      for (const d of p.days) {
        if (canada || d.new_source === null) { expect(d.new_source, m.id).toBeNull(); expect(d.new_in, m.id).toBeNull(); }
        else expect(d.new_source, m.id).toMatch(/NOHRSC/);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("MountainView static HTML (what the prerender carries before any fetch)", () => {
  it("renders the header, the snow-mode back link and the C14 footer for a US peak, a Canadian ski area and a Newfoundland entry", async () => {
    const { renderToString } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { default: MountainView } = await import("@/components/mountains/MountainView");
    const tremblant: Mountain = { ...washington, id: "mont-tremblant-qc", name: "Mont Tremblant", kind: "ski", region: "Laurentians", summit_m: 875, mid_m: 560, base_m: 245, tz: "America/Toronto" };
    const marble: Mountain = { ...washington, id: "marble-mountain-nl", name: "Marble Mountain", kind: "ski", region: "Western Newfoundland", summit_m: 468, mid_m: 238, base_m: 19, tz: NL };
    for (const m of [washington, tremblant, marble]) {
      // React separates adjacent text expressions with <!-- --> in SSR; the assertions read the text as a browser shows it
      const html = renderToString(createElement(MountainView, { id: m.id, mountain: m, catalogueDate: "2026-10-02T23:22:57Z", cams: 2 })).replace(/<!-- -->/g, "");
      expect(html, m.id).toContain(m.name);
      expect(html, m.id).toContain(`href="/?snow=1&amp;m=${m.id}"`);
      expect(html, m.id).toContain(`${feet(m.summit_m)} ft`);
      expect(html, m.id).toContain(`${feet(m.base_m)} ft`);
      expect(html, m.id).toContain(m.kind === "ski" ? "Ski area" : "Peak");
      expect(html, m.id).toContain("Estimated snow on the ground");
      expect(html, m.id).toContain(PAGE_FOOTER);
      expect(html, m.id).toContain(SNOW_CREDITS.mountains.replace("©", "©"));
      expect(html, m.id).toContain("2 webcams");
      expect(html, m.id).toContain("More forecast options");
      expect(html, m.id).toContain("Back to my feed");
      expect(html, m.id).toContain("Share this forecast");
      expect(html, m.id).not.toContain("next 24");
    }
    // an id the catalogue does not know (the build never emits it, but the client guards it too)
    const unknown = renderToString(createElement(MountainView, { id: "nowhere-xx" }));
    expect(unknown).toContain("Loading the mountain");
  });
});

describe.skipIf(!HAVE_REAL_RUN)("the chart, windows and credits rendered from the real run", () => {
  const { points, pages, index } = HAVE_REAL_RUN ? loadRealRun() : ({} as ReturnType<typeof loadRealRun>);
  const readPast = (id: string) => { const f = join(SNOW, "past", `${id}.json`); return existsSync(f) ? parseMountainPast(JSON.parse(readFileSync(f, "utf8")), id) : null; };
  const render = async (el: unknown) => {
    const { renderToString } = await import("react-dom/server");
    return renderToString(el as Parameters<typeof renderToString>[0]).replace(/<!-- -->/g, "");
  };
  const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

  it("separates history from the forecast, limits each page to a week and distinguishes missing measurements from zero", async () => {
    const {createElement} = await import("react");
    const {default:SnowDays}=await import("@/components/mountains/SnowDays");
    const us = pages.find(m => m.tz === NY && readPast(m.id)?.days.some(d => d.new_source !== null));
    const ca = pages.find(m => m.tz !== NY && readPast(m.id));
    expect(us && ca).toBeTruthy();
    for(const m of [us!,ca!]){
      const p=readPast(m.id)!, f=forecastDays(snowPointSeries(points,m.id)!,m.tz);
      const renderDays=(rows:ReturnType<typeof joinDays>)=>render(createElement(SnowDays,{rows,tz:m.tz,level:0}));
      const html=await renderDays(joinDays(p,f));
      expect(count(html,/<em /g)).toBe(Math.min(f.length,7));
      expect(html).toContain("Forecast");
      expect(html).toContain("Past week");
      expect(html).toContain(">"+Number(inches(f[0].newIn[0]))+"</b>");
      const history=await renderDays(joinDays(p,[]));
      expect(count(history,/<b>—<\/b>/g)).toBe(p.days.filter(d=>d.new_in?.[0]==null).length);
      expect(count(await renderDays(joinDays(null,f)),/<em /g)).toBe(Math.min(f.length,7));
    }
  });

  it("names both windows by their span in the mountain's local time and shows p50 with the p10 to p90 range", async () => {
    const { createElement } = await import("react");
    const { Windows } = await import("@/components/mountains/MountainView");
    const m = pages.find(x => x.tz === NL) ?? pages[0];
    const s = structuredClone(snowPointSeries(points, m.id)!);
    delete s.pctMask;
    const legacy = await render(createElement(Windows, { series: s, tz: m.tz }));
    expect(count(legacy, /Range unavailable/g)).toBe(6);
    s.pctMask = { "24h": 7, "72h": 7 };
    s.windows["24h"].source = { product: "qpf24", cycle: index.inputs.nbm.cycle };
    s.windows["72h"].source = { product: "qpf72", cycle: index.inputs.nbm.cycle };
    const html = await render(createElement(Windows, { series: s, tz: m.tz }));
    expect(html).toContain(windowLabel(s.windows["24h"].start, s.windows["24h"].end, m.tz));
    expect(html).toContain(windowLabel(s.windows["72h"].start, s.windows["72h"].end, m.tz));
    expect(html).toContain(">24 h<"); expect(html).toContain(">72 h<");
    expect(html.toLowerCase()).not.toContain("next 24"); expect(html.toLowerCase()).not.toContain("next 72");
    expect(count(html, /class="mp-range-row"/g)).toBe(6);
    const [p10, p50, p90] = s.pctIn["72h"][0];
    expect(html).toContain(`${inches(p50)} in`);
    if(inches(p10)!==inches(p90))expect(html).toContain(`<small>(${inches(p10)}–${inches(p90)})</small>`);
    else expect(html).not.toContain(`<small>(${inches(p10)}–${inches(p90)})</small>`);
  });

  it("credits only the sources the page shows: SNODAS + NOHRSC for the US, CaLDAS for Canada, ECMWF where the flag is 255", async () => {
    const { createElement } = await import("react");
    const { Credits } = await import("@/components/mountains/MountainView");
    const usPast = parseMountainPast(past([pastDay("2026-09-26")]));
    const caPast = parseMountainPast(past([pastDay("2026-09-26", { new_in: null, new_source: null, depth_source: "CaLDAS" })], { id: "marble-mountain-nl", tz: NL }));
    const us = await render(createElement(Credits, { pastFile: usPast, lowConfidence: false, fill: "ecmwf" }));
    expect(us).toContain(SNOW_CREDITS.snodas); expect(us).toContain(SNOW_CREDITS.snodasCitation); expect(us).toContain(SNOW_CREDITS.nohrsc);
    expect(us).not.toContain(SNOW_CREDITS.caldas); expect(us).not.toContain("ECMWF");
    const ca = await render(createElement(Credits, { pastFile: caPast, lowConfidence: true, fill: "ecmwf" }));
    expect(ca).toContain(SNOW_CREDITS.caldas); expect(ca).toContain(SNOW_CREDITS.ecmwf.replace("©", "©"));
    expect(ca).not.toContain(SNOW_CREDITS.snodas); expect(ca).not.toContain(SNOW_CREDITS.nohrsc);
    for (const html of [us, ca]) { expect(html).toContain(SNOW_CREDITS.nbm.replace("&", "&amp;")); expect(html).toContain(SNOW_CREDITS.gfs); expect(html).toContain(SNOW_CREDITS.mountains); }
  });
});
