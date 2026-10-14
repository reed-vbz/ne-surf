"use client";
/**
 * The radar in the 3D view (Reed 2026-10-14: "the 3d view for the radar makes a weird view of the radar. I want cool options that
 * are accurate"). Three ways to show the rain's height, every one drawn from what NOAA MRMS measures, in the flat radar's own colours,
 * at the 3D relief's vertical exaggeration capped at RADAR3D_MAX_LIFT (the relief takes the same cap) so storms and mountains share
 * one scale:
 *
 *   shafts  — rain shafts: a soft column at each 5 km storm cell from the ground to its 18 dBZ echo top (fetch_radar3d.py cells), brightest
 *             at the ground and fading upward, coloured by the cell's composite reflectivity
 *   tops    — the top of the rain: one smooth lit surface at the 18 dBZ echo top, coloured by composite reflectivity, meeting the
 *             ground at the rain's edge (fetch_radar3d.py tops images)
 *   volume  — the storm volume: MRMS's 3D reflectivity mosaic at 23 altitudes, 0.5 to 14 km above sea level (fetch_radar3d.py),
 *             stacked at their heights, so a thunderstorm stands as a tower and steady rain as a low layer
 *   prisms  — what the 3D view drew before (hex prisms at each cell's echo top, four flat colours); kept to compare
 *
 * All of them sit over the flat radar, which the 3D view draws without a depth test (it lies at sea level and the lifted relief
 * would hide it). MRMS reaches 60 W: east of that the flat radar still shows (Environment Canada, then the model estimate) with
 * nothing above it.
 *
 * ?r3dsrc=demo shows a past storm instead (public/cache/radar3d-demo: 2026-07-28 19:30Z, the summer's largest area of 50 dBZ
 * cores over New England), with that scan's own flat radar under it, so the looks can be compared on thunderstorms.
 */
import { useEffect, useState } from "react";
import { BitmapLayer, ColumnLayer } from "@deck.gl/layers";
import { TerrainLayer } from "@deck.gl/geo-layers";
import type { Layer } from "@deck.gl/core";
import { CACHE_BASE } from "@/lib/cache";
import type { StormCell } from "@/lib/useStorms";

export type Radar3dMode = "shafts" | "tops" | "volume" | "prisms";
export const RADAR3D_MODES: readonly Radar3dMode[] = ["shafts", "tops", "volume", "prisms"];
export const RADAR3D_WORD: Record<Radar3dMode, string> = { shafts: "Rain shafts", tops: "Top of the rain", volume: "Storm volume", prisms: "Prisms (before)" };

export interface Radar3dData {
  validTime: number;
  bounds: [number, number, number, number];
  levels: Array<{ km: number; url: string }>;
  tops: { height: string; color: string } | null;
  /** the same scan's 0.05 degree cells: [lon, lat, 18 dBZ echo top m, composite dBZ] */
  cells: StormCell[];
  /** the same scan's composite as the flat radar draws it (Web Mercator rows over bounds) */
  ground: string | null;
}

/** a live volume older than this is not drawn (its updater has stopped); the demo storm is never stale */
export const RADAR3D_STALE_MIN = 20;

/** The newest volume (public/cache/{folder}/index.json), re-read every 2 minutes while the 3D radar wants it; null when the
 *  live volume is older than RADAR3D_STALE_MIN. */
export function useRadar3d(enabled: boolean, folder = "radar3d", base: string = CACHE_BASE): Radar3dData | null {
  const [value, setValue] = useState<Radar3dData | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      try {
        const dir = `${base}/${folder}`;
        const r = await fetch(`${dir}/index.json`, { cache: "no-cache" });
        if (!r.ok) throw Error(String(r.status));
        const j = await r.json();
        const t = Date.parse(j.valid_time);
        if (!Number.isFinite(t) || !Array.isArray(j.levels) || !Array.isArray(j.bounds)) throw Error("radar3d index invalid");
        if (folder === "radar3d" && (Date.now() - t) / 60_000 > RADAR3D_STALE_MIN) throw Error("radar3d stale");
        let cells: StormCell[] = [];
        if (j.cells) {
          const c = await fetch(`${dir}/${j.cells}`, { cache: "no-cache" });
          if (c.ok) cells = ((await c.json()) as number[][]).filter((x) => x.length === 4 && x.every(Number.isFinite)).map((x) => ({ position: [x[0], x[1]], topM: x[2], dbz: x[3] }));
        }
        if (live) setValue({ validTime: t, bounds: j.bounds, levels: j.levels.map((l: { km: number; file: string }) => ({ km: l.km, url: `${dir}/${l.file}` })),
          tops: j.tops ? { height: `${dir}/${j.tops.height}`, color: `${dir}/${j.tops.color}` } : null, cells, ground: j.ground ? `${dir}/${j.ground}` : null });
      } catch { if (live) setValue(null); }
    };
    load();
    const id = window.setInterval(load, 120_000);
    return () => { live = false; window.clearInterval(id); };
  }, [enabled, folder, base]);
  return value;
}

/** The radar key's rain ramp ([dBZ, hex] stops) as a colour lookup. */
export function rampColor(stops: ReadonlyArray<[number, string]>, dbz: number): [number, number, number] {
  const rgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  if (!stops.length) return [90, 230, 130];
  if (dbz <= stops[0][0]) return rgb(stops[0][1]);
  for (let i = 1; i < stops.length; i++) {
    if (dbz <= stops[i][0]) {
      const [a, b] = [rgb(stops[i - 1][1]), rgb(stops[i][1])], f = (dbz - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
      return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * f)) as [number, number, number];
    }
  }
  return rgb(stops[stops.length - 1][1]);
}

/** One vertical scale for the relief and the rain while the 3D radar shows: the relief's own exaggeration, capped here (at its
 *  6× overview, a 12 km thunderstorm drew 72 km tall and walled off the view; the cap keeps storms and hills in proportion). */
export const RADAR3D_MAX_LIFT = 2.5;

const zScale = (s: number) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
/** see-through layers: blended, never writing depth (so the flat radar and each other show through), still hidden by the relief */
const SEE_THROUGH = { depthWriteEnabled: false, depthCompare: "less-equal" } as const;
const SHAFT_SEGMENTS = [0.55, 0.38, 0.25, 0.15, 0.08];   // alpha per fifth of the shaft, ground → echo top

interface Args {
  mode: Radar3dMode;
  /** relief exaggeration × tilt (MarineMap's waterZ): metres up are drawn this many times taller */
  exag: number;
  /** the live storm cells (fetch_storms.py) for the prisms; the other looks use the volume's own cells */
  storms: StormCell[] | null;
  vol: Radar3dData | null;
  /** the flat radar key's rain ramp */
  ramp: ReadonlyArray<[number, string]>;
}

type Seg = { p: [number, number, number]; h: number; c: [number, number, number, number] };

export function radar3dLayers({ mode, exag, storms, vol, ramp }: Args): Layer[] {
  if (exag <= 0) return [];
  if (mode === "prisms") {
    const cells = storms?.length ? storms : vol?.cells;
    if (!cells?.length) return [];
    const toon = (dbz: number): [number, number, number, number] => dbz >= 50 ? [255, 70, 60, 200] : dbz >= 40 ? [255, 150, 40, 190] : dbz >= 30 ? [250, 225, 70, 180] : [90, 230, 130, 165];
    return [new ColumnLayer<StormCell>({ id: "storm-columns", data: cells, getPosition: (d) => d.position, radius: 2300, diskResolution: 6,
      extruded: true, getElevation: (d) => d.topM, elevationScale: 1, getFillColor: (d) => toon(d.dbz), stroked: false,
      material: { ambient: 0.5, diffuse: 0.6, shininess: 20, specularColor: [80, 80, 80] }, opacity: 0.9, pickable: false, parameters: { depthCompare: "less-equal" } })];
  }
  if (mode === "shafts") {
    if (!vol?.cells.length) return [];
    const segs: Seg[] = [];
    for (const s of vol.cells) {
      const [r, g, b] = rampColor(ramp, s.dbz), top = s.topM * exag, n = SHAFT_SEGMENTS.length;
      // stronger cells glow a little more; every shaft keeps the ramp's own colour
      const k = 0.75 + 0.25 * Math.min(1, Math.max(0, (s.dbz - 18) / 32));
      SHAFT_SEGMENTS.forEach((a, j) => segs.push({ p: [s.position[0], s.position[1], (top * j) / n], h: top / n, c: [r, g, b, Math.round(255 * a * k)] }));
    }
    return [new ColumnLayer<Seg>({ id: "radar3d-shafts", data: segs, getPosition: (d) => d.p, getElevation: (d) => d.h, elevationScale: 1, radius: 2700, diskResolution: 14,
      extruded: true, getFillColor: (d) => d.c, stroked: false, material: false, pickable: false, parameters: SEE_THROUGH })];
  }
  if (mode === "tops") {
    if (!vol?.tops) return [];
    const [w, s, e, n] = vol.bounds;
    return [new TerrainLayer({ id: "radar3d-tops", elevationData: vol.tops.height, texture: vol.tops.color, bounds: [w, s, e, n],
      // decimetres in R*256 + G; empty ground sits 400 m under sea level so it never covers the map
      elevationDecoder: { rScaler: 2560, gScaler: 10, bScaler: 0, offset: -400 }, meshMaxError: 60, modelMatrix: zScale(exag),
      material: { ambient: 0.62, diffuse: 0.55, shininess: 24, specularColor: [70, 70, 70] }, opacity: 0.9, pickable: false })];
  }
  // volume: bottom slice first, each laid flat at its altitude over the radar's own bounds
  if (!vol?.levels.length) return [];
  const [w, s, e, n] = vol.bounds;
  return vol.levels.map((l, i) => {
    const z = l.km * 1000 * exag;
    return new BitmapLayer({ id: `radar3d-vol-${i}`, image: l.url, bounds: [[w, s, z], [w, n, z], [e, n, z], [e, s, z]], opacity: 0.6, pickable: false,
      textureParameters: { minFilter: "linear", magFilter: "linear" }, parameters: SEE_THROUGH });
  });
}
