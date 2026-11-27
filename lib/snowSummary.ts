/**
 * The Snow face's headline for the top card (VariantD on face "snow"): which mountain gets the most new snow through the run,
 * one column per local day with that day's biggest total and where it falls, and one status line. Read from the same snow
 * points the map's chips and the mountain peek read (lib/snow.ts snowPointValue, summit level), so the card, the chips and the
 * peek never disagree. Pure.
 */
import { snowPointValue, type SnowPoints } from "./snow";
import { dateFmt } from "./fmt";

export interface SnowSummaryDay {
  /** local date, YYYY-MM-DD (America/New_York) */
  key: string;
  /** "WED" */
  name: string;
  /** the most new snow any listed mountain's summit gets that day, inches */
  inches: number;
  /** that mountain's name, or null on a dry day */
  top: string | null;
  /** a time inside the run on that day (local noon, clamped), for setting the app's clock to the day */
  t: number;
  /** the same for each range (the mountains' region), so a face can speak for New England alone */
  regions: Record<string, { inches: number; top: string | null }>;
}
export interface SnowSummary {
  /** the run's start and end, epoch ms */
  origin: number;
  runEnd: number;
  /** most new snow since the run's origin through its end (the number the mountain peek shows as "new by …"); null when dry */
  leader: { id: string; name: string; inches: number } | null;
  days: SnowSummaryDay[];
  /** each range's most new snow at a summit through the run (counted like the leader) and where; `top` is null when dry */
  ranges: Array<{ region: string; inches: number; top: string | null }>;
}

const HOUR = 3_600_000;
const NY = "America/New_York";
const keyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short" });
const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", hour12: false });
/** the local date of an instant */
export const nyDayKey = (t: number) => keyFmt.format(new Date(t));

/** The local day's start and end (epoch ms) around `t`, found by walking whole hours (DST-safe). */
function dayBounds(t: number): [number, number] {
  const key = nyDayKey(t);
  let a = Math.floor(t / HOUR) * HOUR;
  while (nyDayKey(a - HOUR) === key) a -= HOUR;
  let b = a + 20 * HOUR;
  while (nyDayKey(b) === key) b += HOUR;
  return [a, b];
}

/**
 * When a run's new snow is counted to: "Sat 2 AM" when the end is inside the coming week, "Sat Oct 24" when the run reaches
 * further (a bare weekday would read as this week's; NBM runs reach about 10 days). `from` is the run's start, which is at or
 * before now, so a bare weekday is never more than six days off.
 */
export function snowEndWord(end: number, from: number, tz: string = NY): string {
  const far = end - from >= 6 * 24 * HOUR;
  const opts: Intl.DateTimeFormatOptions = far ? { timeZone: tz, weekday: "short", month: "short", day: "numeric" } : { timeZone: tz, weekday: "short", hour: "numeric" };
  return dateFmt(opts).format(new Date(end)).replace(/,/g, "");
}

/** Below this a day reads as dry (the chips' own threshold). */
export const SNOW_MIN_IN = 0.1;

export function snowSummary(points: SnowPoints, mountains: ReadonlyArray<{ id: string; name: string; region?: string }>, now: number, maxDays = 7): SnowSummary | null {
  const origin = Date.parse(points.origin), hours = points.hours;
  if (!hours.length || !Number.isFinite(origin)) return null;
  const runEnd = origin + hours[hours.length - 1] * HOUR;
  const listed = mountains.filter((m) => points.points[m.id]);
  if (!listed.length) return null;
  const cum = (id: string, t: number) => snowPointValue(points, id, 0, Math.min(runEnd, Math.max(origin, t))) ?? 0;

  let leader: SnowSummary["leader"] = null;
  for (const m of listed) {
    const v = cum(m.id, runEnd);
    if (v >= SNOW_MIN_IN && (!leader || v > leader.inches)) leader = { id: m.id, name: m.name, inches: v };
  }
  const ranges = new Map<string, SnowSummary["ranges"][number]>();
  for (const m of listed) {
    if (!m.region) continue;
    const v = cum(m.id, runEnd), r = ranges.get(m.region);
    if (!r || v > r.inches) ranges.set(m.region, { region: m.region, inches: v, top: v >= SNOW_MIN_IN ? m.name : null });
  }

  const days: SnowSummaryDay[] = [];
  let [a, b] = dayBounds(Math.max(origin, now));
  while (a < runEnd && days.length < maxDays) {
    const s = Math.max(a, origin), e = Math.min(b, runEnd);
    if (e > s) {
      let best = 0, top: string | null = null;
      const regions: SnowSummaryDay["regions"] = {};
      for (const m of listed) {
        const v = cum(m.id, e) - cum(m.id, s);
        if (v > best) { best = v; top = m.name; }
        if (m.region) { const r = regions[m.region]; if (!r || v > r.inches) regions[m.region] = { inches: v, top: v >= SNOW_MIN_IN ? m.name : null }; }
      }
      // local noon (or the day's part of the run, when the run starts or ends inside it)
      let noon = a; while (Number(hourFmt.format(new Date(noon))) % 24 !== 12 && noon < b) noon += HOUR;
      days.push({ key: nyDayKey(a), name: dayFmt.format(new Date(a + 12 * HOUR)).toUpperCase(), inches: best,
        top: best >= SNOW_MIN_IN ? top : null, t: Math.min(e, Math.max(s, noon)), regions });
    }
    [a, b] = dayBounds(b + HOUR);
  }
  return { origin, runEnd, leader, days, ranges: [...ranges.values()] };
}

