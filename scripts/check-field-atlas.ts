/** Exhaustively verify the static, non-forecast assets using browser decoders. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { parseMountains } from "../lib/mountains";
import { SPOTS } from "../lib/spots";
import { mountain, coastline, unpack, origin, elevation } from "../components/field/assets";
import { traceRays, crestsAt } from "../lib/refraction";
const read = (id: string, k: number) => {
  const raw = gunzipSync(readFileSync("public/atlas/field/" + id + ".bin"));
  return unpack(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, k);
};
const places = parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8")));
const { head, values } = read("northeast", 1);
assert.equal(head.w * head.h, values.length);
assert(values.some((n) => n < 0) && values.some((n) => n > 1000));
const overview = read("overview", 1);
assert.deepEqual(overview.head.bounds, head.bounds);
assert.equal(overview.head.w * 2, head.w);
assert.equal(overview.head.h * 2, head.h);
assert(overview.values.every((n) => n !== 0 && Number.isFinite(n)));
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
