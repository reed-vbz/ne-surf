"use client";
/**
 * The radar in the 3D view: storm tops. Reed picked them on 2026-10-14 from two rounds of looks ("I like the top of rain"), then on
 * 2026-10-15 asked for no lines on them and for snow to look in 3D as it does on the flat radar.
 *
 * One surface at each storm's echo top, as workers/nesurf/fetch_radar3d.py reads it from NOAA MRMS's 3D mosaic (18 dBZ in rain, 11
 * in snow and sleet; only rain that rises unbroken from near the ground, and only where a beam reaches low enough to measure it),
 * coloured as the flat radar colours the same place: rain cloud white until it is heavy, then the key from its yellow up; snow,
 * mix and ice in their own keys. A west-south-west sun is baked into its picture (the towers cast soft shadows; heavy cores keep
 * their colour in them). Solid over the measured tops; its edge, which is not measured, is glass fading to the ground. The tallest
 * tops are labelled in feet.
 *
 * It stands at the 3D relief's vertical exaggeration capped at RADAR3D_MAX_LIFT (the relief takes the same cap), so storms and
 * mountains share one scale, over the flat radar, which the 3D view draws without a depth test (it lies at sea level and the
 * lifted relief would hide it), and only while the flat radar shows the 3D scan's own time (MarineMap): the volume is one scan,
 * never stood over an earlier frame or the forecast. MRMS reaches 60 W: east of that the flat radar still shows (Environment
 * Canada, then the model estimate) with nothing above it.
 *
 * In development, ?r3dsrc=demo shows a past thunderstorm instead (public/cache/radar3d-demo: 2026-07-28 19:30Z) and ?r3dsrc=snow
 * a past snowstorm (public/cache/radar3d-snow: 2026-01-26 03:00Z), each over that scan's own flat radar.
 */
import { useEffect, useState } from "react";
import { TextLayer } from "@deck.gl/layers";
import { TerrainLayer } from "@deck.gl/geo-layers";
import { LayerExtension, type Layer } from "@deck.gl/core";
import { CACHE_BASE } from "@/lib/cache";

export interface Radar3dData {
  validTime: number;
  bounds: [number, number, number, number];
  /** the storm tops (fetch_radar3d.storm_tops): height image and lit colour picture */
  tops: { height: string; color: string };
  /** a past scan's own flat radar picture (the demos; Web Mercator rows over bounds) */
  ground: string | null;
  /** the tallest storms' tops: [lon, lat, m] (fetch_radar3d.tallest) */
  tallest: Array<[number, number, number]>;
}

export interface Radar3dFeed {
  vol: Radar3dData | null;
  /** the newest live scan's time when it is older than RADAR3D_STALE_MIN (its updater has stopped): nothing is drawn, the map says so */
  staleAt: number | null;
  /** no volume could be read (none published yet, or the network): the map says the 3D radar is unavailable */
  failed: boolean;
}

/** a live volume older than this is not drawn; the demo storms are never stale */
export const RADAR3D_STALE_MIN = 20;
/** the 3D scan stands over a flat radar frame this close to it in time, and over no other */
export const RADAR3D_SYNC_MS = 10 * 60_000;

/** The worker's index (fetch_radar3d.publish) as the map uses it, its files under `dir`; null when it is not a storm-tops index. */
export function parseRadar3dIndex(j: unknown, dir: string): Radar3dData | null {
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  const t = typeof o.valid_time === "string" ? Date.parse(o.valid_time) : NaN;
  const b = o.bounds, tops = o.tops as Record<string, unknown> | null | undefined;
  if (!Number.isFinite(t) || !Array.isArray(b) || b.length !== 4 || !b.every((x) => Number.isFinite(x))) return null;
  if (!tops || typeof tops !== "object" || typeof tops.height !== "string" || typeof tops.color !== "string") return null;
  const tallest = Array.isArray(o.tallest)
    ? (o.tallest as unknown[]).filter((x): x is [number, number, number] => Array.isArray(x) && x.length === 3 && x.every((v) => Number.isFinite(v)))
    : [];
  return { validTime: t, bounds: b as [number, number, number, number], tops: { height: `${dir}/${tops.height}`, color: `${dir}/${tops.color}` },
    ground: typeof o.ground === "string" ? `${dir}/${o.ground}` : null, tallest };
}

/** The newest volume ({base}/{folder}/index.json), re-read every 2 minutes while the 3D radar wants it. */
export function useRadar3d(enabled: boolean, folder = "radar3d", base: string = CACHE_BASE): Radar3dFeed {
  const [feed, setFeed] = useState<Radar3dFeed>({ vol: null, staleAt: null, failed: false });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      try {
        const dir = `${base}/${folder}`;
        const r = await fetch(`${dir}/index.json`, { cache: "no-cache" });
        if (!r.ok) throw Error(String(r.status));
        const vol = parseRadar3dIndex(await r.json(), dir);
        if (!vol) throw Error("radar3d index invalid");
        if (folder === "radar3d" && (Date.now() - vol.validTime) / 60_000 > RADAR3D_STALE_MIN) { if (live) setFeed({ vol: null, staleAt: vol.validTime, failed: false }); return; }
        // the same scan re-read keeps its object, so nothing downstream rebuilds (the surface's pictures load once per scan)
        if (live) setFeed((f) => (f.vol && f.vol.validTime === vol.validTime && f.vol.tops.color === vol.tops.color ? f : { vol, staleAt: null, failed: false }));
      } catch {
        // a missed re-read keeps the scan on screen (the map's time check retires it as the flat radar moves on)
        if (live) setFeed((f) => (f.vol ? f : { vol: null, staleAt: null, failed: true }));
      }
    };
    load();
    const id = window.setInterval(load, 120_000);
    return () => { live = false; window.clearInterval(id); };
  }, [enabled, folder, base]);
  return feed;
}

/** One vertical scale for the relief and the rain while the 3D radar shows: the relief's own exaggeration, capped here (at its
 *  6× overview, a 12 km thunderstorm drew 72 km tall and walled off the view; the cap keeps storms and hills in proportion). */
export const RADAR3D_MAX_LIFT = 2.5;

const zScale = (s: number) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
/** see-through layers: blended, never writing depth (so the flat radar shows through), still hidden by the relief */
const SEE_THROUGH = { depthWriteEnabled: false, depthCompare: "less-equal" } as const;
/** a material that leaves a picture's colours as they are (deck's default light: white ambient at 1): `material: false` does not
 *  turn deck 9's lighting off (luma's phong module falls back to its default material) */
const UNLIT = { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] as [number, number, number] };

/** Draws only a picture's solid texels (alpha 255: the measured tops) or only the rest (their edge), so one surface can be drawn
 *  twice: solid and writing depth, then as glass that does not (a see-through edge drawn with depth writes hides whatever of the
 *  surface is drawn after it, behind it). */
class AlphaSplit extends LayerExtension<{ solid: boolean }> {
  static extensionName = "AlphaSplit";
  getShaders(this: Layer, ext: AlphaSplit) {
    return { inject: { "fs:DECKGL_FILTER_COLOR": ext.opts.solid ? "if (color.a < 0.99) discard;" : "if (color.a >= 0.99 || color.a < 0.004) discard;" } };
  }
}
const TOPS_SOLID = [new AlphaSplit({ solid: true })], TOPS_GLASS = [new AlphaSplit({ solid: false })];
/** metres = decimetres (R*256 + G) - 400: tops are stored 400 m up, so where there is none the surface sits under the map. One
 *  object for good: TerrainLayer reloads its heights whenever the decoder (or bounds) is a new object, and the map rebuilds its
 *  layers every frame (a new literal here re-fetched and re-meshed the height picture each frame) */
const TOPS_DECODER = { rScaler: 2560, gScaler: 10, bScaler: 0, offset: -400 };

/** The storm tops at `exag` (metres up drawn this many times taller: MarineMap's relief lift) and their tallest tops' labels. */
export function radar3dLayers(vol: Radar3dData | null, exag: number): Layer[] {
  if (exag <= 0 || !vol) return [];
  // the volume's own bounds array (the same object while the scan is: see TOPS_DECODER)
  const surface = (id: string, extensions: AlphaSplit[], parameters: object) => new TerrainLayer({ id, elevationData: vol.tops.height, texture: vol.tops.color,
    bounds: vol.bounds, elevationDecoder: TOPS_DECODER, meshMaxError: 25, modelMatrix: zScale(exag),
    // the light is in the picture (fetch_radar3d.tops_light: sun, sky, shadows); deck's would light each triangle flat
    material: UNLIT, pickable: false, extensions, parameters });
  // the measured tops solid, then the edge as glass over them
  const out: Layer[] = [surface("radar3d-tops", TOPS_SOLID, { depthCompare: "less-equal" }), surface("radar3d-tops-edge", TOPS_GLASS, SEE_THROUGH)];
  const labels = topLabels(vol.tallest, exag);
  if (labels) out.push(labels);
  return out;
}

/** The tallest storms' tops (the worker picks them: 8 km or more, the tallest 6, 60 km apart), in feet, rounded to the thousand. */
function topLabels(tallest: Array<[number, number, number]>, exag: number): Layer | null {
  if (!tallest.length) return null;
  return new TextLayer<[number, number, number]>({ id: "radar3d-top-ft", data: tallest, pickable: false,
    getPosition: (c) => [c[0], c[1], c[2] * exag], getText: (c) => `${Math.round((c[2] * 3.28084) / 1000)},000 ft`,
    getSize: 12, getColor: [255, 255, 255, 240], getPixelOffset: [0, -10], getAlignmentBaseline: "bottom",
    fontFamily: "Barlow, system-ui, sans-serif", fontWeight: 700, fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 }, outlineWidth: 3.2, outlineColor: [10, 22, 30, 235],
    parameters: { depthCompare: "always" } });
}
