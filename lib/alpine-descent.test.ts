import { describe, expect, it } from "vitest";
import { liftAt, mapFrame } from "@/components/field/alpine/ride/atlas";
import { linesAt, type Survey } from "@/components/field/alpine/ride/course";
import { Descents, liftTops, rideStart, sectionAt } from "@/components/field/alpine/ride/descent";
import { Mountain } from "@/components/field/alpine/ride/mountain";
import { Downhill } from "@/components/field/alpine/ride/physics";
import { prepareUnload, UNLOAD_SECONDS } from "@/components/field/alpine/ride/unload";
import { skiStations } from "@/scripts/ride-stations";
import { blocksExit } from "@/components/field/alpine/village.mjs";
import { ridePath, isRideLaunch, setupForRide, resumeTrail } from "@/lib/rideLink";
import { blocksRider } from "@/components/field/alpine/ropeway.mjs";

function resort(
  paths: [string, number[]][] = [
    ["Upper", [0, 0, 0, 220]],
    ["Middle", [0, 220, 0, 460]],
    ["Lower", [0, 460, 0, 780]],
  ],
  height: Survey["height"] = (_, y) => 1500 - 0.4 * y,
) {
  const model: Survey = {
    id: "test-mountain",
    name: "Test",
    height,
    stations: [{ at: [0, 0, 1500] }],
    detail: { span: 4000, size: 512 },
    tracks: new Map(paths.map(([label, path]) => [label, { label, grade: "easy", lines: [path] }])),
    lifts: [
      ["Peak Quad", [0, 780, 0, -12]],
      ["Mid Double", [4, 450, 4, 780]],
      ["Carpet", [40, 0, 40, 60]],
    ],
    runs: [],
  };
  const { lines, top } = linesAt(model);
  const terrain = new Mountain(model, lines);
  const lifts = liftTops(model, "CC-");
  const plan = new Descents(terrain, lifts);
  return { terrain, model, lines, top, plan, lifts };
}
function advance(run: Downhill, metres = Infinity) {
  while (run.phase === "riding" && run.seconds < 180 && run.s < metres) run.update(1 / 30);
}

describe("Lift starts and continuous Explore", () => {
  it("anchors a multi-stage hill to its summit chair, real mid piste and separate valley lift", () => {
    const { model, lines } = resort([
      ["Upper", [0, 0, 80, 350, 80, 420, 0, 460]],
      ["Lower", [0, 460, 0, 780]],
    ]);
    model.lifts = [
      ["Upper Quad", [0, 460, 0, 0]],
      ["Valley Express", [0, 460, 0, 780]],
    ];
    const lifts = liftTops(model, "CC");
    const pins = skiStations(model, lines, lifts, [0, 780])!;
    expect(pins[0]).toEqual(lifts[0].start);
    expect(pins[2]).toEqual(lifts[1].bottom);
    expect(pins[1][0]).toBeCloseTo(80, 0);
    expect(pins[1][1]).toBeCloseTo(390, 0);
    expect(pins[1][2]).toBeCloseTo((pins[0][2] + pins[2][2]) / 2, 0);
    model.lifts = [];
    expect(skiStations(model, [], [], [0, 780])).toBeUndefined();
  });

  it("starts at the summit lift unless the rider picked a particular trail or another lift", () => {
    const { model, lines, top, lifts } = resort();
    const summit = model.stations[0].at;
    const requested = lines.find((l) => l.name === "Lower")!;
    expect(rideStart(summit, lifts, lines, top, "1", requested.name)).toBe(lifts[0]);
    expect(rideStart(summit, lifts, lines, top, lifts[1].key)).toBe(lifts[1]);
    expect(rideStart(summit, lifts, lines, top, requested.key)).toBe(requested);
    expect(rideStart(summit, lifts, lines, top, undefined, requested.name, requested.part)).toBe(requested);
    expect(rideStart(summit, [], lines, top, "1")).toBe(top);
    expect(rideStart(lifts[1].start, lifts, lines, top, "1")).toBe(lifts[1]);
  });

  it.each(["ski", "board"] as const)("unloads the %s without teleporting or starting the clock", (sport) => {
    const { model, plan, terrain, lifts } = resort();
    const course = plan.course(lifts[0]);
    const run = new Downhill(course, terrain);
    run.sport = sport;
    const seated = run.departure!;
    expect(seated.seated).toBe(1);
    expect(seated.liftBar).toBe(0);
    expect(seated.p.dy).toBeCloseTo(-1);
    expect(seated.station.index).toBe(lifts[0].index);
    run.start();
    for (let i = 0; i < 9; i++) run.update(0.1);
    expect(run.departure!.liftBar).toBe(1);
    run.pause();
    const stopped = run.departure;
    run.recover();
    run.update(0.1);
    expect(run.departure).toEqual(stopped);
    run.resume();
    for (let i = 0; i < 40 && run.phase === "start"; i++) run.update(0.1);
    expect(run.phase).toBe("riding");
    expect(run.departure).toBeUndefined();
    expect(run.seconds).toBe(0);
    expect(run.s).toBe(0);
    expect(run.eligible).toBe(false);
    const end = prepareUnload(model, course)!.at(UNLOAD_SECONDS).p;
    expect(run.position.x).toBeCloseTo(end.x);
    expect(run.position.y).toBeCloseTo(end.y);
    advance(run);
    expect(run.reachedBase).toBe(true);
    expect(run.split).toBeUndefined();
  });

  it("handles reverse-mapped cables and cabins, while drop-ins and reduced motion skip the chair", () => {
    const { model, terrain, lifts, plan } = resort();
    const route = plan.course(lifts[1]);
    expect(prepareUnload(model, route)!.at(0).p.dy).toBeCloseTo(-1);
    const gondola = liftTops(model, "G")[0];
    const cabin = new Descents(terrain, [gondola]).course(gondola);
    const arrival = prepareUnload(model, cabin)!.at(0);
    expect(arrival.station.cabin).toBe(true);
    expect(arrival.seated).toBe(0);
    const reduced = new Downhill(route, terrain);
    reduced.start(true);
    expect(reduced.phase).toBe("riding");
    expect(reduced.departure).toBeUndefined();
    const drop = new Downhill(route, terrain);
    drop.dropIn = true;
    drop.s = 50;
    drop.start();
    expect(drop.departure).toBeUndefined();
    expect(drop.position.y).toBeCloseTo(route.sample(50).y);
  });

  it("clips the obstructing terminal but keeps neighbouring lodges", () => {
    const terminal = { x0: -2, x1: 2, y0: 3, y1: 7 };
    expect(blocksExit(terminal, 0, 0, 0, 10, 1)).toBe(true);
    expect(blocksExit(terminal, 0, 0, 0, 0, 8.6)).toBe(true);
    expect(blocksExit(terminal, 6, 7, 8, 2, 2)).toBe(false);
  });

  it("uses actual upper terminals, ignores unverified surface lifts, and keeps the public link stable", () => {
    const { model, lifts } = resort();
    expect(lifts.map((l) => l.label)).toEqual(["Peak Quad", "Mid Double"]);
    expect(lifts[0].start).toEqual([0, -12, 1504.8]);
    expect(lifts[1].start).toEqual([4, 450, 1320]);
    expect(lifts[0].key).toMatch(/^l[a-z0-9]{7}$/);
    expect(isRideLaunch(new URLSearchParams(ridePath(model.id, lifts[0].key).slice(2)))).toBe(true);
    const setup = new URL(setupForRide(model.id, lifts[0].key), "https://example.test");
    expect(resumeTrail(setup.searchParams)).toBe(ridePath(model.id, lifts[0].key));
    model.lifts[0][1] = [0, -12, 0, 780];
    expect(liftTops(model, "C")[0].key).toBe(lifts[0].key);
    expect(liftTops(model)).toEqual([]);
    model.lifts[0][1] = [0, 10, NaN, 80];
    expect(liftTops(model, "C")).toEqual([]);
  });

  it("fits the top in a narrow map and cycles closely spaced lift targets", () => {
    const { lifts, lines } = resort();
    const frame = mapFrame(
      lines,
      310,
      180,
      lifts.map((l) => l.start),
    );
    const [x, y] = lifts[0].start;
    expect(frame.py(y)).toBeGreaterThan(0);
    const near = { ...lifts[1], start: [x + 2, y + 2, lifts[0].start[2]] as [number, number, number] };
    expect(liftAt([lifts[0], near], x, y, 22)).toBe(lifts[0]);
    expect(liftAt([lifts[0], near], x, y, 22, lifts[0])).toBe(near);
    expect(liftAt(lifts, 8000, 3000, 22)).toBeNull();
  });

  it.each(["ski", "board"] as const)(
    "keeps the %s moving across two joins and times only the original trail",
    (sport) => {
      const { terrain, top } = resort();
      const original = terrain.course(top);
      const r = new Downhill(original, terrain);
      r.sport = sport;
      r.start(true);
      r.input.tuck = true;
      advance(r, 270);
      expect(r.phase).toBe("riding");
      expect(r.section?.line?.name).toBe("Middle");
      expect(r.split?.line).toBe(top);
      const split = r.split;
      const at = r.s;
      r.pause();
      r.update(0.2);
      expect(r.s).toBe(at);
      r.resume();
      advance(r);
      expect(r.reachedBase).toBe(true);
      expect(r.position.y).toBeCloseTo(780);
      expect(r.section?.line?.name).toBe("Lower");
      expect(r.glide?.vertical).toBeCloseTo(312);
      expect(r.eligible).toBe(false);
      expect(r.split).toBe(split);
      expect(r.split!.timeMs).toBeLessThan(r.seconds * 1000);
      expect(original.line.length).toBe(220);
      expect(original.descent).toBeUndefined();
    },
  );

  it("keeps the gate race on its measured course", () => {
    const { terrain, top } = resort();
    const race = new Downhill(terrain.course(top), terrain);
    race.mode = "gates";
    race.start(true);
    advance(race);
    expect(race.phase).toBe("finish");
    expect(race.s).toBe(220);
    expect(race.eligible).toBe(true);
    expect(race.split).toBeUndefined();
    expect(race.gate).toBe(race.course.gates.length);
  });

  it("unloads clear of the upper tower, can drop in mid-route and never scores a lift or flight", () => {
    const { terrain, plan, lifts } = resort();
    const route = plan.course(lifts[0]);
    expect(route.sample(0).y).toBeCloseTo(0);
    expect(route.descent?.start.start).toEqual(lifts[0].start);
    expect(route.descent?.legs[0].at).toBe(0);
    expect(route.line.end[1]).toBe(780);
    expect(plan.course(lifts[0])).toBe(route);
    for (const s of [0, 320]) {
      const run = new Downhill(route, terrain);
      run.s = s;
      run.start(true);
      expect(run.position.y).toBeCloseTo(s);
      advance(run);
      expect(run.reachedBase).toBe(true);
      expect(run.split).toBeUndefined();
      expect(run.eligible).toBe(false);
    }
  });

  it("keeps towers outside the sight line, on the map and in the flyover", () => {
    const view = { rider: [0, 0, 80], eye: [0, 8, 83], clearRider: 1 };
    expect(blocksRider(view, 0, 0)).toBe(true);
    expect(blocksRider(view, 0.6, 4)).toBe(true);
    expect(blocksRider(view, 3, 5)).toBe(false);
    expect(blocksRider(view, 0, -3)).toBe(false);
    expect(blocksRider({ ...view, clearRider: 0 }, 0, 0)).toBe(false);
  });

  it("continues past a mid-mountain lift terminal and lands at the lower exit", () => {
    const { terrain, model, lines } = resort();
    model.lifts = [
      ["Summit Chair", [0, 0, 0, 220]],
      ["Lower Chair", [0, 220, 0, 780]],
    ];
    const lifts = liftTops(model, "CC");
    const network = new Descents(terrain, lifts);
    const course = network.course(lifts[0]);
    expect(course.descent?.legs.map((l) => l.line?.name)).toEqual(["Upper", "Middle", "Lower"]);
    expect(course.line.end).toEqual(lines.find((l) => l.name === "Lower")!.end);
    const ski = new Downhill(course, terrain);
    ski.start(true);
    advance(ski, 250);
    expect(ski.phase).toBe("riding");
    expect(ski.position.y).toBeGreaterThan(lifts[0].bottom[1]);
    advance(ski);
    expect(ski.reachedBase).toBe(true);
    expect(ski.eligible).toBe(false);
  });

  it("crosses a wide mid-mountain station to keep skiing to the bottom", () => {
    const { terrain, model } = resort([
      ["Upper", [0, 0, 0, 220]],
      ["Valley", [84, 235, 84, 780]],
    ]);
    model.lifts = [
      ["Short Quad", [0, 0, 0, 220]],
      ["Base Tow", [84, 235, 84, 780]],
    ];
    const lifts = liftTops(model, "C-");
    const network = new Descents(terrain, lifts);
    expect(network.lifts).toHaveLength(1);
    const c = network.course(lifts[0]);
    expect(c.descent?.legs.map((l) => l.line?.name)).toEqual(["Upper", undefined, "Valley"]);
    expect(c.descent?.simulated).toBe(true);
    expect(c.line.end[1]).toBe(780);
  });

  it("recognizes a surface lift landing without offering a chairlift start", () => {
    const { terrain, model, lines } = resort([
      ["Main", [0, 0, 0, 600]],
      ["Separate slope", [1500, 0, 1500, 900]],
    ]);
    model.lifts = [["Rope tow", [1, 600, 1, 10]]];
    const network = new Descents(terrain);
    const main = lines.find((l) => l.name === "Main")!;
    expect(network.lifts).toHaveLength(0);
    expect(network.atBase(main.end)).toBe(true);
    expect(network.course(main).line.end).toEqual(main.end);
  });

  it("can turn around a shoulder without crossing a ridge on an unmapped lift approach", () => {
    const surface: Survey["height"] = (x, y) =>
      1200 -
      0.15 * Math.min(460, Math.max(0, y)) -
      0.16 * Math.min(590, Math.max(0, x)) +
      (x > 50 && x < 250 && y < 390 ? 160 : 0);
    const { model } = resort([], surface);
    model.lifts = [["Back Bowl", [0, 0, 590, 460]]];
    const empty = new Mountain(model, []);
    const lifts = liftTops(model, "C");
    const c = new Descents(empty, lifts).course(lifts[0]);
    expect(c.descent?.simulated).toBe(true);
    expect(c.descent?.base).toBe(true);
    expect(c.descent!.legs.length).toBeGreaterThan(1);
    expect(c.points.every((p) => p.z <= lifts[0].start[2] + 4)).toBe(true);
    expect(c.line.drop).toBeGreaterThan(140);
  });

  it("maintains route progress through a steering correction at a junction", () => {
    const { terrain, top } = resort();
    const r = new Downhill(terrain.descents.course(top), terrain);
    const planned = r.course;
    r.start(true);
    advance(r, 215);
    r.input.steer = 0.08;
    for (let i = 0; i < 45; i++) r.update(1 / 60);
    r.input.steer = 0;
    advance(r, 305);
    expect(r.course).toBe(planned);
    expect(r.s).toBeGreaterThan(300);
    expect(r.section?.line?.name).toBe("Middle");
    r.pause();
    const y = r.position.y;
    r.recover();
    expect(Math.abs(r.position.y - y)).toBeLessThan(3);
    r.resume();
    advance(r);
    expect(r.reachedBase).toBe(true);
  });

  it("turns onto the lower trail before the chair ramp without shortening a timed start", () => {
    const { terrain, lines, plan, lifts } = resort([
      ["Upper", [0, 0, 0, 190]],
      ["Ramp", [0, 190, 0, 340, 72, 340]],
      ["Valley", [40, 348, -12, 348, -12, 780]],
    ]);
    const route = plan.course(lifts[0]);
    expect(route.descent?.legs.map((leg) => leg.line?.name)).toEqual(["Upper", "Ramp", "Valley"]);
    expect(Math.max(...route.points.map((p) => p.x))).toBeLessThan(46);
    expect(route.line.end[1]).toBe(780);
    const ramp = lines.find((l) => l.name === "Ramp")!;
    const timed = terrain.descents.course(ramp);
    expect(timed.descent?.legs[1].at).toBeCloseTo(ramp.length);
    const marker = timed.sample(ramp.length);
    expect(Math.hypot(marker.x - ramp.end[0], marker.y - ramp.end[1])).toBeLessThan(3.1);
    // Riding the short timed line itself still needs the tight switchback.
    // A thumb adjustment before the bend must not fling us off the piste.
    const ride = new Downhill(timed, terrain);
    ride.start(true);
    ride.input.tuck = true;
    advance(ride, ramp.length - 29);
    const when = ride.seconds;
    let maxStep = 0;
    while (ride.phase === "riding" && ride.seconds < 180) {
      ride.input.steer = ride.seconds < when + 0.3 ? 0.16 : 0;
      const p = ride.position;
      ride.update(1 / 90);
      maxStep = Math.max(maxStep, Math.hypot(ride.position.x - p.x, ride.position.y - p.y));
    }
    expect(ride.reachedBase).toBe(true);
    expect(maxStep).toBeLessThan(0.4);
    expect(ride.split?.line).toBe(ramp);
  });

  it("joins the middle of a mapped piste and labels missing terrain links", () => {
    const { terrain, lines } = resort([
      ["Upper", [0, 0, 0, 190]],
      ["Valley", [46, 50, 46, 660]],
    ]);
    const c = terrain.descents.course(lines.find((l) => l.name === "Upper")!);
    expect(c.descent?.simulated).toBe(true);
    expect(sectionAt(c, 208)?.line).toBeNull();
    expect(sectionAt(c, 300)?.line?.name).toBe("Valley");
    expect(Math.abs(c.line.length - 706)).toBeLessThan(2);
    const run = new Downhill(c, terrain);
    run.s = 60;
    run.start(true);
    advance(run);
    expect(run.reachedBase).toBe(true);
    expect(run.split).toBeUndefined();
  });

  it("does not cross a ridgeline to reach an unrelated lower base", () => {
    const { terrain, lines } = resort(
      [
        ["West", [0, 0, 0, 310]],
        ["Other", [8, 25, 8, 315]],
        ["East", [95, 260, 95, 940]],
      ],
      (x, y) => 1500 - 0.4 * y + (x > 20 && x < 75 ? 150 : 0),
    );
    const west = lines.find((l) => l.name === "West")!;
    const route = terrain.descents.course(west);
    expect(route.points.every((p) => p.x < 20)).toBe(true);
    expect(route.descent?.legs.some((l) => l.line?.name === "East")).toBeFalsy();
  });

  it("leaves uncharted practice simulated while allowing a longer descent", () => {
    const { model } = resort([]);
    model.stations.push({ at: [0, 690, 1224] }, { at: [0, 1380, 948] });
    const { lines, top } = linesAt(model);
    const hill = new Mountain(model, lines);
    const c = hill.descents.course(top);
    expect(c.line.practice).toBe(true);
    expect(c.descent?.simulated).toBe(true);
    expect(c.line.length).toBeGreaterThan(top.length);
    expect(c.line.end[2]).toBeCloseTo(948);
  });
});
