import { useEffect, useState } from "react";
import { timeoutSignal } from "@/lib/abort";
import { useWeather } from "@/lib/useWeather";
import { type WeatherPlanes } from "@/lib/weatherGrid";
import { decodeFrame, matchingFrame, stepMs } from "./model";

// Only the displayed frame and its neighbors. Retain in-flight requests across
// steps but abort work that is no longer useful on a seek, retry or exit.
export function useFrames(t: number, last: number) {
  const [frames, setFrames] = useState(new Map<string, WeatherPlanes | null>());
  const [pending] = useState(() => new Map<string, AbortController>());
  const [retry, setRetry] = useState(0);
  const { weather, failed } = useWeather(true, undefined, retry);
  const frame = matchingFrame(weather, t);
  const current = frame?.data;
  const next = t < last ? matchingFrame(weather, t + stepMs)?.data : null;
  const previous = t > last - 24 * stepMs ? matchingFrame(weather, t - stepMs)?.data : null;
  useEffect(
    () => () => {
      pending.forEach((c) => c.abort());
      pending.clear();
    },
    [pending],
  );
  useEffect(() => {
    if (!weather) return;
    const keep = new Set([current, next, previous]);
    for (const [url, c] of pending)
      if (!keep.has(url)) {
        c.abort();
        pending.delete(url);
      }

    const read = async (url: string) => {
      if (pending.has(url)) return;
      const ctrl = new AbortController();
      pending.set(url, ctrl);
      let field: WeatherPlanes | null = null;
      try {
        const r = await fetch(url, { signal: timeoutSignal(8000, ctrl.signal) });
        if (!r.ok) throw Error("Weather unavailable");
        field = decodeFrame(weather.grid, await r.arrayBuffer());
      } catch {
        /* Preserve the gap instead of showing an older field. */
      }
      if (ctrl.signal.aborted) return;
      setFrames((prev) => new Map(prev).set(url, field));
    };
    // Debounce fast scrubs. Keep the next step ready for playback.
    const timer = setTimeout(() => {
      setFrames((prev) => new Map([...prev].filter(([key]) => keep.has(key))));
      if (current) void read(current);
      if (next) void read(next);
    }, 45);
    return () => clearTimeout(timer);
  }, [current, next, previous, weather, pending, retry]);
  const planes = current ? frames.get(current) : null;
  const loading = (!weather && !failed) || (!!current && planes === undefined);
  return {
    frame,
    planes,
    loading,
    failed,
    generated: weather?.generated,
    retry: () => {
      pending.forEach((c) => c.abort());
      pending.clear();
      setFrames(new Map());
      setRetry((v) => v + 1);
    },
  };
}
