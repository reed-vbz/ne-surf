/**
 * The surf zone: waves breaking along the shore, drawn where the swell crests (swellStyles/fronts.ts) stop.
 *
 * The drawn coastline (the land mask's outline, NJ to Nova Scotia) is cut into ~CHUNK_M stretches, each knowing which side
 * is the sea. Per stretch, the breaking height comes from the swell just offshore (the flow field: height, period, travel
 * direction), cut by land shelter (shelter.ts: harbours, the lee of islands and capes stay flat) and by how squarely the
 * waves meet that shore. Three lines per stretch roll in across a screen-sized surf zone: a faint swell line, brightening
 * and thickening where it breaks, then whitewater running up the beach, where a foam line flares as each wave lands.
 * Timing follows the swell's travel (a crest reaches the stretch further up-swell first): waves hit headlands first and
 * peel along beaches they meet at an angle; a beach square to the swell breaks all at once.
 * Illustrative, not a surf model: the width of the surf zone is exaggerated to stay visible at every zoom.
 */
import { PathLayer } from "@deck.gl/layers";
import { PathStyleExtension } from "@deck.gl/extensions";
import type { Layer, LayerExtension } from "@deck.gl/core";
import type { FeatureCollection } from "geojson";
import { landAt, shelterAt, shelterVersion } from "./shelter";
import type { StyleFrame } from "./swellStyles/types";

const BBOX = [-76.5, 38.8, -64.5, 46.2] as const;   // the band the swell (and shelter) covers
const CHUNK_M = 600;
const D2R = Math.PI / 180, KY = 110.54;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const frac = (x: number) => x - Math.floor(x);

interface Chunk { path: Float32Array; w: number; s: number; e: number; n: number; lon: number; lat: number; nx: number; ny: number }
/** the coast, cut into stretches; the sea is to the right of each path (deck's positive path offset) */
let chunks: Chunk[] = [];
let coastVersion = 0;

/** Cut the land outline into stretches, once (called with the mid-detail land mask). */
export function setSurfCoast(fc: FeatureCollection) {
  if (chunks.length) return;
  const out: Chunk[] = [];
  for (const f of fc.features) {
    const g = f.geometry; if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) {
      const ring = poly[0] as number[][]; if (!ring || ring.length < 3) continue;
      // land polygons: walk each outline with the land on the left, so the sea is on the right
      let area = 0; for (let i = 0; i < ring.length - 1; i++) area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
      const r = area < 0 ? [...ring].reverse() : ring;   // (the grid-traced coast is smoothed in the data: workers/smooth_coastal_land.py)
      let cur: number[][] = [], len = 0, sx = 0, sy = 0;
      const flush = () => {
        if (cur.length >= 2 && len > 150) {
          const m = Math.hypot(sx, sy) || 1, mid = cur[Math.floor(cur.length / 2)];
          let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
          for (const [x, y] of cur) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
          if (e > BBOX[0] && w < BBOX[2] && n > BBOX[1] && s < BBOX[3]) out.push({ path: Float32Array.from(cur.flat()), w, s, e, n, lon: mid[0], lat: mid[1], nx: sx / m, ny: sy / m });
        }
        cur = cur.length ? [cur[cur.length - 1]] : []; len = 0; sx = 0; sy = 0;
      };
      for (let i = 0; i < r.length; i++) {
        const p = r[i]; if (cur.length) {
          const q = cur[cur.length - 1], kx = 111.32 * Math.cos(q[1] * D2R), dx = (p[0] - q[0]) * kx, dy = (p[1] - q[1]) * KY;
          len += Math.hypot(dx, dy) * 1000; sx += dy; sy += -dx;   // right-hand normal of the step, weighted by its length
        }
        cur.push(p as number[]);
        if (len >= CHUNK_M) flush();
      }
      flush();
    }
  }
  chunks = out; coastVersion++;
}

/** what breaks on a stretch: height (m) at the break, the swell period, and its travel direction there */
interface Surf { hb: number; tp: number; e: number; n: number; s: number }
/**
 * The swell arriving at a stretch: sampled just offshore (the first of 0.6 / 1.2 / 2.5 km out that is open water with
 * flow), cut by land shelter and by how squarely it meets the shore (travel against the seaward normal = head-on; along
 * the shore still sends some in: refraction turns it). null = nothing breaks (sheltered water, a river bank, no swell).
 */
function surfAt(c: Chunk, at: StyleFrame["at"]): Surf | null {
  const kx = 111.32 * Math.cos(c.lat * D2R);
  for (const km of [0.6, 1.2, 2.5]) {
    const lon = c.lon + (c.nx * km) / kx, lat = c.lat + (c.ny * km) / KY;
    if (landAt(lon, lat)) continue;
    const f = at(lon, lat); if (!f || !(f.hs > 0) || !(f.tp > 0)) continue;
    const sh = shelterAt(lon, lat, f.e, f.n, f.tp); if (sh.k < 0.04) return null;
    const head = -(sh.e * c.nx + sh.n * c.ny), dir = Math.pow(clamp01((head + 0.25) / 1.25), 0.7);
    const hb = 1.15 * f.hs * Math.sqrt(sh.k) * dir;                 // a little shoaling growth before it breaks
    if (hb < 0.12) return null;
    return { hb, tp: f.tp, e: sh.e, n: sh.n, s: c.lon * kx * sh.e + c.lat * KY * sh.n };   // s: km along the travel (the timing)
  }
  return null;
}

const WAVES = 3;               // lines in flight per stretch (then WAVES = the foam line on the beach, WAVES + 1 = the whitewater wash)
const LAMBDA_KM = 1.5;         // display "wavelength" for the timing along the coast
const pathStyle = new PathStyleExtension({ offset: true });
interface Item { c: number; w: number }   // stretch, line (see WAVES)
type Info = { index: number; target: number[] };
interface Cache { box?: [number, number, number, number]; at?: unknown; sv?: number; cv?: number; items?: Item[]; surf?: Map<number, Surf | null>; off?: Float32Array; wid?: Float32Array; col?: Uint8Array; tick?: number }

/** The surf zone for this frame (from zoom ~9; nothing further out, where it would be a smear along the coast). */
export function surfLayers(frame: StyleFrame, cacheIn: Record<string, unknown>): Layer[] {
  const { zoom, view, at } = frame, fade = smooth((zoom - 8.8) / 1.0);
  if (zoom < 8.2 || !chunks.length) return [];
  const c = cacheIn as Cache;
  if (c.at !== at || c.sv !== shelterVersion() || c.cv !== coastVersion) { c.at = at; c.sv = shelterVersion(); c.cv = coastVersion; c.surf = new Map(); c.box = undefined; }
  if (fade <= 0) {
    // zooming in toward the zone: work out the surf of the stretches in view a little each frame (2 ms), so the frame the
    // zone first shows in does not have to do them all at once (that was a 0.1 s hitch at zoom 8.8)
    const end = performance.now() + 2;
    for (let i = 0; i < chunks.length; i++) {
      const k = chunks[i]; if (k.e < view[0] || k.w > view[2] || k.n < view[1] || k.s > view[3] || c.surf!.has(i)) continue;
      c.surf!.set(i, surfAt(k, at)); if (performance.now() >= end) break;
    }
    return [];
  }
  const inside = (b: number[]) => view[0] >= b[0] && view[1] >= b[1] && view[2] <= b[2] && view[3] <= b[3];
  if (!c.box || !inside(c.box)) {
    // a margin of 15 % each side: every frame redraws every stretch in the box, and a rebuild is cheap (the surf per stretch is kept)
    const dx = (view[2] - view[0]) * 0.15, dy = (view[3] - view[1]) * 0.15, b: [number, number, number, number] = [view[0] - dx, view[1] - dy, view[2] + dx, view[3] + dy];
    const items: Item[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const k = chunks[i]; if (k.e < b[0] || k.w > b[2] || k.n < b[1] || k.s > b[3]) continue;
      let sf = c.surf!.get(i); if (sf === undefined) { sf = surfAt(k, at); c.surf!.set(i, sf); }
      if (sf) { items.push({ c: i, w: WAVES + 1 }); for (let w = 0; w <= WAVES; w++) items.push({ c: i, w }); }   // the wash under the lines
    }
    c.box = b; c.items = items;
    c.off = new Float32Array(items.length); c.wid = new Float32Array(items.length); c.col = new Uint8Array(4 * items.length);
  }
  const items = c.items!, off = c.off!, wid = c.wid!, col = c.col!, t = frame.still ? 0 : frame.t;
  const mpp = frame.mppAt((view[1] + view[3]) / 2);
  for (let i = 0; i < items.length; i++) {
    const it = items[i], sf = c.surf!.get(it.c)!, hbN = smooth(sf.hb / 2.5);
    const I = fade * (0.4 + 0.6 * smooth(sf.hb / 1.5));                              // bigger surf, brighter water
    const D = Math.max(16, Math.min(44, (70 + 110 * sf.hb) / mpp));                 // surf-zone width, px (exaggerated, never lost)
    const T = 3.0 * Math.max(0.75, Math.min(1.5, sf.tp / 9)), base = t / T - sf.s / LAMBDA_KM;
    let a: number, width: number, d: number;
    if (it.w < WAVES) {
      const u = frac(base + it.w / WAVES);                                           // 0 = outer edge of the surf zone, 1 = on the beach
      d = D * Math.pow(1 - u, 0.9);
      if (u < 0.5) { a = 0.55 * smooth(u / 0.2); width = 1.3 + 0.9 * u; }             // an unbroken swell line coming in
      else if (u < 0.62) { const b = (u - 0.5) / 0.12; a = 0.55 + 0.45 * smooth(b); width = 1.75 + (1.2 + 1.6 * hbN) * smooth(b); }   // breaking
      else { const r = (u - 0.62) / 0.38; a = 1 - smooth(r); width = 2.8 + 1.6 * hbN + 1.2 * r; }   // whitewater running up the beach
    } else if (it.w === WAVES + 1) {
      // the whitewater wash: a pale band from where the waves break to the beach, a little brighter as each wave breaks
      let pulse = 0; for (let w = 0; w < WAVES; w++) pulse = Math.max(pulse, smooth(1 - Math.abs(frac(base + w / WAVES) - 0.7) / 0.25));
      width = 0.5 * D; d = 0.3 * D; a = 0.13 + 0.1 * pulse;
    } else {
      // the foam line on the beach: always a little white, flaring as each wave lands
      let pulse = 0; for (let w = 0; w < WAVES; w++) pulse = Math.max(pulse, smooth(1 - Math.abs(frac(base + w / WAVES) - 0.96) / 0.14));
      a = 0.3 + 0.45 * pulse; width = 1.6 + 2.2 * hbN; d = 0.6 * width;
    }
    off[i] = d / width; wid[i] = width;   // the offset is in line widths, to the right of the path: the sea side
    col[4 * i] = 240; col[4 * i + 1] = 250; col[4 * i + 2] = 255; col[4 * i + 3] = Math.round(255 * clamp01(a * I));
  }
  c.tick = (c.tick ?? 0) + 1;
  const clipExt = (frame.clip.extensions as LayerExtension[] | undefined) ?? [];
  return [new PathLayer<Item>({
    id: "swell-x-surf", ...frame.clip, extensions: [...clipExt, pathStyle], data: items, positionFormat: "XY",
    getPath: (d: Item) => chunks[d.c].path, getOffset: (_: Item, { index }: Info) => off[index], getWidth: (_: Item, { index }: Info) => wid[index],
    getColor: (_: Item, { index, target }: Info) => { target[0] = col[4 * index]; target[1] = col[4 * index + 1]; target[2] = col[4 * index + 2]; target[3] = col[4 * index + 3]; return target; },
    widthUnits: "pixels", capRounded: true, jointRounded: true, pickable: false,
    updateTriggers: { getOffset: c.tick, getWidth: c.tick, getColor: c.tick },
  } as never)];
}
