/**
 * Mountain pages, pure part (F-D; docs/snow-contracts.md C6-C8, C14, C15; docs/snow-design.md 5.5 "Pages").
 *
 * - `past/<id>.json` validation (C7) and the `page: true` set that drives `generateStaticParams` (C8).
 * - Local time in the mountain's `tz`: day keys, local midnight, "Fri 2 PM" labels, and window labels that name the span
 *   ("Fri 2 PM to Sat 2 PM", never "next 24 h"; C6).
 * - The point forecast grouped by local day: daily new snow = the difference of cumulative new snow at local midnight, the
 *   cumulative blended in time exactly like the paint and the chips (C3, DESIGN F5), so the page, the chip and the map agree.
 * - The past / forecast join for the chart, display helpers, and the C14 credit strings (exact).
 *
 * No React and no DOM at module level: `lib/__tests__/mountainPages.test.ts` and the About page import this file.
 */
import { M_TO_FT } from "@/lib/fmt";
import { parseMountains, type Mountain } from "@/lib/mountains";
import { blendSnow, pickSnowSteps, type SnowPointSeries } from "@/lib/snow";

export { M_TO_FT };
export const IN_TO_CM = 2.54;
/** [summit, mid, base], the order of C6 `cum[e]` and C7 `new_in` / `depth_in`. */
export type Triple = [number, number, number];
/** C7 values: the backend writes null for one elevation whose point lies outside the analysis (a base across the border). */
export type PastTriple = [number | null, number | null, number | null];
export const ELEV_WORD = ["Summit", "Mid", "Base"] as const;

export class MountainPageDataError extends Error {
  constructor(message: string) { super(message); this.name = "MountainPageDataError"; }
}
type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string" && x.length > 0;
const isIso = (x: unknown): x is string => isStr(x) && !Number.isNaN(Date.parse(x));
function need(ok: unknown, what: string): asserts ok { if (!ok) throw new MountainPageDataError(`Mountain past file: ${what}`); }

// ---------------------------------------------------------------------------------------------------------------- C7 past file

export const DEPTH_SOURCES = ["SNODAS", "CaLDAS", "blend"] as const;
export type DepthSource = (typeof DEPTH_SOURCES)[number];
export interface PastDay {
  /** Observation day, YYYY-MM-DD; snowfall follows the 24 h ending 12Z convention (C7). */
  date: string; window: string;
  /** [summit, mid, base] inches, one decimal; null where not analysed (Canada: `new_source` null), or null per elevation. */
  new_in: PastTriple | null; new_source: string | null;
  depth_in: PastTriple | null; depth_source: DepthSource | null;
}
export interface MountainPast { version: 1; id: string; tz: string; generated_at: string; days: PastDay[] }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isTriple = (x: unknown): x is PastTriple => Array.isArray(x) && x.length === 3 && x.every(v => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0));

/** Validates `past/<id>.json` (C7); `id`, when given, must match the file's. Days come back oldest first. */
export function parseMountainPast(x: unknown, id?: string): MountainPast {
  need(isRec(x), "not an object");
  need(x.version === 1, `version ${String(x.version)}`);
  need(isStr(x.id) && (id === undefined || x.id === id), "id");
  need(isStr(x.tz), "tz");
  need(isIso(x.generated_at), "generated_at");
  need(Array.isArray(x.days) && x.days.length <= 31, "days");
  const days = x.days.map((d: unknown, n: number): PastDay => {
    need(isRec(d), `day ${n}`);
    need(isStr(d.date) && DATE_RE.test(d.date), `day ${n} date`);
    need(isStr(d.window), `day ${n} window`);
    need(d.new_in === null || isTriple(d.new_in), `day ${n} new_in`);
    need(d.new_source === null || isStr(d.new_source), `day ${n} new_source`);
    need(d.depth_in === null || isTriple(d.depth_in), `day ${n} depth_in`);
    need(d.depth_source === null || (DEPTH_SOURCES as readonly unknown[]).includes(d.depth_source), `day ${n} depth_source`);
    return { date: d.date, window: d.window, new_in: d.new_in, new_source: d.new_source, depth_in: d.depth_in, depth_source: d.depth_source as DepthSource | null };
  });
  days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { version: 1, id: x.id, tz: x.tz, generated_at: x.generated_at, days };
}

/** The latest past day that carries a depth at any elevation, or null (the "Estimated snow on the ground" block). */
export function latestDepth(past: MountainPast | null): PastDay | null {
  if (!past) return null;
  for (let i = past.days.length - 1; i >= 0; i--) if (hasValue(past.days[i].depth_in)) return past.days[i];
  return null;
}
/** True when a C7 triple has at least one analysed elevation. */
export const hasValue = (t: PastTriple | Triple | null | undefined): t is PastTriple | Triple => !!t && t.some(v => v !== null);

// ---------------------------------------------------------------------------------------------------------------- C8 page set

/** The catalogue entries that get a static page: `page: true` (operating ski areas + curated peaks, C8 / DESIGN F6). */
export function pageMountains(catalogue: unknown): Mountain[] {
  return parseMountains(catalogue).filter(m => m.page);
}
/** `generateStaticParams` for `app/mountains/[id]`. */
export function mountainStaticParams(catalogue: unknown): { id: string }[] {
  return pageMountains(catalogue).map(m => ({ id: m.id }));
}

// ---------------------------------------------------------------------------------------------------------------- local time

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${tz}|${JSON.stringify(opts)}`;
  let f = fmts.get(key);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts }); fmts.set(key, f); }
  return f;
}
const part = (p: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) => p.find(x => x.type === type)?.value ?? "";
const STAMP: Intl.DateTimeFormatOptions = { hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" };

/** UTC offset of `tz` at time t, ms (America/St_Johns gives -2.5 h / -3.5 h). */
export function tzOffsetMs(t: number, tz: string): number {
  const p = fmt(tz, STAMP).formatToParts(new Date(t));
  const local = Date.UTC(+part(p, "year"), +part(p, "month") - 1, +part(p, "day"), +part(p, "hour") % 24, +part(p, "minute"), +part(p, "second"));
  return local - Math.floor(t / 1000) * 1000;
}
/** The local calendar day of t in `tz`, YYYY-MM-DD. */
export function localDayKey(t: number, tz: string): string {
  const p = fmt(tz, STAMP).formatToParts(new Date(t));
  return `${part(p, "year")}-${part(p, "month")}-${part(p, "day")}`;
}
/** Epoch ms of 00:00 local on `dayKey` in `tz` (two passes so a DST change inside the day cannot shift it). */
export function localMidnight(dayKey: string, tz: string): number {
  const [y, m, d] = dayKey.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  const guess = wall - tzOffsetMs(wall, tz);
  return wall - tzOffsetMs(guess, tz);
}
/** The calendar day after `dayKey`. */
export function nextDayKey(dayKey: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
/** "Fri 3" for a day key (the chart's column heads; past days are observation days, so this is calendar, not tz, arithmetic). */
export function dayLabel(dayKey: string): string {
  const p = fmt("UTC", { weekday: "short", day: "numeric" }).formatToParts(new Date(`${dayKey}T12:00:00Z`));
  return `${part(p, "weekday")} ${part(p, "day")}`;
}
/** "Oct 3" for a day key. */
export function dateLabel(dayKey: string): string {
  const p = fmt("UTC", { month: "short", day: "numeric" }).formatToParts(new Date(`${dayKey}T12:00:00Z`));
  return `${part(p, "month")} ${part(p, "day")}`;
}
/** "2 PM" / "3:30 PM" in `tz`. */
export function clockLabel(t: number, tz: string): string {
  const p = fmt(tz, { hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(t));
  const min = part(p, "minute");
  return `${part(p, "hour")}${min === "00" ? "" : `:${min}`} ${part(p, "dayPeriod")}`.trim();
}
/** "Fri 2 PM" in `tz`. */
export function whenLabel(t: number, tz: string): string {
  return `${part(fmt(tz, { weekday: "short" }).formatToParts(new Date(t)), "weekday")} ${clockLabel(t, tz)}`;
}
/** "Fri, Oct 3, 2 PM" in `tz` (source lines). */
export function stampLabel(t: number, tz: string): string {
  const p = fmt(tz, { weekday: "short", month: "short", day: "numeric" }).formatToParts(new Date(t));
  return `${part(p, "weekday")}, ${part(p, "month")} ${part(p, "day")}, ${clockLabel(t, tz)}`;
}
/** A C6 window named by its span in local time: "Fri 2 PM to Sat 2 PM". Clients never write "next 24 h". */
export function windowLabel(start: string | number, end: string | number, tz: string): string {
  const s = typeof start === "number" ? start : Date.parse(start), e = typeof end === "number" ? end : Date.parse(end);
  return `${whenLabel(s, tz)} to ${whenLabel(e, tz)}`;
}
/** "24 h" / "72 h" from a window's span (checked, not assumed). */
export function spanLabel(start: string | number, end: string | number): string {
  const s = typeof start === "number" ? start : Date.parse(start), e = typeof end === "number" ? end : Date.parse(end);
  return `${Math.round((e - s) / 3_600_000)} h`;
}

// ---------------------------------------------------------------------------------------------------------------- forecast by local day

export interface ForecastDay {
  date: string;                       // local day key in the mountain's tz
  start: number; end: number;         // epoch ms covered: local midnight to local midnight, clipped to the run
  newIn: Triple;                      // new snow in the day = cum(end) - cum(start)
  cumIn: Triple;                      // cumulative new snow since the run origin at `end`
  snowLevelM: { min: number; max: number } | null;   // summit-point snow level over the day's steps, null = no precipitation
  steps: number[];                    // indices of the steps whose valid time falls in (start, end], plus step 0 on the first day
  clippedStart: boolean; clippedEnd: boolean;        // the run starts after / ends before the day's midnights
}

/** Cumulative new snow (inches) at t for the three elevations, blended between steps like the paint (C3). */
export function cumAt(series: SnowPointSeries, t: number): Triple {
  const { ia, ib, mix } = pickSnowSteps(series.hours, series.times[0], t);
  return series.cumIn.map(row => blendSnow(row[ia], row[ib], mix)) as Triple;
}

/** The point forecast grouped by local day in `tz`; empty when the run has fewer than two steps. */
export function forecastDays(series: SnowPointSeries, tz: string): ForecastDay[] {
  const times = series.times, n = times.length;
  if (n < 2) return [];
  const t0 = times[0], tN = times[n - 1];
  const out: ForecastDay[] = [];
  let key = localDayKey(t0, tz), start = t0, prev = cumAt(series, t0), i = 0;
  while (start < tN) {
    const next = nextDayKey(key), midnight = localMidnight(next, tz), end = Math.min(midnight, tN);
    const steps: number[] = [];
    if (out.length === 0 && times[0] <= end) steps.push(0);
    for (i = Math.max(i, 1); i < n && times[i] <= end; i++) if (times[i] > start) steps.push(i);
    const cum = cumAt(series, end);
    let lo = Infinity, hi = -Infinity;
    for (const s of steps) { const sl = series.snowLevelM[s]; if (sl !== null) { lo = Math.min(lo, sl); hi = Math.max(hi, sl); } }
    out.push({
      date: key, start, end, cumIn: cum,
      newIn: cum.map((c, e) => Math.max(0, c - prev[e])) as Triple,
      snowLevelM: lo <= hi ? { min: lo, max: hi } : null, steps,
      clippedStart: start > localMidnight(key, tz), clippedEnd: end < midnight,
    });
    prev = cum; start = end; key = next;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- the chart's days

export type ChartDay =
  | { kind: "past"; date: string; newIn: PastTriple | null; newSource: string | null; depthIn: PastTriple | null; depthSource: DepthSource | null; window: string }
  | { kind: "forecast"; date: string; newIn: Triple; cumIn: Triple; start: number; end: number; snowLevelM: ForecastDay["snowLevelM"]; clippedStart: boolean; clippedEnd: boolean };

/** Past days (oldest first) then forecast days: one row per column of the chart. */
export function joinDays(past: MountainPast | null, forecast: readonly ForecastDay[]): ChartDay[] {
  const rows: ChartDay[] = (past?.days ?? []).map(d => ({
    kind: "past", date: d.date, newIn: d.new_in, newSource: d.new_source, depthIn: d.depth_in, depthSource: d.depth_source, window: d.window,
  }));
  for (const f of forecast) rows.push({ kind: "forecast", date: f.date, newIn: f.newIn, cumIn: f.cumIn, start: f.start, end: f.end, snowLevelM: f.snowLevelM, clippedStart: f.clippedStart, clippedEnd: f.clippedEnd });
  return rows;
}

/** The chart's top in inches: the largest bar or cumulative total, rounded up to a whole inch, at least 1. */
export function chartTopIn(rows: readonly ChartDay[]): number {
  let max = 0;
  for (const r of rows) {
    if (r.newIn) for (const v of r.newIn) if (v !== null) max = Math.max(max, v);
    if (r.kind === "forecast") for (const v of r.cumIn) max = Math.max(max, v);
  }
  return Math.max(1, Math.ceil(max - 1e-9));
}

/** Where the "now" rule falls, as a fraction of the chart width, or null when now is after the run (nothing to point at). */
export function nowFraction(rows: readonly ChartDay[], now: number): number | null {
  const n = rows.length;
  if (!n || !(now > 0)) return null;
  const first = rows.findIndex(r => r.kind === "forecast");
  if (first < 0) return null;
  for (let k = first; k < n; k++) {
    const r = rows[k];
    if (r.kind !== "forecast") continue;
    if (now < r.start) return k / n;                       // before the run's origin (clock skew): the boundary
    if (now < r.end) return (k + (now - r.start) / (r.end - r.start)) / n;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------- display

const intFmt = new Intl.NumberFormat("en-US");
/** Metres -> whole feet, grouped: "6,288". */
export const feet = (m: number): string => intFmt.format(Math.round(m * M_TO_FT));
/** Metres, grouped: "1,917". */
export const metres = (m: number): string => intFmt.format(Math.round(m));
/** Inches to one decimal: "0.0", "12.4". */
export const inches = (v: number): string => (Math.round(v * 10) / 10).toFixed(1);
/** Inches -> whole centimetres: "32 cm". */
export const cm = (v: number): string => `${Math.round(v * IN_TO_CM)} cm`;
/** The C8 kind as a word. */
export const kindWord = (k: Mountain["kind"]): string => (k === "ski" ? "Ski area" : "Peak");
/** C7 depth sources as words. */
export function depthSourceWord(s: DepthSource | null): string {
  return s === "SNODAS" ? "NOAA NOHRSC SNODAS analysis" : s === "CaLDAS" ? "ECCC CaLDAS analysis" : s === "blend" ? "SNODAS / CaLDAS border blend" : "no analysis";
}
/** C4 `inputs.fill.source` as the name the credit uses. */
export function fillSourceWord(s: string | undefined): string {
  return s === "ecmwf" ? "ECMWF IFS open data (CC BY 4.0), adjusted by ne-surf" : s === "gfs" ? "NOAA GFS, adjusted by ne-surf" : s === "hrdps" ? "ECCC HRDPS, adjusted by ne-surf" : "a fill outside the NOAA blend";
}
/** Snow level over a day: "1,800-2,200 m", "2,000 m" or null. */
export function snowLevelWord(sl: ForecastDay["snowLevelM"]): string | null {
  if (!sl) return null;
  return sl.min === sl.max ? `${feet(sl.min)} ft` : `${feet(sl.min)}–${feet(sl.max)} ft`;   // feet, like every other height in the app (Reed, 2026-10-13)
}

// ---------------------------------------------------------------------------------------------------------------- C14 credits (exact)

/** The About "Snow" entry and the page footer lines, copied from CONTRACTS C14. Edit the contract first, then this. */
export const SNOW_CREDITS = Object.freeze({
  nbm: "NOAA/NWS National Blend of Models (NBM) supplies snowfall guidance where covered. Nor’easter derives local estimates from the available grids. This is not an official NOAA product, and NOAA does not endorse ne-surf.",
  gfs: "NOAA GFS supplies atmospheric fields, including wind, temperature and pressure.",
  ecmwf: "Precipitation for Cape Breton and western Newfoundland (outside the NBM grid): ECMWF IFS open data, © ECMWF, licensed CC BY 4.0; modified by ne-surf (terrain adjustment and snow ratio). Lower confidence: few stations to check against.",
  caldas: "Snow on the ground in Canada (Estimated): ECCC CaLDAS analysis. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.",
  snodas: "Snow on the ground in the US (Estimated): NOAA NOHRSC SNODAS, distributed by NSIDC.",
  /** The NSIDC data citation from workers/.scratch/snow-research/verify/g02158.html ("describe subset used" = snow depth). */
  snodasCitation: "National Operational Hydrologic Remote Sensing Center. (2004). Snow Data Assimilation System (SNODAS) Data Products at NSIDC. (G02158, Version 1). [Data Set]. Boulder, Colorado USA. National Snow and Ice Data Center. https://doi.org/10.7265/N5TB14TC. Snow depth. Date Accessed 10-01-2026.",
  nohrsc: "Past snowfall on mountain pages (US): NOAA NOHRSC National Snowfall Analysis.",
  mountains: "Mountains and ski areas: © OpenStreetMap contributors, OpenSkiMap (ODbL).",
});
/** C14. The 3D relief and the snowfall model have different resolutions. */
export function snowSamplingNote(method: string, flag?: number): string {
  if (flag === 255) return "Lower confidence. This location relies on secondary coverage outside the NOAA blend.";
  if (flag === 85 && method === "nbm_raw") return "NBM baseline. Summit, mid and base sample the grid at separate locations. This run adds no local elevation correction to NBM snowfall.";
  return "";
}

/** C14 "Pages footer". */
export const PAGE_FOOTER = "Nor’easter estimates are derived from model data. This is not an official NOAA product.";
export const PAGE_FOOTER_ENDORSE = "NOAA does not endorse ne-surf.";
/** The banner where the summit point's source flag is 255 (C2: fill outside the NBM). */
export const LOWER_CONFIDENCE = "Outside the NOAA blend: lower confidence";
/** C7: `new_source` null in Canada. */
export const NO_OBSERVED_SNOWFALL = "observed snowfall not available";
