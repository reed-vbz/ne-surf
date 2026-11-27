/**
 * Swell sheltered by land: the lee of islands, capes and breakwaters, harbours and bays that face away from the swell.
 *
 * The wave model resolves the coast at its own grid (kilometres), so an island like Nantucket or Block Island, a harbour
 * or a narrow bay casts no shadow in its heights and directions. Here each point looks back up-swell: rays are cast
 * against the swell's travel across its directional spread (narrow for long-period groundswell, wide for short wind
 * swell), up to MAX_KM, over a ~0.5 km land raster of the drawn coastline. The share of spread-weighted rays that reach
 * open water is the energy that arrives (k, 0-1; height ~ √k); the mean of the open directions is where it arrives from,
 * so crests bend round the ends of an island into its shadow (diffraction-like wrapping) and fill in with distance.
 * Illustrative, not a wave model: no reflection, and refraction is left to the flow field (swellFlow.ts).
 */
import type { FeatureCollection } from "geojson";

/** the coastal band the swell is drawn over: New Jersey to Nova Scotia (outside it nothing shelters) */
const BBOX = [-76.5, 38.8, -64.5, 46.2] as const;   // west, south, east, north
const DX = 0.006, DY = 0.0045;                        // ≈ 0.5 km at 43° N
/** land raster: 1 = land (a cell at least a quarter covered, so thin spits and barrier beaches stay solid) */
let land: { a: Uint8Array; nx: number; ny: number } | null = null;
let version = 0;
const memo = new Map<string, Shelter>();
/** bumps when the raster arrives, so cached results computed without it are redone */
export const shelterVersion = () => version;

/** Rasterise the land outline once (any detail level; the first one wins). */
export function setShelterLand(fc: FeatureCollection) {
  if (land || typeof OffscreenCanvas === "undefined") return;
  const [w, , e, n] = BBOX, nx = Math.ceil((e - w) / DX), ny = Math.ceil((n - BBOX[1]) / DY);
  const ctx = new OffscreenCanvas(nx, ny).getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const ring = (r: number[][]) => r.forEach(([lon, lat], i) => { const x = (lon - w) / DX, y = (n - lat) / DY; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  ctx.fillStyle = "#fff";
  // one fill per polygon: even-odd makes its holes (lakes) water, and polygons that overlap never cancel each other out
  for (const f of fc.features) {
    const g = f.geometry; if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) { ctx.beginPath(); for (const r of poly) { ring(r); ctx.closePath(); } ctx.fill("evenodd"); }
  }
  const img = ctx.getImageData(0, 0, nx, ny).data, a = new Uint8Array(nx * ny);
  for (let i = 0; i < a.length; i++) a[i] = img[4 * i + 3] > 64 ? 1 : 0;
  land = { a, nx, ny }; version++; memo.clear();
}

/** Land at a point, from the shelter raster (false before it exists or outside its band). */
export const landAt = (lon: number, lat: number) => !!land && isLand(lon, lat);
const isLand = (lon: number, lat: number) => {
  const L = land!, i = Math.floor((lon - BBOX[0]) / DX), j = Math.floor((BBOX[3] - lat) / DY);
  return i >= 0 && j >= 0 && i < L.nx && j < L.ny && L.a[j * L.nx + i] === 1;
};

export interface Shelter { k: number; e: number; n: number }
const MAX_KM = 100;
/** directional spread (1 σ, degrees): ~30° for 6 s wind swell down to ~12° for 14 s+ groundswell */
const spreadDeg = (tp: number) => 30 - 18 * Math.max(0, Math.min(1, (tp - 6) / 8));
const SAMPLES = 13, REACH = 2.5;   // directions across ±2.5 σ
const D2R = Math.PI / 180;

/**
 * Shelter at a point for swell travelling along unit (e, n) (east, north) with peak period tp: k = the share of arriving
 * energy (1 open sea, 0 fully sheltered) and the direction it travels in there. Without the raster yet: open sea.
 */
export function shelterAt(lon: number, lat: number, e: number, n: number, tp: number): Shelter {
  if (!land || lon < BBOX[0] || lon > BBOX[2] || lat < BBOX[1] || lat > BBOX[3]) return { k: 1, e, n };
  const heading = Math.atan2(n, e);
  const key = `${lon.toFixed(4)},${lat.toFixed(4)},${Math.round(heading / D2R)},${Math.round(tp)}`;
  const hit = memo.get(key); if (hit) return hit;
  const sig = spreadDeg(tp), kx = 111.32 * Math.cos(lat * D2R), ky = 110.54;
  let W = 0, open = 0, ve = 0, vn = 0;
  for (let s = 0; s < SAMPLES; s++) {
    const th = ((s / (SAMPLES - 1)) * 2 - 1) * REACH * sig, w = Math.exp(-(th * th) / (2 * sig * sig)), a = heading + th * D2R;
    const ue = -Math.cos(a), un = -Math.sin(a);   // up-swell: where this part of the swell comes from
    let blocked = false;
    for (let d = 0.25; d <= MAX_KM; d += Math.min(2, 0.25 + 0.03 * d)) {
      const x = lon + (ue * d) / kx, y = lat + (un * d) / ky;
      if (x < BBOX[0] || x > BBOX[2] || y < BBOX[1] || y > BBOX[3]) break;   // out to the open ocean
      if (isLand(x, y)) { blocked = true; break; }
    }
    W += w;
    if (!blocked) { open += w; ve += w * Math.cos(a); vn += w * Math.sin(a); }
  }
  const m = Math.hypot(ve, vn), out: Shelter = open > 0 && m > 0 ? { k: open / W, e: ve / m, n: vn / m } : { k: 0, e, n };
  if (memo.size > 40000) memo.clear();
  memo.set(key, out);
  return out;
}
