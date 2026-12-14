"use client";
/**
 * The Weather face's sentence (lib/radarWords.ts) from the newest radar scan, read while `enabled` (the face is showing) and
 * re-read every minute while the tab is visible, like the radar layer (lib/useRadar.ts). It draws only the New England crop
 * of the newest frame, a quarter size and unsmoothed so every sample keeps the key's colour, and never turns the layer on.
 * A scan older than RADAR_STALE_MIN is not described as now: the sentence says how old the newest scan is instead.
 */
import { useEffect, useState } from "react";
import { timeoutSignal } from "./abort";
import { RADAR_BASE } from "./cache";
import { RADAR_STALE_MIN } from "./useRadar";
import { cropFor, makeClassifier, radarSentence, wetGrid, type Town } from "./radarWords";

export interface RadarWords {
  sentence: string;
  /** the scan's time */ t: number;
  /** the newest scan is older than RADAR_STALE_MIN */ stale: boolean;
}
/** the crop is drawn at 1/SCALE of the frame (about 4 km a sample over New England) */
const SCALE = 4;

const ageWords = (min: number) => min < 90 ? `${Math.round(min)} minutes` : min < 36 * 60 ? `${Math.round(min / 60)} hours` : `${Math.round(min / 1440)} days`;

export function useRadarWords(enabled: boolean, base: string = RADAR_BASE): RadarWords | null {
  const [value, setValue] = useState<RadarWords | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true, lastFile = "", busy = false;
    let towns: Town[] | null = null;
    const load = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const r = await fetch(`${base}/radar/index.json`, { cache: "no-cache", signal: timeoutSignal(12000) });
        if (!r.ok) throw Error(String(r.status));
        const j = await r.json();
        const f = Array.isArray(j.frames) ? j.frames.at(-1) : null;
        const t = f ? Date.parse(f.t) : NaN;
        if (!f || !Number.isFinite(t) || !Array.isArray(j.bounds) || j.bounds.length !== 4 || !j.legend?.ramps) throw Error("radar index invalid");
        const ageMin = (Date.now() - t) / 60_000;
        if (ageMin > RADAR_STALE_MIN) {
          if (live) setValue({ sentence: `No live radar right now. The newest scan is ${ageWords(ageMin)} old.`, t, stale: true });
          return;
        }
        if (f.file === lastFile) return;
        towns ??= await fetch("/data/terrain/towns.json").then((x) => (x.ok ? x.json() : [])).catch(() => []);
        const img = new Image();
        img.decoding = "async"; img.crossOrigin = "anonymous";   // from a data host (another origin) a plain image taints the canvas
        img.src = `${base}/radar/${f.file}`;
        await img.decode();
        const c = cropFor(j.bounds as [number, number, number, number], img.naturalWidth, img.naturalHeight);
        const w = Math.max(1, Math.floor(c.sw / SCALE)), h = Math.max(1, Math.floor(c.sh / SCALE));
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw Error("no 2d canvas");
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, c.sx, c.sy, c.sw, c.sh, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;
        const sentence = radarSentence(wetGrid(px, w, h, makeClassifier(j.legend.ramps), 6, c.box), Array.isArray(towns) ? towns : []);
        lastFile = f.file;
        if (live) setValue({ sentence, t, stale: false });
      } catch {
        lastFile = "";
        if (live) setValue({sentence:"Radar unavailable. Checking again in a minute.",t:0,stale:true});
      } finally { busy = false; }
    };
    void load();
    const id = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; clearInterval(id); document.removeEventListener("visibilitychange", load); };
  }, [enabled, base]);
  return enabled ? value : null;
}
