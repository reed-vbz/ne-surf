import { bestWindow, type ForecastPoint } from "./forecast";
import { heightNumber } from "./display";
import { sunTimes } from "./sun";
import { swellEnergy } from "./swellEnergy";
import type { Spot } from "./quality";
import type { Unit } from "./units";

export type SurfDay = { day: string; points: ForecastPoint[]; best: ForecastPoint };

export function faceSpan(low: number, high: number, unit: Unit): string {
  if (!Number.isFinite(low + high) || low < 0 || high < low) return "—";
  if (high < .5) return "Flat";
  const a = low < .5 ? "0" : heightNumber(low, unit), b = heightNumber(high, unit);
  return a === b ? b : a + "–" + b;
}

export const hasSurf = (p?: ForecastPoint): p is ForecastPoint =>
  !!p && p.result.available !== false && p.cond.wave_status !== "missing" &&
  Number.isFinite(p.result.face_ft) && p.result.face_ft >= 0;

const stamp = (p: ForecastPoint) => Date.parse(p.valid_time);

/** Choose the same featured hour on the map, feed and full report. When a
 * daylight forecast is missing, never silently fill it with an overnight high. */
export function surfWindow(spot: Spot, group: SurfDay, from: number) {
  const sun = sunTimes(group.day, spot.location.lat, spot.location.lon);
  const remaining = group.points.filter(p => stamp(p) >= from);
  const window = remaining.length ? remaining : group.points;
  const daylight = sun ? window.filter(p => stamp(p) >= sun.rise && stamp(p) <= sun.set) : [];
  const pool = daylight.length ? daylight : window;
  const valid = pool.filter(hasSurf);
  // Keep the existing three-hour ranking, including its neighbours. Only
  // reconsider the winner when its reading is missing or outside this window.
  const pick = valid.includes(group.best) ? group.best : bestWindow(valid) ?? pool[0];
  return { sun, daylight, valid, pick };
}

/** A day's span describes change over time. Model disagreement at one
 * instant remains the separate "Models" reading in the hero. */
export function surfDay(spot: Spot, group: SurfDay, from: number) {
  const { sun, daylight, valid, pick } = surfWindow(spot, group, from);
  const heights = valid.map(p => p.result.face_ft);
  const periods = [0, 1, 2].map(i => {
    if (!sun) return undefined;
    const step = (sun.set - sun.rise) / 3;
    const start = sun.rise + step * i, middle = start + step / 2;
    const section = daylight.filter(p => stamp(p) >= start && (i === 2 || stamp(p) < start + step));
    return section.reduce<ForecastPoint | undefined>((best, p) =>
      !best || Math.abs(stamp(p) - middle) < Math.abs(stamp(best) - middle) ? p : best, undefined);
  });
  return {
    day: group.day, pick, periods, valid, night: daylight.length === 0,
    low: Math.min(...heights), high: Math.max(...heights),
    energy: valid.length ? swellEnergy(spot, pick) : null,
  };
}

/** Choose within the days shown, and never advertise an overnight or
 * unavailable hour as the best daylight window of the week. */
export function bestSurfDay(days: ReturnType<typeof surfDay>[], from: number) {
  const candidates = days.filter(d => !d.night && d.valid.length && stamp(d.pick) >= from);
  const best = bestWindow(candidates.flatMap(d => d.valid));
  return best && best.result.face_ft >= .5 ? candidates.find(d => d.valid.includes(best)) : undefined;
}

/** Sample actual hours, evenly spaced away from the edges so first and
 * last labels don't clip on narrow phones. No interpolation of readings. */
export function chartColumns(length: number, count = 6) {
  const n = Math.min(length, count);
  return Array.from({ length: n }, (_, i) => Math.floor((i + .5) * length / n));
}

export function availableHour<T extends { point?: ForecastPoint }>(hours: T[], index: number, target: number) {
  const step = target < index ? -1 : 1;
  while (hours[target] && !hours[target].point) target += step;
  return hours[target] ? target : index;
}
