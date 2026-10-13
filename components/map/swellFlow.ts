/**
 * Swell flow: the one field every swell style draws (arrows, flow lines, trails), from open ocean to the shoreline.
 *
 * 1. Offshore train grid (buildTrainGrid). The DOMINANT SWELL train, picked the way a surfer (and the spot forecast)
 *    would: by energy flux Hs²·Tp, swell partitions first — the wind-sea partition (or any train under 6 s) only wins
 *    when it carries more than twice the energy of the biggest swell. Inside the regional WW3 grid (all partitions) the
 *    pick is a 3×3 neighbourhood vote, so near-equal trains do not flip cell by cell; outside it, the chart's dominant
 *    component, joined over a 0.5° collar. Direction, period and height all come from that one train. The strongest
 *    train crossing it (> 60° away) is kept as the SECONDARY train. `clarity` (0–1) says how clearly one train
 *    dominates: it drops where a comparable train crosses, where the pick switches between cells, and where the regional
 *    and chart picks disagree across the collar — so dominance seams draw quiet instead of as contradictory marks.
 * 2. Refraction near shore (refractedDirections, run in swellFlow.worker.ts). The model already refracts at its own
 *    resolution, so rays stay locked to its direction in deep water and are released only as the water shoals
 *    (full lock ≥ 60 m, free ≤ 20 m); rays are capped at 40–80 km. Headings are AVERAGED per cell. Where rays reached
 *    but disagree (crossing round an island), the offshore direction is used; only shallow water no ray reached at all
 *    (sheltered) has no flow.
 * 3. Particles (FlowParticles, the "trails" style): uniform over visible water, born full length, slow, long-lived.
 * Motion is illustrative (direction and relative speed), not true wave speed.
 */
import type { SwellGrid } from "@/lib/swellChart";

const G = 9.81, D2R = Math.PI / 180;
/** Phase speed from linear dispersion (Eckart's explicit approximation, < 5 % error). */
export function celerity(h: number, tp: number): number {
  const w = (2 * Math.PI) / tp, k0h = ((w * w) / G) * Math.max(h, 0.05), kh = k0h / Math.sqrt(Math.tanh(k0h));
  return (w * Math.max(h, 0.05)) / kh;
}
const deepCelerity = (tp: number) => (G * tp) / (2 * Math.PI);
/** Display speed factor for shoaling: real slowing, compressed to at most ~2× so nothing crawls next to something racing. */
export const shoalFactor = (h: number, tp: number) => 0.55 + 0.45 * (celerity(h, tp) / deepCelerity(tp));
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));   // radians, signed
const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

/** A raster with cell centres at x0 + i·res, y0 + j·res; rows south first. */
export interface Raster { x0: number; y0: number; res: number; nx: number; ny: number }
/** Depth in metres, ≤ 0 = land. */
export interface DepthRaster extends Raster { depth: Float32Array }
export function depthAt(r: DepthRaster, lon: number, lat: number): number | null {
  const x = (lon - r.x0) / r.res, y = (lat - r.y0) / r.res, i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= r.nx - 1 || j >= r.ny - 1) return null;
  const u = x - i, v = y - j, k = j * r.nx + i, d = r.depth;
  return d[k] * (1 - u) * (1 - v) + d[k + 1] * u * (1 - v) + d[k + r.nx] * (1 - u) * v + d[k + r.nx + 1] * u * v;
}

/** Per cell: dominant train (travel direction e,n; Tp; Hs), total Hs, clarity, secondary crossing train (hs2 = 0: none). */
export interface TrainGrid extends Raster { e: Float32Array; n: Float32Array; tp: Float32Array; hs: Float32Array; hsTot: Float32Array; clarity: Float32Array; e2: Float32Array; n2: Float32Array; tp2: Float32Array; hs2: Float32Array; ok: Uint8Array }
export interface TrainSample { e: number; n: number; tp: number; hs: number; hsTot: number; clarity: number; e2: number; n2: number; tp2: number; hs2: number }
const emptyGrid = (x0: number, y0: number, res: number, nx: number, ny: number): TrainGrid => {
  const N = nx * ny, f = () => new Float32Array(N);
  return { x0, y0, res, nx, ny, e: f(), n: f(), tp: f(), hs: f(), hsTot: f(), clarity: f(), e2: f(), n2: f(), tp2: f(), hs2: f(), ok: new Uint8Array(N) };
};
/**
 * Bilinear sample. Where the four cells hold different trains (weak resultant) there is no in-between truth: take the
 * nearest cell's train whole (direction, period, height) and lower clarity, so a seam reads quiet, never as a fake
 * blended direction or an interpolated period no train has.
 */
export function sampleTrain(g: TrainGrid, lon: number, lat: number): TrainSample | null {
  const x = (lon - g.x0) / g.res, y = (lat - g.y0) / g.res, i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.ny - 1) return null;
  const u = x - i, v = y - j, ks = [j * g.nx + i, j * g.nx + i + 1, (j + 1) * g.nx + i, (j + 1) * g.nx + i + 1], ws = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
  let E = 0, N = 0, tp = 0, hs = 0, ht = 0, cl = 0, W = 0, best = -1, bw = -1, tmin = Infinity, tmax = -Infinity;
  for (let q = 0; q < 4; q++) {
    const k = ks[q]; if (!g.ok[k]) continue; const w = ws[q];
    E += g.e[k] * w; N += g.n[k] * w; tp += g.tp[k] * w; hs += g.hs[k] * w; ht += g.hsTot[k] * w; cl += g.clarity[k] * w; W += w;
    tmin = Math.min(tmin, g.tp[k]); tmax = Math.max(tmax, g.tp[k]);
    if (w > bw) { bw = w; best = k; }
  }
  if (W < 0.25) return null;
  const R = Math.hypot(E, N) / W, b = best;
  const sec = { e2: g.e2[b], n2: g.n2[b], tp2: g.tp2[b], hs2: g.hs2[b] };
  if (R < 0.9 || tmax - tmin > 2) {   // a switch between trains inside this cell: nearest train, quieter
    return { e: g.e[b], n: g.n[b], tp: g.tp[b], hs: g.hs[b], hsTot: ht / W, clarity: g.clarity[b] * smooth((R - 0.4) / 0.5), ...sec };
  }
  const m = Math.hypot(E, N);
  return { e: E / m, n: N / m, tp: tp / W, hs: hs / W, hsTot: ht / W, clarity: cl / W, ...sec };
}

type Flat = ArrayLike<number | null | undefined>;
export interface RegionalWaves { lat: number[]; lon: number[]; fields: Record<string, Flat> }
const PARTS = ["wind", "swell1", "swell2", "swell3"] as const;
interface Part { hs: number; tp: number; to: number }
/** The trains that may be "dominant" at one node: swells (≥ 6 s), plus wind sea only when it carries > 2× their energy. */
function candidates(all: (Part & { sea: boolean })[]): Part[] {
  const swells = all.filter((p) => !p.sea), maxE = swells.reduce((m, p) => Math.max(m, p.hs * p.hs), 0);
  return all.filter((p) => !p.sea || swells.length === 0 || p.hs * p.hs > 2 * maxE);
}
const SAME = 35 * D2R, CROSS = 60 * D2R;
/**
 * Build the train grid over `bounds` at `res`: regional WW3 (all partitions) inside its grid, the chart's dominant
 * component outside, joined over a `collar`-degree band inside the regional edge.
 */
export function buildTrainGrid(regional: RegionalWaves | null, chart: (SwellGrid & { totalHs?: (number | null)[] }) | null, bounds: [number, number, number, number], res: number, collar = 0.5): TrainGrid {
  const [w, s, e, n] = bounds, nx = Math.round((e - w) / res) + 1, ny = Math.round((n - s) / res) + 1;
  const g = emptyGrid(w, s, res, nx, ny);
  let reg: TrainGrid | null = null;
  if (regional && regional.lat.length > 1 && regional.lon.length > 1) {
    const RL = regional.lat, RO = regional.lon, rny = RL.length, rnx = RO.length, F = regional.fields;
    const cands: Part[][] = new Array(rnx * rny);
    for (let k = 0; k < rnx * rny; k++) {
      const all: (Part & { sea: boolean })[] = [];
      for (const p of PARTS) {
        const h = F[`${p}_hs`]?.[k], t = F[`${p}_tp`]?.[k], d = F[`${p}_dp`]?.[k];
        if (h != null && t != null && d != null && h > 0.05 && t > 0 && Number.isFinite(h + t + d)) all.push({ hs: h, tp: t, to: ((d + 180) % 360) * D2R, sea: p === "wind" || t < 6 });
      }
      cands[k] = candidates(all);
    }
    reg = emptyGrid(RO[0], RL[0], (RO[rnx - 1] - RO[0]) / (rnx - 1), rnx, rny);
    for (let j = 0; j < rny; j++) for (let i = 0; i < rnx; i++) {
      const k = j * rnx + i, here = cands[k]; if (!here.length) continue;
      let pick = here[0], top = -1;
      for (const c of here) {
        let score = 0;   // energy flux of this train over the 3×3 neighbourhood (centre counts double)
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= rnx || b >= rny) continue;
          const wt = di || dj ? 1 : 2;
          for (const p of cands[b * rnx + a]) if (Math.abs(angDiff(p.to, c.to)) <= SAME) score += wt * p.hs * p.hs * p.tp;
        }
        if (score > top) { top = score; pick = c; }
      }
      let eTrain = 0, cross: Part | null = null;
      for (const p of here) { const d = Math.abs(angDiff(p.to, pick.to)); if (d <= SAME) eTrain += p.hs * p.hs; else if (d > CROSS && (!cross || p.hs > cross.hs)) cross = p; }
      const tot = F.hs?.[k];
      reg.e[k] = Math.sin(pick.to); reg.n[k] = Math.cos(pick.to); reg.tp[k] = pick.tp; reg.hs[k] = pick.hs;
      reg.hsTot[k] = tot != null && Number.isFinite(tot) && tot > 0 ? tot : Math.sqrt(eTrain + (cross ? cross.hs * cross.hs : 0));
      reg.clarity[k] = cross ? Math.max(0, Math.min(1, 1 - (cross.hs * cross.hs) / Math.max(eTrain, 1e-6))) : 1;
      if (cross) { reg.e2[k] = Math.sin(cross.to); reg.n2[k] = Math.cos(cross.to); reg.tp2[k] = cross.tp; reg.hs2[k] = cross.hs; }
      reg.ok[k] = 1;
    }
  }
  const rb = reg ? [reg.x0, reg.y0, reg.x0 + (reg.nx - 1) * reg.res, reg.y0 + (reg.ny - 1) * reg.res] : null;
  const put = (k: number, t: TrainSample) => { g.e[k] = t.e; g.n[k] = t.n; g.tp[k] = t.tp; g.hs[k] = t.hs; g.hsTot[k] = t.hsTot; g.clarity[k] = t.clarity; g.e2[k] = t.e2; g.n2[k] = t.n2; g.tp2[k] = t.tp2; g.hs2[k] = t.hs2; g.ok[k] = 1; };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const lon = w + i * res, lat = s + j * res, k = j * nx + i;
    const r = reg ? sampleTrain(reg, lon, lat) : null;
    const wr = r && rb ? smooth(Math.min(lon - rb[0], rb[2] - lon, lat - rb[1], rb[3] - lat) / collar) : 0;
    const c = wr < 1 && chart ? chartTrain(chart, lon, lat) : null;
    if (r && wr >= 1) { put(k, r); continue; }
    if (!r && !c) continue;
    if (!r || wr <= 0) { if (c) put(k, c); continue; }
    if (!c) { put(k, r); continue; }
    if (Math.abs(angDiff(Math.atan2(r.e, r.n), Math.atan2(c.e, c.n))) <= 45 * D2R) {   // the same train on both sides: blend
      const E = r.e * wr + c.e * (1 - wr), N = r.n * wr + c.n * (1 - wr), m = Math.hypot(E, N) || 1, mix = (x: number, y: number) => x * wr + y * (1 - wr);
      put(k, { ...r, e: E / m, n: N / m, tp: mix(r.tp, c.tp), hs: mix(r.hs, c.hs), hsTot: mix(r.hsTot, c.hsTot), clarity: mix(r.clarity, c.clarity) });
    } else {   // different trains: never average them; take the nearer side whole and go quiet toward the switch line
      const side = wr >= 0.5 ? r : c;
      put(k, { ...side, hsTot: r.hsTot * wr + c.hsTot * (1 - wr), clarity: side.clarity * smooth(Math.abs(wr - 0.5) * 2) });
    }
  }
  return g;
}
/** The chart's dominant component at a point; where its four cells disagree, the nearest cell's train and low clarity. */
function chartTrain(c: SwellGrid & { totalHs?: (number | null)[] }, lon: number, lat: number): TrainSample | null {
  const x = (lon - c.lon0) / c.resolution, y = (lat - c.lat0) / c.resolution, i = Math.floor(x), j = Math.floor(y), W = c.shape[1];
  if (i < 0 || j < 0 || i >= W - 1 || j >= c.shape[0] - 1) return null;
  const u = x - i, v = y - j, ks = [j * W + i, j * W + i + 1, (j + 1) * W + i, (j + 1) * W + i + 1], ws = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
  let E = 0, N = 0, tp = 0, hs = 0, ht = 0, S = 0, best = -1, bw = -1;
  for (let q = 0; q < 4; q++) {
    const cell = c.cells[ks[q]]; if (!cell) continue;
    const to = ((cell[2] + 180) % 360) * D2R, wq = ws[q];
    E += Math.sin(to) * wq; N += Math.cos(to) * wq; tp += cell[1] * wq; hs += cell[0] * wq; ht += (c.totalHs?.[ks[q]] ?? cell[0]) * wq; S += wq;
    if (wq > bw) { bw = wq; best = ks[q]; }
  }
  if (S < 0.25) return null;
  const R = Math.hypot(E, N) / S, none = { e2: 0, n2: 0, tp2: 0, hs2: 0 };
  if (R < 0.9) { const b = c.cells[best]!, to = ((b[2] + 180) % 360) * D2R; return { e: Math.sin(to), n: Math.cos(to), tp: b[1], hs: b[0], hsTot: ht / S, clarity: smooth((R - 0.4) / 0.5), ...none }; }
  const m = Math.hypot(E, N);
  return { e: E / m, n: N / m, tp: tp / S, hs: hs / S, hsTot: ht / S, clarity: 1, ...none };   // one component only: no crossing train known
}

/** Refracted headings per cell; ok = rays agree (a direction), reached = any ray arrived. */
export interface DirectionGrid extends Raster { e: Float32Array; n: Float32Array; ok: Uint8Array; reached: Uint8Array }
export interface RefractOptions { launchMin: number; launchMax: number; maxLenM: number; stride: number }
const LOCK_FULL_M = 60, LOCK_FREE_M = 20, LOCK_KM = 6;
/**
 * Refract the offshore train over `depth` into a grid of cell size `res` covering `bounds`. Rays start at every
 * `stride`-th cell with launchMin ≤ depth ≤ launchMax and run at most `maxLenM`; they are pulled back toward the model's
 * local direction with an e-folding length of LOCK_KM, fully at ≥ 60 m and not at all at ≤ 20 m.
 */
export function refractedDirections(depth: DepthRaster, bounds: [number, number, number, number], res: number, train: TrainGrid, o: RefractOptions): DirectionGrid {
  const [w, s, e, n] = bounds, nx = Math.max(2, Math.round((e - w) / res)), ny = Math.max(2, Math.round((n - s) / res)), x0 = w + res / 2, y0 = s + res / 2;
  const sx = new Float32Array(nx * ny), sy = new Float32Array(nx * ny), sw = new Float32Array(nx * ny);
  const kx = (lat: number) => 111320 * Math.cos(lat * D2R), KY = 110540, stepM = res * KY * 0.6, pull = 1 - Math.exp(-stepM / (LOCK_KM * 1000));
  for (let j = 0; j < ny; j += o.stride) for (let i = 0; i < nx; i += o.stride) {
    let lon = x0 + i * res, lat = y0 + j * res;
    const h0 = depthAt(depth, lon, lat); if (h0 === null || h0 < o.launchMin || h0 > o.launchMax) continue;
    const t0 = sampleTrain(train, lon, lat); if (!t0) continue;
    const tp = t0.tp;
    let th = Math.atan2(t0.n, t0.e);   // math angle: 0 = east
    for (let travelled = 0; travelled < o.maxLenM; travelled += stepM) {
      const h = depthAt(depth, lon, lat); if (h === null || h < 0.3) break;
      const ci = Math.floor((lon - w) / res), cj = Math.floor((lat - s) / res); if (ci < 0 || cj < 0 || ci >= nx || cj >= ny) break;
      const k = cj * nx + ci; sx[k] += Math.cos(th); sy[k] += Math.sin(th); sw[k] += 1;
      const kxx = kx(lat), dLon = stepM / 2 / kxx, dLat = stepM / 2 / KY;
      if (h < 120) {   // deeper than ~L/2 for any swell: no refraction
        const he = depthAt(depth, lon + dLon, lat), hw = depthAt(depth, lon - dLon, lat), hn = depthAt(depth, lon, lat + dLat), hs = depthAt(depth, lon, lat - dLat);
        if (he !== null && hw !== null && hn !== null && hs !== null) {
          const c = celerity(h, tp), cx = (celerity(Math.max(he, 0.1), tp) - celerity(Math.max(hw, 0.1), tp)) / stepM, cy = (celerity(Math.max(hn, 0.1), tp) - celerity(Math.max(hs, 0.1), tp)) / stepM;
          th += (stepM / c) * (Math.sin(th) * cx - Math.cos(th) * cy);
        }
      }
      const lock = Math.max(0, Math.min(1, (h - LOCK_FREE_M) / (LOCK_FULL_M - LOCK_FREE_M)));
      if (lock > 0) { const t = sampleTrain(train, lon, lat); if (t) th += pull * lock * angDiff(Math.atan2(t.n, t.e), th); }
      lon += (Math.cos(th) * stepM) / kxx; lat += (Math.sin(th) * stepM) / KY;
    }
  }
  // two weighted 3×3 passes: neighbouring rays agree, crossings average out
  let ax = sx, ay = sy, aw = sw;
  for (let pass = 0; pass < 2; pass++) {
    const bx = new Float32Array(nx * ny), by = new Float32Array(nx * ny), bw = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i; if (!aw[k]) continue;
      let X = 0, Y = 0, W = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= ny) continue; const q = b * nx + a; X += ax[q]; Y += ay[q]; W += aw[q]; }
      bx[k] = X; by[k] = Y; bw[k] = W;
    }
    ax = bx; ay = by; aw = bw;
  }
  const E = new Float32Array(nx * ny), N = new Float32Array(nx * ny), ok = new Uint8Array(nx * ny), reached = new Uint8Array(nx * ny);
  for (let k = 0; k < nx * ny; k++) {
    if (aw[k] > 0) reached[k] = 1;
    const m = Math.hypot(ax[k], ay[k]); if (aw[k] > 0 && m > 0.5 * aw[k]) { E[k] = ax[k] / m; N[k] = ay[k] / m; ok[k] = 1; }   // weak resultant = rays disagree
  }
  return { x0, y0, res, nx, ny, e: E, n: N, ok, reached };
}

/** Refracted direction at a point (nearest agreeing cell if the bilinear support is thin) and whether any ray reached it. */
function sampleDir(g: DirectionGrid, lon: number, lat: number): { dir: [number, number] | null; reached: boolean } | null {
  const x = (lon - g.x0) / g.res, y = (lat - g.y0) / g.res, i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.ny - 1) return null;
  const u = x - i, v = y - j, ks = [j * g.nx + i, j * g.nx + i + 1, (j + 1) * g.nx + i, (j + 1) * g.nx + i + 1], ws = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
  let E = 0, N = 0, W = 0, reached = false, best = -1, bw = -1;
  for (let q = 0; q < 4; q++) { const k = ks[q]; if (g.reached[k]) reached = true; if (!g.ok[k]) continue; E += g.e[k] * ws[q]; N += g.n[k] * ws[q]; W += ws[q]; if (ws[q] > bw) { bw = ws[q]; best = k; } }
  if (best < 0) return { dir: null, reached };
  if (W < 0.5) return { dir: [g.e[best], g.n[best]], reached };
  const m = Math.hypot(E, N) || 1; return { dir: [E / m, N / m], reached };
}
const inside = (r: Raster, lon: number, lat: number) => Math.min(lon - r.x0, r.x0 + (r.nx - 1) * r.res - lon, lat - r.y0, r.y0 + (r.ny - 1) * r.res - lat);

export interface FlowPoint extends TrainSample { h: number }
/**
 * The drawn flow at a point: true depth (fine CRM inside its box, blended over `collar`, ETOPO elsewhere; land = null),
 * the offshore train, and its direction refracted by the fine grid, then the coarse grid. Water rays reached but where
 * they disagree keeps the offshore direction; deep water keeps it too; only shallow water no ray reached has no flow.
 */
export function flowSampler(train: TrainGrid, fineDepth: DepthRaster | null, coarseDepth: DepthRaster | null, fine: DirectionGrid | null, coarse: DirectionGrid | null, collar = 0.06) {
  return (lon: number, lat: number): FlowPoint | null => {
    const t = sampleTrain(train, lon, lat); if (!t) return null;
    const hf = fineDepth ? depthAt(fineDepth, lon, lat) : null, hc = coarseDepth ? depthAt(coarseDepth, lon, lat) : null;
    const wf = hf !== null && fineDepth ? Math.max(0, Math.min(1, inside(fineDepth, lon, lat) / collar)) : 0;
    const h = hf !== null && (wf >= 1 || hc === null) ? hf : hf !== null && hc !== null ? hf * wf + hc * (1 - wf) : hc;
    if (h === null || h < 0.3) return null;
    const off: [number, number] = [t.e, t.n];
    const sf = fine && wf > 0 ? sampleDir(fine, lon, lat) : null, sc = coarse ? sampleDir(coarse, lon, lat) : null;
    const df = sf ? (sf.dir ?? (sf.reached ? off : null)) : null;
    const base = sc?.dir ?? (sc?.reached || h >= LOCK_FREE_M ? off : null);
    let dir: [number, number] | null;
    if (df && base && wf < 1) { const E = df[0] * wf + base[0] * (1 - wf), N = df[1] * wf + base[1] * (1 - wf), m = Math.hypot(E, N) || 1; dir = [E / m, N / m]; }
    else dir = df ?? (sf?.reached ? off : base);
    if (!dir) return null;
    return { ...t, e: dir[0], n: dir[1], h };
  };
}

interface Particle { lon: number; lat: number; age: number; life: number; path: number[]; times: number[]; breaking: number }
export interface FlowTrail { path: [number, number][]; times: number[]; color: [number, number, number, number]; width: number }
export interface ParticleStyle { speedPx: number; trailS: number; lifeMin: number; lifeSpan: number; density: number }
/** Calm: ~9 px/s in deep water, 2.5 s trails, 10–16 s lives, sparse. */
export const SLOW_TRAILS: ParticleStyle = { speedPx: 9, trailS: 2.5, lifeMin: 10, lifeSpan: 6, density: 0.4 };
/** Direction convergence (per screen px) beyond which a particle is on a dominance boundary: it fades instead of piling up. */
const CONVERGENCE_LIMIT = -0.02;
/** Particle trails over the visible water. `step` advances to animation time `t`; `trails` is the TripsLayer data. */
export class FlowParticles {
  private ps: Particle[] = [];
  private tick = 0;
  private lastView: [number, number, number, number] | null = null;
  constructor(readonly style: ParticleStyle = SLOW_TRAILS) {}
  private rnd = (() => { let s = 12345; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; })();
  reset() { this.ps = []; }
  /** Screen-constant motion (degrees per second) at `lat`; mppAt(lat) = metres per CSS pixel there. */
  private velocity(f: FlowPoint, lat: number, mppAt: (lat: number) => number): [number, number] {
    const v = this.style.speedPx * shoalFactor(f.h, f.tp) * mppAt(lat);
    return [(f.e * v) / (111320 * Math.cos(lat * D2R)), (f.n * v) / 110540];
  }
  step(t: number, dt: number, at: (lon: number, lat: number) => FlowPoint | null, view: [number, number, number, number], mppAt: (lat: number) => number, target: number) {
    const [w, s, e, n] = view, TRAIL_S = this.style.trailS;
    // a zoom or jump of more than ~15 % leaves the old particles bunched where the old view was: start over
    const lv = this.lastView; this.lastView = view;
    if (lv) { const span = (e - w) || 1, moved = Math.max(Math.abs(e - w - (lv[2] - lv[0])), Math.abs(w - lv[0]), Math.abs(n - lv[3])) / span; if (moved > 0.15) this.ps = []; }
    target = Math.round(target * this.style.density);
    this.tick++;
    const alive: Particle[] = [];
    for (let idx = 0; idx < this.ps.length; idx++) {
      const p = this.ps[idx];
      p.age += dt;
      if (p.age > p.life || p.lon < w || p.lon > e || p.lat < s || p.lat > n) continue;
      const f = at(p.lon, p.lat);
      if (!f) { p.life = Math.min(p.life, p.age + 0.5); alive.push(p); continue; }   // no flow here: hold and fade, never blink out
      const [dlon, dlat] = this.velocity(f, p.lat, mppAt);
      p.lon += dlon * dt; p.lat += dlat * dt;
      p.breaking = f.h < 1.3 * f.hsTot ? Math.min(1, p.breaking + dt * 3) : Math.max(0, p.breaking - dt * 2);
      p.path.push(p.lon, p.lat); p.times.push(t);
      while (p.times.length > 2 && p.times[1] < t - TRAIL_S) { p.times.shift(); p.path.splice(0, 2); }
      if ((idx + this.tick) % 4 === 0 && p.life - p.age > 0.5) {   // on a dominance boundary: fade out instead of piling up
        const m = mppAt(p.lat), dx = (3 * m) / (111320 * Math.cos(p.lat * D2R)), dy = (3 * m) / 110540;
        const xe = at(p.lon + dx, p.lat), xw = at(p.lon - dx, p.lat), yn = at(p.lon, p.lat + dy), ys = at(p.lon, p.lat - dy);
        if (xe && xw && yn && ys && ((xe.e - xw.e) + (yn.n - ys.n)) / 6 < CONVERGENCE_LIMIT) p.life = p.age + 0.5;
      }
      alive.push(p);
    }
    // births: uniform over visible water, capped per frame so a refill never floods one moment; crossed seas sparser
    const births = Math.max(4, Math.round(target / 20));
    for (let tries = 0, born = 0; alive.length < target && born < births && tries < births * 6; tries++) {
      const lon = w + this.rnd() * (e - w), lat = s + this.rnd() * (n - s), f = at(lon, lat); if (!f) continue;
      if (this.rnd() > 0.35 + 0.65 * f.clarity) continue;
      const back: number[] = [lon, lat], times: number[] = [t];   // born full length: trace the trail back along the flow
      let x = lon, y = lat;
      for (let k = 1; k <= 10; k++) { const g = at(x, y); if (!g) break; const [dx, dy] = this.velocity(g, y, mppAt); x -= dx * (TRAIL_S / 10); y -= dy * (TRAIL_S / 10); back.unshift(x, y); times.unshift(t - k * (TRAIL_S / 10)); }
      alive.push({ lon, lat, age: 0, life: this.style.lifeMin + this.rnd() * this.style.lifeSpan, path: back, times, breaking: f.h < 1.3 * f.hsTot ? 1 : 0 });
      born++;
    }
    this.ps = alive;
  }
  /** `ink(ft)` = trail colour over water of that height (navy on light fills, white on dark). */
  trails(at: (lon: number, lat: number) => FlowPoint | null, opacity: number, ink: (ft: number) => [number, number, number]): FlowTrail[] {
    const out: FlowTrail[] = [];
    for (const p of this.ps) {
      if (p.times.length < 2) continue;
      const f = at(p.lon, p.lat), clarity = f ? f.clarity : 1;
      const fade = Math.min(1, p.age / 0.6, (p.life - p.age) / 0.8), a = Math.round((170 + 85 * p.breaking) * (0.55 + 0.45 * clarity) * fade * opacity);
      if (a < 3) continue;
      const path: [number, number][] = []; for (let k = 0; k < p.path.length; k += 2) path.push([p.path[k], p.path[k + 1]]);
      const c = p.breaking > 0.5 ? [255, 255, 255] as [number, number, number] : ink(f ? f.hsTot * 3.28084 : 0);
      out.push({ path, times: p.times, color: [c[0], c[1], c[2], a], width: 1.2 + 2.6 * p.breaking });   // surf zone: whitewater
    }
    return out;
  }
  /** Dev diagnostics: the live particles. */
  debug() { return this.ps.map((p) => ({ lon: p.lon, lat: p.lat, age: p.age, life: p.life, breaking: p.breaking, points: p.times.length, span: p.times.length ? p.times[p.times.length - 1] - p.times[0] : 0 })); }
}
