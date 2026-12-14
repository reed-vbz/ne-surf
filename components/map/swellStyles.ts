/**
 * Ways to draw the swell over the Hs colour field. All read the one refracted dominant-train field (swellFlow.ts
 * `flowAt`), so they differ only in how they show it:
 *   arrows  classic swell-chart arrows: direction, length = period, thickness = height; faint where trains cross, with a
 *           thin secondary arrow for the crossing train; no motion. Seeds sit on a NESTED world lattice per zoom level,
 *           so zooming never moves an arrow — finer-level arrows fade in between existing ones.
 *   lines   evenly spaced flow lines (own Jobard–Lefer tracer: stops at seams and sharp turns, never revisits itself)
 *           with slow pulses travelling down them; pulse phase is anchored to position along the travel direction, so
 *           neighbouring pulses line up into fronts; pulses slow (≤ 2×) in shallow water.
 * (The particle trails, style "trails", live in swellFlow.ts.)
 */
import { shoalFactor, type FlowPoint } from "./swellFlow";

type At = (lon: number, lat: number) => FlowPoint | null;
const D2R = Math.PI / 180, FT = 3.28084, KY = 110540, REF_LAT = 43, KX_REF = 111320 * Math.cos(REF_LAT * D2R);
/** Metres per CSS pixel at zoom z (512 px tiles) at the reference latitude: lattices are fixed per level, not per view. */
const mppRef = (z: number) => (40075016.686 * Math.cos(REF_LAT * D2R)) / (512 * Math.pow(2, z));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const hash = (i: number, j: number, k: number) => ((((i * 73856093) ^ (j * 19349663) ^ (k * 83492791)) >>> 0) % 10007) / 10007;
const even = (i: number) => ((i % 2) + 2) % 2 === 0;
export type Box = [number, number, number, number];
/** The view grown by `f` of its size on each side: work over this so small moves reuse it. */
export const padBox = (v: Box, f = 0.5): Box => { const dx = (v[2] - v[0]) * f, dy = (v[3] - v[1]) * f; return [v[0] - dx, v[1] - dy, v[2] + dx, v[3] + dy]; };
export const boxInside = (inner: Box, outer: Box) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

// ---------------------------------------------------------------------------------------------------------- arrows
export const ARROW_SPACING_PX = 64;
const MIN_LEVEL = 3;
/** Lattice position of seed (level, i, j). Level L+1 contains every level-L seed (even i, j map down), so the set only grows. */
function seedPos(level: number, i: number, j: number): [number, number] {
  while (level > MIN_LEVEL && even(i) && even(j)) { level--; i /= 2; j /= 2; }
  const m = ARROW_SPACING_PX * mppRef(level), dLon = m / KX_REF, dLat = m / KY;
  return [(i + 0.4 * (hash(i, j, 2 * level + 1) - 0.5)) * dLon, (j + 0.4 * (hash(i, j, 2 * level + 2) - 0.5)) * dLat];
}
export interface ArrowSeed { lon: number; lat: number; e: number; n: number; tp: number; ft: number; alpha: number; extra: boolean; sec: { e: number; n: number; tp: number; ft: number } | null }
const arrowLenPx = (tp: number) => 14 + 26 * clamp01((tp - 5) / 11);   // 14 px at 5 s … 40 px at 16 s
const arrowWidthPx = (ft: number) => 1.2 + 3.3 * clamp01(ft / 15);     // 1.2 px flat … 4.5 px at 15 ft
/**
 * Arrow seeds for zoom level `level` over `box`: every lattice seed of the level, plus the next level's new seeds
 * (`extra`, faded in as the zoom approaches it). Each is sampled once: direction = Hs²-weighted circular mean along the
 * shaft; alpha = min(agreement, clarity); the whole glyph must lie over water (slid upstream up to half a cell if not).
 */
export const arrowSeeds = (at: At, level: number, box: Box): ArrowSeed[] => { const out: ArrowSeed[] = []; for (const s of arrowSeedsIter(at, level, box)) if (s) out.push(s); return out; };
/** The same seeds one lattice position at a time (null: no arrow there), so a caller can spread the work over frames. */
export function* arrowSeedsIter(at: At, level: number, box: Box): Generator<ArrowSeed | null> {
  for (const lv of [level, level + 1]) {
    const m = ARROW_SPACING_PX * mppRef(lv), dLon = m / KX_REF, dLat = m / KY, mppLvl = mppRef(level);   // footprint at the level's widest (most zoomed-out) scale
    for (let j = Math.floor(box[1] / dLat) - 1; j <= Math.ceil(box[3] / dLat) + 1; j++) for (let i = Math.floor(box[0] / dLon) - 1; i <= Math.ceil(box[2] / dLon) + 1; i++) {
      if (lv > level && even(i) && even(j)) continue;   // already in the level's own set
      const [lon0, lat0] = seedPos(lv, i, j); if (lon0 < box[0] || lon0 > box[2] || lat0 < box[1] || lat0 > box[3]) continue;
      const s = sampleArrow(at, lon0, lat0, mppLvl, m);
      yield s ? { ...s, extra: lv > level } : null;
    }
  }
}
function sampleArrow(at: At, lon0: number, lat0: number, mpp: number, cellM: number): Omit<ArrowSeed, "extra"> | null {
  for (const slide of [0, 0.25, 0.5]) {
    const f0 = at(lon0, lat0); if (!f0 || f0.hs < 0.1) return null;
    const lon = lon0 - (f0.e * slide * cellM) / (111320 * Math.cos(lat0 * D2R)), lat = lat0 - (f0.n * slide * cellM) / KY;   // upstream = seaward
    const f = slide ? at(lon, lat) : f0; if (!f) continue;
    const halfM = (arrowLenPx(f.tp) / 2 + 2) * mpp, headM = 8 * mpp, kx = 1 / (111320 * Math.cos(lat * D2R));
    const P = (along: number, across: number): [number, number] => [lon + (f.e * along + f.n * across) * kx, lat + (f.n * along - f.e * across) / KY];
    let E = 0, N = 0, W = 0, dry = false;
    for (const u of [-1, -0.5, 0, 0.5, 1]) { const q = at(...P(u * halfM, 0)); if (!q) { dry = true; break; } const w = q.hs * q.hs; E += q.e * w; N += q.n * w; W += w; }
    if (dry || !at(...P(halfM - headM, headM * 0.55)) || !at(...P(halfM - headM, -headM * 0.55))) continue;
    const R = Math.hypot(E, N) / (W || 1), alpha = Math.min(R, f.clarity);
    if (alpha < 0.3) return null;   // trains disagree along the arrow: say nothing rather than something wrong
    const m = Math.hypot(E, N) || 1;
    const sec = f.clarity < 0.6 && f.hs2 > 0.3 && f.h >= 20 ? { e: f.e2, n: f.n2, tp: f.tp2, ft: f.hs2 * FT } : null;
    return { lon, lat, e: E / m, n: N / m, tp: f.tp, ft: f.hs * FT, alpha: 0.35 + 0.65 * alpha, sec };
  }
  return null;
}
export interface ArrowPath { path: [number, number][]; width: number; alpha: number }
/** Arrow geometry at zoom `z` (screen-constant size). Next-level seeds fade in over the upper part of the level. */
export function arrowPaths(seeds: ArrowSeed[], z: number, mppAt: (lat: number) => number): ArrowPath[] {
  const fadeIn = smooth((z - Math.floor(z) - 0.6) / 0.35), out: ArrowPath[] = [];   // a short hand-over just before the next level
  const glyph = (lon: number, lat: number, e: number, n: number, tp: number, ft: number, alpha: number, offsetPx: number, thin: number) => {
    const m = mppAt(lat), kx = 1 / (111320 * Math.cos(lat * D2R)), half = (arrowLenPx(tp) / 2) * m, head = (5 + arrowWidthPx(ft)) * m, off = offsetPx * m;
    const P = (along: number, across: number): [number, number] => [lon + (e * along + n * (across + off)) * kx, lat + (n * along - e * (across + off)) / KY];
    const width = arrowWidthPx(ft) * thin, tip = P(half, 0), b = 0.5;
    out.push({ path: [P(-half, 0), tip], width, alpha });
    out.push({ path: [P(half - head * Math.cos(b), head * Math.sin(b)), tip, P(half - head * Math.cos(b), -head * Math.sin(b))], width, alpha });
  };
  for (const s of seeds) {
    const a = s.alpha * (s.extra ? fadeIn : 1); if (a < 0.03) continue;
    glyph(s.lon, s.lat, s.e, s.n, s.tp, s.ft, a, s.sec ? -4 : 0, 1);
    if (s.sec) glyph(s.lon, s.lat, s.sec.e, s.sec.n, s.sec.tp, s.sec.ft, a * 0.75, 4, 0.6);   // the crossing train, thinner
  }
  return out;
}

// ----------------------------------------------------------------------------------------------------------- lines
export const LINE_SPACING_PX = 42, LINE_SPEED_PX = 9, LINE_GAP_S = 3, LINE_PULSE_S = 1.2;
const MIN_CLARITY = 0.35, MAX_TURN = 35 * D2R;
export interface FlowLine { path: [number, number][]; segM: number[]; shoal: number[]; x0M: number; alpha: number; ft: number }
/**
 * Evenly spaced flow lines for half-level `z0` over `box` (lattice and step fixed per level, world-anchored).
 * A seed is accepted only with no line within one spacing; a trace stops at half a spacing from other lines, at
 * crossed seas (clarity < 0.35), at a turn > 35° per step (a seam), and never re-enters its own recent cells.
 */
export function flowLines(at: At, z0: number, box: Box): FlowLine[] {
  const dsep = LINE_SPACING_PX * mppRef(z0 + 0.25), stepM = 3.5 * mppRef(z0 + 0.25);
  const cLat = dsep / 2 / KY, cLon = dsep / 2 / KX_REF, key = (lon: number, lat: number) => `${Math.floor(lon / cLon)},${Math.floor(lat / cLat)}`;
  // traces stop on a finer grid (a quarter spacing): lines converging toward a beach get close before ending, so they reach it
  const fkey = (lon: number, lat: number) => `${Math.floor((2 * lon) / cLon)},${Math.floor((2 * lat) / cLat)}`, focc = new Set<string>();
  const lag = Math.ceil(dsep / stepM) + 2;   // steps spanning two occupancy cells (dsep/2 each)
  const occ = new Set<string>(), near = (lon: number, lat: number, r: number) => { const i = Math.floor(lon / cLon), j = Math.floor(lat / cLat); for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) if (occ.has(`${i + di},${j + dj}`)) return true; return false; };
  const ok = (f: FlowPoint | null): f is FlowPoint => !!f && f.clarity >= MIN_CLARITY && f.hs >= 0.1;
  const trace = (lon: number, lat: number, dir: 1 | -1) => {
    const pts: [number, number][] = [], own = new Set<string>(); let prev: [number, number] | null = null;
    for (let k = 0; k < 2000; k++) {
      const a = at(lon, lat); if (!ok(a)) break;
      const kx = 111320 * Math.cos(lat * D2R), ml = lat + (dir * a.n * stepM) / 2 / KY, mo = lon + (dir * a.e * stepM) / 2 / kx;
      const b = at(mo, ml); if (!ok(b)) break;
      const u: [number, number] = [dir * b.e, dir * b.n];
      if (prev && Math.acos(Math.max(-1, Math.min(1, prev[0] * u[0] + prev[1] * u[1]))) > MAX_TURN) break;   // a seam, not a bend
      const nl = lat + (u[1] * stepM) / KY, no = lon + (u[0] * stepM) / kx;
      if (no < box[0] || no > box[2] || nl < box[1] || nl > box[3]) break;
      const kk = fkey(no, nl); if (focc.has(kk) || own.has(kk)) break;
      pts.push([no, nl]); if (pts.length > lag) { const [x, y] = pts[pts.length - 1 - lag]; own.add(fkey(x, y)); }   // own cells, marked well behind the head
      prev = u; lon = no; lat = nl;
    }
    return pts;
  };
  const lines: FlowLine[] = [], dLon = dsep / KX_REF, dLat = dsep / KY, lvl = Math.round(z0 * 2);
  for (let j = Math.floor(box[1] / dLat); j <= Math.ceil(box[3] / dLat); j++) for (let i = Math.floor(box[0] / dLon); i <= Math.ceil(box[2] / dLon); i++) {
    const lon = (i + 0.2 + 0.6 * hash(i, j, lvl)) * dLon, lat = (j + 0.2 + 0.6 * hash(i, j, lvl + 1)) * dLat;
    const f = at(lon, lat); if (!ok(f) || near(lon, lat, 1)) continue;   // no line within ~one spacing
    const path: [number, number][] = [...trace(lon, lat, -1).reverse(), [lon, lat], ...trace(lon, lat, 1)];
    let len = 0; const segM: number[] = [], shoal: number[] = [];
    let cl = 0;
    for (let k = 1; k < path.length; k++) {
      const [x0, y0] = path[k - 1], [x1, y1] = path[k], la = (y0 + y1) / 2, q = at((x0 + x1) / 2, la);
      const d = Math.hypot((x1 - x0) * 111320 * Math.cos(la * D2R), (y1 - y0) * KY); segM.push(d); len += d;
      shoal.push(q ? shoalFactor(q.h, q.tp) : 1); cl += q ? q.clarity : 0;
    }
    if (len < 3 * dsep) continue;   // stubs read as noise
    for (const p of path) { occ.add(key(p[0], p[1])); focc.add(fkey(p[0], p[1])); }
    const s0 = at(path[0][0], path[0][1]) ?? f;
    lines.push({ path, segM, shoal, x0M: path[0][0] * KX_REF * s0.e + path[0][1] * KY * s0.n, alpha: 0.45 + 0.55 * clamp01(cl / Math.max(1, path.length - 1)), ft: f.hs * FT });
  }
  return lines;
}
export interface Pulse { path: [number, number][]; times: number[]; alpha: number; ft: number }
/**
 * Pulse copies for the lines at the current scale `mpp` (m/px): per-vertex arrival times at LINE_SPEED_PX · shoal factor,
 * offset by position along the travel direction so neighbouring pulses form fronts. Copy j is sliced to the vertices it
 * can ever show while the clock runs over [0, LINE_GAP_S) — about 1.4× the base vertices instead of copies × vertices.
 */
export function linePulses(lines: FlowLine[], mpp: number): Pulse[] {
  const out: Pulse[] = [];
  for (const l of lines) {
    const t: number[] = [l.x0M / (LINE_SPEED_PX * mpp)];
    for (let k = 0; k < l.segM.length; k++) t.push(t[k] + l.segM[k] / mpp / (LINE_SPEED_PX * l.shoal[k]));
    const j0 = Math.floor(t[0] / LINE_GAP_S) - 1, j1 = Math.ceil(t[t.length - 1] / LINE_GAP_S) + 1;
    for (let j = j0; j <= j1; j++) {
      const lo = j * LINE_GAP_S - LINE_PULSE_S, hi = (j + 1) * LINE_GAP_S;
      let a = t.findIndex((x) => x >= lo); if (a < 0) continue; a = Math.max(0, a - 1);
      let b = a; while (b < t.length - 1 && t[b] <= hi) b++;
      if (b - a < 1) continue;
      out.push({ path: l.path.slice(a, b + 1), times: t.slice(a, b + 1).map((x) => x - j * LINE_GAP_S), alpha: l.alpha, ft: l.ft });
    }
  }
  return out;
}
