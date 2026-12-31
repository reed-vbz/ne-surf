import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { unpack } from "@/components/field/alpine/decode";
import { sampler } from "@/components/field/alpine/geo.mjs";
import { resortPlaces } from "@/components/field/alpine/sites.mjs";
import { addSites, contains, outlines } from "../scripts/alpine/site-geometry.mjs";
import { alpineStyle } from "./forecastArt";

const id = "cannon-mountain-nh";
const fixture = (file: string) => readFileSync("public/atlas/alpine/" + file);

describe("Alpine resort registration", () => {
  it("uses a single stationary survey that crosses the local footprint in every direction", async () => {
    const basin = Uint8Array.from(fixture("basin/" + id + ".bin")).buffer;
    const t = await unpack(basin, id, "basin");
    expect(t.size).toBe(1024);
    expect(t.source).toBe("3DEP");
    expect(t.bytes.length).toBe(2 * t.size * t.size);
    expect(t.cover).toBe("CHMv2+WC21");
    const local = await unpack(Uint8Array.from(fixture("local/" + id + ".bin")).buffer, id);
    expect(t.frame!.slice(0, 2)).toEqual(local.frame!.slice(0, 2));
    const relative = t.frame![2] / local.frame![2];
    expect(relative).toBeGreaterThan(1.8);
    const sample = sampler({ ...t, span: relative }, t.bytes);
    const middle = sampler({ ...local, span: 1 }, local.bytes);
    for (let degrees = 0; degrees < 360; degrees += 10) {
      const dir = (degrees * Math.PI) / 180;
      const x = Math.sin(dir),
        y = Math.cos(dir);
      expect(Math.abs(sample(x * 0.44, y * 0.44) - middle(x * 0.44, y * 0.44))).toBeLessThan(35);
      const outside = sample(x * 0.66, y * 0.66);
      expect(outside).toBeGreaterThan(0);
      expect(outside).toBeLessThanOrEqual(t.hi);
    }
    await expect(unpack(basin, "other", "basin")).rejects.toThrow();
    await expect(unpack(basin, id, "ridge")).rejects.toThrow();
    await expect(unpack(basin.slice(0, -4), id, "basin")).rejects.toThrow();
  });
  it("keeps separate Cannon base areas and matches every marker to its mapped structure or lot", () => {
    const v = JSON.parse(fixture("village/" + id + ".json").toString());
    expect(v.sites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "w254036858", name: "Peabody Base Lodge" }),
        expect.objectContaining({ key: "w254037275", name: "Notchview Base Lodge" }),
        expect.objectContaining({ key: "w253847942", name: "Tram Base Lodge" }),
      ]),
    );
    const lots = [];
    for (const p of v.sites) {
      const outline = p.kind === "parking" ? v.parking[p.index] : outlines(v.structures[p.index]);
      expect(contains(p.at, outline)).toBe(true);
      if (p.name === "Lot 2") lots.push(p.key);
    }
    expect(new Set(lots).size).toBe(2);
  });
  it("preserves courtyards and ignores inaccessible, incomplete or point-only parking", () => {
    const area = { frame: [0.5, 0.5, 0.001], span: 6553.5, stops: [[32768, 32768]] };
    const at = (x: number, y: number) => ({ lon: (x * 0.36) / 65535, lat: (y * 0.36) / 65535 });
    const square = (r: number) => [at(-r, -r), at(-r, r), at(r, r), at(r, -r), at(-r, -r)];
    const tags = { type: "multipolygon", amenity: "parking" };
    const shape = square(170);
    const feature = {
      type: "relation",
      id: 55,
      tags,
      members: [
        { type: "way", role: "outer", geometry: shape.slice(0, 3) },
        { type: "way", role: "outer", geometry: shape.slice(2).reverse() },
        { type: "way", role: "inner", geometry: square(60) },
      ],
    };
    const osm = {
      elements: [
        feature,
        { ...feature, id: 56, tags: { ...tags, access: "private" } },
        { type: "node", tags, id: 57, ...at(0, 0) },
        { type: "way", tags, id: 58, geometry: shape.slice(1) },
        { ...feature, id: 59, tags: { ...tags, parking: "underground" } },
      ],
    };
    const result = addSites(area, osm, []);
    expect(result.sites).toHaveLength(1);
    expect(result.parking[0]).toHaveLength(2);
    expect(contains([32768, 32768], result.parking[0])).toBe(false);
    expect(contains(result.sites[0].at, result.parking[0])).toBe(true);
    expect(result.structures).toHaveLength(0);
  });
  it("uses the survey's north axis and the nearest mapped ski building for lot context", () => {
    const points = resortPlaces(
      [
        { key: "w1", name: "Lodge", kind: "lodge", at: [31000, 31000] },
        { key: "w2", name: "", kind: "parking", at: [31000, 29000] },
      ],
      6553.5,
      [0, 0],
    );
    expect(points[1]).toMatchObject({ name: "Parking", anchor: "Lodge", cardinal: "N" });
    expect(points[1].meters).toBeCloseTo(200, 1);
  });
  it("keeps Alpine imagery cached by mountain, independently of the forecast hour", () => {
    const url = 'url("/atlas/alpine/feed/cannon-mountain-nh.webp")';
    for (const inches of [0, 5, 20, null]) expect(alpineStyle(id, inches)["--art-image"]).toBe(url);
  });
});
