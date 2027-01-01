import { describe, expect, it, vi } from "vitest";
import { linesAt, type Survey } from "@/components/field/alpine/ride/course";
import { Mountain } from "@/components/field/alpine/ride/mountain";
import { Downhill } from "@/components/field/alpine/ride/physics";
import { Flight, overhead } from "@/components/field/alpine/ride/flight";
import { chase } from "@/components/field/alpine/ride/camera";
import { grove } from "@/components/field/alpine/ride/woodland";
import type { Kit, Uniforms } from "@/components/field/alpine/ride/gl";
import { analog } from "@/components/field/alpine/ride/stick";

function resort() {
  const m: Survey = {
    name: "Junction",
    id: "junction",
    detail: { span: 3000, size: 768 },
    stations: [{ at: [0, 0, 1000] }],
    height: (x, y) => 1000 - 0.33 * y - 0.14 * x,
    lifts: [],
    runs: [],
    tracks: new Map(),
  };
  for (const [label, path] of [
    ["Main", [0, 0, 0, 500]],
    ["Parallel", [27, 0, 27, 500]],
    ["Crossover", [-180, 32, 240, 32]],
    ["South", [0, 127, -15, 141, -196, 390]],
  ] as const)
    m.tracks.set(label, { label, grade: "intermediate", lines: [[...path]] });
  const { lines } = linesAt(m);
  const mountain = new Mountain(m, lines);
  const line = (name: string) => lines.find((l) => l.name === name)!;
  const game = (mode: "gates" | "explore" = "explore", start = 0) => {
    const r = new Downhill(mountain.course(line("Main")), mountain);
    r.mode = mode;
    r.s = start;
    r.start(true);
    return r;
  };
  return { m, mountain, line, game };
}

function advance(run: Downhill, time: number, hz = 60) {
  for (let i = 0; i < Math.round(time * hz); i++) run.update(1 / hz);
}

describe("Survey-space riding", () => {
  it("finds either direction at a crossing, including mid-line and negative grid cells", () => {
    const { mountain, line } = resort();
    const cross = { x: 0, y: 32, z: 989.44, dx: 1, dy: 0, slope: 0 };
    const m = mountain.nearest(cross, line("Main"));
    expect(m?.line).toBe(line("Crossover"));
    expect(m?.s).toBeCloseTo(180);
    expect(mountain.nearest({ ...cross, dx: 0, dy: 1 })?.line).toBe(line("Main"));
    expect(mountain.nearest({ ...cross, x: -160 })?.line).toBe(line("Crossover"));
    expect(mountain.nearest({ ...cross, x: -227 })).toBeNull();
  });

  it.each(["ski", "board"] as const)(
    "carves a %s past the old corridor and joins another trail without a reset",
    (sport) => {
      const { game } = resort();
      const r = game();
      r.sport = sport;
      r.input.tuck = true;
      r.input.steer = 1;
      const visited = new Set<string>();
      let maxDrift = 0;
      let open = false;
      for (let i = 0; i < 800; i++) {
        const a = r.position;
        if (Math.atan2(a.dx, a.dy) > 0.93) r.input.steer = 0;
        r.update(1 / 90);
        const b = r.position;
        visited.add(r.course.line.name);
        if (!r.glide?.onTrail) open = true;
        maxDrift = Math.max(maxDrift, Math.hypot(a.x - b.x, a.y - b.y));
        expect(b.z).toBeCloseTo(r.mountain!.model.height(b.x, b.y));
        expect(r.input.tuck).toBe(true);
        if (b.x > 31) break;
      }
      expect(r.tracking).toBeGreaterThan(24);
      expect(maxDrift).toBeLessThan(0.3);
      expect(open).toBe(true);
      expect(visited.size).toBeGreaterThan(1);
      expect(r.glide?.full).toBe(false);
      expect(r.eligible).toBe(false);
      expect(r.phase).toBe("riding");
    },
  );

  it.each([-1, 1])("holds a traverse in direction %i without circling or clipping to the course", (side) => {
    const { game } = resort();
    const run = game("explore", 185);
    run.input.steer = side;
    run.input.tuck = true;
    for (let i = 0; i < 8 * 60; i++) {
      const last = run.position;
      run.update(1 / 60);
      expect(run.position.x * side).toBeGreaterThanOrEqual(last.x * side);
      expect(run.position.dy).toBeGreaterThan(0);
    }
    expect(run.position.x * side).toBeGreaterThan(30);
    expect(run.eligible).toBe(false);
    run.input.steer = -side;
    advance(run, 0.6);
    expect(run.edge * side).toBeLessThan(0);
  });

  it("keeps a clean run eligible after a late steering adjustment", () => {
    const { game } = resort();
    const r = game();
    advance(r, 8);
    expect(r.s).toBeGreaterThan(40);
    r.input.steer = 0.3;
    advance(r, 0.14);
    r.input.steer = 0;
    advance(r, 100);
    expect(r.phase).toBe("finish");
    expect(r.glide?.full).toBe(true);
    expect(r.eligible).toBe(true);
  });

  it("lets a neutral rider finish the original trail and keeps gates on a separate fixed course", () => {
    const { game } = resort();
    const r = game();
    advance(r, 100);
    expect(r.phase).toBe("finish");
    expect(r.eligible).toBe(true);
    expect(r.course.line.name).toBe("Main");
    const g = game("gates");
    g.input.steer = 1;
    advance(g, 12);
    expect(g.course.line.name).toBe("Main");
    expect(g.offset).toBeLessThanOrEqual(g.course.width);
    expect(g.glide).toBeUndefined();
  });

  it("travels independently of render frequency and never counts a mid-run drop as a record", () => {
    const { game } = resort();
    const values = [30, 60, 120].map((fps) => {
      const r = game("explore", 120);
      r.input.steer = 0.72;
      advance(r, 1, fps);
      r.input.steer = 0;
      advance(r, 3, fps);
      expect(r.eligible).toBe(false);
      return r.position;
    });
    for (const p of values) expect(Math.hypot(p.x - values[0].x, p.y - values[0].y)).toBeLessThan(0.25);
  });

  it("maintains direction, momentum and input when the user selects a turn, then recovers safely", () => {
    const { game, line } = resort();
    const r = game("explore", 125);
    r.input.tuck = true;
    const before = r.position;
    r.junction(line("South"));
    expect(r.position).toEqual(before);
    expect(r.speed).toBe(6);
    expect(r.input.tuck).toBe(true);
    advance(r, 1.5);
    expect(r.position.x).toBeLessThan(-1);
    r.input.brake = true;
    advance(r, 2);
    expect(r.speed).toBe(0);
    r.pause();
    r.recover();
    r.resume();
    expect(r.glide?.gap).toBe(0);
    expect(r.input.brake).toBe(false);
    expect(r.speed).toBeGreaterThan(0);
    expect(r.eligible).toBe(false);
  });

  it("keeps the camera above the ground across a scrub, a drop-in and a hard turn", () => {
    const { m, game } = resort();
    for (const [w, h] of [
      [320, 568],
      [669, 867],
      [951, 620],
      [1440, 900],
    ]) {
      const r = game("explore", 55);
      const camera = chase(m);
      const flight = overhead(r.course, m, r.s, w, h);
      expect(flight.eye[2] - m.height(flight.eye[0], flight.eye[1])).toBeGreaterThan(10);
      r.phase = "start";
      r.dropIn = true;
      r.countdown = 1.16;
      r.input.steer = -0.86;
      let eye = flight.eye;
      for (let i = 0; i < 220; i++) {
        r.update(1 / 60);
        const v = camera(r, w, h, 1 / 60, 0, 0).view;
        expect(v.eye[2]).toBeGreaterThan(m.height(v.eye[0], v.eye[1]));
        expect(Math.hypot(...v.forward)).toBeCloseTo(1);
        expect(Math.hypot(...v.eye.map((n, j) => n - eye[j]))).toBeLessThan(2.3);
        eye = v.eye;
      }
    }
  });

  it("supports a still preview, scrubbing, speed, playback to the exact end and replay", () => {
    const r = resort().game();
    const f = new Flight(r.course, true);
    f.update(0.1);
    expect(f.distance).toBe(0);
    f.seek(0.5);
    expect(f.distance).toBe(250);
    f.toggle();
    f.rate = 2;
    f.update(0.1);
    expect(f.distance).toBeCloseTo(255.4);
    for (let i = 0; i < 150; i++) f.update(0.1);
    expect(f.end).toBe(true);
    expect(f.playing).toBe(false);
    f.toggle();
    expect(f.distance).toBe(0);
    expect(f.playing).toBe(true);
    expect(r.seconds).toBe(0);
    expect(r.tracking).toBe(0);
  });

  it("handles stick deadzone, overtravel, reversal and independent speed swipes", () => {
    const finger = { action: "drag", x: 200, y: 360, from: 0, turn: 0, throttle: 0 };
    const move = (x: number, y: number) => analog(finger, x, y, 390, 844);
    move(202, 362);
    expect(finger.turn).toBe(0);
    move(385, 250);
    expect(finger.turn).toBeCloseTo(1);
    expect(finger.throttle).toBe(1);
    move(305, 367);
    expect(finger.turn).toBeLessThan(0);
    expect(finger.throttle).toBe(0);
    move(234, 455);
    expect(finger.throttle).toBe(-1);
  });
});

describe("Alpine Ride canopy budget", () => {
  it("shares the map atlas, keeps near and far trees in low quality and adds close crowns only near the ground", () => {
    const atlas = {} as WebGLTexture;
    const bindTexture = vi.fn(),
      texture = vi.fn();
    const draws: Uniforms[] = [];
    const g = {
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      depthMask: vi.fn(),
      bindTexture,
      activeTexture: vi.fn(),
      drawArraysInstanced: vi.fn(),
    };
    const kit = { g, texture, program: () => (u: Uniforms) => draws.push(u) } as unknown as Kit;
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      const draw = grove(kit, () => atlas);
      const params = { canopySize: 1024, woodNear: [1, 0.5], woodFar: [1, 0.5] };
      draw(params, false, false);
      expect(draws.map((d) => d.pass)).toEqual([0, 1, 2, 3]);
      const budget = draws.reduce((s, d) => s + Number(d.count) ** 2, 0);
      draws.length = 0;
      draw(params, true, false);
      expect(draws.map((d) => d.pass)).toEqual([0, 1, 2]);
      expect(draws.reduce((s, d) => s + Number(d.count) ** 2, 0)).toBeLessThan(budget);
      expect(
        draws.every(
          (d) => d.canopySize === 1024 && d.woodNear === params.woodNear && d.woodFar === params.woodFar,
        ),
      ).toBe(true);
      draws.length = 0;
      draw(params, false, true);
      expect(draws.map((d) => d.pass)).toEqual([0, 1, 2]);
      expect(texture).not.toHaveBeenCalled();
      expect(bindTexture).toHaveBeenCalledTimes(1);
      expect(bindTexture.mock.calls[0][1]).toBe(atlas);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
