"use client";
/**
 * The radar overlay's frames (workers/nesurf/fetch_radar.py → public/cache/radar/index.json): NOAA MRMS every 2 minutes
 * for the last 2 hours, already coloured, each with the worker's storm-motion estimate for the motion-matched loop
 * (lib/radarMotion.ts). Re-read every minute while the radar is on and the tab is visible.
 */
import { useEffect, useState } from "react";
import { CACHE_BASE } from "./cache";

export interface RadarFrame {
  t: number; url: string;
  /** storm motion at this frame in image pixels per 2-minute step (+x east, +y south); null when the worker could not measure it */
  motion: [number, number] | null;
}
export interface Radar {
  frames: RadarFrame[];
  bounds: [number, number, number, number];
  legend: { rain: Array<[number, string]>; snow: Array<[number, string]>; hail: string; words?: { rain: string; snow: string; hail: string } };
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
        const frames: RadarFrame[] = j.frames.map((f: { t: string; file: string; motion?: unknown }) => ({
          t: Date.parse(f.t), url: `${base}/radar/${f.file}`,
          motion: Array.isArray(f.motion) && f.motion.length === 2 && f.motion.every((v) => Number.isFinite(v)) ? [Number(f.motion[0]), Number(f.motion[1])] as [number, number] : null,
        })).filter((f: RadarFrame) => Number.isFinite(f.t));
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
