import { stateCode, regions } from "@/lib/mountainBrowser";
import { dayKeyOf } from "@/lib/forecast";
import { HOUR_MS } from "@/lib/faces";
import { snowPointValue, type SnowPoints } from "@/lib/snow";
import { SPOTS } from "@/lib/spots";
import type { Mountain } from "@/lib/mountains";
import type { Spot } from "@/lib/quality";

export type Place = {
  id: string;
  name: string;
  region: string;
  lat: number;
  lon: number;
  spot?: Spot;
  mountain?: Mountain;
};
export const coast: Place[] = SPOTS.map((spot) => ({
  id: spot.id,
  name: spot.name.split(" (")[0],
  region: spot.state,
  lat: spot.location.lat,
  lon: spot.location.lon,
  spot,
}));
export function mountainPlaces(mountains: Mountain[]): Place[] {
  return mountains
    .filter((m) => m.page)
    .sort((a, b) => Number(b.kind === "ski") - Number(a.kind === "ski") || a.name.localeCompare(b.name))
    .map((m) => ({
      mountain: m,
      id: m.id,
      name: m.name,
      region: m.region === "Other" ? regions[stateCode(m.id)] || m.region : m.region + " · " + stateCode(m.id),
      lat: m.lat,
      lon: m.lon,
    }));
}
// Unlike the map's cumulative value, a 24-hour total needs both endpoints in the run.
export function snowfall(p: SnowPoints | null, id: string, t: number, z: 0 | 1 | 2 = 0) {
  if (!p) return null;
  const origin = Date.parse(p.origin),
    end = t + 24 * HOUR_MS;
  if (t < origin + p.hours[0] * HOUR_MS || end > origin + p.hours[p.hours.length - 1] * HOUR_MS) return null;
  const a = snowPointValue(p, id, z, t),
    b = snowPointValue(p, id, z, end);
  return a == null || b == null ? null : Math.max(0, b - a);
}
// Step in absolute hours so both DST transition days are represented correctly.
// Keep the compact four-day strip for a normal visit. A shared map
// selection further out needs the rest of that forecast week, too.
export function feedDays(now: number, linkedHour?: number) {
  const limit = linkedHour && linkedHour >= now && linkedHour <= now + 169 * HOUR_MS ? 7 : 4;
  const days = new Map<string, number[]>();
  for (let t = now; t < now + (limit * 24 + 1) * HOUR_MS; t += HOUR_MS) {
    const key = dayKeyOf(t);
    if (!days.has(key)) {
      if (days.size === limit) break;
      days.set(key, []);
    }
    days.get(key)!.push(t);
  }
  const week = [...days.values()];
  return linkedHour && week.slice(4).some(d => d.includes(linkedHour)) ? week : week.slice(0, 4);
}
