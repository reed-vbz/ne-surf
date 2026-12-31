import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  camera,
  defaults,
  ground,
  hit,
  indexTerrain,
  sampler,
  turn,
} from "@/components/field/alpine/geo.mjs";
import {
  sections,
  traceRun,
  trailSegments,
  trailCamera,
  flightCamera,
  drawnPath,
  nearestRuns,
  contourInterval,
} from "@/components/field/alpine/lines.mjs";
import { keepClear, limits, motionBudget } from "@/components/field/alpine/control.mjs";
import { flyover } from "@/components/field/alpine/flight.mjs";
import { forestLayout } from "@/components/field/alpine/grove.mjs";
import { ropeway } from "@/components/field/alpine/ropeway.mjs";
import { structures } from "@/components/field/alpine/village.mjs";
import { stationSlot } from "@/components/field/alpine/pins.mjs";
import { daylight, localDay } from "@/components/field/alpine/solar.mjs";
import { surfaceAt } from "@/components/field/alpine/slope.mjs";
import { placePatch, addPatch, improveRange } from "@/components/field/alpine/ridges.mjs";
import { tileBounds, unpack } from "@/components/field/alpine/decode";
import { intervalSnow } from "./fieldClock";
import type { SnowPoints } from "./snow";

const id = "cannon-mountain-nh";
const file = (kind: string, key = id) =>
  Uint8Array.from(readFileSync("public/atlas/alpine/" + kind + "/" + key + ".bin")).buffer;
const hill = {
  detail: { size: 1024, span: 7200 },
  range: { size: 512, span: 56000 },
  height: (x: number, y: number) => 240 + 0.3 * y - 0.1 * x,
};
const cam = { target: [0, 0, 240], tilt: 27, yaw: 149, distance: 2800 };
const uniform = (z: number) => {
  const v = (z + 128) * 8;
  return Uint8Array.from([v >> 8, v & 255, v >> 8, v & 255, v >> 8, v & 255, v >> 8, v & 255]);
};

describe("Alpine mountain registration", () => {
  it("decodes the actual near, close and shared horizon grids", async () => {
    const t = await unpack(file("local"), id);
    const close = await unpack(file("close"), id, true);
    expect(t.core).toEqual(close.core);
    expect(t.frame).toEqual(close.frame);
    expect(close.core![2] / close.size).toBeLessThan(2.5);
    const s = sampler({ size: t.size, span: 100 }, t.bytes);
    expect(s(0, 0)).toBeGreaterThan(t.lo);
    expect(s(0, 0)).toBeLessThan(t.hi);
    expect(t.picture.type).toBe("image/webp");
    const [cx, cy] = t.frame!;
    const key = Math.floor(cx * 512) + "-" + Math.floor(cy * 512);
    const region = await unpack(file("range", key), key);
    expect(region.size).toBe(512);
    expect(region.bytes.byteLength).toBe(2 * 512 * 512);
  });
  it("registers the denser regional elevation layer without replacing local slopes", async () => {
    const t = await unpack(file("local"), id);
    const [x, y] = t.frame!;
    const key = Math.floor(x * 1024) + "-" + Math.floor(y * 1024);
    const bytes = file("ridge", key);
    const tile = await unpack(bytes, key, "ridge");
    expect(tile.size).toBe(768);
    expect(tile.pixels).toBe(640);
    expect(tile.picture.size).toBeGreaterThan(30);
    expect(tile.bytes.byteLength).toBe(768 * 768 * 2);
    await expect(unpack(bytes, key)).rejects.toThrow();
    await expect(unpack(bytes, key + "1", "ridge")).rejects.toThrow();
    await expect(unpack(bytes.slice(0, -4), key, "ridge")).rejects.toThrow();
    const regional = tileBounds(t.frame!, 7900, true);
    expect(regional.cols * regional.rows).toBeLessThanOrEqual(16);
    const detail = { size: 2, span: 300 },
      range = { size: 2, span: 2000 };
    const m = {
      detail,
      range,
      localBytes: uniform(426),
      near: [{ at: [720, 0, 100] }],
      stations: [],
      height: ground({ detail, range }, uniform(426), uniform(100)),
    };
    addPatch(m, { x: 0, y: 0, span: 130, size: 2, bytes: uniform(430) }, true);
    improveRange(m, { size: 2, span: 2000, hi: 156, lo: 156, bytes: uniform(156) });
    expect(m.height(0, 0)).toBe(430);
    expect(m.height(92, 0)).toBe(426);
    expect(m.near[0].at[2]).toBe(156);
    expect(() => improveRange(m, { size: 2, span: 3000, bytes: uniform(5) })).toThrow();
  });
  it("keeps the named glades in the correct mountain frame without inventing cut boundaries", async () => {
    const t = await unpack(file("local"), id);
    const cuts = JSON.parse(readFileSync("public/atlas/alpine/clearings/" + id + ".json", "utf8"));
    expect(cuts.id).toBe(id);
    expect(cuts.frame).toEqual(t.frame);
    expect(cuts.glades).toContain("lost boys glade");
    expect(cuts.glades).not.toContain("upper cannon");
    expect(cuts.polygons).toHaveLength(0);
  });
  it("rejects wrong registrations, partial downloads and unbounded mosaics", async () => {
    const bytes = file("local");
    await expect(unpack(bytes, "other")).rejects.toThrow();
    await expect(unpack(bytes.slice(0, 240), id)).rejects.toThrow();
    await expect(unpack(file("close"), id)).rejects.toThrow();
    expect(() => tileBounds([0.3, 0.35, 1], 8000)).toThrow();
    const view = tileBounds([0.3, 0.35, 0.00023], 8000);
    expect(view.cols * view.rows).toBeLessThanOrEqual(9);
  });
  it("blends samples across tile boundaries without shifting the local survey", () => {
    const grid = { detail: { size: 2, span: 2000 }, range: { size: 2, span: 28000 } };
    const model = {
      ...grid,
      frame: [0.3, 0.4, 0.02],
      near: [],
      stations: [],
      height: ground(grid, uniform(500), uniform(100)),
    };
    const ridge = placePatch({ frame: [0.33, 0.39, 0.01], size: 2, bytes: uniform(840) }, model);
    expect(ridge.x).toBeCloseTo(3000);
    expect(ridge.y).toBeCloseTo(1000);
    addPatch(model, ridge);
    addPatch(model, { x: 0, y: 0, span: 1000, size: 2, bytes: uniform(510) }, true);
    expect(model.height(0, 0)).toBe(510);
    expect(model.height(501, 0)).toBe(500);
    expect(model.height(920, 0)).toBeGreaterThan(100);
    expect(model.height(1100, 0)).toBe(100);
    expect(model.height(3000, 1000)).toBe(840);
    addPatch(model, { ...ridge, x: 5000 });
    expect(model.height(3000, 1000)).toBe(100);
    expect(model.height(5000, 1000)).toBe(840);
    expect(model.height(0, 0)).toBe(510);
  });
});

describe("Terrain-scale Alpine details", () => {
  const resort = {
    ...hill,
    frame: [0.3, 0.35, 0.00027],
    coreBox: [0, 0, 1500, 800],
    lifts: [
      ["Main", [0, 0, 0, 420, 12, 600]],
      ["Base", [0, 0, 0, 0]],
    ],
    stations: [{ at: [12, 600, 418.8] }, { at: [0, 310, 333] }, { at: cam.target }],
  };
  it("bounds the packed local and distant canopy texture on compact GPUs", () => {
    for (const size of [2048, 4096, 8192]) {
      const layout = forestLayout(resort, size);
      expect(layout.local).toBe(2048);
      expect(layout.height).toBeLessThanOrEqual(size);
      expect(layout.width).toBeLessThanOrEqual(size);
      expect(layout.height * layout.width).toBeLessThanOrEqual(2048 * 3584);
      expect(layout.near[1] + layout.far[1]).toBeCloseTo(1);
    }
  });
  it("only constructs mapped, nondegenerate aerial cable paths and clears the surveyed slope", () => {
    expect(ropeway(resort, [0, "drag_lift"])).toBeUndefined();
    expect(ropeway(resort, [1, "chair_lift"])).toBeUndefined();
    expect(ropeway(resort, [2, "cable_car"])).toBeUndefined();
    const lift = ropeway(resort, [0, "chair_lift", 230, 4])!;
    expect(lift.count).toBeGreaterThan(1);
    expect(lift.nodes[0].foot).toBe(240);
    expect(lift.nodes.at(-1)!.foot).toBeCloseTo(418.8);
    for (const leg of lift.legs) {
      for (let k = 0; k < 21; k++)
        for (const side of [-leg.gap, leg.gap]) {
          const [x, y, z] = leg.at(k / 20, side);
          expect(z - hill.height(x, y)).toBeGreaterThan(3.6);
        }
    }
  });
  it("flies uphill without requiring mapped trails, keeps its survey registration and ends above the ridge", () => {
    const lift = ropeway(resort, [0, "chair_lift", 260, 4]);
    const trip = flyover(resort, [lift]);
    expect(trip.lift).toBe(0);
    expect(flyover(resort).lift).toBeUndefined();
    for (const course of [
      trip,
      flyover(resort),
      flyover({ ...resort, stations: Array(3).fill({ at: cam.target }) }),
    ]) {
      let last = course.at(0);
      for (let i = 1; i <= 400; i++) {
        const frame = course.at(i / 400);
        expect(frame.distance).toBeGreaterThan(30);
        expect(Math.abs(turn(last.yaw, frame.yaw))).toBeLessThan(4);
        const eye = camera(keepClear(frame, hill), 390, 640).eye;
        expect(eye[2]).toBeGreaterThan(hill.height(eye[0], eye[1]));
        last = frame;
      }
      expect(course.at(-1)).toEqual(course.at(0));
      expect(course.at(2)).toEqual(last);
    }
  });
  it("uses the registered building footprint at the actual grade, with a finite pitched roof", () => {
    const plan = [32700, 32700, 32850, 32700, 32850, 32775, 32700, 32775];
    const mesh = structures(hill, [[6, plan, [], [0, 1, 2, 2, 3, 0]]]);
    expect(mesh.length).toBe(42 * 8);
    expect(mesh.every(Number.isFinite)).toBe(true);
    expect(mesh.some((z, i) => i % 8 === 5 && z > 0.5 && z < 1)).toBe(true);
    expect(structures({ ...hill, height: () => NaN }, [[6, plan, [], []]])).toHaveLength(0);
    expect(structures(hill, [])).toHaveLength(0);
  });
});

describe("Close exploration", () => {
  it("promotes stable flight, sheds load within three late frames and ignores idle gaps", () => {
    const next = motionBudget();
    expect(next(0)).toBe(1);
    for (let n = 0; n < 34; n++) next(17);
    expect(next(0)).toBe(1);
    for (let n = 0; n < 80; n++) next(17);
    expect(next(17)).toBe(2.05);
    expect(next(32)).toBe(2.05);
    expect(next(32)).toBe(2.05);
    expect(next(32)).toBe(1.45);
    for (let n = 0; n < 80; n++) next(17);
    expect(next(17)).toBe(1.45);
    for (let n = 0; n < 30; n++) next(57);
    expect(next(57)).toBe(0.35);
  });
  it("enables closer zoom only over a sufficiently detailed footprint", () => {
    expect(limits(cam, hill)[0]).toBeLessThan(100);
    const fine = { ...hill, core: { x: 0, y: 0, size: 880, span: 1950 } };
    expect(limits(cam, fine)[0]).toBe(24);
    expect(limits({ ...cam, target: [7000, 0, 0] }, fine)[0]).toBeGreaterThan(500);
    expect(limits(cam, hill)[1]).toBeLessThan(hill.range.span * 0.4);
    expect(turn(359, 1)).toBe(2);
  });
  it("keeps a third callout visible between Mid and the lock control at Quoggy Jo", () => {
    const labels = [
      [10, 377, 121, 420],
      [72, 270, 123, 310],
      [123, 176, 190, 218],
    ];
    const points = [
      [156, 239, 3000],
      [49, 289, 2900],
      [33, 326, 2600],
    ];
    const place = stationSlot(33, 326, 56, 40, 390, 450, labels, points);
    expect(place).toBeDefined();
    expect(place!.l).toBeGreaterThan(44);
    expect(place!.t).toBeGreaterThan(316);
    expect(place!.t + 40).toBeLessThan(371);
    expect(stationSlot(33, 326, 56, 40, 390, 450, [[0, 0, 390, 450]], points)).toBeUndefined();
  });
  it("frames a narrow ski face clear of the phone controls without moving any stations", () => {
    const points = [
      [0, 720, 494],
      [0, 0, 350],
      [0, -720, 206],
    ];
    const slope = indexTerrain({
      ...hill,
      key: "hillside",
      height: (_: number, y: number) => 350 + y * 0.2,
      stations: points.map((at) => ({ at: [...at] })),
      runs: [["Way", 1, [0, 720, -20, 0, 0, -720]]],
      lifts: [],
      near: [],
    });
    for (const width of [375, 390]) {
      const home = defaults(slope, width, 450);
      const v = camera(home, width, 450);
      const [x, y] = v.project(points[2]);
      expect(x).toBeGreaterThan(128);
      expect(x).toBeLessThan(width - 60);
      expect(y).toBeLessThan(430);
      expect(home.tilt).toBe(15);
      expect(defaults(slope, width, 450, "topo").yaw).toBe(0);
    }
    expect(slope.stations).toEqual(points.map((at) => ({ at })));
  });
  it("preserves true tilt and keeps the camera above a ridge", () => {
    const safe = keepClear(cam, { height: () => 1620 });
    expect(safe.tilt).toEqual(cam.tilt);
    expect(camera(safe, 390, 500).eye[2]).toBeGreaterThan(1620);
    expect(cam.target[2]).toBe(240);
  });
  it.each([
    [390, 450],
    [1024, 740],
    [812, 240],
  ])("registers touch and pointer picks at %i × %i", (w, h) => {
    for (const scale of [1, 1.6]) {
      const v = camera({ ...cam, tilt: 55, scale }, w, h);
      const p = [18, 35, hill.height(18, 35)];
      const [x, y] = v.project(p);
      const result = hit(v, x, y, hill);
      expect(result).not.toBeNull();
      for (let i = 0; i < 3; i++) expect(Math.abs(result![i] - p[i])).toBeLessThan(0.03);
    }
  });
  it("measures the real ground pitch and aspect independently of display scale", () => {
    const sample = surfaceAt(hill, 4, 10);
    expect(sample.slope).toBeCloseTo((Math.atan(Math.hypot(0.1, 0.3)) * 180) / Math.PI, 5);
    expect(sample.aspect).toBe("S");
    expect(surfaceAt({ ...hill, height: () => 5 }, 0, 0).aspect).toBeNull();
  });
  it("drapes paths at four metre spacing without bridging gaps or mixing in lifts", () => {
    const lines = trailSegments({
      runs: [
        [1, "Right", [0, 0, 10, 0]],
        [2, "Left", [35, 80, 39, 80]],
      ],
      lifts: [["North", [10, 10, 10, 17]]],
    });
    expect(lines).toBeInstanceOf(Float32Array);
    expect(lines.length).toBe(6 * 5);
    for (let i = 0; i < lines.length; i += 5) {
      const [x, y, u, v, lift] = lines.slice(i, i + 5);
      expect(Math.hypot(x - u, y - v)).toBeLessThanOrEqual(4.001);
      expect(lift).toBe(i >= 20 ? 1 : 0);
    }
    expect(Array.from(lines.slice(15, 20))).toEqual([35, 80, 39, 80, 0]);
  });
  it("rounds the displayed bend within a metre and a half of the measured path without moving endpoints", () => {
    const controls = [0, 0, 80, 0, 80, 65];
    const drawn = drawnPath(controls);
    expect(drawn.length).toBeGreaterThan(6);
    expect(drawn.slice(0, 2)).toEqual([0, 0]);
    expect(drawn.slice(-2)).toEqual([80, 65]);
    for (let i = 0; i < drawn.length; i += 2)
      expect(Math.min(80 - drawn[i], drawn[i + 1])).toBeLessThanOrEqual(1.151);
    expect(controls).toEqual([0, 0, 80, 0, 80, 65]);
  });
  it("rounds the selected trail and its cursor without changing the measured path or moving neighboring points", () => {
    const m = { ...hill, height: (x: number, y: number) => 500 - x - y };
    const [part] = sections({ lines: [[0, 0, 80, 0, 80, 65, 165, 65]] }, m);
    const trace = traceRun(part, m);
    expect(trace.at(0)).toEqual(part.at(0));
    expect(trace.at(part.distance)).toEqual(part.at(part.distance));
    for (const d of [50, 100])
      for (const j of [0, 1, 2]) expect(trace.at(d)[j]).toBeCloseTo(part.at(d)[j], 8);
    expect(trace.at(148)[0]).toBeGreaterThan(83);
    expect(trace.at(80)[0]).toBeGreaterThanOrEqual(78.84);
    expect(trace.at(80)[0]).toBeLessThan(80);
    expect(trace.at(80)[1]).toBeGreaterThan(1);
    expect(trace.at(80)[1]).toBeLessThanOrEqual(1.16);
    expect(part.at(80)).toEqual([80, 0, 420]);
    expect(part.distance).toBe(230);
    const [line] = sections({ lines: [[0, 0, 5, 0]] }, m);
    expect(traceRun(line, m).at(2)).toEqual(line.at(2));
  });
  it("flies through a bend using the fall line without spinning across north or jumping to a nearby section", () => {
    const valley = {
      ...hill,
      height: (x: number, y: number) => 1100 - y * 0.34 + Math.max(0, 1 - Math.abs(y - 144) / 75) * 20,
    };
    const [longer, shorter] = sections(
      {
        lines: [
          [0, 0, -15, 258, 15, 510, 280, 800],
          [802, 0, 802, 120],
        ],
      },
      valley,
    );
    let prev = flightCamera(longer, 0, valley, null, 0);
    let max = 0;
    for (let i = 1; i <= 450; i++) {
      const cam = flightCamera(longer, i / 450, valley, prev, 1 / 30);
      max = Math.max(max, Math.abs(cam.yaw - prev.yaw));
      const eye = camera(keepClear(cam, valley), 390, 540).eye;
      expect(eye[2]).toBeGreaterThan(valley.height(eye[0], eye[1]));
      expect(cam.target[0]).toBeLessThan(290);
      prev = cam;
    }
    expect(prev.yaw).toBeGreaterThan(30);
    expect(max).toBeLessThan(1.58);
    expect(flightCamera(shorter, 0.5, valley, null, 0).target[0]).toBeCloseTo(802);
  });
  it("labels the closest point along a sparse mapped run without assuming its midpoint", () => {
    const tracks = new Map([
      ["far", { label: "Far", lines: [[0, 50, 425, 30]] }],
      ["near", { label: "Near", lines: [[-160, 6, 430, 6]] }],
      ["side", { label: "Side", lines: [[19, -128, 19, 140]] }],
    ]);
    const picks = nearestRuns({ ...hill, tracks }, { ...cam, distance: 40 });
    expect(picks.map((p) => p.name)).toEqual(["Near", "Side"]);
    expect(picks[0].at).toEqual([0, 6, hill.height(0, 6)]);
  });
  it("follows a real point along the indicated trail, including both ends", () => {
    const [part] = sections({ lines: [[0, 0, 0, 100, 100, 100]] }, hill);
    for (const f of [0, 0.3, 0.5, 0.9, 1]) {
      const pose = trailCamera(part, f);
      expect(pose.target).toEqual(part.at(f * part.distance));
      expect(Number.isFinite(pose.yaw)).toBe(true);
      expect(pose.distance).toBeLessThan(300);
    }
  });
  it("narrows contour intervals with scale and source resolution", () => {
    const fine = { ...hill, core: { x: 0, y: 0, size: 880, span: 1950 } };
    const steps = [100, 240, 560, 1150, 5000].map((distance) => contourInterval({ ...cam, distance }, fine));
    expect(steps).toEqual([1, 2, 5, 10, 20]);
    expect(contourInterval({ ...cam, distance: 60 }, hill)).toBe(5);
    expect(contourInterval({ ...cam, distance: 60, target: [8000, 0, 0] }, fine)).toBe(20);
  });
  it("joins matched trail ends while retaining distinct sections and downhill travel", () => {
    const items = sections(
      {
        lines: [
          [0, 0, 0, 100],
          [0, 200, 0, 100],
          [500, 0, 500, 10],
          [0, 0, 0, 0],
        ],
      },
      hill,
    );
    expect(items.length).toBe(2);
    expect(items[0].distance).toBeCloseTo(200);
    expect(items[0].at(0)[2]).toBeGreaterThan(items[0].at(200)[2]);
    expect(items[0].drop).toBeCloseTo(60);
    expect(items[1].pitch(5)).toBeNull();
  });
});

describe("Mountain clock and snow levels", () => {
  it("computes daylight on the selected mountain's local date", () => {
    const now = new Date("2026-12-31T03:45:00Z");
    expect(localDay(now, "America/New_York")).toBe("2026-12-30");
    expect(localDay(now, "America/St_Johns")).toBe("2026-12-31");
    const loc = { lat: 44.15, lon: -71.7, tz: "America/New_York" };
    const winter = daylight(loc, "2026-12-31"),
      summer = daylight(loc, "2026-06-21");
    expect(winter.hi - winter.lo).toBeLessThan(summer.hi - summer.lo);
    expect(winter.at(720).el).toBeLessThan(summer.at(720).el);
  });
  it("keeps a single time interval across summit, mid and base and handles missing snow", () => {
    const origin = "2026-12-31T05:00:00Z",
      start = Date.parse(origin);
    const end = start + 24 * 3600000,
      period = { start, end, partial: false };
    const window = { start: origin, end: new Date(end).toISOString() };
    const p: SnowPoints = {
      version: 1,
      run: "unit",
      origin,
      scale: 0.01,
      hours: [0, 24, 48],
      windows: { "24h": window, "72h": window },
      points: {
        [id]: {
          flag: 255,
          z: [1200, 950, 600],
          sl: [],
          cum: [
            [20, 220, 900],
            [20, 120, 630],
            [0, 0, 120],
          ],
          pct: { "24h": [], "72h": [] },
        },
      },
    };
    const data = ([0, 1, 2] as const).map((i) => intervalSnow(p, id, i, period));
    expect(data[0]).toBeCloseTo(2);
    expect(data[1]).toBeCloseTo(1);
    expect(data[2]).toBe(0);
    expect(intervalSnow(p, id, 2, { ...period, end: end + 86400001 })).toBeNull();
    expect(intervalSnow(null, id, 0, period)).toBeNull();
    p.points[id].flag = 0;
    expect(intervalSnow(p, id, 0, period)).toBeNull();
  });
});
