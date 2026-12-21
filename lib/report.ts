/**
 * The break report's numbers (components/report/BreakReport.tsx), worked out from the forecast the rest of the page already
 * scores (lib/forecast.ts forecastFor): nothing here re-runs the model, it only picks the hour and words what the engine said.
 * Kept free of React so it is tested on its own (lib/__tests__/report.test.ts).
 */
import { TIER, TIER_WORD, tierFor, type Tier } from "./colors";
import type { ForecastPoint } from "./forecast";
import { assessWind } from "./quality/windAlign";
import type { Spot, SwellTrain } from "./quality/types";
import type { TideStation } from "./cache";
import { gefsSpread, nwpsNearshore, type SecondOpinions } from "./secondOpinions";

import { byDay, isDaylight } from "./forecast";
export const M_FT = 3.28084;
const C16 = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass16 = (deg: number) => C16[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

const NY = "America/New_York";
const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric" });
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short", day: "numeric" });
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" });
const hourNum = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", hourCycle: "h23" });
/** "4 PM" */
export const hourWord = (t: number) => hourFmt.format(new Date(t)).replace(/\s/g, " ");
/** "Mon 30" */
export const dayWord = (t: number) => { const p = dayFmt.formatToParts(new Date(t)); return `${p.find((x) => x.type === "weekday")?.value} ${p.find((x) => x.type === "day")?.value}`; };
export const localHour = (t: number) => Number(hourNum.format(new Date(t))) % 24;
export const localDay = (t: number) => dayKeyFmt.format(new Date(t));

/** The point nearest `t` (the page's one clock); the first point when no time is picked. */
export function pointAt(points: ForecastPoint[], t: number | null): number {
  if (!points.length) return -1;
  if (t == null) return 0;
  let best = 0, bd = Infinity;
  points.forEach((p, i) => { const d = Math.abs(Date.parse(p.valid_time) - t); if (d < bd) { bd = d; best = i; } });
  return best;
}

export type WindRel = "offshore" | "cross" | "onshore" | "light" | "unknown";
export const WIND_REL_COLOR: Record<WindRel, string> = { offshore: "#3FE08A", cross: "#FFC247", onshore: "#FF7A7A", light: "#B9D3DF", unknown: "#93A7B1" };
const WIND_REL_WORD: Record<WindRel, string> = { offshore: "Offshore", cross: "Cross-shore", onshore: "Onshore", light: "Light", unknown: "Unknown" };
/** The engine's own wind label folded to the four words a surfer uses. */
export function windRel(spot: Spot, w: ForecastPoint["cond"]["wind"]): WindRel {
  if (!w) return "unknown";
  const l = assessWind(spot, w).label;
  return l === "glassy" ? "light" : l === "offshore" || l === "cross-off" ? "offshore" : l === "onshore" || l === "cross-on" ? "onshore" : l === "cross" ? "cross" : "unknown";
}

/** Score component (0–1) in words and colour, for the "why it scores" rows. */
export function componentWord(v: number): { word: string; color: string; bar: string } {
  if (v >= 0.8) return { word: "Ideal", color: "#3FE08A", bar: "#3FE08A" };
  if (v >= 0.5) return { word: "Works", color: "#C9D6DC", bar: "#8FB7C6" };
  if (v >= 0.25) return { word: "Marginal", color: "#FFC247", bar: "#FFC247" };
  return { word: "Against it", color: "#FF9A9A", bar: "#FF7A7A" };
}

export interface ReportTrain { kind: SwellTrain["kind"]; ft: number; tp: number; dp: number; dir: string; share: number; primary: boolean }
/** Trains sorted by energy (H²·T), each with its share of the total, so the table reads biggest first. */
export function trainsOf(trains: SwellTrain[]): ReportTrain[] {
  const e = (t: SwellTrain) => t.hs * t.hs * t.tp;
  const sorted = [...trains].filter((t) => t.hs > 0.03).sort((a, b) => e(b) - e(a)).slice(0, 4);
  const tot = sorted.reduce((a, t) => a + e(t), 0) || 1;
  return sorted.map((t, i) => ({ kind: t.kind, ft: t.hs * M_FT, tp: t.tp, dp: t.dp, dir: `${compass16(t.dp)} ${Math.round(t.dp)}°`, share: e(t) / tot, primary: i === 0 }));
}

export interface ReportHour { faceRange?: { lo: number; hi: number }; t: number; i: number; ft: number; score: number; tier: Tier; spreadFt: number | null; windKts: number | null; windFrom: number | null; rel: WindRel; tideM: number | null; dayStart: boolean;
  /** the dominant train at this hour (period s, height ft, from deg), for the stacked graphs */ tp: number | null; swellFt: number | null; swellFrom: number | null;
  /** local hour 0-23, and whether it is a daylight hour (7 AM to 4 PM starts, the week list's own rule) */ hour: number; light: boolean }
export interface ReportDay { key: string; label: string; t: number; ft: number; score: number; tier: Tier; detail: string }

export interface Report {
  t: number; idx: number; ft: number; score: number; tier: Tier; tierWord: string; tierColor: string;
  faceRange?: { lo: number; hi: number };
  reasons: string[];
  spreadFt: number | null; confidence: "high" | "medium" | "low" | null;
  trains: ReportTrain[];
  wind: null | { kts: number; gust: number | null; from: number; dir: string; rel: WindRel; relWord: string; color: string };
  tide: null | { ft: number; rising: boolean; next: { t: number; ft: number; type: "H" | "L" } | null };
  why: Array<{ label: string; v: number; word: string; color: string; bar: string }>;
  breaker: string | null;
  rip: null | { pct: number; word: string; color: string };
  nearshore: null | { ft: number; tp: number | null; contour: string };
  hours: ReportHour[];
  days: ReportDay[];
  sources: string[];
}

const ripOf = (p: number) => (p >= 70 ? { word: "High", color: "#FF7A7A" } : p >= 35 ? { word: "Moderate", color: "#FFC247" } : { word: "Low", color: "#3FE08A" });

/** Everything the report shows for the hour nearest `t`: the hour itself, the next `span` hours for the chart, and the week. */
export function buildReport(spot: Spot, points: ForecastPoint[], t: number | null, opts: { tide?: TideStation | null; second?: SecondOpinions | null; span?: number; from?: number | null } = {}): Report | null {
  const idx = pointAt(points, t);
  if (idx < 0) return null;
  const p = points[idx], tt = Date.parse(p.valid_time), r = p.result, c = p.cond;
  const tier = tierFor(r.score);
  const second = opts.second ?? null;
  const spreadRow = second ? gefsSpread(second.gefs, spot.id, p.valid_time) : null;
  const spreadFt = spreadRow?.hs_spread != null ? spreadRow.hs_spread * M_FT : null;
  const servedHs = c.trains.length ? Math.sqrt(c.trains.reduce((a, x) => a + x.hs * x.hs, 0)) : null;
  const rel = spreadRow?.hs_spread != null && servedHs != null ? spreadRow.hs_spread / Math.max(servedHs, 0.5) : null;
  const near = second ? nwpsNearshore(second.nwps, spot.id, p.valid_time) : null;

  const w = c.wind;
  const wr = windRel(spot, w);
  const wind = w ? { kts: Math.round(w.speed_kts), gust: w.gust_kts != null && w.gust_kts > w.speed_kts ? Math.round(w.gust_kts) : null, from: Math.round(w.dir_from_deg), dir: `${compass16(w.dir_from_deg)} ${Math.round(w.dir_from_deg)}°`, rel: wr, relWord: WIND_REL_WORD[wr], color: WIND_REL_COLOR[wr] } : null;

  // tide: the station's own series around this hour, with the next turn from its high/low list
  let tide: Report["tide"] = null;
  const st = opts.tide ?? null;
  if (c.tide) {
    const after = st?.hilo.map((h) => ({ t: Date.parse(h.t), ft: h.v * M_FT, type: h.type })).find((h) => h.t > tt) ?? null;
    const nextPt = points[idx + 1]?.cond.tide?.height_m;
    const rising = after ? after.type === "H" : nextPt != null ? nextPt > c.tide.height_m : c.tide.phase === "rising";
    tide = { ft: c.tide.height_m * M_FT, rising, next: after };
  }

  const comp = r.components;
  const why = ([["Size", comp.swell_size], ["Period", comp.swell_period], ["Direction", comp.swell_angle], ["Wind", comp.wind], ["Tide", comp.tide]] as const)
    .map(([label, v]) => ({ label, v, ...componentWord(v) }));

  const from = opts.from ?? null, span = opts.span ?? 72;
  const first = from != null ? Math.max(0, pointAt(points, from)) : 0;
  const start = t != null && (idx < first || idx >= first + span)
    ? Math.max(0, Math.min(idx - Math.floor(span / 3), points.length - span)) : first;
  const hours: ReportHour[] = points.slice(start, start + span).map((q, k) => {
    const qt = Date.parse(q.valid_time), sr = second ? gefsSpread(second.gefs, spot.id, q.valid_time) : null;
    return { faceRange: q.result.faceRange, t: qt, i: start + k, ft: q.result.face_ft, score: q.result.score, tier: tierFor(q.result.score), spreadFt: sr?.hs_spread != null ? sr.hs_spread * M_FT : null,
      windKts: q.cond.wind?.speed_kts ?? null, windFrom: q.cond.wind?.dir_from_deg ?? null, rel: windRel(spot, q.cond.wind), tideM: q.cond.tide?.height_m ?? null, dayStart: localHour(qt) === 0,
      tp: q.result.dominant?.tp ?? null, swellFt: q.result.dominant ? q.result.dominant.hs * M_FT : null, swellFrom: q.result.dominant?.dp ?? null, hour: localHour(qt), light: isDaylight(qt, spot.location) };
  });

  const cutoff = from == null ? -Infinity : Math.floor(from / 3600000) * 3600000;
  const days: ReportDay[] = byDay(points.filter(q => Date.parse(q.valid_time) >= cutoff), spot.location)
    .filter(day => isDaylight(Date.parse(day.best.valid_time), spot.location))
    .slice(0, 7).map(({day:key, best:q}) => {
    const qt = Date.parse(q.valid_time), d = q.result.dominant, ww = q.cond.wind;
    const bits = [d ? `${(d.hs * M_FT).toFixed(1)} ft · ${Math.round(d.tp)} s ${compass16(d.dp)}` : null, ww ? `${Math.round(ww.speed_kts)} kt ${compass16(ww.dir_from_deg)}` : null].filter(Boolean);
    return { key, label: dayWord(qt), t: qt, ft: q.result.face_ft, score: q.result.score, tier: tierFor(q.result.score), detail: bits.join(" · ") };
  });

  const sources = [
    c.blend ? "GFS-Wave + ECMWF WAM (Open-Meteo, CC BY 4.0)" : "NOAA GFS-Wave",
    c.calibration && c.calibration.weight > 0 ? `buoy ${c.calibration.buoy} corrected` : null,
    c.wind?.source === "hrrr" ? "HRRR wind" : c.wind ? "GFS wind" : null,
    spreadRow ? "GEFS spread" : null,
    near ? "NWS nearshore (NWPS)" : null,
    `NOAA tides ${spot.tide.station_id}`,
  ].filter((x): x is string => !!x);

  return {
    faceRange: r.faceRange, t: tt, idx, ft: r.face_ft, score: Math.round(r.score), tier, tierWord: TIER_WORD[tier], tierColor: TIER[tier],
    reasons: r.reasons.slice(0, 3),
    spreadFt, confidence: rel == null ? null : rel < 0.15 ? "high" : rel < 0.3 ? "medium" : "low",
    trains: trainsOf(c.trains), wind, tide, why,
    breaker: r.nearshore?.breaker && r.nearshore.breaker !== "unknown" ? r.nearshore.breaker.charAt(0).toUpperCase() + r.nearshore.breaker.slice(1) : null,
    rip: near?.rip_prob != null ? { pct: Math.round(near.rip_prob), ...ripOf(near.rip_prob) } : null,
    nearshore: near ? { ft: near.hs_m * M_FT, tp: near.tp_s, contour: near.contour === "5m" ? "5 m depth" : "20 m depth" } : null,
    hours, days, sources,
  };
}
