import { cumAt, localDayKey, localMidnight, nextDayKey } from "@/components/mountains/mountainData";
import { HOUR_MS as H, floorHour } from "./faces";
import { snowPointValue, type SnowIndex, type SnowPoints, type SnowPointSeries } from "./snow";

export type Span = "day" | "week" | "rolling" | "elapsed";
export type Level = 0 | 1 | 2;
export type Period = { start: number; end: number; partial: boolean };
export type FieldView = "map" | "terrain" | "storm";
export const ZONE = "America/New_York";
export const duration = 168 * H;

// A cursor stop is an opportunity to inspect a forecast, never a promise of a
// native model field there. Links and day boundaries can fall between stops.
export function fieldStops(start: number) {
  const times: number[] = [];
  for (let h = 0; h <= 168; h += h < 72 ? 1 : h < 120 ? 3 : 6) times.push(start + h * H);
  return times;
}

export function clockStart(now: number, origin?: string) {
  const first = Date.parse(origin ?? "");
  return Math.max(floorHour(now), Number.isFinite(first) ? first : -Infinity);
}

// Old bookmarks and local midnight in Newfoundland can have partial
// UTC hours. Keep those boundaries on snow. Break estimates are hourly,
// so use the beginning of the requested hour on the coast.
export function fieldCursor(cursor: number | null, start: number, surf: boolean) {
  const requested = cursor == null || !Number.isFinite(cursor) ? start : cursor;
  const at = Math.min(start + duration, Math.max(start, requested));
  return surf ? floorHour(at) : at;
}

// Reopen an inspected interval only when it still belongs to this run.
// A new publication or a bare /?map link follows the current clock.
export function restoreAnchor(
  current: number,
  anchor: number | undefined,
  origin: number,
  requested: string | null | undefined,
  published: string | undefined,
) {
  if (
    !anchor ||
    !published ||
    requested !== published ||
    !Number.isFinite(origin) ||
    anchor % H !== 0 ||
    anchor < origin ||
    anchor > current
  )
    return current;
  return anchor;
}

export function adjacentStop(times: number[], at: number, delta: -1 | 1) {
  const next = delta === 1 ? times.find((t) => t > at) : times.findLast((t) => t < at);
  return next ?? null;
}

export function readFieldLink(query: Pick<URLSearchParams, "get">) {
  const at = Number(query.get("at")) || Date.parse(query.get("t") ?? "");
  const level = Number(query.get("level"));
  const win = query.get("window");
  const span: Span =
    win === "week" || win === "elapsed" || win === "rolling" || win === "day"
      ? win
      : Number.isFinite(at)
        ? "day"
        : "week";
  const view: FieldView = query.get("storm") === "1" ? "storm" : query.get("view") === "terrain" ? "terrain" : "map";
  return {
    id: query.get("place") || query.get("m") || query.get("spot"),
    view,
    span,
    at: Number.isFinite(new Date(at).getTime()) ? at : null,
    level: (level === 1 || level === 2 ? level : 0) as Level,
    anchor: Number(query.get("anchor")),
    revision: query.get("run"),
  };
}

/** The report link, the address bar after an explicit pick and the map
 * must describe the same reading. Bare reports keep following the clock. */
export function reportUrl(
  id: string, surf: boolean, at: number, span: Span, level: Level, anchor: number, run?: string,
) {
  const query = new URLSearchParams({ at: String(at), anchor: String(anchor) });
  if (!surf) {
    query.set("level", String(level));
    query.set("window", span);
  }
  if (run) query.set("run", run);
  return (surf ? "/spots/" : "/mountains/") + encodeURIComponent(id) + "?" + query;
}

export function fieldUrl(
  id: string,
  surf: boolean,
  view: FieldView,
  at: number,
  span: Span,
  level: Level = 0,
  anchor?: number,
  run?: string,
) {
  const q = new URLSearchParams({ face: surf ? "surf" : "snow", window: span });
  if (view === "storm") {
    q.set("storm", "1");
    q.set("place", id);
    q.set("at", String(at));
  } else {
    q.set("map", "1");
    q.set(surf ? "spot" : "m", id);
    q.set("t", new Date(at).toISOString());
    if (view === "terrain") q.set("view", view);
  }
  if (!surf) q.set("level", String(level));
  if (anchor) q.set("anchor", String(anchor));
  if (run) q.set("run", run);
  return "/?" + q;
}

export function calendarPeriod(at: number, tz = ZONE): Period {
  const day = localDayKey(at, tz);
  return { start: localMidnight(day, tz), end: localMidnight(nextDayKey(day), tz), partial: false };
}

/** Only calendar days may be clipped, and then they must be marked partial.
 * A rolling 24 h window never becomes 23 or 25 hours on DST transitions. */
export function fieldPeriod(
  span: Span,
  at: number,
  anchor: number,
  tz = ZONE,
  points?: Pick<SnowPoints, "origin" | "hours"> | null,
): Period | null {
  if (!Number.isFinite(at + anchor)) return null;
  const start = points ? Date.parse(points.origin) + points.hours[0] * H : -Infinity;
  const end = points ? Date.parse(points.origin) + points.hours.at(-1)! * H : Infinity;
  if (span === "day") {
    const day = calendarPeriod(at, tz);
    if (day.end <= start || day.start >= end) return null;
    return {
      start: Math.max(start, day.start),
      end: Math.min(end, day.end),
      partial: day.start < start || day.end > end,
    };
  }
  const a = span === "rolling" ? at : anchor;
  const b = span === "week" ? anchor + duration : span === "elapsed" ? at : at + 24 * H;
  return a < start || b > end || b < a ? null : { start: a, end: b, partial: false };
}

export function intervalSnow(points: SnowPoints | null, id: string, level: Level, period: Period | null) {
  if (!points?.points[id] || points.points[id].flag === 0 || !period) return null;
  const { start, end } = period;
  const origin = Date.parse(points.origin);
  if (
    !Number.isFinite(start + end) ||
    start > end ||
    start < origin + points.hours[0] * H ||
    end > origin + points.hours.at(-1)! * H
  )
    return null;
  const a = snowPointValue(points, id, level, start);
  const b = snowPointValue(points, id, level, end);
  if (a == null || b == null || !Number.isFinite(a + b) || b < a) return null;
  return b - a;
}

// A report has one decoded series rather than the full regional file.
// Apply the same coverage and endpoint checks as the point and map views.
export function reportTotals(series: SnowPointSeries | null, period: Period | null) {
  if (
    !series?.flag ||
    !period ||
    !series.times.length ||
    !Number.isFinite(period.start + period.end) ||
    period.start < series.times[0] ||
    period.end > series.times.at(-1)! ||
    period.start > period.end
  )
    return null;
  const from = cumAt(series, period.start),
    to = cumAt(series, period.end);
  const values = to.map((n, i) => n - from[i]);
  return values.every((n) => Number.isFinite(n) && n >= 0) ? values : null;
}

// A six-hour ASNOW total split over shorter outputs is still a six-hour
// source. Group the increments before computing rates or naming peak times.
export function sourceIntervals(index: SnowIndex, points: SnowPoints, id: string, level: Level) {
  if (index.run !== points.run || !points.points[id]?.flag) return [];
  const start = Date.parse(points.origin),
    cycle = Date.parse(index.inputs.nbm.cycle);
  const cutoff = index.inputs.nbm.hourly_end ?? 36;
  const out: { start: number; end: number; rate: number }[] = [];
  let a = start;
  for (const h of points.hours.slice(1)) {
    const b = start + h * H;
    const lead = (b - cycle) / H;
    if (lead > cutoff && lead % 6 !== 0) continue;
    const amount = intervalSnow(points, id, level, { start: a, end: b, partial: false });
    if (amount != null && b > a) out.push({ start: a, end: b, rate: (amount * H) / (b - a) });
    a = b;
  }
  return out;
}

export function inspectTime<T extends { start: number; end: number }>(rows: T[], at: number) {
  // A rate belongs to the native interval ending at this boundary.
  // At the origin, only the first interval exists. Always print its bounds.
  return rows.find((r) => r.start < at && r.end >= at) ?? (at === rows[0]?.start ? rows[0] : null);
}

export function closestFrame(times: number[], at: number, tolerance: number) {
  if (!times.length || !Number.isFinite(at)) return -1;
  let best = 0;
  for (let i = 1; i < times.length; i++) if (Math.abs(at - times[i]) < Math.abs(at - times[best])) best = i;
  return Math.abs(at - times[best]) <= tolerance ? best : -1;
}
