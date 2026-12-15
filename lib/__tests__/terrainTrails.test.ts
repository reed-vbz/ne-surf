import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { Mountain } from "@/lib/mountains";
import { frameFor, frameKey, terrainUV } from "@/components/terrain/mesh";
import { loadTrails, trailBounds, type Trails } from "@/components/terrain/trails";
import { trailView } from "@/components/terrain/render";
import views from "@/data/terrain-trails.json";

const mountains: Mountain[] = JSON.parse(readFileSync("public/data/mountains.json", "utf8")).mountains;
const cannon = mountains.find(m => m.id === "cannon-mountain-nh")!;
describe("ski trails", () => {
  it("projects all three weather points onto the same surface as the runs", () => {
    for (const m of mountains.filter(m => Object.hasOwn(views, m.id))) {
      const frame = frameFor(m);
      [m.summit, m.mid, m.base].forEach(([lon, lat], i) => {
        const [u, v] = terrainUV(frame, lon, lat);
        expect(u - 0.5).toBeCloseTo(frame.positions[i][0], 9);
        expect(0.5 - v).toBeCloseTo(frame.positions[i][1], 9);
      });
    }
  });

  it("has matching frames and complete bounded paths for every enabled area", () => {
    expect(Object.keys(views)).toContain(cannon.id);
    for (const id of Object.keys(views)) {
      const m = mountains.find(m => m.id === id)!;
      expect(m.kind).toBe("ski");
      const view = trailView(id);
      expect([view.angle, view.zoom, ...view.center].every(Number.isFinite)).toBe(true);
      expect(view.zoom).toBeGreaterThanOrEqual(0.7);
      expect(view.zoom).toBeLessThanOrEqual(1.95);
      const pack: { frame: string; runs: Trails["runs"] } =
        JSON.parse(readFileSync("public/atlas/trails/" + id + ".json", "utf8"));
      expect(pack.frame, id).toBe(frameKey(frameFor(m)));
      expect(pack.runs.length).toBeGreaterThan(0);
      const [u, v, scale] = trailBounds(pack.runs);
      expect(pack.runs.every(([, , path]) => path.every((n, i) => {
        const value = (n / 65535 - (i % 2 ? v : u)) * scale;
        return value > 0.01 && value < 0.99;
      })), id).toBe(true);
      expect(pack.runs.every(([, , path]) => path.length >= 4 && path.length % 2 === 0 &&
        path.every(n => Number.isInteger(n) && n >= 3277 && n <= 62258)), id).toBe(true);
    }
  });

  it("avoids requests at peaks and rejects mismatched or missing trail packs", async () => {
    const signal = new AbortController().signal;
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({frame: "old", runs: []}))
      .mockResolvedValueOnce(new Response(null, {status: 404}))
      .mockResolvedValueOnce(Response.json({frame: frameKey(frameFor(cannon)), runs: [
        ["One", "easy", [8000, 8000, 9000, 9000]],
        ["One", "intermediate", [9000, 9000, 9500, 9500]],
        ["", "easy", [9500, 9500, 9600, 9600]],
      ]}));
    vi.stubGlobal("fetch", fetcher);
    try {
      expect(await loadTrails(mountains.find(m => m.id === "mount-washington-nh")!, signal)).toBeNull();
      expect(fetcher).not.toHaveBeenCalled();
      expect(await loadTrails(cannon, signal)).toBeNull();
      expect(await loadTrails(cannon, signal)).toBeNull();
      const trails = await loadTrails(cannon, signal);
      expect(trails?.choices).toEqual([{name: "One", grade: "mixed"}]);
      expect(trails?.runs).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
