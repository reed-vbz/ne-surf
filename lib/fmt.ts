/**
 * Shared Intl formatters. Building an Intl.DateTimeFormat (a time zone, a locale's patterns) costs far more than formatting
 * with one, and labels are formatted per tick, per hour and per card on every render: each formatter is made once and kept.
 */
const dates = new Map<string, Intl.DateTimeFormat>();
/** The DateTimeFormat for `locale` and `opts`, made on first use. */
export function dateFmt(opts: Intl.DateTimeFormatOptions, locale = "en-US"): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = dates.get(key);
  if (!f) { f = new Intl.DateTimeFormat(locale, opts); dates.set(key, f); }
  return f;
}

/** Whole numbers with US grouping ("1,234"): what (n).toLocaleString("en-US") gives, from one formatter. */
export const usNumber = new Intl.NumberFormat("en-US");

/** Metres to feet conversion factor (1 m = 3.28084 ft). */
export const M_TO_FT = 3.28084;

const COMPASS_16 = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"] as const;
/** 16-point compass rose label for a bearing in degrees (handles negative and >= 360 angles). */
export function compass(d: number): string {
  return COMPASS_16[Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
}

const nyHourFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
/** Format a 0–23 hour number as "midnight", "noon", "5 AM", "5 PM". */
export function hourNumberWord(h: number): string {
  const n = ((h % 24) + 24) % 24;
  return n === 0 ? "midnight" : n === 12 ? "noon" : n < 12 ? `${n} AM` : `${n - 12} PM`;
}
/** Format a UTC timestamp (ms) as a New York hour word ("5 PM", "noon", "midnight"). */
export function hourWord(t: number): string {
  return hourNumberWord(Number(nyHourFmt.format(new Date(t))) % 24);
}
