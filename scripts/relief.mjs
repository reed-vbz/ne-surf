// Offline artwork builder. Run with node scripts/relief.mjs [cache dir] [mountain id ...].
// Mapzen Terrain Tiles (Terrarium), https://registry.opendata.aws/terrain-tiles/
// For ski areas, put runs.geojson and lifts.geojson from OpenSkiMap in SKI_GEOMETRY.
// The camera faces the lift-served aspect. Vertical relief is exaggerated to fit the card.
import { skiProfiles, skiFrame, overlay } from "./skiProfiles.mjs";
import sharp from "sharp";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const cache = process.argv[2] || join(tmpdir(), "noreaster-terrarium");
const output = "public/atlas/ridges";
await Promise.all([cache, output].map((p) => mkdir(p, { recursive: true })));
const catalogue = JSON.parse(await readFile("public/data/mountains.json", "utf8")).mountains;
const ids = process.argv.slice(3);
const mountains = catalogue.filter((m) => m.page && (!ids.length || ids.includes(m.id)));
const refs = JSON.parse(await readFile("data/ski-maps.json", "utf8"));
const profiles = await skiProfiles(mountains, process.env.SKI_GEOMETRY ?? cache);
const inflight = new Map();
async function load(key) {
  const path = join(cache, key.replaceAll("/", "-") + ".png");
  let png = await readFile(path).catch(() => null);
  if (!png) {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/" + key + ".png", {
          signal: AbortSignal.timeout(18000),
        });
        if (!r.ok) throw Error(key + " " + r.status);
        png = Buffer.from(await r.arrayBuffer());
        await writeFile(path, png);
        break;
      } catch (e) {
        if (i === 2) throw e;
        await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      }
    }
  }
  const raw = await sharp(png).removeAlpha().raw().toBuffer();
  if (raw.length !== 256 * 256 * 3) throw Error("Unexpected tile " + key);
  return raw;
}
async function render(m) {
  const routes = profiles.get(m.id);
  const frame = routes && skiFrame(routes, m, refs[m.id]);
  if (m.kind === "ski" && !frame && refs[m.id]?.geometry) throw Error("Missing geometry for " + m.id);
  const [lon, lat] = frame?.centre ?? m.summit;
  const rad = Math.PI / 180;
  const zoom = frame?.zoom ?? (m.summit_m - m.base_m < 360 ? 12 : 11);
  const scale = 256 * 2 ** zoom;
  const project = ([x, y]) => [
    ((x + 180) * scale) / 360,
    ((1 - Math.asinh(Math.tan(y * rad)) / Math.PI) * scale) / 2,
  ];
  const [cx, cy] = project([lon, lat]),
    [bx, by] = project(m.base);
  const angle = frame?.angle ?? Math.atan2(cx - bx, by - cy);
  const co = Math.cos(angle),
    si = Math.sin(angle);
  const span = Math.min(260, Math.max(108, Math.hypot(bx - cx, by - cy) * 3.5));
  const tiles = new Map();
  const at = (x, y) => zoom + "/" + Math.floor(x / 256) + "/" + Math.floor(y / 256);
  const lines = [];
  const samples = [];
  for (let i = -44; i <= 64; i++) {
    const row = [];
    for (let j = 0; j <= 200; j++) {
      const metres = (40075016.686 * Math.cos(lat * rad)) / scale;
      const u = frame ? ((j / 200 - 0.52) * frame.width) / metres : (j / 200 - 0.56) * span,
        v = frame ? (((i + 44) / 108 - 0.5) * frame.depth) / metres : (i * span) / 177;
      const x = cx + u * co - v * si - 0.5,
        y = cy + u * si + v * co - 0.5;
      for (const dx of [0, 1]) for (const dy of [0, 1]) tiles.set(at(x + dx, y + dy), null);
      row.push({ x, y });
    }
    lines.push(row);
  }
  for (const key of tiles.keys()) {
    if (!inflight.has(key)) inflight.set(key, load(key));
    tiles.set(key, await inflight.get(key));
    if (inflight.size > 35) inflight.delete(inflight.keys().next().value);
  }
  function h(x, y) {
    const a = tiles.get(at(x, y)),
      p = 3 * ((y % 256) * 256 + (x % 256));
    return a[p] * 256 + a[p + 1] + a[p + 2] / 256 - 32768;
  }
  for (const row of lines)
    for (const p of row) {
      let x = Math.floor(p.x),
        y = Math.floor(p.y),
        s = p.x - x,
        t = p.y - y;
      p.z = (h(x, y) * (1 - s) + h(x + 1, y) * s) * (1 - t) + (h(x, y + 1) * (1 - s) + h(x + 1, y + 1) * s) * t;
      samples.push(p.z);
    }
  samples.sort((a, b) => a - b);
  const low = samples[Math.floor(samples.length * 0.05)],
    high = samples.at(-1);
  if (high <= low) throw Error("No relief for " + m.id);
  const W = 900,
    H = 405;
  let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1350" height="608" viewBox="0 0 900 405">';
  let seed = 1927;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  let prev = [],
    dust = "";
  for (const [i, row] of lines.entries()) {
    let d = "",
      grid = "",
      points = [];
    const alpha = Math.min(1, (i + 2) / 28, (lines.length - i) / 17) * (frame ? 0.64 : 1);
    for (const [j, p] of row.entries()) {
      const z = (p.z - low) / (high - low);
      const y = frame ? frame.y(i / 108 - 0.5, p.z) : 321 + (i - 44) * 1.84 - z * 221;
      const xy = (j * W) / 200 + "," + y.toFixed(1);
      points.push({ xy, y });
      d += (j ? " " : "M") + xy;
      if (prev[j] && j % 2 === 0 && prev[j].y < y) grid += "M" + prev[j].xy + "L" + xy;
      if (random() < z * 0.14 * alpha) dust += "M" + xy + "h.3";
    }
    svg += '<path d="' + d + ' L900 550H0Z" fill="#0b151f"/>';
    svg +=
      '<path d="' +
      grid +
      '" fill="none" stroke="#80bdeb" stroke-width=".85" opacity="' +
      (0.34 * alpha).toFixed(2) +
      '"/>';
    svg +=
      '<path d="' +
      d +
      '" fill="none" stroke="' +
      (i % 6 ? "#83bee9" : "#d3ebff") +
      '" stroke-width="' +
      (i % 6 ? 1.05 : 1.45) +
      '" opacity="' +
      ((i % 6 ? 0.78 : 1) * alpha).toFixed(2) +
      '"/>';
    prev = points;
  }
  svg += '<path d="' + dust + '" stroke="#d9f3ff" stroke-linecap="round" stroke-width="1.75" opacity=".65"/>';
  if (frame) svg += overlay(frame, refs[m.id]);
  svg += "</svg>";
  await sharp(Buffer.from(svg))
    .resize(W, H)
    .webp({ quality: 84 })
    .toFile(output + "/" + m.id + ".webp");
}
let n = 0;
async function next() {
  while (mountains.length) {
    const m = mountains.shift();
    try {
      await render(m);
      if (++n % 20 === 0) console.log(n, m.id);
    } catch (e) {
      console.error(m.id, e.message);
      process.exitCode = 1;
    }
  }
}
await Promise.all([next(), next()]);
console.log("Rendered", n);
