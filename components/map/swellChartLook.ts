/**
 * Swell-chart look (the overview default): what forecasters' swell charts show, drawn from the NOAA GFS-Wave 0.25° frame
 * of the selected hour.
 *   · Colour field  total significant wave height (Hs) on a classic chart ramp, contoured at every ramp stop.
 *   · Swell arcs    small `)))` crest groups at jittered seeds. Each group faces and travels along the local propagation
 *                   direction (NOAA "from" + 180°), i.e. away from the storm and toward the coast. Arc spacing and travel
 *                   distance scale with peak period, so long-period groundswell reads wider and faster than wind swell.
 *                   Motion is illustrative (direction and relative speed), not true wave speed.
 *   · Peak labels   local Hs maxima ≥ 8 ft, the storms.
 * Direction comes from the same sampler as the streaks (regional field inside the ocean domain, global chart outside).
 */
import type { SwellGrid } from "@/lib/swellChart";
import type { FlowSampler } from "@/lib/swellField";

type RGB = [number, number, number];
const FT = 3.28084;
/** Hs ramp stops in feet (0, 2, 4, 6, 8, 10, 12, 15, 20, 25, 30). The legend reads these stops directly. */
export type Stops = [number, RGB][];
const FT_STOPS = [0, 2, 4, 6, 8, 10, 12, 15, 20, 25, 30];
const ramp = (cols: RGB[]): Stops => cols.map((c, k) => [FT_STOPS[k], c]);
/** Flat colour bands: cols[k] fills edges[k]..edges[k+1] with no blending inside, a crisp step at each edge (last band open). */
const bands = (edges: number[], cols: RGB[]): Stops => cols.flatMap((c, k): Stops => (k + 1 < edges.length ? [[edges[k], c], [edges[k + 1] - 0.001, c]] : [[edges[k], c]]));
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const PALETTES: Record<string, { label: string; stops: Stops }> = {
  // More contrast across common Northeast conditions, including small surf.
  // Preserve distinct storm colours above 12 ft. Values stay in offshore Hs.
  atlantic: { label: "Atlantic", stops: [
    [0,hex("#081729")], [1,hex("#122c54")], [2,hex("#15497c")], [3,hex("#116998")],
    [4,hex("#0589a7")], [5,hex("#0ea7ad")], [6,hex("#38c4ae")], [8,hex("#9edcb4")],
    [10,hex("#e7e1a5")], [12,hex("#ffc47d")], [15,hex("#fa895f")], [20,hex("#ed576b")],
    [25,hex("#ba588d")], [30,hex("#9c7bd1")],
  ] },
  // Forecast: saturated surf-chart ramp, a new colour every foot to 10 ft (contoured at each step), then 5-ft steps
  forecast: { label: "Forecast", stops: [[0, [14, 18, 84]], [1, [22, 44, 168]], [2, [32, 92, 226]], [3, [36, 186, 234]], [4, [34, 222, 190]], [5, [30, 214, 74]], [6, [112, 230, 40]], [7, [186, 236, 30]], [8, [242, 236, 22]], [9, [250, 206, 24]], [10, [250, 170, 24]], [15, [238, 44, 34]], [20, [186, 20, 44]], [25, [168, 64, 222]], [30, [214, 42, 214]], [35, [150, 42, 190]], [40, [106, 30, 150]]] },
  // Neon bands: one flat colour per foot to 10 ft, then 10-12, 12-15, 15-20, 20-25, 25+. Neighbouring bands alternate dark
  // and bright along a neon hue run, so each foot reads on its own (every neighbour pair ΔE 30-108, CIELAB)
  bands: { label: "Neon bands", stops: bands([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25],
    ["#15123a", "#3b34b8", "#1fc8ee", "#0c7f8f", "#5ef7a8", "#1f9c45", "#ecff5c", "#ffb000", "#ff6420", "#ff2d6a", "#c0167e", "#7a2cff", "#d8b8ff", "#ffffff", "#ff3df2"].map(hex)) },
  // no longer offered in the widget (replaced by Neon bands, Reed 2026-09-29); still the default ramp of the helpers below
  classic: { label: "Classic", stops: ramp([[16, 42, 74], [24, 86, 150], [32, 140, 190], [40, 182, 168], [96, 200, 110], [200, 220, 70], [245, 200, 60], [245, 140, 50], [225, 70, 50], [190, 40, 110], [140, 60, 180]]) },
  glow: { label: "Bioluminescent", stops: ramp([[6, 20, 38], [8, 45, 80], [10, 80, 120], [12, 120, 150], [20, 160, 175], [40, 195, 195], [90, 225, 215], [150, 245, 230], [205, 255, 245], [240, 255, 252], [255, 255, 255]]) },
  sunset: { label: "Sunset storm", stops: ramp([[22, 18, 56], [44, 30, 96], [78, 40, 130], [120, 48, 150], [165, 55, 150], [205, 70, 135], [235, 95, 110], [250, 130, 90], [253, 175, 80], [254, 215, 120], [255, 245, 200]]) },
  magma: { label: "Magma", stops: ramp([[8, 10, 30], [30, 16, 70], [70, 20, 110], [110, 30, 120], [150, 40, 110], [190, 55, 90], [225, 80, 60], [245, 120, 40], [250, 170, 40], [245, 220, 90], [252, 252, 190]]) },
  aurora: { label: "Aurora", stops: ramp([[8, 24, 40], [10, 55, 70], [15, 95, 95], [25, 140, 110], [60, 180, 110], [140, 210, 90], [210, 225, 80], [240, 160, 170], [215, 100, 200], [160, 70, 220], [110, 60, 230]]) },
  ink: { label: "Paper chart", stops: ramp([[214, 226, 228], [192, 214, 222], [160, 196, 212], [120, 168, 198], [82, 134, 184], [56, 100, 164], [42, 72, 140], [36, 46, 110], [62, 30, 92], [112, 22, 72], [150, 22, 42]]) },
};
export type PaletteId = keyof typeof PALETTES;
/** The colour options offered in the top widget: each recolours the map's swell chart and the widget together. */
export const SWELL_THEMES: PaletteId[] = ["atlantic", "forecast", "bands", "glow", "sunset"];
/** CSS colour of `ft` on a palette (the same colour the map paints that wave height). */
export const hsCss = (ft: number, palette: PaletteId) => { const [r, g, b] = hsColor(ft, (PALETTES[palette] ?? PALETTES.forecast).stops); return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`; };
export const HS_STOPS = PALETTES.classic.stops;
export function hsColor(ft: number, stops: Stops = HS_STOPS): RGB {
  if (ft <= stops[0][0]) return stops[0][1];
  for (let n = 1; n < stops.length; n++) if (ft <= stops[n][0]) {
    const [f0, c0] = stops[n - 1], [f1, c1] = stops[n], u = (ft - f0) / (f1 - f0);
    return [c0[0] + u * (c1[0] - c0[0]), c0[1] + u * (c1[1] - c0[1]), c0[2] + u * (c1[2] - c0[2])];
  }
  return stops[stops.length - 1][1];
}
/** Arc colour with contrast against the water under it: white on dark, deep navy on light (the glow cores, the paper chart). */
export function arcColor(ft: number, stops: Stops = HS_STOPS): RGB {
  const [r, g, b] = hsColor(ft, stops);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150 ? [12, 28, 48] : [255, 255, 255];
}

type ChartGrid = SwellGrid & { totalHs?: (number | null)[] };
/** Total Hs per cell (falls back to the dominant component), with missing coastal cells filled from their wet neighbours
 * so the colour reaches the shoreline; the land mask trims it. NaN = no ocean within the fill distance. */
function filledHs(g: ChartGrid, passes = 4): Float32Array {
  const [H, W] = g.shape, v = new Float32Array(W * H);
  for (let k = 0; k < W * H; k++) v[k] = g.totalHs?.[k] ?? g.cells[k]?.[0] ?? NaN;
  for (let p = 0; p < passes; p++) {
    const next = v.slice();
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i; if (!Number.isNaN(v[k])) continue;
      let s = 0, n = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const x = i + di, y = j + dj; if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const q = v[y * W + x]; if (!Number.isNaN(q)) { s += q; n++; }
      }
      if (n) next[k] = s / n;
    }
    v.set(next);
  }
  return v;
}

export interface Contour { path: [number, number][]; major: boolean }
export interface HeightImage { image: HTMLCanvasElement; bounds: [number, number, number, number]; contours: Contour[] }

/** Two separable box passes of radius `rad` over a w×h field, NaN-aware: each output is the mean of the valid samples in
 * its window, NaN where the input is NaN. Running sums, so the cost does not grow with the radius. */
export function boxBlur(a: Float32Array, w: number, h: number, rad: number): Float32Array {
  const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let py = 0; py < h; py++) {                     // horizontal: a → tmp
    const row = py * w; let s = 0, n = 0;
    for (let x = 0; x <= rad && x < w; x++) { const q = a[row + x]; if (q === q) { s += q; n++; } }
    for (let px = 0; px < w; px++) {
      const c = a[row + px]; tmp[row + px] = c === c ? s / n : NaN;
      const xo = px - rad, xi = px + rad + 1;
      if (xo >= 0) { const q = a[row + xo]; if (q === q) { s -= q; n--; } }
      if (xi < w) { const q = a[row + xi]; if (q === q) { s += q; n++; } }
    }
  }
  for (let px = 0; px < w; px++) {                     // vertical: tmp → out
    let s = 0, n = 0;
    for (let y = 0; y <= rad && y < h; y++) { const q = tmp[y * w + px]; if (q === q) { s += q; n++; } }
    for (let py = 0; py < h; py++) {
      const c = tmp[py * w + px]; out[py * w + px] = c === c ? s / n : NaN;
      const yo = py - rad, yi = py + rad + 1;
      if (yo >= 0) { const q = tmp[yo * w + px]; if (q === q) { s -= q; n--; } }
      if (yi < h) { const q = tmp[yi * w + px]; if (q === q) { s += q; n++; } }
    }
  }
  return out;
}

/** hsColor without an array per call: the first ramp segment a value can fall in, per 1/20 ft (a lower bound; the lookup
 * steps forward from it), so a whole picture is coloured in one pass. Same colours as hsColor. */
const SEG_STEP = 20;
const segTables = new WeakMap<Stops, Uint16Array>();
function segTable(stops: Stops): Uint16Array {
  let t = segTables.get(stops); if (t) return t;
  const top = stops[stops.length - 1][0], size = Math.ceil(Math.max(0, top) * SEG_STEP) + 2;
  t = new Uint16Array(size);
  for (let k = 0, n = 1; k < size; k++) { const ft = k / SEG_STEP; while (n < stops.length && ft > stops[n][0]) n++; t[k] = n; }
  segTables.set(stops, t);
  return t;
}

/** RGBA pixels of a field of heights in feet (NaN stays transparent): the ramp colour, and calm water a little see-through. */
export function paintHeights(sm: Float32Array, stops: Stops, d: Uint8ClampedArray): void {
  const seg = segTable(stops), last = stops.length - 1, f0 = stops[0][0];
  for (let k = 0; k < sm.length; k++) {
    const f = sm[k]; if (f !== f) continue;
    let r: number, g: number, b: number;
    if (f <= f0) [r, g, b] = stops[0][1];
    else {
      let n = seg[Math.min(seg.length - 1, Math.floor(f * SEG_STEP))];
      while (n <= last && f > stops[n][0]) n++;
      if (n > last) [r, g, b] = stops[last][1];
      else {
        const [fa, ca] = stops[n - 1], [fb, cb] = stops[n], u = (f - fa) / (fb - fa);
        r = ca[0] + u * (cb[0] - ca[0]); g = ca[1] + u * (cb[1] - ca[1]); b = ca[2] + u * (cb[2] - ca[2]);
      }
    }
    d[k * 4] = r; d[k * 4 + 1] = g; d[k * 4 + 2] = b;
    d[k * 4 + 3] = Math.round(255 * Math.min(0.94, 0.7 + 0.24 * Math.min(1, f / 3)));   // calm water lets the seabed through a little
  }
}

/** The Hs colour field as a canvas, `scale` pixels per 0.25° cell, smoothed to half a cell so no grid shows. Row 0 = north. */
export function heightImage(g: ChartGrid, stops: Stops = HS_STOPS, scale = 8): HeightImage {
  const [H, W] = g.shape, r = g.resolution, v = filledHs(g);
  const w = W * scale, h = H * scale, ft = new Float32Array(w * h);
  const ci = (i: number) => (i < 0 ? 0 : i > W - 1 ? W - 1 : i), cj = (j: number) => (j < 0 ? 0 : j > H - 1 ? H - 1 : j);
  for (let py = 0; py < h; py++) {
    // pixel centre in cell units; cell centres sit at integer i, j (image spans half a cell beyond them)
    const y = (H - 1) - ((py + 0.5) / scale - 0.5), j = Math.floor(y), fy = y - j, r0 = cj(j) * W, r1 = cj(j + 1) * W;
    for (let px = 0; px < w; px++) {
      const x = (px + 0.5) / scale - 0.5, i = Math.floor(x), fx = x - i, i0 = ci(i), i1 = ci(i + 1);
      const q0 = v[r0 + i0], q1 = v[r0 + i1], q2 = v[r1 + i0], q3 = v[r1 + i1];
      const w0 = (1 - fx) * (1 - fy), w1 = fx * (1 - fy), w2 = (1 - fx) * fy, w3 = fx * fy;
      let s = 0, n = 0;
      if (q0 === q0) { s += q0 * w0; n += w0; } if (q1 === q1) { s += q1 * w1; n += w1; }
      if (q2 === q2) { s += q2 * w2; n += w2; } if (q3 === q3) { s += q3 * w3; n += w3; }
      ft[py * w + px] = n > 0.25 ? (s / n) * FT : NaN;
    }
  }
  // two separable box passes of half a cell: bilinear diamonds disappear, peaks stay put
  const sm = boxBlur(boxBlur(ft, w, h, scale >> 1), w, h, scale >> 1);
  const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d")!, img = ctx.createImageData(w, h);
  paintHeights(sm, stops, img.data);   // contours are vector lines (below): crisp at every zoom, never pixel stairs
  ctx.putImageData(img, 0, 0);
  const bounds: [number, number, number, number] = [g.lon0 - r / 2, g.lat0 - r / 2, g.lon0 + (W - 0.5) * r, g.lat0 + (H - 0.5) * r];
  // one contour per colour edge (a banded palette lists each edge twice, 0.001 ft apart)
  const levels = [...new Set(stops.map(([ft]) => Math.round(ft * 100) / 100))].filter((ft) => ft > 0);
  return { image: canvas, bounds, contours: contourLines(sm, w, h, bounds, levels, 2) };
}

/** heightImage, kept for the last 8 frames by `key` (the frame file and the palette): replaying the timeline or going back
 * to a day reuses the picture instead of drawing it again (each is ~2 MB of canvas). */
const HEIGHTS = new Map<string, HeightImage>();
export function cachedHeightImage(key: string, g: ChartGrid, stops: Stops): HeightImage {
  let hit = HEIGHTS.get(key);
  if (hit) HEIGHTS.delete(key);
  else hit = heightImage(g, stops);
  HEIGHTS.set(key, hit);
  if (HEIGHTS.size > 8) HEIGHTS.delete(HEIGHTS.keys().next().value!);
  return hit;
}

/**
 * Marching squares over the smoothed field (image space, row 0 = north), sampled every `step` pixels, one segment per
 * crossing, joined into polylines. Majors every 5 ft. Linear interpolation of the crossing points keeps them smooth.
 * The samples and each cell's range are read once; a level only visits the cells it crosses.
 */
export function contourLines(v: Float32Array, w: number, h: number, b: [number, number, number, number], levels: number[], step: number): Contour[] {
  const cw = Math.floor((w - 1) / step), ch = Math.floor((h - 1) / step), out: Contour[] = [];
  const sw = cw + 1, g = new Float32Array(sw * (ch + 1));
  for (let j = 0; j <= ch; j++) for (let i = 0; i <= cw; i++) g[j * sw + i] = v[Math.min(h - 1, j * step) * w + Math.min(w - 1, i * step)];
  const lo = new Float32Array(cw * ch), hi = new Float32Array(cw * ch);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const a = g[j * sw + i], bb = g[j * sw + i + 1], c = g[(j + 1) * sw + i + 1], d = g[(j + 1) * sw + i];
    const k = j * cw + i;
    if (Number.isNaN(a + bb + c + d)) { lo[k] = Infinity; hi[k] = -Infinity; continue; }   // never crossed
    lo[k] = Math.min(a, bb, c, d); hi[k] = Math.max(a, bb, c, d);
  }
  const geo = (x: number, y: number): [number, number] => [b[0] + ((x * step + 0.5) / w) * (b[2] - b[0]), b[3] - ((y * step + 0.5) / h) * (b[3] - b[1])];
  for (const L of levels) {
    const segs: [number, number, number, number][] = [];
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
      const k = j * cw + i; if (hi[k] < L || lo[k] >= L) continue;   // all below or all at/above: no crossing (cases 0 and 15)
      const a = g[j * sw + i], bb = g[j * sw + i + 1], c = g[(j + 1) * sw + i + 1], d = g[(j + 1) * sw + i];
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
    // join segments that share endpoints into polylines (endpoints keyed to 1/1000 of a sample, as one number)
    const key = (x: number, y: number) => Math.round(x * 1000) * 4194304 + Math.round(y * 1000);
    const ends = new Map<number, number[]>(); segs.forEach((sg, k) => { for (const e of [key(sg[0], sg[1]), key(sg[2], sg[3])]) { const l = ends.get(e); if (l) l.push(k); else ends.set(e, [k]); } });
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

export interface HsPeak { position: [number, number]; ft: number }
/** Storm peaks: cells that are the maximum within ±`radius` cells and at least `minFt`. */
export function hsPeaks(g: ChartGrid, minFt = 8, radius = 6): HsPeak[] {
  const [H, W] = g.shape, v = filledHs(g, 0), out: HsPeak[] = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const q = v[j * W + i]; if (Number.isNaN(q) || q * FT < minFt) continue;
    let top = true;
    for (let dj = -radius; dj <= radius && top; dj++) for (let di = -radius; di <= radius; di++) {
      const x = i + di, y = j + dj; if ((di || dj) && x >= 0 && y >= 0 && x < W && y < H) { const o = v[y * W + x]; if (o > q || (o === q && y * W + x < j * W + i)) { top = false; break; } }
    }
    if (top) out.push({ position: [g.lon0 + i * g.resolution, g.lat0 + j * g.resolution], ft: q * FT });
  }
  return out;
}

export interface ArcSeed { lon: number; lat: number; e: number; n: number; ft: number; tp: number; phase: number }
/** Jittered seeds `spacingPx` apart over `bounds`, each carrying the local direction of travel, Hs and period. */
export function seedArcs(flow: FlowSampler, bounds: [number, number, number, number], spacingPx: number, mpp: number): ArcSeed[] {
  const out: ArcSeed[] = [], [w, s, e, n] = bounds, midLat = (s + n) / 2;
  const dLat = (spacingPx * mpp) / 110540, dLon = (spacingPx * mpp) / (111320 * Math.cos((midLat * Math.PI) / 180));
  const i0 = Math.floor(w / dLon), i1 = Math.ceil(e / dLon), j0 = Math.floor(s / dLat), j1 = Math.ceil(n / dLat);
  const hash = (i: number, j: number, k: number) => ((((i * 73856093) ^ (j * 19349663) ^ (k * 83492791)) >>> 0) % 10007) / 10007;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    // world-anchored grid index: seeds stay put while zooming within a spacing bucket
    const lon = (i + 0.15 + 0.7 * hash(i, j, 1)) * dLon, lat = (j + 0.15 + 0.7 * hash(i, j, 2)) * dLat;
    const f = flow.at(lat, lon); if (!f || f.hs < 0.1) continue;
    const m = Math.hypot(f.u, f.v) || 1;
    out.push({ lon, lat, e: f.u / m, n: f.v / m, ft: f.hs * FT, tp: f.tp, phase: hash(i, j, 3) });
  }
  return out;
}

export interface ArcPath { path: [number, number][]; color: [number, number, number, number]; width: number }
export const ARC_LIFE_S = 3.2;   // one glyph's fade-in → travel → fade-out cycle
/** The `)))` groups for time `t`: `count` arcs per seed, bowed forward, travelling along the seed's direction. */
export function arcPaths(seeds: ArcSeed[], t: number, mpp: number, opacity: number, stops: Stops = HS_STOPS, count = 3, fixed?: RGB): ArcPath[] {
  const out: ArcPath[] = [];
  for (const s of seeds) {
    const f = ((t / ARC_LIFE_S + s.phase) % 1 + 1) % 1, fade = Math.sin(Math.PI * f);
    if (fade < 0.02) continue;
    const kx = 1 / (111320 * Math.cos((s.lat * Math.PI) / 180)), ky = 1 / 110540;
    const period = Math.min(1.6, Math.max(0.6, s.tp / 10));
    const travel = (f - 0.5) * 34 * period * mpp;                 // metres along the direction of travel; ~34 px per life at 10 s
    const half = (7 + 4.2 * Math.sqrt(Math.max(0, s.ft))) * mpp;  // half crest length: bigger swell, longer crest
    const gap = (6 + 0.9 * s.tp) * mpp;                            // crest spacing grows with period
    const bow = 0.38 * half;
    const width = Math.min(3, 1.1 + 0.32 * Math.sqrt(Math.max(0, s.ft))), rgb = fixed ?? arcColor(s.ft, stops);
    for (let a = 0; a < count; a++) {
      const back = travel - a * gap, alpha = Math.round(245 * fade * opacity * [1, 0.62, 0.34][a]);
      if (alpha < 4) continue;
      const path: [number, number][] = [];
      for (let q = -4; q <= 4; q++) {
        const u = q / 4, along = back - bow * u * u, across = half * u;   // ends trail behind: the arc faces where it is going
        path.push([s.lon + (s.e * along + s.n * across) * kx, s.lat + (s.n * along - s.e * across) * ky]);
      }
      out.push({ path, color: [rgb[0], rgb[1], rgb[2], alpha], width });
    }
  }
  return out;
}
