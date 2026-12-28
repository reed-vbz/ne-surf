import { calendarPeriod, closestFrame, duration, intervalSnow, type Period, type Level } from "@/lib/fieldClock";
import type { ForecastPoint } from "@/lib/forecast";
import { bestWindow, dayKeyOf } from "@/lib/forecast";
import { hasSurf, surfWindow } from "@/lib/surfOutlook";
import type { Place } from "../feed/model";
import { type SnowPoints, type SnowIndex } from "@/lib/snow";
import type { Unit } from "@/lib/units";
import { heightNumber } from "@/lib/display";
import { FT } from "./layers";

export const H = 3600000;
export const phase = ["Dry", "Snow", "Sleet / mix", "Freezing rain", "Rain"];
export const metric = (u: Unit) => (u === "m" ? "cm" : "in");
export function snowQty(x: number | null | undefined, unit: Unit, rate = false) {
  if (x == null || !Number.isFinite(x)) return "—";
  const v = x * (unit === "m" ? 2.54 : 1);
  const digits = rate ? 2 : 1;
  return v > 0 && v < (rate ? 0.005 : 0.05) ? (rate ? "<0.01" : "<0.1") : (v + 1e-8).toFixed(digits);
}
export const elevationText = (z: number | null | undefined, unit: Unit) =>
  z == null ? "—" : Math.round(z * (unit === "m" ? 1 : FT)).toLocaleString("en-US") + " " + unit;
export const surfQty = (p: ForecastPoint | null | undefined, unit: Unit) =>
  !p || p.result.available === false ? "—" : p.result.face_ft < 0.5 ? "Flat" : heightNumber(p.result.face_ft, unit);
export function clock(tz: string) {
  const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...options });
  const f = fmt({ month: "short", day: "numeric" }),
    d = fmt({ weekday: "short", day: "numeric", month: "short" }),
    h = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const abbr = fmt({ timeZoneName: "short", hour: "numeric" });
  const wk = fmt({ weekday: "short" }),
    num = fmt({ day: "numeric" });
  const day = (t: number) => wk.format(t) + " " + num.format(t);
  const zone = (t: number) => abbr.formatToParts(t).find((v) => v.type === "timeZoneName")?.value ?? tz;
  const time = (t: number) => h.format(t);
  const stamp = (t: number) => day(t) + " · " + time(t);
  const window = (p: Period) =>
    f.format(p.start) +
    " " +
    h.format(p.start) +
    (zone(p.start) === zone(p.end) ? "" : " " + zone(p.start)) +
    " – " +
    (f.format(p.start) === f.format(p.end) ? "" : f.format(p.end) + " ") +
    h.format(p.end);
  return { date: d.format, day, zone, time, stamp, window, month: f.format, weekday: wk.format };
}
export type Clock = ReturnType<typeof clock>;
export function cycle(iso?: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "unavailable";
  return (
    iso.slice(8, 10) +
    " " +
    new Date(iso).toLocaleString("en-US", { timeZone: "UTC", month: "short" }) +
    " " +
    iso.slice(11, 13) +
    "Z"
  );
}
// Date buckets and the seven-day forecast interval are two different operations.
// A week starting at lunch touches parts of eight local calendar dates.
export function daysFor(start: number, tz: string) {
  const out: Period[] = [];
  let p = calendarPeriod(start, tz);
  while (p.start < start + duration && out.length < 9) {
    out.push(p);
    p = calendarPeriod(p.end, tz);
  }
  return out;
}

export type Bar = { start: number; end: number; value: number };
export type DayRow = Period & { value: number | null; jump: number; name: string; detail: string };
export function daysAndBars(
  place: Place,
  start: number,
  level: Level,
  local: Clock,
  unit: Unit,
  snow: SnowPoints | null,
  intervals: { start: number; end: number; rate: number }[],
  waves: ForecastPoint[],
  tz: string,
) {
  const finish = start + duration;
  const bars: Bar[] = place.spot
    ? waves
        .filter(
          (p) => hasSurf(p) && Date.parse(p.valid_time) >= start && Date.parse(p.valid_time) < finish,
        )
        .map((p) => ({ start: Date.parse(p.valid_time), end: Date.parse(p.valid_time) + H, value: p.result.face_ft }))
    : intervals.filter((p) => p.end > start && p.start < finish).map((p) => ({ ...p, value: p.rate }));
  const peak = bars.reduce<Bar | null>((a, b) => (b.value > 0 && (!a || b.value > a.value) ? b : a), null);
  const days = daysFor(start, tz).map((p) => {
    const midnight = p.start;
    const mid = Math.max(p.start, start);
    const limit = Math.min(p.end, finish);
    const name = local.day(midnight);
    if (place.spot) {
      const rows = waves.filter((r) => Date.parse(r.valid_time) >= mid && Date.parse(r.valid_time) < limit);
      const ranked = bestWindow(rows, place.spot.location);
      const window = ranked
        ? surfWindow(place.spot, { day: dayKeyOf(mid), points: rows, best: ranked }, mid)
        : null;
      const best = window?.valid.length ? window.pick : null;
      const jump = best ? Date.parse(best.valid_time) : mid;
      return {
        ...p, name, jump, partial: mid !== p.start || limit !== p.end,
        value: best?.result.face_ft ?? null, detail: surfQty(best, unit),
      };
    }
    const from = snow ? Math.max(p.start, Date.parse(snow.origin)) : p.start;
    const to = snow ? Math.min(p.end, Date.parse(snow.origin) + snow.hours.at(-1)! * H) : p.end;
    const value =
      to > from
        ? intervalSnow(snow, place.id, level, { start: from, end: to, partial: from !== p.start || to !== p.end })
        : null;
    const high = bars
      .filter((b) => b.end > mid && b.start < limit)
      .reduce<Bar | null>((a, b) => (b.value > 0 && (!a || b.value > a.value) ? b : a), null);
    const jump = high ? Math.max(mid, Math.min(limit - H / 2, high.end, (high.start + high.end) * 0.5)) : mid;
    return {
      ...p,
      name,
      jump: Math.min(
        limit - 1,
        Math.max(mid, Math.ceil(jump / H) * H >= limit ? Math.floor(jump / H) * H : Math.ceil(jump / H) * H),
      ),
      partial: from !== p.start || to !== p.end,
      value,
      detail: snowQty(value, unit),
    };
  });
  return { bars, days, peak };
}
export function lineFrame(index: SnowIndex | null, at: number) {
  if (!index) return -1;
  const times = index.steps.map((v) => Date.parse(v.valid_time));
  const idx = closestFrame(times, at, 3 * H);
  return at < times[0] || at > times.at(-1)! ? -1 : idx;
}
export function lineAt(
  index: SnowIndex | null,
  points: SnowPoints | null,
  id: string,
  at: number,
  idx = lineFrame(index, at),
) {
  if (!index || !points || !points.points[id]?.flag || index.run !== points.run || idx < 0) return null;
  const raw = points.points[id].sl[idx];
  return raw == null || raw < 0 ? null : { value: raw * 10, time: Date.parse(index.steps[idx].valid_time) };
}
export function readingLabel(p: Bar, local: Clock) {
  const a = local.day(p.start),
    b = local.day(p.end);
  return (
    (a === b ? local.weekday(p.start) : a) +
    " " +
    local.time(p.start) +
    "–" +
    (a === b ? "" : local.weekday(p.end) + " ") +
    local.time(p.end)
  );
}
