/**
 * Weather at a mountain, read live from the official point forecast the moment a panel or page asks for it (no worker, no
 * cache on disk: a forecast for 1,295 points would be fetched for nothing).
 *
 * US (ids ending in a state): the NWS API, https://api.weather.gov — `points/{lat},{lon}` names the office and grid cell, then
 * that cell's `forecast` (12-hour periods, 7 days) and `forecast/hourly` (156 hours). The forecast is for the 2.5 km grid cell
 * holding the summit, at the cell's mean elevation (the response says which), not for the summit itself: the panel says so.
 * The API sends `access-control-allow-origin: *`, so the browser reads it directly; responses are cached by HTTP (1 h) and
 * here (20 min per mountain).
 *
 * Canada (ids ending -qc/-nb/-nl/-ns): Environment Canada's city-page forecast, from the MSC GeoMet OGC API
 * (`collections/citypageweather-realtime`), for the nearest city page to the mountain; see `loadEccc`.
 */

export interface WxPeriod {
  /** NWS "This Afternoon", "Tonight", "Wednesday" / ECCC "Today", "Tonight", "Wednesday" */
  name: string;
  start: number;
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
export interface WxHour { t: number; tempF: number | null; wind: string | null; windDir: string | null; short: string; pop: number | null }
export interface MountainWeather {
  source: "nws" | "eccc";
  /** "NWS Gray/Portland (GYX)" / "Environment Canada · Mont-Tremblant" */
  sourceWord: string;
  /** elevation the forecast is for (the grid cell for NWS; the city page's town for ECCC), metres, if the source says */
  elevM: number | null;
  /** the forecast's issue time */
  updated: number | null;
  periods: WxPeriod[];
  hours: WxHour[];
  /** the source's own page for this forecast */
  page: string;
}

const CANADA_SUFFIX = new Set(["qc", "nb", "nl", "ns", "pe", "on"]);
const CANADA_REGION = new Set(["Laurentians", "Gaspe / Chic-Chocs", "Quebec Appalachians", "New Brunswick", "Western Newfoundland", "Cape Breton", "Nova Scotia", "Cote-Nord"]);
/** Canada by the catalogue's region, else by the id's province suffix (ids may end in a disambiguating digit: `-qc-2`). */
export function isCanadian(m: { id: string; region?: string }): boolean {
  if (m.region && CANADA_REGION.has(m.region)) return true;
  const parts = m.id.replace(/-\d+$/, "").split("-");
  return CANADA_SUFFIX.has(parts[parts.length - 1]);
}

const TTL_MS = 20 * 60_000;
const cache = new Map<string, { at: number; p: Promise<MountainWeather> }>();

/** The weather for one mountain; one in-flight request per mountain, kept 20 minutes. */
export function loadMountainWeather(m: { id: string; lat: number; lon: number; region?: string }, signal?: AbortSignal): Promise<MountainWeather> {
  const hit = cache.get(m.id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.p;
  const p = (isCanadian(m) ? loadEccc(m, signal) : loadNws(m, signal)).catch((e) => { cache.delete(m.id); throw e; });
  cache.set(m.id, { at: Date.now(), p });
  return p;
}

async function getJson(url: string, signal?: AbortSignal, accept = "application/geo+json"): Promise<unknown> {
  const r = await fetch(url, { signal, headers: { Accept: accept } });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

// --------------------------------------------------------------------------------------------------------------------- NWS

interface NwsPeriod { name?: string; startTime?: string; isDaytime?: boolean; temperature?: number; temperatureUnit?: string; windSpeed?: string; windDirection?: string; shortForecast?: string; probabilityOfPrecipitation?: { value?: number | null } }

function nwsPeriod(x: NwsPeriod, hourly: boolean): WxPeriod {
  const t = x.temperature ?? null;
  return {
    name: hourly ? "" : x.name ?? "", start: x.startTime ? Date.parse(x.startTime) : 0, day: !!x.isDaytime,
    tempF: t === null ? null : x.temperatureUnit === "C" ? Math.round((t * 9) / 5 + 32) : t,
    wind: str(x.windSpeed), windDir: str(x.windDirection), short: x.shortForecast ?? "", pop: num(x.probabilityOfPrecipitation?.value),
  };
}

async function loadNws(m: { lat: number; lon: number }, signal?: AbortSignal): Promise<MountainWeather> {
  const pt = rec(rec(await getJson(`https://api.weather.gov/points/${m.lat.toFixed(4)},${m.lon.toFixed(4)}`, signal)).properties);
  const forecastUrl = str(pt.forecast), hourlyUrl = str(pt.forecastHourly);
  if (!forecastUrl || !hourlyUrl) throw new Error("NWS: no grid for this point");
  const [fc, hr] = await Promise.all([getJson(forecastUrl, signal), getJson(hourlyUrl, signal).catch(() => null)]);
  const fp = rec(rec(fc).properties), hp = rec(rec(hr).properties);
  const periods = (Array.isArray(fp.periods) ? (fp.periods as NwsPeriod[]) : []).map((x) => nwsPeriod(x, false));
  const hours = (Array.isArray(hp.periods) ? (hp.periods as NwsPeriod[]) : []).map((x) => { const p = nwsPeriod(x, true); return { t: p.start, tempF: p.tempF, wind: p.wind, windDir: p.windDir, short: p.short, pop: p.pop }; });
  const office = str(pt.gridId) ?? "", relLoc = rec(rec(pt.relativeLocation).properties);
  const near = str(relLoc.city) && str(relLoc.state) ? `${relLoc.city}, ${relLoc.state}` : null;
  const updated = str(fp.updateTime) ?? str(fp.updated);
  return {
    source: "nws", sourceWord: `NWS ${office}${near ? ` · near ${near}` : ""}`, elevM: num(rec(fp.elevation).value), updated: updated ? Date.parse(updated) : null,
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
    const precip = rec(f.precipitation);
    const pops = Array.isArray(precip.precipPeriods) ? (precip.precipPeriods as Record<string, unknown>[]) : [];
    periods.push({
      name: nameWord, start: 0, day: !/night|tonight/i.test(nameWord),
      tempF: tC === null ? null : Math.round((tC * 9) / 5 + 32),
      wind: speed === null ? null : `${speed}${gust ? ` gusting ${gust}` : ""} mph`, windDir: enStr(w0.direction),
      short: enStr(ab.textSummary) ?? enStr(f.cloudPrecip) ?? "", pop: pops.length ? null : null,
    });
  }
  const hours: WxHour[] = [];
  for (const h of Array.isArray(hg.hourlyForecasts) ? (hg.hourlyForecasts as Record<string, unknown>[]) : []) {
    const tC = enNum(rec(h.temperature).value), wind = rec(h.wind), speed = kmh(wind.speed), gust = kmh(wind.gust);
    const ts = str(h.timestamp);
    hours.push({
      t: ts ? Date.parse(ts) : 0, tempF: tC === null ? null : Math.round((tC * 9) / 5 + 32),
      wind: speed === null ? null : `${speed}${gust ? ` gusting ${gust}` : ""} mph`, windDir: enStr(rec(wind.direction).value),
      short: enStr(h.condition) ?? "", pop: enNum(rec(h.lop).value),
    });
  }
  const issued = enStr(fg.timestamp) ?? str(p.lastUpdated);
  const page = enStr(p.url) ?? `https://weather.gc.ca/en/location/index.html?coords=${m.lat.toFixed(2)},${m.lon.toFixed(2)}`;
  return { source: "eccc", sourceWord: `Environment Canada · ${name}`, elevM: null, updated: issued ? Date.parse(issued) : null, periods, hours, page };
}
