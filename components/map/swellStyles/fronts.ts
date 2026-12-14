/**
 * Swell style "fronts" (see types.ts): what swell looks like from space. Short bowed crests lie across the travel
 * direction and march in. Each seed of the arrows' nested world lattice (arrowSeeds: zooming never moves a packet;
 * the next level's packets fade in between) carries a small wave group: NC crest slots roll forward through a fixed
 * envelope, born faint at its back, brightest near its front, then gone, as crests do in a real swell group. A packet's
 * total brightness never changes and every packet has its own phase, so nothing blinks and nothing marches in lockstep.
 * At rest (paused, reduced motion) every packet is a wedge of three evenly spaced crests, faint to bright toward travel.
 *   crest spacing and speed ~ period (both shorten in shallow water, like the real wavelength); crest length and weight
 *   ~ height; quiet where trains cross (seed alpha; the crossing train itself is not drawn: crossed crests read as a mesh).
 *   Land shelters the swell (shelter.ts): in the lee of an island or cape, in a harbour or a bay facing away, crests are
 *   shorter and fainter by the energy that still arrives, turn to where it arrives from (wrapping round the island's ends
 *   into its shadow), and are gone where almost nothing arrives. At the shore the surf zone takes over (surfZone.ts).
 * Drawn as three IconLayers of one small sprite atlas (navy shadow, pale glow, white core): per frame only positions,
 * sizes and alphas change, handed to deck as typed arrays (binary attributes: no per-crest accessor calls).
 */
import { IconLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import { ARROW_SPACING_PX, arrowSeedsIter, boxInside, padBox } from "../swellStyles";
import { shoalFactor } from "../swellFlow";
import { shelterAt, shelterVersion } from "../shelter";
import { surfLayers } from "../surfZone";
import type { Box, StyleFrame } from "./types";

export const label = "Swell fronts";

const D2R = Math.PI / 180, KY = 110540, FT = 3.28084;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const frac = (x: number) => x - Math.floor(x);
/** A stable 0–1 number per seed position: its phase, the same every time the seed is recomputed. */
const hash01 = (lon: number, lat: number) => ((((Math.round(lon * 1e4) * 73856093) ^ (Math.round(lat * 1e4) * 19349663)) >>> 0) % 10007) / 10007;

// ----------------------------------------------------------------------------------------------------- the sprites
const TEX_W = 128, TEX_H = 256, PAD = 40, CHORD = TEX_H - 2 * PAD, SAG = 0.12 * CHORD, CORE = 16, SHADOW_GROW = 10, SHADOW_BLUR = 4, GLOW_GROW = 26, GLOW_BLUR = 8;
const CREST_FRAC = CHORD / TEX_H;                  // crest length / icon height
const ANCHOR_X = TEX_W / 2;                        // the crest's middle (between chord and apex) sits on the position
/**
 * Three sprites of one crest travelling toward +x, all white masks coloured per instance: "core", an arc bowed forward
 * (convex toward travel, like a front from a distant storm) and tapered to fine ends; "shadow", the arc a little wider and
 * softened, drawn navy under it so a crest holds on bright green and yellow; "glow", wider and softer, drawn pale over dark
 * blue water where a shadow would be lost.
 */
function crestAtlas(): HTMLCanvasElement {
  const c = document.createElement("canvas"); c.width = 3 * TEX_W; c.height = TEX_H;
  const g = c.getContext("2d")!;
  const R = (CHORD * CHORD / 4 + SAG * SAG) / (2 * SAG), apex = ANCHOR_X + SAG / 2, cx = apex - R, th = Math.asin(CHORD / 2 / R);
  const shape = (x0: number, grow: number) => {   // the tapered stroke as one outline (one fill, no overlaps)
    const L: [number, number][] = [], Rt: [number, number][] = [];
    for (let i = 0; i <= 48; i++) {
      const s = i / 48, a = -th + 2 * th * s, w = (CORE * (0.2 + 0.8 * Math.pow(Math.sin(Math.PI * s), 0.6)) + grow) / 2;
      const x = x0 + cx + R * Math.cos(a), y = TEX_H / 2 + R * Math.sin(a), nx = Math.cos(a), ny = Math.sin(a);
      L.push([x + nx * w, y + ny * w]); Rt.push([x - nx * w, y - ny * w]);
    }
    g.beginPath(); g.moveTo(...L[0]);
    for (const p of L) g.lineTo(...p);
    for (let i = Rt.length - 1; i >= 0; i--) g.lineTo(...Rt[i]);
    g.closePath(); g.fillStyle = "#fff"; g.fill();
  };
  // shadow and glow: the shape widened, then softened (a box blur, three passes: the same in every browser)
  shape(0, SHADOW_GROW); shape(2 * TEX_W, GLOW_GROW);
  const img = g.getImageData(0, 0, 3 * TEX_W, TEX_H);
  softenAlpha(img, 0, SHADOW_BLUR); softenAlpha(img, 2 * TEX_W, GLOW_BLUR);
  g.putImageData(img, 0, 0);
  shape(TEX_W, 0);   // core: crisp
  // fade the outer ends so a crest dissolves rather than stops
  g.globalCompositeOperation = "destination-in";
  const fade = g.createLinearGradient(0, PAD - 12, 0, TEX_H - PAD + 12);
  fade.addColorStop(0, "rgba(0,0,0,0)"); fade.addColorStop(0.2, "rgba(0,0,0,1)"); fade.addColorStop(0.8, "rgba(0,0,0,1)"); fade.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = fade; g.fillRect(0, 0, 3 * TEX_W, TEX_H);
  return c;
}
/** Box-blur the alpha of one sprite (columns x0 … x0 + TEX_W of `img`) in place, three passes ≈ a gaussian; white. */
function softenAlpha(img: ImageData, x0: number, r: number) {
  const W = img.width, d = img.data, a = new Float32Array(TEX_W * TEX_H), t = new Float32Array(TEX_W * TEX_H);
  for (let y = 0; y < TEX_H; y++) for (let x = 0; x < TEX_W; x++) a[y * TEX_W + x] = d[4 * (y * W + x0 + x) + 3];
  const pass = (src: Float32Array, dst: Float32Array, dx: number, dy: number, n: number, m: number) => {
    for (let q = 0; q < m; q++) for (let p = 0; p < n; p++) {
      let s = 0, c = 0;
      for (let k = -r; k <= r; k++) { const pp = p + k; if (pp < 0 || pp >= n) continue; s += src[q * dy + pp * dx]; c++; }
      dst[q * dy + p * dx] = s / c;
    }
  };
  for (let it = 0; it < 3; it++) { pass(a, t, 1, TEX_W, TEX_W, TEX_H); pass(t, a, TEX_W, 1, TEX_H, TEX_W); }
  for (let y = 0; y < TEX_H; y++) for (let x = 0; x < TEX_W; x++) { const o = 4 * (y * W + x0 + x); d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = a[y * TEX_W + x]; }
}
const sprite = (x: number) => ({ x, y: 0, width: TEX_W, height: TEX_H, anchorX: ANCHOR_X, anchorY: TEX_H / 2, mask: true });
const MAPPING = { shadow: sprite(0), core: sprite(TEX_W), glow: sprite(2 * TEX_W) };
/** The atlas is built once per page, not per cache: the map's loop starts a fresh cache on every pause, forecast step or
 *  camera pick, and a rebuild there cost 10-50 ms (the blur) plus a new texture upload for each of the three layers. */
let atlas: HTMLCanvasElement | null = null;

// ----------------------------------------------------------------------------------------------------- the packets
const NC = 4;                                                                // crest slots per packet (~3 visible)
const gapPx = (tp: number) => 9 + 6 * clamp01((tp - 5) / 11);               // crest spacing: 9 px at 5 s … 15 px at 16 s
const cycleS = (tp: number) => 1.3 + 0.5 * clamp01((tp - 5) / 11);          // seconds between crests passing a point
const crestPx = (ft: number) => 26 + 18 * clamp01(ft / 10);                  // leading-crest length: 26 px flat … 44 px at 10 ft
/**
 * The envelope a crest rolls through, u = 0 (back of the packet) … 1 (front): it brightens slowly as it advances, peaks at
 * the front (PEAK) and then fades out over the last quarter. At rest the packet reads as a wedge of three crests, faint
 * to bright in the direction of travel. (Per packet the sum over the NC slots is normalised, so it never pulses.)
 */
const PEAK = 0.75;
/** below this share of the open-sea energy the water is calm: no crests (a harbour, the tight lee of an island) */
const K_CALM = 0.06;
const envelope = (u: number) => u <= PEAK ? Math.pow(u / PEAK, 1.1) : Math.cos(((u - PEAK) / (1 - PEAK)) * Math.PI / 2) ** 2;
const ENV_MEAN = (() => { let s = 0; for (let i = 0; i < 64; i++) for (let j = 0; j < NC; j++) s += envelope((j + i / 64) / NC); return s / 64; })();
interface Packet { lon: number; lat: number; e: number; n: number; angle: number; gap: number; len: number; cycle: number; phase: number; alpha: number; shadow: number; shadowExp: number; glow: number; extra: boolean;
  /** crowding neighbours of higher priority, flat pairs [packet index, distance m] */
  nb: number[] }
/** Two packets closer than this (screen px) read as one: the lower-priority one fades out between FAR and NEAR. */
const CROWD_NEAR_PX = 24, CROWD_FAR_PX = 36;
/**
 * The lattice level a seed belongs to (the coarsest level whose own seed it is), found by rebuilding the arrows' lattice
 * position (swellStyles.ts seedPos: same constants, same hash) level by level; null for a seed arrowSeeds slid upstream off a
 * dry footprint. It ranks crowded packets the same way at every zoom level: coarser seeds, which show over more levels, win.
 */
const REF_LAT = 43, KX_REF = 111320 * Math.cos(REF_LAT * D2R), MIN_LEVEL = 3;
const mppRef = (z: number) => (40075016.686 * Math.cos(REF_LAT * D2R)) / (512 * Math.pow(2, z));
const latticeHash = (i: number, j: number, k: number) => ((((i * 73856093) ^ (j * 19349663) ^ (k * 83492791)) >>> 0) % 10007) / 10007;
const even = (i: number) => ((i % 2) + 2) % 2 === 0;
function latticeLevel(lon: number, lat: number, maxLevel: number): number | null {
  for (let lv = MIN_LEVEL; lv <= maxLevel; lv++) {
    const m = ARROW_SPACING_PX * mppRef(lv), dLon = m / KX_REF, dLat = m / KY, i = Math.round(lon / dLon), j = Math.round(lat / dLat);
    if (lv > MIN_LEVEL && even(i) && even(j)) continue;   // a coarser level's seed, if any
    const x = (i + 0.4 * (latticeHash(i, j, 2 * lv + 1) - 0.5)) * dLon, y = (j + 0.4 * (latticeHash(i, j, 2 * lv + 2) - 0.5)) * dLat;
    if (Math.abs(x - lon) < 1e-9 && Math.abs(y - lat) < 1e-9) return lv;
  }
  return null;
}
/**
 * Packets for zoom `level` over `box`, one per lattice seed of the arrows (same water checks, same quiet at crossings).
 * The whole packet must lie over flowing water at the level's widest scale: if not it shrinks once, then is dropped.
 */
function* packets(frame: StyleFrame, level: number, box: Box): Generator<void, Packet[]> {
  const out: Packet[] = [];
  for (const s of arrowSeedsIter(frame.at, level, box)) {
    yield; if (!s) continue;   // a place to pause: the build is spread over frames (Build, below)
    // land shelter: the energy that reaches here (height ~ its square root) and the direction it arrives travelling in
    const sh = shelterAt(s.lon, s.lat, s.e, s.n, s.tp); if (sh.k < K_CALM) continue;
    const e = sh.e, n = sh.n, ft = s.ft * Math.sqrt(sh.k);
    const f = frame.at(s.lon, s.lat), sf = f && s.tp > 0 ? shoalFactor(f.h, s.tp) : 1, shoal = Number.isFinite(sf) ? sf : 1;   // tp 0 would be NaN
    const gap = gapPx(s.tp) * shoal, len = crestPx(ft);
    const mpp = frame.mppAt(s.lat) * Math.pow(2, frame.zoom - level), kx = 1 / (111320 * Math.cos(s.lat * D2R));
    const wet = (along: number, across: number) => !!frame.at(s.lon + (e * along + n * across) * mpp * kx, s.lat + ((n * along - e * across) * mpp) / KY);
    const fits = (k: number) => { const h = 0.4 * NC * gap * k, c = 0.45 * len * k; return wet(h, 0) && wet(-h, 0) && wet(0.6 * h, c) && wet(0.6 * h, -c); };
    // near shore a packet shrinks rather than vanish, so crests come in to where the surf zone (surfZone.ts) takes over
    const scale = fits(1) ? 1 : fits(0.7) ? 0.7 : fits(0.5) ? 0.5 : 0; if (!scale) continue;
    // bright water (green, yellow) gets a navy shadow to hold the white; dark blue a soft glow instead (a shadow is lost there)
    // (faint crests keep a faint shadow on mid tones, a tint rather than a grey smudge, but a full one on bright water)
    const [r, g, b] = frame.color((f ? f.hsTot : s.ft / FT) * FT), lum = 0.2126 * r + 0.7152 * g + 0.0722 * b, bright = smooth((lum - 80) / 100);
    out.push({ lon: s.lon, lat: s.lat, e, n, angle: Math.atan2(n, e) / D2R, gap: gap * scale, len: len * scale, cycle: cycleS(s.tp),
      // as quiet as the arrows where trains cross (seed alpha 0.55-1: agreement and clarity), fading out into shelter
      phase: hash01(s.lon, s.lat), alpha: s.alpha * (0.75 + 0.25 * smooth(ft / 5)) * smooth((sh.k - K_CALM) / (0.5 - K_CALM)), shadow: 0.15 + 0.65 * bright, shadowExp: 1.6 - 0.5 * bright, glow: 0.4 * (1 - smooth((lum - 60) / 90)), extra: s.extra, nb: [] });
  }
  // Crowding: the nested lattice can put two packets closer than a packet is wide (a coarse-level seed is jittered by a share
  // of ITS cell, far more than the fine spacing), and two packets that close read as one six-crest group or a mesh. Packets
  // go in priority order (coarser lattice seed first, then the phase hash: the same at every zoom level and after every pan,
  // so an existing packet never gives way to a new one); each keeps its higher-priority neighbours within CROWD_FAR_PX at the
  // level's widest scale, and per frame fades out while they show, by screen distance: continuous in zoom, nothing pops.
  const tier = new Map<Packet, number>();
  for (const p of out) tier.set(p, latticeLevel(p.lon, p.lat, level + 1) ?? (p.extra ? level + 1 : level));
  out.sort((p, q) => tier.get(p)! - tier.get(q)! || q.phase - p.phase || p.lon - q.lon || p.lat - q.lat);
  const toLevel = Math.pow(2, frame.zoom - level), R = 1.2 * CROWD_FAR_PX * frame.mppAt(box[1]) * toLevel, kx0 = 111320 * Math.cos(((box[1] + box[3]) / 2) * D2R);
  const grid = new Map<string, number[]>();
  out.forEach((p, i) => {
    const gx = Math.floor((p.lon * kx0) / R), gy = Math.floor((p.lat * KY) / R);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
      const o = out[q], la = (p.lat + o.lat) / 2, d = Math.hypot((p.lon - o.lon) * 111320 * Math.cos(la * D2R), (p.lat - o.lat) * KY);
      if (d < CROWD_FAR_PX * frame.mppAt(la) * toLevel) p.nb.push(q, d);
    }
    const key = `${gx},${gy}`, cell = grid.get(key); if (cell) cell.push(i); else grid.set(key, [i]);
  });
  return out;
}

// ------------------------------------------------------------------------------------------------------- per frame
/** per crest: position (lon, lat), size px, angle °, and an RGBA colour per sprite layer (the RGB fixed, the alpha per crest) */
interface Buffers { pos: Float32Array; size: Float32Array; angle: Float32Array; core: Uint8Array; shadow: Uint8Array; glow: Uint8Array }
const SHADOW_RGB = [6, 16, 30], GLOW_RGB = [205, 238, 255], CORE_RGB = [255, 255, 255];
const rgbaBuffer = (n: number, rgb: number[]) => { const b = new Uint8Array(4 * n); for (let i = 0; i < n; i++) b.set(rgb, 4 * i); return b; };
/**
 * A set of packets being built. A full build is 30-130 ms on a laptop (thousands of seeds, each sampled along its glyph and
 * ray-cast for shelter) and several times that on a phone: done in one go it froze the map at every zoom level crossed and
 * every long pan. So it runs in slices of a few ms between frames while the set on show stays up, and is swapped in when
 * done. The swap is as seamless as the level hand-over it replaces: the old set keeps its own level's fade until then.
 */
interface Build { level: number; box: Box; shelter: number; gen: Generator<void, Packet[]>; done?: Packet[]; dropped?: boolean }
const SLICE_MS = 4;
/** run after the browser has had a turn (a frame, input); not setTimeout, which waits 4 ms between nested calls */
const later = (() => {
  if (typeof MessageChannel === "undefined") return (fn: () => void) => { setTimeout(fn, 0); };
  const ch = new MessageChannel(), q: Array<() => void> = [];
  ch.port1.onmessage = () => q.shift()?.();
  return (fn: () => void) => { q.push(fn); ch.port2.postMessage(0); };
})();
function pump(b: Build) {
  if (b.dropped || b.done) return;
  const end = performance.now() + SLICE_MS;
  for (let n = 1; ; n++) {
    const r = b.gen.next(); if (r.done) { b.done = r.value; return; }
    if ((n & 7) === 0 && performance.now() >= end) break;
  }
  later(() => pump(b));
}
const finish = (b: Build) => { while (!b.done) { const r = b.gen.next(); if (r.done) b.done = r.value; } return b.done; };
let running: Build | null = null;
/** how close (share of the view) the view may come to the edge of the built box before the next box is started */
const AHEAD = 0.15;
interface Cache { level?: number; box?: Box | null; packets?: Packet[]; build?: Build; buf?: Buffers; vis?: Float32Array; shelter?: number; surf?: Record<string, unknown> }
export function layers(frame: StyleFrame, cache: Record<string, unknown>): Layer[] {
  if (typeof document === "undefined") return [];
  const c = cache as Cache, { view, zoom } = frame;
  const tex = (atlas ??= crestAtlas());
  const L = Math.floor(zoom), sv = shelterVersion();
  // the set on show is good while the view is inside its box at its level; a new one is started a little before it runs out
  const good = !!c.packets && c.level === L && c.shelter === sv && !!c.box && boxInside(view, c.box);
  if (c.build && (c.build.level !== L || c.build.shelter !== sv || !boxInside(view, c.build.box))) { c.build.dropped = true; c.build = undefined; }
  if (!c.build && !(good && boxInside(padBox(view, AHEAD), c.box!))) {
    const box = padBox(view);
    const b: Build = c.build = { level: L, box, shelter: sv, gen: packets(frame, L, box) };
    if (running) running.dropped = true;   // one at a time: a build left behind with a replaced cache (new forecast hour) stops
    running = b; later(() => pump(b));
  }
  // a still frame is drawn once (paused, reduced motion): nothing would come back for a set built later
  // and with no set at all (first frame, new forecast hour) there is nothing to hold up meanwhile: build it now, as before
  if (c.build && (!c.packets || (frame.still && !good))) finish(c.build);
  if (c.build?.done) { c.packets = c.build.done; c.level = c.build.level; c.box = c.build.box; c.shelter = c.build.shelter; c.build = undefined; }
  const ps = (c.packets ??= []), cap = ps.length * NC;
  if (!c.buf || c.buf.size.length < cap) c.buf = { pos: new Float32Array(2 * cap), size: new Float32Array(cap), angle: new Float32Array(cap), core: rgbaBuffer(cap, CORE_RGB), shadow: rgbaBuffer(cap, SHADOW_RGB), glow: rgbaBuffer(cap, GLOW_RGB) };
  const B = c.buf;
  if (!c.vis || c.vis.length < ps.length) c.vis = new Float32Array(ps.length);
  const vis = c.vis;
  // a short hand-over just before the next level (as the arrows): its packets fade in between these
  // (by the level of the set on show: for the few frames a new level's set is still building, the old one holds its fade)
  const fadeIn = smooth((zoom - (c.level ?? L) - 0.6) / 0.35);
  const mx = (view[2] - view[0]) * 0.06, my = (view[3] - view[1]) * 0.06;
  let k = 0;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i], m = frame.mppAt(p.lat);
    // how much this packet shows: its level fade, less what its crowding neighbours (already done: priority order) take
    let v = p.extra ? fadeIn : 1;
    for (let q = 0; q < p.nb.length; q += 2) v *= 1 - vis[p.nb[q]] * (1 - smooth((p.nb[q + 1] / m - CROWD_NEAR_PX) / (CROWD_FAR_PX - CROWD_NEAR_PX)));
    vis[i] = v;
    const a0 = p.alpha * v; if (a0 < 0.02) continue;
    if (p.lon < view[0] - mx || p.lon > view[2] + mx || p.lat < view[1] - my || p.lat > view[3] + my) continue;
    const kx = 1 / (111320 * Math.cos(p.lat * D2R)), W = NC * p.gap;
    // still (paused, reduced motion): every packet at rest, three crests evenly spaced
    const f = frame.still ? 0 : frac(p.phase + frame.t / p.cycle);
    let sum = 0; for (let j = 0; j < NC; j++) sum += envelope((j + f) / NC);
    const norm = ENV_MEAN / Math.max(sum, 1e-3);
    for (let j = 0; j < NC; j++) {
      const u = (j + f) / NC, a = Math.min(1, a0 * envelope(u) * norm); if (a < 0.01) continue;
      const along = (u - 0.5) * W * m;
      B.pos[2 * k] = p.lon + p.e * along * kx; B.pos[2 * k + 1] = p.lat + (p.n * along) / KY;
      B.size[k] = (p.len * (0.66 + 0.34 * u)) / CREST_FRAC;   // crests lengthen as they advance: the packet opens toward travel
      B.angle[k] = p.angle; B.core[4 * k + 3] = Math.round(255 * a); B.glow[4 * k + 3] = Math.round(255 * a * p.glow);
      B.shadow[4 * k + 3] = Math.round(255 * Math.pow(a, p.shadowExp) * p.shadow); k++;
    }
  }
  // binary attributes: fresh views of the reused arrays each frame (deck skips an external buffer it has already seen)
  const pos = B.pos.subarray(0, 2 * k), size = B.size.subarray(0, k), angle = B.angle.subarray(0, k);
  const crests = (id: string, icon: keyof typeof MAPPING, rgba: Uint8Array) => new IconLayer<null>({
    id, ...frame.clip, iconAtlas: tex as unknown as string /* a canvas: deck's image prop takes any texture source */, iconMapping: MAPPING, getIcon: () => icon,
    data: { length: k, attributes: { getPosition: { value: pos, size: 2 }, getSize: { value: size, size: 1 }, getAngle: { value: angle, size: 1 }, getColor: { value: rgba.subarray(0, 4 * k), size: 4, normalized: true } } } as never,
    sizeUnits: "pixels", billboard: false, alphaCutoff: 0, pickable: false,
  });
  // the surf zone takes over at the shore: waves breaking along it (surfZone.ts)
  return [...surfLayers(frame, (c.surf ??= {})), crests("swell-x-fronts-shadow", "shadow", B.shadow), crests("swell-x-fronts-glow", "glow", B.glow), crests("swell-x-fronts", "core", B.core)];
}
