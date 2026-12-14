// Read the OpenSkiMap daily files as streams, not as a single gigabyte of JSON.
// https://tiles.openskimap.org/geojson/  © OpenStreetMap contributors, OpenSkiMap (ODbL).
// Keep IDs tied to the catalogue. Renamed areas need a name and proximity check.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
const corrections = JSON.parse(await readFile(new URL("./ski-area-ids.json", import.meta.url), "utf8"));
export async function skiProfiles(mountains, dir) {
  // The catalogue still contains legacy aliases for four ski areas.
  const keys = new Map();
  for (const m of mountains.filter((m) => m.kind === "ski")) {
    const key = corrections[m.id] ?? m.source.split(":")[1];
    keys.set(key, [...(keys.get(key) ?? []), m]);
  }
  const profiles = new Map();
  for (const type of ["runs", "lifts"]) {
    const lines = createInterface({
      input: createReadStream(join(dir, type + ".geojson")),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      if (!line.includes('"properties"')) continue;
      const { properties: p, geometry: g } = JSON.parse(line.trim().replace(/,$/, ""));
      if (p.status !== "operating" || (p.activities && !p.activities.includes("downhill"))) continue;
      for (const area of p.skiAreas ?? []) {
        for (const m of keys.get(area.properties.id) ?? []) {
          if (!["LineString", "Polygon"].includes(g.type)) continue;
          const coords = g.type === "Polygon" ? g.coordinates[0] : g.coordinates;
          if (
            coords.length < 2 ||
            coords.some(
              ([x, y, z]) =>
                ![x, y, z].every(Number.isFinite) || Math.abs(x - m.lon) > 0.16 || Math.abs(y - m.lat) > 0.12,
            )
          )
            continue;
          if (!profiles.has(m.id)) profiles.set(m.id, []);
          profiles.get(m.id).push({
            lift: type === "lifts",
            area: g.type === "Polygon",
            name: p.name,
            kind: p.difficulty ?? p.liftType,
            coords,
          });
        }
      }
    }
  }
  return profiles;
}
const bounds = (values) => {
  let min = Infinity,
    max = -Infinity;
  for (const v of values) {
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  return { min, max, size: max - min, mid: (max + min) / 2 };
};
// Align the main lift bank uphill. A regional peak or an unrelated valley can be
// several kilometres from a small hill's real top/bottom stations.
export function skiFrame(routes, m, reference) {
  const all = routes.flatMap((r) => r.coords);
  const heights = bounds(all.map((p) => p[2]));
  if (heights.size < 5) return;
  const cos = Math.cos((m.lat * Math.PI) / 180);
  let dx = 0,
    dy = 0;
  const preferred = reference?.chairs;
  const lifts = routes.filter(
    (r) => (!preferred || preferred.includes(r.name)) && r.lift && !/tubing/i.test(r.name ?? ""),
  );
  for (const { coords } of lifts.length ? lifts : routes) {
    const a = coords[0],
      b = coords.at(-1);
    const weight = (b[2] - a[2]) / heights.size;
    dx += (b[0] - a[0]) * cos * weight;
    dy -= (b[1] - a[1]) * weight;
  }
  const angle = Math.atan2(dx, -dy);
  const co = Math.cos(angle),
    si = Math.sin(angle);
  function local([x, y, z]) {
    const east = (x - m.lon) * 111320 * cos,
      south = (m.lat - y) * 111320;
    return [east * co + south * si, -east * si + south * co, z];
  }
  const points = all.map(local);
  const across = bounds(points.map((p) => p[0])),
    along = bounds(points.map((p) => p[1]));
  const width = Math.max(across.size * 1.51, along.size * 1.55, 310);
  const depth = Math.max(along.size * 1.35, across.size * 0.52, 220);
  const centre = [
    m.lon + (across.mid * co - along.mid * si) / (111320 * cos),
    m.lat - (across.mid * si + along.mid * co) / 111320,
  ];
  const zoom = Math.max(10, Math.min(14, Math.round(Math.log2((156543 * cos * 174) / Math.max(width, depth)))));
  // Preserve small verticals. Give shallow hills less relief than large alpine bowls.
  const rise = Math.min(148, 30 + Math.sqrt(heights.size) * 6, (heights.size * 1500) / width);
  const y = (v, z) => 257 + v * 142 - Math.max(-0.27, Math.min(1.1, (z - heights.min) / heights.size)) * rise;
  function xy(p) {
    const [u, v, z] = local(p);
    return [900 * (0.52 + (u - across.mid) / width), y((v - along.mid) / depth, z)];
  }
  return {
    centre,
    zoom,
    angle,
    width,
    depth,
    y,
    paths: routes.map((r) => ({ ...r, points: r.coords.map(xy) })),
  };
}
export function overlay(frame, reference) {
  const fmt = (p) => p.map((v) => v.toFixed(1)).join(",");
  const vertex = (p, r, color) =>
    '<circle cx="' +
    p[0].toFixed(1) +
    '" cy="' +
    p[1].toFixed(1) +
    '" r="' +
    r +
    '" fill="' +
    color +
    '" stroke="#132331" stroke-width="1.5"/>';
  let pistes = "",
    lifts = "",
    stations = "";
  const dense = frame.paths.length > 100;
  const named = new Set(reference?.matches ?? []);
  for (const r of frame.paths) {
    const pts = r.points,
      d = "M" + pts.map(fmt).join(" ");
    if (r.lift) {
      const carpet = r.kind === "magic_carpet";
      if (carpet && dense) continue;
      const a = pts[0],
        b = pts.at(-1);
      lifts +=
        '<path d="' +
        d +
        '" stroke="#08131f" stroke-width="4.8"/><path d="' +
        d +
        '" stroke="#ffac7b" stroke-width="' +
        (carpet ? 1.8 : 2.55) +
        '" ' +
        (carpet ? 'stroke-dasharray="5 4"' : "") +
        "/>";
      for (const p of [a, b]) stations += vertex(p, carpet ? 3.2 : dense ? 3.8 : 5, "#ffb080");
    } else {
      const key = named.has(r.name);
      const weight = r.area ? 1 : key ? (dense ? 2.6 : 4.1) : dense ? 1.65 : 2.8;
      const color = key ? "#f0faff" : r.kind === "easy" ? "#a0deff" : "#73bde7";
      pistes +=
        '<path d="' +
        d +
        '" stroke="' +
        color +
        '" stroke-width="' +
        weight +
        '" opacity="' +
        (r.area ? 0.34 : key ? 0.98 : 0.78) +
        '"/>';
    }
  }
  return '<g fill="none" stroke-linejoin="round" stroke-linecap="round">' + pistes + lifts + stations + "</g>";
}
