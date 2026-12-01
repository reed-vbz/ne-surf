/**
 * Pure helpers for the land elevation tiles (components/map/StylizedTerrainLayer.ts and its worker).
 *
 * 1. repairElevation: the public Terrarium tiles hold a few blocks of sentinel pixels (R,G,B = 255,255,0 → +32767 m and
 *    0,0,0 → −32768 m; e.g. zooms 11-14 by Pawtuckaway Lake, NH). Lifted in the 3D view one such block stood up as a
 *    50 km column through the map. They are filled from the measured ground around them.
 * 2. coarsenSmallTiles: in the tilted view deck asks for every tile at the finest zoom, although the far ones are drawn
 *    much smaller than their texels (439 zoom-15 tiles for one desktop view, ~18 s to load, coarse stand-ins meanwhile).
 *    Tiles drawn narrower than `minWidth` are swapped for their parent, so detail stays ~1 texel per screen pixel
 *    everywhere and the view needs a third of the tiles.
 */

/** Terrarium metres from bytes. */
const metres = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768;
/** Real ground and seabed lie within these; the sentinels sit at ±32767. */
export const ELEV_MIN = -12000, ELEV_MAX = 9000;
/** In a damaged inland tile (median ground above VOID_INLAND m), heights at or below VOID_ZERO m are holes; FRINGE = pixels of ramp around a hole. */
const VOID_INLAND = 40, VOID_ZERO = 12, FRINGE = 3;

/**
 * Fill sentinel / impossible elevations in a Terrarium RGBA image in place, from the valid pixels around them (each pass
 * gives every bad pixel that touches valid ground the mean of those neighbours, so a block fills inward smoothly).
 * A tile with no valid pixel at all becomes sea level. Returns how many pixels were repaired.
 */
export function repairElevation(px: Uint8ClampedArray | Uint8Array, w: number, h: number): number {
  const n = w * h;
  let found: Uint8Array | null = null;
  for (let i = 0; i < n; i++) {
    const e = metres(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    if (e > ELEV_MAX || e < ELEV_MIN) (found ??= new Uint8Array(n))[i] = 1;
  }
  if (!found) return 0;
  let bad: Uint8Array = found;
  // A tile with sentinels is a damaged tile, and the same damage leaves blocks of 0 m (the black squares beside the
  // column). Inland (the tile's typical ground well above the sea) those are holes too; on a coastal tile 0 m is the sea.
  const sample: number[] = [];
  for (let i = 0; i < n; i += 7) if (!bad[i]) sample.push(metres(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]));
  sample.sort((a, b) => a - b);
  if (sample.length && sample[sample.length >> 1] > VOID_INLAND) for (let i = 0; i < n; i++) if (!bad[i] && metres(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]) <= VOID_ZERO) bad[i] = 1;
  // the source resampled across each hole, leaving a ramp 2-3 pixels wide around it: take that fringe too
  for (let pass = 0; pass < FRINGE; pass++) {
    const grown: Uint8Array = bad.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (bad[y * w + x]) continue;
      for (let dy = -1; dy <= 1 && !grown[y * w + x]; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h && bad[yy * w + xx]) { grown[y * w + x] = 1; break; }
      }
    }
    bad = grown;
  }
  let count = 0;
  for (let i = 0; i < n; i++) count += bad[i];
  const elev = new Float32Array(n);
  for (let i = 0; i < n; i++) if (!bad[i]) elev[i] = metres(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
  let left = count;
  while (left > 0) {
    const fills: number[] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!bad[i]) continue;
      let sum = 0, k = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if ((!dx && !dy) || xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx; if (!bad[j]) { sum += elev[j]; k++; }
      }
      if (k) fills.push(i, sum / k);
    }
    if (!fills.length) { for (let i = 0; i < n; i++) if (bad[i]) { elev[i] = 0; bad[i] = 0; write(px, i, 0); } break; }   // nothing valid anywhere
    for (let f = 0; f < fills.length; f += 2) { const i = fills[f]; elev[i] = fills[f + 1]; bad[i] = 0; write(px, i, fills[f + 1]); }
    left -= fills.length / 2;
  }
  return count;
}
function write(px: Uint8ClampedArray | Uint8Array, i: number, e: number) {
  const v = Math.round((e + 32768) * 256), o = i * 4;
  px[o] = (v >> 16) & 255; px[o + 1] = (v >> 8) & 255; px[o + 2] = v & 255; px[o + 3] = 255;
}

export interface TileIndex { x: number; y: number; z: number }
const key = (t: TileIndex) => `${t.z}/${t.x}/${t.y}`;

/**
 * Swap groups of sibling tiles that are all drawn narrower than `minWidth` (screen pixels, from `widthOf`) for their
 * parent, up to `levels` times. The result never overlaps: a parent is used only when every selected tile under it is one
 * of the small siblings being replaced. `widthOf` may return Infinity for a tile it cannot measure (kept as is).
 */
export function coarsenSmallTiles<T extends TileIndex>(tiles: T[], widthOf: (t: TileIndex) => number, minWidth: number, minZoom = 0, levels = 2): TileIndex[] {
  let cur: TileIndex[] = tiles;
  for (let pass = 0; pass < levels; pass++) {
    const groups = new Map<string, { parent: TileIndex; kids: TileIndex[]; small: boolean }>();
    for (const t of cur) {
      if (t.z <= minZoom) continue;
      const parent = { x: t.x >> 1, y: t.y >> 1, z: t.z - 1 }, k = key(parent);
      let g = groups.get(k); if (!g) groups.set(k, (g = { parent, kids: [], small: true }));
      g.kids.push(t); if (!(widthOf(t) < minWidth)) g.small = false;
    }
    // a tile two or more levels under a candidate parent (deck mixes zooms by distance) rules that parent out
    for (const t of cur) for (let z = t.z - 2, x = t.x >> 2, y = t.y >> 2; z >= 0; z--, x >>= 1, y >>= 1) { const g = groups.get(`${z}/${x}/${y}`); if (g) g.small = false; }
    const out: TileIndex[] = [], done = new Set<string>();
    let changed = false;
    for (const t of cur) {
      const g = t.z > minZoom ? groups.get(`${t.z - 1}/${t.x >> 1}/${t.y >> 1}`) : undefined;
      if (!g || !g.small) { out.push(t); continue; }
      const k = key(g.parent); if (!done.has(k)) { done.add(k); out.push(g.parent); changed = true; }
    }
    cur = out;
    if (!changed) break;
  }
  return cur;
}

/**
 * Load order for a view full of fine tiles: where a group of sibling tiles has not all arrived, ask for their parent
 * first. It is one request instead of four and looks close to the finished picture, so the view is whole after a quarter
 * of the downloads. The children are held back until every such parent is in (they would only compete for the same
 * connections, and the blurry far ancestor stays on screen until the last parent lands); then each parent hands over to
 * its children, which refine it in place. Same no-overlap rule as coarsenSmallTiles.
 */
export function parentsFirst<T extends TileIndex>(tiles: T[], isReady: (t: TileIndex) => boolean, minZoom = 0): TileIndex[] {
  const parent = (t: TileIndex) => ({ x: t.x >> 1, y: t.y >> 1, z: t.z - 1 });
  const have = new Set(tiles.map(key));
  const pass = (hold: boolean) => coarsenSmallTiles(tiles, (t) => (!isReady(t) && (hold || !isReady(parent(t))) ? 0 : Infinity), 1, minZoom, 1);
  const out = pass(false);
  return out.some((t) => !have.has(key(t)) && !isReady(t)) ? pass(true) : out;
}

/** Swap every tile finer than `finest` for its ancestor at `finest` (no overlaps: same rule as coarsenSmallTiles). */
export function capZoom<T extends TileIndex>(tiles: T[], finest: number, minZoom = 0): TileIndex[] {
  return coarsenSmallTiles(tiles, (t) => (t.z > finest ? 0 : Infinity), 1, minZoom, 1);
}
