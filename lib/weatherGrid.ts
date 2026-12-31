// Common frame selection and grid sampling for the feed, map and Storm Mode.
export interface WeatherFrame { t: number; pic: string; data: string; src: string }
export interface WeatherGrid { west: number; south: number; res: number; nlat: number; nlon: number }
export interface Weather {
  frames: WeatherFrame[];
  generated?: number;
  /** Expire independently of the user's selected forecast hour. */
  expires?: number;
  hourlyThrough?: number;
  bounds: [number, number, number, number];
  grid: WeatherGrid;
  /** F → colour stops, as the worker paints them */
  ramp: Array<[number, string]>;
  attribution: string;
}
/** one frame's planes, rows south → north */
export interface WeatherPlanes { grid: WeatherGrid; temp: Int8Array; u: Int8Array; v: Int8Array }

const HOUR = 3_600_000;

/** Feed, Storm and the weather map must agree, including during a run change.
 * Between coarse frames the label names the earlier valid time. Do not
 * extrapolate before/after a run, or across absent hourly/three-hour steps. */
export function weatherFrameAt(w: Weather | null, t: number): number {
  if (!w || !w.frames.length || !Number.isFinite(t)) return -1;
  const frames = w.frames;
  if (t < frames[0].t || t > frames[frames.length - 1].t) return -1;
  let i = 0;
  while (i + 1 < frames.length && frames[i + 1].t <= t) i++;
  const time = frames[i].t;
  const interval = w.hourlyThrough !== undefined && time < w.hourlyThrough ? HOUR : 3 * HOUR;
  return t - time < interval ? i : -1;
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
