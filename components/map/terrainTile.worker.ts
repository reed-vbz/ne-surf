/// <reference lib="webworker" />
/**
 * One land tile's data, off the main thread: the Terrarium elevation image, plus an exact inland-water mask rasterised
 * from OpenStreetMap (OpenFreeMap vector tiles, OpenMapTiles schema) onto the SAME Web-Mercator tile, and the lake
 * names inside it. The land shader paints water where the mask is set, so lakes and rivers sit pixel-exact on the relief
 * in both the flat and the tilted 3D view.
 *
 * Water kept: `water` polygons of class lake / river / pond (not the sea — the map draws that — nor swimming pools or
 * intermittent ponds), and `waterway` centre lines of class river / canal as a thin symbol (a line has no mapped width;
 * rivers wide enough to have one are already polygons). OpenMapTiles uses Natural Earth below zoom 6, so tiles under 6 are
 * composed from zoom-6 children; above 14 the zoom-14 parent is magnified.
 */
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { repairElevation } from "@/lib/terrainTiles";

/** One land tile (z, x, y) drawn from its `split`×`split` Terrarium children at zoom z + log2(split), row by row; a child
 *  whose url is null is open sea (filled at 0 m, never fetched). `size` is the water mask's resolution per child. */
export interface TerrainRequest { id: number; z: number; x: number; y: number; split: number; children: Array<{ z: number; x: number; y: number; url: string | null }>; size: number }
export interface LakeLabel { name: string; lon: number; lat: number; elev: number; z: number }
export interface TerrainResponse {
  id: number; elev: ImageBitmap | null; water: Uint8Array | null; size: number; labels: LakeLabel[];
  /** measured lake depth aligned to this tile, raw RGBA (dm = R*256+G, B = source; A = 255 continuous grid,
   *  100 + band interval in feet for stepped contour/point surveys, 0 not surveyed), or null */
  depth: Uint8Array | null; depthSize: number;
  /** where this land tile sits inside the depth tile (a zoom-12 ancestor above z12): uvDepth = uv * s + (ox, oy) */
  depthXform: [number, number, number]; error?: string;
}

const OFM_INDEX = "https://tiles.openfreemap.org/planet";
const WATER_CLASSES = new Set(["lake", "river", "pond"]);
const LINE_CLASSES = new Set(["river", "canal"]);
let template: Promise<string> | null = null;
const ofmTemplate = () => (template ??= fetch(OFM_INDEX).then((r) => r.json()).then((j: { tiles: string[] }) => j.tiles[0]).catch((e) => { template = null; throw e; }));
const aborts = new Map<number, AbortController>();
// Measured lake depth tiles (workers/nesurf/lake_depth, surveys only) exist for zooms 6-12 where a survey covers a lake.
type DepthIndex = { zooms: [number, number]; tiles: Set<string>; stepFt: Map<number, number> };
let depthIndex: Promise<DepthIndex | null> | null = null;
const lakeDepthIndex = () => (depthIndex ??= fetch(`${self.location.origin}/data/lake-depth/index.json`, { cache: "no-cache" })
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => (j ? { zooms: j.zooms, tiles: new Set<string>(j.tiles), stepFt: new Map<number, number>(j.sources.filter((s: { stepped_interval_m: number | null }) => s.stepped_interval_m).map((s: { i: number; stepped_interval_m: number }) => [s.i, Math.round(s.stepped_interval_m / 0.3048)])) } : null)).catch(() => null));
/** The depth tile for this land tile: its own, or its zoom-12 ancestor whole (the shader maps into it, so smoothing runs on
 *  the survey's own texels instead of a magnified staircase). */
async function lakeDepth(z: number, x: number, y: number, signal: AbortSignal): Promise<{ px: Uint8Array; size: number; xform: [number, number, number] } | null> {
  const idx = await lakeDepthIndex(); if (!idx || z < idx.zooms[0]) return null;
  const zt = Math.min(z, idx.zooms[1]), k = 2 ** (z - zt), px = Math.floor(x / k), py = Math.floor(y / k);
  if (!idx.tiles.has(`${zt}/${px}/${py}`)) return null;
  const r = await fetch(`${self.location.origin}/data/lake-depth/${zt}/${px}/${py}.png`, { signal }); if (!r.ok) return null;
  const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  // measured pixels are opaque, so the canvas keeps their bytes exactly; unsurveyed ones are fully transparent
  const W = bmp.width, c = new OffscreenCanvas(W, W), ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0); bmp.close();
  const out = new Uint8Array(ctx.getImageData(0, 0, W, W).data.buffer);
  // tag stepped sources (contour/point surveys drawn as bands) with their band interval, so the shader keeps exact bands
  for (let i = 0; i < out.length; i += 4) if (out[i + 3]) { const ft = idx.stepFt.get(out[i + 2]); out[i + 3] = ft ? 100 + Math.min(150, ft) : 255; }
  return { px: out, size: W, xform: [(x - px * k) / k, (y - py * k) / k, 1 / k] };
}

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

async function vectorTile(z: number, x: number, y: number, signal: AbortSignal): Promise<VectorTile | null> {
  const url = (await ofmTemplate()).replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  const r = await fetch(url, { signal });   // no custom headers: the server refuses CORS preflights
  if (r.status === 404) return null;
  if (!r.ok) throw Error(`water tile ${z}/${x}/${y}: ${r.status}`);
  return new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer())));
}

/** Draw one vector tile into the square [ox, ox+cell) × [oy, oy+cell) of the canvas; return its lake labels. */
function drawTile(ctx: OffscreenCanvasRenderingContext2D, vt: VectorTile, ox: number, oy: number, cell: number, tz: number, tx: number, ty: number, lineW: number) {
  const labels: Array<{ name: string; px: number; py: number; lon: number; lat: number }> = [];
  const water = vt.layers.water;
  if (water) {
    const k = cell / water.extent;
    ctx.beginPath();
    for (let i = 0; i < water.length; i++) {
      const f = water.feature(i), p = f.properties;
      if (f.type !== 3 || !WATER_CLASSES.has(String(p.class)) || p.intermittent === 1) continue;
      for (const ring of f.loadGeometry()) { ring.forEach((pt, j) => (j ? ctx.lineTo(ox + pt.x * k, oy + pt.y * k) : ctx.moveTo(ox + pt.x * k, oy + pt.y * k))); ctx.closePath(); }
    }
    ctx.fill("evenodd");   // holes (islands) are inner rings
  }
  const ww = vt.layers.waterway;
  if (ww) {
    const k = cell / ww.extent;
    ctx.lineWidth = lineW; ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < ww.length; i++) {
      const f = ww.feature(i), p = f.properties;
      if (f.type !== 2 || !LINE_CLASSES.has(String(p.class)) || p.brunnel === "tunnel" || p.intermittent === 1) continue;
      for (const line of f.loadGeometry()) line.forEach((pt, j) => (j ? ctx.lineTo(ox + pt.x * k, oy + pt.y * k) : ctx.moveTo(ox + pt.x * k, oy + pt.y * k)));
    }
    ctx.stroke();
  }
  const names = vt.layers.water_name;
  if (names) {
    const ext = names.extent;
    for (let i = 0; i < names.length; i++) {
      const f = names.feature(i), p = f.properties, name = String(p["name:en"] ?? p.name ?? "").trim();
      if (!name || p.class !== "lake") continue;
      const g = f.loadGeometry().flat(); if (!g.length) continue;
      const m = g[Math.floor(g.length / 2)];   // a point, or the middle of the label's placement curve
      if (m.x < 0 || m.y < 0 || m.x >= ext || m.y >= ext) continue;   // in the tile buffer: its own tile carries it
      labels.push({ name, px: ox + (m.x / ext) * cell, py: oy + (m.y / ext) * cell, lon: lonOf(tx + m.x / ext, tz), lat: latOf(ty + m.y / ext, tz) });
    }
  }
  return labels;
}

/**
 * The source tiles hold a few blocks of sentinel heights (±32767 m; lib/terrainTiles.ts). Lifted in the 3D view one stood
 * up as a column through the whole map, so every tile is checked here, off the main thread, and the rare bad one is
 * filled from the ground around the block. Elevation pixels are opaque, so the canvas keeps their bytes exactly.
 */
const SEA = "rgb(128,0,0)";   // Terrarium 0 m
/**
 * The children's elevation images side by side in one bitmap (one draw per land tile instead of four: the per-tile draw
 * cost, not the pixels, is what held the frame rate). Every pixel is opaque, so the canvas keeps the bytes exactly.
 */
async function elevation(q: TerrainRequest, signal: AbortSignal): Promise<ImageBitmap> {
  const T = 256, n = q.split, W = T * n;
  const bmps = await Promise.all(q.children.map((c) => c.url === null ? null : fetch(c.url, { signal })
    .then((r) => { if (!r.ok) throw Error(`elevation ${r.status}`); return r.blob(); })
    .then((b) => createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }))));
  const c = new OffscreenCanvas(W, W), ctx = c.getContext("2d")!;
  ctx.fillStyle = SEA; ctx.fillRect(0, 0, W, W);
  // each source tile is checked on its own, as before the stitching (the repair judges a tile by its own ground), and only
  // a repaired one goes in as read-back pixels: a good tile is drawn straight from its decoded image
  const check = new OffscreenCanvas(T, T).getContext("2d", { willReadFrequently: true })!;
  bmps.forEach((bmp, k) => {
    if (!bmp) return;
    const x = (k % n) * T, y = Math.floor(k / n) * T;
    check.drawImage(bmp, 0, 0, T, T);
    const img = check.getImageData(0, 0, T, T);
    if (repairElevation(img.data, T, T) > 0) ctx.putImageData(img, x, y); else ctx.drawImage(bmp, x, y, T, T);
    bmp.close();
  });
  return createImageBitmap(c, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
}

/** The vector tiles that cover one child, and where each lands on the canvas (the child's square at (ox, oy), `S` wide). */
function waterParts(z: number, x: number, y: number, S: number, ox: number, oy: number) {
  const parts: Array<{ z: number; x: number; y: number; ox: number; oy: number; cell: number }> = [];
  if (z > 14) {
    const k = 2 ** (z - 14), px = Math.floor(x / k), py = Math.floor(y / k);
    parts.push({ z: 14, x: px, y: py, ox: ox - (x - px * k) * S, oy: oy - (y - py * k) * S, cell: S * k });
  } else if (z >= 6) parts.push({ z, x, y, ox, oy, cell: S });
  else if (z >= 4) {
    const n = 2 ** (6 - z), cell = S / n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) parts.push({ z: 6, x: x * n + i, y: y * n + j, ox: ox + i * cell, oy: oy + j * cell, cell });
  }
  return parts;
}

/** Lake depth for the whole land tile: one shared ancestor's tile when the children have one, else the children's own
 *  depth tiles side by side (unsurveyed and missing ones transparent). */
async function tileDepth(q: TerrainRequest, signal: AbortSignal): Promise<{ px: Uint8Array; size: number; xform: [number, number, number] } | null> {
  const idx = await lakeDepthIndex(); if (!idx) return null;
  const cz = q.children[0].z;
  if (q.split === 1 || cz > idx.zooms[1]) return lakeDepth(q.z, q.x, q.y, signal);   // above the finest depth zoom: one ancestor covers the tile
  const parts = await Promise.all(q.children.map((c) => lakeDepth(c.z, c.x, c.y, signal).catch(() => null)));
  if (!parts.some(Boolean)) return null;
  const W = parts.find(Boolean)!.size, n = q.split, out = new Uint8Array(W * n * W * n * 4);
  parts.forEach((d, k) => { if (!d || d.size !== W) return; const ox = (k % n) * W, oy = Math.floor(k / n) * W;
    for (let j = 0; j < W; j++) out.set(d.px.subarray(j * W * 4, (j + 1) * W * 4), ((oy + j) * W * n + ox) * 4); });
  return { px: out, size: W * n, xform: [0, 0, 1] };
}

async function build(q: TerrainRequest, signal: AbortSignal): Promise<TerrainResponse> {
  const elevReq = elevation(q, signal);
  const C = q.size, n = q.split, S = C * n;
  // the vector tiles that cover this land tile, child by child
  // (above zoom 14 the children share one magnified vector tile, at the same place on the canvas: drawn once)
  const parts = [...new Map(q.children.flatMap((c, k) => waterParts(c.z, c.x, c.y, C, (k % n) * C, Math.floor(k / n) * C)).map((p) => [`${p.z}/${p.x}/${p.y}`, p])).values()];
  const waterReq = Promise.all(parts.map((p) => vectorTile(p.z, p.x, p.y, signal).then((vt) => ({ p, vt }))));
  const [elev, tiles, depth] = await Promise.all([elevReq, waterReq.catch(() => null), tileDepth(q, signal).catch(() => null)]);
  let water: Uint8Array | null = null;
  const labels: LakeLabel[] = [];
  if (tiles && tiles.some((t) => t.vt)) {
    const canvas = new OffscreenCanvas(S, S), ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#fff";
    const raw: Array<{ name: string; px: number; py: number; lon: number; lat: number; z: number }> = [];
    for (const { p, vt } of tiles) if (vt) for (const l of drawTile(ctx, vt, p.ox, p.oy, p.cell, p.z, p.x, p.y, Math.max(1, C / 320))) raw.push({ ...l, z: p.z });
    const img = ctx.getImageData(0, 0, S, S).data;
    water = new Uint8Array(S * S);
    for (let i = 0; i < water.length; i++) water[i] = img[i * 4 + 3];   // coverage = alpha (antialiased edges)
    // label height: the water surface under the label, from this tile's own elevation
    if (raw.length && elev) {
      const ec = new OffscreenCanvas(elev.width, elev.height), ex = ec.getContext("2d", { willReadFrequently: true })!;
      ex.drawImage(elev, 0, 0);
      for (const l of raw) {
        if (l.px < 0 || l.py < 0 || l.px >= S || l.py >= S) continue;
        const d = ex.getImageData(Math.floor((l.px / S) * elev.width), Math.floor((l.py / S) * elev.height), 1, 1).data;
        labels.push({ name: l.name, lon: l.lon, lat: l.lat, elev: Math.max(0, d[0] * 256 + d[1] + d[2] / 256 - 32768), z: l.z });
      }
    }
  }
  return { id: q.id, elev, water, size: S, labels, depth: depth?.px ?? null, depthSize: depth?.size ?? 0, depthXform: depth?.xform ?? [0, 0, 1] };
}

self.onmessage = (e: MessageEvent<TerrainRequest | { abort: number }>) => {
  const msg = e.data;
  if ("abort" in msg) { aborts.get(msg.abort)?.abort(); aborts.delete(msg.abort); return; }
  const ac = new AbortController(); aborts.set(msg.id, ac);
  build(msg, ac.signal).then((res) => {
    const transfer: Transferable[] = []; if (res.elev) transfer.push(res.elev); if (res.water) transfer.push(res.water.buffer); if (res.depth) transfer.push(res.depth.buffer);
    (self as unknown as Worker).postMessage(res, transfer);
  }).catch((err) => {
    (self as unknown as Worker).postMessage({ id: msg.id, elev: null, water: null, size: msg.size, labels: [], depth: null, depthSize: 0, depthXform: [0, 0, 1], error: err instanceof Error ? err.message : String(err) } satisfies TerrainResponse);
  }).finally(() => aborts.delete(msg.id));
};
