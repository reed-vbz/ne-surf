/**
 * Mountain webcams: public cameras on the ski areas and summits of the map (public/data/mountain-cams.json, written by
 * `node scripts/check-webcams.mjs --mountains` from the verified census in data/mountain-cams.json, the same rules as the beach
 * cameras: the owner's own player, still or stream, else a link to the owner's site; only cameras that play inside the app are
 * published). One marker per mountain: every camera on it is a tab in the viewer (Reed, 2026-10-12: "one location can open two cam
 * options"), the same CamViewer, marks and census as the ocean ones.
 */
import { camPos, type CamGroup, type Webcam } from "./webcams";
import { kmBetween } from "./useLiveBuoys";

export interface MountainCam extends Webcam {
  /** the catalogue mountain (public/data/mountains.json) the camera belongs to; null for a camera on a mountain the catalogue lacks */
  mountainId: string | null;
  /** what the camera is on: summit, mid-mountain, the base area, a notch or pass road, or a view toward the mountain */
  where?: "summit" | "mid" | "base" | "pass" | "view";
}
export interface MountainCamIndex { generated_at: string; cams: MountainCam[] }
export const MOUNTAIN_CAMS_URL = "/data/mountain-cams.json";
/** group ids of mountain cameras start with this (the map tells them from the beach groups by it) */
export const MOUNTAIN_GROUP_PREFIX = "mtn:";
export const isMountainGroup = (g: Pick<CamGroup, "id">) => g.id.startsWith(MOUNTAIN_GROUP_PREFIX);

const playOrder = (c: Webcam) => (c.status === "offline" ? 2 : c.kind === "link" ? 1 : 0);
/** the summit, mid, base, pass order of the tabs */
const WHERE_ORDER: Record<NonNullable<MountainCam["where"]>, number> = { summit: 0, mid: 1, base: 2, pass: 3, view: 4 };
const whereOrder = (c: MountainCam) => (c.where ? WHERE_ORDER[c.where] : 5);

/** From this zoom the surf map draws the mountain cameras too (the hills are in view); snow mode draws them at every zoom. */
export const MOUNTAIN_CAM_ZOOM = 8.5;
const firstName = (c: Webcam) => c.name.split(" — ")[0];

/**
 * One group per mountain: the cameras that name a mountain gather under `mtn:<mountainId>` (the same id whether or not the
 * catalogue is loaded, so an open viewer survives the catalogue arriving), titled by the catalogue name when it is in and by the
 * first part of the camera's name until then ("Mount Washington — Observatory" -> "Mount Washington"). The rest cluster within
 * `km` of each other under their own first name. Playable cameras come first, then summit before base, so the viewer opens on the
 * best one.
 */
export function groupMountainCams(cams: MountainCam[], mountains: ReadonlyArray<{ id: string; name: string; lat: number; lon: number }>, km = 1.5): CamGroup[] {
  const sorted = [...cams].sort((a, b) => playOrder(a) - playOrder(b) || whereOrder(a) - whereOrder(b));
  const byMountain = new Map<string, MountainCam[]>(), rest: MountainCam[] = [];
  const names = new Map(mountains.map((m) => [m.id, m]));
  for (const c of sorted) {
    if (c.mountainId) byMountain.set(c.mountainId, [...(byMountain.get(c.mountainId) ?? []), c]);
    else rest.push(c);
  }
  const make = (members: MountainCam[], id: string, title: string): CamGroup => {
    const pts = members.map(camPos);
    let sx = 0, sy = 0, nf = 0;
    for (const c of members) if (c.faces != null) { sx += Math.sin((c.faces * Math.PI) / 180); sy += Math.cos((c.faces * Math.PI) / 180); nf++; }
    return { id, spotId: null, title, cams: members,
      lon: pts.reduce((a, p) => a + p[0], 0) / pts.length, lat: pts.reduce((a, p) => a + p[1], 0) / pts.length,
      faces: nf ? ((Math.atan2(sx, sy) * 180) / Math.PI + 360) % 360 : null };
  };
  const out: CamGroup[] = [];
  for (const [mid, members] of byMountain) out.push(make(members, `${MOUNTAIN_GROUP_PREFIX}${mid}`, names.get(mid)?.name ?? firstName(members[0])));
  const used = new Set<string>();
  for (const c of rest) {
    if (used.has(c.id)) continue;
    const members = rest.filter((o) => !used.has(o.id) && kmBetween({ lon: camPos(c)[0], lat: camPos(c)[1] }, { lon: camPos(o)[0], lat: camPos(o)[1] }) <= km);
    members.forEach((o) => used.add(o.id));
    out.push(make(members, `${MOUNTAIN_GROUP_PREFIX}${c.id}`, firstName(c)));
  }
  return out;
}

/** The catalogue id a group stands for (its page lives at /mountains/<id>), or null for a cluster without one. */
export function mountainIdOf(g: Pick<CamGroup, "id" | "cams">): string | null {
  const first = g.cams[0] as MountainCam | undefined;
  return first?.mountainId ?? null;
}
