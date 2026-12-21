// Common frame selection and grid sampling for the feed, map and Storm Mode.
export interface WeatherFrame { t: number; pic: string; data: string; src: string }
export interface WeatherGrid { west: number; south: number; res: number; nlat: number; nlon: number }
export interface Weather {
  frames: WeatherFrame[];
  generated?: number;
  bounds: [number, number, number, number];
  grid: WeatherGrid;
  /** F → colour stops, as the worker paints them */
  ramp: Array<[number, string]>;
  attribution: string;
}
/** one frame's planes, rows south → north */
export interface WeatherPlanes { grid: WeatherGrid; temp: Int8Array; u: Int8Array; v: Int8Array }

const HOUR = 3_600_000;

/** The frame showing at `t`: the newest at or before it, while it is no further back than the frames' own spacing allows (3 h);
 *  -1 before the first frame or past the last one. */
export function weatherFrameAt(w: Weather | null, t: number): number {
  if (!w || !w.frames.length || !Number.isFinite(t)) return -1;
  let i = -1;
  for (let k = 0; k < w.frames.length; k++) { if (w.frames[k].t <= t) i = k; else break; }
  if (i < 0) return t >= w.frames[0].t - HOUR ? 0 : -1;       // up to an hour before the first: the first
  return t - w.frames[i].t <= 3 * HOUR ? i : -1;
}

/** Bilinear in one plane at (lon, lat); null off the grid. */
function sample(p: WeatherPlanes, plane: Int8Array, lon: number, lat: number): number | null {
  const g = p.grid, x = (lon - g.west) / g.res, y = (lat - g.south) / g.res;
  if (!(x >= 0 && y >= 0 && x <= g.nlon - 1 && y <= g.nlat - 1)) return null;
  const x0 = Math.min(g.nlon - 2, Math.floor(x)), y0 = Math.min(g.nlat - 2, Math.floor(y)), fx = x - x0, fy = y - y0;
  const k = y0 * g.nlon + x0;
  const a = plane[k], b = plane[k + 1], c = plane[k + g.nlon], d = plane[k + g.nlon + 1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
/** 10 m wind toward east and north, m/s */
export function windAt(p: WeatherPlanes, lon: number, lat: number): [number, number] | null {
  const u = sample(p, p.u, lon, lat), v = sample(p, p.v, lon, lat);
  return u === null || v === null ? null : [u / 2, v / 2];
}
/** 2 m temperature, F */
export function tempAt(p: WeatherPlanes, lon: number, lat: number): number | null {
  return sample(p, p.temp, lon, lat);
}
