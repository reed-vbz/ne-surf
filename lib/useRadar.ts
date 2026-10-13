"use client";
/**
 * The radar overlay's frames (workers/nesurf/fetch_radar.py → public/cache/radar/index.json): NOAA MRMS every 2 minutes
 * for the last 2 hours, already coloured. Re-read every minute while the radar is on and the tab is visible.
 */
import { useEffect, useState } from "react";
import { CACHE_BASE } from "./cache";

export interface RadarFrame { t: number; url: string }
export interface Radar {
  frames: RadarFrame[];
  bounds: [number, number, number, number];
  legend: { rain: Array<[number, string]>; snow: Array<[number, string]>; hail: string };
  generatedAt: string;
  /** minutes between the newest frame and now */
  ageMin: number;
}
/** a newest frame older than this is not drawn (the updater has stopped) */
export const RADAR_STALE_MIN = 30;

export function useRadar(enabled: boolean, base: string = CACHE_BASE): Radar | null {
  const [value, setValue] = useState<Radar | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch(`${base}/radar/index.json`, { cache: "no-cache" });
        if (!r.ok) throw Error(String(r.status));
        const j = await r.json();
        if (!Array.isArray(j.frames) || !Array.isArray(j.bounds) || j.bounds.length !== 4) throw Error("radar index invalid");
        const frames: RadarFrame[] = j.frames.map((f: { t: string; file: string }) => ({ t: Date.parse(f.t), url: `${base}/radar/${f.file}` })).filter((f: RadarFrame) => Number.isFinite(f.t));
        if (!live) return;
        // same newest frame: keep the object, so nothing downstream reloads
        setValue((prev) => (prev && prev.frames.at(-1)?.url === frames.at(-1)?.url && prev.frames.length === frames.length
          ? { ...prev, ageMin: (Date.now() - (frames.at(-1)?.t ?? 0)) / 60000 }
          : { frames, bounds: j.bounds, legend: j.legend, generatedAt: j.generated_at, ageMin: (Date.now() - (frames.at(-1)?.t ?? 0)) / 60000 }));
      } catch { /* keep the last good frames */ }
    };
    void load();
    const id = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(id); document.removeEventListener("visibilitychange", load); };
  }, [enabled, base]);
  return enabled ? value : null;
}
