import { HOUR_MS, floorHour } from "@/lib/faces";
import { snowfall } from "../feed/model";
import type { SnowPoints } from "@/lib/snow";
import { weatherFrameAt, type WeatherPlanes, type Weather } from "@/lib/weatherGrid";
import { faceLabel } from "@/lib/display";
import type { Unit } from "@/lib/units";

export const STEPS = 24;
export const stepMs = 3 * HOUR_MS;
export const stormTimes = (now: number) =>
  Array.from({ length: STEPS + 1 }, (_, i) => floorHour(now) + i * stepMs);
// A run published partway through the hour can start at the next whole hour.
// Only snow views shift the timeline. Mountain pins on a coastal view still
// need a covered baseline, even when their first reading is unavailable.
export function stormWindow(now: number, origin: string | undefined, followsSnow: boolean) {
  const hour = floorHour(now);
  const first = origin ? Date.parse(origin) : NaN;
  const snowStart = Number.isFinite(first) ? Math.max(hour, Math.ceil(first / HOUR_MS) * HOUR_MS) : hour;
  return { snowStart, times: stormTimes(followsSnow ? snowStart : hour) };
}

// A feed link identifies a time, not an index in the provisional timeline.
export function stormEntryIndex(start: number, at: number | null, fallback: number) {
  return at !== null && at >= start && at <= start + STEPS * stepMs
    ? Math.round((at - start) / stepMs)
    : fallback;
}

export function snowTotal(
  snow: SnowPoints | null,
  id: string,
  start: number,
  end: number,
  level: 0 | 1 | 2 = 0,
) {
  const p = snow?.points[id];
  if (!snow || !p?.flag || end < start) return null;
  if (end === start) {
    const h = (start - Date.parse(snow.origin)) / HOUR_MS;
    return h >= snow.hours[0] && h <= snow.hours[snow.hours.length - 1] ? 0 : null;
  }
  return snowfall(snow, id, start, level, (end - start) / HOUR_MS);
}
export function height(v: number | null, surf: boolean, unit: Unit) {
  if (v == null) return "—";
  if (surf) return faceLabel(v, unit).replace("~", "");
  const n = unit === "m" ? v * 2.54 : v;
  return (n > 0 && n < 0.05 ? "<0.1" : String(Math.round(n * 10) / 10)) + (unit === "m" ? " cm" : " in");
}
export function matchingFrame(w: Weather | null, t: number) {
  const f = w?.frames[weatherFrameAt(w, t)];
  // No extrapolation past the last frame or across missing model steps.
  return f && w && f.t <= t && t - f.t < stepMs && t <= w.frames[w.frames.length - 1].t ? f : null;
}
export function decodeFrame(grid: WeatherPlanes["grid"], bytes: ArrayBuffer): WeatherPlanes {
  const n = grid.nlat * grid.nlon;
  if (
    !(
      grid.res > 0 &&
      Number.isFinite(grid.west + grid.south) &&
      Number.isInteger(grid.nlat) &&
      Number.isInteger(grid.nlon) &&
      grid.nlat > 1 &&
      grid.nlon > 1 &&
      bytes.byteLength === 3 * n
    )
  )
    throw Error("Invalid weather field");
  return {
    grid,
    temp: new Int8Array(bytes, 0, n),
    u: new Int8Array(bytes, n, n),
    v: new Int8Array(bytes, 2 * n, n),
  };
}
export const north = (lat: number) => (180 / Math.PI) * Math.asinh(Math.tan((lat * Math.PI) / 180));
export const latitude = (y: number) => (Math.atan(Math.sinh((y * Math.PI) / 180)) * 180) / Math.PI;

// A contour crosses a segment only if it separates two valid temperature samples.
export function crossing(a: number, b: number, level: number) {
  return Number.isFinite(a) && Number.isFinite(b) && a < level !== b < level ? (level - a) / (b - a) : null;
}

export function advance(i: number, repeat: boolean) {
  return i < STEPS ? i + 1 : repeat ? 0 : null;
}

// Use native inches before display rounding. A missing step makes "first" ambiguous.
export function snowJump(values: (number | null)[]) {
  let peak = 0;
  for (const [index, n] of values.entries()) {
    if (n == null || !Number.isFinite(n)) return null;
    if (n >= 1) return { kind: "inch", index } as const;
    if (n > (values[peak] ?? 0)) peak = index;
  }
  return { kind: peak ? "peak" : "dry", index: peak } as const;
}
