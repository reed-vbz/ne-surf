import { describe, expect, it } from "vitest";
import { decodePlane, elapsedRaster, missing, sampleWeather, snowRequest } from "@/components/field/grids";
import { HOUR_MS as H } from "../faces";
import type { SnowIndex } from "../snow";

const grid = { w: 2, h: 2, west: -72, north: 45, east: -71, south: 44 };
const start = Date.parse("2026-12-27T06:00:00Z");
const index = {
  origin: new Date(start).toISOString(),
  grid: { ...grid, nx: 2, ny: 2 },
  steps: [0, 3, 6].map((h) => ({ h, field: "field_00" + h + ".bin" })),
} as unknown as SnowIndex;
const file = { cycle: start, time: start + 3 * H, url: "field_003.bin" };

describe("forecast rasters", () => {
  it("rejects a field for a different cycle, lead, layer or grid", () => {
    const b = new ArrayBuffer(24),
      header = new DataView(b);
    new Uint8Array(b).set([78, 69, 83, 49]);
    header.setUint32(4, start / 1000, true);
    header.setUint32(8, file.time / 1000, true);
    header.setUint16(12, 2, true);
    header.setUint16(14, 2, true);
    expect(decodePlane(b, "NES1", file, grid)).toEqual(new Uint16Array(4));
    expect(() => decodePlane(b, "NES1", { ...file, time: start }, grid)).toThrow();
    expect(() => decodePlane(b, "NES1", { ...file, cycle: start - H }, grid)).toThrow();
    expect(() => decodePlane(b, "NSL1", file, grid)).toThrow();
    expect(() => decodePlane(b, "NES1", file, { ...grid, w: 1, h: 4 })).toThrow();
    expect(() => decodePlane(b.slice(0, 20), "NES1", file, grid)).toThrow();
  });
  it("uses both edges, masks water and invalid decreases, keeps true zero and respects actual source duration", () => {
    const url = "https://example.org/snow/runs/rev/index.json";
    const window = { start: start + H, end: start + 4 * H, partial: false };
    const samples = [
      new Uint16Array([0, 65535, 5, 4]),
      new Uint16Array([150, 5, 5, 2]),
      new Uint16Array([300, 5, 5, 0]),
    ];
    for (const rate of [true, false]) {
      const req = snowRequest(index, url, window, rate);
      if (req?.kind !== "snow") throw Error("Missing window");
      expect([...elapsedRaster(req, (f) => samples[(f.time - start) / (3 * H)]).values]).toEqual([
        rate ? 1 : 3,
        missing,
        0,
        missing,
      ]);
    }
    expect(snowRequest(index, url, { ...window, end: start + 7 * H }, false)).toBeNull();
    expect(snowRequest(index, url, { ...window, end: window.start }, true)).toBeNull();
  });
  it("reads precipitation type as a category and interpolates continuous fields only", () => {
    const planes = new Int16Array([
      10000, 10200, 10000, 10200, 30, 30, 30, 30, 40, 40, 40, 40, 0, 100, 0, 100, 1, 4, 1, 4,
    ]);
    const frame = { ...grid, planes, lead: 3, time: file.time };
    const a = sampleWeather(frame, { lon: -71.6, lat: 44.8 })!;
    expect(a.phase).toBe(1);
    expect(a.pressure).toBeCloseTo(1008);
    expect(a.ice).toBeCloseTo(40);
    expect(a.speed).toBeCloseTo(9.72, 1);
    expect(sampleWeather(frame, { lon: -71, lat: 44 })?.phase).toBe(4);
    expect(sampleWeather(frame, { lon: -71, lat: 46 })).toBeNull();
  });
});
