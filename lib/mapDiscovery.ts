import type { Place } from "@/components/feed/model";
import { fitsRegion } from "./mapViews";
import type { MapSpot } from "@/components/map/MarineMap";
import { regions, stateCode } from "./mountainBrowser";
import { assessWind } from "./quality/windAlign";
import { isMountainGroup, mountainIdOf } from "./mountainCams";
import { groupPlays, type CamGroup } from "./webcams";
import { kmBetween } from "./useLiveBuoys";
import type { Face } from "./faces";

// These IDs are forecast reference points only. Never infer a ski route or
// access status from elevation, snowfall, a resort boundary or a line on OSM.
type Guide = { name: string; source: string; url: string };
export const guides: Readonly<Record<string, Guide | undefined>> = {
  "tuckerman-ravine-nh": {
    name: "Tuckerman Ravine", source: "Mount Washington Avalanche Center",
    url: "https://www.mountwashingtonavalanchecenter.org/",
  },
  "bolton-valley-resort-vt": {
    name: "Bolton Valley backcountry", source: "Bolton Valley",
    url: "https://www.boltonvalley.com/winter/trail-maps-snow-reports/trail-maps/",
  },
  "ascutney-outdoors-vt": {
    name: "Mount Ascutney", source: "Ascutney Outdoors",
    url: "https://www.ascutneyoutdoors.org/backcountry/",
  },
  "black-mountain-of-maine-me": {
    name: "Black & White Glade", source: "Granite Backcountry Alliance",
    url: "https://granitebackcountryalliance.org/black-white-glade",
  },
  "mount-greylock-ma": {
    name: "Thunderbolt Ski Trail", source: "Thunderbolt Ski Patrol",
    url: "https://www.nspwmr.org/Home/Page/thunderbolt",
  },
};

export function regionalPlace(p: Place) {
  return fitsRegion(p);
}

export function areaCode(p: Place) {
  return p.spot?.state ?? stateCode(p.id);
}

export function matchesQuery(p: Place, query: string) {
  if (!query.trim()) return true;
  const code = areaCode(p);
  const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/['’]/g,"").toLowerCase();
  const name = normalize([p.name, p.region, p.spot?.area, p.spot?.break_type, code, regions[code], guides[p.id]?.name].join(" "));
  return normalize(query).trim().split(/\s+/).every(word => name.includes(word));
}

export function windAtBreak(p: Place, forecast?: MapSpot) {
  return p.spot && forecast?.windKts != null && forecast.windFrom != null ?
    assessWind(p.spot, { speed_kts:forecast.windKts, dir_from_deg:forecast.windFrom }).label : "unknown";
}

export type Category = "All" | "Ski areas" | "Peaks" | "Backcountry" | "Offshore" | "Glassy" | "Beach" | "Breaks" | "Mountains";
export function inCategory(p: Place, category: Category, forecast?: MapSpot) {
  switch (category) {
    case "Ski areas": return p.mountain?.kind === "ski" && p.id !== "tuckerman-ravine-nh";
    case "Peaks": return p.mountain?.kind === "peak";
    case "Backcountry": return !!guides[p.id];
    case "Offshore": return windAtBreak(p, forecast) === "offshore";
    case "Glassy": return windAtBreak(p, forecast) === "glassy";
    case "Beach": return p.spot?.break_type === "beach";
    case "Breaks": return !!p.spot;
    case "Mountains": return !!p.mountain;
    default: return true;
  }
}

// Only compare measured/forecast values at the chosen instant. Missing
// readings sort after zero, which is a meaningful value for snow and surf.
export function byValue(a: number | null | undefined, b: number | null | undefined) {
  return (Number.isFinite(b) ? b! : -1) - (Number.isFinite(a) ? a! : -1);
}

export function nearbyPlaces(places: Place[], place: Place, face: Face, count = 3) {
  return places.filter(p => p.id !== place.id && regionalPlace(p)
    && (face === "weather" || !!place.spot === !!p.spot))
    .map(p => ({ p, km: kmBetween(place, p) }))
    .filter(({ km }) => km > 0.05 && km <= 80)
    .sort((a,b) => a.km - b.km).slice(0,count);
}

export type CameraIndex = {
  direct: Map<string, CamGroup>;
  coast: CamGroup[];
  hills: CamGroup[];
};

export function indexCameras(groups: CamGroup[]): CameraIndex {
  const index: CameraIndex = { direct:new Map(), coast:[], hills:[] };
  for (const g of groups) {
    const hill = isMountainGroup(g);
    const id = hill ? mountainIdOf(g) : g.spotId;
    const usable = g.cams.filter(cam => cam.status !== "offline");
    if (!usable.length) continue;
    const group = usable.length === g.cams.length ? g : { ...g, cams:usable };
    if (id) index.direct.set(id, group);
    if (groupPlays(group)) (hill ? index.hills : index.coast).push(group);
  }
  return index;
}

export function cameraFor(index: CameraIndex, place: Place) {
  const own = index.direct.get(place.id);
  if (own) return { group: own, nearby: false, km: 0 };
  // Never silently substitute a different ski area or beach as the selected place.
  let nearest: { group: CamGroup; km: number; nearby: boolean } | null = null;
  for (const group of place.spot ? index.coast : index.hills) {
    const km = kmBetween(place, group);
    if (km <= 40 && (!nearest || km < nearest.km)) nearest = { group, km, nearby:true };
  }
  return nearest;
}
