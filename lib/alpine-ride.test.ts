import { afterEach, describe, expect, it, vi } from "vitest";
import { mapFrame, trailAt } from "@/components/field/alpine/ride/atlas";
import { courseFor, linesAt, type Survey } from "@/components/field/alpine/ride/course";
import { mixFor } from "@/components/field/alpine/ride/effects";
import { Downhill } from "@/components/field/alpine/ride/physics";
import { chase } from "@/components/field/alpine/ride/camera";
import { sew } from "@/components/field/alpine/ride/tailor";
import { lightFor } from "@/components/field/alpine/ride/weather";
import { uploadQueue } from "@/components/field/alpine/stream.mjs";
import { gateCount, improves, medalCount, type PersonalBest } from "@/lib/crew/rider";
import { isRideLaunch, ridePath, setupForRide, resumeTrail } from "./rideLink";
import { shareRide, trailLink } from "@/lib/platform/ride";

const survey = (length = 415, pitch = 0.32): Survey => ({
  id: "test-nh",
  name: "Test",
  height: (_, y) => 865 - pitch * y,
  detail: { span: 3000, size: 1024 },
  stations: [{ at: [0, 0, 865] }],
  runs: [],
  lifts: [],
  tracks: new Map([["Bowl", { label: "Bowl", grade: "advanced", lines: [[0, 0, 0, length]] }]]),
});
const piste = (m = survey()) => {
  const { top, lines } = linesAt(m);
  return courseFor(top, m, lines);
};
function run(m = survey()) {
  const race = new Downhill(piste(m));
  race.start(true);
  return race;
}
const advance = (r: Downhill, seconds: number, fps = 60) => {
  for (let i = 0; i < seconds * fps; i++) r.update(1 / fps);
  return r;
};

describe("Playing surveyed terrain", () => {
  it("drives wind from speed, silences snow in the air and responds to turns and landings", () => {
    const rider = run();
    rider.speed = 0;
    const stopped = mixFor(rider);
    expect(stopped.cut).toBe(0);
    rider.speed = 12;
    const glide = mixFor(rider);
    expect(glide.wind).toBeGreaterThan(stopped.wind);
    rider.lean = -1;
    expect(mixFor(rider).cut).toBeGreaterThan(glide.cut);
    rider.airborne = 0.34;
    expect(mixFor(rider).cut).toBe(0);
    rider.airborne = 0;
    rider.load = 1;
    expect(mixFor(rider).pack).toBeGreaterThan(0.5);
  });
  it("maps north up and hit-tests the full line, even at crossings", () => {
    const m = survey();
    m.tracks.set("East", { label: "East", grade: "easy", lines: [[-240, 220, 240, 220]] });
    const { lines } = linesAt(m);
    const [bowl, east] = lines;
    for (const [w, h] of [
      [880, 350],
      [310, 600],
      [295, 135],
    ]) {
      const map = mapFrame(lines, w, h);
      expect(map.py(200)).toBeLessThan(map.py(0));
      const [x, y] = map.ground(map.px(143), map.py(220));
      expect(trailAt(lines, x, y, 12 / map.scale)).toBe(east);
      expect(trailAt(lines, 0, 220, 9, bowl)).toBe(east);
      expect(trailAt(lines, 0, 220, 9, east)).toBe(bowl);
      expect(trailAt(lines, -400, 27, 9)).toBeNull();
    }
  });
  it("orients downhill with a stable ID and keeps disconnected sections apart", () => {
    const m = survey();
    const key = linesAt(m).top.key;
    m.tracks.get("Bowl")!.lines = [
      [0, 415, 0, 0],
      [28, 456, 43, 578],
    ];
    const { lines, top } = linesAt(m);
    expect(lines).toHaveLength(2);
    expect(top.key).toBe(key);
    expect(top.drop).toBeCloseTo(415 * 0.32);
    expect(top.start[2]).toBeGreaterThan(top.end[2]);
    expect(lines[1].label).toBe("Bowl · 2/2");
  });
  it("labels missing trails as practice and preserves unnamed mapped runs", () => {
    const m = survey();
    m.tracks.clear();
    expect(linesAt(m).top).toMatchObject({ key: "practice", practice: true });
    m.runs.push(["", "easy", [1, 0, 1, 40]]);
    expect(linesAt(m).top).toMatchObject({ name: "Unnamed trail 1", practice: false });
  });
  it("leaves short connectors in Explore and agrees with the server's integer catalog", () => {
    expect(piste(survey(13.8)).gates).toEqual([]);
    expect([14, 20, 109, 110, 139, 5000].map(gateCount)).toEqual([1, 1, 1, 2, 2, 90]);
    for (const d of [13, 14, 109, 110, 220, 1630]) expect(gateCount(d + 0.999)).toEqual(gateCount(d));
  });
  it("keeps a continuous entry to an adjacent line without offering a disconnected one", () => {
    const m = survey();
    m.tracks.set("Birch", { label: "Birch", grade: "easy", lines: [[6, 80, 100, 175]] });
    m.tracks.set("Across the valley", { label: "Far", grade: "easy", lines: [[120, 80, 180, 210]] });
    const { lines, top } = linesAt(m);
    const c = courseFor(top, m, lines);
    expect(c.forks.map((f) => f.line.label)).toEqual(["Birch"]);
    const exit = c.forks[0];
    const entry = c.sample(exit.at, 2);
    const secondary = courseFor(exit.line, m, lines, entry);
    expect(secondary.sample(0)).toMatchObject({
      x: entry.x,
      y: entry.y,
      z: entry.z,
      dx: entry.dx,
      dy: entry.dy,
    });
    expect(secondary.sample(45)).toEqual(courseFor(exit.line, m, lines).sample(45));
    const old = run();
    old.sport = "board";
    old.input.tuck = true;
    advance(old, 1);
    old.input.jump = true;
    advance(old, 0.2);
    const current = new Downhill(secondary);
    current.inherit(old);
    expect(current.sport).toBe("board");
    expect(current.jump).toBeCloseTo(old.jump);
    expect(current.speed).toBeCloseTo(old.speed);
    expect(current.tuck).toEqual(old.tuck);
    expect(current.seconds).toBe(0);
  });
  it("uses fixed steps at phone, monitor and high-refresh rates", () => {
    const results = [30, 60, 90, 120].map((fps) => {
      const r = run();
      r.input.tuck = true;
      r.mode = "gates";
      advance(r, 15, fps);
      return [r.s, r.seconds, r.total, r.gate];
    });
    for (const [s, time, score, gate] of results) {
      expect(Math.abs(s - results[0][0])).toBeLessThan(0.25);
      expect(Math.abs(time - results[0][1])).toBeLessThan(0.02);
      expect([score, gate]).toEqual(results[0].slice(2));
    }
  });
  it("pauses during countdown and mid-turn, preserves distance, releases controls and caps stalls", () => {
    const r = new Downhill(piste());
    r.start();
    r.pause();
    r.update(450);
    expect(r.countdown).toBe(1.75);
    r.resume();
    advance(r, 2);
    r.input.steer = 1;
    advance(r, 1);
    expect(r.offset).toBeGreaterThan(0);
    r.pause();
    const pos = r.s;
    const seconds = r.seconds;
    advance(r, 10);
    expect([r.s, r.seconds]).toEqual([pos, seconds]);
    r.resume();
    r.update(10);
    expect(r.input.steer).toBe(0);
    expect(r.seconds).toBeLessThan(seconds + 0.125);
  });
  it("brakes to a stop and releases on steep and flat terrain for both sports", () => {
    for (const pitch of [0, 0.37, 1.2]) {
      for (const sport of ["ski", "board"] as const) {
        const r = run(survey(230, pitch));
        r.sport = sport;
        r.input.brake = true;
        r.input.tuck = true;
        advance(r, 2);
        expect(r.speed).toBe(0);
        const before = r.s;
        r.input.brake = false;
        advance(r, 2);
        expect(r.s).toBeGreaterThan(before + 5);
        expect(r.speed).toBeGreaterThan(4);
      }
    }
  });
  it("lands a spin once, skids along the boundary and recovers", () => {
    const r = run();
    r.input.steer = -1;
    r.input.jump = true;
    advance(r, 0.4);
    expect(r.jump).toBeGreaterThan(0.5);
    expect(r.spin).toBeLessThan(0);
    advance(r, 1);
    expect([r.jump, r.spin, r.input.jump]).toEqual([0, 0, false]);
    expect(r.toast).toBe("360° landed");
    advance(r, 3);
    expect(r.offset).toEqual(-r.course.width);
    r.input.steer = 1;
    advance(r, 1);
    expect(r.offset).toBeGreaterThan(-r.course.width);
  });
  it("only scores in Gates and awards a centered hit, streak, medal and speed bonus", () => {
    const e = run(survey(44)),
      g = run(survey(44));
    g.mode = "gates";
    advance(e, 9);
    advance(g, 9);
    expect([e.phase, g.phase]).toEqual(["finish", "finish"]);
    expect(e.total).toBe(0);
    expect(g).toMatchObject({ perfect: 1, hits: 1, score: 150, bestChain: 1 });
    expect(g.medals).toBe(3);
    expect(g.bonus).toBeGreaterThan(0);
    const score = g.total;
    advance(g, 3);
    expect(g.total).toBe(score);
    const miss = run(survey(79));
    miss.mode = "gates";
    miss.input.steer = 1;
    advance(miss, 25);
    expect(miss.phase).toBe("finish");
    expect(miss.total).toBe(0);
  });
  it("does not award partial results on tie-breaking regressions", () => {
    expect([0, 3, 4, 7, 8, 10].map((n) => medalCount(n, 10))).toEqual([0, 0, 1, 1, 2, 3]);
    const first: PersonalBest = {
      mode: "gates",
      course: "bowl",
      sport: "board",
      hits: 1,
      gates: 1,
      medals: 3,
      timeMs: 8100,
      points: 173,
    };
    expect(improves(first)).toBe(true);
    expect(improves(first, first)).toBe(false);
    expect(improves({ ...first, timeMs: 8099 }, first)).toBe(true);
    expect(improves({ ...first, timeMs: 7000, points: 164 }, first)).toBe(false);
  });
});
describe("Alpine Ride rendering and sharing boundaries", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("drains late decoration assets at rest while deferring changes to the survey", async () => {
    let moving = true;
    const queue = uploadQueue(
      () => moving,
      () => {},
    );
    const terrain = queue.ready();
    const trees = queue.ready(null, true);
    expect(queue.frame(null, true)).toBe(true);
    expect(await trees).toBe(true);
    expect(queue.frame(null, true)).toBe(false);
    moving = false;
    queue.frame();
    expect(await terrain).toBe(true);
    queue.dispose();
    expect(queue.ready()).toBe(false);
  });
  it("keeps the view finite above uneven terrain in each camera and orientation", () => {
    const m = survey(277, 0.54),
      r = run(m);
    const camera = chase(m);
    const sky = r.course.sample(3);
    for (const scene of ["Bluebird", "Sunset", "Snowfall"] as const) {
      expect(Math.hypot(...lightFor(sky, scene).sun)).toBeCloseTo(1);
    }
    for (const [w, h] of [
      [320, 568],
      [670, 850],
      [932, 596],
      [3840, 2160],
    ]) {
      for (let lens = 0; lens < 3; lens++) {
        advance(r, 0.5);
        const { view, helmet } = camera(r, w, h, 0.016, 0, lens);
        expect(helmet).toBe(lens === 2);
        expect(view.eye[2]).toBeGreaterThan(m.height(view.eye[0], view.eye[1]));
        for (const v of [view.right, view.up, view.forward]) expect(Math.hypot(...v)).toBeCloseTo(1);
      }
    }
  });
  it("provides complete, finite ski and snowboard meshes with addressable joints", () => {
    for (const board of [true, false]) {
      const data = sew(board);
      expect(data.length % 33).toBe(0);
      expect(data.length).toBeGreaterThan(33000);
      expect(data.every(Number.isFinite)).toBe(true);
      expect(data.every((v, i) => i % 11 !== 10 || (Number.isInteger(v) && v >= 0 && v < 18))).toBe(true);
    }
  });
  it("keeps the chosen line through profile setup and limits the mobile setup exception to game links", () => {
    const path = ridePath("cannon-mountain-nh", "7649t4");
    const q = (path: string) => new URL(path, "https://example.org").searchParams;
    expect(isRideLaunch(q(path))).toBe(true);
    expect(isRideLaunch(q(path + "&storm=1"))).toBe(false);
    expect(isRideLaunch(q(path.replace("ride", "other")))).toBe(false);
    expect(isRideLaunch(q(path.replace("snow", "surf")))).toBe(false);
    expect(isRideLaunch(q(path.replace("7649t4", "../../")))).toBe(false);
    expect(resumeTrail(q(setupForRide("cannon-mountain-nh", "7649t4")))).toBe(path);
    expect(resumeTrail(q("/crew/profile?m=//other&ride=1"))).toBeNull();
    expect(resumeTrail(q("/crew/profile?m=ok&ride=ok&next=elsewhere"))).toBeNull();
  });
  it("shares only public terrain and the selected trail, never any profile details", async () => {
    const share = vi.fn();
    vi.stubGlobal("window", {
      location: new URL("https://example.org/crew/profile?account=private#join=secret"),
    });
    vi.stubGlobal("navigator", { share });
    expect(await shareRide("cannon-mountain-nh", "7649t4")).toBe("shared");
    expect(share).toHaveBeenCalledWith({
      title: "Nor’easter · Alpine Ride",
      url: "https://example.org/?face=snow&map=1&view=terrain&window=day&m=cannon-mountain-nh&ride=7649t4",
    });
    expect(() => trailLink("foo&token=bar", "123")).toThrow();
  });
});
