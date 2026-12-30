/** Offline catalog audit. Run with tsx scripts/check-alpine.ts [mountain-id ...].
 * Decode exactly the same packed heights and path coordinates as the browser.
 * Check common regional tiles once without retaining their decoded arrays.
 */
import { strict as assert } from "node:assert";
import { readFileSync, statSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { parseMountains } from "../lib/mountains";
import { mountainPlaces } from "../components/feed/model";
import { mountain, unpack as field, origin } from "../components/field/assets";
import { unpack, tileBounds, type Region, type Tile } from "../components/field/alpine/decode";
import { model } from "../components/field/alpine/load";
import { defaults, camera, sampler } from "../components/field/alpine/geo.mjs";
import { limits, keepClear } from "../components/field/alpine/control.mjs";
import { sections } from "../components/field/alpine/lines.mjs";
import supplementary from "../components/field/alpine/pistes.json";
import { addPatch } from "../components/field/alpine/ridges.mjs";

const dir = "public/atlas/alpine/";
const sizes = new Map<string, number>();
const totals = { mountains: 0, ski: 0, withLifts: 0, withTrails: 0, paths: 0, named: 0, surveys: 0, optical: 0 };
const used = new Set<string>();
const catalog = mountainPlaces(
  parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8"))),
  true,
);
const read = (name: string) => Uint8Array.from(readFileSync(name)).buffer;
const args = process.argv.slice(2);
const sources: Record<string, number> = {};
const path = (folder: string, key: string) => dir + folder + "/" + key + (folder === "optical" ? ".webp" : ".bin");
async function validatePhoto(bytes: ArrayBuffer, width: number, k: string) {
  const pic = sharp(bytes, { failOn: "error" });
  const m = await pic.metadata();
  assert(m.width === width && m.height === width && m.format === "webp", k + " photography registration");
  // Force a real decode to catch truncated files with intact headers.
  await pic.resize(8).raw().toBuffer();
}
async function decode(folder: string, key: string): Promise<Tile> {
  const filename = path(folder, key);
  used.add(filename);
  const bytes = read(filename);
  sizes.set(filename, bytes.byteLength);
  const t = await unpack(bytes, key, folder === "close");
  assert.equal(t.size * t.size * 2, t.bytes.length, key);
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < t.bytes.length; j += 2) {
    const z = (t.bytes[j] * 256 + t.bytes[j + 1]) / 8 - 128;
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  assert(Math.abs(t.hi - hi) <= t.step / 2 + 0.01 && Math.abs(t.lo - lo) <= t.step / 2 + 0.01, key + " range");
  if (folder !== "close") await validatePhoto(await t.picture.arrayBuffer(), t.pixels, key);
  return t;
}

async function one(p: (typeof catalog)[number]) {
  const id = p.id,
    m = p.mountain!;
  const extra = supplementary.includes(id);
  const asset = extra ? path("pistes", id) : "public/atlas/field/" + id + ".bin";
  const { head, values } = field(Uint8Array.from(gunzipSync(readFileSync(asset))).buffer, 0.5);
  if (extra) {
    used.add(asset);
    assert(head.id === id && head.runs?.length && !head.trails, id + " extra runs");
    for (const line of [...head.runs.map((r) => r[2]), ...head.lifts.map((r) => r[1])])
      assert(
        line.length >= 4 &&
          line.length % 2 === 0 &&
          line.every((v) => Number.isInteger(v) && v >= 0 && v <= 65535),
        id + " registered positions",
      );
  }
  const trail = head.trails ? JSON.parse(readFileSync("public/atlas/trails/" + id + ".json", "utf8")) : undefined;
  const t = mountain(head, values, trail);
  const data = await decode("local", id);
  assert.deepEqual(data.frame, t.frame, id + " frame");
  assert(data.photo && data.source, id + " sources");
  for (const key of [data.source, data.photo]) sources[key] = (sources[key] || 0) + 1;
  const tiles = tileBounds(t.frame, t.span);
  let transfer = sizes.get(path("local", id))!;
  for (let j = 0; j < tiles.rows; j++)
    for (let i = 0; i < tiles.cols; i++) {
      const key = tiles.x0 + i + "-" + (tiles.y0 + j);
      if (!used.has(path("range", key))) {
        const part = await decode("range", key);
        assert(part.size === 512 && part.pixels === 512, key);
      }
      transfer += sizes.get(path("range", key))!;
    }
  // All three markers and resort paths are inside the original field. The
  // surrounding tiles are verified separately once per unique registration.
  const region: Region = {
    bytes: data.bytes,
    images: [],
    size: data.size,
    lo: data.lo,
    hi: data.hi,
    span: tiles.width,
  };
  const shape = model(t, p, catalog, data, region);
  assert(shape.extent > 0 && shape.center.every(Number.isFinite), id);
  for (const [i, key] of (["summit", "mid", "base"] as const).entries()) {
    const band = shape.stations[i];
    assert.equal(band.name, key);
    assert.equal(band.m, m[key][2]);
    const coord = origin(t, ...(m[key].slice(0, 2) as [number, number]));
    assert(
      Math.abs(band.at[0] / t.span + 0.5 - coord[0]) < 0.00002 &&
        Math.abs(0.5 - band.at[1] / t.span - coord[1]) < 0.00002,
      id,
    );
    assert(band.at.every(Number.isFinite), id + " placement");
  }
  if (m.kind === "ski") assert(data.core, id + " missing detailed ski survey");
  if (data.core) {
    const close = await decode("close", id);
    assert.deepEqual(close.frame, t.frame);
    assert.deepEqual(close.core, data.core);
    const [x, y, span, size] = data.core;
    const patch = { x, y, size, span, bytes: close.bytes };
    addPatch(shape, patch, true);
    const center = sampler(patch, patch.bytes)(0, 0);
    assert(Number.isFinite(center) && Math.abs(center - shape.height(x, y)) < 0.1, id + " high terrain");
    totals.surveys++;
  }
  if (data.optical) {
    const fn = path("optical", id);
    used.add(fn);
    assert(statSync(fn).size < 2_000_000, id + " optical size");
    await validatePhoto(read(fn), data.optical[3], id);
    totals.optical++;
  }
  for (const [w, h] of [
    [320, 303],
    [390, 450],
    [1020, 740],
    [812, 240],
  ]) {
    const cam = defaults(shape, w, h);
    const [min, max] = limits(cam, shape);
    assert(cam.distance <= max && cam.distance > min && min < Math.min(270, t.span * 0.059), id + " close range");
    const view = camera(keepClear(cam, shape), w, h);
    for (const pos of shape.network) assert(view.project(pos).every(Number.isFinite), id);
  }
  for (const run of shape.tracks.values()) {
    const items = sections(run, shape);
    assert(items.length > 0, id + " " + run.label);
    for (const part of items) {
      assert(
        part.distance != null && part.distance > 0 && Number.isFinite(part.drop) && part.drop >= -0.01,
        id + " profile",
      );
      assert(part.samples[0].every(Number.isFinite) && part.samples.at(-1)?.every(Number.isFinite), id);
    }
    totals.named++;
  }
  totals.mountains++;
  totals.ski += Number(m.kind === "ski");
  totals.paths += t.runs.length;
  totals.withLifts += Number(t.lifts.length > 0);
  totals.withTrails += Number(t.runs.length > 0);
  return transfer;
}
async function main() {
  const selections = args.length ? catalog.filter((p) => args.includes(p.id)) : catalog;
  assert.equal(selections.length, args.length || catalog.length);
  const sizes: number[] = [];
  const failures: string[] = [];
  for (const p of selections) {
    try {
      sizes.push(await one(p));
    } catch (e) {
      failures.push(p.id);
      console.error(p.id, String(e));
    }
  }
  sizes.sort((x, y) => x - y);
  console.log(
    totals,
    sources,
    "local + horizon bytes (median, p95, max)",
    [0.5, 0.95, 1].map((q) => sizes[Math.max(0, Math.ceil(q * sizes.length) - 1)]),
  );
  assert.equal(failures.length, 0, failures.length + " incomplete mountains");
  if (!args.length) {
    for (const f of ["local", "range", "close", "optical", "pistes"])
      for (const k of readdirSync(dir + f))
        assert(used.has(dir + f + "/" + k), "Unreferenced asset " + f + "/" + k);
    console.log("Verified", used.size, "assets");
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
