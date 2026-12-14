/**
 * Mountain catalogue (CONTRACTS C8, C12; F-B, used by F-C, F-D and F-E): `public/data/mountains.json`, ODbL
 * ("© OpenStreetMap contributors, OpenSkiMap"). Regions and time zones come from the catalogue (DESIGN F9), not from client code.
 */
import { timeoutSignal } from "./abort";

export interface Mountain { id: string; name: string; kind: "ski" | "peak"; region: string; lon: number; lat: number;
  summit: [number, number, number]; mid: [number, number, number]; base: [number, number, number];
  summit_m: number; mid_m: number; base_m: number; curated: boolean; page: boolean; minZoom: number;
  prominence_m: number | null; tz: string; source: string }

/** The whole file (C8). */
export interface MountainCatalogue { version: 1; generated_at: string; licence: string; attribution: string; mountains: Mountain[] }

export const MOUNTAINS_URL = "/data/mountains.json";
/** C8 region names, in the order of the Mountains list (DESIGN 5.5). */
export const MOUNTAIN_REGIONS = [
  "White Mtns", "Greens", "Adirondacks", "Tug Hill", "Catskills", "Poconos / central PA", "Berkshires", "W Maine",
  "Quebec Appalachians", "Laurentians", "Gaspe / Chic-Chocs", "Cote-Nord", "New Brunswick", "Nova Scotia", "Cape Breton",
  "Western Newfoundland", "Other",
] as const;
/** C8 caps the catalogue at 1,500 entries. */
export const MAX_MOUNTAINS = 1500;
const EXTENT = { west: -78, south: 35, east: -55, north: 50 };
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class MountainDataError extends Error {
  constructor(message: string) { super(message); this.name = "MountainDataError"; }
}

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isStr = (x: unknown): x is string => typeof x === "string" && x.length > 0;
const inExtent = (lon: unknown, lat: unknown) =>
  isNum(lon) && isNum(lat) && lon >= EXTENT.west && lon <= EXTENT.east && lat >= EXTENT.south && lat <= EXTENT.north;
const isPoint = (p: unknown) => Array.isArray(p) && p.length === 3 && inExtent(p[0], p[1]) && isNum(p[2]);
const zones = new Map<string, boolean>();
/** An IANA zone this runtime knows (America/New_York, America/Toronto, America/Blanc-Sablon, America/Halifax, America/St_Johns). */
function isZone(tz: unknown): boolean {
  if (!isStr(tz)) return false;
  let ok = zones.get(tz);
  if (ok === undefined) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); ok = true; } catch { ok = false; }
    zones.set(tz, ok);
  }
  return ok;
}

/** Why an entry is invalid, or null. */
function entryProblem(m: Rec): string | null {
  if (!isStr(m.id) || !ID_RE.test(m.id)) return "id";
  if (!isStr(m.name)) return "name";
  if (m.kind !== "ski" && m.kind !== "peak") return "kind";
  if (!(MOUNTAIN_REGIONS as readonly unknown[]).includes(m.region)) return "region";
  if (!inExtent(m.lon, m.lat)) return "lon/lat";
  if (!isPoint(m.summit) || !isPoint(m.mid) || !isPoint(m.base)) return "summit/mid/base";
  if (!isNum(m.summit_m) || !isNum(m.mid_m) || !isNum(m.base_m)) return "summit_m/mid_m/base_m";
  if (typeof m.curated !== "boolean" || typeof m.page !== "boolean") return "curated/page";
  if (!isNum(m.minZoom) || m.minZoom < 0 || m.minZoom > 24) return "minZoom";
  if (m.prominence_m !== null && !isNum(m.prominence_m)) return "prominence_m";
  if (!isZone(m.tz)) return "tz";
  if (!isStr(m.source)) return "source";
  return null;
}

/**
 * Validates the catalogue: the file itself (version 1, header, a list of at most 1,500) or it throws MountainDataError; then
 * each entry, dropping (and reporting through `onDrop`) any entry that breaks C8 or repeats an id, so one bad row never hides
 * the whole Mountains list, chips and pages.
 */
export function parseMountainCatalogue(x: unknown, onDrop?: (id: string, problem: string) => void): MountainCatalogue {
  if (!isRec(x)) throw new MountainDataError("Mountain catalogue is not an object");
  if (x.version !== 1) throw new MountainDataError(`Mountain catalogue version ${String(x.version)} is not 1`);
  if (!isStr(x.generated_at) || !isStr(x.licence) || !isStr(x.attribution)) throw new MountainDataError("Mountain catalogue header");
  if (!Array.isArray(x.mountains) || x.mountains.length > MAX_MOUNTAINS) throw new MountainDataError("Mountain catalogue list");
  const seen = new Set<string>(), mountains: Mountain[] = [];
  x.mountains.forEach((m: unknown, n: number) => {
    const id = isRec(m) && typeof m.id === "string" ? m.id : `#${n}`;
    const bad = !isRec(m) ? "entry" : entryProblem(m) ?? (seen.has(id) ? "duplicate id" : null);
    if (bad) { onDrop?.(id, bad); return; }
    seen.add(id);
    const entry = m as unknown as Mountain;
    // The legacy 3 km elevation search picked a hill east of the resort.
    // Anchor this catalogue revision to the upper terminal, midpoint and lower terminal
    // along the west double chair (OpenSkiMap lifts, Dec 2026).
    if (entry.id === "mcintyre-ski-area-nh" && entry.lon === -71.42075 && entry.lat === 43.00967) {
      mountains.push({ ...entry, lon: -71.43888, lat: 43.00377,
        summit: [-71.43888, 43.00377, entry.summit_m],
        mid: [-71.43942, 43.00438, entry.mid_m],
        base: [-71.44092, 43.00602, entry.base_m] });
    } else mountains.push(entry);
  });
  return { ...(x as unknown as MountainCatalogue), mountains };
}

/** The validated list of `parseMountainCatalogue`. */
export function parseMountains(x: unknown, onDrop?: (id: string, problem: string) => void): Mountain[] {
  return parseMountainCatalogue(x, onDrop).mountains;
}

const loads = new Map<string, Promise<Mountain[]>>();
/** Fetches and validates the catalogue (default `/data/mountains.json`); one request per URL, a failed load is retried next call. */
export function loadMountains(url: string = MOUNTAINS_URL): Promise<Mountain[]> {
  let p = loads.get(url);
  if (!p) {
    p = (async () => {
      const r = await fetch(url, { signal: timeoutSignal(20_000) });
      if (!r.ok) throw new MountainDataError(`Mountain catalogue unavailable (${r.status})`);
      return parseMountains(await r.json(), (id, why) => console.warn(`Mountain ${id} skipped: invalid ${why}`));
    })();
    loads.set(url, p);
    p.catch(() => { if (loads.get(url) === p) loads.delete(url); });
  }
  return p;
}
