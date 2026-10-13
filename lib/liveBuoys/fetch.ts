/**
 * Server-side fetchers for the live buoy API (app/api/buoys). NDBC realtime2 sends no CORS headers, so the browser cannot
 * read it directly; CDIP THREDDS and NERACOOS ERDDAP do allow CORS but are fetched here too so the map gets one merged,
 * normalised answer. One station failing never fails the response: it comes back "offline" with the reason.
 *
 * Caching, and why it is layered:
 *  - fetch(..., { next: { revalidate: 300 } }) puts 200 responses in Next's data cache (CDIP, ERDDAP). Next only stores
 *    status 200 (server/lib/patch-fetch.js), so NDBC Range answers (206) are never cached there.
 *  - Next serves an expired entry once while it revalidates in the background, so after an idle night the first request would
 *    get hours-old buoy data. A cached answer whose upstream Date header is older than 330 s is therefore refetched no-store.
 *  - The merged result is memoised per server instance for 60 s so every ?bbox variant does not fan out ~90 upstream requests.
 */

import {
  cdipObs, erddapObs, mergeWithNdbc, ndbcObs, ndbcSplit, parseCdipAscii, parseCdipDdsLength, parseErddapCsv, parseNdbcSpec,
  parseNdbcTxt, summarize, iso, HISTORY_H, type Obs, type Split, type Status,
} from "./parse";
import { STATIONS, type StationDef, type WaveSource } from "./stations";

const NDBC = "https://www.ndbc.noaa.gov/data/realtime2";
const CDIP = "https://thredds.cdip.ucsd.edu/thredds/dodsC/cdip/realtime";
const ERDDAP = "https://data.neracoos.org/erddap/tabledap";
const TIMEOUT_MS = 8_000, POOL = 8, REVALIDATE_S = 300, MEMO_MS = 60_000;
/** Bytes from the top (newest rows) of each NDBC file. 48 h of an NDBC-owned hull's 10-min .txt measured 27.2 KB (287 rows of
 *  ~94 B on 2026-09-29), so 45 KB is ~79 h and always covers the 48-h window. The .spec is 30-min rows of ~69 B: 48 h = 6.6 KB.
 *  A cut-off last line is dropped (getText keeps whole lines of a 206). */
const TXT_BYTES = 45_000, SPEC_BYTES = 12_000;
/** Newest CDIP samples requested: 48 h of 30-min samples is 96. */
const CDIP_SAMPLES = 100;

export interface StationOut {
  id: string; name: string; lat: number; lon: number; owner: string; source: WaveSource;
  dir_kind: StationDef["dirKind"];
  status: Status; age_min: number | null; reason?: string;
  latest: Obs | null; history: Obs[]; split?: Split;
  /** upstream problems that did not decide the status (e.g. CDIP timed out and NDBC .txt carried the waves) */
  notes?: string[];
}
export interface LiveBuoys {
  generated_at: string;
  sources: Record<WaveSource, { base: string; requests: number; failed: number }>;
  stations: StationOut[];
}

type Tally = LiveBuoys["sources"];

class UpstreamError extends Error {}

/** GET as text. Range answers keep only complete lines. Errors are UpstreamError with a short, loggable reason. `empty404`
 *  maps a 404 whose body matches it to null (ERDDAP's "no matching results" is an empty window, not a failure). */
async function getText(url: string, src: WaveSource, tally: Tally, bytes?: number, empty404?: RegExp): Promise<string | null> {
  tally[src].requests++;
  const label = url.replace(/^https:\/\/[^/]+/, "").split("?")[0];
  const headers = bytes ? { Range: `bytes=0-${bytes - 1}` } : undefined;
  try {
    let res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), next: { revalidate: REVALIDATE_S } });
    const date = Date.parse(res.headers.get("date") ?? "");
    if (res.status === 200 && Number.isFinite(date) && Date.now() - date > (REVALIDATE_S + 30) * 1000) {
      tally[src].requests++;
      res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    }
    if (empty404 && res.status === 404 && empty404.test(await res.text())) return null;
    if (res.status !== 200 && res.status !== 206) throw new UpstreamError(`${label}: HTTP ${res.status}`);
    const text = await res.text();
    return res.status === 206 && !text.endsWith("\n") ? text.slice(0, text.lastIndexOf("\n") + 1) : text;
  } catch (e) {
    tally[src].failed++;
    if (e instanceof UpstreamError) throw e;
    const name = (e as Error)?.name;
    throw new UpstreamError(`${label}: ${name === "TimeoutError" || name === "AbortError" ? `timeout after ${TIMEOUT_MS / 1000} s` : (e as Error)?.message ?? "fetch failed"}`);
  }
}

async function fetchCdip(id: string, tally: Tally): Promise<Obs[]> {
  const n = parseCdipDdsLength((await getText(`${CDIP}/${id}p1_rt.nc.dds`, "cdip", tally)) ?? "");
  if (!n) throw new UpstreamError(`CDIP ${id}: no waveTime dimension in .dds`);
  const r = `[${Math.max(0, n - CDIP_SAMPLES)}:1:${n - 1}]`;
  const vars = ["waveTime", `waveTimeBounds${r}[0:1:1]`, "waveHs", "waveTp", "waveDp", "waveTa", "waveFlagPrimary"]
    .map((v) => (v.includes("[") ? v : v + r)).join(",");
  return cdipObs(parseCdipAscii((await getText(`${CDIP}/${id}p1_rt.nc.ascii?${vars}`, "cdip", tally)) ?? ""));
}

async function fetchErddap(platform: string, now: number, tally: Tally): Promise<Obs[]> {
  // Floor the start to the hour so the URL (and Next's cache key) is stable for an hour.
  const since = iso(Math.floor((now - HISTORY_H * 3_600_000) / 3_600_000) * 3_600_000);
  // actual_time is the observation's own clock, 18-20 min before the nominal hour (parseErddapCsv).
  const cols = "time,actual_time,significant_wave_height,dominant_wave_period,mean_wave_direction,significant_wave_height_qc_agg,dominant_wave_period_qc_agg,mean_wave_direction_qc_agg";
  // ERDDAP answers 404 "Your query produced no matching results" for an empty window: that is no data, not a failure.
  const text = await getText(`${ERDDAP}/${platform}_waves.csv?${cols}&time>=${since}`, "neracoos", tally, undefined, /no matching results/i);
  return text === null ? [] : erddapObs(parseErddapCsv(text));
}

const reasonOf = (r: PromiseSettledResult<unknown>) => r.status === "rejected" ? String((r.reason as Error)?.message ?? r.reason) : null;

async function loadStation(def: StationDef, now: number, tally: Tally): Promise<StationOut> {
  // Every NDBC-owned hull's .spec is fetched, split or not (44025/44014/41025 print it MM): its stamp is the wave time.
  const withSpec = def.owner === "NDBC";
  const [txt, spec, primary] = await Promise.allSettled([
    getText(`${NDBC}/${def.id}.txt`, "ndbc", tally, TXT_BYTES),
    withSpec ? getText(`${NDBC}/${def.id}.spec`, "ndbc", tally, SPEC_BYTES) : Promise.resolve(null),
    def.source === "cdip" ? fetchCdip(def.cdip!, tally) : def.source === "neracoos" ? fetchErddap(def.neracoos!, now, tally) : Promise.resolve(null),
  ]);
  const notes = [txt, spec, primary].map(reasonOf).filter((x): x is string => !!x);
  const rows = txt.status === "fulfilled" ? parseNdbcTxt(txt.value ?? "") : [];
  const specRows = spec.status === "fulfilled" && spec.value ? parseNdbcSpec(spec.value) : null;
  const ndbcSeries = ndbcObs(rows, withSpec ? specRows : null);
  const primarySeries = primary.status === "fulfilled" ? primary.value : null;
  if (def.source !== "ndbc" && primary.status === "fulfilled" && !primarySeries?.length) notes.push(`${def.source}: no wave samples returned`);
  const series = def.source === "ndbc" ? ndbcSeries : mergeWithNdbc(primarySeries, rows, ndbcSeries);
  const s = summarize(series, now);
  const split = s.latest && specRows && s.latest.src === "ndbc" ? ndbcSplit(def, specRows, s.latest.t) : undefined;
  const reason = s.status === "offline" && notes.length ? `${s.reason}; ${notes.join("; ")}` : s.reason;
  return {
    id: def.id, name: def.name, lat: def.lat, lon: def.lon, owner: def.owner, source: def.source, dir_kind: def.dirKind,
    status: s.status, age_min: s.age_min, ...(reason ? { reason } : {}), latest: s.latest, history: s.history,
    ...(split ? { split } : {}), ...(notes.length ? { notes } : {}),
  };
}

async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

async function build(): Promise<LiveBuoys> {
  const now = Date.now();
  const tally: Tally = {
    ndbc: { base: NDBC, requests: 0, failed: 0 }, cdip: { base: CDIP, requests: 0, failed: 0 }, neracoos: { base: ERDDAP, requests: 0, failed: 0 },
  };
  const stations = await pool(STATIONS, POOL, (def) => loadStation(def, now, tally).catch((e): StationOut => ({
    id: def.id, name: def.name, lat: def.lat, lon: def.lon, owner: def.owner, source: def.source, dir_kind: def.dirKind,
    status: "offline", age_min: null, reason: `internal error: ${(e as Error)?.message ?? e}`, latest: null, history: [],
  })));
  return { generated_at: iso(now), sources: tally, stations };
}

let memo: { expires: number; promise: Promise<LiveBuoys> } | null = null;

/** Every curated station, fetched concurrently (<= 8 at a time), memoised for 60 s per server instance. */
export function getLiveBuoys(): Promise<LiveBuoys> {
  if (memo && memo.expires > Date.now()) return memo.promise;
  const promise = build();
  memo = { expires: Date.now() + MEMO_MS, promise };
  promise.catch(() => { if (memo?.promise === promise) memo = null; });
  return promise;
}
