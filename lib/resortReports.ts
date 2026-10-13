/**
 * Resort snow reports: the resort's own posted numbers, as the worker `nesurf.snow.reports` read them (hourly) from the
 * feeds the 2026-10-13 census found machine-readable and clean on terms. Two files:
 *   /data/resort-reports.json          the registry: every census ski area's official report page (+ adapter where there is one)
 *   /cache/snow/reports.json           the worker's output: {generated_at, reports: {id: ResortReport}}
 * A resort with a registry entry but no adapter gets the link only (its terms forbid automated reads, the site blocks them,
 * or it is a server-rendered page without a parser yet). Numbers are the resort's, not ours: the UI says so and shows the
 * resort's own update stamp; anything older than FRESH_H is presented as "last report …", not as today's conditions.
 */
import { SNOW_ROOT } from "@/lib/snow";

export interface ResortEntry { id: string; name: string; page: string; adapter?: { kind: string; url: string; units?: string }; noAdapter?: string }
export interface ResortReport {
  id: string; fetched: string; ok: boolean; error: string | null; stale: boolean; page: string; kind: string;
  /** the resort's own update stamp, ISO, or null when the page carries none */
  updated: string | null;
  status: "open" | "closed" | "unknown";
  new24: number | null; new48: number | null; new72: number | null; new7d: number | null; season: number | null;
  baseMin: number | null; baseMax: number | null; surface: string | null;
  trailsOpen: number | null; trailsTotal: number | null; liftsOpen: number | null; liftsTotal: number | null;
}
export interface ResortReportsFile { version: number; generated_at: string; ok: number; failed: number; reports: Record<string, ResortReport> }

/** a report older than this is "the last report", not current conditions */
export const FRESH_H = 48;

let registryP: Promise<Map<string, ResortEntry>> | null = null;
let reportsP: { at: number; p: Promise<ResortReportsFile | null> } | null = null;
const TTL_MS = 10 * 60_000;

export function loadResortRegistry(): Promise<Map<string, ResortEntry>> {
  registryP ??= fetch("/data/resort-reports.json").then(async (r) => {
    if (!r.ok) throw new Error(`${r.status}`);
    const j = (await r.json()) as { resorts: ResortEntry[] };
    return new Map(j.resorts.map((e) => [e.id, e]));
  }).catch((e) => { registryP = null; throw e; });
  return registryP;
}

/** the worker's file; null when it has never been published (404) */
export function loadResortReports(): Promise<ResortReportsFile | null> {
  if (reportsP && Date.now() - reportsP.at < TTL_MS) return reportsP.p;
  const p = fetch(`${SNOW_ROOT}/reports.json`, { cache: "no-cache" }).then(async (r) => {
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${r.status}`);
    return (await r.json()) as ResortReportsFile;
  }).catch((e) => { reportsP = null; throw e; });
  reportsP = { at: Date.now(), p };
  return p;
}

export interface ResortStatus { entry: ResortEntry | null; report: ResortReport | null }

export async function loadResortStatus(id: string): Promise<ResortStatus> {
  const [reg, file] = await Promise.all([loadResortRegistry(), loadResortReports().catch(() => null)]);
  return { entry: reg.get(id) ?? null, report: file?.reports[id] ?? null };
}

/** hours since the resort's own stamp (or our fetch, when the page carries no stamp); null when neither is known */
export function reportAgeH(r: ResortReport, now: number): number | null {
  const t = r.updated ? Date.parse(r.updated) : r.fetched ? Date.parse(r.fetched) : NaN;
  return Number.isFinite(t) ? (now - t) / 3_600_000 : null;
}
