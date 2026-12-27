import { describe, expect, it } from "vitest";
import { readHistory, totals, stateCode, regions, compareMountains } from "../mountainBrowser";
import catalogue from "../../public/data/mountains.json";
const dates = Array.from({ length: 7 }, (_, i) => "2026-12-" + (10 + i));
const raw = {
  dates,
  summit_in: {
    a: [0, 0, 0, 0, 0, 0, 0],
    b: [1, 2, 3, 4, 5, 6, 0],
    c: [1, 2, 3, 4, 5, null, 2],
    d: [0, 0, 0, 0, 0, 0, null],
  },
};
const now = Date.parse("2026-12-16T13:00Z");
describe("Mountain browser", () => {
  it("recognizes every page including numbered catalog IDs", () => {
    for (const m of catalogue.mountains.filter((m) => m.page))
      expect(regions[stateCode(m.id)], m.id).toBeTruthy();
    expect(stateCode("yawgoo-valley-ski-area-ri-2")).toBe("RI");
  });
  it("compares complete periods, keeping missing below zero and breaking ties by name", () => {
    const h = readHistory(raw, now);
    expect([...totals(h, 3)]).toEqual([
      ["a", 0],
      ["b", 11],
    ]);
    expect([...totals(h, 7)]).toEqual([
      ["a", 0],
      ["b", 21],
    ]);
    const places = ["d", "c", "b", "a"].map((id) => ({ id, name: id }));
    expect(places.sort(compareMountains(totals(h, 1))).map((p) => p.id)).toEqual(["c", "a", "b", "d"]);
  });
  it("never includes an unfinished or stale window, or sums across a date gap", () => {
    const h = readHistory(raw, now - 7200000);
    expect(h?.dates.at(-1)).toBe("2026-12-15");
    expect(totals(h, 7).size).toBe(0);
    expect(readHistory(raw, now + 86400000 * 4)).toBeNull();
    expect(readHistory({ ...raw, dates: [dates[1], ...dates.slice(1)] }, now)).toBeNull();
  });
});
