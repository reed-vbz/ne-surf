// The 3D radar's index (components/map/radar3d.ts): what the map takes from the worker's storm-tops volume.
import { describe, expect, it } from "vitest";
import { parseRadar3dIndex } from "@/components/map/radar3d";

const index = {
  valid_time: "2026-10-15T14:28:40Z", rev: 2, bounds: [-82, 35, -54, 52],
  tops: { height: "20261015T142840Z.tops.h.png", color: "20261015T142840Z.tops.c.png", size: 1025 },
  tallest: [[-80.755, 37.625, 10000], [-73.855, "x", 9100], [-74.635, 36.995]],
};

describe("parseRadar3dIndex", () => {
  it("reads the scan's time, bounds and pictures, under the folder it came from", () => {
    const v = parseRadar3dIndex(index, "https://data.example/radar3d")!;
    expect(v.validTime).toBe(Date.UTC(2026, 9, 15, 14, 28, 40));
    expect(v.bounds).toEqual([-82, 35, -54, 52]);
    expect(v.tops).toEqual({ height: "https://data.example/radar3d/20261015T142840Z.tops.h.png", color: "https://data.example/radar3d/20261015T142840Z.tops.c.png" });
    expect(v.ground).toBeNull();
    expect(v.tallest).toEqual([[-80.755, 37.625, 10000]]);                // malformed labels are dropped, not drawn at NaN
  });
  it("takes a past scan's own flat radar picture", () => {
    expect(parseRadar3dIndex({ ...index, ground: "20260126T030040Z.ground.png" }, "/cache/radar3d-snow")!.ground).toBe("/cache/radar3d-snow/20260126T030040Z.ground.png");
  });
  it("refuses an index without storm tops (the old looks' layout) or with bad time or bounds", () => {
    expect(parseRadar3dIndex({ valid_time: index.valid_time, bounds: index.bounds, levels: [] }, "")).toBeNull();
    expect(parseRadar3dIndex({ ...index, valid_time: "soon" }, "")).toBeNull();
    expect(parseRadar3dIndex({ ...index, bounds: [-82, 35, -54] }, "")).toBeNull();
    expect(parseRadar3dIndex({ ...index, tops: { height: "a.png" } }, "")).toBeNull();
    expect(parseRadar3dIndex(null, "")).toBeNull();
    expect(parseRadar3dIndex("index", "")).toBeNull();
  });
});
