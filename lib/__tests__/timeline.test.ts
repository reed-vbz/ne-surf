import { describe, expect, it } from "vitest";
import { timelineDays, timelineHours, M_TO_FT } from "../timeline";
import { SPOTS } from "../spots";
import { byDay, type ForecastPoint } from "../forecast";
import { faceLabel } from "../display";
import { tierFor } from "../colors";

const spot = SPOTS.find((s) => s.id === "hampton-beach-nh")!;
const mk = (iso: string, o: { score?: number; face?: number; trains?: Array<[number, number, number]>; wind?: [number, number, number?, ("hrrr" | "gfs")?]; tide?: number } = {}): ForecastPoint => ({
  hour: 0, valid_time: iso,
  cond: { trains: (o.trains ?? [[1, 8, 90]]).map(([hs, tp, dp]) => ({ hs, tp, dp, kind: "swell" as const })),
          wind: o.wind ? { speed_kts: o.wind[0], dir_from_deg: o.wind[1], gust_kts: o.wind[2], source: o.wind[3] } : null,
          tide: o.tide != null ? { state: "mid", phase: "rising", height_m: o.tide, range_fraction: 0.5 } : null },
  result: { score: o.score ?? 40, band: "fair", color: "yellow", face_ft: o.face ?? 3, face_m: (o.face ?? 3) / M_TO_FT,
    components: { swell_angle: 1, swell_size: 1, swell_period: 1, wind: 1, tide: 1 }, dominant: { hs: 1, tp: 8, dp: 90, kind: "swell" }, usable_hs_m: 1,
    nearshore: { xi: null, breaker: "unknown", shape: 1, method: "x" }, reasons: [] },
});

describe("timelineHours", () => {
  it("converts units and combines trains by energy", () => {
    const [h] = timelineHours(spot, [mk("2026-09-29T17:00:00Z", { trains: [[1, 8, 90], [1, 12, 120]], wind: [10, 270, 15, "hrrr"], tide: 1 })], new Set([Date.parse("2026-09-29T17:00:00Z")]));
    expect(h.swellFt).toBeCloseTo(Math.SQRT2 * 3.28084, 6);
    expect(h.tideFt).toBeCloseTo(3.28084, 6);
    expect(h.windKts).toBe(10); expect(h.gustKts).toBe(15); expect(h.windSource).toBe("hrrr");
    expect(h.native).toBe(true); expect(h.daylight).toBe(true);
    expect(h.day).toBe("2026-09-29");
    expect(h.windLabel).toBe("offshore");   // Hampton faces ~E; a west wind blows offshore
  });
  it("groups by New York day and flags filled hours", () => {
    const [h] = timelineHours(spot, [mk("2026-09-30T03:00:00Z")], new Set());
    expect(h.day).toBe("2026-09-29");   // 11 PM EDT
    expect(h.native).toBe(false); expect(h.daylight).toBe(false);
  });
});

describe("timelineDays", () => {
  it("summarises daylight hours and drops a day with none", () => {
    const hours = timelineHours(spot, [
      mk("2026-09-29T04:00:00Z", { face: 9 }),              // midnight: excluded from the range
      mk("2026-09-29T14:00:00Z", { face: 2.2, score: 20 }), mk("2026-09-29T18:00:00Z", { face: 3.4, score: 65 }),
      mk("2026-10-01T04:30:00Z", { face: 1 }),               // a night-only stub day
    ], new Set());
    const days = timelineDays(hours, ["2026-09-29", "2026-10-01"]);
    expect(days.map((d) => d.key)).toEqual(["2026-09-29"]);
    expect(days[0].size).toBe("~3.5 ft"); expect(days[0].tier).toBe("green"); expect(days[0].name).toBe("TUE"); expect(days[0].date).toBe("29");
  });
  it("sizes a day exactly like the widget's day bar (the Forecast tool's best window, as faceLabel prints it)", () => {
    const pts = [
      mk("2026-09-29T13:00:00Z", { face: 2.1, score: 50 }), mk("2026-09-29T16:00:00Z", { face: 4.2, score: 50 }),   // a tie: bigger surf wins
      mk("2026-09-29T19:00:00Z", { face: 6, score: 30 }), mk("2026-09-30T02:00:00Z", { face: 9, score: 90 }),       // 10 PM: not daylight
      mk("2026-10-02T15:00:00Z", { face: 0.3, score: 5 }),
      // 10/03: the single best hour (10 AM, 80) sits between two weak ones, so the bar holds it down and picks 1 PM instead
      mk("2026-10-03T13:00:00Z", { face: 2, score: 50 }), mk("2026-10-03T14:00:00Z", { face: 3, score: 80 }), mk("2026-10-03T15:00:00Z", { face: 5, score: 20 }),
      mk("2026-10-03T16:00:00Z", { face: 4, score: 60 }), mk("2026-10-03T17:00:00Z", { face: 4.5, score: 60 }), mk("2026-10-03T18:00:00Z", { face: 3, score: 55 }),
    ];
    const days = timelineDays(timelineHours(spot, pts, new Set()), ["2026-09-29", "2026-10-02", "2026-10-03"]);
    const bars = byDay(pts, spot.location);
    expect(days.map((d) => d.size)).toEqual(["~4 ft", "Flat", "~4.5 ft"]);
    expect(new Date(days[2].bestT).toISOString()).toBe("2026-10-03T17:00:00.000Z");
    days.forEach((d) => { const bar = bars.find((b) => b.day === d.key)!.best;
      expect(d.size).toBe(faceLabel(bar.result.face_ft)); expect(d.tier).toBe(tierFor(bar.result.score)); });
  });
});
