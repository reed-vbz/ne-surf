import { stateCode, regions } from "@/lib/mountainBrowser";
import { dayKeyOf } from "@/lib/forecast";
import { HOUR_MS } from "@/lib/faces";
import { forecastDays, localDayKey, tzOffsetMs, type ForecastDay } from "../mountains/mountainData";
import { snowPointSeries, type SnowPoints, type SnowIndex } from "@/lib/snow";
import { intervalSnow, sourceIntervals } from "@/lib/fieldClock";
import { SPOTS } from "@/lib/spots";
import type { Mountain } from "@/lib/mountains";
import type { Spot } from "@/lib/quality";

export type Place = {
  id: string;
  name: string;
  region: string;
  lat: number;
  lon: number;
  spot?: Spot;
  mountain?: Mountain;
};
export const coast: Place[] = SPOTS.map((spot) => ({
  id: spot.id,
  name: spot.name.split(" (")[0],
  region: spot.state,
  lat: spot.location.lat,
  lon: spot.location.lon,
  spot,
}));
export function mountainPlaces(mountains: Mountain[], all = false): Place[] {
  return mountains
    .filter((m) => all || m.page)
    .sort((a, b) => Number(b.kind === "ski") - Number(a.kind === "ski") || a.name.localeCompare(b.name))
    .map((m) => ({
      mountain: m,
      id: m.id,
      name: m.name,
      region: m.region === "Other" ? regions[stateCode(m.id)] || m.region : m.region + " · " + stateCode(m.id),
      lat: m.lat,
      lon: m.lon,
    }));
}
// Unlike the map's cumulative value, an interval total needs both endpoints in the run.
export function snowfall(p: SnowPoints | null, id: string, t: number, z: 0 | 1 | 2 = 0, hours = 24) {
  if (!p || !Number.isFinite(t) || !Number.isFinite(hours) || hours <= 0) return null;
  return intervalSnow(p, id, z, { start: t, end: t + hours * HOUR_MS, partial: false });
}
// Calculate calendar totals once per immutable run and mountain. Sharing the
// report's implementation keeps interpolation, clipped days and DST identical.
const calendars = new WeakMap<SnowPoints, Map<string, ForecastDay[]>>();
export function snowDay(p: SnowPoints | null, id: string, t: number, tz = "America/New_York") {
  if (!p?.points[id] || p.points[id].flag === 0 || !Number.isFinite(t)) return null;
  let runs = calendars.get(p);
  if (!runs) {
    runs = new Map();
    calendars.set(p, runs);
  }
  const key = id + "/" + tz;
  let rows = runs.get(key);
  if (!rows) {
    const series = snowPointSeries(p, id);
    if (!series) return null;
    rows = forecastDays(series, tz);
    runs.set(key, rows);
  }
  const date = localDayKey(t, tz);
  return rows.find((row) => row.date === date) ?? null;
}

// Show the first model interval with measurable accumulation, never an
// inferred minute of onset within a multi-hour step.
export function firstSnowWindow(p: SnowPoints | null, id: string, day: ForecastDay | null, index?: SnowIndex | null) {
  if (!p || !day || !p.points[id] || day.newIn[0] <= 0) return null;
  if (index) {
    const native = sourceIntervals(index, p, id, 0).find(r => r.rate > 0 && r.end > day.start && r.start < day.end);
    return native ? { start: native.start, end: native.end } : null;
  }
  const origin = Date.parse(p.origin);
  const row = p.points[id].cum[0];
  for (let i = 1; i < p.hours.length; i++) {
    const start = origin + p.hours[i - 1] * HOUR_MS;
    const end = origin + p.hours[i] * HOUR_MS;
    if (start >= day.end) break;
    if (end > day.start && row[i] > row[i - 1]) return { start, end };
  }
  return null;
}

// Mountain hours can start at :30 UTC (Newfoundland). Use the offset at
// the instant itself so the two fall-back hours remain distinct.
export function feedHour(t: number, zone?: string) {
  const offset = zone ? tzOffsetMs(t, zone) : 0;
  return Math.floor((t + offset) / HOUR_MS) * HOUR_MS - offset;
}

// Step in absolute hours so both DST transition days are represented correctly.
// Surf and Snow share a week. Preserve an exact linked stop even if the last
// hours of the 168-hour window fall on an eighth calendar date.
export function feedDays(now: number, linkedHour?: number, tz?: string, fullWeek = false) {
  const linked = linkedHour && linkedHour >= now && linkedHour <= now + 169 * HOUR_MS ? linkedHour : 0;
  const limit = fullWeek || linked ? 7 : 4;
  const days = new Map<string, number[]>();
  for (let t = now; t < now + (limit * 24 + 1) * HOUR_MS; t += HOUR_MS) {
    const key = tz ? localDayKey(t, tz) : dayKeyOf(t);
    if (!days.has(key)) {
      if (days.size >= limit && t > linked) break;
      days.set(key, []);
    }
    days.get(key)!.push(t);
  }
  if (linked && ![...days.values()].some(d => d.includes(linked))) {
    const key = tz ? localDayKey(linked, tz) : dayKeyOf(linked);
    days.set(key, [...(days.get(key) ?? []), linked].sort((a,b) => a-b));
  }
  const week = [...days.values()];
  return fullWeek || (linkedHour && week.slice(4).some((d) => d.includes(linkedHour))) ? week : week.slice(0, 4);
}
