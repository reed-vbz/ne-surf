// One timeline for radar + snow (lib/weatherTimeline.ts): the two sides keep their own scales, Now sits between them,
// positions round-trip, and the ticks name the radar hours and the forecast days.
import { describe, expect, it } from "vitest";
import { RADAR_SHARE, tickLabelWidth, timeline, timelineStep, timelineTicks, tToX, xToT } from "../weatherTimeline";

const H = 3_600_000;
const NOW = Date.parse("2026-10-14T02:46:00Z");   // Tue 10:46 PM in New York
const radar = { start: NOW - 2 * H, end: NOW };
const snow = { start: NOW - 9 * H, end: NOW + 5 * 24 * H };

describe("timeline", () => {
  it("puts the radar's two hours on the left share and the forecast on the rest, Now between them", () => {
    const tl = timeline({ radar, snow, now: NOW + 60_000 })!;
    expect(tl.now).toBe(NOW);   // the newest frame is "now", not the wall clock
    expect(tl.split).toBe(RADAR_SHARE);
    expect(tToX(tl, NOW - H)).toBeCloseTo(RADAR_SHARE / 2, 6);
    expect(tToX(tl, NOW + 2.5 * 24 * H)).toBeCloseTo(RADAR_SHARE + (1 - RADAR_SHARE) / 2, 6);
    for (const t of [NOW - 2 * H, NOW - 37 * 60_000, NOW, NOW + 7 * H, snow.end]) expect(xToT(tl, tToX(tl, t))).toBeCloseTo(t, 3);
  });
  it("is the radar alone when the run is off, stale or has nothing ahead, and the forecast alone when the radar is off", () => {
    expect(timeline({ radar, snow: null, now: NOW })).toMatchObject({ tMin: radar.start, tMax: NOW, split: 1, hasRadar: true, hasSnow: false });
    expect(timeline({ radar, snow: { start: NOW - 48 * H, end: NOW - H }, now: NOW })).toMatchObject({ hasRadar: true, hasSnow: false });
    const only = timeline({ radar: null, snow, now: NOW })!;
    expect(only).toMatchObject({ tMin: snow.start, tMax: snow.end, hasRadar: false, hasSnow: true });
    expect(only.split).toBeCloseTo(9 / (9 + 120), 6);
    expect(timeline({ radar: null, snow: { start: NOW + H, end: NOW + 48 * H }, now: NOW })!.split).toBeNull();
    expect(timeline({ radar: null, snow: null, now: NOW })).toBeNull();
  });
  it("steps two minutes on the radar side and an hour on the forecast side", () => {
    const tl = timeline({ radar, snow, now: NOW })!;
    expect(timelineStep(tl, NOW - H)).toBe(120_000);
    expect(timelineStep(tl, NOW + H)).toBe(H);
  });
  it("labels the radar hours, Now, and the forecast's local midnights", () => {
    // the oldest frame is 118 minutes old (sixty 2-minute scans), and "−2 h" still marks the start of the track
    const tl = timeline({ radar: { start: NOW - 118 * 60_000, end: NOW }, snow, now: NOW })!;
    const ticks = timelineTicks(tl);
    expect(ticks[0].x).toBe(0);
    expect(ticks.map((t) => t.label).slice(0, 3)).toEqual(["−2 h", "−1 h", "now"]);
    expect(ticks.find((t) => t.label === "now")?.strong).toBe(true);
    const days = ticks.slice(3).map((t) => t.label);
    // Wed midnight is 74 minutes after Now (0.7 % of the track away): it would sit on the Now mark, so it is skipped
    expect(days).toEqual(["Thu", "Fri", "Sat", "Sun"]);
    // a narrow bar asks for wider spacing: the days are 0.14 of the track apart here (and Thu is 0.15 from Now), so a 0.2 gap
    // keeps every other one, starting from the first that clears the Now mark
    expect(timelineTicks(tl, "America/New_York", 0.2).map((t) => t.label)).toEqual(["−2 h", "now", "Fri", "Sun"]);   // and no "−1 h"
    for (let i = 1; i < ticks.length; i++) expect(ticks[i].x).toBeGreaterThan(ticks[i - 1].x);
  });
  it("never lets two labels touch on a track of known width, and keeps Now when the bar is squeezed", () => {
    const tl = timeline({ radar: { start: NOW - 118 * 60_000, end: NOW }, snow, now: NOW })!;
    const only = timeline({ radar: null, snow, now: NOW })!;
    for (const t of [tl, only]) for (const w of [24, 60, 120, 234, 300, 520]) for (const gap of [0.06, 0.11]) {
      const ticks = timelineTicks(t, "America/New_York", gap, w);
      const boxes = ticks.map((k) => { const c = k.x * w, lw = tickLabelWidth(k.label), a = k.align === "start" ? c : k.align === "end" ? c - lw : c - lw / 2; return [a, a + lw]; });
      for (const [a, b] of boxes) { expect(a).toBeGreaterThanOrEqual(0); expect(b).toBeLessThanOrEqual(w); }
      for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThanOrEqual(boxes[i - 1][1] + 6);
      if (w >= 60) expect(ticks.some((k) => k.label === "now")).toBe(true);
    }
    // a 234 px phone track: the forecast-only bar's Now sits 7 % in; the first day clears it instead of starting under it
    expect(timelineTicks(only, "America/New_York", 0.11, 234).map((k) => k.label)[0]).toBe("now");
  });
});
