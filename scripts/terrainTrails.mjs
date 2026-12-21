// SKI_GEOMETRY=<directory with OpenSkiMap runs.geojson and lifts.geojson> node --experimental-strip-types scripts/terrainTrails.mjs
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { skiProfiles } from "./skiProfiles.mjs";
import { alignMountain } from "../lib/mountainAnchors.ts";
import { frameFor, frameKey, terrainUV } from "../components/terrain/mesh.ts";

const { mountains } = JSON.parse(await readFile("public/data/mountains.json", "utf8"));
const areas = mountains.filter(m => m.kind === "ski" && m.page && m.id !== "big-snow-american-dream-nj").map(alignMountain);
const profiles = await skiProfiles(areas, process.env.SKI_GEOMETRY);
const dir = "public/atlas/trails";
await mkdir(dir, { recursive: true });
// Face the skiable slope, even where the weather summit is on another ridge.
// Fit the projected run extents between the toolbar and legend for both aspect
// ratios. This only adjusts the camera, never the forecast or terrain positions.
function camera(f, lines) {
  let dx = 0, dy = 0;
  const points = [];
  for (const { coords } of lines) {
    const path = coords.map(([lon, lat, z]) => {
      const [u, v] = terrainUV(f, lon, lat);
      return [u - 0.5, 0.5 - v, z];
    });
    points.push(...path);
    const a = path[0], b = path.at(-1);
    dx += (b[0] - a[0]) * (a[2] - b[2]);
    dy += (b[1] - a[1]) * (a[2] - b[2]);
  }
  const yaw = Math.hypot(dx, dy) > 0.001 ? Math.atan2(dx, -dy) + 0.17 : f.yaw;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const bounds = values => {
    const min = Math.min(...values), max = Math.max(...values);
    return { mid: (min + max) / 2, size: max - min };
  };
  const x = bounds(points.map(([u, v]) => c * u + s * v));
  const y = bounds(points.map(([u, v]) => -s * u + c * v));
  const z = bounds(points.map(p => p[2]));
  const height = y.size * Math.sin(0.62) + z.size / f.span * Math.cos(0.62);
  const zoom = Math.max(0.7, Math.min(1.85, 0.40 / x.size, 0.285 / height));
  return [c * x.mid - s * y.mid, s * x.mid + c * y.mid, yaw, zoom].map(n => +n.toFixed(5));
}
const views = {};
let skipped = 0, segments = 0;
for (const m of areas) {
  const f = frameFor(m);
  // No lift lines or outlines of skiable polygons masquerading as runs.
  const lines = profiles.get(m.id)?.filter(r => !r.lift && !r.area);
  if (!lines?.length) continue;
  const runs = lines.map(r => [
    r.name?.trim() || "",
    r.kind ?? "",
    r.coords.flatMap(([lon, lat]) => terrainUV(f, lon, lat).map(v => Math.round(v * 65535))),
  ]);
  if (runs.some(([, , xy]) => xy.some(n => !Number.isFinite(n) || n < 3277 || n > 62258))) {
    skipped++;
    continue;
  }
  const pack = {
    credit: "© OpenStreetMap contributors, OpenSkiMap · ODbL 1.0",
    frame: frameKey(f),
    runs,
  };
  await writeFile(dir + "/" + m.id + ".json", JSON.stringify(pack) + "\n");
  views[m.id] = camera(f, lines);
  segments += runs.length;
}
await writeFile("data/terrain-trails.json", JSON.stringify(views, Object.keys(views).sort(), 2) + "\n");
console.log({ areas: Object.keys(views).length, segments, skipped });
