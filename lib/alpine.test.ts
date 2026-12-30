import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { camera, defaults, ground, hit, indexTerrain, sampler, turn } from "@/components/field/alpine/geo.mjs";
import {
  sections,
  trailSegments,
  trailCamera,
  nearestRuns,
  contourInterval,
} from "@/components/field/alpine/lines.mjs";
import { keepClear, limits } from "@/components/field/alpine/control.mjs";
import { stationSlot } from "@/components/field/alpine/pins.mjs";
import { daylight, localDay } from "@/components/field/alpine/solar.mjs";
import { surfaceAt } from "@/components/field/alpine/slope.mjs";
import { placePatch, addPatch } from "@/components/field/alpine/ridges.mjs";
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

describe("Close exploration", () => {
  it("enables closer zoom only over a sufficiently detailed footprint", () => {
    expect(limits(cam, hill)[0]).toBeLessThan(100);
    const fine = { ...hill, core: { x: 0, y: 0, size: 880, span: 1950 } };
    expect(limits(cam, fine)[0]).toBe(40);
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
