/**
 * Parsed times of a series, once per array. The forecast reads every spot's series at every hour (wave, wind, ECMWF, tide):
 * parsing each row's ISO time on every read, and sorting a copy per read, was millions of Date.parse calls per forecast.
 * Rows from a loaded file are never mutated, so an array's times are fixed once read.
 */
const byField = new Map<string, WeakMap<readonly object[], Float64Array>>();

/** Date.parse of each row's `field`, in array order. */
export function rowTimes<T extends object>(rows: readonly T[], field: keyof T & string): Float64Array {
  let m = byField.get(field);
  if (!m) { m = new WeakMap(); byField.set(field, m); }
  let ms = m.get(rows);
  if (!ms) {
    ms = new Float64Array(rows.length);
    for (let k = 0; k < rows.length; k++) ms[k] = Date.parse((rows[k] as Record<string, unknown>)[field] as string);
    m.set(rows, ms);
  }
  return ms;
}

const ordered = new WeakMap<readonly object[], { rows: object[]; ms: Float64Array }>();
/** The rows sorted by `valid_time` (a stable sort of a copy, the array itself untouched) and their times, once per array. */
export function byValidTime<T extends { valid_time: string }>(rows: readonly T[]): { rows: T[]; ms: Float64Array } {
  let o = ordered.get(rows);
  if (!o) {
    const sorted = [...rows].sort((a, b) => Date.parse(a.valid_time) - Date.parse(b.valid_time));
    o = { rows: sorted, ms: Float64Array.from(sorted, (r) => Date.parse(r.valid_time)) };
    ordered.set(rows, o);
  }
  return o as { rows: T[]; ms: Float64Array };
}

/** The first index whose time is at or after `t` in ascending times, or -1 (what findIndex(ms >= t) returns, by bisection). */
export function firstAtOrAfter(ms: Float64Array, t: number): number {
  let lo = 0, hi = ms.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ms[mid] >= t) hi = mid; else lo = mid + 1; }
  return lo < ms.length ? lo : -1;
}

const ascending = new WeakMap<Float64Array, boolean>();
/** findIndex(ms >= t) in array order: bisection when the times ascend (checked once per array), else a scan of the parsed times. */
export function firstAtOrAfterInOrder(ms: Float64Array, t: number): number {
  let up = ascending.get(ms);
  if (up === undefined) { up = true; for (let k = 1; k < ms.length; k++) if (!(ms[k] >= ms[k - 1])) { up = false; break; } ascending.set(ms, up); }
  if (up) return firstAtOrAfter(ms, t);
  for (let k = 0; k < ms.length; k++) if (ms[k] >= t) return k;
  return -1;
}
