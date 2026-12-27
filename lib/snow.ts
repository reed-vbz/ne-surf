/**
 * Snow mode data client, pure part (F-B; docs/snow-contracts.md C1-C6, C9, C12, C13 are binding).
 *
 * - The C12 TypeScript types (frozen here; F-A, F-C, F-D and F-E code against them).
 * - Index / manifest / points validation (C4-C6), byte codecs (C2), the C3 paint-path evaluator (`evalSnow`, the tooltip and
 *   test mirror of GLSL `snowAt` and Python `encode.eval_paint`), step pick + time blend, point series for chips/pages.
 * - PNG header checks and the Worker's decode: one decode per file, then 4 per-layer crops for step/ground PNGs (luma 9.4's
 *   `copyExternalImage` cannot offset into a source, DESIGN 5.3); grey lift PNGs are decoded in JS (WebKit alters them).
 * - `BlobLru`, the bounded cache of compressed files.
 *
 * No React and no DOM access at module level: `lib/snowDecode.worker.ts` imports this file.
 */

// ---------------------------------------------------------------------------------------------------------------- C1 / C2

/** Snow node grid N (C1): node-centred, row 0 = north. */
export const SNOW_GRID: Readonly<SnowGrid> = Object.freeze({ west: -78, south: 35, east: -55, north: 50, nx: 1151, ny: 1001 });
/** Solve / lift grid E (C1). */
export const LIFT_GRID: Readonly<SnowGrid> = Object.freeze({ west: -78, south: 35, east: -55, north: 50, nx: 1841, ny: 1876 });
/** Levels per node (C1) and layers per step PNG (C2). */
export const SNOW_LEVELS = 9;
export const SNOW_LAYERS = 4;
/** Step aux B source flags (C2): none, NBM, NBM + LT terrain adjustment, fill outside NBM (lower confidence). */
export const SNOW_SOURCE_FLAGS = [0, 85, 170, 255] as const;
/** Ground aux B source flags (C2): none, SNODAS, border blend, CaLDAS. */
export const SNOW_GROUND_FLAGS = [0, 64, 128, 192] as const;
/** Options for every createImageBitmap call: data bytes must arrive untouched (A is always 255, C2). */
export const SNOW_BITMAP_OPTIONS: ImageBitmapOptions = Object.freeze({ premultiplyAlpha: "none", colorSpaceConversion: "none" });
/** The data host's root (lib/cache.ts CACHE_BASE, read here from the same setting: this file stays free of the app's other
 *  modules for lib/snowDecode.worker.ts, where `process` may not exist): "/cache" locally, the storage the workers publish to
 *  in production. */
const CACHE_ROOT = ((typeof process !== "undefined" ? process.env.NEXT_PUBLIC_CACHE_BASE : undefined) ?? "/cache").replace(/\/+$/, "");
/** Default client root (C15), under the data host's root (a fixed "/cache/snow" left production reading snow from the site itself). */
export const SNOW_ROOT = `${CACHE_ROOT}/snow`;
export const SNOW_FIXTURE_INDEX = "/snow-fixture/index.json";
const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------------------------------------------- C12 types (frozen)

export interface SnowGrid { west: number; south: number; east: number; north: number; nx: number; ny: number }
export interface LowFix {
  h: number; lon: number; lat: number; pressure: number;
  checked?: number; members?: [number, number, number, number][];
}
export interface Atmosphere {
  version: 1; cycle: string;
  grid: { west: number; north: number; step: number; nx: number; ny: number };
  frames: { h: number; file: string; valid_time: string }[];
  tracks: LowFix[][];
}
export interface SnowStep { field?: string; line?: string; h: number; valid_time: string; file: string; lift?: string; max_in: number }
export interface SnowIndex {
  version: 1; run: string; origin: string; end: string; built_at: string; source: string;
  inputs: { nbm: { version: string; cycle: string; hourly_end?: number | null }; gfs: { cycle: string; via: "nomads" | "s3" };
            fill: { source: "ecmwf" | "gfs" | "hrdps" | "none"; cycle?: string; tail_from?: string | null }; ground: { snodas: string | null; caldas: string | null } };
  method: { id: string; config_sha256: string; unscored: boolean;
            backtest?: { report_sha256: string; passed: boolean; skill_band_balanced: number } };
  grid: SnowGrid;
  levels: { kind: "per-node"; n: 9; geometry: string; dem_hash: string; zUnitM: 10 };
  code: { maxIn: number; snowLevelStepM: number; rateMaxMmH: number };
  lift: { grid: SnowGrid; sMaxMmH: number; shown: boolean } | null;
  steps: SnowStep[];
  atmosphere?: Atmosphere | null;
  ground: { valid_time: string; file: string; sources: string[] } | null;
  points: string; credits: string[];
}
export interface SnowPoint { z: [number, number, number]; cum: [number[], number[], number[]]; sl: number[];
  pctMask?: Record<"24h" | "72h", number>;
  pct: { "24h": [number, number, number][]; "72h": [number, number, number][] }; flag: 0 | 85 | 170 | 255 }
export interface SnowPoints { version: 1; run: string; origin: string; hours: number[]; scale: number;
  windows: Record<"24h" | "72h", { start: string; end: string; source?: { product: string; cycle: string } | null }>;
  points: Record<string, SnowPoint> }
/**
 * One texture's worth of decoded bitmaps. Steps and ground: 4 per-layer bitmaps (Worker-cropped, rows L*1001..L*1001+1000 of
 * the PNG); geometry and lift: 1. `id` is the file's resolved URL, stable for the same content.
 * Ownership: once a SnowTex appears in a returned `SnowFrame`, its bitmaps belong to the uploader, which calls `bitmap.close()`
 * right after each upload (and may set the slot to null). The client re-sends the same object while that texture stays in
 * consecutive frames; when a texture re-enters a frame after leaving it, the client sends a NEW object with fresh bitmaps and
 * the same id, so an uploader that still holds that id resident must close the fresh bitmaps instead of uploading them.
 */
export interface SnowTex { id: string; layers: (ImageBitmap | null)[] }
export interface SnowFrame {
  key: string; index: SnowIndex; t: number; mix: number;          // t = epoch ms of the displayed time
  a: SnowTex; b: SnowTex; geometry: SnowTex; lift: SnowTex | null; ground: SnowTex | null;
  look: "ramp" | "white"; show: "new" | "ground"; showLine: boolean; showLift: boolean; playing: boolean;
  /** false = no snow fill, the snow-level line still draws (the radar side of the one timeline, MarineMap `side`) */
  paintOn: boolean;
}

// ---------------------------------------------------------------------------------------------------------------- extra types

/** `manifest.json` (C5). */
export interface SnowManifest { version: 1; revision: string; index: string; generated_at: string; nbm_cycle: string }
/** `replay/<id>/replay.json` (C9). For replays `now` equals `index.origin`. */
export interface SnowReplay { version: 1; event: string; lead: string; cycle: string; label: string; now: string;
  window_utc: [string, string]; obs: string; notes: string[] }
/** The UI state carried by a SnowFrame (optional 4th argument of `useSnowField`). */
export interface SnowView { look: SnowFrame["look"]; show: SnowFrame["show"]; showLine: boolean; showLift: boolean; playing: boolean; paintOn: boolean }
export const DEFAULT_SNOW_VIEW: Readonly<SnowView> = Object.freeze({ look: "ramp", show: "new", showLine: true, showLift: false, playing: false, paintOn: true });
/** Which steps a time shows: A = last step <= t, B = the next one (A itself at the last step), mix = (t - tA) / (tB - tA). */
export interface SnowPick { ia: number; ib: number; mix: number }
/** A mountain's point forecast in display units (inches, metres). */
export interface SnowPointSeries {
  hours: number[]; times: number[];                       // hours since origin, epoch ms
  z: [number, number, number];                            // summit, mid, base heights (m)
  cumIn: [number[], number[], number[]];                  // cumulative new snow since origin, inches, per elevation and step
  snowLevelM: (number | null)[];                          // at the summit point, null where no precipitation
  pctIn: { "24h": [number, number, number][]; "72h": [number, number, number][] };   // [p10, p50, p90] inches per elevation
  windows: SnowPoints["windows"];
  pctMask?: SnowPoint["pctMask"];
  flag: SnowPoint["flag"];
}

export class SnowDataError extends Error {
  constructor(message: string) { super(message); this.name = "SnowDataError"; }
}

// ---------------------------------------------------------------------------------------------------------------- codecs (C2)

/** Snow code -> inches: `maxIn * (b/255)^2`. */
export function snowDecode(b: number, maxIn = 150): number { return maxIn * (b / 255) ** 2; }
/** Inches -> snow code, round half up (as `encode.snow_code`). */
export function snowEncode(inches: number, maxIn = 150): number {
  const x = Number.isNaN(inches) ? 0 : Math.min(Math.max(inches, 0), maxIn);
  return Math.floor(255 * Math.sqrt(x / maxIn) + 0.5);
}
/** Aux R -> snow level (m). */
export function slDecode(r: number, stepM = 20): number { return stepM * r; }
/** Aux G -> liquid precipitation rate (mm/h). */
export function rateDecode(g: number, rateMax = 25): number { return rateMax * (g / 255) ** 2; }
/** Lift byte -> condensation rate S (mm/h, + rising); NaN where 0 (not estimated); 0 at 128 (no lift). */
export function liftDecode(L: number, sMax = 20): number {
  if (L === 0) return NaN;
  const d = L - 128;
  return Math.sign(d) * sMax * (Math.abs(d) / 127) ** 2;
}

// ---------------------------------------------------------------------------------------------------------------- validation (C4-C6, C9)

const RUN_RE = /^\d{10}-[0-9a-f]{8}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const ISO_Z_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
const STEP_FILE_RE = /^step_\d{3}\.png$/;
const LIFT_FILE_RE = /^lift_\d{3}\.png$/;
const REPLAY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isInt = (x: unknown): x is number => Number.isInteger(x);
const isIso = (x: unknown): x is string => isStr(x) && ISO_Z_RE.test(x) && Number.isFinite(Date.parse(x));
function need(ok: unknown, what: string): asserts ok { if (!ok) throw new SnowDataError(`Snow data invalid: ${what}`); }
/** Exactly the C1 grid (values compared, not computed). */
function sameGrid(g: unknown, want: Readonly<SnowGrid>): boolean {
  return isRec(g) && g.west === want.west && g.south === want.south && g.east === want.east && g.north === want.north
    && g.nx === want.nx && g.ny === want.ny;
}
/** A relative file reference inside a run folder: no scheme, no absolute path, no query (".." allowed for static geometry). */
function isRelFile(x: unknown): x is string {
  return isStr(x) && x.length > 0 && x.length < 256 && !/^[a-z][a-z0-9+.-]*:/i.test(x) && !x.startsWith("/") && !/[?#\\]/.test(x);
}

/** Validates `manifest.json` (C5); its `index` must be `runs/<revision>/index.json` (it never points at replay/). */
export function parseSnowManifest(x: unknown): SnowManifest {
  need(isRec(x), "manifest is not an object");
  need(x.version === 1, `manifest version ${String(x.version)}`);
  need(isStr(x.revision) && RUN_RE.test(x.revision), "manifest revision");
  need(x.index === `runs/${x.revision}/index.json`, "manifest index path");
  need(isIso(x.generated_at) && isIso(x.nbm_cycle), "manifest times");
  return x as unknown as SnowManifest;
}

/** Validates a run or replay `index.json` (C4). Throws SnowDataError on wrong version, grid, levels, code or steps. */
export function parseSnowIndex(x: unknown, manifest?: SnowManifest): SnowIndex {
  need(isRec(x), "index is not an object");
  need(x.version === 1, `index version ${String(x.version)}`);
  need(isStr(x.run) && RUN_RE.test(x.run), "index run");
  need(isIso(x.origin) && isIso(x.end) && isIso(x.built_at), "index times");
  need(isStr(x.source), "index source");
  need(sameGrid(x.grid, SNOW_GRID), "grid is not 1151 x 1001 over -78..-55, 35..50");
  const lv = x.levels;
  need(isRec(lv) && lv.kind === "per-node" && lv.n === SNOW_LEVELS && lv.zUnitM === 10, "levels");
  need(isStr(lv.dem_hash) && HEX64_RE.test(lv.dem_hash), "levels.dem_hash");
  need(isRelFile(lv.geometry) && lv.geometry.split("/").pop() === `geometry-${lv.dem_hash}.png`, "levels.geometry");
  const code = x.code;
  need(isRec(code) && isNum(code.maxIn) && code.maxIn > 0 && isNum(code.snowLevelStepM) && code.snowLevelStepM > 0
    && isNum(code.rateMaxMmH) && code.rateMaxMmH > 0, "code");
  // Only the live model cycle controls expiry. Report times are offsets from
  // origin, which can be hours after the cycle or just ahead of the clock.
  const inp = x.inputs;
  need(isRec(inp) && isRec(inp.nbm) && isRec(inp.gfs) && isRec(inp.fill) && isRec(inp.ground), "inputs");
  if (manifest) {
    need(x.run === manifest.revision, "index revision differs from manifest");
    need(isIso(inp.nbm.cycle) && Date.parse(inp.nbm.cycle) === Date.parse(manifest.nbm_cycle)
      && Date.parse(inp.nbm.cycle) <= Date.parse(x.origin), "index model cycle differs from manifest or follows origin");
  }
  const m = x.method;
  need(isRec(m) && isStr(m.id) && typeof m.unscored === "boolean", "method");
  need(m.backtest === undefined || (!m.unscored && isRec(m.backtest)), "method.backtest");
  const lift = x.lift;
  need(lift === null || (isRec(lift) && sameGrid(lift.grid, LIFT_GRID) && isNum(lift.sMaxMmH) && lift.sMaxMmH > 0
    && typeof lift.shown === "boolean"), "lift");
  const steps = x.steps;
  need(Array.isArray(steps) && steps.length > 0, "steps");
  const origin = Date.parse(x.origin);
  steps.forEach((s: unknown, n: number) => {
    need(isRec(s) && isInt(s.h) && (s.h as number) >= 0, `step ${n}`);
    need(n === 0 ? s.h === 0 : (s.h as number) > ((steps[n - 1] as Rec).h as number), `step ${n} hours must increase from 0`);
    need(isIso(s.valid_time) && Date.parse(s.valid_time) === origin + (s.h as number) * HOUR_MS, `step ${n} valid_time`);
    need(isStr(s.file) && STEP_FILE_RE.test(s.file), `step ${n} file`);
    need(s.lift === undefined || (isStr(s.lift) && LIFT_FILE_RE.test(s.lift)), `step ${n} lift`);
    for (const field of ["field", "line"]) {
      need(s[field] === undefined || s[field] === field + "_" + String(s.h).padStart(3, "0") + ".bin", "display frame");
    }
    need(isNum(s.max_in) && s.max_in >= 0, `step ${n} max_in`);
  });
  if (x.atmosphere != null) {
    const a = x.atmosphere;
    need(isRec(a) && a.version === 1 && isIso(a.cycle) && a.cycle === inp.gfs.cycle, "weather cycle");
    const grid = a.grid;
    need(isRec(grid) && grid.west === -88 && grid.north === 55 && grid.step === .25 &&
      grid.nx === 153 && grid.ny === 97, "weather footprint");
    need(Array.isArray(a.frames) && a.frames.length > 0 && a.frames.length <= 128, "weather frames");
    const hours = new Set<number>();
    let last = -1;
    for (const f of a.frames) {
      need(isRec(f) && isInt(f.h) && Number(f.h) > last && Number(f.h) <= 384 &&
        f.file === "met_" + String(f.h).padStart(3, "0") + ".bin" &&
        isIso(f.valid_time) && Date.parse(f.valid_time) === Date.parse(a.cycle) + Number(f.h) * HOUR_MS, "weather time");
      last = Number(f.h);
      hours.add(last);
    }
    const good = (x: unknown, y: unknown, p: unknown) => isNum(x) && x >= -88 && x <= -50 &&
      isNum(y) && y >= 31 && y <= 55 && isNum(p) && p >= 850 && p < 1080;
    need(Array.isArray(a.tracks), "weather tracks");
    for (const line of a.tracks) {
      last = -1;
      need(Array.isArray(line), "low track");
      for (const p of line) {
        need(isRec(p) && isNum(p.h) && hours.has(p.h) && p.h > last && good(p.lon, p.lat, p.pressure), "low fix");
        last = p.h;
        if (p.members !== undefined) {
          need(p.checked === 31 && Array.isArray(p.members) && p.members.length <= 31 &&
            p.members.every(m => Array.isArray(m) && m.length === 4 && Number.isInteger(m[0]) &&
              m[0] >= 0 && m[0] < 31 && good(m[1],m[2],m[3])) &&
            new Set(p.members.map(m => m[0])).size === p.members.length, "ensemble fixes");
        }
      }
    }
  }
  const g = x.ground;
  need(g === null || (isRec(g) && isIso(g.valid_time) && isRelFile(g.file) && !g.file.includes("..")
    && Array.isArray(g.sources) && g.sources.every(isStr)), "ground");
  need(x.points === "points.json", "points");
  need(Array.isArray(x.credits) && x.credits.every(isStr), "credits");
  return x as unknown as SnowIndex;
}

const WINDOW_SPAN_H = { "24h": 24, "72h": 72 } as const;

/** Validates `points.json` (C6) against its index: same run/origin/hours, windows spanning exactly 24 / 72 h from at or after
 * the origin, integer tenths, p10 <= p50 <= p90, flags of C2. */
export function parseSnowPoints(x: unknown, index: SnowIndex): SnowPoints {
  need(isRec(x), "points is not an object");
  need(x.version === 1, `points version ${String(x.version)}`);
  need(x.run === index.run && x.origin === index.origin, "points run/origin differ from the index");
  const hours = x.hours;
  need(Array.isArray(hours) && hours.length === index.steps.length && hours.every((h, n) => h === index.steps[n].h), "points hours");
  need(isNum(x.scale) && x.scale > 0, "points scale");
  const origin = Date.parse(index.origin);
  need(isRec(x.windows), "points windows");
  for (const w of ["24h", "72h"] as const) {
    const win = (x.windows as Rec)[w];
    need(isRec(win) && isIso(win.start) && isIso(win.end), `points window ${w}`);
    const s = Date.parse(win.start), e = Date.parse(win.end);
    need(e - s === WINDOW_SPAN_H[w] * HOUR_MS && s >= origin, `points window ${w} must span ${WINDOW_SPAN_H[w]} h from at or after the origin`);
    if (win.source != null) {
      need(isRec(win.source) && win.source.product === `qpf${WINDOW_SPAN_H[w]}` && isIso(win.source.cycle)
        && Date.parse(win.source.cycle) <= s && e <= Date.parse(index.end), `invalid source for ${w}`);
    }
  }
  need(isRec(x.points), "points map");
  const n = hours.length;
  const intArr = (a: unknown, min: number) => Array.isArray(a) && a.length === n && a.every(v => isInt(v) && v >= min);
  for (const [id, p] of Object.entries(x.points)) {
    need(isRec(p), `point ${id}`);
    need(Array.isArray(p.z) && p.z.length === 3 && p.z.every(isNum), `point ${id} z`);
    need(Array.isArray(p.cum) && p.cum.length === 3 && p.cum.every(c => intArr(c, 0)), `point ${id} cum`);
    need(intArr(p.sl, -1), `point ${id} sl`);
    need(isRec(p.pct), `point ${id} pct`);
    for (const w of ["24h", "72h"] as const) {
      const q = p.pct[w];
      if (p.pctMask != null) {
        const mask = isRec(p.pctMask) && p.pctMask[w];
        need(isInt(mask) && mask >= 0 && mask <= 7 && (!mask || isRec((x.windows[w] as Rec).source)), `point ${id} range status ${w}`);
      }
      need(Array.isArray(q) && q.length === 3 && q.every(t => Array.isArray(t) && t.length === 3 && t.every(v => isInt(v) && v >= 0)
        && t[0] <= t[1] && t[1] <= t[2]), `point ${id} pct ${w}`);
    }
    need((SNOW_SOURCE_FLAGS as readonly unknown[]).includes(p.flag), `point ${id} flag`);
  }
  return x as unknown as SnowPoints;
}

/** Validates `replay.json` (C9). */
export function parseSnowReplay(x: unknown): SnowReplay {
  need(isRec(x) && x.version === 1, "replay version");
  need(isStr(x.event) && isStr(x.lead) && isStr(x.label) && isIso(x.cycle) && isIso(x.now), "replay fields");
  need(Array.isArray(x.window_utc) && x.window_utc.length === 2 && x.window_utc.every(isIso), "replay window_utc");
  need(isRelFile(x.obs) && Array.isArray(x.notes) && x.notes.every(isStr), "replay obs/notes");
  return x as unknown as SnowReplay;
}

// ---------------------------------------------------------------------------------------------------------------- URLs (C15)

/**
 * The `base` for `useSnowField` from the page's query (C15): in development `?snowFixture=1` -> the dev fixture index and
 * `?snowReplay=<id>` -> `<cache>/snow/replay/<id>/index.json`; else (and always in production) the snow root `<cache>/snow`
 * (read through `manifest.json`).
 * An id that is not a plain token is ignored (no path traversal through the query).
 */
export function snowSourceBase(params: { get(name: string): string | null } | null | undefined, cacheBase = CACHE_ROOT): string {
  const root = `${cacheBase.replace(/\/+$/, "")}/snow`;
  // the fixture and the replays are development tools: production always reads the live snow
  if (process.env.NODE_ENV === "production") return root;
  if (params?.get("snowFixture") === "1") return SNOW_FIXTURE_INDEX;
  const replay = params?.get("snowReplay");
  if (replay && REPLAY_ID_RE.test(replay)) return `${root}/replay/${replay}/index.json`;
  return root;
}
/** True when `base` names an index file directly (replay, fixture) rather than a root holding `manifest.json`. */
export function isDirectSnowIndex(base: string): boolean { return /\.json(\?.*)?$/.test(base); }
/** The replay.json beside a replay index, or null when `base` is not a replay. */
export function snowReplayUrl(base: string): string | null {
  return /\/replay\/[A-Za-z0-9_-]{1,32}\/index\.json$/.test(base) ? base.replace(/index\.json$/, "replay.json") : null;
}
/** Resolves `rel` against the URL of the file that references it; keeps path-only URLs path-only. */
export function resolveSnowUrl(from: string, rel: string): string {
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(from);
  const u = new URL(rel, absolute ? from : new URL(from, "http://snow.invalid/"));
  return absolute ? u.href : u.pathname + u.search;
}

// ---------------------------------------------------------------------------------------------------------------- time

/** Epoch ms of every step (origin + h hours; never assumes spacing). */
export function snowStepTimes(index: SnowIndex): number[] {
  const origin = Date.parse(index.origin);
  return index.steps.map(s => origin + s.h * HOUR_MS);
}

/**
 * C3 time blend: A = last step <= t, B = the next step, mix = (t - tA) / (tB - tA) in [0, 1). Times before the first step show
 * step 0 (mix 0); times at or after the last step show the last step as both A and B (mix 0). `hours` are hours since
 * `originMs`, sorted, starting at 0. A NaN time counts as the origin.
 */
export function pickSnowSteps(hours: readonly number[], originMs: number, t: number): SnowPick {
  const last = hours.length - 1;
  const th = (t - originMs) / HOUR_MS;
  if (last <= 0 || !(th > hours[0])) return { ia: 0, ib: Math.min(1, last), mix: 0 };
  if (th >= hours[last]) return { ia: last, ib: last, mix: 0 };
  let lo = 0, hi = last;                                   // hours[lo] <= th < hours[hi]
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (hours[mid] <= th) lo = mid; else hi = mid; }
  return { ia: lo, ib: lo + 1, mix: (th - hours[lo]) / (hours[lo + 1] - hours[lo]) };
}

/** (1 - m) * a + m * b. */
export function blendSnow(a: number, b: number, m: number): number { return a + (b - a) * m; }

/** A mountain's point forecast in inches/metres, or null if the id is not in the file. */
export function snowPointSeries(points: SnowPoints, id: string): SnowPointSeries | null {
  const p = points.points[id];
  if (!p) return null;
  const s = points.scale, origin = Date.parse(points.origin);
  const inch = (v: number) => v * s;
  return {
    hours: points.hours, times: points.hours.map(h => origin + h * HOUR_MS), z: p.z,
    cumIn: p.cum.map(row => row.map(inch)) as SnowPointSeries["cumIn"],
    snowLevelM: p.sl.map(v => (v < 0 ? null : v * 10)),
    pctIn: { "24h": p.pct["24h"].map(t => t.map(inch)) as [number, number, number][], "72h": p.pct["72h"].map(t => t.map(inch)) as [number, number, number][] },
    windows: points.windows, pctMask: p.pctMask, flag: p.flag,
  };
}

/** Legacy C6 payloads also use deterministic triples when a product is absent.
 * Only publish a range when the upstream window AND this elevation have evidence. */
export function snowRange(series: SnowPointSeries, span: "24h" | "72h", level: number) {
  if (!series.windows[span].source || !((series.pctMask?.[span] ?? 0) & (1 << level))) return null;
  return series.pctIn[span][level] ?? null;
}

/**
 * Cumulative new snow (inches) at a mountain's summit (elev 0), mid (1) or base (2) at time t, blended in time exactly like the
 * paint (C3, DESIGN F5). Null if the id is not in the file.
 */
export function snowPointValue(points: SnowPoints, id: string, elev: 0 | 1 | 2, t: number): number | null {
  const p = points.points[id];
  if (!p) return null;
  const { ia, ib, mix } = pickSnowSteps(points.hours, Date.parse(points.origin), t);
  const row = p.cum[elev];
  return blendSnow(row[ia], row[ib], mix) * points.scale;
}

// ---------------------------------------------------------------------------------------------------------------- C3 paint path

function checkBytes(step: Uint8Array, geom: Uint8Array, g: SnowGrid) {
  if (step.length !== g.nx * g.ny * SNOW_LAYERS * 4) throw new SnowDataError(`step bytes ${step.length} != ${g.nx} x ${g.ny * SNOW_LAYERS} x 4`);
  if (geom.length !== g.nx * g.ny * 4) throw new SnowDataError(`geometry bytes ${geom.length} != ${g.nx} x ${g.ny} x 4`);
}

/** The 4 C3 taps, or null outside the grid. Grid spacing from the validated index grid (bit-equal to 0.02 / 0.015). */
function corners(lon: number, lat: number, g: SnowGrid): { i0: number; j0: number; fx: number; fy: number } | null {
  const dx = (g.east - g.west) / (g.nx - 1), dy = (g.north - g.south) / (g.ny - 1);
  const gx = (lon - g.west) / dx, gy = (g.north - lat) / dy;
  if (!(gx >= 0 && gy >= 0 && gx <= g.nx - 1 && gy <= g.ny - 1)) return null;
  const i0 = Math.min(Math.floor(gx), g.nx - 2), j0 = Math.min(Math.floor(gy), g.ny - 2);
  return { i0, j0, fx: gx - i0, fy: gy - j0 };
}
const TAPS = [[0, 0], [1, 0], [0, 1], [1, 1]] as const;
const tapWeight = (n: number, fx: number, fy: number) =>
  n === 0 ? (1 - fx) * (1 - fy) : n === 1 ? fx * (1 - fy) : n === 2 ? (1 - fx) * fy : fx * fy;

/**
 * C3 paint path at one point: `step` = the step PNG's RGBA bytes (1151 x 4004 x 4, row-major), `geom` = the geometry PNG's RGBA
 * bytes (1151 x 1001 x 4). `inches` = sum of w * v over nodes with a source flag (not divided by `has`); `has` = their weight.
 * Time blend two steps with `blendSnow`. A NaN height gives NaN inches (as the Python mirror).
 */
export function evalSnow(lon: number, lat: number, h: number, step: Uint8Array, geom: Uint8Array, idx: SnowIndex): { inches: number; has: number } {
  const g = idx.grid;
  checkBytes(step, geom, g);
  const c = corners(lon, lat, g);
  if (!c) return { inches: 0, has: 0 };
  const hNaN = Number.isNaN(h);
  const hp = Math.max(hNaN ? 0 : h, 0), maxIn = idx.code.maxIn, zu = idx.levels.zUnitM;
  const layerStride = g.nx * g.ny * 4;
  let value = 0, has = 0;
  for (let n = 0; n < 4; n++) {
    const i = c.i0 + TAPS[n][0], j = c.j0 + TAPS[n][1], w = tapWeight(n, c.fx, c.fy);
    const node = (j * g.nx + i) * 4;
    if (step[3 * layerStride + node + 2] === 0) continue;             // aux B flag 0: no forecast at this node
    const zlo = zu * geom[node], zhi = zu * geom[node + 1];
    const t = Math.min(Math.max((hp - zlo) / Math.max(zhi - zlo, 1), 0), 1) * 8;
    const k = Math.min(Math.floor(t), 7), f = t - k;
    const lvA = step[Math.floor(k / 3) * layerStride + node + (k % 3)];
    const lvB = step[Math.floor((k + 1) / 3) * layerStride + node + ((k + 1) % 3)];
    value += w * ((1 - f) * snowDecode(lvA, maxIn) + f * snowDecode(lvB, maxIn));
    has += w;
  }
  return { inches: hNaN ? NaN : value, has };
}

/** Snow level (m) and liquid rate (mm/h) at a point: bilinear of decoded aux R / aux G (C3). NaN outside the grid. */
export function evalSnowAux(lon: number, lat: number, step: Uint8Array, idx: SnowIndex): { snowLevelM: number; rateMmH: number } {
  const g = idx.grid;
  if (step.length !== g.nx * g.ny * SNOW_LAYERS * 4) throw new SnowDataError("step bytes");
  const c = corners(lon, lat, g);
  if (!c) return { snowLevelM: NaN, rateMmH: NaN };
  const aux = 3 * g.nx * g.ny * 4;
  let sl = 0, rate = 0;
  for (let n = 0; n < 4; n++) {
    const i = c.i0 + TAPS[n][0], j = c.j0 + TAPS[n][1], w = tapWeight(n, c.fx, c.fy), node = aux + (j * g.nx + i) * 4;
    sl += w * slDecode(step[node], idx.code.snowLevelStepM);
    rate += w * rateDecode(step[node + 1], idx.code.rateMaxMmH);
  }
  return { snowLevelM: sl, rateMmH: rate };
}

// ---------------------------------------------------------------------------------------------------------------- PNG + Worker decode

export interface PngInfo { width: number; height: number; bitDepth: number; colorType: number; interlace: number; chunks: string[] }
const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
/** Colour-management chunks C2 forbids (a browser could otherwise alter the data bytes). */
export const PNG_COLOUR_CHUNKS = ["gAMA", "cHRM", "sRGB", "iCCP"] as const;

/** Reads the IHDR and the chunk types before the first IDAT from the head of a PNG file (as far as `bytes` reaches). */
export function pngInfo(bytes: Uint8Array): PngInfo {
  if (bytes.length < 33 || PNG_SIG.some((v, i) => bytes[i] !== v)) throw new SnowDataError("not a PNG file");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (dv.getUint32(8) !== 13 || type(12) !== "IHDR") throw new SnowDataError("PNG without IHDR");
  const info: PngInfo = { width: dv.getUint32(16), height: dv.getUint32(20), bitDepth: bytes[24], colorType: bytes[25], interlace: bytes[28], chunks: ["IHDR"] };
  for (let o = 33; o + 8 <= bytes.length;) {
    const len = dv.getUint32(o), t = type(o + 4);
    if (t === "IDAT" || t === "IEND") break;
    info.chunks.push(t);
    o += 12 + len;
  }
  return info;
}

/** What a decoded file must look like: width x height, colour type (6 RGBA, 0 grey), and layers to crop (rows split evenly). */
export interface SnowImageSpec { width: number; height: number; colorType: 0 | 6; layers: 1 | 4 }
export type SnowImageKind = "step" | "ground" | "geometry" | "lift";
export function snowImageSpec(kind: SnowImageKind, grid: SnowGrid = SNOW_GRID, liftGrid: SnowGrid = LIFT_GRID): SnowImageSpec {
  if (kind === "lift") return { width: liftGrid.nx, height: liftGrid.ny, colorType: 0, layers: 1 };
  if (kind === "geometry") return { width: grid.nx, height: grid.ny, colorType: 6, layers: 1 };
  return { width: grid.nx, height: grid.ny * SNOW_LAYERS, colorType: 6, layers: SNOW_LAYERS };
}

/** Source rectangle [sx, sy, sw, sh] of layer L in a stacked PNG. */
export function snowLayerRect(spec: SnowImageSpec, layer: number): [number, number, number, number] {
  const rows = spec.height / spec.layers;
  return [0, layer * rows, spec.width, rows];
}

export type CreateImageBitmapFn = {
  (image: ImageBitmapSource, options?: ImageBitmapOptions): Promise<ImageBitmap>;
  (image: ImageBitmapSource, sx: number, sy: number, sw: number, sh: number, options?: ImageBitmapOptions): Promise<ImageBitmap>;
};

/** zlib inflate with the platform's Compression Streams ("deflate" = RFC 1950, the PNG IDAT format). */
export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice().buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Undoes the PNG row filters (types 0-4) of a non-interlaced 8-bit image with `bpp` bytes per pixel. */
export function unfilterPng(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) throw new SnowDataError("PNG data is shorter than its size");
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride, up = dst - stride;
    if (ft === 0) { out.set(raw.subarray(src, src + stride), dst); continue; }
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0, b = y > 0 ? out[up + x] : 0;
      let p: number;
      if (ft === 1) p = a;
      else if (ft === 2) p = b;
      else if (ft === 3) p = (a + b) >> 1;
      else if (ft === 4) {
        const c = x >= bpp && y > 0 ? out[up + x - bpp] : 0, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else throw new SnowDataError(`PNG filter type ${ft}`);
      out[dst + x] = (raw[src + x] + p) & 255;
    }
  }
  return out;
}

/** Decodes an 8-bit greyscale, non-interlaced PNG to its raw bytes (one per pixel), without any colour management. */
export async function decodeGreyPng(bytes: Uint8Array, inflate: (b: Uint8Array) => Promise<Uint8Array> = inflateZlib): Promise<{ width: number; height: number; data: Uint8Array }> {
  const info = pngInfo(bytes);
  if (info.bitDepth !== 8 || info.colorType !== 0 || info.interlace !== 0) throw new SnowDataError("not an 8-bit non-interlaced grey PNG");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), parts: Uint8Array[] = [];
  let total = 0;
  for (let o = 8; o + 8 <= bytes.length;) {
    const len = dv.getUint32(o), type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    if (o + 12 + len > bytes.length) throw new SnowDataError("PNG truncated");
    if (type === "IDAT") { parts.push(bytes.subarray(o + 8, o + 8 + len)); total += len; }
    if (type === "IEND") break;
    o += 12 + len;
  }
  const z = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { z.set(p, off); off += p.length; }
  return { width: info.width, height: info.height, data: unfilterPng(await inflate(z), info.width, info.height, 1) };
}

/**
 * The Worker's job for one file: check the PNG header against `spec` (size, 8-bit, colour type, no colour chunks) and decode it
 * without premultiplication or colour conversion. RGBA files are decoded once by the browser and stacked files are cropped into
 * `spec.layers` per-layer bitmaps (rows L*h..L*h+h-1); the full bitmap is closed. Grey files (lift) are decoded here in JS and
 * expanded to R = G = B = L, A = 255, because WebKit colour-manages grey PNGs even with colorSpaceConversion "none"
 * (measured in playwright WebKit 2336: 1 -> 0, 128 -> 127, 200 -> 198 in R). On any failure every bitmap made so far is closed.
 */
export async function decodeSnowImage(blob: Blob, spec: SnowImageSpec, cib: CreateImageBitmapFn = createImageBitmap,
  inflate: (b: Uint8Array) => Promise<Uint8Array> = inflateZlib): Promise<ImageBitmap[]> {
  const info = pngInfo(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()));
  if (info.width !== spec.width || info.height !== spec.height) throw new SnowDataError(`PNG is ${info.width} x ${info.height}, want ${spec.width} x ${spec.height}`);
  if (info.bitDepth !== 8 || info.colorType !== spec.colorType) throw new SnowDataError(`PNG bit depth ${info.bitDepth} colour type ${info.colorType}, want 8 / ${spec.colorType}`);
  const colour = info.chunks.filter(c => (PNG_COLOUR_CHUNKS as readonly string[]).includes(c));
  if (colour.length) throw new SnowDataError(`PNG carries colour chunks ${colour.join(", ")}`);
  if (spec.colorType === 0) {
    const grey = await decodeGreyPng(new Uint8Array(await blob.arrayBuffer()), inflate);
    const rgba = new Uint8ClampedArray(grey.width * grey.height * 4);
    for (let i = 0, j = 0; i < grey.data.length; i++, j += 4) { const v = grey.data[i]; rgba[j] = v; rgba[j + 1] = v; rgba[j + 2] = v; rgba[j + 3] = 255; }
    return [await cib(new ImageData(rgba, grey.width, grey.height), SNOW_BITMAP_OPTIONS)];
  }
  const full = await cib(blob, SNOW_BITMAP_OPTIONS);
  if (full.width !== spec.width || full.height !== spec.height) { full.close(); throw new SnowDataError("decoded bitmap size differs from the PNG header"); }
  if (spec.layers === 1) return [full];
  try {
    const crops = await Promise.allSettled(Array.from({ length: spec.layers }, (_, L) => {
      const [sx, sy, sw, sh] = snowLayerRect(spec, L);
      return cib(full, sx, sy, sw, sh, SNOW_BITMAP_OPTIONS);
    }));
    const ok = crops.flatMap(r => (r.status === "fulfilled" ? [r.value] : []));
    if (ok.length !== spec.layers) { ok.forEach(b => b.close()); throw new SnowDataError("could not crop the step layers"); }
    return ok;
  } finally { full.close(); }
}

/** Worker protocol (lib/snowDecode.worker.ts). */
export interface SnowDecodeRequest { id: number; blob: Blob; spec: SnowImageSpec }
export interface SnowDecodeResponse { id: number; layers: ImageBitmap[]; error?: string }

// ---------------------------------------------------------------------------------------------------------------- compressed-file LRU

/** Least-recently-used cache of compressed files, bounded by total bytes and entry count. */
export class BlobLru {
  private map = new Map<string, Blob>();
  private total = 0;
  constructor(readonly maxBytes: number, readonly maxEntries: number) {}
  get bytes(): number { return this.total; }
  get size(): number { return this.map.size; }
  has(key: string): boolean { return this.map.has(key); }
  get(key: string): Blob | undefined {
    const b = this.map.get(key);
    if (b) { this.map.delete(key); this.map.set(key, b); }
    return b;
  }
  set(key: string, blob: Blob): void {
    const old = this.map.get(key);
    if (old) { this.total -= old.size; this.map.delete(key); }
    if (blob.size > this.maxBytes) return;                              // never cache what cannot fit
    this.map.set(key, blob); this.total += blob.size;
    for (const [k, b] of this.map) {
      if (this.total <= this.maxBytes && this.map.size <= this.maxEntries) break;
      this.map.delete(k); this.total -= b.size;
    }
  }
  delete(key: string): void { const b = this.map.get(key); if (b) { this.total -= b.size; this.map.delete(key); } }
  clear(): void { this.map.clear(); this.total = 0; }
}
