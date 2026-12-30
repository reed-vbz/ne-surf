import { describe, expect, it, vi } from "vitest";
import { blendCam, camera, hit } from "@/components/field/alpine/geo.mjs";
import { limits, zoomDistance } from "@/components/field/alpine/control.mjs";
import { gestureCamera, ground, journey, twist } from "@/components/field/alpine/navigate.mjs";
import { footprint, locator, stationTarget } from "@/components/field/alpine/locator.mjs";
import { clearAnchor } from "@/components/field/alpine/pins.mjs";
import { snowGrain, swaths } from "@/components/field/alpine/snowgrain.mjs";
import { projectedRun, traveledPath } from "@/components/field/alpine/profile.mjs";

const hill = {
  center: [-120, 370, 800],
  extent: 4300,
  detail: { size: 1024, span: 6200 },
  range: { size: 512, span: 56000 },
  height: () => 800,
};
const cam = { target: [0, 0, 800], yaw: 28, tilt: 36, distance: 340, scale: 1 };
describe("Alpine exploration", () => {
  it("protects existing labels and controls from the next summit dot in the expanded view", () => {
    // Cannon Mountain at 1280 × 720, with the overview open.
    const overview = [1102, 120, 1265, 283];
    const occupied = [overview];
    expect(clearAnchor(806, 179, occupied)).toBe(true);
    occupied.push([775, 172, 911, 213]); // The Cannonballs West
    expect(clearAnchor(806, 179, occupied)).toBe(false); // South Kinsman
    expect(clearAnchor(771, 179, occupied)).toBe(false);
    expect(clearAnchor(805, 164, occupied)).toBe(true);
    expect(clearAnchor(1100, 200, occupied)).toBe(false);
  });
  it("keeps the orange trace behind the skier across gaps in visibility", () => {
    const view = { w: 320, h: 450, eye: [0, 0, 840], project: (p: number[]) => p };
    const points = [
      [11, 20, 800],
      [18, 20, 800],
      [24, 15, 3],
      [26, 20, 800],
      [34, 20, 800],
    ];
    const ends = new Int32Array(points.length);
    const path = projectedRun(points, view, hill, false, ends);
    expect(path).toBe("M11.0 20.0L18.0 20.0M26.0 20.0L34.0 20.0");
    expect(traveledPath(path, ends, 0, 11, 20, true)).toBe("");
    expect(traveledPath(path, ends, 0.5, 24, 15, false)).toBe("M11.0 20.0L18.0 20.0");
    expect(traveledPath(path, ends, 0.85, 29, 21, true)).toBe("M11.0 20.0L18.0 20.0M26.0 20.0L29.0 21.0");
    expect(traveledPath(path, ends, 1, 34, 20, true)).toBe(path);
  });
  it.each([
    [390, 454],
    [1366, 772],
    [844, 304],
  ])("holds the same patch under a simultaneous pan, pinch and twist at %i × %i", (w, h) => {
    const start = { x: w * 0.46, y: h * 0.56 },
      end = { x: w * 0.61, y: h * 0.43 };
    const at = hit(camera(cam, w, h), start.x, start.y, hill)!;
    const view = gestureCamera(cam, hill, w, h, start, end, cam.yaw - 27, cam.distance * 0.64, 0);
    const [x, y] = camera(view, w, h).project(at);
    expect(x).toBeCloseTo(end.x, 1);
    expect(y).toBeCloseTo(end.y, 1);
    const reverse = gestureCamera(view, hill, w, h, end, start, cam.yaw, cam.distance, 0);
    reverse.target.forEach((value: number, i: number) => expect(value).toBeCloseTo(cam.target[i], 6));
  });
  it.each([1, 1.4])("anchors the same slope across a pinch and twist at %i× relief", (scale) => {
    const m = { ...hill, height: (x: number, y: number) => 800 - 0.15 * x + 0.37 * y };
    const start = { x: 124, y: 390 },
      end = { x: 193, y: 370 };
    const at = { ...cam, scale, tilt: 15 };
    const p = hit(camera(at, 390, 720), start.x, start.y, m)!;
    const view = gestureCamera(at, m, 390, 720, start, end, -6, 227, 0);
    const [x, y] = camera(view, 390, 720).project(p);
    expect(x).toBeCloseTo(end.x, 1);
    expect(y).toBeCloseTo(end.y, 1);
    expect(view.target[2]).toEqual(m.height(view.target[0], view.target[1]));
  });
  it("keeps drags near the horizon finite and respects the loaded survey boundary", () => {
    const view = gestureCamera(
      { ...cam, tilt: 6 },
      hill,
      390,
      750,
      { x: 74, y: 0 },
      { x: 100, y: 110 },
      28,
      340,
      0,
    );
    expect(Math.hypot(...view.target.slice(0, 2))).toBeLessThan(380);
    const max = hill.range.span * 0.353;
    expect(ground(hill, 1e8, -1e6, 15)).toEqual([max, -max, 815]);
    const low = { ...cam, distance: 24, target: [7500, 0, 800] };
    expect(limits(low, hill)[0]).toBeGreaterThan(24);
    expect(zoomDistance(low, hill, 0.5)).toBe(24);
    expect(zoomDistance(low, hill, 1.5)).toBe(36);
    expect(zoomDistance(cam, hill, 0.0001)).toBe(limits(cam, hill)[0]);
    expect(zoomDistance(cam, hill, 5000)).toBe(limits(cam, hill)[1]);
  });
  it("ignores pinch jitter and unwraps the heading through north", () => {
    expect(Math.abs(twist(179, -178, 0).yaw)).toBe(0);
    expect(twist(179, -160, 3)).toEqual({ angle: 21, yaw: 17 });
    expect(twist(179, 171, 345)).toEqual({ angle: 352, yaw: 348 });
    expect(twist(179, -172, -358)).toEqual({ angle: -351, yaw: -347 });
  });
  it("eases out of a flick without changing the normal preset animation", () => {
    const goal = { ...cam, distance: 140 };
    expect(blendCam(cam, goal, 0.5).distance).toBe(240);
    expect(blendCam(cam, goal, 0.5, true).distance).toBe(165);
    expect(blendCam(cam, goal, 1, true).distance).toBe(140);
  });
  it("a wheel burst is one reversible step and a new resort clears it", () => {
    const change = vi.fn();
    const recent = journey(change);
    const first = { ...cam, target: cam.target.slice() };
    recent.save(first, "wheel", 0);
    first.target[0] = 455;
    recent.save(first, "wheel", 145);
    recent.save(first, "wheel", 303);
    recent.save(first, "wheel", 803);
    expect(change).toHaveBeenCalledOnce();
    expect(recent.back()?.target[0]).toBe(455);
    expect(recent.back()).toEqual(cam);
    expect(recent.back()).toBeUndefined();
    expect(change.mock.calls).toEqual([[true], [false]]);
    for (let i = 0; i < 50; i++) recent.save({ ...cam, distance: 100 + i });
    expect(Array.from({ length: 16 }, () => recent.back()?.distance)).toEqual(
      Array.from({ length: 16 }, (_, i) => 149 - i),
    );
    expect(recent.back()).toBeUndefined();
    recent.save(cam);
    recent.clear();
    expect(recent.back()).toBeUndefined();
  });
  it("snaps only to the closest forecast station inside the tap radius", () => {
    const peak = { at: [90, 82, 1200] };
    const mid = { at: [61, 81, 980] };
    expect(stationTarget([73, 77], [peak, mid], 25)).toBe(mid.at);
    expect(stationTarget([85, 87], [peak, mid], 25)).toBe(peak.at);
    expect(stationTarget([74, 79], [peak, mid], 10)).toEqual([74, 79]);
  });
  it("keeps the locator north up and reversible on both hills and far ranges", () => {
    for (const start of [
      [-200, 75],
      [6300, -3100],
    ]) {
      const map = footprint(hill, start);
      expect(map.point(0.5, 0.5)).toEqual(hill.center.slice(0, 2));
      const [u, v] = map.fraction(start[0], start[1]);
      expect(Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5))).toBeLessThan(0.5);
      expect(map.point(u, v)[0]).toBeCloseTo(start[0], 6);
      expect(map.point(u, v)[1]).toBeCloseTo(start[1], 6);
      expect(map.point(0.5, 0.25)[1]).toBeGreaterThan(hill.center[1]);
      expect(map.point(0.75, 0.5)[0]).toBeGreaterThan(hill.center[0]);
    }
    expect(footprint({ ...hill, extent: 0 }, [0, 0]).span).toBeGreaterThan(0);
  });
  it("reuses one overview relief across trail switches and refreshes it after a survey or extent change", () => {
    const ctx = {
      createImageData: vi.fn((w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h) })),
      putImageData: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    };
    const tile = { width: 0, height: 0, getContext: () => ctx };
    const bearing = { style: {}, firstElementChild: { style: {} }, toggleAttribute: vi.fn() };
    const mini = locator({ querySelector: () => tile }, bearing, {});
    let reads = 0;
    const region = {
      ...hill,
      height: () => 770 + (++reads % 10),
      stations: [],
      lifts: [],
      runs: [
        ["A", [0, 0, 5, 18]],
        ["B", [10, 10, 15, 20]],
      ],
    };
    mini.update(region, true, "A", true);
    mini.render(cam);
    const baseline = reads;
    expect(baseline).toBeGreaterThan(0);
    for (let i = 0; i < 30; i++) {
      mini.update(region, true, i % 2 ? "A" : "B", true);
      mini.render({ ...cam, yaw: i });
    }
    expect(reads).toBe(baseline);
    expect(ctx.createImageData).toHaveBeenCalledOnce();
    expect(ctx.putImageData).toHaveBeenCalledTimes(31);
    region.height = () => 890;
    mini.update(region, true, "B", true);
    mini.render(cam);
    expect(ctx.createImageData).toHaveBeenCalledTimes(2);
    mini.update(region, true, "", false);
    mini.render({ ...cam, target: [7400, 70, 890] });
    expect(ctx.createImageData).toHaveBeenCalledTimes(3);
    mini.update(region, false, "", true);
    mini.render(cam);
    expect(ctx.createImageData).toHaveBeenCalledTimes(3);
    mini.update(region, true, "", true);
    mini.render(cam);
    expect(ctx.createImageData).toHaveBeenCalledTimes(4);
    mini.dispose();
    expect([tile.width, tile.height]).toEqual([1, 1]);
  });
  it("registers winter grain to separate mapped cuts, without bridging gaps or duplicating points", () => {
    const { data, parts } = swaths([
      [0, 0, 0, 0, 6, 0, 6, 9],
      [51, 51, 47, 52],
    ]);
    expect(data.length).toBe(8 * 7);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({ first: 0, count: 5, lowX: 0, highX: 6, lowY: 0, highY: 9 });
    expect(parts[1].first).toBe(5);
    expect(data.slice(8 + 4, 16)).toEqual(data.slice(16, 20));
    expect(Array.from(data).every(Number.isFinite)).toBe(true);
    expect(
      swaths([
        [260, 260],
        [360, 360, 360, 360],
      ]).parts,
    ).toHaveLength(0);
    expect(swaths([[0, 0, 289, 0]]).parts.map((p: { count: number }) => p.count)).toEqual([96, 1]);
  });
  it("caps a dense resort to one nearby draw, reuses the buffer and releases it on exit", () => {
    const buffer = {},
      vao = {};
    const gl = {
      createVertexArray: () => vao,
      createBuffer: () => buffer,
      bindVertexArray: vi.fn(),
      bindBuffer: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      vertexAttribDivisor: vi.fn(),
      bufferData: vi.fn(),
      bufferSubData: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      depthMask: vi.fn(),
      drawArraysInstanced: vi.fn(),
      deleteBuffer: vi.fn(),
      deleteVertexArray: vi.fn(),
    };
    const detail = snowGrain(gl, () => vi.fn());
    detail.set(Array.from({ length: 100 }, (_, i) => [0, i, 270, i]));
    expect(gl.bufferData.mock.calls[0][1]).toBe(4096 * 8 * Float32Array.BYTES_PER_ELEMENT);
    detail.draw({ eye: [10_000, 2500] });
    expect(gl.drawArraysInstanced).not.toHaveBeenCalled();
    expect(gl.bufferSubData).not.toHaveBeenCalled();
    detail.draw({ eye: [0, 0] });
    expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
    const instances = gl.drawArraysInstanced.mock.calls[0][3];
    expect(instances).toBeGreaterThan(0);
    expect(instances).toBeLessThanOrEqual(4096);
    detail.draw({ eye: [15, 15] });
    expect(gl.bufferSubData).toHaveBeenCalledOnce();
    expect(gl.bufferSubData.mock.calls[0][4]).toBe(8 * instances);
    detail.dispose();
    expect(gl.deleteBuffer).toHaveBeenCalledWith(buffer);
    expect(gl.deleteVertexArray).toHaveBeenCalledWith(vao);
    detail.draw({ eye: [15, 15] });
    expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(2);
  });
});
