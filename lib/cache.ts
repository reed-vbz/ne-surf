/**
 * Typed readers for the static JSON the Python workers write into public/cache/.
 * Runs in the browser (fetches /cache/...). Optional layers (HRRR, tides, NDBC) resolve to null when absent.
 */
import { timeoutSignal } from "./abort";
import type {
  Calibration, EcmwfSpots, HrrrIndex, HrrrSpots, HrrrStep, NdbcLatest,
  TideStation, TidesIndex, Ww3Index, Ww3Spots, Ww3Step,
} from "./forecastInputs";

// Existing data readers can keep their imports. Calculations use forecastInputs directly.
export * from "./forecastInputs";

const memo = new Map<string, { expires: number; promise: Promise<unknown> }>();

/**
 * Where the data lives. Locally the workers write to public/cache and Next serves it from /cache. In production the workers run
 * on a server and publish the same tree to object storage (workers/nesurf/publish_bucket.py), so no rebuild is needed
 * per model run:
 *   NEXT_PUBLIC_CACHE_BASE=https://<the bucket's public address>
 * A `data` branch read through raw.githubusercontent.com (the earlier GitHub Actions publisher) is still understood.
 */
export const CACHE_BASE = (process.env.NEXT_PUBLIC_CACHE_BASE ?? "/cache").replace(/\/$/, "");
/**
 * Where the radar lives (the radar/ and radar3d/ folders). It changes every couple of minutes, far more often than the forecast,
 * so the free route publishes it on its own branch (.github/workflows/radar.yml):
 *   NEXT_PUBLIC_RADAR_BASE=https://raw.githubusercontent.com/<owner>/<repo>/radar-data
 * Unset, the radar is read from the same place as everything else.
 */
export const RADAR_BASE = (process.env.NEXT_PUBLIC_RADAR_BASE || CACHE_BASE).replace(/\/$/, "");

/**
 * The last parsed body of each file and the validator (ETag, else Last-Modified) it came with. The minute poll re-reads every
 * file; the browser revalidates (304) and still hands the whole body to JSON.parse: 2.6 MB of unchanged spot forecasts once a
 * minute, a 60-150 ms stall on a phone. A response with the same validator returns the object parsed last time instead (the
 * same object, so everything keyed on it stays cached too).
 */
const parsed = new Map<string, { tag: string; value: unknown }>();

/** `remember` false for the per-hour step files: read once per scrub, too many and too large to keep parsed */
export function loadJson<T>(path: string, remember = true): Promise<T | null> {
  const url = path.startsWith("/cache/") ? CACHE_BASE + path.slice("/cache".length) : path;
  const cached = memo.get(url);
  if (cached && cached.expires > Date.now()) return cached.promise as Promise<T | null>;
  const promise = fetch(url, { cache: "no-cache", signal: timeoutSignal(15000) })
    .then(async (r) => {
      if (!r.ok) return null;
      const tag = r.headers?.get("etag") ?? r.headers?.get("last-modified"), last = parsed.get(url);
      if (tag && last && last.tag === tag) { void r.body?.cancel().catch(() => {}); parsed.delete(url); parsed.set(url, last); return last.value as T; }
      const value = await (r.json() as Promise<T>);
      parsed.delete(url);
      if (tag && remember) { parsed.set(url, { tag, value }); if (parsed.size > 16) parsed.delete(parsed.keys().next().value!); }
      return value;
    }).catch(() => null)
    .then((value) => { if (value === null) memo.delete(url); return value; });
  // 55 s (just under the 60 s poll interval) so timer/network jitter never causes alternating polls to skip a refresh
  memo.set(url, { expires: Date.now() + 55_000, promise });
  if (memo.size > 256) memo.delete(memo.keys().next().value!);
  return promise;
}

/** The mutable manifest points at an immutable, retained data commit. */
export async function resolveDataSource(): Promise<{ base: string; revision: string; published: string | null }> {
  const manifest = `${CACHE_BASE}/manifest.json`;
  const m = await loadJson<{ revision?: string; generated_at?: string }>(manifest);
  // refresh_forecast.py's runs: the manifest names an immutable folder under runs/, wherever the tree is served from (on storage
  // too: pinned only for a relative base, production read the root, where no forecast is)
  if (typeof m?.revision === "string" && /^\d{10}-[a-f0-9]{8}$/.test(m.revision))
    return {base:`${CACHE_BASE}/runs/${m.revision}`,revision:m.revision,published:m.generated_at??null};
  const match = CACHE_BASE.match(/^(https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+)\/[^/]+\/public\/cache$/);
  if (match && typeof m?.revision === "string" && /^[a-f0-9]{40}$/.test(m.revision))
    return { base: `${match[1]}/${m.revision}/public/cache`, revision: m.revision, published: m.generated_at ?? null };
  if (match) {
    // Migration path for the previous publisher: pin its current commit, never mix mutable files.
    const ownerRepo = match[1].slice("https://raw.githubusercontent.com/".length);
    const branch = CACHE_BASE.slice(match[1].length + 1).split("/")[0];
    const ref = await loadJson<{ object?: { sha?: string } }>(`https://api.github.com/repos/${ownerRepo}/git/ref/heads/${encodeURIComponent(branch)}`);
    if (typeof ref?.object?.sha === "string" && /^[a-f0-9]{40}$/.test(ref.object.sha)) return { base: `${match[1]}/${ref.object.sha}/public/cache`, revision: ref.object.sha, published: null };
  }
  // Published snapshots have no unversioned model files. A canceled manifest
  // read during navigation must not start downloads from that empty root.
  // Relative development caches can still serve older, flat fixtures.
  if (/^(?:https?:)?\/\//i.test(CACHE_BASE)) {
    memo.delete(manifest);
    throw new Error("Forecast publication manifest unavailable");
  }
  return { base: CACHE_BASE, revision: "unversioned", published: null };
}
export const loadWw3Index = (base = CACHE_BASE) => loadJson<Ww3Index>(`${base}/ww3/index.json`);
export const loadWw3Step = (file: string, base = CACHE_BASE) => loadJson<Ww3Step>(`${base}/ww3/${file}`, false);
export const loadWw3Spots = (base = CACHE_BASE) => loadJson<Ww3Spots>(`${base}/ww3/spots.json`);
export const loadEcmwfSpots = (base = CACHE_BASE) => loadJson<EcmwfSpots>(`${base}/ecmwf/spots.json`);
export const loadHrrrIndex = (base = CACHE_BASE) => loadJson<HrrrIndex>(`${base}/hrrr/index.json`);
export const loadHrrrStep = (file: string, base = CACHE_BASE) => loadJson<HrrrStep>(`${base}/hrrr/${file}`, false);
export const loadHrrrSpots = (base = CACHE_BASE) => loadJson<HrrrSpots>(`${base}/hrrr/spots.json`);
export const loadTidesIndex = (base = CACHE_BASE) => loadJson<TidesIndex>(`${base}/tides/index.json`);
export const loadTideStation = (id: string, base = CACHE_BASE) => loadJson<TideStation>(`${base}/tides/${id}.json`);
export const loadNdbc = (base = CACHE_BASE) => loadJson<NdbcLatest>(`${base}/ndbc/latest.json`);
export const loadCalibration = (base = CACHE_BASE) => loadJson<Calibration>(`${base}/calibration/latest.json`);
