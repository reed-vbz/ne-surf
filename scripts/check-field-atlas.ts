/** Exhaustively verify the static, non-forecast assets using browser decoders. */
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { parseMountains } from "../lib/mountains";
import { SPOTS } from "../lib/spots";
import { mountain, coastline, unpack, origin, elevation } from "../components/field/assets";
import { traceRays, crestsAt } from "../lib/refraction";
const read = (id: string, k: number) => {
  const raw = gunzipSync(readFileSync("public/atlas/field/" + id + ".bin"));
  return unpack(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, k);
};
// Regional detail is decorative. It must stay within the terrain atlas
// and must never become another full-size forecast on a phone.
const waterBytes = readFileSync("public/atlas/field/water.json");
const water = JSON.parse(waterBytes.toString()) as import("../components/field/assets").Waterways;
const lighting = readFileSync("public/atlas/field/relief.webp");
assert.equal(lighting.toString("ascii", 8, 16), "WEBPVP8 ");
assert.equal(lighting.readUInt16LE(26) & 16383, 2048);
assert.equal(lighting.readUInt16LE(28) & 16383, 1824);
assert(gzipSync(waterBytes).byteLength + lighting.byteLength < 350 * 1024);
const places = parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8")));
const { head, values } = read("northeast", 1);
assert.equal(head.w * head.h, values.length);
const [west, north, east, south] = head.bounds;
for (const segments of [water.rivers, water.lakes, water.coast]) {
  assert(segments.length > 0);
  for (const path of segments) {
    assert(path.length > 1);
    for (const [x, y] of path) {
      assert(x >= west && x <= east && y >= north - .001 && y <= south + .001);
    }
  }
}
// A clipped land polygon must never draw a one-degree tile seam as coastline.
for (const path of water.coast) {
  for (let n = 1; n < path.length; n++) {
    const [x, y] = path[n], [u, v] = path[n - 1];
    assert(!(x === u && Number.isInteger(x) && Math.abs(y - v) > .08), "artificial meridian in coastline");
    const lat = -180 / Math.PI * Math.atan(Math.sinh(y * Math.PI / 180));
    assert(!(y === v && Math.abs(lat - Math.round(lat)) < .0005 && Math.abs(x - u) > .1), "artificial parallel in coastline");
  }
}
assert(values.some((n) => n < 0) && values.some((n) => n > 1000));
const overview = read("overview", 1);
assert.deepEqual(overview.head.bounds, head.bounds);
assert.equal(overview.head.w * 2, head.w);
assert.equal(overview.head.h * 2, head.h);
assert(overview.values.every((n) => n !== 0 && Number.isFinite(n)));
// No signed cell may switch between land and sea in the opening preview.
for (let i = 0; i < overview.values.length; i++) {
  const offset = Math.floor(i / overview.head.w) * 2 * head.w + (i % overview.head.w) * 2;
  const block = [0, 1, head.w, head.w + 1].map((d) => values[offset + d]);
  const land = block.filter((v) => v > 0).length >= 2;
  const sameSide = block.filter((v) => (v > 0) === land);
  const average = sameSide.reduce((sum, h) => sum + h, 0) / sameSide.length;
  assert.equal(overview.values[i] > 0, land);
  assert(Math.abs(overview.values[i] - average) <= 4);
}
let lifts = 0,
  trails = 0,
  clipped = 0,
  cables = 0,
  segments = 0;
for (const p of places) {
  const { head, values } = read(p.id, 0.5);
  assert.equal(head.id, p.id);
  const runs = head.trails ? JSON.parse(readFileSync("public/atlas/trails/" + p.id + ".json", "utf8")) : undefined;
  const t = mountain(head, values, runs);
  assert(Number.isFinite(t.min + t.max) && t.min <= t.max, p.id);
  if (t.lifts.length) lifts++;
  if (t.runs.length) trails++;
  clipped += t.coverage;
  segments += t.runs.length;
  cables += t.lifts.length;
  for (const [i, pos] of [p.summit, p.mid, p.base].entries()) {
    const uv = origin(t, pos[0], pos[1]);
    assert(
      uv.every((v, j) => v >= 0 && v <= 1 && Math.abs(v - t.at[i][j] / 65535) < 0.00002),
      p.id,
    );
    assert(Number.isFinite(elevation(t, ...uv)));
  }
}
console.log(
  places.length,
  "mountains ·",
  trails,
  "trail sets ·",
  segments,
  "paths ·",
  lifts,
  "lift sets ·",
  cables,
  "lifts ·",
  clipped,
  "segments crossing scene edges",
);
let fronts = 0;
for (const p of SPOTS) {
  const { head, values } = read(p.id, 0.1);
  const t = coastline({ id: p.id, ...p.location, facing: p.facing_deg }, head, values);
  assert.equal(head.id, p.id);
  assert(t.water && t.min < 0 && t.max === 0 && t.heights.every((x) => x <= 0 && Number.isFinite(x)), p.id);
  const field = traceRays(t.water, p.location.lat, p.location.lon, p.facing_deg, 10, 1);
  const lines = crestsAt(field, 5);
  assert(lines.length > 0, p.id + " unobstructed test swell");
  fronts += lines.length;
}
console.log(SPOTS.length, "CRM grids ·", fronts, "crest segments in 10 s test swell");
