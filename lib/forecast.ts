/** Whole-horizon forecast for one spot: one scored point per hour, recomputed from the forcing. Shared by the map page and the spot page. */
import { acceptEcmwf, type Bathymetry, type Calibration, type EcmwfSpots, type HrrrSpots, type NearshoreSpots, type TideStation, type Ww3Index, type Ww3Spots } from "./cache";
import { conditionsFor } from "./conditions";
import { scoreSpot, type Conditions, type ScoreBreakdown, type Spot } from "./quality";
import { sunTimes } from "./sun";

export interface ForecastPoint { hour: number; valid_time: string; cond: Conditions; result: ScoreBreakdown }

export interface ForecastData {
  ww3: { index: Ww3Index; spots: Ww3Spots } | null;
  hrrr: { index: { steps: Array<{ hour: number; valid_time: string; file: string }>; cycle: string }; spots: HrrrSpots } | null;
  tides: Record<string, TideStation>;
  cal: Calibration | null;
  bathy: Bathymetry;
  /** ECMWF WAM from the same run folder (50/50 spot-height blend). Absent, null or over 12 h from the GFS cycle = GFS-Wave only. */
  ecmwf?: EcmwfSpots | null;
  /** The clock the buoy correction's freshness is judged at (the page's poll time); 0 or absent = now. */
  checkedAt?: number;
  /** Ray-traced nearshore coefficients (waveray) from the same run folder. Absent or another cycle = hand-set shadow sectors. */
  nearshore?: NearshoreSpots | null;
}

export function forecastFor(spot: Spot, d: ForecastData): ForecastPoint[] {
  if (!d.ww3) return [];
  const w = d.ww3.spots.spots.find((s) => s.id === spot.id)?.series;
  const h = d.hrrr?.spots.spots.find((s) => s.id === spot.id)?.series;
  const tide = d.tides[spot.tide.station_id] ?? null;
  const bathy = d.bathy.spots[spot.id] ?? null;
  // Optional layer: a malformed spot or record falls back to GFS-Wave for that spot or hour, never breaks the forecast. Sorted
  // once; each hour hands waveAt only the bracketing pair, which gives the same answer as the whole series without
  // re-sorting ~180 records every hour (that doubled the cost of a full recompute).
  // served only within 12 h of the GFS cycle (acceptEcmwf, the rule the worker's calibration basis also follows)
  const e = acceptEcmwf(d.ecmwf, d.ww3.index.cycle)?.spots.find((s) => s?.id === spot.id)?.series;
  const eRows = (Array.isArray(e) ? e : []).filter((r) => typeof r?.valid_time === "string" && Number.isFinite(Date.parse(r.valid_time)))
    .sort((a, b) => Date.parse(a.valid_time) - Date.parse(b.valid_time));
  const eMs = eRows.map((r) => Date.parse(r.valid_time));
  let j = 0;
  // a correction computed for another GFS cycle is never applied (the lead it fades over is counted from the served cycle)
  const cal = d.cal?.cycle === d.ww3.index.cycle ? d.cal : null, now = d.checkedAt || Date.now();
  const ns = d.nearshore?.cycle === d.ww3.index.cycle ? d.nearshore.spots.find((s) => s?.id === spot.id)?.series : undefined;
  const nearshore = Array.isArray(ns) ? ns : undefined;
  const steps = d.ww3.index.steps;
  if (!steps.length) return [];
  const out: ForecastPoint[] = [];
  const start = Date.parse(steps[0].valid_time), end = Date.parse(steps.at(-1)!.valid_time);
  for (let t = start; t <= end; t += 3_600_000) {
    const valid_time = new Date(t).toISOString(), hour = (t - Date.parse(d.ww3.index.cycle)) / 3_600_000;
    while (j < eMs.length && eMs[j] < t) j++;
    const ecmwf = Array.isArray(e) ? eRows.slice(Math.max(0, j - 1), j + 1) : undefined;
    const cond = conditionsFor(spot, valid_time, w, h, tide, cal, bathy, { ecmwf, leadH: hour, now, nearshore });
    if (cond.wave_status === "missing") continue;
    out.push({ hour, valid_time, cond, result: scoreSpot(spot, cond) });
  }
  return out;
}

/** Does any hour carry the ECMWF blend (Open-Meteo data, CC BY 4.0: the page must credit it next to the heights)? */
export const usesEcmwf = (points: ForecastPoint[]) => points.some((p) => !!p.cond.blend);
/** Buoys whose correction these heights actually carry (applied at some hour, weight > 0), for the disclosure. */
export const correctionBuoys = (points: ForecastPoint[]) =>
  [...new Set(points.flatMap((p) => (p.cond.calibration && p.cond.calibration.weight > 0 ? [p.cond.calibration.buoy] : [])))].sort();

/** Is the instant between sunrise and sunset at `loc` (New York civil day)? */
export function isDaylight(t: number, loc: { lat: number; lon: number }): boolean {
  const s = sunTimes(dayKey.format(new Date(t)), loc.lat, loc.lon);
  return !!s && t >= s.rise && t <= s.set;
}
/**
 * Best scoring point. With `loc`, daylight hours only (a best window at 1 AM is no use), falling back to any hour when the
 * set has no daylight. Ties go to the bigger surf, then the earlier hour (was: always the earliest, often midnight).
 * An hour is judged by the worst of itself and its neighbours (a three-hour window): a one-hour lull between two
 * onshore blows (Tue 2026-10-13 11 AM at The Wall: 15 kt at 8, 7 kt at 11, 16 kt at 5) is not a session.
 */
export function bestWindow(points: ForecastPoint[], loc?: { lat: number; lon: number }) {
  if (!points.length) return null;
  const held = windowScores(points);
  const day = loc ? points.filter((p) => isDaylight(Date.parse(p.valid_time), loc)) : [];
  const pool = day.length ? day : points;
  const s = (p: ForecastPoint) => held.get(p) ?? p.result.score;
  return pool.reduce((b, p) => (s(p) > s(b) || (s(p) === s(b) && p.result.face_ft > b.result.face_ft) ? p : b), pool[0]);
}
/** Each point's score held over the hours either side of it (consecutive hours only; a gap in the series ends the window). */
export function windowScores(points: ForecastPoint[]): Map<ForecastPoint, number> {
  const out = new Map<ForecastPoint, number>();
  for (let i = 0; i < points.length; i++) {
    let v = points[i].result.score;
    for (const j of [i - 1, i + 1]) {
      const q = points[j];
      if (q && Math.abs(Date.parse(q.valid_time) - Date.parse(points[i].valid_time)) <= 3_600_000) v = Math.min(v, q.result.score);
    }
    out.set(points[i], v);
  }
  return out;
}

const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

export function byDay(points: ForecastPoint[], loc?: { lat: number; lon: number }): Array<{ day: string; points: ForecastPoint[]; best: ForecastPoint }> {
  const groups = new Map<string, ForecastPoint[]>();
  for (const p of points) {
    const k = dayKey.format(new Date(p.valid_time));
    const group = groups.get(k);
    if (group) group.push(p); else groups.set(k, [p]);
  }
  return [...groups.entries()].map(([day, pts]) => ({ day, points: pts, best: bestWindow(pts, loc)! }));
}

const localHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });

/** The step used to draw the map layers for a day: the one nearest 12:00 New York time (today: nearest to now). */
export function representativePoint(points: ForecastPoint[], day: string, todayKey: string): ForecastPoint | null {
  const pts = points.filter((p) => dayKey.format(new Date(p.valid_time)) === day);
  if (!pts.length) return null;
  const noon = pts.find((p) => localHour.format(new Date(p.valid_time)) === "12");
  const target = day === todayKey ? Date.now() : Date.parse((noon ?? pts[Math.floor(pts.length / 2)]).valid_time);
  return pts.reduce((b, p) => (Math.abs(Date.parse(p.valid_time) - target) < Math.abs(Date.parse(b.valid_time) - target) ? p : b), pts[0]);
}
export const dayKeyOf = (iso: string | number) => dayKey.format(new Date(iso));
