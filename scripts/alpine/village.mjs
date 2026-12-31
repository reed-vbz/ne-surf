// One bounded, offline OpenFreeMap extract of resort terminals. The public
// artifacts contain mapped building outlines and selected access roads, under ODbL 1.0.
// Never fetch a regional tileset in the viewer or query a user's location.
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { VectorTile, classifyRings } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import earcut, { deviation } from "earcut";
import { terminals, sites } from "./resort-sites.mjs";
import { addSites } from "./site-geometry.mjs";

const curl = promisify(execFile);
const dir =
  process.env.ALPINE_STRUCTURES || join(process.env.ALPINE_CACHE || "workers/.scratch/alpine", "structures");
const target = "public/atlas/alpine/village";
const zoom = 14,
  count = 1 << zoom;
const userAgent = "Noreaster-AlpineAtlas/1.0 (+https://ne-surf.vercel.app/about)";
const flags = ["-fsSL", "--max-time", "35", "-A", userAgent, "-H", "Accept-Encoding: gzip"];
const areas = terminals(),
  all = new Set();
for (const area of areas) {
  const { frame, span, stops } = area;
  const tiles = new Set();
  for (const [u, v] of stops) {
    const x = (frame[0] + (u / 65535 - 0.5) * frame[2]) * count,
      y = (frame[1] + (v / 65535 - 0.5) * frame[2]) * count;
    const pad = (325 / span) * frame[2] * count;
    for (let a = Math.floor(x - pad); a < x + pad; a++)
      for (let b = Math.floor(y - pad); b < y + pad; b++) tiles.add(a + "-" + b);
  }
  for (const key of tiles) all.add(key);
  area.tiles = tiles;
}
const file = (key) => join(dir, key + ".pbf");
async function acquire() {
  mkdirSync(dir, { recursive: true });
  const record = join(dir, "source.json");
  if (!existsSync(record)) {
    const { stdout } = await curl("curl", [
      "-fsSL",
      "--max-time",
      "24",
      "-A",
      userAgent,
      "https://tiles.openfreemap.org/planet",
    ]);
    const url = JSON.parse(stdout).tiles[0];
    if (!url.startsWith("https://tiles.openfreemap.org/planet/")) throw Error("Tile source changed");
    writeFileSync(record, JSON.stringify({ url }));
  }
  const { url } = JSON.parse(readFileSync(record));
  const files = readdirSync(dir).filter((n) => n.endsWith(".pbf"));
  let total = files.reduce((v, k) => v + statSync(join(dir, k)).size, 0);
  if (new Set([...all, ...files.map((f) => f.slice(0, -4))]).size > 3000) throw Error("Offline tile budget");
  const pending = [...all].filter((k) => !existsSync(file(k)));
  console.log("Buildings", all.size, "tiles,", pending.length, "to acquire");
  let cursor = 0;
  async function run() {
    while (cursor < pending.length) {
      if (total > 48000000) throw Error("Offline byte budget");
      const key = pending[cursor++];
      const [x, y] = key.split("-");
      const uri = url.replace("{z}", zoom).replace("{x}", x).replace("{y}", y);
      const { stdout } = await curl("curl", [...flags, "--max-filesize", "500000", uri], {
        encoding: "buffer",
      });
      writeFileSync(file(key), stdout);
      total += stdout.length;
      if (cursor % 150 === 0) console.log(cursor, pending.length, total);
    }
  }
  await Promise.all([run(), run(), run()]);
  console.log("Total compressed bytes", total);
}

function buildings({ frame, span, stops, tiles }) {
  const out = [],
    roads = [];
  // Centerlines in the original local frame. Only show surface roads
  // near mapped terminals. Do not label snowmobile ways or winter access.
  const widths = { motorway: 9, trunk: 9, primary: 8, secondary: 8, tertiary: 7, minor: 5.5, service: 4 };
  for (const tile of tiles) {
    const buffer = readFileSync(file(tile));
    const [x, y] = tile.split("-").map(Number);
    if (!buffer.length) continue;
    const pbf = buffer[0] === 31 && buffer[1] === 139 ? gunzipSync(buffer) : buffer;
    const { building: layer, transportation: transport } = new VectorTile(new PbfReader(pbf)).layers;
    const U = (a, b) => (0.5 + (a / count - frame[b]) / frame[2]) * 65535;
    if (transport)
      for (let i = 0; i < transport.length; i++) {
        const feature = transport.feature(i);
        const { class: cl, brunnel } = feature.properties;
        if (feature.type !== 2 || brunnel === "tunnel" || !Object.hasOwn(widths, cl)) continue;
        const d = feature.extent;
        const uv = (p) => [Math.round(U(x + p.x / d, 0)), Math.round(U(y + p.y / d, 1))];
        for (const line of feature.loadGeometry()) {
          let path = [],
            order = Infinity;
          const flush = () => {
            if (path.length >= 4) roads.push({ order, geometry: [widths[cl], path] });
            path = [];
            order = Infinity;
          };
          for (let j = 1; j < line.length; j++) {
            const p = line[j - 1],
              q = line[j];
            const [a, b] = uv(p),
              [c, e] = uv(q);
            if (
              p.x + q.x < 0 ||
              p.y + q.y < 0 ||
              p.x + q.x >= 2 * d ||
              p.y + q.y >= 2 * d ||
              Math.min(a, b, c, e) < 0 ||
              Math.max(a, b, c, e) > 65535
            ) {
              flush();
              continue;
            }
            if (a === c && b === e) continue;
            const distance =
              (Math.min(...stops.map(([u, v]) => Math.hypot(u - 0.5 * (a + c), v - 0.5 * (b + e)))) * span) /
              65535;
            if (distance > 476) {
              flush();
              continue;
            }
            order = Math.min(order, distance);
            if (!path.length) path.push(a, b);
            path.push(c, e);
          }
          flush();
        }
      }
    if (!layer) continue;
    for (let j = 0; j < layer.length; j++) {
      const feature = layer.feature(j);
      const { render_height: height, render_min_height: min, hide_3d: hide } = feature.properties;
      if (hide || min > 0 || !(height >= 2 && height <= 94)) continue;
      const d = feature.extent;
      for (const group of classifyRings(feature.loadGeometry())) {
        const main = group[0].slice(0, -1);
        const size = main.length;
        if (size < 3 || size > 260) continue;
        const cx = main.reduce((sum, p) => sum + p.x, 0) / size / d,
          cy = main.reduce((sum, p) => sum + p.y, 0) / size / d;
        // Each footprint belongs to exactly one tile. Omit clipped
        // boundaries in the tile's outer buffer instead of adding a wall.
        if (
          cx < 0 ||
          cx >= 1 ||
          cy < 0 ||
          cy >= 1 ||
          main.some((p) => p.x <= -126 || p.y <= -126 || p.x >= d + 126 || p.y >= d + 126)
        )
          continue;
        const u = U(x + cx, 0),
          v = U(y + cy, 1);
        const distance = (Math.min(...stops.map(([a, b]) => Math.hypot(a - u, b - v))) * span) / 65535;
        if (distance > 325) continue;
        const xy = [],
          holes = [];
        for (const ring of group) {
          if (xy.length) holes.push(xy.length / 2);
          for (const p of ring.slice(0, -1))
            xy.push(Math.round(U(x + p.x / d, 0)), Math.round(U(y + p.y / d, 1)));
        }
        if (xy.some((q) => q < 0 || q > 65535)) continue;
        const area =
          Math.abs(
            main.reduce((a, p, i) => {
              const next = main[(i + 1) % size];
              return a + p.x * next.y - p.y * next.x;
            }, 0),
          ) *
          0.5 *
          (span / (frame[2] * count * d)) ** 2;
        if (area < 10 || area > 59000) continue;
        const tris = earcut(xy, holes);
        if (!tris.length || deviation(xy, holes, 2, tris) > 0.001) continue;
        out.push({ order: distance - Math.min(160, Math.sqrt(area)), geometry: [height, xy, holes, tris] });
      }
    }
  }
  const take = (a, n) =>
    a
      .sort((a, b) => a.order - b.order)
      .slice(0, n)
      .map((f) => f.geometry);
  return { structures: take(out, 180), roads: take(roads, 104) };
}

if (process.argv.includes("--download")) await acquire();
const info = await sites(areas, false);
mkdirSync(target, { recursive: true });
const kept = [];
let countStructures = 0,
  countLots = 0,
  countLodges = 0;
for (const a of areas) {
  const { structures: old, roads } = buildings(a);
  const map = info.get(a.id);
  const { structures, sites, parking } = addSites(a, map, old);
  if (!structures.length && !sites.length) continue;
  countStructures += structures.length;
  countLots += parking.length;
  countLodges += sites.length - parking.length;
  kept.push(a.id);
  const data = {
    id: a.id,
    frame: a.frame,
    structures,
    roads,
    ...(sites.length && { sites, parking, asOf: map.osm3s.timestamp_osm_base }),
    credit: "OpenFreeMap © OpenMapTiles © OpenStreetMap contributors · ODbL 1.0",
  };
  writeFileSync(join(target, a.id + ".json"), JSON.stringify(data) + "\n");
}
writeFileSync("components/field/alpine/village.json", JSON.stringify(kept.sort(), null, 2) + "\n");
console.log(countStructures, "mapped footprints near ski stations at", kept.length, "areas");
console.log(countLodges, "lodge and ski facilities,", countLots, "parking outlines");
