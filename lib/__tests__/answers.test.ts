// The phone sheet's answers (lib/answers.ts): the week's good windows, today's hours still to come, and the words around them.
import { describe, expect, it } from "vitest";
import {
  coastWindWords, compassWords, dayWindow, hourWord, localDay, snowWords, surfNow, surfWeek, weekdayWord, whereShort, whereWords, windWords,
  type BreakForecast, type BreakHour,
} from "../answers";

const H = 3_600_000;
// Mon Oct 19 2026, midnight EDT (04Z); no clock change inside the week
const day0 = Date.UTC(2026, 9, 19, 4);
/** local hour `h` on day `d` of the week */
const at = (d: number, h: number) => day0 + (d * 24 + h) * H;
const days = Array.from({ length: 7 }, (_, d) => localDay(at(d, 12)));

/** A break: 1 ft and Poor every hour, light offshore wind, daylight 7 AM–6 PM; `set` overrides hours. Best of a day = its top daylight score. */
function brk(id: string, name: string, state: string, set: Record<number, Partial<BreakHour>> = {}): BreakForecast {
  const hours: BreakHour[] = [];
  for (let i = 0; i < 7 * 24; i++) {
    const t = day0 + i * H, lh = i % 24;
    hours.push({ t, ft: 1, tier: "poor", score: 10, windKts: 8, windLabel: "offshore", swellFt: 1, tp: 6, daylight: lh >= 7 && lh <= 18, ...set[t] });
  }
  const bestOf: Record<string, number> = {};
  for (const h of hours) {
    if (!h.daylight) continue;
    const k = localDay(h.t), cur = bestOf[k];
    if (cur == null || h.score > hours.find((x) => x.t === cur)!.score) bestOf[k] = h.t;
  }
  return { id, name, state, hours, bestOf };
}
const good = (ft: number, score: number, more: Partial<BreakHour> = {}): Partial<BreakHour> => ({ ft, score, tier: "green", ...more });

describe("dayWindow", () => {
  it("is the hour the most Good breaks share, biggest first, with their wind and swell", () => {
    const thu = [
      brk("ogunquit", "Ogunquit", "ME", { [at(3, 17)]: good(4.5, 80, { windKts: 4, windLabel: "glassy", swellFt: 5.2, tp: 9 }) }),
      brk("fortunes", "Fortunes Rocks", "ME", { [at(3, 17)]: good(4.4, 75, { windKts: 5, windLabel: "glassy", swellFt: 5.1, tp: 9 }) }),
      // Good alone at 9 AM, and at a higher score: one break is not a window two can share
      brk("wallis", "Wallis Sands", "NH", { [at(3, 9)]: good(3, 85) }),
    ];
    const w = dayWindow(thu, days[3])!;
    expect(w.t).toBe(at(3, 17));
    expect(w.tier).toBe("green");
    expect(w.breaks.map((b) => b.id)).toEqual(["ogunquit", "fortunes"]);
    expect([w.ftLo, w.ftHi]).toEqual([4.5, 4.5]);
    expect(w.wind).toEqual({ lo: 4, hi: 5, label: "glassy" });
    expect(w.swell).toEqual({ ft: 5.2, tp: 9 });
  });
  it("takes the day's best rating when nothing is Good", () => {
    const w = dayWindow([brk("a", "A", "NH", { [at(1, 10)]: { tier: "moderate", ft: 2, score: 40 } }), brk("b", "B", "NH")], days[1])!;
    expect(w.tier).toBe("moderate");
    expect(w.t).toBe(at(1, 10));
    expect(w.breaks.map((b) => b.id)).toEqual(["a"]);
  });
  it("today, past the forecast's pick: the best daylight hour still to come, never one after sunset", () => {
    const b = brk("a", "A", "NH", {
      [at(0, 9)]: good(3, 90),                                                // this morning: gone
      [at(0, 16)]: { tier: "moderate", ft: 2, score: 40 },
      [at(0, 20)]: { tier: "green", ft: 3, score: 95, daylight: false },      // after dark
    });
    const w = dayWindow([b], days[0], at(0, 14))!;
    expect(w.t).toBe(at(0, 16));
    expect(w.tier).toBe("moderate");
    // after the last daylight hour, today has no window
    expect(dayWindow([b], days[0], at(0, 19))).toBeNull();
  });
});

describe("surfWeek", () => {
  const now = at(0, 14);
  const breaks = [
    brk("d", "D", "NH", { [at(0, 17)]: good(3, 70) }),
    brk("e", "E", "NH", { [at(0, 9)]: good(6, 95) }),                         // big, but this morning: not in today's strip
    brk("ogunquit", "Ogunquit", "ME", { [at(3, 17)]: good(4.5, 80) }),
    brk("fortunes", "Fortunes Rocks", "ME", { [at(3, 17)]: good(4.4, 75) }),
    brk("wallis", "Wallis Sands", "NH", { [at(3, 9)]: good(5, 60) }),       // Thursday's biggest, at another hour
  ];
  const wk = surfWeek(breaks, days, now);
  it("puts the best window first and the soonest other Good day second", () => {
    expect(wk.best?.day).toBe(days[3]);
    expect(wk.best?.breaks.map((b) => b.id)).toEqual(["ogunquit", "fortunes"]);
    expect(wk.also?.day).toBe(days[0]);
    expect(wk.also?.t).toBe(at(0, 17));
    expect(wk.good.map((w) => w.day)).toEqual([days[0], days[3]]);
  });
  it("gives each strip day its rating and its biggest Good height; today only counts what is still to come", () => {
    expect(wk.days[0]).toEqual({ day: days[0], tier: "green", ft: 3, t: at(0, 17) });
    expect(wk.days[3].ft).toBe(5);
    expect(wk.days[3].t).toBe(at(3, 17));
    expect(wk.days[1].tier).toBe("poor");
  });
  it("has no second window when nothing is Good", () => {
    const flat = surfWeek([brk("a", "A", "NH", { [at(2, 12)]: { tier: "moderate", ft: 2, score: 40 } })], days, now);
    expect(flat.best?.tier).toBe("moderate");
    expect(flat.best?.day).toBe(days[2]);
    expect(flat.also).toBeNull();
    expect(flat.good).toEqual([]);
  });
  it("is empty before the forecast is in", () => {
    const none = surfWeek([], days, now);
    expect(none.best).toBeNull();
    expect(none.days.every((d) => d.tier === null && d.ft === null)).toBe(true);
  });
});

describe("surfNow", () => {
  it("is the coast's height range and best rating at the hour", () => {
    const now = at(0, 14);
    const s = surfNow([brk("a", "A", "NH", { [now]: { ft: 1.2 } }), brk("b", "B", "NH", { [now]: { ft: 2.6, tier: "moderate" } })], now);
    expect(s).toEqual({ lo: 1, hi: 2.5, tier: "moderate" });
  });
});

describe("words", () => {
  const w = (breaks: Array<{ name: string; state: string }>) => ({ day: "", t: 0, tier: "green" as const, ftLo: 1, ftHi: 1, wind: null, swell: null,
    breaks: breaks.map((b, i) => ({ id: String(i), ft: 1, score: 1, ...b })) });
  it("names one break, one state's breaks, or a count", () => {
    expect(whereWords(w([{ name: "Fortunes Rocks", state: "ME" }]))).toBe("at Fortunes Rocks");
    expect(whereWords(w([{ name: "A", state: "ME" }, { name: "B", state: "ME" }]))).toBe("at 2 Maine breaks");
    expect(whereWords(w([{ name: "A", state: "ME" }, { name: "B", state: "NH" }, { name: "C", state: "NH" }]))).toBe("at 3 breaks");
    expect(whereShort(w([{ name: "A", state: "NH" }, { name: "B", state: "NH" }]))).toBe("in NH");
    expect(whereShort(w([{ name: "A", state: "ME" }, { name: "B", state: "NH" }]))).toBe("at 2 breaks");
  });
  it("says the wind as a surfer reads it", () => {
    expect(windWords({ lo: 4, hi: 4, label: "glassy" })).toBe("Glassy, 4 kt");
    expect(windWords({ lo: 6, hi: 8, label: "offshore" })).toBe("Offshore, 6–8 kt");
    expect(windWords({ lo: 12, hi: 12, label: "cross" })).toBe("Cross-shore, 12 kt");
    expect(windWords({ lo: 8, hi: 8, label: null })).toBe("8 kt");
    expect(windWords(null)).toBeNull();
  });
  it("names hours and days in New York time", () => {
    expect(hourWord(at(3, 17))).toBe("5 PM");
    expect(hourWord(at(3, 12))).toBe("noon");
    expect(hourWord(at(3, 0))).toBe("midnight");
    expect(weekdayWord(at(3, 17))).toBe("Thu");
    expect(compassWords(337.5)).toBe("north-northwest");
    expect(compassWords(-90)).toBe("west");
  });
});

describe("coastWindWords", () => {
  it("gives the range, the mean direction of the real winds and the shared word", () => {
    expect(coastWindWords([{ kts: 9, from: 337, label: "offshore" }, { kts: 10, from: 330, label: "offshore" }, { kts: 3, from: 200, label: "glassy" }]))
      .toBe("3–10 kt from the north-northwest, offshore");
  });
  it("says 'at most breaks' for a majority and nothing for a split", () => {
    expect(coastWindWords([{ kts: 9, from: 0, label: "offshore" }, { kts: 9, from: 0, label: "offshore" }, { kts: 9, from: 0, label: "cross-off" }]))
      .toBe("9 kt from the north, offshore at most breaks");
    expect(coastWindWords([{ kts: 9, from: 0, label: "offshore" }, { kts: 9, from: 0, label: "onshore" }, { kts: 9, from: 0, label: "cross" }]))
      .toBe("9 kt from the north");
  });
  it("calls a calm coast light, and is null without wind", () => {
    expect(coastWindWords([{ kts: 2, from: 90, label: "glassy" }, { kts: 4, from: 270, label: "offshore" }])).toBe("Light, 2–4 kt: glassy at the breaks");
    expect(coastWindWords([{ kts: null, from: null, label: null }])).toBeNull();
  });
});

describe("snowWords", () => {
  it("says a dry week in words", () => {
    expect(snowWords([{ region: "White Mtns", inches: 0, top: null }, { region: "Adirondacks", inches: 4, top: "Whiteface" }], "Wed Oct 28").headline)
      .toBe("No new snow in New England's mountains through Wed Oct 28.");
  });
  it("leads with New England's most and counts its snowy ranges", () => {
    const s = snowWords([
      { region: "Greens", inches: 0.5, top: "Jay Peak" }, { region: "White Mtns", inches: 3.4, top: "Mount Washington" }, { region: "Adirondacks", inches: 8, top: "Whiteface" },
    ], "Wed Oct 28");
    expect(s.headline).toBe("Up to 3 in at Mount Washington by Wed Oct 28; snow in 2 New England ranges.");
    expect(s.wet.map((r) => r.range)).toEqual(["the White Mountains", "the Green Mountains"]);
    expect(snowWords([{ region: "Greens", inches: 0.4, top: "Jay Peak" }], "Sat 2 AM").headline).toBe("A dusting at Jay Peak by Sat 2 AM.");
    expect(snowWords([{ region: "Greens", inches: 0.4, top: "Jay Peak" }, { region: "White Mtns", inches: 0.6, top: "Mount Washington" }], "Sat 2 AM").headline)
      .toBe("A dusting in 2 New England ranges by Sat 2 AM, the most at Mount Washington.");
  });
});
