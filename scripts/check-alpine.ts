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
import { forestLayout } from "../components/field/alpine/grove.mjs";
import { model } from "../components/field/alpine/load";
import { defaults, camera, sampler } from "../components/field/alpine/geo.mjs";
import { limits, keepClear } from "../components/field/alpine/control.mjs";
import { footprint as overview } from "../components/field/alpine/locator.mjs";
import { gestureCamera } from "../components/field/alpine/navigate.mjs";
import { planSurface, reach } from "../components/field/alpine/mesh.mjs";
import { swaths } from "../components/field/alpine/snowgrain.mjs";
import { sections, flightCamera, drawnPath, traceRun } from "../components/field/alpine/lines.mjs";
import settlements from "../components/field/alpine/village.json";
import { structures } from "../components/field/alpine/village.mjs";
import clearings from "../components/field/alpine/clearings.json";
import supplementary from "../components/field/alpine/pistes.json";
import { flyover } from "../components/field/alpine/flight.mjs";
import { ropeway } from "../components/field/alpine/ropeway.mjs";
import { addPatch, placePatch } from "../components/field/alpine/ridges.mjs";
import { contains, outlines } from "./alpine/site-geometry.mjs";

const dir = "public/atlas/alpine/";
const sizes = new Map<string, number>();
const upgrades: number[] = [];
const forestCover: number[] = [];
const totals = {
  basins: 0,
  basinBearings: 0,
  alpinePosters: 0,
  mappedBuildings: 0,
  parkingAreas: 0,
  withPlaces: 0,
  maxBasinBytes: 0,
  surfaceViews: 0,
  peakPatchCount: 0,
  maxSkylineResidualM: 0,
  skylineTiles: 0,
  roadPaths: 0,
  flyovers: 0,
  overLifts: 0,
  buildings: 0,
  withBuildings: 0,
  cables: 0,
  canopies: 0,
  ridges: 0,
  polygons: 0,
  glades: 0,
  flights: 0,
  mountains: 0,
  ski: 0,
  withLifts: 0,
  withTrails: 0,
  paths: 0,
  named: 0,
  surveys: 0,
  optical: 0,
};
const used = new Set<string>();
const select = planSurface();
const catalog = mountainPlaces(
  parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8"))),
  true,
);
const read = (name: string) => Uint8Array.from(readFileSync(name)).buffer;
const args = process.argv.slice(2);
const sources: Record<string, number> = {};
const path = (folder: string, key: string) =>
  dir + folder + "/" + key + (["optical", "canopy", "feed"].includes(folder) ? ".webp" : ".bin");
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
  const t = await unpack(bytes, key, folder === "ridge" || folder === "basin" ? folder : folder === "close");
  assert.equal(t.size * t.size * 2, t.bytes.length, key);
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < t.bytes.length; j += 2) {
    const z = (t.bytes[j] * 256 + t.bytes[j + 1]) / 8 - 128;
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  assert(
    Math.abs(t.hi - hi) <= t.step / 2 + 0.01 && Math.abs(t.lo - lo) <= t.step / 2 + 0.01,
    key + " range",
  );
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
  const trail = head.trails
    ? JSON.parse(readFileSync("public/atlas/trails/" + id + ".json", "utf8"))
    : undefined;
  const t = mountain(head, values, trail);
  const data = await decode("local", id);
  assert.deepEqual(data.frame, t.frame, id + " frame");
  assert(data.photo && data.source, id + " sources");
  for (const key of [data.source, data.photo]) sources[key] = (sources[key] || 0) + 1;
  const extraBounds = tileBounds(t.frame, t.span, true);
  const footprint = path("canopy", id);
  const chm = read(footprint);
  const n = data.core ? Math.min(2048, Math.max(768, Math.ceil(t.span / 2.8 / 64) * 64)) : 512;
  assert(chm.byteLength < 900000, id + " canopy budget");
  // Ride uses the same fifth-metre height field as the terrain map.
  // Validate actual pixels too. A blank tile can still be a valid WebP.
  const { data: heights, info } = await sharp(chm, { failOn: "error" })
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert(info.width === n && info.height === n && info.channels === 1, id + " canopy registration");
  let covered = 0,
    min = 255,
    max = 0;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    min = Math.min(min, h);
    max = Math.max(max, h);
    if (h >= 36) covered++;
  }
  assert(min < max && covered > 0, id + " missing canopy data");
  const fraction = (100 * covered) / heights.length;
  forestCover.push(fraction);
  if (args.length) console.log(id, "survey cells with canopy >=1.2 m", fraction.toFixed(1) + "%");
  used.add(footprint);
  totals.canopies++;
  let afterFirst = chm.byteLength;
  let matches: number[][] = [];
  if (clearings.includes(id)) {
    const file = dir + "clearings/" + id + ".json";
    const extra = JSON.parse(readFileSync(file, "utf8"));
    used.add(file);
    assert.equal(extra.id, id);
    assert.deepEqual(extra.frame, t.frame);
    const names = new Set(t.runs.map(([label]) => label.toLowerCase()));
    for (const name of extra.glades) assert(names.has(name), id + " glade " + name);
    for (const rings of extra.polygons) {
      assert(rings.length > 0);
      for (const pts of rings) {
        assert(
          pts.length >= 8 &&
            !(pts.length % 2) &&
            pts.every((q: number) => Number.isInteger(q) && q >= 0 && q <= 65535),
          id,
        );
        assert.deepEqual(pts.slice(-2), pts.slice(0, 2));
      }
    }
    matches = extra.lifts;
    assert.equal(new Set(matches.map((line) => line[0])).size, matches.length);
    totals.polygons += extra.polygons.length;
    totals.glades += extra.glades.length;
    afterFirst += statSync(file).size;
  }
  for (let j = 0; j < extraBounds.rows; j++)
    for (let i = 0; i < extraBounds.cols; i++) {
      const key = extraBounds.x0 + i + "-" + (extraBounds.y0 + j);
      if (!used.has(path("ridge", key))) {
        const part = await decode("ridge", key);
        assert(
          part.size === 768 && part.pixels === 640 && part.cover === "CHMv2+WC21" && part.step === 2,
          key,
        );
        totals.ridges++;
      }
      afterFirst += sizes.get(path("ridge", key))!;
    }
  let buildings: [number, number[], number[], number[]][] = [];
  if (settlements.includes(id)) {
    const file = dir + "village/" + id + ".json";
    const village = JSON.parse(readFileSync(file, "utf8"));
    used.add(file);
    assert.equal(village.id, id);
    assert.deepEqual(village.frame, t.frame);
    assert(village.roads.length <= 104, id + " road count");
    for (const [w, line] of village.roads) {
      assert(
        w >= 4 &&
          w <= 9 &&
          line.length >= 4 &&
          line.length % 2 === 0 &&
          line.every((q: number) => Number.isInteger(q) && q >= 0 && q <= 65535),
        id + " road registration",
      );
    }
    totals.roadPaths += village.roads.length;
    buildings = village.structures;
    assert(
      (buildings.length > 0 || village.sites?.length) && buildings.length <= 180,
      id + " building count",
    );
    if (village.sites?.length) {
      totals.withPlaces++;
      assert(Number.isFinite(Date.parse(village.asOf)), id + " source date");
      assert(village.parking.length <= 32 && village.sites.length <= 50, id + " site budget");
      const keys = new Set<string>();
      for (const site of village.sites) {
        assert(!keys.has(site.key) && /^[nwr]\d+(-\d+)?$/.test(site.key), id + " site identity");
        keys.add(site.key);
        const garage = site.kind === "parking";
        assert(garage || (site.kind === "lodge" && site.name), id + " named building");
        const rings = garage ? village.parking[site.index] : outlines(buildings[site.index]);
        assert(rings.length && contains(site.at, rings), id + " marker must be inside its footprint");
        for (const ring of rings)
          assert(
            ring.length >= 6 &&
              !(ring.length % 2) &&
              ring.every((n: number) => Number.isInteger(n) && n >= 0 && n <= 65535),
            id + " outline registration",
          );
        if (garage) totals.parkingAreas++;
        else totals.mappedBuildings++;
      }
    }
    for (const [height, positions, holes, indices] of buildings) {
      assert(height >= 2 && height <= 94, id + " roof");
      assert(
        positions.length >= 6 &&
          positions.length % 2 === 0 &&
          positions.every((q) => Number.isInteger(q) && q >= 0 && q <= 65535),
        id + " walls",
      );
      const end = positions.length / 2;
      const stops = [0, ...holes, end];
      assert(
        stops.every((n, i) => Number.isInteger(n) && (i === 0 || n - stops[i - 1] >= 3)),
        id + " wall rings",
      );
      assert(
        indices.length >= 3 &&
          indices.length % 3 === 0 &&
          indices.every((n) => Number.isInteger(n) && n >= 0 && n < end),
        id + " roof faces",
      );
    }
    afterFirst += statSync(file).size;
    totals.buildings += buildings.length;
    if (buildings.length) totals.withBuildings++;
  }
  const backdrop = tileBounds(t.frame, t.span, "sky");
  assert(backdrop.side * 512 <= 1024 && backdrop.width === 160000, id + " distant skyline budget");
  for (let y = 0; y < backdrop.rows; y++)
    for (let x = 0; x < backdrop.cols; x++) {
      const fn = dir + "sky/" + (backdrop.x0 + x) + "-" + (backdrop.y0 + y) + ".png";
      if (!used.has(fn)) {
        const picture = sharp(readFileSync(fn), { failOn: "error" });
        const info = await picture.metadata();
        assert(
          info.width === 512 && info.height === 512 && info.format === "png" && info.channels === 1,
          "skyline " + fn,
        );
        const grid = await picture.extractChannel(0).raw().toBuffer();
        assert.equal(grid.length, 512 * 512);
        // The outer grid is numerical elevation at 8 metres per step.
        // A decoded PNG can still contain a false, isolated summit.
        let worst = 0;
        for (let row = 1; row < 511; row++) {
          for (let i = row * 512 + 1; i < (row + 1) * 512 - 1; i++) {
            const residual = 4 * grid[i] - grid[i - 1] - grid[i + 1] - grid[i - 512] - grid[i + 512];
            worst = Math.max(worst, 2 * Math.abs(residual));
          }
        }
        assert(worst < 190, "Isolated skyline sample " + fn + " (" + worst + " m)");
        totals.maxSkylineResidualM = Math.max(totals.maxSkylineResidualM, worst);
        used.add(fn);
        totals.skylineTiles++;
      }
      afterFirst += statSync(fn).size;
    }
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
  // A valid WebP can still be rejected or sampled out of bounds by the
  // browser. Check the live packing formula on minimum and standard GPUs.
  for (const limit of [2048, 4096]) {
    const atlas = forestLayout(shape, limit);
    assert.equal(atlas.local, info.width, id + " canopy decoder size");
    assert(atlas.width <= limit && atlas.height <= limit, id + " packed canopy budget");
    assert.equal(Math.round(atlas.near[0] * atlas.width), info.width, id + " canopy east");
    assert.equal(Math.round(atlas.near[1] * atlas.height), info.height, id + " canopy south");
  }
  if (m.page && id !== "big-snow-american-dream-nj") {
    assert(shape.basin, id + " missing survey flag");
    const tile = await decode("basin", id);
    const bytes = sizes.get(path("basin", id))!;
    totals.maxBasinBytes = Math.max(totals.maxBasinBytes, bytes);
    assert(bytes < 560000 && tile.cover === "CHMv2+WC21" && tile.source, id + " basin budget and credit");
    const patch = placePatch(tile, shape);
    assert(
      patch.x === 0 && patch.y === 0 && patch.span >= t.span * 1.849 && patch.span <= 28000,
      id + " rear coverage",
    );
    const ridgeStep = extraBounds.width / Math.ceil(extraBounds.side * 768);
    assert(patch.span / patch.size < ridgeStep, id + " middle survey coarser than the surrounding ridges");
    addPatch(shape, { ...patch, basin: true });
    // A circle just beyond all four corners of the piste square must
    // still be completely inside the new survey, including the back.
    const basinHeight = sampler(patch, tile.bytes);
    for (let degrees = 0; degrees < 360; degrees += 5) {
      const a = (degrees * Math.PI) / 180;
      const x = 0.72 * t.span * Math.cos(a);
      const y = 0.72 * t.span * Math.sin(a);
      const h = shape.height(x, y);
      assert(Number.isFinite(h) && h === basinHeight(x, y), id + " basin bearing " + degrees);
      totals.basinBearings++;
    }
    totals.basins++;
    afterFirst += bytes;
    const poster = path("feed", id);
    const shot = sharp(poster, { failOn: "error" });
    const info = await shot.metadata();
    assert(
      info.format === "webp" && info.width === 1280 && info.height === 640 && statSync(poster).size < 132000,
      id + " poster budget",
    );
    const { channels } = await shot.resize(160).stats();
    assert(channels[0].stdev > 8 && channels[2].max > 70, id + " blank Alpine image");
    used.add(poster);
    totals.alpinePosters++;
  }
  upgrades.push(afterFirst);
  assert(shape.extent > 0 && shape.center.every(Number.isFinite), id);
  const locator = overview(shape, shape.center);
  for (const [x, y] of shape.network) {
    const [u, v] = locator.fraction(x, y);
    const [a, b] = locator.point(u, v);
    assert(
      u >= 0 && v >= 0 && u <= 1 && v <= 1 && Math.hypot(x - a, y - b) < 1e-5,
      id + " overview registration",
    );
  }
  if (clearings.includes(id)) {
    // An upper bound, including runs the canopy mask will exclude.
    const patches = swaths(shape.runs.map((row: [string, string, number[]]) => drawnPath(row[2])));
    assert(patches.data.byteLength <= 3_000_000 && patches.data.every(Number.isFinite), id + " snow detail");
    for (const patch of patches.parts) assert(patch.count > 0 && patch.count <= 96, id + " batch size");
  }
  for (const [i, key] of (["summit", "mid", "base"] as const).entries()) {
    const band = shape.stations[i];
    assert.equal(band.name, key);
    assert.equal(band.m, m[key][2]);
    const coord = origin(t, ...(m[key].slice(0, 2) as [number, number]));
    assert(
      coord.every((v, j) => Math.abs(v - t.at[i][j] / 65535) < 0.00002),
      id + " forecast sample " + key,
    );
    const pin = t.skiPins ? t.skiPins[i].map((v) => v / 65535) : coord;
    assert(
      Math.abs(band.at[0] / t.span + 0.5 - pin[0]) < 0.00002 &&
        Math.abs(0.5 - band.at[1] / t.span - pin[1]) < 0.00002,
      id + " display pin " + key,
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
  if (buildings.length) {
    const mesh = structures(shape, buildings);
    assert(
      mesh.length % 24 === 0 && mesh.byteLength < 2_000_000 && mesh.every(Number.isFinite),
      id + " structure mesh",
    );
  }
  const aerial = [];
  for (const info of matches) {
    const route = ropeway(shape, info);
    assert(route, id + " invalid aerial cable " + info[0]);
    for (const leg of route.legs) {
      assert(leg.d > 0 && leg.d <= 128.01 && leg.a.s < leg.b.s, id);
      for (let step = 0; step <= 24; step++) {
        for (const side of [-1, 0, 1]) {
          const [x, y, z] = leg.at(step / 24, side * leg.gap);
          assert(z > shape.height(x, y) + (route.cabin ? 3.25 : 2.8), id + " cable clearance");
        }
      }
    }
    aerial.push(route);
    totals.cables++;
  }
  const trip = flyover(shape, aerial);
  assert(trip.seconds >= 24 && trip.seconds <= 67, id + " flyover duration");
  if (trip.lift !== undefined) totals.overLifts++;
  for (let i = 0; i <= 48; i++) {
    const cam = trip.at(i / 48);
    const eye = camera(keepClear(cam, shape), 390, 624).eye;
    assert(eye.every(Number.isFinite) && eye[2] > shape.height(eye[0], eye[1]), id + " flyover above ground");
    assert(
      Math.max(Math.abs(eye[0]), Math.abs(eye[1])) < shape.range.span * 0.48,
      id + " flyover outside atlas",
    );
  }
  totals.flyovers++;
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
    assert(
      cam.distance <= max && cam.distance > min && min < Math.min(270, t.span * 0.059),
      id + " close range",
    );
    const view = camera(keepClear(cam, shape), w, h);
    // Check every resort's default approach and a full turn near the
    // skyline, before the optional decoder culling can reduce the budget.
    const summit = defaults(shape, w, h, "summit");
    const compact = w < 820;
    for (const pose of [cam, ...[0, 90, 180, 270].map((angle) => ({ ...summit, yaw: summit.yaw + angle }))]) {
      const frame = camera(keepClear(pose, shape), w, h);
      const plan = select(frame, pose.distance, tiles.width, backdrop.width, compact);
      assert(
        plan.count > 0 && plan.reach === reach(frame, compact) && plan.lastStep === 256,
        id + " skyline coverage",
      );
      totals.peakPatchCount = Math.max(totals.peakPatchCount, plan.count);
      totals.surfaceViews++;
    }
    for (const pos of shape.network) assert(view.project(pos).every(Number.isFinite), id);
    const moved = gestureCamera(
      cam,
      shape,
      w,
      h,
      { x: w * 0.58, y: h * 0.52 },
      { x: w * 0.36, y: h * 0.66 },
      cam.yaw - 31,
      cam.distance / 2,
      0,
    );
    const eye = camera(keepClear(moved, shape), w, h).eye;
    assert(
      eye.every(Number.isFinite) && eye[2] > shape.height(eye[0], eye[1]),
      id + " terrain clearance after navigation",
    );
  }
  for (const [, , line] of shape.runs) {
    const drawn = drawnPath(line);
    assert(drawn.every(Number.isFinite) && drawn[0] === line[0] && drawn.at(-1) === line.at(-1), id);
  }
  for (const run of shape.tracks.values()) {
    const items = sections(run, shape);
    assert(items.length > 0, id + " " + run.label);
    for (const part of items) {
      assert(
        part.distance != null && part.distance > 0 && Number.isFinite(part.drop) && part.drop >= -0.01,
        id + " profile",
      );
      const trace = traceRun(part, shape);
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        const d = u * part.distance;
        const c = trace.at(d),
          measured = part.at(d);
        assert(
          c.every(Number.isFinite) &&
            Math.hypot(c[0] - measured[0], c[1] - measured[1]) <= (u === 0 || u === 1 ? 1e-5 : 2.07),
          id + " trace registration " + run.label,
        );
        const flight = flightCamera(part, u, shape, null, 0);
        const v = camera(keepClear(flight, shape), 390, 450);
        assert(v.eye.every(Number.isFinite) && v.eye[2] > shape.height(v.eye[0], v.eye[1]), id + " flight");
      }
      totals.flights++;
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
  const boughs = dir + "boughs.webp";
  const map = sharp(readFileSync(boughs), { failOn: "error" }),
    meta = await map.metadata();
  assert(meta.width === 1152 && meta.height === 768 && meta.hasAlpha);
  await map.raw().toBuffer();
  used.add(boughs);
  upgrades.sort((a, b) => a - b);
  console.log(
    "Optional vegetation + ridge + resort bytes (median, p95, max)",
    [0.5, 0.95, 1].map((q) => upgrades[Math.ceil(q * upgrades.length) - 1]),
    "and once per browser",
    statSync(boughs).size,
  );
  sizes.sort((x, y) => x - y);
  console.log(
    totals,
    sources,
    "local + horizon bytes (median, p95, max)",
    [0.5, 0.95, 1].map((q) => sizes[Math.max(0, Math.ceil(q * sizes.length) - 1)]),
  );
  assert.equal(failures.length, 0, failures.length + " incomplete mountains");
  assert.equal(forestCover.length, selections.length);
  forestCover.sort((a, b) => a - b);
  console.log(
    "Canopy coverage, % of survey cells >=1.2 m (min / median / max)",
    [forestCover[0], forestCover[Math.floor(forestCover.length / 2)], forestCover.at(-1)].map((v) =>
      v?.toFixed(1),
    ),
  );
  if (!args.length) {
    for (const f of [
      "local",
      "range",
      "close",
      "optical",
      "pistes",
      "ridge",
      "canopy",
      "clearings",
      "village",
      "basin",
      "feed",
      "sky",
    ])
      for (const k of readdirSync(dir + f))
        assert(used.has(dir + f + "/" + k), "Unreferenced asset " + f + "/" + k);
    console.log("Verified", used.size, "assets");
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
