// The 3D radar's second round of looks (components/map/radar3d.ts): reading the worker's shell, ring and cube files.
import { describe, expect, it } from "vitest";
import { cubeFrom, decodeRings, decodeShell, rainAlpha, RADAR3D_MAX_LIFT } from "@/components/map/radar3d";

const box: [number, number, number, number, number, number] = [-80, 35, -60, 52, -500, 20000];
const q = (v: number, lo: number, hi: number) => Math.round(((v - lo) / (hi - lo)) * 65535);

/** a shell file as fetch_radar3d.cube_products writes it (after gunzip): uint16 positions, int8 normals padded, uint32 triangles */
function shellFile(verts: Array<[number, number, number]>, normals: Array<[number, number, number]>, tris: number[]) {
  const nv = verts.length, off = nv * 9 + ((4 - ((nv * 9) % 4)) % 4);
  const buf = new ArrayBuffer(off + tris.length * 4);
  const pos = new Uint16Array(buf, 0, nv * 3), n8 = new Int8Array(buf, nv * 6, nv * 3), idx = new Uint32Array(buf, off, tris.length);
  verts.forEach(([lon, lat, z], i) => pos.set([q(lon, box[0], box[2]), q(lat, box[1], box[3]), q(z, box[4], box[5])], 3 * i));
  normals.forEach((n, i) => n8.set(n.map((c) => Math.round(c * 127)), 3 * i));
  idx.set(tris);
  return buf;
}

describe("decodeShell", () => {
  it("reads positions back to within the quantisation and keeps the triangles", () => {
    // three vertices: an odd count, so the triangles start after padding
    const buf = shellFile([[-71, 43, 5000], [-70.9, 43, 5000], [-71, 43.1, 9000]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 1, 2]);
    const m = decodeShell(buf, 3, 1, box);
    const p = m.attributes.positions.value;
    expect(p[0]).toBeCloseTo(-71, 3); expect(p[1]).toBeCloseTo(43, 3); expect(p[2]).toBeCloseTo(5000, -1);
    expect(p[8]).toBeCloseTo(9000, -1);
    expect([...m.indices.value]).toEqual([0, 1, 2]);
  });
  it("turns normals for the lift: horizontal ones stay, an upward one stays up", () => {
    const m = decodeShell(shellFile([[-71, 43, 0], [-71, 43, 0], [-71, 43, 0]], [[0.6, 0, 0.8], [0, 1, 0], [0, 0, 1]], [0, 1, 2]), 3, 1, box);
    const n = m.attributes.normals.value;
    expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 5);
    expect(n[2] / n[0]).toBeCloseTo(0.8 / 0.6 / RADAR3D_MAX_LIFT ** 2, 1);   // z ÷ lift², so deck's z × lift leaves z ÷ lift
    expect(n[4]).toBeCloseTo(1, 5); expect(n[8]).toBeCloseTo(1, 5);
  });
});

describe("decodeRings", () => {
  it("groups segments by threshold at their height", () => {
    const groups = [{ km: 1, dbz: 20, start: 0, count: 1 }, { km: 1, dbz: 36, start: 1, count: 1 }, { km: 2, dbz: 20, start: 2, count: 1 }];
    const u = new Uint16Array(12);
    [[-71, 43, -70.9, 43.1], [-71, 43, -71, 43.05], [-70.5, 44, -70.4, 44]].forEach(([a, b, c, d], k) =>
      u.set([q(a, box[0], box[2]), q(b, box[1], box[3]), q(c, box[0], box[2]), q(d, box[1], box[3])], 4 * k));
    const r = decodeRings(u.buffer, groups, box);
    expect(r.map((x) => [x.dbz, x.length])).toEqual([[20, 2], [36, 1]]);
    expect(r[0].src[2]).toBe(1000); expect(r[0].src[5]).toBe(2000);
    expect(r[0].tgt[3]).toBeCloseTo(-70.4, 3);
  });
});

describe("cubeFrom", () => {
  it("finds the rain's span and the highest level with 15 dBZ", () => {
    const spec = { url: "", levelsKm: [0.5, 1, 1.5], rows: 4, cols: 5, north: 44, west: -71, res: 0.03, perDb: 3 };
    const data = new Uint8Array(3 * 4 * 5);
    data[(0 * 4 + 1) * 5 + 2] = 90;                                    // 30 dBZ low down at row 1, col 2
    data[(1 * 4 + 2) * 5 + 3] = 60;                                    // 20 dBZ at 1 km, row 2, col 3
    data[(2 * 4 + 3) * 5 + 1] = 30;                                    // 10 dBZ at 1.5 km: rain, but under 15
    const c = cubeFrom(data, spec);
    expect(c.topLevel).toBe(1);
    expect(c.span).toEqual({ r0: 1, r1: 3, c0: 1, c1: 3 });
    expect(cubeFrom(new Uint8Array(60), spec).span).toBeNull();
  });
});

describe("rainAlpha", () => {
  it("fades in from 5 dBZ as the flat radar does and is solid from 16.4", () => {
    expect(rainAlpha(4)).toBe(0);
    expect(rainAlpha(7.857)).toBeCloseTo(100, 3);
    expect(rainAlpha(9)).toBeGreaterThan(100); expect(rainAlpha(9)).toBeLessThan(170);
    expect(rainAlpha(20)).toBe(255);
  });
});
