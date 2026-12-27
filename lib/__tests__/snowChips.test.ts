// Snow chips and flakes (F-E): docs/snow-design.md 5.5 and 6.2 "F-E"; docs/snow-contracts.md C3, C6, C8.
// Priority maths (bigger totals win, zero chips -100), minZoom filtering, label format by zoom, chip value = page value.
import { describe, expect, it } from "vitest";
import type { Mountain } from "../mountains";
import { snowPointValue, type SnowPoints } from "../snow";
import {
  SNOW_CHIP_GROUP, SNOW_CHIP_LIFT_M, SNOW_CHIP_NAME_ZOOM, SNOW_CHIP_ZERO_PRIORITY, SNOW_RAMP_BREAKS, buildSnowChips,
  formatSnowInches, isSnowChipCandidate, snowChipCharacterSet, snowChipColor, snowChipInk, snowChipPriority, snowChipText,
  chipWidthPx, snowChipTooltip, snowRampBand, stableSnowChips, type Rgba,
} from "@/components/map/snowChips";

const HOUR = 3_600_000;
const ORIGIN = "2026-01-03T00:00:00Z";
const T0 = Date.parse(ORIGIN);

function mountain(id: string, over: Partial<Mountain> = {}): Mountain {
  return {
    id, name: id, kind: "ski", region: "White Mtns", lon: -71.3, lat: 44.27,
    summit: [-71.3033, 44.2706, 1917], mid: [-71.3, 44.27, 1200], base: [-71.28, 44.26, 600],
    summit_m: 1917, mid_m: 1200, base_m: 600, curated: false, page: true, minZoom: 8, prominence_m: 1872,
    tz: "America/New_York", source: "test", ...over,
  };
}

/** points.json (C6): cum in tenths of an inch (scale 0.1) at hours [0, 3, 6]; rows = summit, mid, base. */
function points(cum: Record<string, [number, number, number]>): SnowPoints {
  const pts: SnowPoints["points"] = {};
  for (const [id, row] of Object.entries(cum)) {
    pts[id] = {
      z: [1917, 1200, 600], cum: [row, row.map((v) => v / 2), row.map((v) => v / 4)], sl: [80, 90, 100],
      pct: { "24h": [[0, 0, 0]], "72h": [[0, 0, 0]] }, flag: 255,
    };
  }
  return {
    version: 1, run: "2026010300", origin: ORIGIN, hours: [0, 3, 6], scale: 0.1,
    windows: { "24h": { start: ORIGIN, end: ORIGIN }, "72h": { start: ORIGIN, end: ORIGIN } }, points: pts,
  };
}

/** WCAG contrast ratio of two sRGB colours. */
function contrast(a: Rgba, b: Rgba): number {
  const lum = ([r, g, bl]: Rgba) => {
    const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bl);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("snow chip priority", () => {
  it("is ten times the total, so bigger totals win the collision", () => {
    expect(snowChipPriority(14)).toBe(140);
    expect(snowChipPriority(0.44)).toBe(4);
    expect(snowChipPriority(6)).toBeGreaterThan(snowChipPriority(4));
    expect(snowChipPriority(4)).toBeGreaterThan(snowChipPriority(0.4));
    expect(snowChipPriority(0.1)).toBeGreaterThan(snowChipPriority(0));
  });
  it("caps at 1000", () => {
    expect(snowChipPriority(100)).toBe(1000);
    expect(snowChipPriority(250)).toBe(1000);
  });
  it("gives chips that read 0 priority -100", () => {
    expect(SNOW_CHIP_ZERO_PRIORITY).toBe(-100);
    expect(snowChipPriority(0)).toBe(-100);
    expect(snowChipPriority(0.04)).toBe(-100);
    expect(snowChipPriority(Number.NaN)).toBe(-100);
    expect(snowChipPriority(-3)).toBe(-100);
  });
});

describe("snow chip candidates (minZoom, C8)", () => {
  it("shows curated mountains at every zoom and the rest from their minZoom", () => {
    expect(isSnowChipCandidate({ curated: true, minZoom: 10 }, 4)).toBe(true);
    expect(isSnowChipCandidate({ curated: false, minZoom: 8 }, 7.99)).toBe(false);
    expect(isSnowChipCandidate({ curated: false, minZoom: 8 }, 8)).toBe(true);
    expect(isSnowChipCandidate({ curated: false, minZoom: 8 }, 11)).toBe(true);
  });
  it("filters the built chips by zoom", () => {
    const ms = [mountain("washington", { curated: true, minZoom: 5 }), mountain("wildcat", { minZoom: 8 }), mountain("cannon", { minZoom: 10 })];
    const pts = points({ washington: [0, 40, 140], wildcat: [0, 20, 60], cannon: [0, 10, 30] });
    const ids = (zoom: number) => buildSnowChips({ mountains: ms, points: pts, t: T0 + 6 * HOUR, zoom, dark: true }).map((c) => c.id);
    expect(ids(5)).toEqual(["washington"]);
    expect(ids(8)).toEqual(["washington", "wildcat"]);
    expect(ids(10)).toEqual(["washington", "wildcat", "cannon"]);
  });
});

describe("snow chip label by zoom", () => {
  it("formats the number: 0 below 0.1 in, one decimal below 1 in, whole inches from there", () => {
    expect(formatSnowInches(0)).toBe("0");
    expect(formatSnowInches(0.04)).toBe("0");
    expect(formatSnowInches(0.44)).toBe("0.4");
    expect(formatSnowInches(0.96)).toBe("1");
    expect(formatSnowInches(14.4)).toBe("14");
    expect(formatSnowInches(14.5)).toBe("15");
  });
  it("shows the number only below zoom 9 and 'Name 14 in' from zoom 9", () => {
    expect(SNOW_CHIP_NAME_ZOOM).toBe(9);
    expect(snowChipText("Mount Washington", 14.4, 8.99)).toBe("14");
    expect(snowChipText("Mount Washington", 14.4, 9)).toBe("Mount Washington 14 in");
    expect(snowChipText("Mount Washington", 0, 12)).toBe("Mount Washington 0 in");
  });
  it("puts the zoom's label on built chips", () => {
    const ms = [mountain("washington", { name: "Mount Washington", curated: true })];
    const pts = points({ washington: [0, 40, 140] });
    const at = (zoom: number) => buildSnowChips({ mountains: ms, points: pts, t: T0 + 6 * HOUR, zoom, dark: true })[0].text;
    expect(at(7)).toBe("14");
    expect(at(9.5)).toBe("Mount Washington 14 in");
  });
});

describe("snow chip value", () => {
  const ms = [mountain("washington", { curated: true }), mountain("sugarloaf", { curated: true })];
  const pts = points({ washington: [0, 40, 100], sugarloaf: [0, 0, 7] });
  it("equals the mountain page value for the same time (summit, blended like the paint)", () => {
    for (const h of [-2, 0, 1.5, 3, 4.2, 6, 9]) {
      const t = T0 + h * HOUR;
      for (const c of buildSnowChips({ mountains: ms, points: pts, t, zoom: 7, dark: false })) {
        expect(c.inches).toBe(Math.max(0, snowPointValue(pts, c.id, 0, t) ?? Number.NaN));
      }
    }
  });
  it("blends between steps in time", () => {
    const [w] = buildSnowChips({ mountains: ms, points: pts, t: T0 + 1.5 * HOUR, zoom: 7, dark: true });
    expect(w.inches).toBeCloseTo(2, 9);
    expect(w.text).toBe("2");
  });
  it("sits 30 m above the summit", () => {
    const [w] = buildSnowChips({ mountains: ms, points: pts, t: T0, zoom: 7, dark: true });
    expect(SNOW_CHIP_LIFT_M).toBe(30);
    expect(w.position).toEqual([-71.3033, 44.2706, 1917 + 30]);
  });
  it("gives a dry catalogue peak no chip and a dry curated mountain a \"0\"", () => {
    const peaks = [mountain("washington", { curated: true }), mountain("adams", { curated: false, minZoom: 5 })];
    const dry = points({ washington: [0, 0, 0], adams: [0, 0, 0] });
    expect(buildSnowChips({ mountains: peaks, points: dry, t: T0 + 3 * HOUR, zoom: 7, dark: true }).map((c) => c.id)).toEqual(["washington"]);
    const snowy = points({ washington: [0, 0, 0], adams: [0, 0, 1] });
    expect(buildSnowChips({ mountains: peaks, points: snowy, t: T0 + 6 * HOUR, zoom: 7, dark: true }).map((c) => c.id).sort()).toEqual(["adams", "washington"]);
  });
  it("gives a zero chip priority -100 and the bigger total the higher priority", () => {
    const chips = buildSnowChips({ mountains: ms, points: pts, t: T0 + 3 * HOUR, zoom: 7, dark: true });
    const by = Object.fromEntries(chips.map((c) => [c.id, c]));
    expect(by.sugarloaf.text).toBe("0");
    expect(by.sugarloaf.priority).toBe(-100);
    expect(by.washington.priority).toBe(40);
  });
});

describe("snow chip colour", () => {
  it("bands the total on the paint's ramp breaks (0.1, 1, 2, 4, 6, 9, 12, 18+)", () => {
    expect([...SNOW_RAMP_BREAKS]).toEqual([0.1, 1, 2, 4, 6, 9, 12, 18]);
    expect(snowRampBand(0)).toBe(-1);
    expect(snowRampBand(0.09)).toBe(-1);
    expect(snowRampBand(0.1)).toBe(0);
    expect(snowRampBand(1)).toBe(1);
    expect(snowRampBand(11.9)).toBe(5);
    expect(snowRampBand(17.9)).toBe(6);
    expect(snowRampBand(18)).toBe(7);
    expect(snowRampBand(60)).toBe(7);
    expect(snowRampBand(Number.NaN)).toBe(-1);
  });
  it("uses the paint's stepped colours, opaque", () => {
    expect(snowChipColor(14, true)).toEqual([0xe9, 0xdc, 0xff, 255]);
    expect(snowChipColor(0.5, false)).toEqual([0xb1, 0xd6, 0xe3, 255]);
    expect(snowChipColor(20, false)).toEqual([0x36, 0x0e, 0x24, 255]);
  });
  it("keeps the text readable (WCAG AA 4.5:1) on every band in both palettes", () => {
    for (const dark of [true, false]) {
      for (const inches of [0, ...SNOW_RAMP_BREAKS]) {
        const bg = snowChipColor(inches, dark);
        expect(contrast(snowChipInk(bg), bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("snow chip gating and identity", () => {
  const ms = [mountain("washington", { curated: true }), mountain("jay", { curated: true })];
  const pts = points({ washington: [0, 40, 140] });
  it("draws nothing without points, on the ground-depth map, or at a bad time", () => {
    expect(buildSnowChips({ mountains: ms, points: null, t: T0, zoom: 7, dark: true })).toEqual([]);
    expect(buildSnowChips({ mountains: ms, points: pts, t: T0, zoom: 7, dark: true, show: "ground" })).toEqual([]);
    expect(buildSnowChips({ mountains: ms, points: pts, t: Number.NaN, zoom: 7, dark: true })).toEqual([]);
  });
  it("skips mountains missing from points.json", () => {
    expect(buildSnowChips({ mountains: ms, points: pts, t: T0, zoom: 7, dark: true }).map((c) => c.id)).toEqual(["washington"]);
  });
  it("keeps the same array and objects when nothing visible changed", () => {
    const a = buildSnowChips({ mountains: ms, points: pts, t: T0 + 6 * HOUR, zoom: 7, dark: true });
    const b = buildSnowChips({ mountains: ms, points: pts, t: T0 + 6.01 * HOUR, zoom: 7.5, dark: true });
    expect(stableSnowChips(a, b)).toBe(a);
    expect(stableSnowChips(null, b)).toBe(b);
  });
  it("replaces only the chips that changed", () => {
    const two = points({ washington: [0, 40, 140], jay: [0, 0, 0] });
    const a = buildSnowChips({ mountains: ms, points: two, t: T0 + 3 * HOUR, zoom: 7, dark: true });
    const b = buildSnowChips({ mountains: ms, points: two, t: T0 + 6 * HOUR, zoom: 7, dark: true });
    const s = stableSnowChips(a, b);
    expect(s).not.toBe(a);
    expect(s[0]).toBe(b[0]);
    expect(s[0].text).toBe("14");
    expect(s[1]).toBe(a[1]);
  });
});

describe("snow chip text support", () => {
  it("collides in its own group", () => {
    expect(SNOW_CHIP_GROUP).toBe("snow-chips");
  });
  it("covers every character of the catalogue's names", () => {
    const cs = snowChipCharacterSet([{ name: "Mont Mégantic" }, { name: "Mont-Sainte-Anne" }, { name: "Sommet Gabriel–Lévesque" }]);
    for (const ch of "Mont Mégantic–Lévesque 0123456789. in") expect(cs).toContain(ch);
  });
  it("writes the hover tip in the mountain's time zone", () => {
    const m = mountain("washington", { name: "Mount Washington", summit_m: 1917 });
    // 2026-01-03 is a Saturday; 12:00 UTC is 7 AM in New York (EST).
    expect(snowChipTooltip({ mountain: m, inches: 14.2 }, Date.UTC(2026, 0, 3, 12))).toBe("Mount Washington · summit 6,289 ft · 14 in by Sat 7 AM");
  });
});

import { snowDryLine, snowChipTooltip as tip2 } from "@/components/map/snowChips";
describe("snowDryLine (the bar's dry line) and the names style", () => {
  const origin = Date.UTC(2026, 9, 13, 0);
  const pts = { version: 1 as const, run: "r", origin: new Date(origin).toISOString(), hours: [0, 6, 12, 18, 24], scale: 0.1,
    windows: { "24h": { start: "", end: "" }, "72h": { start: "", end: "" } },
    points: { a: { cum: [[0, 0, 0, 3, 9], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]], flag: null }, b: { cum: [[0, 0, 0, 1, 2], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]], flag: null } } } as never;
  const ms = [{ id: "a", name: "A Peak" }, { id: "b", name: "B Peak" }];
  it("names the first snowy step after the shown time, the biggest total winning a tie", () => {
    const d = snowDryLine(pts, ms, origin + 1 * 3_600_000)!;
    expect(d.through).toBe(origin + 24 * 3_600_000);
    expect(d.first).toEqual({ t: origin + 18 * 3_600_000, id: "a", name: "A Peak" });
  });
  it("is null once any summit reads 0.1 in at the shown time", () => {
    expect(snowDryLine(pts, ms, origin + 18 * 3_600_000)).toBeNull();
  });
  it("has no first snow when the run stays dry", () => {
    const dry = { ...(pts as Record<string, unknown>), points: { a: { cum: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]], flag: null } } } as never;
    expect(snowDryLine(dry, ms.slice(0, 1), origin)!.first).toBeNull();
  });
  it("a dry tooltip says through the run's end", () => {
    const m = { name: "A Peak", summit_m: 1000, tz: "America/New_York" } as never;
    expect(tip2({ mountain: m, inches: 0 }, origin, origin + 24 * 3_600_000)).toMatch(/no new snow through /);
    expect(tip2({ mountain: m, inches: 2 }, origin)).toMatch(/2 in by /);
  });
});

import { shortMountainName } from "@/components/map/snowChips";
describe("shortMountainName (the map label)", () => {
  it("drops resort boilerplate and keeps real names", () => {
    expect(shortMountainName("Loon Mountain Resort")).toBe("Loon Mountain");
    expect(shortMountainName("Blue Mountain Resort")).toBe("Blue Mountain");
    expect(shortMountainName("Elk Mountain Ski Resort")).toBe("Elk Mountain");
    expect(shortMountainName("Stowe Mountain Resort")).toBe("Stowe");
    expect(shortMountainName("Cannon Mountain")).toBe("Cannon Mountain");
    expect(shortMountainName("Bretton Woods Ski Area")).toBe("Bretton Woods");
    expect(shortMountainName("Kanc Recreation Area")).toBe("Kanc");
    expect(shortMountainName("Waterville Valley Resort")).toBe("Waterville Valley");
    expect(shortMountainName("Red Hill Outing Club")).toBe("Red Hill");
    expect(shortMountainName("Crotched Mountain Ski & Ride")).toBe("Crotched");
    expect(shortMountainName("Bromley Mountain Ski Resort;Bromley Mountain")).toBe("Bromley");
    expect(shortMountainName("Mont Tremblant Resort, Station Mont Tremblant")).toBe("Mont Tremblant");
    expect(shortMountainName("The Hermitage Club at Haystack Mountain")).toBe("The Hermitage Club");
    expect(shortMountainName("Mount Washington")).toBe("Mount Washington");
    expect(shortMountainName("Sunday River")).toBe("Sunday River");
    expect(shortMountainName("Middlebury College Snow Bowl")).toBe("Middlebury College Snow Bowl");
  });
});

import { CHIP_BOX_PX, CHIP_PX_PER_CHAR, NAME_PX_PER_CHAR, POI_LABEL_GAP_PX, lonPerPx } from "@/components/map/snowChips";
describe("the poi style (one mark per mountain, the label beside it)", () => {
  const ms = [mountain("washington", { name: "Mount Washington", curated: true }), mountain("loon", { name: "Loon Mountain Resort", summit: [-71.62, 44.05, 900], summit_m: 900, base_m: 300 })];
  it("keeps the summit for the names style and moves a poi label east by the gap plus half its width, never north or south", () => {
    const pts = points({ washington: [0, 0, 0], loon: [0, 0, 0] });
    const named = buildSnowChips({ mountains: ms, points: pts, t: T0 + 3 * HOUR, zoom: 9, dark: true, style: "names" });
    expect(named.map((c) => c.position[0])).toEqual([-71.3033, -71.62]);
    const poi = buildSnowChips({ mountains: ms, points: pts, t: T0 + 3 * HOUR, zoom: 9, dark: true, style: "poi" });
    expect(poi.map((c) => c.text)).toEqual(["Mount Washington", "Loon Mountain"]);
    expect(poi[0].position[0] + 71.3033).toBeCloseTo((POI_LABEL_GAP_PX + ("Mount Washington".length * NAME_PX_PER_CHAR) / 2) * lonPerPx(9), 9);
    expect(poi[1].position[1]).toBe(44.05);
    expect(poi[1].position[2]).toBe(900 + SNOW_CHIP_LIFT_M);
  });
  it("moves a snowy chip by its box too, and the shift halves per zoom level", () => {
    const pts = points({ washington: [0, 40, 140], loon: [0, 0, 0] });
    const at = (zoom: number) => buildSnowChips({ mountains: ms, points: pts, t: T0 + 6 * HOUR, zoom, dark: true, style: "poi" })[0];
    const c9 = at(9), c10 = at(10);
    expect(c9.kind).toBe("snow");
    expect(c9.text).toBe(c10.text);
    const w = c9.text.length * CHIP_PX_PER_CHAR + 2 * CHIP_BOX_PX;
    expect(c9.position[0] + 71.3033).toBeCloseTo((POI_LABEL_GAP_PX + w / 2) * lonPerPx(9), 9);
    expect((c10.position[0] + 71.3033) / (c9.position[0] + 71.3033)).toBeCloseTo(0.5, 6);
  });
});

import { placePoiChips, poiLabelPosition, type MapMark } from "@/components/map/snowChips";
describe("placePoiChips (poi layout: right of the mark, else left, else dropped)", () => {
  const Z = 9, px = lonPerPx(Z);
  const ms = [mountain("washington", { name: "Mount Washington", curated: true }), mountain("wildcat", { name: "Wildcat Mountain", curated: true, summit: [-71.2, 44.2, 1370], summit_m: 1370 })];   // 75 px east, 60 px south at zoom 9
  const pts = points({ washington: [0, 0, 0], wildcat: [0, 0, 0] });
  const built = () => buildSnowChips({ mountains: ms, points: pts, t: T0 + 3 * HOUR, zoom: Z, dark: true, style: "poi" });
  const own: MapMark[] = ms.map((m) => ({ lon: m.summit[0], lat: m.summit[1], r: 8 }));
  it("ignores each label's own mark and keeps the right side when nothing is in the way", () => {
    const out = placePoiChips(built(), own, Z);
    expect(out.map((c) => c.text).sort()).toEqual(["Mount Washington", "Wildcat Mountain"]);
    for (const c of out) expect(c.position).toEqual(poiLabelPosition(c.mountain, c.text, false, Z, 1));
  });
  it("flips a label to the left when a neighbouring pin sits under its text", () => {
    const pin: MapMark = { lon: -71.3033 + 40 * px, lat: 44.2706, r: 8 };   // 40 px east of Washington's summit, inside "Mount Washington"
    const out = placePoiChips(built(), [...own, pin], Z);
    const w = out.find((c) => c.id === "washington")!;
    expect(w.position).toEqual(poiLabelPosition(w.mountain, w.text, false, Z, -1));
    expect(w.position[0]).toBeLessThan(-71.3033);
  });
  it("drops a label hemmed in on both sides, and one whose only free side would run into a placed label", () => {
    const pins: MapMark[] = [{ lon: -71.3033 + 40 * px, lat: 44.2706, r: 8 }, { lon: -71.3033 - 40 * px, lat: 44.2706, r: 8 }];
    expect(placePoiChips(built(), [...own, ...pins], Z).map((c) => c.id)).toEqual(["wildcat"]);
    // Leave the same 32 px of clearance beyond the current font's label width.
    // Right of Tuckerman is the pin, left is the already placed name.
    const east = chipWidthPx("Mount Washington", false) + 32;
    const near = [...ms, mountain("tuck", { name: "Tuckerman Ravine", summit: [-71.3033 + east * px, 44.2706, 1500], summit_m: 1500, base_m: 600 })];
    const chips = buildSnowChips({ mountains: near, points: points({ washington: [0, 0, 0], wildcat: [0, 0, 0], tuck: [0, 0, 0] }), t: T0 + 3 * HOUR, zoom: Z, dark: true, style: "poi" });
    const marks = [...near.map((m) => ({ lon: m.summit[0], lat: m.summit[1], r: 8 })), { lon: -71.3033 + (east + 40) * px, lat: 44.2706, r: 8 }];
    const out = placePoiChips(chips, marks, Z);
    expect(out.map((c) => c.id).sort()).toEqual(["washington", "wildcat"]);
    expect(out.find((c) => c.id === "washington")!.position[0]).toBeGreaterThan(-71.3033);   // Washington kept its right side
  });
});

describe("poi: a mountain with a camera pin on screen is always named", () => {
  it("labels a small pinned ski area below its own zoom gates, in poi only", () => {
    const ms = [mountain("kingpine", { name: "King Pine Ski Area", minZoom: 9, summit_m: 500, base_m: 400 })];   // vertical 100 m: names from zoom 10
    const pts = points({ kingpine: [0, 0, 0] });
    const at = (style: "poi" | "names", pinned?: Set<string>) => buildSnowChips({ mountains: ms, points: pts, t: T0 + 3 * HOUR, zoom: 8.6, dark: true, style, pinned }).map((c) => c.text);
    expect(at("poi")).toEqual([]);
    expect(at("poi", new Set(["kingpine"]))).toEqual(["King Pine"]);
    expect(at("names", new Set(["kingpine"]))).toEqual([]);
  });
});
