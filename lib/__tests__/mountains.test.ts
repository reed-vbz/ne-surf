import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOUNTAIN_REGIONS, parseMountainCatalogue, parseMountains, type Mountain } from "../mountains";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

const washington: Mountain = {
  id: "mt-washington-nh", name: "Mount Washington", kind: "peak", region: "White Mtns", lon: -71.3033, lat: 44.2706,
  summit: [-71.3033, 44.2706, 1917], mid: [-71.28, 44.27, 1290], base: [-71.253, 44.257, 663],
  summit_m: 1917, mid_m: 1290, base_m: 663, curated: true, page: true, minZoom: 0, prominence_m: null,
  tz: "America/New_York", source: "osm:node/1",
};
const marbleMountain: Mountain = {
  ...washington, id: "marble-mountain-nl", name: "Marble Mountain", kind: "ski", region: "Western Newfoundland",
  lon: -57.9, lat: 49.0, summit: [-57.9, 49.0, 520], mid: [-57.91, 49.0, 330], base: [-57.92, 49.0, 140],
  summit_m: 520, mid_m: 330, base_m: 140, curated: false, page: true, minZoom: 7, prominence_m: 210, tz: "America/St_Johns",
  source: "openskimap:abc",
};
const catalogue = (mountains: unknown[] = [washington, marbleMountain], over: Record<string, unknown> = {}) => ({
  version: 1, generated_at: "2026-10-02T12:00:00Z", licence: "ODbL-1.0", attribution: "© OpenStreetMap contributors, OpenSkiMap",
  mountains, ...over,
});

describe("mountain catalogue (C8)", () => {
  it("parses a version 1 catalogue with regions and time zones from the file", () => {
    const list = parseMountains(catalogue());
    expect(list.map(m => m.id)).toEqual(["mt-washington-nh", "marble-mountain-nl"]);
    expect(list[1].tz).toBe("America/St_Johns");
    expect(parseMountainCatalogue(catalogue()).licence).toBe("ODbL-1.0");
    expect(MOUNTAIN_REGIONS).toContain("Cape Breton");
    expect(MOUNTAIN_REGIONS).toHaveLength(17);
  });

  it("rejects a wrong version or list, and drops (and reports) broken entries", () => {
    expect(() => parseMountains(catalogue(undefined, { version: 2 }))).toThrow(/version/);
    expect(() => parseMountains({ version: 1 })).toThrow();
    expect(() => parseMountains(null)).toThrow();
    expect(() => parseMountains(catalogue(Array.from({ length: 1501 }, (_, i) => ({ ...washington, id: `p-${i}` }))))).toThrow();
    const bad: [string, Partial<Record<keyof Mountain, unknown>>][] = [
      ["id", { id: "Mount Washington" }], ["kind", { kind: "hill" }], ["region", { region: "Alps" }],
      ["lon/lat", { lon: -80 }], ["summit/mid/base", { summit: [-71.3, 44.27] }], ["summit/mid/base", { base: [-71.3, 51, 600] }],
      ["summit_m/mid_m/base_m", { summit_m: null }], ["curated/page", { page: "yes" }], ["minZoom", { minZoom: -1 }],
      ["prominence_m", { prominence_m: "high" }], ["tz", { tz: "Mars/Olympus" }], ["source", { source: "" }],
    ];
    for (const [what, patch] of bad) {
      const dropped: [string, string][] = [];
      const list = parseMountains(catalogue([{ ...washington, ...patch }, marbleMountain]), (id, why) => dropped.push([id, why]));
      expect(list.map(m => m.id), what).toEqual(["marble-mountain-nl"]);
      expect(dropped, what).toEqual([[String(patch.id ?? washington.id), what]]);
    }
    const dups: string[] = [];
    expect(parseMountains(catalogue([washington, { ...washington, name: "Again" }]), id => dups.push(id))).toHaveLength(1);
    expect(dups).toEqual(["mt-washington-nh"]);
  });

  it("loads once per URL and retries after a failure", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => null })
      .mockResolvedValue({ ok: true, status: 200, json: async () => catalogue() });
    vi.stubGlobal("fetch", fetcher);
    const { loadMountains } = await import("../mountains");
    await expect(loadMountains()).rejects.toThrow(/503/);
    const [a, b] = await Promise.all([loadMountains(), loadMountains()]);
    expect(a).toBe(b);
    expect(a).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toBe("/data/mountains.json");
  });
});

const REAL = join(__dirname, "..", "..", "public/data/mountains.json");
describe.skipIf(!existsSync(REAL))("public/data/mountains.json (when B4 has written it)", () => {
  it("validates with no dropped entries", () => {
    const dropped: string[] = [];
    const list = parseMountains(JSON.parse(readFileSync(REAL, "utf8")), (id, why) => dropped.push(`${id}: ${why}`));
    expect(dropped).toEqual([]);
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThanOrEqual(1500);
    expect(list.some(m => m.curated)).toBe(true);
  });
});
