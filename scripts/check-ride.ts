/**
 * Offline check of the same terrain assets used by the game.
 * Refresh --stations then --catalog when replacing trail data.
 * Only compact course IDs + lengths are needed by the private server.
 */
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parseMountains } from "../lib/mountains";
import { mountainPlaces } from "../components/feed/model";
import { mountain, unpack as field } from "../components/field/assets";
import { unpack, tileBounds } from "../components/field/alpine/decode";
import { model } from "../components/field/alpine/load";
import supplemental from "../components/field/alpine/pistes.json";
import { Mountain } from "../components/field/alpine/ride/mountain";
import { overhead } from "../components/field/alpine/ride/flight";
import { linesAt, type Start, type Survey } from "../components/field/alpine/ride/course";
import { Downhill } from "../components/field/alpine/ride/physics";
import { chase } from "../components/field/alpine/ride/camera";
import { rideStart } from "../components/field/alpine/ride/descent";
import { UNLOAD_SECONDS } from "../components/field/alpine/ride/unload";
import { minimumRideMs, RIDE_MAX_MPS } from "../lib/crew/rider";
import { skiStations } from "./ride-stations";

const dir = "public/atlas/";
const catalog = mountainPlaces(
  parseMountains(JSON.parse(readFileSync("public/data/mountains.json", "utf8"))),
  true,
);
const generate = process.argv.includes("--catalog");
const quickly = process.argv.includes("--quick");
const testTurns = process.argv.includes("--steering");
const only = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const path = "lib/crew/ride-trails.json";
const stationPath = "components/field/alpine/resort-stations.json";
const stationIndex: Record<string, number[]> = {};
const rebuildStations = process.argv.includes("--stations");
// Mirror the fully clear part of the shader mask in woodland.ts. The
// clearing stays fixed in the survey as a skier and camera go through it.
function room(strip: Float32Array, { x, y }: { x: number; y: number }) {
  let margin = strip[2] - Math.hypot(x - strip[0], y - strip[1]);
  for (let j = 4; j < strip.length; j += 4) {
    const a = x - strip[j],
      b = y - strip[j + 1],
      dx = strip[j + 2],
      dy = strip[j + 3];
    const t = Math.min(1, Math.max(0, (a * dx + b * dy) / Math.max(0.001, dx * dx + dy * dy)));
    margin = Math.max(margin, strip[3] - Math.hypot(a - dx * t, b - dy * t));
  }
  return margin;
}

// The scenic lift models stream after the launch menu. Keep a tiny, synchronous
// index of the verified terminal pairs, without fetching every valley polygon.
const liftIndex = "components/field/alpine/ride/airlifts.json";
function checkLifts() {
  const index: Record<string, string> = {};
  const root = dir + "alpine/clearings/";
  for (const file of readdirSync(root)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const { id, lifts } = JSON.parse(readFileSync(root + file, "utf8"));
    if (!lifts?.length) continue;
    const kinds: string[] = [];
    for (const [i, kind] of lifts) {
      assert(["chair_lift", "gondola", "cable_car"].includes(kind));
      kinds[i] = kind === "chair_lift" ? "C" : kind === "gondola" ? "G" : "T";
    }
    index[id] = Array.from(kinds, (k) => k ?? "-").join("");
  }
  if (generate) writeFileSync(liftIndex, JSON.stringify(index, null, 2) + "\n");
  else assert.deepEqual(JSON.parse(readFileSync(liftIndex, "utf8")), index, "Refresh the lift index");
}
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
  const s = model(t, p, [], tile, region) as Survey;
  const { lines, top } = linesAt(s);
  const terrain = new Mountain(s, lines);
  if (p.mountain?.kind === "ski") {
    const hint = head.at[2].map((v, i) => (v / 65535 - 0.5) * t.span * (i ? -1 : 1));
    const pins = skiStations(s, lines, terrain.descents.lifts, hint);
    if (pins) {
      const [x, y, scale] = t.frame;
      // Absolute Mercator billionths also locate these points on the secondary field.
      stationIndex[id] = pins.flatMap(([u, v]) => [
        Math.round((x + (u * scale) / t.span) * 1e9),
        Math.round((y - (v * scale) / t.span) * 1e9),
      ]);
      if (!rebuildStations) {
        const [high, mid, low] = pins;
        if (high[2] - low[2] > 4) {
          assert(Math.abs(mid[2] - (high[2] + low[2]) / 2) < 1, id + " mid elevation");
          assert(high[2] > mid[2] && mid[2] > low[2], id + " elevation order");
        }
        for (const [i, point] of pins.entries()) {
          const [a, b] = s.stations[i].at;
          assert(Math.hypot(point[0] - a, point[1] - b) < 0.04, id + " station " + i);
        }
      }
    }
  }
  return { s, lines, top, terrain };
};
async function main() {
  if (rebuildStations) {
    assert(!only.length, "Regenerate stations for the whole atlas");
    for (const p of catalog) if (p.mountain?.kind === "ski") await survey(p);
    const rows = Object.keys(stationIndex)
      .sort()
      .map((id) => '  "' + id + '": ' + JSON.stringify(stationIndex[id]));
    writeFileSync(stationPath, "{\n" + rows.join(",\n") + "\n}\n");
    console.log(rows.length, "ski-area station sets");
    return;
  }
  if (!only.length) checkLifts();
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
    linked: 0,
    chairlifts: 0,
    liftStarts: 0,
    unloads: 0,
    steeredLiftFinishes: 0,
    buttonTurns: 0,
    liftSites: 0,
    assisted: 0,
    baseFinishes: 0,
    fullTuckAtLimit: 0,
    practice: 0,
  };
  const problems: string[] = [];
  for (const p of catalog) {
    const id = p.id;
    if (only.length && !only.includes(id)) continue;
    const { s, lines, top, terrain } = await survey(p);
    assert.ok(lines.length && lines.includes(top), id);
    const { lifts } = terrain.descents;
    const summit = s.stations[0].at;
    const launch = rideStart(summit, lifts, lines, top, "1");
    const terminal = lifts.find(({ start }) => Math.hypot(start[0] - summit[0], start[1] - summit[1]) < 1);
    assert.equal(launch, terminal ?? lifts[0] ?? top, id + " summit launch");
    if (id === "bretton-woods-ski-area-nh") {
      assert.equal(launch.label, "Rosebrook Summit Express Quad");
      assert.equal(terminal, launch);
      const base = lifts.find((l) => l.label === "Skyway Gondola")!.bottom;
      const [x, y] = s.stations[2].at;
      assert(Math.hypot(x - base[0], y - base[1]) < 1, "Bretton Woods valley station");
    }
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
    check.liftSites += +!!terrain.descents.lifts.length;
    const verified = new Set<string>();
    const checkDescent = (start: Start) => {
      const lift = "kind" in start;
      const label = id + " " + start.label;
      const route = terrain.descents.course(start);
      const { line, descent } = route;
      assert(!verified.has(start.key) && line.key === start.key, label + " start identity");
      verified.add(start.key);
      if (!lift) assert.deepEqual(line.start, start.start, label + " launch point");
      assert(line.length > 0 && Number.isFinite(line.length) && line.drop >= -1e-5, label + " descent");
      if (lift) {
        check.liftStarts++;
        check.chairlifts += +(start.kind === "Chairlift");
        const distance = (p: number[]) => Math.hypot(line.start[0] - p[0], line.start[1] - p[1]);
        assert(
          distance(start.start) <= 30.01 &&
            terrain.descents.lifts.every((l) => distance(l.start) > 5 && distance(l.bottom) > 5),
          label + " unload clearance",
        );
        assert(
          start.start[2] >= start.bottom[2] && descent && start.key.length === 8,
          label + " top terminal",
        );
        const rider = new Downhill(route, terrain);
        const strip = rider.landing();
        for (let j = 0; j <= 48; j++)
          assert(room(strip, route.sample(j / 2)) > 2, label + " tree clearance at handoff");
        const camera = chase(s);
        const frame = () => camera(rider, 382, 580, UNLOAD_SECONDS / 110, 0, 0);
        let last = frame();
        assert(last.departure?.station.index === start.index && last.departure.progress === 0, label);
        assert(Math.hypot(last.p.x - start.start[0], last.p.y - start.start[1]) < 4, label + " arrival");
        rider.start();
        for (let i = 0; i < 112 && rider.phase === "start"; i++) {
          rider.update(UNLOAD_SECONDS / 110);
          const view = frame();
          const { x, y, z } = view.p;
          const [u, v, h] = view.view.eye;
          assert(h > s.height(u, v) && z >= s.height(x, y) - 0.01, label + " unload terrain");
          assert(room(strip, view.p) > 2.5, label + " tree clearance on ramp");
          assert(Math.cos(view.riderAngle - last.riderAngle) > 0.94, label + " smooth turn");
          assert(Math.hypot(x - last.p.x, y - last.p.y, z - last.p.z) < 0.65, label + " continuous unload");
          last = view;
        }
        assert(rider.phase === "riding" && !rider.unloading && rider.seconds === 0 && rider.s === 0, label);
        check.unloads++;
      }
      if (descent) {
        assert.equal(descent.start, start);
        const tracks = new Set();
        for (const [i, leg] of descent.legs.entries()) {
          const end = descent.legs[i + 1]?.at ?? line.length;
          assert(leg.at < end && end <= line.length, label + " leg distance");
          if (leg.line) {
            assert(!tracks.has(leg.line), label + " cycle");
            tracks.add(leg.line);
          } else {
            let low = Infinity;
            for (let d = leg.at; d < end; d += 4) {
              const z = route.sample(d).z;
              assert(z <= low + 6, label + " uphill link");
              low = Math.min(low, z);
            }
          }
        }
        check.linked += +(tracks.size > 1);
        check.assisted += +descent.simulated;
        for (const f of [0, 0.25, 0.5, 0.75, 1]) {
          const shot = overhead(route, s, f * line.length, 951, 585);
          assert(
            shot.eye.every(Number.isFinite) && shot.eye[2] > s.height(shot.eye[0], shot.eye[1]),
            label + " descent camera",
          );
          check.flyoverPositions++;
        }
        for (const pt of route.points) {
          assert(
            Number.isFinite(pt.z) && Math.max(Math.abs(pt.x), Math.abs(pt.y)) < terrain.limit,
            label + " route bounds",
          );
        }
      }
      if (quickly) return;
      const free = new Downhill(route, terrain);
      free.sport = check.explore % 2 ? "ski" : "board";
      free.start(true);
      free.input.tuck = true;
      while (free.phase === "riding" && free.seconds < 15 + line.length / 2) free.update(0.1);
      assert(free.phase === "finish" && free.s === line.length, label + " neutral finish");
      assert(Number.isFinite(free.position.z) && free.course === route, label + " continuous path");
      assert.equal(free.eligible, !descent, label + " score boundary");
      if (lift) {
        assert(descent && free.reachedBase && !free.split && !free.eligible, label + " unranked base finish");
        // A neutral run follows the centreline exactly. Exercise free steering
        // before a junction too, including overlapping ends at chair stations.
        const at = (descent.legs[1]?.at ?? line.length * 0.25) - 16;
        for (const direction of [0.15, -0.15]) {
          const run = new Downhill(route, terrain);
          run.sport = direction > 0 ? "ski" : "board";
          run.start(true);
          run.input.tuck = true;
          let until: number | undefined;
          while (run.phase === "riding" && run.seconds < 40 + line.length / 3) {
            if (until === undefined && run.s >= at) until = run.seconds + 0.28;
            run.input.steer = until !== undefined && run.seconds < until ? direction : 0;
            run.update(1 / 16);
          }
          assert(run.reachedBase && !run.split && !run.eligible, label + " steered " + run.sport);
          check.steeredLiftFinishes++;
        }
      } else if (descent)
        assert(
          free.split?.line === start && free.split.timeMs >= minimumRideMs(start.length),
          label + " split",
        );
      // A held button applies full lock, unlike a small drag. Check a brief
      // press just ahead of the first junction in both directions, even at
      // a low frame rate. Most short connectors end before this manoeuvre.
      if (testTurns && p.mountain?.kind === "ski" && line.length >= 60) {
        const at = Math.max(6, (descent?.legs[1]?.at ?? line.length * 0.25) - 29);
        for (const sport of ["ski", "board"] as const) {
          for (const side of [-1, 1]) {
            const run = new Downhill(route, terrain);
            run.sport = sport;
            run.start(true);
            run.input.tuck = true;
            let until: number | undefined;
            while (run.phase === "riding" && run.seconds < 45 + line.length / 2) {
              if (until === undefined && run.s >= at) until = run.seconds + 0.2;
              run.input.steer = until !== undefined && run.seconds < until ? side : 0;
              run.update(1 / 16);
              if (run.glide!.gap > 115) break;
            }
            const test = label + " button " + sport + " " + side;
            assert(run.phase === "finish" && run.s === run.course.line.length, test + " lost route");
            assert(run.position.z <= line.end[2] + Math.max(25, line.drop * 0.2), test + " premature finish");
            if (lift) assert(run.reachedBase && !run.split && !run.eligible, test + " lift finish");
            check.buttonTurns++;
          }
        }
      }
      assert(
        free.maxSpeed <= RIDE_MAX_MPS && Math.round(free.seconds * 1000) >= minimumRideMs(line.length),
        label + " speed ceiling",
      );
      if (free.reachedBase) check.baseFinishes++;
      if (free.maxSpeed === RIDE_MAX_MPS) {
        check.fullTuckAtLimit++;
        if (only.length) console.log("65 mph", label, start.key, Math.round(free.seconds * 1000));
      }
      check.explore++;
    };
    for (const lift of terrain.descents.lifts) checkDescent(lift);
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
      checkDescent(line);
      if (quickly) continue;
      // Exercise the original score boundary even on a link too short for
      // gates. The full Explore route is tested independently above.
      const run = new Downhill(c, c.gates.length ? terrain : undefined);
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
  assert.deepEqual(
    JSON.parse(readFileSync(stationPath, "utf8")),
    stationIndex,
    "Run check-ride.ts --stations",
  );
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
