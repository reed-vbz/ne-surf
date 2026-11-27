/**
 * The phone layout's answers in words (D · "A + C", Reed's pick 2026-10-18): what the sheet says first on each face. Surf: the
 * week's good windows (a day, an hour and the breaks that are Good then) and each day's best for the week strip; Weather: the
 * wind along the coast; Snow: one line for New England's mountains. Built from the same points as the pins, the place sheet and
 * the drawer, so the sheet never disagrees with them. Pure; app/page.tsx and the map feed it.
 */
import type { Tier } from "./colors";

export const TIER_RANK: Record<Tier, number> = { poor: 0, moderate: 1, green: 2 };
const NY = "America/New_York";
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" });
const weekdayFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short" });
const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", hourCycle: "h23" });
/** the local date of an instant, YYYY-MM-DD */
export const localDay = (t: number) => dayKeyFmt.format(new Date(t));
/** "Thu" */
export const weekdayWord = (t: number) => weekdayFmt.format(new Date(t));
/** "5 PM", "noon", "midnight" */
export function hourWord(t: number): string {
  const h = Number(hourFmt.format(new Date(t))) % 24;
  return h === 0 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} AM` : `${h - 12} PM`;
}

/** One forecast hour at a break, as the answers read it. */
export interface BreakHour {
  t: number;
  /** estimated face height, feet */ ft: number;
  tier: Tier; score: number;
  windKts: number | null;
  /** the break's own wind word (lib/quality assessWind): "glassy", "offshore", "cross-off", "cross", "cross-on", "onshore" */
  windLabel: string | null;
  /** the dominant swell: its height (ft) and period (s) */ swellFt: number | null; tp: number | null;
  /** between sunrise and sunset at the break (lib/forecast isDaylight): a window is an hour you can surf */ daylight: boolean;
}
/** One break: its hours, and each local day's best hour as the forecast picks it (daylight only). */
export interface BreakForecast {
  id: string; name: string;
  /** "NH", "ME", "MA" */ state: string;
  hours: BreakHour[];
  /** local day → the time of that day's best hour */ bestOf: Record<string, number>;
}

/** A good window: the hour a day's best breaks share, and the breaks that are at the day's best rating then. */
export interface SurfWindow {
  day: string; t: number; tier: Tier;
  /** at that hour, biggest first */
  breaks: Array<{ id: string; name: string; state: string; ft: number; score: number }>;
  ftLo: number; ftHi: number;
  wind: { lo: number; hi: number; label: string | null } | null;
  swell: { ft: number; tp: number } | null;
}
/** A day of the week strip: the best rating any break reaches that day, the biggest height at that rating, and the window's hour. */
export interface SurfDay { day: string; tier: Tier | null; ft: number | null; t: number | null }
export interface SurfWeek {
  /** the best window of the coming days (the best rating, then the best score); null before the forecast is in */
  best: SurfWindow | null;
  /** the soonest other window at Good, when the best one is Good */
  also: SurfWindow | null;
  /** every day with a Good window, soonest first */
  good: SurfWindow[];
  days: SurfDay[];
}

const nearest = (hours: BreakHour[], t: number, maxMs = 90 * 60_000): BreakHour | null => {
  let best: BreakHour | null = null, dt = Infinity;
  for (const h of hours) { const d = Math.abs(h.t - t); if (d < dt) { dt = d; best = h; } }
  return dt <= maxMs ? best : null;
};
const halfFt = (v: number) => Math.round(v * 2) / 2;

/** The window of one local day, or null when no break has a forecast that day. `from`: hours before it are past (today). */
export function dayWindow(breaks: BreakForecast[], day: string, from = -Infinity): SurfWindow | null {
  // each break's best hour of the day (today: the best that is still to come)
  const bests: Array<{ b: BreakForecast; h: BreakHour }> = [];
  for (const b of breaks) {
    let h: BreakHour | null = null;
    const pick = b.bestOf[day];
    if (pick != null && pick >= from) h = nearest(b.hours, pick, 1);
    if (!h && from > -Infinity) {
      // today, past the forecast's own pick: the best of the daylight hours still to come (none after sunset)
      for (const x of b.hours) if (x.daylight && x.t >= from && localDay(x.t) === day && (!h || x.score > h.score)) h = x;
    }
    if (h) bests.push({ b, h });
  }
  if (!bests.length) return null;
  const top = bests.reduce((m, x) => Math.max(m, TIER_RANK[x.h.tier]), 0);
  const tier = (Object.keys(TIER_RANK) as Tier[]).find((k) => TIER_RANK[k] === top)!;
  // the hour that holds the most breaks at that rating (then the most score): a window is one time you can be there
  let pick: { t: number; members: SurfWindow["breaks"]; hours: BreakHour[]; score: number } | null = null;
  for (const t of new Set(bests.filter((x) => x.h.tier === tier).map((x) => x.h.t))) {
    const members: SurfWindow["breaks"] = [], hours: BreakHour[] = [];
    for (const b of breaks) {
      const h = nearest(b.hours, t, 1);
      if (h && h.tier === tier) { members.push({ id: b.id, name: b.name, state: b.state, ft: h.ft, score: h.score }); hours.push(h); }
    }
    const score = members.reduce((s, m) => s + m.score, 0);
    if (!pick || members.length > pick.members.length || (members.length === pick.members.length && score > pick.score)) pick = { t, members, hours, score };
  }
  if (!pick || !pick.members.length) return null;
  pick.members.sort((a, b) => b.ft - a.ft || b.score - a.score);
  const winds = pick.hours.filter((h) => h.windKts != null);
  const labels = new Map<string, number>();
  for (const h of winds) if (h.windLabel && h.windLabel !== "unknown") labels.set(h.windLabel, (labels.get(h.windLabel) ?? 0) + 1);
  const label = [...labels.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const swells = pick.hours.filter((h) => h.swellFt != null && h.tp != null);
  return {
    day, t: pick.t, tier, breaks: pick.members,
    ftLo: halfFt(Math.min(...pick.members.map((m) => m.ft))), ftHi: halfFt(Math.max(...pick.members.map((m) => m.ft))),
    wind: winds.length ? { lo: Math.round(Math.min(...winds.map((h) => h.windKts!))), hi: Math.round(Math.max(...winds.map((h) => h.windKts!))), label } : null,
    swell: swells.length ? { ft: Math.max(...swells.map((h) => h.swellFt!)), tp: Math.round(swells.reduce((s, h) => s + h.tp!, 0) / swells.length) } : null,
  };
}

const better = (a: SurfWindow, b: SurfWindow) =>
  TIER_RANK[a.tier] - TIER_RANK[b.tier] || Math.max(...a.breaks.map((x) => x.score)) - Math.max(...b.breaks.map((x) => x.score)) || b.t - a.t;

/** The week the strip shows (`days`, local keys), read at `now`: today counts only the daylight hours still to come. */
export function surfWeek(breaks: BreakForecast[], days: string[], now: number): SurfWeek {
  const today = localDay(now);
  const windows = days.map((d) => dayWindow(breaks, d, d === today ? now : -Infinity));
  const strip: SurfDay[] = days.map((d, i) => {
    const w = windows[i];
    if (!w) return { day: d, tier: null, ft: null, t: null };
    // the strip's number: the biggest day-best among the breaks at the day's rating (a break's best may sit at another hour)
    let ft = w.ftHi;
    for (const b of breaks) {
      const pick = b.bestOf[d]; if (pick == null) continue;
      const h = nearest(b.hours, pick, 1);
      if (h && h.tier === w.tier && (d !== today || h.t >= now)) ft = Math.max(ft, halfFt(h.ft));
    }
    return { day: d, tier: w.tier, ft, t: w.t };
  });
  const open = windows.filter((w): w is SurfWindow => !!w);
  const best = open.length ? open.reduce((a, b) => (better(b, a) > 0 ? b : a)) : null;
  const good = open.filter((w) => w.tier === "green").sort((a, b) => a.t - b.t);
  const also = best?.tier === "green" ? good.find((w) => w.day !== best.day) ?? null : null;
  return { best, also, good, days: strip };
}

/** Right now along the coast: the height range across the breaks (half feet) and the best rating. */
export function surfNow(breaks: BreakForecast[], now: number): { lo: number; hi: number; tier: Tier } | null {
  const hs = breaks.map((b) => nearest(b.hours, now)).filter((h): h is BreakHour => !!h);
  if (!hs.length) return null;
  const top = hs.reduce((m, h) => Math.max(m, TIER_RANK[h.tier]), 0);
  return { lo: halfFt(Math.min(...hs.map((h) => h.ft))), hi: halfFt(Math.max(...hs.map((h) => h.ft))), tier: (Object.keys(TIER_RANK) as Tier[]).find((k) => TIER_RANK[k] === top)! };
}

const STATE_WORD: Record<string, string> = { ME: "Maine", NH: "New Hampshire", MA: "Massachusetts", RI: "Rhode Island" };
const STATE_SHORT: Record<string, string> = { ME: "Maine", NH: "NH", MA: "Mass.", RI: "RI" };
/** "at Fortunes Rocks", "at 2 Maine breaks", "at 3 breaks" */
export function whereWords(w: SurfWindow): string {
  if (w.breaks.length === 1) return `at ${w.breaks[0].name}`;
  const states = new Set(w.breaks.map((b) => b.state));
  const one = states.size === 1 ? STATE_WORD[[...states][0]] : null;
  return `at ${w.breaks.length} ${one ? `${one} ` : ""}breaks`;
}
/** "in NH", "in Maine", "at Fortunes Rocks", "at 3 breaks": the short form for a one-line row */
export function whereShort(w: SurfWindow): string {
  if (w.breaks.length === 1) return `at ${w.breaks[0].name}`;
  const states = new Set(w.breaks.map((b) => b.state));
  return states.size === 1 && STATE_SHORT[[...states][0]] ? `in ${STATE_SHORT[[...states][0]]}` : `at ${w.breaks.length} breaks`;
}
/** "Glassy, 4 kt", "Offshore, 6–8 kt", "Cross-shore, 12 kt", "8 kt" */
export function windWords(w: SurfWindow["wind"]): string | null {
  if (!w) return null;
  const kts = w.lo === w.hi ? `${w.hi} kt` : `${w.lo}–${w.hi} kt`;
  const word = !w.label ? null : w.label === "glassy" ? "Glassy" : w.label === "offshore" ? "Offshore" : w.label === "onshore" ? "Onshore" : w.label === "cross-off" ? "Cross-offshore" : w.label === "cross-on" ? "Cross-onshore" : "Cross-shore";
  return word ? `${word}, ${kts}` : kts;
}

/** "north-northwest" from 337.5° (the direction the wind comes from). */
const COMPASS = ["north", "north-northeast", "northeast", "east-northeast", "east", "east-southeast", "southeast", "south-southeast", "south", "south-southwest", "southwest", "west-southwest", "west", "west-northwest", "northwest", "north-northwest"];
export const compassWords = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

/** The wind along the coast at one hour: "9–10 kt from the north-northwest, offshore at most breaks". Null without wind. */
export function coastWindWords(winds: Array<{ kts: number | null; from: number | null; label: string | null }>): string | null {
  const w = winds.filter((x): x is { kts: number; from: number; label: string | null } => x.kts != null && x.from != null && Number.isFinite(x.kts) && Number.isFinite(x.from));
  if (!w.length) return null;
  const lo = Math.round(Math.min(...w.map((x) => x.kts))), hi = Math.round(Math.max(...w.map((x) => x.kts)));
  const kts = lo === hi ? `${hi} kt` : `${lo}–${hi} kt`;
  if (hi < 5) return `Light, ${kts}: glassy at the breaks`;
  // the mean direction of the stronger winds (a 2 kt breeze has no direction worth naming)
  const strong = w.filter((x) => x.kts >= 5);
  const sx = strong.reduce((s, x) => s + Math.sin((x.from * Math.PI) / 180), 0), sy = strong.reduce((s, x) => s + Math.cos((x.from * Math.PI) / 180), 0);
  const dir = (Math.atan2(sx, sy) * 180) / Math.PI;
  const counts = new Map<string, number>();
  for (const x of strong) {
    const k = !x.label || x.label === "unknown" ? null : x.label === "glassy" ? null : x.label.startsWith("cross") ? "cross-shore" : x.label;
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const [word, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const share = word ? (n === strong.length ? "" : n / strong.length >= 0.5 ? " at most breaks" : null) : null;
  return `${kts} from the ${compassWords(dir)}${word && share !== null ? `, ${word}${share}` : ""}`;
}

/** New England's ranges in the mountain catalogue (lib/mountains.ts MOUNTAIN_REGIONS), with the words a sentence uses. */
export const NE_RANGES: Record<string, string> = { "White Mtns": "the White Mountains", Greens: "the Green Mountains", "W Maine": "western Maine", Berkshires: "the Berkshires" };
export const RANGE_WORD: Record<string, string> = {
  ...NE_RANGES, Adirondacks: "the Adirondacks", "Tug Hill": "Tug Hill", Catskills: "the Catskills", "Poconos / central PA": "the Poconos",
  "Quebec Appalachians": "the Quebec Appalachians", Laurentians: "the Laurentians", "Gaspe / Chic-Chocs": "the Chic-Chocs", "Cote-Nord": "the Côte-Nord",
  "New Brunswick": "New Brunswick", "Nova Scotia": "Nova Scotia", "Cape Breton": "Cape Breton", "Western Newfoundland": "western Newfoundland", Other: "the region",
};
/** Below this a range reads as dry (lib/snowSummary SNOW_MIN_IN). */
const DRY_IN = 0.1;
/**
 * The Snow face's sentence: New England's ranges through the run's end ("through Wed Oct 28"). `ranges`: each range's most new
 * snow at a summit through the run and where (lib/snowSummary). Dry everywhere in New England → said in words, never a 0.
 */
export function snowWords(ranges: Array<{ region: string; inches: number; top: string | null }>, through: string): { headline: string; wet: Array<{ range: string; inches: number; top: string }> } {
  const wet = ranges.filter((r) => r.region in NE_RANGES && r.inches >= DRY_IN && r.top)
    .sort((a, b) => b.inches - a.inches).map((r) => ({ range: NE_RANGES[r.region], inches: r.inches, top: r.top! }));
  if (!wet.length) return { headline: `No new snow in New England's mountains through ${through}.`, wet };
  const lead = wet[0], n = wet.length;
  // under an inch everywhere is a dusting, said once for all of it
  const headline = lead.inches < 1
    ? (n > 1 ? `A dusting in ${n} New England ranges by ${through}, the most at ${lead.top}.` : `A dusting at ${lead.top} by ${through}.`)
    : `Up to ${Math.round(lead.inches)} in at ${lead.top} by ${through}${n > 1 ? `; snow in ${n} New England ranges` : ""}.`;
  return { headline, wet };
}
