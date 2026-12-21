/**
 * Public beach and surf webcams on the New England coast (public/data/webcams.json, built by scripts/check-webcams.mjs from a
 * verified census). Every camera belongs to its owner: the app plays it only through the owner's own player (YouTube embed,
 * the provider's published embed, or the still image the owner publishes) and links to the owner's page for everything else.
 */
import { kmBetween } from "./useLiveBuoys";

/** youtube = embeddable YouTube live stream · iframe = the owner's published player · image = a still the owner refreshes · link = watch on the owner's site */
export type CamKind = "youtube" | "iframe" | "image" | "link";

export interface Webcam {
  id: string;
  name: string;
  town: string;
  state: "CT" | "RI" | "MA" | "NH" | "ME" | "VT";
  lat: number;
  lon: number;
  provider: string;
  page: string;
  kind: CamKind;
  embed: string | null;
  youtubeChannelId?: string | null;
  free: boolean;
  views: string;
  surf: boolean;
  /** last verification by scripts/check-webcams.mjs */
  status?: "live" | "offline" | "unknown";
  checkedAt?: string;
  /** image cams: false when the owner's server rejects the refresh parameter */
  bust?: boolean;
  /** where the marker sits: the waterline of the open-ocean beach the camera films (workers/nesurf/webcam_shore.py) */
  shore?: [number, number];
  /** compass bearing the camera looks toward (the view cone) */
  faces?: number;
}

/** Cameras at one beach, drawn as one marker; `spotId` when the beach is a forecast spot (the camera rides on its name chip). */
export interface CamGroup { id: string; lon: number; lat: number; faces: number | null; cams: Webcam[]; spotId: string | null; title: string }

export const camPos = (c: Webcam): [number, number] => c.shore ?? [c.lon, c.lat];
const km2 = (a: [number, number], b: [number, number]) => kmBetween({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] });
/** Cameras that play here first, then the ones that open on the owner's site. */
export const playOrder = (c: Webcam) =>
  c.status === "offline" ? 3 : c.kind === "link" ? 2 : c.status === "unknown" ? 1 : 0;

/**
 * One group per beach. A camera within `spotKm` of a forecast spot joins that spot's group (so the spot's name chip carries it and
 * no second marker sits next to the name); the rest are clustered greedily within `km` of each other.
 */
export function groupCams(cams: Webcam[], spots: ReadonlyArray<{ id: string; name: string; lat: number; lon: number }>, km = 0.3, spotKm = 1.2): CamGroup[] {
  const sorted = [...cams].sort((a, b) => playOrder(a) - playOrder(b));
  const bySpot = new Map<string, Webcam[]>(), rest: Webcam[] = [];
  for (const c of sorted) {
    let best: { id: string; d: number } | null = null;
    for (const s of spots) { const d = km2(camPos(c), [s.lon, s.lat]); if (d <= spotKm && (!best || d < best.d)) best = { id: s.id, d }; }
    if (best) bySpot.set(best.id, [...(bySpot.get(best.id) ?? []), c]); else rest.push(c);
  }
  const make = (members: Webcam[], spotId: string | null, title: string): CamGroup => {
    const pts = members.map(camPos);
    let sx = 0, sy = 0, nf = 0;
    for (const c of members) if (c.faces != null) { sx += Math.sin((c.faces * Math.PI) / 180); sy += Math.cos((c.faces * Math.PI) / 180); nf++; }
    return { id: `${spotId ?? "cam"}:${members[0].id}`, spotId, title, cams: members,
      lon: pts.reduce((a, p) => a + p[0], 0) / pts.length, lat: pts.reduce((a, p) => a + p[1], 0) / pts.length,
      faces: nf ? ((Math.atan2(sx, sy) * 180) / Math.PI + 360) % 360 : null };
  };
  const out: CamGroup[] = [];
  for (const [spotId, members] of bySpot) out.push(make(members, spotId, spots.find((s) => s.id === spotId)!.name.split(" (")[0]));
  const used = new Set<string>();
  for (const c of rest) {
    if (used.has(c.id)) continue;
    const members = rest.filter((o) => !used.has(o.id) && km2(camPos(c), camPos(o)) <= km);
    members.forEach((o) => used.add(o.id));
    out.push(make(members, null, beachOf(c)));
  }
  return out;
}

/** The beach part of a camera name ("Hampton Beach — Seashell Stage" -> "Hampton Beach"). */
export const beachOf = (c: Webcam) => c.name.split(" — ")[0];
/** The viewpoint part, for tabs ("Hampton Beach — Seashell Stage" -> "Seashell Stage"; "… — Seashell (official)" -> "Seashell":
 *  the owner is credited under the player, so the tab does not repeat it). */
export const viewOf = (c: Webcam) => (c.name.split(" — ")[1] ?? c.provider).replace(/\s*\(official\)$/i, "");
/** Does anything in the group play inside the app right now? */
export const groupPlays = (g: CamGroup) => g.cams.some((c) => c.kind !== "link" && c.status !== "offline");

export interface WebcamIndex { generated_at: string; cams: Webcam[] }

/** Where the in-app player points, or null when the camera can only be watched on the owner's site. */
export function camPlayerSrc(c: Webcam): string | null {
  if (c.kind === "youtube" && c.embed) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(c.embed)}?autoplay=1&mute=1&playsinline=1&rel=0`;
  // ipcamlive's player waits for a tap unless asked to start; the in-app viewer opens because someone asked to watch
  if (c.kind === "iframe" && c.embed) return /ipcamlive\.com\/player\/player\.php/.test(c.embed) && !/[?&]autoplay=/.test(c.embed) ? `${c.embed}&autoplay=1` : c.embed;
  if (c.kind === "image" && c.embed) return c.embed;
  return null;
}

/** A still image URL that changes every `periodS` seconds so the browser fetches the owner's newest frame. */
export function freshImage(url: string, nowMs: number, periodS = 60): string {
  try {
    const u = new URL(url);
    u.searchParams.set("nesurf", String(Math.floor(nowMs / 1000 / periodS)));
    return u.toString();
  } catch {
    return url;
  }
}

/** Other beaches with cameras within `km`, nearest first. */
export function nearbyGroups(g: CamGroup, all: CamGroup[], km = 40, n = 6): Array<{ group: CamGroup; km: number }> {
  return all
    .filter((o) => o.id !== g.id)
    .map((o) => ({ group: o, km: kmBetween(g, o) }))
    .filter((o) => o.km <= km)
    .sort((a, b) => a.km - b.km)
    .slice(0, n);
}

/** One line on how the camera plays, for the viewer and the marker label. */
export function camHow(c: Webcam): string {
  if (c.status === "unknown" && c.kind !== "link") return "Playback unconfirmed";
  if (c.kind === "youtube") return "Video stream";
  if (c.kind === "iframe") return "Video player";
  if (c.kind === "image") return "Still · checked every minute";
  return c.free ? `Watch on ${c.provider}` : `Watch on ${c.provider} (account needed)`;
}
