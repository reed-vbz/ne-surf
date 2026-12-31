// Convert queried OpenStreetMap features into the same survey frame as the
// lifts. Retain the source ID and real outlines, including parking islands.
// A point alone cannot tell us the shape of a lot or the size of a lodge.
import earcut, { deviation } from "earcut";

export function contains(point, rings) {
  const [u, v] = point;
  let hit = false;
  for (const line of rings) {
    for (let i = 0, j = line.length - 2; i < line.length; j = i, i += 2) {
      const y = line[i + 1],
        b = line[j + 1];
      if (y > v !== b > v && u < line[i] + ((line[j] - line[i]) * (v - y)) / (b - y)) hit = !hit;
    }
  }
  return hit;
}

function same(a, b) {
  return a.lat === b.lat && a.lon === b.lon;
}

function joinRings(lines) {
  const remaining = lines.slice(),
    result = [];
  while (remaining.length) {
    let line = remaining.pop();
    if (!line || line.length < 2 || line.some((p) => !p)) return [];
    while (!same(line[0], line.at(-1))) {
      const j = remaining.findIndex((r) => same(line.at(-1), r[0]) || same(line.at(-1), r.at(-1)));
      if (j < 0) return [];
      const [next] = remaining.splice(j, 1);
      line = line.concat((same(line.at(-1), next[0]) ? next : next.slice().reverse()).slice(1));
    }
    result.push(line.slice(0, -1));
  }
  return result;
}

function project({ frame: [u, v, side] }) {
  return ({ lon, lat }) => {
    const x = lon / 360 + 0.5;
    const y = 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
    return [Math.round(((x - u) / side + 0.5) * 65535), Math.round(((y - v) / side + 0.5) * 65535)];
  };
}

function polygons(feature, toXY) {
  const map = (ring) => ring.flatMap(toXY);
  if (feature.type === "way") return joinRings([feature.geometry]).map((line) => [map(line)]);
  if (feature.tags?.type !== "multipolygon") return [];
  const members = feature.members.filter((m) => m.type === "way");
  if (members.some((m) => !m.geometry?.length || m.geometry.some((p) => !p))) return [];
  const exterior = members.filter((m) => !m.role || m.role === "outer");
  const interior = members.filter((m) => m.role === "inner");
  const shells = joinRings(exterior.map((m) => m.geometry)).map(map);
  const holes = joinRings(interior.map((m) => m.geometry)).map(map);
  if (interior.length && !holes.length) return [];
  return shells.map((ring) => [ring, ...holes.filter((h) => contains(h, [ring]))]);
}

function shape(rings) {
  if (
    rings.some(
      (line) =>
        line.length < 6 || line.length > 1600 || line.some((x) => !Number.isInteger(x) || x < 0 || x > 65535),
    )
  )
    return;
  const xy = [],
    holes = [];
  for (const line of rings) {
    if (xy.length) holes.push(xy.length / 2);
    xy.push(...line);
  }
  const triangles = earcut(xy, holes);
  if (!triangles.length || !(deviation(xy, holes, 2, triangles) < 0.001)) return;
  // Area centroid if interior. For a U-shape or a courtyard, fall back to
  // the middle of the largest triangle and re-test after quantization.
  let area = 0,
    cx = 0,
    cy = 0,
    largest = 0,
    inside;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = triangles.slice(i, i + 3).map((j) => 2 * j);
    const d =
      0.5 * Math.abs((xy[b] - xy[a]) * (xy[c + 1] - xy[a + 1]) - (xy[c] - xy[a]) * (xy[b + 1] - xy[a + 1]));
    const x = (xy[a] + xy[b] + xy[c]) / 3,
      y = (xy[a + 1] + xy[b + 1] + xy[c + 1]) / 3;
    area += d;
    cx += x * d;
    cy += y * d;
    if (d > largest) {
      largest = d;
      inside = [Math.round(x), Math.round(y)];
    }
  }
  if (!area) return;
  let at = [Math.round(cx / area), Math.round(cy / area)];
  if (!contains(at, rings)) at = inside;
  if (contains(at, rings)) return { at, area, xy, holes, triangles };
}

export function outlines(shell) {
  const [, xy, holes] = shell;
  return [0, ...holes].map((i, j) => xy.slice(2 * i, 2 * (holes[j] ?? xy.length / 2)));
}

const skiBuilding =
  /\b(?:base lodge|day lodge|ski lodge|warming hut|base chalet|chalet principal|chalet du sommet|pavillon principal|ski school|learning center|performance center)\b/i;
const shelter = /\b(?:lodge|hut|chalet|pavillon)\b/i;
const denied = /^(?:private|no|permit|residents|employees|military|delivery|agricultural|forestry)$/i;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function addSites(area, osm, shells) {
  const toXY = project(area);
  const unit = area.span / 65535;
  const fromStop = (at) => Math.min(...area.stops.map((p) => distance(at, p))) * unit;
  const lodges = [],
    parking = [],
    points = [];
  const old = shells.map((s) => ({ s, rings: outlines(s) }));
  for (const f of osm.elements) {
    const t = f.tags;
    if (!t || denied.test(t.access) || denied.test(t["motor_vehicle"]) || t.disused === "yes") continue;
    const lot = t.amenity === "parking";
    const name = (t.name || (lot && t.ref ? t.ref : ""))
      .trim()
      .replace(/^Wachesett Mountain Base Lodge$/, "Wachusett Mountain Base Lodge");
    if (name.length > 90) continue;
    if (lot) {
      if (
        f.type === "node" ||
        (t.parking && t.parking !== "surface") ||
        t.location === "underground" ||
        t.building ||
        t.tunnel ||
        t.access === "destination" ||
        t["park_ride"] === "yes" ||
        /\b(theat(er|re)|théâtre|boat|bus parking|drop off area|drop zone|gated|staff|employees?|sentier national|galbraith gap)\b/i.test(
          name,
        )
      )
        continue;
    } else {
      if (!name || (!skiBuilding.test(name) && !shelter.test(name) && t.building !== "lodge")) continue;
      if (
        /^(house|apartments|residential|hotel|cabin|dormitory|detached|garage|retail|church)$/.test(
          t.building,
        ) ||
        /^(motel|hotel|guest_house|apartment|chalet|hostel|resort)$/.test(t.tourism) ||
        /\b(?:Econo Lodge|moose lodge|masonic|hotel|apartments?|condos?|fraternal|campground|inn|No\. \d+|operator hut|lodge building \d+|patrol (hut|lodge))\b/i.test(
          name,
        )
      )
        continue;
      if (f.type === "node") {
        const at = toXY(f);
        if (fromStop(at) < 220) points.push({ name, at, key: "n" + f.id });
        continue;
      }
    }
    let index = 0;
    for (const rings of polygons(f, toXY)) {
      const id = f.type[0] + f.id;
      const key = index === 0 ? id : id + "-" + index;
      index++;
      const g = shape(rings);
      if (!g) continue;
      const d = fromStop(g.at),
        size = g.area * unit * unit;
      const item = { key, name, at: g.at };
      if (lot) {
        if (size < 70 || size > 160000 || d > 720) continue;
        parking.push({ item, d, rings, size });
      } else {
        if (d > (skiBuilding.test(name) ? 675 : 260) || size < 12 || size > 46000) continue;
        const similar = old.filter((p) => contains(g.at, p.rings));
        // Retain a source height where supplied. Fallback heights are an
        // illustration only and never shown as measured values in the app.
        const h = Number(t.height) || Number(t["building:levels"]) * 3.25 || similar[0]?.s[0] || 5;
        const roof = [Math.max(2, Math.min(94, Math.round(h * 10) / 10)), g.xy, g.holes, g.triangles];
        lodges.push({ item, d, rings, roof });
      }
    }
  }
  const byDistance = (a, b) => a.d - b.d || a.item.key.localeCompare(b.item.key);
  const kept = [];
  for (const b of lodges.sort(byDistance)) {
    if (!kept.some((q) => contains(b.item.at, q.rings) || contains(q.item.at, b.rings))) kept.push(b);
  }
  for (const item of points) {
    const match = old.find((x) => contains(item.at, x.rings));
    if (match && !kept.some((q) => q.roof === match.s || contains(item.at, q.rings))) {
      kept.push({ item, roof: match.s, rings: match.rings });
    }
  }
  const buildings = kept.slice(0, 18);
  const structures = buildings.map((p) => p.roof);
  for (const { s, rings } of old) {
    if (structures.length >= 180) break;
    if (buildings.some((l) => contains(l.item.at, rings))) continue;
    structures.push(s);
  }
  const lots = parking
    .filter(
      ({ d, item, size }) =>
        d <= (size >= 500 ? 420 : 230) || buildings.some((q) => distance(q.item.at, item.at) * unit <= 225),
    )
    .sort((a, b) => Number(!a.item.name) - Number(!b.item.name) || byDistance(a, b))
    .slice(0, 32);
  const sites = [
    ...buildings.map(({ item }, i) => ({ ...item, kind: "lodge", index: i })),
    ...lots.map(({ item }, i) => ({ ...item, kind: "parking", index: i })),
  ];
  return { structures, sites, parking: lots.map((p) => p.rings) };
}
