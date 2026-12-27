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
      if (m.id === "big-snow-american-dream-nj") {
        expect(mountainStyle(m.id, 0)["--art-image"]).toBe("none");
        continue;
      }
      const path = "/atlas/ridges/" + m.id + ".webp";
      expect(mountainStyle(m.id, 0)["--art-image"]).toContain(path);
      expect(statSync("public" + path).size).toBeGreaterThan(100);
    }
  });
});

import { parseMountains } from "../mountains";
import skiMaps from "../../data/ski-maps.json";

describe("ski area artwork", () => {
  const places = parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8")));
  it("uses the lift alignment at McIntyre rather than the neighbouring summit", () => {
    const m = places.find((p) => p.id === "mcintyre-ski-area-nh")!;
    expect(m.summit).toEqual([-71.43888, 43.00377, 156]);
    expect(m.base).toEqual([-71.44092, 43.00602, 107]);
    expect(skiMaps[m.id as keyof typeof skiMaps]).toMatchObject({ chairs: ["East Double", "West Double"] });
  });
  it("only associates map sources with ski areas in the catalogue", () => {
    const ski = new Set(places.filter((m) => m.page && m.kind === "ski").map((m) => m.id));
    for (const [id, ref] of Object.entries(skiMaps)) {
      expect(ski.has(id), id).toBe(true);
      if ("map" in ref) expect(new URL(ref.map).protocol, id).toBe("https:");
      if ("matches" in ref) {
        expect(ref, id).toHaveProperty("map");
        expect(ref, id).toHaveProperty("geometry", true);
      }
    }
  });
});

import { skiFrame } from "../../scripts/skiProfiles.mjs";

describe("terrain alignment", () => {
  it("looks uphill along the selected chair, even with the catalogue centre offset", () => {
    const frame = skiFrame(
      [
        {
          lift: true,
          name: "Chair",
          coords: [
            [-71.44092, 43.00602, 107],
            [-71.43888, 43.00377, 156],
          ],
        },
        {
          lift: true,
          name: "Tubing",
          coords: [
            [-71.43957, 43.00577, 112],
            [-71.43833, 43.0051, 134],
          ],
        },
      ],
      { lon: -71.42075, lat: 43.00967 },
      { chairs: ["Chair"] },
    );
    expect(frame).toBeDefined();
    const [base, top] = frame!.paths[0].points;
    expect(base[1]).toBeGreaterThan(top[1]);
    expect(base[0]).toBeCloseTo(top[0], 2);
    expect(frame!.paths[1].points[0][0]).toBeLessThan(base[0]);
    expect(frame!.centre[0]).toBeCloseTo(-71.439, 2);
  });
  it("does not amplify a flat elevation field", () => {
    expect(
      skiFrame(
        [
          {
            coords: [
              [0, 0, 2],
              [0, 1, 2.1],
            ],
          },
        ],
        { lon: 0, lat: 0 },
        {},
      ),
    ).toBeUndefined();
  });
});
