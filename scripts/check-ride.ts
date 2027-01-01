/**
 * Offline check of the same terrain assets used by the game.
 * Run tsx scripts/check-ride.ts, passing --catalog when replacing trail data.
 * Only compact course IDs + lengths are needed by the private server.
 */
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { parseMountains } from "../lib/mountains";
import { mountainPlaces } from "../components/feed/model";
import { mountain, unpack as field } from "../components/field/assets";
import { unpack, tileBounds } from "../components/field/alpine/decode";
import { model } from "../components/field/alpine/load";
import supplemental from "../components/field/alpine/pistes.json";
import { Mountain } from "../components/field/alpine/ride/mountain";
import { overhead } from "../components/field/alpine/ride/flight";
import { linesAt, type Survey } from "../components/field/alpine/ride/course";
import { Downhill } from "../components/field/alpine/ride/physics";
import { minimumRideMs, RIDE_MAX_MPS } from "../lib/crew/rider";

const dir = "public/atlas/";
const catalog = mountainPlaces(
  parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8"))),
  true,
);
const generate = process.argv.includes("--catalog");
const quickly = process.argv.includes("--quick");
const only = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const path = "lib/crew/ride-trails.json";
const survey = async (p: (typeof catalog)[number]) => {
  const id = p.id;
  const blob = dir + (supplemental.includes(id) ? "alpine/pistes/" : "field/") + id + ".bin";
  const { head, values } = field(Uint8Array.from(gunzipSync(readFileSync(blob))).buffer, 0.5);
  const trails = head.trails ? JSON.parse(readFileSync(dir + "trails/" + id + ".json", "utf8")) : undefined;
  const t = mountain(head, values, trails);
  const tile = await unpack(
    Uint8Array.from(readFileSync(dir + "alpine/local/" + id + ".bin")).buffer,
    id,
    false,
  );
  // The game uses local run data. No remote tiles or new map credentials.
  const region = {
    bytes: tile.bytes,
    size: tile.size,
    images: [],
    lo: tile.lo,
    hi: tile.hi,
    span: tileBounds(t.frame, t.span).width,
  };
  return model(t, p, [], tile, region) as Survey;
};
async function main() {
  const output: Record<string, Record<string, number>> = {};
  const check = {
    sites: 0,
    resorts: 0,
    mapped: 0,
    resortsMapped: 0,
    courses: 0,
    longest: 0,
    shortest: Infinity,
    gates: 0,
    forks: 0,
    maxLines: 0,
    short: 0,
    completed: 0,
    flyoverPositions: 0,
    explore: 0,
    fullTuckAtLimit: 0,
    practice: 0,
  };
  const problems: string[] = [];
  for (const p of catalog) {
    const id = p.id;
    if (only.length && !only.includes(id)) continue;
    const s = await survey(p);
    const { lines, top } = linesAt(s);
    assert.ok(lines.length && lines.includes(top), id);
    const terrain = new Mountain(s, lines);
    check.sites++;
    check.practice += +top.practice;
    check.courses += lines.length;
    check.maxLines = Math.max(lines.length, check.maxLines);
    if (p.mountain?.kind === "ski") check.resorts++;
    if (!top.practice) {
      check.mapped++;
      if (p.mountain?.kind === "ski") check.resortsMapped++;
    }
    const available: Record<string, number> = {};
    for (const line of lines) {
      const label = id + " " + line.label;
      assert.ok(!Object.hasOwn(available, line.key), label);
      const c = terrain.course(line);
      for (const at of [0, 0.25, 0.5, 0.75, 1]) {
        const sample = c.sample(line.length * at);
        const view = overhead(c, s, line.length * at, 390, 844);
        assert(
          view.eye.every(Number.isFinite) && view.eye[2] > s.height(view.eye[0], view.eye[1]),
          label + " flight",
        );
        assert(Math.max(Math.abs(sample.x), Math.abs(sample.y)) < terrain.limit, label + " extent");
        // The full trail network must be reachable from a local search,
        // including long, sparse practice lines on unmapped peaks.
        assert(terrain.nearest(sample, line), label + " spatial index");
        check.flyoverPositions++;
      }
      assert.ok(line.length > 0 && line.drop >= -0.0001 && Number.isFinite(c.steepest), label);
      available[line.key] = Math.max(1, Math.floor(line.length));
      for (const sample of [...c.points, ...c.gates.map((g) => g.point)]) {
        assert(Object.values(sample).every(Number.isFinite), label);
        assert(Math.abs(Math.hypot(sample.dx, sample.dy) - 1) < 1e-5, label);
      }
      check.longest = Math.max(line.length, check.longest);
      check.shortest = Math.min(line.length, check.shortest);
      if (line.length < 14) check.short++;
      check.forks += c.forks.length;
      check.gates += c.gates.length;
      if (only.length && process.argv.includes("--junctions") && c.forks.length) {
        const first = c.forks[0];
        console.log(line.key, line.label, Math.round(first.at), first.line.label, first.line.key);
      }
      if (quickly) continue;
      const run = new Downhill(c, terrain);
      run.mode = c.gates.length ? "gates" : "explore";
      run.sport = check.completed % 2 ? "ski" : "board";
      run.start(true);
      run.input.tuck = true;
      const max = 15 + line.length / 2;
      while (run.phase === "riding" && run.seconds < max) run.update(0.1);
      if (
        run.phase !== "finish" ||
        run.s !== line.length ||
        run.gate !== c.gates.length ||
        !run.eligible ||
        run.maxSpeed > RIDE_MAX_MPS ||
        Math.round(run.seconds * 1000) < minimumRideMs(available[line.key]) ||
        run.total > 316 * run.hits
      )
        problems.push(label);
      else check.completed++;
      const free = new Downhill(c, terrain);
      free.sport = run.sport;
      free.start(true);
      free.input.tuck = true;
      while (free.phase === "riding" && free.seconds < max) free.update(0.1);
      assert(free.phase === "finish" && free.s === line.length && free.eligible, label + " neutral finish");
      assert(Number.isFinite(free.position.z) && free.course === c, label + " neutral path");
      assert(
        free.maxSpeed <= RIDE_MAX_MPS &&
          Math.round(free.seconds * 1000) >= minimumRideMs(available[line.key]),
        label + " speed ceiling",
      );
      if (free.maxSpeed === RIDE_MAX_MPS) {
        check.fullTuckAtLimit++;
        if (only.length) console.log("65 mph", label, line.key, Math.round(free.seconds * 1000));
      }
      check.explore++;
    }
    output[id] = available;
    if (only.length)
      console.log(
        id,
        top.label,
        top.key,
        Math.round(top.length),
        lines.length,
        "shortest",
        lines.slice().sort((a, b) => a.length - b.length)[0].label,
      );
  }
  console.log(check);
  assert.equal(check.sites, only.length || catalog.length);
  assert.equal(problems.length, 0, problems.slice(0, 8).join(", "));
  if (only.length) return;
  const entries = Object.keys(output)
    .sort()
    .map((k) => "  " + JSON.stringify(k) + ": " + JSON.stringify(output[k]));
  if (generate) writeFileSync(path, "{\n" + entries.join(",\n") + "\n}\n");
  else
    assert.deepEqual(
      JSON.parse(readFileSync(path, "utf8")),
      output,
      "Refresh the Ride catalog for these atlas assets",
    );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
