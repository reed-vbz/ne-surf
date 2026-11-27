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
