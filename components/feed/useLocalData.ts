import { useSnowExpiry, watchLiveSnow } from "@/lib/useSnowExpiry";
import { useRef, useState, useEffect, useMemo } from "react";
import { timeoutSignal } from "@/lib/abort";
import { loadMountains } from "@/lib/mountains";
import {
  parseSnowManifest,
  parseSnowIndex,
  parseSnowPoints,
  resolveSnowUrl,
  SNOW_ROOT,
  type SnowPoints,
  type SnowIndex,
} from "@/lib/snow";
import { useWeather } from "@/lib/useWeather";
import { weatherFrameAt, type WeatherPlanes } from "@/lib/weatherGrid";
import { coast, mountainPlaces, type Place } from "./model";

export function usePlaces() {
  const [mountains, set] = useState<Place[] | null>(null);
  useEffect(() => {
    let live = true;
    loadMountains()
      .then((m) => {
        if (live) set(mountainPlaces(m));
      })
      .catch(() => {
        if (live) set([]);
      });
    return () => {
      live = false;
    };
  }, []);
  return useMemo(() => ({ places: coast.concat(mountains ?? []), mountains }), [mountains]);
}
async function json(url: string, signal: AbortSignal) {
  const r = await fetch(url, { signal: timeoutSignal(15000, signal), cache: "no-cache" });
  if (!r.ok) throw Error("Missing forecast");
  return r.json();
}
export function useSnowPoints(on: boolean) {
  const [snapshot, set] = useState<{ points: SnowPoints; cycle: string; index: SnowIndex; url: string } | null>(null),
    [failed, fail] = useState(false);
  useEffect(() => {
    if (!on) return;
    const c = new AbortController();
    let run = "";
    const load = async () => {
      try {
        const path = SNOW_ROOT + "/manifest.json",
          m = parseSnowManifest(await json(path, c.signal));
        if (run !== m.revision) {
          const url = resolveSnowUrl(path, m.index),
            idx = parseSnowIndex(await json(url, c.signal), m);
          const data = parseSnowPoints(await json(resolveSnowUrl(url, idx.points), c.signal), idx);
          if (!c.signal.aborted) {
            set(prev => prev && (Date.parse(prev.cycle) > Date.parse(m.nbm_cycle)
              || (prev.cycle === m.nbm_cycle && Date.parse(prev.index.built_at) > Date.parse(idx.built_at))) ? prev :
              { points: data, cycle: m.nbm_cycle, index: idx, url });
            run = m.revision;
          }
        }
        if (!c.signal.aborted) fail(false);
      } catch {
        if (!c.signal.aborted) fail(true);
      }
    };
    const unwatch = watchLiveSnow(load, 300000);
    return () => {
      unwatch();
      c.abort();
    };
  }, [on]);
  const expired = useSnowExpiry(snapshot?.cycle);
  return { snow: expired ? null : snapshot?.points ?? null, failed: expired || failed, expired,
    index: expired ? null : snapshot?.index ?? null, indexUrl: expired ? null : snapshot?.url ?? null };
}

// Weather is a regional grid, so one request per time covers every saved place.
// Load just the selected hour outside Weather. Never download colour tiles in the feed.
export function useFeedWeather(times: number[]) {
  const { weather, failed } = useWeather(true);
  const [loaded, set] = useState(new Map<string, WeatherPlanes | null>());
  const urls = useMemo(
    () =>
      Array.from(
        new Set(
          times.map((t) => weather?.frames[weatherFrameAt(weather, t)]?.data).filter((u): u is string => !!u),
        ),
      ),
    [times, weather],
  );
  // Publish the first requests immediately and batch the remainder. A delayed
  // frame should leave one gap, never hold back an entire day of readings.
  const cache = useRef(new Map<string, WeatherPlanes>());
  useEffect(() => {
    if (!weather) return;
    const c = new AbortController(),
      grid = weather.grid;
    const missing = urls.filter((url) => !cache.current.has(url));
    if (!missing.length) return;
    const queue = missing.slice();
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const results = new Map<string, WeatherPlanes | null>();
    function publish() {
      scheduled = undefined;
      const snapshot = new Map(results);
      if (c.signal.aborted) return;
      // Only mark frames as cached once they are published. A fast swipe
      // may cancel a pending batch before the next chart is displayed.
      for (const [url, value] of snapshot) {
        if (value) cache.current.set(url, value);
      }
      results.clear();
      while (cache.current.size > 48) cache.current.delete(cache.current.keys().next().value!);
      set((prev) => new Map([...prev, ...snapshot].slice(-64)));
    }
    let first = true;
    async function worker() {
      while (queue.length && !c.signal.aborted) {
        const url = queue.shift()!;
        let value: WeatherPlanes | null = null;
        try {
          const r = await fetch(url, { signal: timeoutSignal(12000, c.signal) });
          if (!r.ok) throw Error();
          const b = new Int8Array(await r.arrayBuffer()),
            n = grid.nlon * grid.nlat;
          if (b.length !== 3 * n) throw Error();
          value = { grid, temp: b.subarray(0, n), u: b.subarray(n, 2 * n), v: b.subarray(2 * n) };
        } catch {
          /* Leave a gap. Retry on the next visit or weather refresh. */
        }
        if (c.signal.aborted) return;
        results.set(url, value);
        if (first) {
          first = false;
          publish();
        } else scheduled ??= setTimeout(publish, 80);
      }
    }
    const timer = setTimeout(() => {
      for (let i = 0; i < 4; i++) void worker();
    }, 60);
    return () => {
      clearTimeout(timer);
      clearTimeout(scheduled);
      c.abort();
    };
  }, [urls, weather]);
  return {
    failed,
    loading: !weather && !failed,
    at: (t: number) => {
      const f = weather?.frames[weatherFrameAt(weather, t)];
      return f ? { at: f.t, planes: loaded.get(f.data) } : null;
    },
  };
}
