import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { mountainStyle, waveStyle } from "../forecastArt";
import type { Mountain } from "../mountains";

describe("forecast artwork", () => {
  it("reserves flat water for a real reading", () => {
    for (const v of [undefined, NaN, -1]) expect(waveStyle(v)["--art-image"]).toBe("none");
    expect(waveStyle(0)["--art-image"]).toContain("ripples");
    expect(waveStyle(0.5)["--art-image"]).toContain("breaker");
  });
  it("uses height, period and the wind relative to the break", () => {
    const reference = waveStyle(2, 6, 0, 0);
    for (const v of [waveStyle(5, 6), waveStyle(2, 11), waveStyle(2, 6, 12), waveStyle(2, 6, 0, 15)])
      expect(v).not.toEqual(reference);
    expect(waveStyle(2, 8, -15)).not.toEqual(waveStyle(2, 8, 15));
  });
  it("keeps the same ridge on a time change and distinguishes missing, dry and snowy", () => {
    const ridge = (v: number | null) => mountainStyle("cannon-mountain-nh", v);
    expect(ridge(null)).not.toEqual(ridge(0));
    expect(ridge(5)["--art-image"]).toEqual(ridge(0)["--art-image"]);
    expect(ridge(5)["--art-filter"]).not.toEqual(ridge(0)["--art-filter"]);
    expect(mountainStyle(undefined, null)["--art-image"]).toBe("none");
  });
  it("ships a relief for each selectable mountain", () => {
    const mountains: Mountain[] = JSON.parse(readFileSync("public/data/mountains.json", "utf8")).mountains;
    for (const m of mountains.filter((m) => m.page)) {
      const path = "/atlas/ridges/" + m.id + ".webp";
      expect(mountainStyle(m.id, 0)["--art-image"]).toContain(path);
      expect(statSync("public" + path).size).toBeGreaterThan(100);
    }
  });
});
