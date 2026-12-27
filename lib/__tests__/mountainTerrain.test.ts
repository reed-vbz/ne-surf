import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import type { Mountain } from "@/lib/mountains";
import { terrainMesh, frameFor } from "@/components/terrain/mesh";
import { estimateAt } from "@/components/terrain/elevation";

const catalogue: Mountain[] = JSON.parse(readFileSync("public/data/mountains.json", "utf8")).mountains;
describe("mountain terrain", () => {
  it("keeps all forecast anchors within the tile crop and never needs over four requests", () => {
    for (const mountain of catalogue.filter((m) => m.page)) {
      const f = frameFor(mountain);
      expect(f.tiles.length).toBeLessThanOrEqual(4);
      expect(f.width).toBeGreaterThan(0);
      expect(f.positions.every((xy) => xy.every((n) => Math.abs(n) <= 0.251))).toBe(true);
    }
  });
  it("decodes Terrarium metres, keeps triangle indices in bounds and samples the same surface at each pin", () => {
    const f = frameFor(catalogue.find((m) => m.id === "mount-washington-nh")!);
    const bytes = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 0; i < bytes.length; i += 4) bytes.set([132, 3, 128, 255], i);
    const mesh = terrainMesh(
      f,
      f.tiles.map(() => bytes),
    );
    expect(mesh.pins.map((p) => p[2])).toEqual([1027.5, 1027.5, 1027.5]);
    expect(mesh.v.every(Number.isFinite)).toBe(true);
    expect(mesh.v.every((value, i) => i % 6 !== 5 || value === 0)).toBe(true);
    expect(mesh.indices.every((i) => i < mesh.v.length / 6)).toBe(true);
  });
  it("derives shading from convex ridges and concave valleys without changing terrain heights", () => {
    const f = { ...frameFor(catalogue[0]), left: 0, top: 0, nx: 1, width: 32 };
    const bytes = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 0; i < bytes.length; i += 4) bytes.set([128, 100, 0, 255], i);
    bytes[4 * (16 * 256 + 10) + 1] = 120;
    bytes[4 * (16 * 256 + 22) + 1] = 80;
    const { v } = terrainMesh(f, [bytes]);
    const ridge = 6 * (16 * 33 + 10), valley = 6 * (16 * 33 + 22);
    expect(v[ridge + 2]).toBe(120);
    expect(v[valley + 2]).toBe(80);
    expect(v[ridge + 5]).toBeGreaterThan(0);
    expect(v[valley + 5]).toBeLessThan(0);
  });
  it("uses all three forecasts without assuming the summit receives the most snow", () => {
    expect(estimateAt([1200, 800, 400], [1, 3, 0], 800)).toBe(3);
    expect(estimateAt([1200, 800, 400], [1, 3, 0], 1000)).toBe(2);
    expect(estimateAt([1200, 800, 400], [1, 3, 0], 600)).toBe(1.5);
    expect(estimateAt([1200, 800, 400], [1, 3, 0], 1500)).toBeNull();
    expect(estimateAt([1200, 400, 400], [1, 3, 0], 600)).toBeNull();
  });
});
