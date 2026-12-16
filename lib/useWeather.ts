"use client";
/**
 * The Weather face's temperature and wind (workers/nesurf/fetch_weather.py → public/cache/weather): NOAA HRRR blended into GFS,
 * every hour for two days then every three hours to five days, over the whole map. Each frame is a coloured temperature picture
 * (laid over `bounds` like the radar frames) and a small int8 grid of temperature (F) and wind (half m/s, toward east / north)
 * that the wind particles and place temperatures sample. Re-read every 10 minutes while a layer wants it.
 */
import { useEffect, useState } from "react";
import {timeoutSignal} from "./abort";
import { CACHE_BASE } from "./cache";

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

/** The frames while `enabled`, and whether the last read failed (the last good frames are kept: a missed re-read does not take
 *  the wind off the map; the map says the weather is unavailable when there is none). */
export function useWeather(enabled: boolean, base: string = CACHE_BASE, retry = 0): { weather: Weather | null; failed: boolean } {
  const [value, setValue] = useState<Weather | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let ctrl: AbortController | null = null;
    const load = async () => {
      if (document.hidden) return;
      ctrl?.abort();
      const ac = new AbortController();
      ctrl = ac;
      try {
        const r = await fetch(`${base}/weather/index.json`, { cache: "no-cache", signal: timeoutSignal(12000,ac.signal) });
        if (!r.ok) throw Error(String(r.status));
        const j = await r.json();
        if (!Array.isArray(j.frames) || !j.frames.length || !j.grid || !Array.isArray(j.bounds)) throw Error("weather index invalid");
        const frames: WeatherFrame[] = j.frames.map((f: { t: string; pic: string; data: string; src: string }) =>
          ({ t: Date.parse(f.t), pic: `${base}/weather/${f.pic}`, data: `${base}/weather/${f.data}`, src: f.src })).filter((f: WeatherFrame) => Number.isFinite(f.t));
        const g = j.grid;
        if (live && !ac.signal.aborted) { setValue({ frames, generated: Date.parse(j.generated_at) || undefined, bounds: j.bounds, grid: { west: g.west, south: g.south, res: g.res, nlat: g.nlat, nlon: g.nlon },
          ramp: j.legend?.ramp ?? [], attribution: j.attribution ?? "" }); setFailed(false); }
      } catch { if (live && !ac.signal.aborted) setFailed(true); }
    };
    void load();
    const id = window.setInterval(() => void load(), 600_000);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; ctrl?.abort(); window.clearInterval(id); document.removeEventListener("visibilitychange", onVisible); };
  }, [enabled, base, retry]);
  return { weather: enabled ? value : null, failed: enabled && failed };
}

/** The frame showing at `t`: the newest at or before it, while it is no further back than the frames' own spacing allows (3 h);
 *  -1 before the first frame or past the last one. */
export function weatherFrameAt(w: Weather | null, t: number): number {
  if (!w || !w.frames.length || !Number.isFinite(t)) return -1;
  let i = -1;
  for (let k = 0; k < w.frames.length; k++) { if (w.frames[k].t <= t) i = k; else break; }
  if (i < 0) return t >= w.frames[0].t - HOUR ? 0 : -1;       // up to an hour before the first: the first
  return t - w.frames[i].t <= 3 * HOUR ? i : -1;
}

/** The planes of one frame (fetched once per frame; never sample an older frame under a new timestamp). None for no frame (-1: the
 *  time is outside the run): the last frame's wind kept blowing past the run's end, at a time it was not forecast for. */
export function useWeatherPlanes(w: Weather | null, i: number): WeatherPlanes | null {
  const url = w && i >= 0 ? w.frames[i].data : null;
  const grid = w?.grid ?? null;
  const [value, setValue] = useState<{ url: string; planes: WeatherPlanes } | null>(null);
  useEffect(() => {
    if (!url || !grid) return;
    let live = true;
    const ac = new AbortController();
    (async () => {
      try {
        const r = await fetch(url, { signal: timeoutSignal(12000,ac.signal) });
        if (!r.ok) throw Error(String(r.status));
        const b = new Int8Array(await r.arrayBuffer()), n = grid.nlat * grid.nlon;
        if (b.length !== 3 * n) throw Error("weather planes have the wrong size");
        if (live && !ac.signal.aborted) setValue({ url, planes: { grid, temp: b.subarray(0, n), u: b.subarray(n, 2 * n), v: b.subarray(2 * n, 3 * n) } });
      } catch { /* report no reading for a missing frame */ }
    })();
    return () => { live = false; ac.abort(); };
  }, [url, grid]);
  return url && value?.url === url && value.planes.grid === grid ? value.planes : null;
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
