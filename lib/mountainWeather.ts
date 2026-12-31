/**
 * Weather at a mountain, read live from the official point forecast the moment a panel or page asks for it (no worker, no
 * cache on disk). Only request the mountain on screen.
 *
 * US (ids ending in a state): the NWS API, https://api.weather.gov — `points/{lat},{lon}` names the office and grid cell, then
 * that cell's `forecast` (12-hour periods, 7 days) and `forecast/hourly` (156 hours). The forecast is for the 2.5 km grid cell
 * holding the summit, at the cell's mean elevation (the response says which), not for the summit itself: the panel says so.
 * Revalidate at the origin after the shared 20-minute cache window.
 *
 * Canada (ids ending -qc/-nb/-nl/-ns): Environment Canada's city-page forecast, from the MSC GeoMet OGC API
 * (`collections/citypageweather-realtime`), for the nearest city page to the mountain; see `loadEccc`.
 */

import { timeoutSignal } from "./abort";

export interface WxPeriod {
  /** NWS "This Afternoon", "Tonight", "Wednesday" / ECCC "Today", "Tonight", "Wednesday" */
  name: string;
  start: number;
  end?: number;
  day: boolean;
  tempF: number | null;
  /** "40 to 45 mph", "15 km/h gusting to 30" — the source's own words */
  wind: string | null;
  windDir: string | null;
  /** "Freezing Rain", "Chance Rain Showers" */
  short: string;
  /** probability of precipitation, 0–100 or null */
  pop: number | null;
}
export interface WxHour { t: number; end?: number; tempF: number | null; wind: string | null; windDir: string | null; short: string; pop: number | null }
export interface MountainWeather {
  source: "nws" | "eccc";
  /** "NWS Gray/Portland (GYX)" / "Environment Canada · Mont-Tremblant" */
  sourceWord: string;
  /** elevation the forecast is for (the grid cell for NWS; the city page's town for ECCC), metres, if the source says */
  elevM: number | null;
  /** the forecast's issue time */
  updated: number | null;
  hourlyUpdated: number | null;
  periods: WxPeriod[];
  hours: WxHour[];
  /** the source's own page for this forecast */
  page: string;
}

const CANADA_SUFFIX = new Set(["qc", "nb", "nl", "ns", "pe", "on"]);
export const higherSummitsForecast = (id: string) =>
  id === "mount-washington-nh" || id === "tuckerman-ravine-nh"
    ? "https://mountwashington.org/weather/higher-summits-forecast/" : null;
const CANADA_REGION = new Set(["Laurentians", "Gaspe / Chic-Chocs", "Quebec Appalachians", "New Brunswick", "Western Newfoundland", "Cape Breton", "Nova Scotia", "Cote-Nord"]);
/** Canada by the catalogue's region, else by the id's province suffix (ids may end in a disambiguating digit: `-qc-2`). */
export function isCanadian(m: { id: string; region?: string }): boolean {
  if (m.region && CANADA_REGION.has(m.region)) return true;
  const parts = m.id.replace(/-\d+$/, "").split("-");
  return CANADA_SUFFIX.has(parts[parts.length - 1]);
}

const POINT_TTL = 20 * 60_000;
const HOUR = 3_600_000;
function issuedAt(time: unknown) {
  if (typeof time !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/.test(time)) return null;
  const t = Date.parse(time);
  return Number.isFinite(t) ? t : null;
}

const recent = (t: number | null, now: number) => t !== null && now - t < 18 * HOUR && t <= now + 300_000;

/** Publication age uses the clock. Only the valid interval follows the storm cursor. */
export function pointHourAt(w: MountainWeather, at: number, now: number) {
  return recent(w.hourlyUpdated, now)
    ? w.hours.find(h => h.t <= at && at < Math.min(h.t + HOUR, h.end ?? Infinity)) ?? null
    : null;
}

/** ECCC can start at the next hour. Label it separately on the report. */
export function mountainForecastAt(w: MountainWeather, now: number) {
  const current = pointHourAt(w, now, now);
  const next = current || !recent(w.hourlyUpdated, now) ? undefined : w.hours.find(h => h.t > now && h.t <= now + HOUR);
  const periods = recent(w.updated, now) ? w.periods.filter(p => p.end === undefined || now < p.end) : [];
  return { hour: current ?? next ?? null, upcoming: !!next, periods };
}

const cache = new Map<string, { at: number; p: Promise<MountainWeather> }>();

export function refreshPointIn(id: string) {
  const hit = cache.get(id);
  return hit ? Math.max(1000, Math.min(POINT_TTL, hit.at + POINT_TTL - Date.now())) : POINT_TTL;
}

/** The weather for one mountain; one in-flight request per mountain, kept 20 minutes. */
export function loadMountainWeather(m: { id: string; lat: number; lon: number; region?: string }, signal?: AbortSignal): Promise<MountainWeather> {
  const hit = cache.get(m.id);
  const at = Date.now();
  if (hit && at >= hit.at && at - hit.at < POINT_TTL) return hit.p;
  for (const [id, item] of cache) if (at - item.at >= POINT_TTL) cache.delete(id);
  if (cache.size >= 24) cache.delete(cache.keys().next().value!);
  const p: Promise<MountainWeather> = (isCanadian(m) ? loadEccc(m, signal) : loadNws(m, signal)).catch((e) => {
    if (cache.get(m.id)?.p === p) cache.delete(m.id);
    throw e;
  });
  cache.set(m.id, { at, p });
  return p;
}

async function getJson(url: string, signal?: AbortSignal, accept = "application/geo+json"): Promise<unknown> {
  const r = await fetch(url, { signal: timeoutSignal(12000, signal), cache: "no-cache", headers: { Accept: accept } });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

// --------------------------------------------------------------------------------------------------------------------- NWS

interface NwsPeriod { name?: string; startTime?: string; endTime?: string; isDaytime?: boolean; temperature?: number; temperatureUnit?: string; windSpeed?: string; windDirection?: string; shortForecast?: string; probabilityOfPrecipitation?: { value?: number | null } }

function nwsPeriod(x: NwsPeriod, hourly: boolean): WxPeriod {
  const t = num(x.temperature);
  return {
    name: hourly ? "" : x.name ?? "", start: issuedAt(x.startTime) ?? NaN, end: issuedAt(x.endTime) ?? NaN, day: !!x.isDaytime,
    tempF: t === null ? null : x.temperatureUnit === "C" ? Math.round((t * 9) / 5 + 32) : x.temperatureUnit === "F" ? t : null,
    wind: str(x.windSpeed), windDir: str(x.windDirection), short: x.shortForecast ?? "", pop: num(x.probabilityOfPrecipitation?.value),
  };
}

async function loadNws(m: { lat: number; lon: number }, signal?: AbortSignal): Promise<MountainWeather> {
  const pt = rec(rec(await getJson(`https://api.weather.gov/points/${m.lat.toFixed(4)},${m.lon.toFixed(4)}`, signal)).properties);
  const forecastUrl = str(pt.forecast), hourlyUrl = str(pt.forecastHourly);
  const part = (url: string | null) => url ? getJson(url, signal).catch(() => null) : null;
  const [fc, hr] = await Promise.all([part(forecastUrl), part(hourlyUrl)]);
  if (!fc && !hr) throw new Error("NWS: no grid for this point");
  const fp = rec(rec(fc).properties), hp = rec(rec(hr).properties);
  const valid = (source: unknown, hourly: boolean) => (Array.isArray(source) ? source : [])
    .map(x => nwsPeriod(rec(x), hourly))
    .filter(p => p.end !== undefined && p.end > p.start)
    .sort((a, b) => a.start - b.start);
  const periods = valid(fp.periods, false);
  const hours = valid(hp.periods, true).map(p => ({
    t: p.start, end: p.end, tempF: p.tempF, wind: p.wind, windDir: p.windDir, short: p.short, pop: p.pop,
  }));
  const office = str(pt.gridId) ?? "", relLoc = rec(rec(pt.relativeLocation).properties);
  const near = str(relLoc.city) && str(relLoc.state) ? `${relLoc.city}, ${relLoc.state}` : null;
  const updated = issuedAt(fp.updateTime) ?? issuedAt(fp.updated);
  return {
    source: "nws", sourceWord: `NWS ${office}${near ? ` · near ${near}` : ""}`,
    elevM: num(rec(fp.elevation).value) ?? num(rec(hp.elevation).value), updated,
    hourlyUpdated: issuedAt(hp.updateTime) ?? issuedAt(hp.updated),
    periods, hours, page: `https://forecast.weather.gov/MapClick.php?lat=${m.lat.toFixed(4)}&lon=${m.lon.toFixed(4)}`,
  };
}

// -------------------------------------------------------------------------------------------------------------------- ECCC

/** Environment Canada's city page nearest the mountain (within ~0.6°), from the MSC GeoMet OGC API. */
async function loadEccc(m: { lat: number; lon: number }, signal?: AbortSignal): Promise<MountainWeather> {
  const d = 0.6;
  const bbox = `${(m.lon - d).toFixed(3)},${(m.lat - d).toFixed(3)},${(m.lon + d).toFixed(3)},${(m.lat + d).toFixed(3)}`;
  const j = rec(await getJson(`https://api.weather.gc.ca/collections/citypageweather-realtime/items?bbox=${bbox}&lang=en&f=json&limit=50`, signal, "application/json"));
  const feats = (Array.isArray(j.features) ? j.features : []) as Array<{ geometry?: { coordinates?: number[] }; properties?: Record<string, unknown> }>;
  if (!feats.length) throw new Error("ECCC: no city page near this point");
  const kmOf = (f: (typeof feats)[number]) => { const [lon, lat] = f.geometry?.coordinates ?? [NaN, NaN]; const dy = (lat - m.lat) * 111.32, dx = (lon - m.lon) * 111.32 * Math.cos((m.lat * Math.PI) / 180); return Math.hypot(dx, dy); };
  const best = feats.reduce((a, b) => (kmOf(b) < kmOf(a) ? b : a));
  const p = rec(best.properties);
  return ecccWeather(p, m);
}

/** One ECCC city-page feature's properties as the OGC API serves them (checked 2026-10-13): every leaf is `{en, fr}`,
 *  `forecastGroup.forecasts[]` (period.textForecastName, temperatures.temperature[], winds.periods[], abbreviatedForecast.textSummary,
 *  precipitation …), `hourlyForecastGroup.hourlyForecasts[]` (timestamp ISO, condition, temperature, wind, lop). Every field optional. */
function ecccWeather(p: Record<string, unknown>, m: { lat: number; lon: number }): MountainWeather {
  const en = (v: unknown): unknown => (v && typeof v === "object" && "en" in (v as object) ? (v as { en: unknown }).en : v);
  const enStr = (v: unknown) => str(en(v)), enNum = (v: unknown) => { const x = en(v); return typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x)) ? Number(x) : null; };
  const kmh = (v: unknown) => { const n = enNum(rec(v).value); return n === null ? null : Math.round(n * 0.621); };
  const name = enStr(p.name) ?? "city page";
  const fg = rec(p.forecastGroup), hg = rec(p.hourlyForecastGroup);
  const periods: WxPeriod[] = [];
  for (const f of Array.isArray(fg.forecasts) ? (fg.forecasts as Record<string, unknown>[]) : []) {
    const period = rec(f.period), temps = rec(f.temperatures), winds = rec(f.winds), ab = rec(f.abbreviatedForecast);
    const t0 = rec((Array.isArray(temps.temperature) ? temps.temperature : [])[0]);
    const tC = enNum(t0.value);
    const w0 = rec((Array.isArray(winds.periods) ? winds.periods : [])[0]);
    const speed = kmh(w0.speed), gust = kmh(w0.gust);
    const nameWord = enStr(period.textForecastName) ?? enStr(period.value) ?? "";
    periods.push({
      name: nameWord, start: 0, day: !/night|tonight/i.test(nameWord),
      tempF: tC === null ? null : Math.round((tC * 9) / 5 + 32),
      wind: speed === null ? null : `${speed}${gust ? ` gusting ${gust}` : ""} mph`, windDir: enStr(w0.direction),
      short: enStr(ab.textSummary) ?? enStr(f.cloudPrecip) ?? "", pop: null,
    });
  }
  const hours: WxHour[] = [];
  for (const h of Array.isArray(hg.hourlyForecasts) ? (hg.hourlyForecasts as Record<string, unknown>[]) : []) {
    const tC = enNum(rec(h.temperature).value), wind = rec(h.wind), speed = kmh(wind.speed), gust = kmh(wind.gust);
    const ts = issuedAt(h.timestamp);
    if (ts === null) continue;
    hours.push({
      t: ts, tempF: tC === null ? null : Math.round((tC * 9) / 5 + 32),
      wind: speed === null ? null : `${speed}${gust ? ` gusting ${gust}` : ""} mph`, windDir: enStr(rec(wind.direction).value),
      short: enStr(h.condition) ?? "", pop: enNum(rec(h.lop).value),
    });
  }
  const hourlyUpdated = issuedAt(p.lastUpdated);
  const updated = issuedAt(enStr(fg.timestamp)) ?? hourlyUpdated;
  hours.sort((a, b) => a.t - b.t);
  const page = enStr(p.url) ?? `https://weather.gc.ca/en/location/index.html?coords=${m.lat.toFixed(2)},${m.lon.toFixed(2)}`;
  return { source: "eccc", sourceWord: `Environment Canada · ${name}`, elevM: null, updated, hourlyUpdated: hourlyUpdated ?? updated, periods, hours, page };
}
