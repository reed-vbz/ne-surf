/**
 * The wind ribbon's shore, cut into chunks (moved out of MarineMap.tsx so it can run in outline.worker.ts: parsing the two
 * files, 17 MB together, and probing every chunk for open sea held the main thread as a zoom-in neared the coast).
 */
import type { FeatureCollection } from "geojson";

export interface ShorePath { geometry: { coordinates: [number, number][] }; properties: { normals: number[] } }
export interface RibbonChunk { path: [number, number][]; normal: number; mid: [number, number] }
/** Water lookup rasterised once from the ocean mask polygons (~150 m cells); outside the mask's extent reads as water. */
function waterLookup(ocean: FeatureCollection): (lon: number, lat: number) => boolean {
  const rings = ocean.features.flatMap((f) => f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : []);
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const poly of rings) for (const [x, y] of poly[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const dx = 0.002, dy = 0.00135, nx = Math.ceil((e - w) / dx), ny = Math.ceil((n - s) / dy);
  // (in the worker an OffscreenCanvas; a browser without one throws here, and MarineMap runs this on the main thread instead)
  const canvas = nx > 0 && ny > 0 ? (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(nx, ny) : Object.assign(document.createElement("canvas"), { width: nx, height: ny })) : null;
  const ctx = canvas ? (canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null) : null;
  if (!ctx) return () => true;
  ctx.fillStyle = "#fff";
  for (const poly of rings) {
    const p = new Path2D();
    for (const ring of poly) ring.forEach(([x, y], i) => (i ? p.lineTo((x - w) / dx, (n - y) / dy) : p.moveTo((x - w) / dx, (n - y) / dy)));
    ctx.fill(p, "evenodd");
  }
  const px = ctx.getImageData(0, 0, nx, ny).data;
  return (lon, lat) => {
    const i = Math.floor((lon - w) / dx), j = Math.floor((n - lat) / dy);
    return i < 0 || j < 0 || i >= nx || j >= ny || px[(j * nx + i) * 4 + 3] > 127;
  };
}
// Open-water test for a ribbon chunk: rays out to sea along its normal and 30° either side; at least two must stay on water
// for the whole PROBE_KM. Marsh banks, river mouths closed by a straight mapped edge, sounds and harbours fail it.
const PROBE_KM = [0.6, 1.2, 2, 3, 4, 5], PROBE_FAN = [-30, 0, 30];
const facesOpenSea = (c: RibbonChunk, water: (lon: number, lat: number) => boolean) => {
  const [lon, lat] = c.mid, kx = 111.32 * Math.cos((lat * Math.PI) / 180);
  return PROBE_FAN.filter((d) => { const a = ((c.normal + d) * Math.PI) / 180; return PROBE_KM.every((km) => water(lon + (km * Math.sin(a)) / kx, lat + (km * Math.cos(a)) / 110.54)); }).length >= 2;
};
/** The wind ribbon as ~800 m chunks with one colour each (per-vertex colours on a 140k-vertex path rendered as two parallel
 *  bands), kept only where the shore faces open sea (the ribbon is for beaches). */
export function chunkShore(paths: ShorePath[], ocean: FeatureCollection, every = 40, minExtentKm = 4): RibbonChunk[] {
  const out: RibbonChunk[] = [], water = waterLookup(ocean);
  for (const f of paths) {
    const c = f.geometry.coordinates, n = f.properties.normals;
    // islets and ledges only read as coloured blobs; the ribbon is for beaches. Judge by extent, not vertex count:
    // a 1 km island ring has hundreds of vertices at OSM resolution.
    let w = Infinity, e = -Infinity, so = Infinity, no = -Infinity; for (const [x, y] of c) { if (x < w) w = x; if (x > e) e = x; if (y < so) so = y; if (y > no) no = y; }
    if (Math.hypot((e - w) * 111.32 * Math.cos(((so + no) / 2) * Math.PI / 180), (no - so) * 110.54) < minExtentKm) continue;
    for (let s = 0; s < c.length - 1; s += every) {
      const e = Math.min(c.length - 1, s + every), path = c.slice(s, e + 1);
      let sx = 0, sy = 0; for (let i = s; i <= e; i++) { const a = ((n[i] ?? 0) * Math.PI) / 180; sx += Math.sin(a); sy += Math.cos(a); }
      const chunk = { path, normal: (Math.atan2(sx, sy) * 180 / Math.PI + 360) % 360, mid: path[Math.floor(path.length / 2)] };
      if (facesOpenSea(chunk, water)) out.push(chunk);
    }
  }
  return out;
}
