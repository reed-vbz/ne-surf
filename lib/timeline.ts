/**
 * The hourly graph's data: one row per forecast hour for one spot, plus a per-day summary. Pure and unit-tested; the
 * component only draws it. Heights in feet (1 m = 3.28084 ft), wind in knots, tide in feet above MLLW, times UTC ms
 * grouped by New York civil day.
 */
import type { ForecastPoint } from "./forecast";
import { dayKeyOf } from "./forecast";
import { tierFor, type Tier } from "./colors";
import { faceLabel } from "./display";
import { assessWind } from "./quality";
import type { Spot } from "./quality/types";
import { M_TO_FT } from "./fmt";
import { sunTimes } from "./sun";

export { M_TO_FT };
export interface BuoyTrace { id: string; name: string; km: number; obs: Array<{ t: number; hsFt: number; tp: number | null; dir: number | null }> }
const dayNameFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
export type WindLabel = ReturnType<typeof assessWind>["label"];

export interface TimelineHour {
  t: number; iso: string; day: string;
  faceFt: number; score: number; tier: Tier;
  /** combined deep-water significant height of every train at the spot's model cell (√Σhs²), ft */
  swellFt: number | null;
  /** dominant train (the one delivering most usable energy): peak period s, direction FROM ° true */
  tp: number | null; dp: number | null;
  windKts: number | null; windFrom: number | null; gustKts: number | null; windSource: "hrrr" | "gfs" | null; windLabel: WindLabel;
  tideFt: number | null; tidePhase: "rising" | "falling" | "any" | null;
  /** hour is a model output step (true) or filled between 3-hourly steps (false) */
  native: boolean;
  daylight: boolean;
}
export interface TimelineDay {
  key: string; name: string; date: string; start: number; end: number;
  /** the day's best daylight hour's face height as the widget's day bars print it, e.g. "~3.5 ft" */
  size: string; tier: Tier;
  /** the best hour's time (UTC ms), so a day card can show the hour its size came from */
  bestT: number;
  /** sunrise and sunset (UTC ms) when the caller passed the spot's location, else null */
  sun: { rise: number; set: number } | null;
}

export function timelineHours(spot: Spot, points: ForecastPoint[], nativeTimes: Set<number>, fromMs = -Infinity): TimelineHour[] {
  const sunCache = new Map<string, { rise: number; set: number } | null>();
  const sun = (day: string) => { if (!sunCache.has(day)) sunCache.set(day, sunTimes(day, spot.location.lat, spot.location.lon)); return sunCache.get(day)!; };
  return points.filter((p) => p.result.available !== false && Date.parse(p.valid_time) >= fromMs).map((p) => {
    const t = Date.parse(p.valid_time), day = dayKeyOf(t), s = sun(day), w = p.cond.wind;
    const sumSq = p.cond.trains.reduce((a, tr) => a + tr.hs * tr.hs, 0);
    return {
      t, iso: p.valid_time, day,
      faceFt: p.result.face_ft, score: p.result.score, tier: tierFor(p.result.score),
      swellFt: p.cond.trains.length ? Math.sqrt(sumSq) * M_TO_FT : null,
      tp: p.result.dominant?.tp ?? null, dp: p.result.dominant?.dp ?? null,
      windKts: w?.speed_kts ?? null, windFrom: w?.dir_from_deg ?? null, gustKts: w?.gust_kts ?? null, windSource: w?.source ?? null,
      windLabel: assessWind(spot, w).label,
      tideFt: p.cond.tide ? p.cond.tide.height_m * M_TO_FT : null, tidePhase: p.cond.tide?.phase ?? null,
      native: nativeTimes.has(t), daylight: !!s && t >= s.rise && t <= s.set,
    };
  });
}

/**
 * Per-day summaries for the days that have at least one daylight hour (a 3-hour night stub at the end is dropped). A day's
 * size and rating are its best daylight hour's, picked the way the widget's day bars pick it (lib/forecast.ts bestWindow:
 * each hour's score held down to its consecutive neighbours', then highest, then bigger surf, then earlier), so a day
 * chip, its bar and its day card always print the same size.
 */
export function timelineDays(hours: TimelineHour[], dayKeys: string[], loc?: { lat: number; lon: number }): TimelineDay[] {
  const out: TimelineDay[] = [];
  for (const key of dayKeys) {
    const hs = hours.filter((h) => h.day === key), pool = hs.filter((h) => h.daylight);
    if (!pool.length) continue;
    const held = new Map<TimelineHour, number>();
    hs.forEach((h, i) => { let v = h.score; for (const q of [hs[i - 1], hs[i + 1]]) if (q && Math.abs(q.t - h.t) <= 3_600_000) v = Math.min(v, q.score); held.set(h, v); });
    const s = (h: TimelineHour) => held.get(h) ?? h.score;
    const best = pool.reduce((b, h) => (s(h) > s(b) || (s(h) === s(b) && h.faceFt > b.faceFt) ? h : b), pool[0]);
    const d = new Date(`${key}T12:00:00Z`);
    out.push({ key, name: dayNameFmt.format(d).toUpperCase(), date: String(d.getUTCDate()),
      start: hs[0].t, end: hs[hs.length - 1].t + 3_600_000, size: faceLabel(best.faceFt), tier: best.tier, bestT: best.t,
      sun: loc ? sunTimes(key, loc.lat, loc.lon) : null });
  }
  return out;
}
