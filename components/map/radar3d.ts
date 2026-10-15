"use client";
/**
 * The radar in the 3D view (Reed 2026-10-14: "the 3d view for the radar makes a weird view of the radar. I want cool options that
 * are accurate"; then, after the first three: "I want other options for this"). Every look is drawn from what NOAA MRMS measures
 * (workers/nesurf/fetch_radar3d.py), in the flat radar's own colours, at the 3D relief's vertical exaggeration capped at
 * RADAR3D_MAX_LIFT (the relief takes the same cap) so storms and mountains share one scale:
 *
 *   cores    — storm cores: the surfaces where the 3D reflectivity reaches 36 (the key's yellow), 45 (orange) and 50 dBZ (red),
 *              nested, the outer ones see-through, as a storm chaser's volume viewer draws them. Lighter rain stays on the flat radar
 *   curtain  — a vertical cut through the 3D mosaic across the middle of the open map, facing the camera: a storm's anatomy (the
 *              rain shaft, the core aloft, the anvil) as a meteorologist's cross-section. Drag the map to cut another storm
 *   scan     — one height at a time: the mosaic's level sweeping from the ground to the highest echo and back (a CAPPI, the
 *              radar's own constant-altitude map), the flat radar dimmed under it
 *   rings    — the outline of rain (20 dBZ), heavy rain (36) and intense rain (50) at every kilometre of height, stacked: the storm
 *              as a see-through contour model
 *   cloud    — one point for each 3 km × 3 km × 0.5 km cell of the mosaic holding rain, at its height, coloured by its reflectivity
 *   shafts   — rain shafts: a soft column at each 5 km storm cell from the ground to its 18 dBZ echo top
 *   tops     — storm tops: one surface at each storm's 18 dBZ echo top (as the worker reads it from the 3D mosaic: only rain that
 *              rises unbroken from near the ground, only where a beam reaches low enough to measure it), cloud white, in the key's
 *              colours where the rain under it is heavy (its yellow and up), lit by a west-south-west sun (the towers cast soft
 *              shadows; the cores keep their colour in them, so they glow), with a line every 10,000 ft from 20,000. Solid over
 *              the measured tops; its edge, which is not measured, is glass fading to the ground
 *   volume   — the storm volume: the mosaic's levels stacked, light rain faded so the cores show
 *   prisms   — what the 3D view drew first (hex prisms at each cell's echo top, four flat colours); kept to compare
 *
 * Over the tallest storms (where the rain, in the mosaic's 3 km cells, reaches 8 km before it falls below 18 dBZ: the worker's
 * `tallest`) a label gives the top in feet. All of it sits over the flat
 * radar, which the 3D view draws without a depth test (it lies at sea level and the lifted relief would hide it), and only while
 * the flat radar shows the 3D scan's own time (MarineMap): the volume is one scan, never stood over an earlier frame or the forecast.
 * MRMS reaches 60 W: east of that the flat radar still shows (Environment Canada, then the model estimate) with nothing above it.
 *
 * ?r3dsrc=demo shows a past storm instead (public/cache/radar3d-demo: 2026-07-28 19:30Z, the summer's largest area of 50 dBZ
 * cores over New England), with that scan's own flat radar under it, so the looks can be compared on thunderstorms.
 */
import { useEffect, useState } from "react";
import { BitmapLayer, ColumnLayer, LineLayer, PathLayer, PointCloudLayer, TextLayer } from "@deck.gl/layers";
import { TerrainLayer } from "@deck.gl/geo-layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { LayerExtension, type Layer } from "@deck.gl/core";
import { CACHE_BASE } from "@/lib/cache";
import type { StormCell } from "@/lib/useStorms";

export type Radar3dMode = "cores" | "curtain" | "scan" | "rings" | "cloud" | "shafts" | "tops" | "volume" | "prisms";
export const RADAR3D_MODES: readonly Radar3dMode[] = ["tops", "cores", "curtain", "scan", "rings", "cloud", "shafts", "volume", "prisms"];
/** the current looks (2026-10-14's second round, and the storm tops rebuilt after Reed picked the first round's "top of the rain");
 *  the switch shows them first, then a divider, then the rest of the first round */
export const RADAR3D_NEW: ReadonlySet<Radar3dMode> = new Set<Radar3dMode>(["tops", "cores", "curtain", "scan", "rings", "cloud"]);
export const RADAR3D_WORD: Record<Radar3dMode, string> = {
  tops: "Storm tops", cores: "Storm cores", curtain: "Curtain", scan: "Height scan", rings: "Contour rings", cloud: "Rain cloud",
  shafts: "Rain shafts", volume: "Storm volume", prisms: "Prisms (before)",
};
/** one line under the switch: what the look shows (the scan writes its height there instead, as it moves) */
export const RADAR3D_HINT: Record<Radar3dMode, string> = {
  cores: "Where the rain reaches heavy (yellow), very heavy (orange) and intense (red), at its measured height",
  curtain: "A cut through the rain across the middle of the map. Drag the map to slice a storm",
  scan: "The rain at one height at a time, from the ground to the highest echo",
  rings: "The rain's outline at every kilometre of height",
  cloud: "One point for each 3 km cell of rain, at its height",
  shafts: "Each storm cell from the ground to the top of its echo",
  tops: "The top of each storm the radar sees (18 dBZ), coloured where the rain under it is heavy · lines at 20,000, 30,000, 40,000 ft…",
  volume: "Every measured height stacked, light rain faded",
  prisms: "The first 3D look, kept to compare",
};
/** how much of the flat radar shows under a look (the scan dims it so the moving level stands out; the cores and the cloud a little) */
export const RADAR3D_GROUND: Partial<Record<Radar3dMode, number>> = { scan: 0.35, cores: 0.75, cloud: 0.6 };

/** the shells', rings' and cube's quantisation box: west, south, east, north, metres from, metres to */
type Box6 = [number, number, number, number, number, number];

export interface Radar3dData {
  validTime: number;
  bounds: [number, number, number, number];
  levels: Array<{ km: number; url: string }>;
  /** the storm tops (fetch_radar3d.storm_tops): height image, lit colour picture, and the 10,000 ft lines (segments over `box`) */
  tops: { height: string; color: string; lines: { url: string; groups: Array<{ ft: number; m: number; start: number; count: number }> } | null } | null;
  /** the same scan's 0.05 degree cells: [lon, lat, 18 dBZ echo top m, composite dBZ] */
  cells: StormCell[];
  /** the same scan's composite as the flat radar draws it (Web Mercator rows over bounds) */
  ground: string | null;
  box: Box6 | null;
  shells: Array<{ dbz: number; url: string; vertices: number; triangles: number }>;
  rings: { url: string; groups: Array<{ km: number; dbz: number; start: number; count: number }> } | null;
  cube: { url: string; levelsKm: number[]; rows: number; cols: number; north: number; west: number; res: number; perDb: number } | null;
  /** the tallest storms' tops: [lon, lat, m] (fetch_radar3d.tallest) */
  tallest: Array<[number, number, number]>;
}

export interface Radar3dFeed {
  vol: Radar3dData | null;
  /** the newest live scan's time when it is older than RADAR3D_STALE_MIN (its updater has stopped): nothing is drawn, the switch says so */
  staleAt: number | null;
}

/** a live volume older than this is not drawn; the demo storm is never stale */
export const RADAR3D_STALE_MIN = 20;
/** the 3D scan stands over a flat radar frame this close to it in time, and over no other */
export const RADAR3D_SYNC_MS = 10 * 60_000;

/** The newest volume (public/cache/{folder}/index.json), re-read every 2 minutes while the 3D radar wants it. */
export function useRadar3d(enabled: boolean, folder = "radar3d", base: string = CACHE_BASE): Radar3dFeed {
  const [feed, setFeed] = useState<Radar3dFeed>({ vol: null, staleAt: null });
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
        if (folder === "radar3d" && (Date.now() - t) / 60_000 > RADAR3D_STALE_MIN) { if (live) setFeed({ vol: null, staleAt: t }); return; }
        let cells: StormCell[] = [];
        if (j.cells) {
          const c = await fetch(`${dir}/${j.cells}`, { cache: "no-cache" });
          if (c.ok) cells = ((await c.json()) as number[][]).filter((x) => x.length === 4 && x.every(Number.isFinite)).map((x) => ({ position: [x[0], x[1]], topM: x[2], dbz: x[3] }));
        }
        const cube = j.cube && Array.isArray(j.cube.levels_km) ? { url: `${dir}/${j.cube.file}`, levelsKm: j.cube.levels_km as number[], rows: j.cube.rows, cols: j.cube.cols,
          north: j.cube.north, west: j.cube.west, res: j.cube.res, perDb: j.cube.per_db } : null;
        const vol: Radar3dData = { validTime: t, bounds: j.bounds, levels: j.levels.map((l: { km: number; file: string }) => ({ km: l.km, url: `${dir}/${l.file}` })),
          tops: j.tops ? { height: `${dir}/${j.tops.height}`, color: `${dir}/${j.tops.color}`,
            lines: j.tops.lines?.file ? { url: `${dir}/${j.tops.lines.file}`, groups: j.tops.lines.groups } : null } : null, cells, ground: j.ground ? `${dir}/${j.ground}` : null,
          box: Array.isArray(j.box) && j.box.length === 6 ? (j.box as Box6) : null,
          shells: Array.isArray(j.shells) ? j.shells.map((s: { dbz: number; file: string; vertices: number; triangles: number }) => ({ dbz: s.dbz, url: `${dir}/${s.file}`, vertices: s.vertices, triangles: s.triangles })) : [],
          rings: j.rings?.file ? { url: `${dir}/${j.rings.file}`, groups: j.rings.groups } : null, cube,
          tallest: Array.isArray(j.tallest) ? (j.tallest as number[][]).filter((x) => x.length === 3 && x.every(Number.isFinite)) as Array<[number, number, number]> : [] };
        // the same scan re-read keeps its object, so nothing downstream rebuilds
        if (live) setFeed((f) => (f.vol && f.vol.validTime === t && f.vol.cube?.url === cube?.url ? f : { vol, staleAt: null }));
      } catch { if (live) setFeed({ vol: null, staleAt: null }); }
    };
    load();
    const id = window.setInterval(load, 120_000);
    return () => { live = false; window.clearInterval(id); };
  }, [enabled, folder, base]);
  return feed;
}

// ---- the second round's data: shells, rings and the cube, fetched only for the look that draws them -------------------------

export interface Radar3dMesh {
  attributes: { positions: { value: Float32Array; size: 3 }; normals: { value: Float32Array; size: 3 } };
  indices: { value: Uint32Array; size: 1 };
}
export interface Radar3dRings { dbz: number; length: number; src: Float32Array; tgt: Float32Array }
export interface Radar3dCube {
  /** grey per cell: level by level from the lowest, each `rows` (north first) × `cols`; dBZ = grey / perDb, 0 = none */
  data: Uint8Array;
  levelsKm: number[]; rows: number; cols: number; north: number; west: number; res: number; perDb: number;
  /** the highest level holding 15 dBZ or more (-1: none), and the rows and columns any level's rain spans */
  topLevel: number; span: { r0: number; r1: number; c0: number; c1: number } | null;
}
export interface Radar3dParts {
  shells: Array<{ dbz: number; mesh: Radar3dMesh }> | null; rings: Radar3dRings[] | null; cube: Radar3dCube | null;
  /** the storm tops' height lines, all of them (drawn when they arrive: the surface does not wait for them) */
  topLines: Radar3dRings | null;
}

async function gunzipped(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok || !r.body) throw Error(`${url}: ${r.status}`);
  return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

/** A shell file (fetch_radar3d.cube_products): uint16 positions over the box, int8 normals, uint32 triangles. */
export function decodeShell(buf: ArrayBuffer, nv: number, nt: number, box: Box6): Radar3dMesh {
  const q = new Uint16Array(buf, 0, nv * 3), n8 = new Int8Array(buf, nv * 6, nv * 3);
  const off = nv * 9 + ((4 - ((nv * 9) % 4)) % 4);
  const [w, s, e, n, z0, z1] = box;
  const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3);
  // deck turns normals by the layer's model matrix (z × the lift) where lighting wants z ÷ the lift: stored z ÷ lift², they come out
  // right at the cap (the 3D view's usual lift with the radar on) and near enough below it
  const kz = 1 / (RADAR3D_MAX_LIFT * RADAR3D_MAX_LIFT);
  for (let i = 0; i < nv; i++) {
    const o = 3 * i;
    positions[o] = w + (q[o] / 65535) * (e - w); positions[o + 1] = s + (q[o + 1] / 65535) * (n - s); positions[o + 2] = z0 + (q[o + 2] / 65535) * (z1 - z0);
    const x = n8[o] / 127, y = n8[o + 1] / 127, z = (n8[o + 2] / 127) * kz, l = Math.hypot(x, y, z) || 1;
    normals[o] = x / l; normals[o + 1] = y / l; normals[o + 2] = z / l;
  }
  return { attributes: { positions: { value: positions, size: 3 }, normals: { value: normals, size: 3 } }, indices: { value: new Uint32Array(buf, off, nt * 3), size: 1 } };
}

/** The rings file: uint16 segments over the box, grouped by height and threshold → one set of segments per threshold. */
export function decodeRings(buf: ArrayBuffer, groups: Array<{ km: number; dbz: number; start: number; count: number }>, box: Box6): Radar3dRings[] {
  const q = new Uint16Array(buf), [w, s, e, n] = box;
  const out: Radar3dRings[] = [];
  for (const dbz of [...new Set(groups.map((g) => g.dbz))].sort((a, b) => a - b)) {
    const gs = groups.filter((g) => g.dbz === dbz), length = gs.reduce((a, g) => a + g.count, 0);
    const src = new Float32Array(length * 3), tgt = new Float32Array(length * 3);
    let o = 0;
    for (const g of gs) {
      for (let k = g.start; k < g.start + g.count; k++, o += 3) {
        src[o] = w + (q[4 * k] / 65535) * (e - w); src[o + 1] = s + (q[4 * k + 1] / 65535) * (n - s); src[o + 2] = g.km * 1000;
        tgt[o] = w + (q[4 * k + 2] / 65535) * (e - w); tgt[o + 1] = s + (q[4 * k + 3] / 65535) * (n - s); tgt[o + 2] = g.km * 1000;
      }
    }
    out.push({ dbz, length, src, tgt });
  }
  return out;
}

/** The cube picture's grey cells (one per pixel), plus where its rain is. */
export function cubeFrom(data: Uint8Array, spec: NonNullable<Radar3dData["cube"]>): Radar3dCube {
  const { rows: R, cols: C, levelsKm, perDb } = spec;
  let topLevel = -1, r0 = R, r1 = -1, c0 = C, c1 = -1;
  const lit = 15 * perDb;
  for (let k = 0; k < levelsKm.length; k++) {
    for (let r = 0; r < R; r++) {
      const row = (k * R + r) * C;
      for (let c = 0; c < C; c++) {
        const v = data[row + c];
        if (!v) continue;
        if (r < r0) r0 = r; if (r > r1) r1 = r; if (c < c0) c0 = c; if (c > c1) c1 = c;
        if (v >= lit && k > topLevel) topLevel = k;
      }
    }
  }
  return { data, levelsKm, rows: R, cols: C, north: spec.north, west: spec.west, res: spec.res, perDb, topLevel, span: r1 < 0 ? null : { r0, r1, c0, c1 } };
}

async function loadCube(spec: NonNullable<Radar3dData["cube"]>): Promise<Radar3dCube> {
  const r = await fetch(spec.url);
  if (!r.ok) throw Error(`${spec.url}: ${r.status}`);
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const H = spec.rows * spec.levelsKm.length;
  const cv = document.createElement("canvas"); cv.width = spec.cols; cv.height = H;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error("no 2d canvas");
  ctx.drawImage(bmp, 0, 0); bmp.close();
  const px = ctx.getImageData(0, 0, spec.cols, H).data;
  cv.width = cv.height = 0;
  const data = new Uint8Array(spec.cols * H);
  for (let i = 0; i < data.length; i++) data[i] = px[4 * i];
  return cubeFrom(data, spec);
}

const NEEDS: Record<Radar3dMode, "shells" | "rings" | "cube" | null> = { cores: "shells", rings: "rings", curtain: "cube", scan: "cube", cloud: "cube", shafts: null, tops: null, volume: null, prisms: null };

function usePart<T>(spec: string | null, load: (spec: string) => Promise<T>): T | null {
  const [got, setGot] = useState<{ spec: string; value: T } | null>(null);
  useEffect(() => {
    if (!spec) return;
    let live = true;
    load(spec).then((value) => { if (live) setGot({ spec, value }); }).catch(() => { /* the look draws nothing over the flat radar */ });
    return () => { live = false; };
  }, [spec, load]);
  return got && got.spec === spec ? got.value : null;
}

const loadShells = async (spec: string) => {
  const { shells, box } = JSON.parse(spec) as { shells: Radar3dData["shells"]; box: Box6 };
  return Promise.all(shells.filter((s) => s.triangles > 0).map(async (s) => ({ dbz: s.dbz, mesh: decodeShell(await gunzipped(s.url), s.vertices, s.triangles, box) })));
};
const loadRings = async (spec: string) => {
  const { rings, box } = JSON.parse(spec) as { rings: NonNullable<Radar3dData["rings"]>; box: Box6 };
  return decodeRings(await gunzipped(rings.url), rings.groups, box);
};
const loadCubeSpec = (spec: string) => loadCube(JSON.parse(spec));
/** the height lines sit this far over their height, so the surface under them never covers them (m, before the lift) */
const TOP_LINE_LIFT_M = 150;
const loadTopLines = async (spec: string) => {
  const { lines, box } = JSON.parse(spec) as { lines: NonNullable<NonNullable<Radar3dData["tops"]>["lines"]>; box: Box6 };
  // the rings' file layout: one set, each group at its height
  return decodeRings(await gunzipped(lines.url), lines.groups.map((g) => ({ km: (g.m + TOP_LINE_LIFT_M) / 1000, dbz: 0, start: g.start, count: g.count })), box)[0] ?? null;
};

/** true while `mode` waits for a part it draws from */
export function radar3dNeedsParts(mode: Radar3dMode, parts: Radar3dParts): boolean {
  const need = NEEDS[mode];
  return need !== null && parts[need] === null;
}

/** What `mode` draws from beyond the volume's index (nothing for the first round's looks), loaded once per scan. */
export function useRadar3dParts(vol: Radar3dData | null, mode: Radar3dMode): Radar3dParts {
  const need = NEEDS[mode];
  const shells = usePart(need === "shells" && vol?.box ? JSON.stringify({ shells: vol.shells, box: vol.box }) : null, loadShells);
  const rings = usePart(need === "rings" && vol?.box && vol.rings ? JSON.stringify({ rings: vol.rings, box: vol.box }) : null, loadRings);
  const cube = usePart(need === "cube" && vol?.cube ? JSON.stringify(vol.cube) : null, loadCubeSpec);
  const topLines = usePart(mode === "tops" && vol?.box && vol.tops?.lines ? JSON.stringify({ lines: vol.tops.lines, box: vol.box }) : null, loadTopLines);
  return { shells, rings, cube, topLines };
}

// ---- drawing ---------------------------------------------------------------------------------------------------------------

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

/** the flat radar's fade-in (fetch_radar.twc_ramp: nothing at 5 dBZ, then its first five stops' opacities, solid from 16.4) */
const FADE_DBZ = [5, 7.857, 10.714, 13.571, 16.429], FADE_A = [0, 100, 170, 220, 245];
export function rainAlpha(dbz: number): number {
  if (dbz < FADE_DBZ[0]) return 0;
  for (let i = 1; i < FADE_DBZ.length; i++) if (dbz < FADE_DBZ[i]) return FADE_A[i - 1] + ((FADE_A[i] - FADE_A[i - 1]) * (dbz - FADE_DBZ[i - 1])) / (FADE_DBZ[i] - FADE_DBZ[i - 1]);
  return 255;
}

/** grey (dBZ × perDb) → RGBA, as the flat radar colours it */
function lutFor(ramp: ReadonlyArray<[number, string]>, perDb: number, cache: Radar3dCache): Uint8ClampedArray {
  if (cache.lut && cache.lutRamp === ramp && cache.lutPerDb === perDb) return cache.lut;
  const lut = new Uint8ClampedArray(256 * 4);
  for (let g = 1; g < 256; g++) {
    const d = g / perDb, [r, gg, b] = rampColor(ramp, d);
    lut.set([r, gg, b, rainAlpha(d)], 4 * g);
  }
  Object.assign(cache, { lut, lutRamp: ramp, lutPerDb: perDb });
  return lut;
}

/** One vertical scale for the relief and the rain while the 3D radar shows: the relief's own exaggeration, capped here (at its
 *  6× overview, a 12 km thunderstorm drew 72 km tall and walled off the view; the cap keeps storms and hills in proportion). */
export const RADAR3D_MAX_LIFT = 2.5;
const SCAN_S = 10;                         // the height scan's round trip, seconds
const CURTAIN_SHARE = 0.72;                // the curtain spans this share of the open map's width
const CURTAIN_W = 320, CURTAIN_H = 160;    // its picture: samples along it × heights
const CURTAIN_GLASS = [8, 20, 28, 242];    // its sheet where there is no rain: nearly solid (at 215 the flat radar behind it read as part of the cut)
const CLOUD_DBZ = 28;                      // the rain cloud's points: cells of the mosaic at 28 dBZ or more (at 18 the steady rain drew
                                           // as a speckled carpet over everything)…
const CLOUD_MAX = 260_000;                 // …thinned evenly past this many

const zScale = (s: number) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, s, 0, 0, 0, 0, 1]);
/** see-through layers: blended, never writing depth (so the flat radar and each other show through), still hidden by the relief */
const SEE_THROUGH = { depthWriteEnabled: false, depthCompare: "less-equal" } as const;
/** light adds: the cloud glows where its points crowd */
const GLOW = { ...SEE_THROUGH, blend: true, blendColorSrcFactor: "src-alpha", blendColorDstFactor: "one", blendAlphaSrcFactor: "one", blendAlphaDstFactor: "one-minus-src-alpha" } as const;
const SHAFT_SEGMENTS = [0.55, 0.38, 0.25, 0.15, 0.08];   // alpha per fifth of the shaft, ground → echo top
const ONE = [0];
const LINEAR = { minFilter: "linear", magFilter: "linear" } as const;
/** a material that leaves a picture's colours as they are (deck's default light: white ambient at 1): `material: false` does not
 *  turn deck 9's lighting off (luma's phong module falls back to its default material) */
const UNLIT = { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] as [number, number, number] };

/** Draws only a picture's solid texels (alpha 255: the storm tops' measured surface) or only the rest (its edge), so one surface
 *  can be drawn twice: solid and writing depth, then as glass that does not (a see-through edge drawn with depth writes hides
 *  whatever of the surface is drawn after it, behind it). */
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

/** What a map keeps between frames for these layers (MarineMap holds one in a ref). */
export interface Radar3dCache {
  lut?: Uint8ClampedArray; lutRamp?: ReadonlyArray<[number, string]>; lutPerDb?: number;
  curtain?: { key: string; cube: Radar3dCube; image: ImageData; a: [number, number]; b: [number, number] };
  levels?: { cube: Radar3dCube; ramp: ReadonlyArray<[number, string]>; pics: Array<ImageData | undefined> };
  cloud?: { cube: Radar3dCube; ramp: ReadonlyArray<[number, string]>; length: number; positions: Float32Array; colors: Uint8Array };
}

/** The open map's middle and width (MarineMap: the part between its top card and bottom bar), for the curtain. */
export interface Radar3dView { lon: number; lat: number; bearing: number; widthM: number }

interface Args {
  mode: Radar3dMode;
  /** relief exaggeration × tilt (MarineMap's waterZ): metres up are drawn this many times taller */
  exag: number;
  /** the live storm cells (fetch_storms.py) for the prisms; the other looks use the volume's own cells */
  storms: StormCell[] | null;
  vol: Radar3dData | null;
  parts: Radar3dParts;
  /** the flat radar key's rain ramp */
  ramp: ReadonlyArray<[number, string]>;
  /** the map's animation clock, seconds (the scan sweeps with it) */
  t: number;
  view: Radar3dView | null;
  cache: Radar3dCache;
  /** the scan reports the height it shows, km */
  onScan?: (km: number) => void;
}

type Seg = { p: [number, number, number]; h: number; c: [number, number, number, number] };

export function radar3dLayers(a: Args): Layer[] {
  if (a.exag <= 0) return [];
  const body = lookLayers(a);
  const labels = a.mode === "prisms" || !a.vol ? null : topLabels(a.vol.tallest, a.exag);
  return labels ? [...body, labels] : body;
}

function lookLayers({ mode, exag, storms, vol, parts, ramp, t, view, cache, onScan }: Args): Layer[] {
  if (mode === "prisms") {
    const cells = storms?.length ? storms : vol?.cells;
    if (!cells?.length) return [];
    const toon = (dbz: number): [number, number, number, number] => dbz >= 50 ? [255, 70, 60, 200] : dbz >= 40 ? [255, 150, 40, 190] : dbz >= 30 ? [250, 225, 70, 180] : [90, 230, 130, 165];
    return [new ColumnLayer<StormCell>({ id: "storm-columns", data: cells, getPosition: (d) => d.position, radius: 2300, diskResolution: 6,
      extruded: true, getElevation: (d) => d.topM, elevationScale: 1, getFillColor: (d) => toon(d.dbz), stroked: false,
      material: { ambient: 0.5, diffuse: 0.6, shininess: 20, specularColor: [80, 80, 80] }, opacity: 0.9, pickable: false, parameters: { depthCompare: "less-equal" } })];
  }
  if (!vol) return [];
  if (mode === "shafts") {
    if (!vol.cells.length) return [];
    const segs: Seg[] = [];
    for (const s of vol.cells) {
      const [r, g, b] = rampColor(ramp, s.dbz), top = s.topM * exag, n = SHAFT_SEGMENTS.length;
      // stronger cells glow a little more; every shaft keeps the ramp's own colour
      const k = 0.75 + 0.25 * Math.min(1, Math.max(0, (s.dbz - 18) / 32));
      SHAFT_SEGMENTS.forEach((al, j) => segs.push({ p: [s.position[0], s.position[1], (top * j) / n], h: top / n, c: [r, g, b, Math.round(255 * al * k)] }));
    }
    return [new ColumnLayer<Seg>({ id: "radar3d-shafts", data: segs, getPosition: (d) => d.p, getElevation: (d) => d.h, elevationScale: 1, radius: 2700, diskResolution: 14,
      extruded: true, getFillColor: (d) => d.c, stroked: false, material: UNLIT, pickable: false, parameters: SEE_THROUGH })];
  }
  if (mode === "tops") {
    if (!vol.tops) return [];
    // the volume's own bounds array (the same object while the scan is: see TOPS_DECODER)
    const surface = (id: string, extensions: AlphaSplit[], parameters: object) => new TerrainLayer({ id, elevationData: vol.tops!.height, texture: vol.tops!.color,
      bounds: vol.bounds, elevationDecoder: TOPS_DECODER, meshMaxError: 25, modelMatrix: zScale(exag),
      // the light is in the picture (fetch_radar3d.tops_light: sun, sky, shadows); deck's would light each triangle flat
      material: UNLIT, pickable: false, extensions, parameters });
    // the measured tops solid, then the lines on them, then the edge as glass over both
    const out: Layer[] = [surface("radar3d-tops", TOPS_SOLID, { depthCompare: "less-equal" })];
    const tl = parts.topLines;
    if (tl?.length) out.push(new LineLayer({ id: "radar3d-tops-lines",
      data: { length: tl.length, attributes: { getSourcePosition: { value: tl.src, size: 3 }, getTargetPosition: { value: tl.tgt, size: 3 } } } as never,
      // slate, as a map's contours: white lines vanished on the white tops
      getColor: [36, 58, 78, 160], getWidth: 1.2, widthUnits: "pixels", modelMatrix: zScale(exag), pickable: false, parameters: { depthCompare: "less-equal" } }));
    out.push(surface("radar3d-tops-edge", TOPS_GLASS, SEE_THROUGH));
    return out;
  }
  if (mode === "volume") {
    // bottom slice first, each laid flat at its altitude over the radar's own bounds
    if (!vol.levels.length) return [];
    const [w, s, e, n] = vol.bounds;
    return vol.levels.map((l, i) => {
      const z = l.km * 1000 * exag;
      return new BitmapLayer({ id: `radar3d-vol-${i}`, image: l.url, bounds: [[w, s, z], [w, n, z], [e, n, z], [e, s, z]], opacity: 0.6, pickable: false,
        textureParameters: LINEAR, parameters: SEE_THROUGH });
    });
  }
  if (mode === "cores") {
    const shells = parts.shells;
    if (!shells?.length) return [];
    // the innermost first and solid (it writes depth, so the glass around it never shows through it), then outward, see-through;
    // each in the key's colour just above its threshold (36 dBZ sits at the key's step from dark green to yellow)
    const look = (dbz: number) => dbz >= 50 ? { a: 255, glass: false } : dbz >= 45 ? { a: 190, glass: true } : { a: 110, glass: true };
    return [...shells].sort((x, y) => y.dbz - x.dbz).map(({ dbz, mesh }) => {
      const { a, glass } = look(dbz);
      return new SimpleMeshLayer({ id: `radar3d-core-${dbz}`, data: ONE, mesh, _instanced: false, getPosition: () => [0, 0, 0],
        getColor: [...rampColor(ramp, dbz + 2), a], modelMatrix: zScale(exag), pickable: false,
        material: { ambient: 0.55, diffuse: 0.7, shininess: 64, specularColor: [150, 150, 150] }, parameters: glass ? SEE_THROUGH : { depthCompare: "less-equal" } });
    });
  }
  if (mode === "rings") {
    const rs = parts.rings;
    if (!rs?.length) return [];
    const look = (dbz: number) => dbz >= 50 ? { a: 255, w: 2.2 } : dbz >= 36 ? { a: 235, w: 1.6 } : { a: 150, w: 1.1 };
    return rs.map((r) => {
      const { a, w } = look(r.dbz);
      return new LineLayer({ id: `radar3d-rings-${r.dbz}`,
        data: { length: r.length, attributes: { getSourcePosition: { value: r.src, size: 3 }, getTargetPosition: { value: r.tgt, size: 3 } } } as never,
        getColor: [...rampColor(ramp, r.dbz + 2), a], getWidth: w, widthUnits: "pixels", modelMatrix: zScale(exag), pickable: false, parameters: SEE_THROUGH });
    });
  }
  const cube = parts.cube;
  if (!cube?.span) return [];
  if (mode === "scan") {
    if (cube.topLevel < 0) return [];
    const L = cube.levelsKm, lo = L[0], hi = L[Math.min(L.length - 1, cube.topLevel + 1)];   // one level over the highest echo
    const km = lo + (hi - lo) * (0.5 - 0.5 * Math.cos((2 * Math.PI * (t % SCAN_S)) / SCAN_S));
    onScan?.(km);
    let k = 0; while (k < L.length - 2 && L[k + 1] <= km) k++;
    const f = Math.min(1, Math.max(0, (km - L[k]) / (L[k + 1] - L[k])));
    const z = km * 1000 * exag, [w, s, e, n] = levelBounds(cube);
    const pic = (lvl: number) => levelPicture(cube, lvl, ramp, cache);
    // the level under the height, solid, and the one over it fading in as the height nears it
    return [
      new BitmapLayer({ id: "radar3d-scan-a", image: pic(k), bounds: [[w, s, z], [w, n, z], [e, n, z], [e, s, z]], opacity: 0.95, pickable: false, textureParameters: LINEAR, parameters: SEE_THROUGH }),
      new BitmapLayer({ id: "radar3d-scan-b", image: pic(k + 1), bounds: [[w, s, z], [w, n, z], [e, n, z], [e, s, z]], opacity: 0.95 * f, pickable: false, textureParameters: LINEAR, parameters: SEE_THROUGH }),
    ];
  }
  if (mode === "curtain") {
    if (!view) return [];
    const c = curtainPicture(cube, view, ramp, cache);
    const top = curtainTopKm(cube) * 1000 * exag, [a0, a1] = c.a, [b0, b1] = c.b;
    const at = (f: number, z: number): [number, number, number] => [a0 + (b0 - a0) * f, a1 + (b1 - a1) * f, z];
    const marks = [5, 10, 15].filter((km) => km * 1000 * exag < top);
    return [
      new BitmapLayer({ id: "radar3d-curtain", image: c.image, bounds: [[a0, a1, 0], [a0, a1, top], [b0, b1, top], [b0, b1, 0]], opacity: 0.94, pickable: false,
        textureParameters: LINEAR, parameters: SEE_THROUGH }),
      new PathLayer<{ path: [number, number, number][]; c: [number, number, number, number] }>({ id: "radar3d-curtain-frame", pickable: false, widthUnits: "pixels", getWidth: 1,
        data: [{ path: [at(0, 0), at(0, top), at(1, top), at(1, 0), at(0, 0)], c: [235, 245, 250, 150] },
          ...marks.map((km) => ({ path: [at(0, km * 1000 * exag), at(1, km * 1000 * exag)], c: [235, 245, 250, 60] as [number, number, number, number] }))],
        getPath: (d) => d.path, getColor: (d) => d.c, parameters: SEE_THROUGH }),
      new TextLayer<{ p: [number, number, number]; s: string }>({ id: "radar3d-curtain-km", pickable: false, data: marks.map((km) => ({ p: at(0, km * 1000 * exag), s: `${km} km` })),
        getPosition: (d) => d.p, getText: (d) => d.s, getSize: 11, getColor: [235, 245, 250, 230], getTextAnchor: "end", getAlignmentBaseline: "center", getPixelOffset: [-6, 0],
        fontFamily: "Barlow, system-ui, sans-serif", fontWeight: 700, fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 }, outlineWidth: 3, outlineColor: [10, 22, 30, 230],
        parameters: { depthCompare: "always" } }),
    ];
  }
  // cloud
  const p = cloudPoints(cube, ramp, cache);
  if (!p.length) return [];
  return [new PointCloudLayer({ id: "radar3d-cloud", data: { length: p.length, attributes: { getPosition: { value: p.positions, size: 3 }, getColor: { value: p.colors, size: 4 } } } as never,
    pointSize: 2.2, sizeUnits: "pixels", material: UNLIT, modelMatrix: zScale(exag), pickable: false, parameters: GLOW })];
}

/** the scan pictures' corners: the cube's rain span, edge to edge (its rows evenly spaced in Web Mercator, as levelPicture draws them) */
function levelBounds(c: Radar3dCube): [number, number, number, number] {
  const sp = c.span!;
  return [c.west + (sp.c0 - 0.5) * c.res, c.north - (sp.r1 + 0.5) * c.res, c.west + (sp.c1 + 0.5) * c.res, c.north - (sp.r0 - 0.5) * c.res];
}
const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unmerc = (y: number) => ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;

/** One level of the cube over its rain span, softened, rows resampled evenly in Web Mercator so a picture stretched between its
 *  corners lands where the rain is (the cube's rows are even in latitude). */
function levelPicture(c: Radar3dCube, k: number, ramp: ReadonlyArray<[number, string]>, cache: Radar3dCache): ImageData {
  if (cache.levels?.cube !== c || cache.levels.ramp !== ramp) cache.levels = { cube: c, ramp, pics: [] };
  const got = cache.levels.pics[k]; if (got) return got;
  const lut = lutFor(ramp, c.perDb, cache), sp = c.span!, [, s, , n] = levelBounds(c);
  const W = sp.c1 - sp.c0 + 1, H = Math.max(2, Math.round((merc(n) - merc(s)) / ((c.res * Math.PI) / 180)));
  // the level over the span, softened by a [1 2 1] pass each way (about a cell: the 3 km cells drew as squares), then its rows
  // interpolated onto the picture's
  const SH = sp.r1 - sp.r0 + 1, g0 = new Float32Array(W * SH), g1 = new Float32Array(W * SH);
  for (let r = 0; r < SH; r++) { const row = (k * c.rows + sp.r0 + r) * c.cols + sp.c0; for (let i = 0; i < W; i++) g0[r * W + i] = c.data[row + i]; }
  for (let r = 0; r < SH; r++) for (let i = 0; i < W; i++) { const o = r * W + i; g1[o] = (g0[o - (i > 0 ? 1 : 0)] + 2 * g0[o] + g0[o + (i < W - 1 ? 1 : 0)]) / 4; }
  for (let r = 0; r < SH; r++) for (let i = 0; i < W; i++) { const o = r * W + i; g0[o] = (g1[o - (r > 0 ? W : 0)] + 2 * g1[o] + g1[o + (r < SH - 1 ? W : 0)]) / 4; }
  const img = new ImageData(W, H), px = img.data, y0 = merc(n), dy = (merc(n) - merc(s)) / H;
  for (let r = 0; r < H; r++) {
    const fr = Math.min(SH - 1, Math.max(0, (c.north - unmerc(y0 - (r + 0.5) * dy)) / c.res - sp.r0)), ra = Math.min(SH - 2, Math.floor(fr)), f = fr - ra;
    for (let i = 0; i < W; i++) {
      const g = Math.round(SH > 1 ? g0[ra * W + i] * (1 - f) + g0[(ra + 1) * W + i] * f : g0[i]);
      if (g) px.set(lut.subarray(4 * g, 4 * g + 4), 4 * (r * W + i));
    }
  }
  cache.levels.pics[k] = img;
  return img;
}

/** the curtain's height: the next 5 km over the highest echo (15 dBZ), so a day of low rain gets a short sheet; km */
const curtainTopKm = (c: Radar3dCube) => Math.min(c.levelsKm[c.levelsKm.length - 1], 5 * Math.ceil((c.levelsKm[Math.max(0, c.topLevel)] + 0.5) / 5));

/** The curtain: across the open map's middle, square to the camera's bearing, CURTAIN_SHARE of its width; sampled from the cube
 *  (bilinear across, linear between levels; below the lowest level, the lowest level's rain), sea level to curtainTopKm. */
function curtainPicture(c: Radar3dCube, v: Radar3dView, ramp: ReadonlyArray<[number, string]>, cache: Radar3dCache) {
  const key = `${v.lon.toFixed(3)},${v.lat.toFixed(3)},${Math.round(v.bearing * 2)},${Math.round(v.widthM / 1500)}`;
  if (cache.curtain && cache.curtain.key === key && cache.curtain.cube === c) return cache.curtain;
  const lut = lutFor(ramp, c.perDb, cache), L = c.levelsKm, top = curtainTopKm(c);
  const th = ((v.bearing + 90) * Math.PI) / 180, half = (v.widthM * CURTAIN_SHARE) / 2, kx = 111_320 * Math.cos((v.lat * Math.PI) / 180);
  const a: [number, number] = [v.lon - (Math.sin(th) * half) / kx, v.lat - (Math.cos(th) * half) / 111_320];
  const b: [number, number] = [v.lon + (Math.sin(th) * half) / kx, v.lat + (Math.cos(th) * half) / 111_320];
  const img = new ImageData(CURTAIN_W, CURTAIN_H), px = img.data, col = new Float32Array(L.length);
  // a dark glass sheet, so the cut reads as a chart standing in the scene and not as rain floating over the flat radar
  for (let i = 0; i < CURTAIN_W * CURTAIN_H; i++) px.set(CURTAIN_GLASS, 4 * i);
  // each picture row's level pair and weight
  const rowK = new Int16Array(CURTAIN_H), rowF = new Float32Array(CURTAIN_H);
  for (let y = 0; y < CURTAIN_H; y++) {
    const km = top * (1 - (y + 0.5) / CURTAIN_H);
    let k = 0; while (k < L.length - 2 && L[k + 1] <= km) k++;
    rowK[y] = k; rowF[y] = Math.min(1, Math.max(0, (km - L[k]) / (L[k + 1] - L[k])));
  }
  for (let x = 0; x < CURTAIN_W; x++) {
    const f = (x + 0.5) / CURTAIN_W, lon = a[0] + (b[0] - a[0]) * f, lat = a[1] + (b[1] - a[1]) * f;
    const rr = (c.north - lat) / c.res, cc = (lon - c.west) / c.res;
    if (rr < 0 || cc < 0 || rr > c.rows - 1 || cc > c.cols - 1) continue;
    const r0 = Math.min(c.rows - 2, Math.floor(rr)), c0 = Math.min(c.cols - 2, Math.floor(cc)), fr = rr - r0, fc = cc - c0;
    for (let k = 0; k < L.length; k++) {
      const o = (k * c.rows + r0) * c.cols + c0, d = c.data;
      col[k] = (d[o] * (1 - fc) + d[o + 1] * fc) * (1 - fr) + (d[o + c.cols] * (1 - fc) + d[o + c.cols + 1] * fc) * fr;
    }
    for (let y = 0; y < CURTAIN_H; y++) {
      const k = rowK[y], g = Math.round(col[k] + (col[k + 1] - col[k]) * rowF[y]);
      if (g <= 0) continue;
      // the rain laid over the sheet (light rain fades into it; laid in place, its low opacity cut holes in the sheet)
      const o = 4 * (y * CURTAIN_W + x), a = lut[4 * g + 3] / 255, ga = CURTAIN_GLASS[3] / 255, oa = a + ga * (1 - a);
      for (let ch = 0; ch < 3; ch++) px[o + ch] = (lut[4 * g + ch] * a + CURTAIN_GLASS[ch] * ga * (1 - a)) / oa;
      px[o + 3] = 255 * oa;
    }
  }
  cache.curtain = { key, cube: c, image: img, a, b };
  return cache.curtain;
}

/** The rain cloud: a point per cell at CLOUD_DBZ or more, placed at random inside its cell (the same place every time), so the
 *  levels read as a volume, not as stacked grids; lighter rain fainter. */
function cloudPoints(c: Radar3dCube, ramp: ReadonlyArray<[number, string]>, cache: Radar3dCache) {
  if (cache.cloud?.cube === c && cache.cloud.ramp === ramp) return cache.cloud;
  const lut = lutFor(ramp, c.perDb, cache), L = c.levelsKm, min = CLOUD_DBZ * c.perDb, sp = c.span!;
  let n = 0;
  for (let k = 0; k < L.length; k++) for (let r = sp.r0; r <= sp.r1; r++) { const row = (k * c.rows + r) * c.cols; for (let i = sp.c0; i <= sp.c1; i++) if (c.data[row + i] >= min) n++; }
  const keep = Math.min(1, CLOUD_MAX / Math.max(1, n)), room = Math.ceil(n * keep * 1.03 + 64), positions = new Float32Array(room * 3), colors = new Uint8Array(room * 4);
  let m = 0, h = 0x9e3779b9;
  const rnd = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
  for (let k = 0; k < L.length; k++) {
    const below = k ? (L[k] - L[k - 1]) / 2 : 0.25, above = k < L.length - 1 ? (L[k + 1] - L[k]) / 2 : 0.5;
    for (let r = sp.r0; r <= sp.r1; r++) {
      const row = (k * c.rows + r) * c.cols;
      for (let i = sp.c0; i <= sp.c1; i++) {
        const g = c.data[row + i];
        if (g < min) continue;
        const u = rnd(), v = rnd(), w = rnd(), z = rnd();
        if (keep < 1 && z > keep) continue;
        if (m * 3 + 3 > positions.length) break;
        positions[3 * m] = c.west + (i + u - 0.5) * c.res; positions[3 * m + 1] = c.north - (r + v - 0.5) * c.res;
        positions[3 * m + 2] = (L[k] - below + w * (below + above)) * 1000;
        const d = g / c.perDb, al = 60 + 195 * Math.min(1, Math.max(0, (d - CLOUD_DBZ) / 22));
        colors[4 * m] = lut[4 * g]; colors[4 * m + 1] = lut[4 * g + 1]; colors[4 * m + 2] = lut[4 * g + 2]; colors[4 * m + 3] = al;
        m++;
      }
    }
  }
  cache.cloud = { cube: c, ramp, length: m, positions, colors };
  return cache.cloud;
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
