import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeRegionalSea, missing, regionalSea, seaRequest } from "@/components/field/grids";
import { load } from "@/components/field/fetchField";
import type { Ww3Index } from "@/lib/forecastInputs";

const base = "/forecast";
const cycle = "2026-12-31T00:00:00Z";
const valid = "2026-12-31T03:00:00Z";
const index: Ww3Index = {
  model: "GFS-Wave", grid: "atlocn", regional: "NEW1", cycle, generated_at: cycle,
  lat: [44,45], lon: [-72,-71], shape: [2,2],
  steps: [{ hour: 3, valid_time: valid, file: "steps/f003.json" }],
};
const file = { time: Date.parse(valid), cycle: Date.parse(cycle), url: "steps/f003.bin" };
function raw() {
  const cells = regionalSea.h * regionalSea.w;
  const b = new ArrayBuffer(16 + cells * 4);
  new Uint8Array(b).set([78, 69, 87, 49]);
  const h = new DataView(b);
  h.setUint32(4, file.cycle / 1000, true);
  h.setUint32(8, file.time / 1000, true);
  h.setUint16(12, regionalSea.w, true);
  h.setUint16(14, regionalSea.h, true);
  const data = new Uint16Array(b,16).fill(65535);
  data.set([250, 0]);
  data[2 * cells - 1] = 1075;
  return b;
}
afterEach(() => vi.unstubAllGlobals());

describe("Atlantic map coverage", () => {
  it("retains the orientation, no-data mask and native units of both planes", () => {
    const b = raw();
    const hs = decodeRegionalSea(b, file, "hs");
    const tp = decodeRegionalSea(b, file, "tp");
    expect(hs).toMatchObject(regionalSea);
    expect([...hs.values.slice(0, 3)]).toEqual([2.5, 0, missing]);
    expect(tp.values[0]).toBe(missing);
    expect(tp.values.at(-1)).toBe(10.75);
    expect(() => decodeRegionalSea(b, { ...file, cycle: 0 }, "hs")).toThrow();
    expect(() => decodeRegionalSea(b, { ...file, time: 0 }, "tp")).toThrow();
    expect(() => decodeRegionalSea(b.slice(0, -4), file, "hs")).toThrow();
    new DataView(b).setUint16(12, regionalSea.w - 1, true);
    expect(() => decodeRegionalSea(b, file, "hs")).toThrow();
  });
  it("requests the large grid only for runs that published it", async () => {
    const fetch = vi.fn(async () => new Response(raw()));
    vi.stubGlobal("fetch", fetch);
    const r = seaRequest(index, base, file.time, "period")!;
    const a = await load(r, new AbortController().signal);
    expect(a).toMatchObject(regionalSea);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/forecast/ww3/steps/f003.bin", expect.anything());
    expect(seaRequest({ ...index, regional: undefined }, base, file.time, "sea")).toMatchObject({ regional: undefined });
    expect(seaRequest(index, base, file.time + 1, "sea")).toBeNull();
  });
  it("falls back to the real coastal footprint during run turnover and rejects old data", async () => {
    const fetch = vi.fn(async (url: string) => url.endsWith(".bin") ? new Response("bad") :
      Response.json({ hour: 3, valid_time: valid, fields: { hs: [null, 3, 1, 2] } }));
    vi.stubGlobal("fetch", fetch);
    const r = seaRequest(index, base, file.time, "sea")!;
    const a = await load(r, new AbortController().signal);
    expect(a).toMatchObject({ north: 45, south: 44, w: 2, h: 2, values: new Float32Array([1,2,missing,3]) });
    fetch.mockImplementation(async () => Response.json({ hour: 0, valid_time: cycle, fields: { hs: [1,1,1,1] } }));
    await expect(load(r, new AbortController().signal)).rejects.toThrow("Wave model mismatch");
  });
});
