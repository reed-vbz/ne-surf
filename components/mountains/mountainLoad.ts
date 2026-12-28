/**
 * The mountain data loaders shared by the mountain page (MountainView) and the map's mountain panel (MountainPanel):
 * `/cache/snow/manifest.json` -> `index.json` -> `points.json` resolved exactly as `useSnowField` does (C5, C15), and the past
 * 7 days file `/cache/snow/past/<id>.json` (C7).
 */
import {
  SNOW_ROOT, SnowDataError, parseSnowIndex, parseSnowManifest, parseSnowPoints, resolveSnowUrl, snowPointSeries,
  type SnowIndex, type SnowPointSeries,
} from "@/lib/snow";
import { parseMountainPast, type MountainPast } from "./mountainData";
import { timeoutSignal } from "@/lib/abort";

export type Load<T> = { state: "loading" } | { state: "ok"; data: T } | { state: "missing" } | { state: "error"; message: string };
export const LOADING: Load<never> = { state: "loading" };
export interface Run { index: SnowIndex; series: SnowPointSeries | null }

export async function getJson(url: string, signal: AbortSignal, noCache: boolean): Promise<unknown> {
  const r = await fetch(url, { signal: timeoutSignal(15000, signal), cache: noCache ? "no-cache" : "default" });
  if (r.status === 404) throw new SnowDataError("404");
  if (!r.ok) throw new SnowDataError(`unavailable (${r.status})`);
  return r.json();
}
/** manifest -> index -> points; the series for `id` or null when the run lacks it. */
export async function loadRun(id: string, signal: AbortSignal): Promise<Run> {
  const manifestUrl = `${SNOW_ROOT}/manifest.json`;
  const manifest = parseSnowManifest(await getJson(manifestUrl, signal, true));
  const indexUrl = resolveSnowUrl(manifestUrl, manifest.index);
  const index = parseSnowIndex(await getJson(indexUrl, signal, true), manifest);
  const pointsUrl = `${resolveSnowUrl(indexUrl, index.points)}?b=${encodeURIComponent(index.built_at)}`;
  const points = parseSnowPoints(await getJson(pointsUrl, signal, false), index);
  return { index, series: snowPointSeries(points, id) };
}
/** The past 7 days (NOHRSC new snow, SNODAS / CaLDAS depth) for one mountain; throws "404" when the run has no page for it. */
export async function loadPast(id: string, signal: AbortSignal): Promise<MountainPast> {
  return parseMountainPast(await getJson(`${SNOW_ROOT}/past/${encodeURIComponent(id)}.json`, signal, true), id);
}
export const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
