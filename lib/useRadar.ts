"use client";
/**
 * The radar overlay's frames (workers/nesurf/fetch_radar.py → public/cache/radar/index.json): NOAA MRMS every 2 minutes
 * for the last 2 hours, already coloured, each with the worker's storm-motion estimate for the motion-matched loop
 * (lib/radarMotion.ts). Re-read every minute while the radar is on and the tab is visible.
 */
import { useEffect, useState } from "react";
import { timeoutSignal } from "./abort";
import { RADAR_BASE } from "./cache";

export interface RadarFrame {
  t: number; url: string;
  /** storm motion at this frame in image pixels per 2-minute step (+x east, +y south); null when the worker could not measure it */
  motion: [number, number] | null;
}
/** the colour key: one ramp of [dBZ, hex] stops per precipitation type, in the order the key shows them, with its word */
export interface RadarLegend {
  order: string[]; ramps: Record<string, Array<[number, string]>>; words: Record<string, string>;
  /** where the picture is not radar: "Beyond radar range: NOAA RAP model estimate" (the worker fills past every radar's reach) */
  note?: string | null;
}
export interface Radar {
  frames: RadarFrame[];
  bounds: [number, number, number, number];
  legend: RadarLegend;
  generatedAt: string;
  /** minutes between the newest frame and now */
  ageMin: number;
}
/** a newest frame older than this is not drawn (the updater has stopped) */
export const RADAR_STALE_MIN = 30;

/** The index's legend, old shape (rain / snow / hail keys) or new (ramps + order + words). */
function readLegend(l: unknown): RadarLegend {
  const o = (l ?? {}) as Record<string, unknown>;
  if (o.ramps && typeof o.ramps === "object" && Array.isArray(o.order)) {
    return { order: (o.order as unknown[]).map(String), ramps: o.ramps as RadarLegend["ramps"], words: (o.words ?? {}) as Record<string, string>,
      note: typeof o.note === "string" ? o.note : null };
  }
  const ramps: RadarLegend["ramps"] = {};
  const order: string[] = [];
  for (const k of ["rain", "snow"]) if (Array.isArray(o[k])) { ramps[k] = o[k] as Array<[number, string]>; order.push(k); }
  if (typeof o.hail === "string") { ramps.hail = [[40, o.hail], [65, o.hail]]; order.push("hail"); }
  const words = (o.words ?? { rain: "rain, light → heavy", snow: "snow (estimated)", hail: "mixed / hail" }) as Record<string, string>;
  return { order, ramps, words };
}

/** The frames while `enabled`, and whether the last read failed (the last good frames are kept; the map says the radar is
 *  unavailable when there are none, instead of a Radar switch that shows nothing). */
export function useRadar(enabled: boolean, base: string = RADAR_BASE): { radar: Radar | null; failed: boolean } {
  const [value, setValue] = useState<Radar | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch(`${base}/radar/index.json`, { cache: "no-cache", signal: timeoutSignal(12000) });
        if (!r.ok) throw Error(String(r.status));
        const j = await r.json();
        if (!Array.isArray(j.frames) || !Array.isArray(j.bounds) || j.bounds.length !== 4) throw Error("radar index invalid");
        const legend = readLegend(j.legend);
        const frames: RadarFrame[] = j.frames.map((f: { t: string; file: string; motion?: unknown }) => ({
          t: Date.parse(f.t), url: `${base}/radar/${f.file}`,
          motion: Array.isArray(f.motion) && f.motion.length === 2 && f.motion.every((v) => Number.isFinite(v)) ? [Number(f.motion[0]), Number(f.motion[1])] as [number, number] : null,
        })).filter((f: RadarFrame) => Number.isFinite(f.t));
        if (!live) return;
        // same newest frame: keep the object, so nothing downstream reloads
        setValue((prev) => (prev && prev.frames.at(-1)?.url === frames.at(-1)?.url && prev.frames.length === frames.length
          ? { ...prev, ageMin: (Date.now() - (frames.at(-1)?.t ?? 0)) / 60000 }
          : { frames, bounds: j.bounds, legend, generatedAt: j.generated_at, ageMin: (Date.now() - (frames.at(-1)?.t ?? 0)) / 60000 }));
        setFailed(false);
      } catch { if (live) {
        setFailed(true);
        setValue(prev => prev && ({ ...prev, ageMin: (Date.now() - (prev.frames.at(-1)?.t ?? 0)) / 60000 }));
      } }
    };
    void load();
    const id = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(id); document.removeEventListener("visibilitychange", load); };
  }, [enabled, base]);
  return { radar: enabled ? value : null, failed: enabled && failed };
}
