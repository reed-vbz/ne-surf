/**
 * Snow mode, the pure part (F-C; docs/snow-design.md 5.1, 5.4, 5.5): the clock, Play, the fly-to frame of a mountain and
 * which map layers sit out snow mode. No React, no DOM: tested in lib/__tests__/snowMode.test.ts.
 */
import type { Mountain } from "@/lib/mountains";
import type { SnowIndex } from "@/lib/snow";

export const HOUR_MS = 3_600_000;
/** Play advances this many forecast hours per tick (12 h/s at 4 ticks/s, DESIGN 5.4). */
export const SNOW_PLAY_HOURS = 3;
export const SNOW_PLAY_MS = 250;

/** The run's clock range [origin, last step], epoch ms. */
export function snowRunRange(index: SnowIndex): [number, number] {
  const o = Date.parse(index.origin), last = index.steps.length ? index.steps[index.steps.length - 1].h : 0;
  return [o, o + last * HOUR_MS];
}
/** Where the snow clock starts: the map's forecast time when it lies inside the run, else the run's origin. */
export function initialSnowTime(index: SnowIndex, forecastTime: string | null | undefined): number {
  const [o, e] = snowRunRange(index), f = forecastTime ? Date.parse(forecastTime) : NaN;
  return Number.isFinite(f) && f >= o && f <= e ? f : o;
}
export function clampSnowTime(index: SnowIndex, t: number): number {
  const [o, e] = snowRunRange(index);
  return Math.min(e, Math.max(o, t));
}
/** Play: the next clock value, null at the end of the run (Play stops there). */
export function snowPlayNext(index: SnowIndex, t: number, hours = SNOW_PLAY_HOURS): number | null {
  const [, e] = snowRunRange(index);
  return t >= e ? null : Math.min(e, t + hours * HOUR_MS);
}
/** No step of the run carries any snow: the bar says so instead of offering a scrub over nothing. */
export function isEmptySnowRun(index: SnowIndex): boolean {
  return index.steps.length > 0 && index.steps.every((s) => !(s.max_in > 0));
}
/** "Sat 7 AM" in the viewer's region. */
export function snowClock(t: number, tz = "America/New_York"): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric" }).format(new Date(t)).replace(",", "");
}
/** "Thu, Oct 2, 7 PM" for the origin ("new snow since …"). */
export function snowOriginLabel(t: number, tz = "America/New_York"): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric" }).format(new Date(t));
}
/** Fly-to frame of a mountain: ±0.08 × 0.06° about its point (DESIGN 5.5), west/south then east/north. */
export function mountainBounds(m: Pick<Mountain, "lon" | "lat">): [[number, number], [number, number]] {
  return [[m.lon - 0.08, m.lat - 0.06], [m.lon + 0.08, m.lat + 0.06]];
}
/** The swell picture (the swell field and its crests, the buoys, the wind ribbon): the layers the rail's Swell switch hides.
 *  Swell, Snow, Radar and Depth are independent switches (Reed, 2026-10-13: "together or one on, one off"); snow hides nothing.
 *  The camera layers are never in this set: MarineMap feeds them the mountain cameras in snow mode. */
const SWELL = new Set(["wide-swell", "wide-swell-local", "wavefronts", "buoys", "buoy-pings", "ribbon"]);
export function swellLayer(layerId: string): boolean {
  return SWELL.has(layerId) || layerId.startsWith("swell-");
}
/** Feet, rounded, for a summit height in metres. */
export const feet = (m: number) => Math.round(m * 3.28084);
