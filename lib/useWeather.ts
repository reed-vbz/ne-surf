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

import { weatherIndex } from "./weatherIndex";
import type { Weather, WeatherPlanes } from "./weatherGrid";

/** The frames while `enabled`, and whether the last read failed (the last good frames are kept: a missed re-read does not take
 *  the wind off the map; the map says the weather is unavailable when there is none). */
export function useWeather(enabled: boolean, base: string = CACHE_BASE, retry = 0): { weather: Weather | null; failed: boolean } {
  const [value, setValue] = useState<{ base: string; weather: Weather } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let ctrl: AbortController | null = null;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let newest = -Infinity;
    const load = async () => {
      const start = Date.now();
      setValue((old) => old && old.base === base && old.weather.expires! > start ? old : null);
      if (document.hidden) return;
      ctrl?.abort();
      const ac = new AbortController();
      ctrl = ac;
      try {
        const r = await fetch(`${base}/weather/index.json`, { cache: "no-cache", signal: timeoutSignal(12000,ac.signal) });
        if (!r.ok) throw Error(String(r.status));
        const weather = weatherIndex(await r.json(), base, Date.now());
        if (!live || ac.signal.aborted) return;
        if (weather.generated! < newest) throw Error("Older weather publication");
        newest = weather.generated!;
        setValue({ base, weather });
        setFailed(false);
        clearTimeout(expiry);
        expiry = setTimeout(() => {
          if (!live) return;
          setValue(null);
          setFailed(true);
          void load();
        }, Math.max(0, weather.expires! - Date.now()));
      } catch {
        if (live && !ac.signal.aborted) {
          const now = Date.now();
          setValue((old) => old && old.base === base && old.weather.expires! > now ? old : null);
          setFailed(true);
        }
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 600_000);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; ctrl?.abort(); clearTimeout(expiry); window.clearInterval(id); document.removeEventListener("visibilitychange", onVisible); };
  }, [enabled, base, retry]);
  return { weather: enabled && value?.base === base ? value.weather : null, failed: enabled && failed };
}

/** The planes of one frame (fetched once per frame; never sample an older frame under a new timestamp). None for no frame (-1: the
 *  time is outside the run): the last frame's wind kept blowing past the run's end, at a time it was not forecast for. */
export function useWeatherPlanes(w: Weather | null, i: number): WeatherPlanes | null {
  const url = w && i >= 0 ? w.frames[i]?.data ?? null : null;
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
