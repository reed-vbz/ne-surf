// The swell chart's picture (components/map/swellChartLook.ts) was rewritten for speed (running-sum blur, one-pass colour,
// contour cells visited only by the levels that cross them): it must draw exactly what the original code drew.
import { describe, expect, it } from "vitest";
import { boxBlur, contourLines, hsColor, paintHeights, PALETTES, type Contour, type Stops } from "@/components/map/swellChartLook";

// a deterministic field with NaN holes (land) and smooth swells
function field(w: number, h: number, seed = 7): Float32Array {
  const a = new Float32Array(w * h); let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const hole = Math.hypot(x - w * 0.3, y - h * 0.6) < Math.min(w, h) * 0.18 || (x < 3 && y > h / 2);
    a[y * w + x] = hole ? NaN : 6 + 5 * Math.sin(x / 7) * Math.cos(y / 5) + 2 * rnd();
  }
  return a;
}

// the original implementations, verbatim apart from names
function blurBefore(a: Float32Array, w: number, h: number, rad: number) {
  const out = new Float32Array(a.length);
  for (const horiz of [true, false]) {
    const src = horiz ? a : out.slice(), dst = out;
    for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
      let s = 0, n = 0;
      for (let d = -rad; d <= rad; d++) { const x = horiz ? px + d : px, y = horiz ? py : py + d; if (x < 0 || y < 0 || x >= w || y >= h) continue; const q = src[y * w + x]; if (!Number.isNaN(q)) { s += q; n++; } }
      dst[py * w + px] = Number.isNaN(src[py * w + px]) ? NaN : s / n;
    }
  }
  return out;
}
function contoursBefore(v: Float32Array, w: number, h: number, b: [number, number, number, number], levels: number[], step: number): Contour[] {
  const cw = Math.floor((w - 1) / step), ch = Math.floor((h - 1) / step), out: Contour[] = [];
  const val = (i: number, j: number) => v[Math.min(h - 1, j * step) * w + Math.min(w - 1, i * step)];
  const geo = (x: number, y: number): [number, number] => [b[0] + ((x * step + 0.5) / w) * (b[2] - b[0]), b[3] - ((y * step + 0.5) / h) * (b[3] - b[1])];
  for (const L of levels) {
    const segs: [number, number, number, number][] = [];
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
      const a = val(i, j), bb = val(i + 1, j), c = val(i + 1, j + 1), d = val(i, j + 1);
      if (Number.isNaN(a + bb + c + d)) continue;
      const idx = (a >= L ? 8 : 0) | (bb >= L ? 4 : 0) | (c >= L ? 2 : 0) | (d >= L ? 1 : 0);
      if (idx === 0 || idx === 15) continue;
      const T = [i + (L - a) / (bb - a), j], R = [i + 1, j + (L - bb) / (c - bb)], B = [i + (L - d) / (c - d), j + 1], Lf = [i, j + (L - a) / (d - a)];
      const add = (p: number[], q: number[]) => segs.push([p[0], p[1], q[0], q[1]]);
      switch (idx) {
        case 1: case 14: add(Lf, B); break;
        case 2: case 13: add(B, R); break;
        case 3: case 12: add(Lf, R); break;
        case 4: case 11: add(T, R); break;
        case 6: case 9: add(T, B); break;
        case 7: case 8: add(Lf, T); break;
        case 5: add(Lf, T); add(B, R); break;
        case 10: add(T, R); add(Lf, B); break;
      }
    }
    const key = (x: number, y: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
    const ends = new Map<string, number[]>(); segs.forEach((sg, k) => { for (const e of [key(sg[0], sg[1]), key(sg[2], sg[3])]) { const l = ends.get(e); if (l) l.push(k); else ends.set(e, [k]); } });
    const used = new Uint8Array(segs.length);
    for (let k0 = 0; k0 < segs.length; k0++) {
      if (used[k0]) continue; used[k0] = 1;
      const pts: [number, number][] = [[segs[k0][0], segs[k0][1]], [segs[k0][2], segs[k0][3]]];
      for (const dir of [1, -1]) {
        for (;;) {
          const [x, y] = dir === 1 ? pts[pts.length - 1] : pts[0], next = ends.get(key(x, y))?.find((q) => !used[q]);
          if (next === undefined) break; used[next] = 1;
          const sg = segs[next], far: [number, number] = key(sg[0], sg[1]) === key(x, y) ? [sg[2], sg[3]] : [sg[0], sg[1]];
          if (dir === 1) pts.push(far); else pts.unshift(far);
        }
      }
      if (pts.length > 2) out.push({ path: pts.map(([x, y]) => geo(x, y)), major: L % 5 === 0 });
    }
  }
  return out;
}
function paintBefore(sm: Float32Array, stops: Stops, d: Uint8ClampedArray) {
  for (let k = 0; k < sm.length; k++) {
    const f = sm[k]; if (Number.isNaN(f)) continue;
    const c = hsColor(f, stops), shade = 1;
    d[k * 4] = c[0] * shade; d[k * 4 + 1] = c[1] * shade; d[k * 4 + 2] = c[2] * shade;
    d[k * 4 + 3] = Math.round(255 * Math.min(0.94, 0.7 + 0.24 * Math.min(1, f / 3)));
  }
}

describe("swell chart picture", () => {
  it("blurs exactly as before: valid-neighbour means, NaN stays NaN, edges clipped", () => {
    for (const [w, h, rad] of [[37, 23, 4], [64, 40, 4], [9, 5, 4], [20, 30, 1]] as const) {
      const a = field(w, h), want = blurBefore(blurBefore(a, w, h, rad), w, h, rad), got = boxBlur(boxBlur(a, w, h, rad), w, h, rad);
      for (let k = 0; k < a.length; k++) {
        if (Number.isNaN(want[k])) expect(got[k]).toBeNaN();
        else expect(Math.abs(got[k] - want[k])).toBeLessThan(1e-4);
      }
    }
  });
  it("paints every palette's colours exactly as hsColor did, across band edges, beyond the top and at zero", () => {
    const vals = new Float32Array(9000);
    for (let k = 0; k < vals.length; k++) vals[k] = k % 1000 === 3 ? NaN : -1 + k * 0.0061;   // -1 .. 54 ft, edges and holes
    for (const p of Object.values(PALETTES)) {
      const a = new Uint8ClampedArray(vals.length * 4), b = new Uint8ClampedArray(vals.length * 4);
      paintBefore(vals, p.stops, a); paintHeights(vals, p.stops, b);
      expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
    }
  });
  it("draws the same contour lines, in the same order", () => {
    const w = 120, h = 80, b: [number, number, number, number] = [-78, 35, -55, 50];
    const sm = boxBlur(boxBlur(field(w, h, 3), w, h, 4), w, h, 4);
    for (const p of [PALETTES.forecast, PALETTES.bands]) {
      const levels = [...new Set(p.stops.map(([ft]) => Math.round(ft * 100) / 100))].filter((ft) => ft > 0);
      const want = contoursBefore(sm, w, h, b, levels, 2), got = contourLines(sm, w, h, b, levels, 2);
      expect(got.length).toBe(want.length);
      expect(want.length).toBeGreaterThan(5);
      got.forEach((c, i) => { expect(c.major).toBe(want[i].major); expect(c.path).toEqual(want[i].path); });
    }
  });
});
