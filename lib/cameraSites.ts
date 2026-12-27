import type { Mountain } from "./mountains";
import type { MountainCam } from "./mountainCams";
import type { CamGroup } from "./webcams";

// Station positions, not surveyed lens coordinates. Both stations inherited the summit
// coordinates in the upstream catalogue. Keep the corrections across catalogue refreshes.
// https://mapcarta.com/N10832045280 and https://mapcarta.com/N2940708215
// https://mountwashington.org/weather-cams/waumbek-station-cam/
// https://www.thecog.com/christmas-at-the-cog
const waumbek = { lat: 44.27377, lon: -71.333, elevation: 1189 };
const stations: Record<string, typeof waumbek> = {
  "nh-mount-washington-cog-waumbek-track": waumbek,
  "nh-mount-washington-cog-waumbek-valley": waumbek,
  "nh-mount-washington-cog-marshfield": { lat: 44.27047, lon: -71.35067, elevation: 823 },
};
export function cameraLocation(c: MountainCam): MountainCam {
  const site = stations[c.id];
  return site && c.lat === 44.27049 && c.lon === -71.3033 ? { ...c, lat: site.lat, lon: site.lon } : c;
}
export type Site = CamGroup & { elevation: number };
// The report groups related views. Markers share a position only at the same
// recorded site. Never average a distant view into a summit or move a pin to a label.
export function cameraSites(groups: CamGroup[], mountains: Mountain[] = []): Site[] {
  const index = new Map(mountains.map((m) => [m.id, m]));
  const sites: Site[] = [];
  for (const group of groups) {
    const byPosition = new Map<string, Site>();
    for (const original of group.cams) {
      const c = cameraLocation(original as MountainCam);
      const m = c.mountainId ? index.get(c.mountainId) : undefined;
      const { lat, lon } = c;
      if (c.status === "offline") continue;
      const station = stations[c.id];
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const key = lon + "," + lat;
      const summit = m && m.summit[0] === lon && m.summit[1] === lat;
      // A base, pass or distant view with only its mountain's summit coordinates
      // remains in the viewer until it has a usable site.
      if (summit && c.where !== "summit") continue;
      const existing = byPosition.get(key);
      if (existing) {
        existing.cams.push(c);
        continue;
      }
      const elevation =
        c.siteElevation ??
        (station && station.lon === lon && station.lat === lat
          ? station.elevation
          : m && c.where === "summit"
            ? m.summit_m
            : m && c.where === "mid"
              ? m.mid_m
              : m && c.where === "base"
                ? m.base_m
                : 0);
      byPosition.set(key, { ...group, lon, lat, elevation, faces: c.faces ?? null, cams: [c] });
    }
    sites.push(...byPosition.values());
  }
  return sites;
}
