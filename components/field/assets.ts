import { clamp, mix, rad, warp } from "./layers";
import type { DepthTile } from "@/lib/refraction";
import stations from "./alpine/resort-stations.json";

export type Point = [number, number];
export type Bounds = [number, number, number, number];
export type Terrain = {
  id: string;
  source: string;
  span: number;
  frame: [number, number, number];
  size: number;
  at: Point[];
  skiPins?: Point[];
  heights: Float32Array;
  min: number;
  max: number;
  coverage: number;
  lifts: [string, number[]][];
  runs: [string, string, number[]][];
  water?: DepthTile;
};
type Header = {
  w: number;
  h: number;
  version: number;
  id: string;
  source: string;
  span: number;
  frame: Terrain["frame"];
  bounds: Bounds;
  at: Point[];
  lifts: Terrain["lifts"];
  trails?: boolean;
  // Some newer ski fields include trails in their own registered coordinates.
  runs?: Terrain["runs"];
  lat0: number;
  lon0: number;
  res: number;
};
export type Position = { id: string; lat: number; lon: number; facing?: number };
export type Relief = { w: number; h: number; values: Float32Array; bounds: Bounds };
export type Borders = [string, Point[]][];
export type Town = { position: Point; name: string; rank: number; minZoom: number };
// Already in chart coordinates, with north at the top. No forecast values.
export type Waterways = { lakes: Point[][]; rivers: Point[][]; coast: Point[][] };
export type Atlas = { land: Relief; borders: Borders; towns: Town[]; water?: Waterways };

export function unpack(buf: ArrayBuffer, scale: number) {
  const n = new DataView(buf).getUint32(0, true);
  const head: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  const b = new Uint8Array(buf, n + 4),
    { w, h } = head;
  if (head.version !== 1 || w < 2 || h < 2 || w * h * 2 !== b.length || w * h > 6500000)
    throw Error("Terrain dimensions");
  const values = new Float32Array(w * h);
  let v = 0;
  for (let i = 0; i < w * h; i++) {
    if (i % w === 0) v = 0;
    v += ((b[i] | (b[i + w * h] << 8)) << 16) >> 16;
    values[i] = v * scale;
  }
  return { head, values };
}
export function height(val: ArrayLike<number>, w: number, h: number, u: number, v: number) {
  const x = clamp(u * w - 0.5, 0, w - 1.00001),
    y = clamp(v * h - 0.5, 0, h - 1.00001);
  const a = Math.floor(x),
    b = Math.floor(y),
    p = b * w + a;
  return mix(mix(val[p], val[p + 1], x - a), mix(val[p + w], val[p + w + 1], x - a), y - b);
}
export function elevation(m: Terrain, u: number, v: number) {
  return height(m.heights, m.size, m.size, u, v);
}
export function origin(m: Terrain, lon: number, lat: number): Point {
  const [cx, cy, s] = m.frame;
  return [0.5 + ((180 + lon) / 360 - cx) / s, 0.5 + ((180 + warp(lat)) / 360 - cy) / s];
}
export function coastline(position: Position, head: Header, values: Float32Array): Terrain {
  const { lat, lon, facing = 0, id } = position,
    angle = facing * rad;
  const span = 9300,
    size = 328;
  const { w, h, lon0, lat0, res } = head;
  const metres = 40075016.686 * Math.cos(lat * rad);
  const shift = 1560;
  const x = shift * Math.sin(angle),
    y = -shift * Math.cos(angle);
  const cx = (180 + lon) / 360 + x / metres,
    cy = (180 + warp(lat)) / 360 + y / metres;
  const heights = new Float32Array(size * size);
  let min = 0;
  for (let j = 0; j < size; j++) {
    const vv = ((lat - (y + span * ((j + 0.5) / size - 0.5)) / 110540 - lat0) / res + 0.5) / h;
    for (let i = 0; i < size; i++) {
      const uu = ((lon + (x + span * ((i + 0.5) / size - 0.5)) / (metres / 360) - lon0) / res + 0.5) / w;
      if (uu < 0 || uu > 1 || vv < 0 || vv > 1) throw Error("Coastline coverage");
      const value = -height(values, w, h, uu, vv);
      heights[j * size + i] = value;
      min = Math.min(min, value);
    }
  }
  if (min >= 0) throw Error("Depth unavailable");
  const water = { lon0, lat0, res, nlon: w, nlat: h, depth: values };
  return {
    id,
    source: head.source,
    frame: [cx, cy, span / metres],
    size,
    span,
    water,
    heights,
    min,
    max: 0,
    coverage: 0,
    at: [[65535 * (0.5 - x / span), 65535 * (0.5 - y / span)]],
    runs: [],
    lifts: [],
  };
}

// Display coordinates only. Preserve the forecast's level IDs, sample
// locations and elevations. Both the base field and Alpine use this frame.
export const resortStations = (id: string) => (stations as Record<string, number[]>)[id];

export function mountain(
  head: Header,
  heights: Float32Array,
  trail?: { frame: string; runs: Terrain["runs"] },
): Terrain {
  const { id, source, frame, span, at, lifts, w: size, h } = head;
  if (h !== size || !at || at.length !== 3 || !(span > 0)) throw Error("Terrain anchors");
  let min = Infinity,
    max = -Infinity;
  for (const v of heights) {
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  const runs: Terrain["runs"] = head.runs ?? [];
  let coverage = 0;
  if (trail) {
    const [tx, ty, ts] = trail.frame.split("/").map((v) => Number(v) / 1e9);
    for (const [name, difficulty, path] of trail.runs) {
      const uv = path.map(
        (v, i) => (0.5 + ((i % 2 ? ty : tx) + (v / 65535 - 0.5) * ts - frame[i % 2]) / frame[2]) * 65535,
      );
      if (uv.length >= 4 && uv.every(Number.isFinite)) {
        if (uv.some((n) => n < 0 || n > 65535)) coverage++;
        runs.push([name, difficulty, uv]);
      }
    }
  }
  const pins = resortStations(id);
  const anchors =
    pins?.length === 6
      ? at.map((_, i): Point => [
          (0.5 + (pins[2 * i] / 1e9 - frame[0]) / frame[2]) * 65535,
          (0.5 + (pins[2 * i + 1] / 1e9 - frame[1]) / frame[2]) * 65535,
        ])
      : undefined;
  const inside = anchors?.every(([u, v]) => u >= 0 && u <= 65535 && v >= 0 && v <= 65535);
  const skiPins = inside ? anchors : undefined;
  return { id, source, frame, span, at, skiPins, lifts, heights, size, min, max, runs, coverage };
}
