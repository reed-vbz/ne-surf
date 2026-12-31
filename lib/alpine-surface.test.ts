import { describe, expect, it, vi } from "vitest";
import { camera, ground, keepClear } from "@/components/field/alpine/geo.mjs";
import { gestureCamera } from "@/components/field/alpine/navigate.mjs";
import { uploadQueue } from "@/components/field/alpine/stream.mjs";
import { ridgeReveal, stillSize } from "@/components/field/alpine/reveal.mjs";
import { addPatch, overlook } from "@/components/field/alpine/ridges.mjs";
import { skylineFrame } from "@/components/field/alpine/load";
import { envelope, elevationLimits } from "@/components/field/alpine/envelope.mjs";
import { joinStart, planSurface, reach, side, strips } from "@/components/field/alpine/mesh.mjs";

type Plan = ReturnType<ReturnType<typeof planSurface>>;
const tiles = (plan: Plan) => {
  const map = new Map<string, number>();
  for (let i = 0; i < 3 * plan.count; i += 3) {
    const [x, y, s] = plan.blocks.subarray(i, i + 3);
    if (!Number.isInteger(Math.log2(s)) || x % (side * s) || y % (side * s)) throw Error("Unregistered tile");
    map.set([x, y, s].join(), s);
  }
  expect(map.size).toBe(plan.count);
  return map;
};
function stepAt(map: Map<string, number>, x: number, y: number) {
  for (let s = 1; s <= 16384; s *= 2) {
    const width = side * s;
    if (map.has([Math.floor(x / width) * width, Math.floor(y / width) * width, s].join())) return s;
  }
  return 0;
}

function tile(size: number, span: number, x = 0, y = 0, base = 710) {
  const bytes = new Uint8Array(size * size * 2);
  for (let i = 0; i < size * size; i++) {
    const height = base + 115 * Math.sin((i % size) * 0.11) + 100 * Math.cos(Math.floor(i / size) * 0.08);
    const n = Math.round(8 * (height + 128));
    bytes[i * 2] = n >> 8;
    bytes[i * 2 + 1] = n & 255;
  }
  return { size, span, x, y, bytes, bounds: envelope(bytes, size) };
}
function scene() {
  // Non-multiple sizes exercise partial final bins and off-centre seams.
  const detail = tile(321, 7200),
    range = tile(497, 56000, 0, 0, 290);
  const model = {
    detail,
    range,
    near: [],
    stations: [],
    height: ground({ detail, range }, detail.bytes, range.bytes),
  };
  addPatch(model, tile(233, 2345, 928, 75, 1137), true);
  addPatch(model, tile(191, 4300, -4325, -2850, 853));
  return model;
}

describe("First neighboring survey", () => {
  it("captures the last unchanged frame only after steering ends, before upload", async () => {
    const paint = vi.fn();
    const copy = vi.fn();
    let steering = false;
    const queue = uploadQueue(() => steering, paint);
    const ready = queue.ready(copy);
    expect(paint).toHaveBeenCalledOnce();
    steering = true;
    expect(queue.frame()).toBe(false);
    expect(copy).not.toHaveBeenCalled();
    steering = false;
    const view = { w: 900 };
    expect(queue.frame(view)).toBe(true);
    expect(copy).toHaveBeenCalledWith(view);
    expect(await ready).toBe(true);
    expect(queue.frame()).toBe(false);
    const stale = queue.ready(copy);
    queue.dispose();
    expect(await stale).toBe(false);
    expect(copy).toHaveBeenCalledOnce();
  });
  it("keeps the temporary still inside the device budget without upscaling", () => {
    expect(stillSize(390, 780, true)).toEqual([390, 780]);
    for (const coarse of [false, true]) {
      const [w, h] = stillSize(3840, 2160, coarse);
      expect(w * h).toBeLessThanOrEqual(coarse ? 825000 : 2260000);
      expect(w / h).toBeCloseTo(16 / 9, 2);
    }
  });
  it("requires matching viewpoints and frees the image on movement or fade completion", () => {
    const fade = { cancel: vi.fn(), onfinish: null as null | (() => void) };
    const image = {
      width: 0,
      height: 0,
      animate: vi.fn(() => fade),
      getContext: () => ({ drawImage: vi.fn() }),
      setAttribute: vi.fn(),
      remove: vi.fn(),
    };
    const surface = {
      width: 2400,
      height: 1500,
      ownerDocument: { createElement: vi.fn(() => image) },
      animate: vi.fn(),
      after: vi.fn(),
    };
    const reveal = ridgeReveal(surface, true);
    const view = { w: 960, h: 600, eye: [0, 0, 100], forward: [1, 0, 0] };
    reveal.capture(null);
    expect(surface.ownerDocument.createElement).not.toHaveBeenCalled();
    reveal.capture(view);
    expect(image.width * image.height).toBeLessThanOrEqual(825000);
    reveal.present({ ...view, forward: [0, 1, 0] });
    expect(surface.after).not.toHaveBeenCalled();
    reveal.capture(view);
    reveal.present(view);
    reveal.present({ ...view });
    expect(surface.after).toHaveBeenCalledOnce();
    expect(image.setAttribute).toHaveBeenCalledWith("aria-hidden", "true");
    reveal.present(null);
    expect(fade.cancel).toHaveBeenCalledOnce();
    expect(image.width * image.height).toBe(1);
    reveal.capture(view);
    reveal.present(view);
    fade.onfinish?.();
    reveal.discard();
    expect(image.remove).toHaveBeenCalledTimes(3);
    expect(image.width * image.height).toBe(1);
  });
});

describe("Survey-anchored mountain rendering", () => {
  it("preserves subpixel skyline registration when a fractional atlas footprint is cropped", () => {
    for (const [left, top, side] of [
      [0.249, 0.845, 1.231],
      [0.985, 0.0002, 1.661],
      [0.75, 0.5, 1.5],
    ]) {
      const width = 160000,
        crop = skylineFrame(left, top, side, width);
      for (const [a, pixel, offset] of [
        [left, crop.x, crop.offset[0]],
        [top, crop.y, crop.offset[1]],
      ]) {
        expect(Number.isInteger(pixel)).toBe(true);
        for (const metres of [-77777, 0, 4301, 65000]) {
          const screen = (0.5 + metres / crop.span + offset) * crop.size;
          const atlas = a * 512 + pixel + (0.5 + metres / width) * side * 512;
          expect(screen).toBeCloseTo(atlas, 9);
        }
      }
    }
  });
  it("reserves one survey for visible, substantial ridges beyond local coverage", () => {
    const view = camera({ target: [0, 0, 1000], yaw: 0, tilt: 10, distance: 3000 }, 1408, 927);
    const peak = (id: string, x: number, y: number, relief = 780, detailed = true) => ({
      id,
      x,
      y,
      at: [x, y, 1320],
      detailed,
      relief,
    });
    const near = [
      peak("local", 0, 810),
      peak("rear", 0, -5300),
      peak("edge", 9000, 2200),
      peak("small", 0, 9000, 36),
      peak("overview", 0, 5500, 810, false),
      peak("first", 0, 5700),
      peak("next", 400, 5100),
    ];
    const mountain = { near, detail: { span: 7000 }, height: () => 200 };
    expect(overlook(mountain, view)).toBe("first");
    expect(overlook(mountain, null)).toBeUndefined();
    expect(overlook({ ...mountain, patch: { key: "previous" } }, view)).toBeUndefined();
    expect(overlook({ ...mountain, height: () => 3100 }, view)).toBeUndefined();
  });
  it("holds incoming surveys while dragging and resumes one at a time on quiet frames", async () => {
    let moving = false;
    const queue = uploadQueue(() => moving);
    expect(queue.ready()).toBe(true);
    moving = true;
    const uploaded: string[] = [];
    const apply = async (name: string) => {
      if (await queue.ready()) uploaded.push(name);
    };
    const all = [apply("ridge"), apply("skyline"), apply("canopy")];
    expect(queue.frame()).toBe(false);
    await Promise.resolve();
    expect(uploaded).toEqual([]);
    moving = false;
    expect(queue.frame()).toBe(true);
    await Promise.resolve();
    expect(uploaded).toEqual(["ridge"]);
    moving = true;
    expect(queue.frame()).toBe(false);
    moving = false;
    expect(queue.frame()).toBe(true);
    expect(queue.frame()).toBe(false);
    await Promise.all(all);
    expect(uploaded).toEqual(["ridge", "skyline", "canopy"]);
    moving = true;
    const late = apply("old resort");
    queue.dispose();
    await late;
    expect(queue.ready()).toBe(false);
    expect(uploaded).not.toContain("old resort");
  });
  it("spaces simultaneous idle decodes and waits through a new gesture", async () => {
    let busy = false,
      draws = 0;
    const queue = uploadQueue(
      () => busy,
      () => ++draws,
    );
    expect(queue.ready()).toBe(true);
    let count = 0;
    const start = async () => {
      if (await queue.ready()) count++;
    };
    const downloads = Promise.all([start(), start()]);
    await Promise.resolve();
    expect(draws).toBeGreaterThan(0);
    expect(count).toBe(0);
    expect(queue.frame()).toBe(true);
    await Promise.resolve();
    expect(count).toBe(1);
    busy = true;
    queue.frame();
    await Promise.resolve();
    expect(count).toBe(1);
    busy = false;
    queue.frame();
    await downloads;
    expect(count).toBe(2);
  });
  it("does not step to a different elevation on first contact, even with a low framed target", () => {
    const m = scene();
    const p = { x: 644, y: 350 };
    for (const offset of [-40, 0, 170]) {
      const cam = { target: [400, 70, m.height(400, 70) + offset], yaw: 97, tilt: 12, distance: 4400 };
      const move = (dx: number) =>
        gestureCamera(
          cam,
          m,
          1408,
          927,
          p,
          { x: p.x + dx, y: p.y },
          cam.yaw,
          cam.distance,
          Math.max(0, offset),
        );
      expect(move(0).target).toEqual(cam.target);
      expect(Math.abs(move(0.001).target[2] - cam.target[2])).toBeLessThan(0.01);
      expect(move(8).target[0]).not.toBe(cam.target[0]);
      expect(move(0).target).toEqual(cam.target);
    }
  });
  it("keeps the lens clear of sharp spurs without jolting at a change of bearing", () => {
    const m = {
      height: (x: number, y: number) =>
        625 + 82 * Math.exp(-(((y + 1050) / 420) ** 2)) * (0.6 + 0.4 * Math.cos(x / 91)),
    };
    const cam = { target: [0, 0, 517], yaw: 0, tilt: 7, distance: 1200 };
    const at = (yaw: number) => keepClear({ ...cam, yaw }, m);
    const heights: number[] = [];
    for (let i = -210; i <= 210; i++) {
      const pose = at(i * 0.1);
      const { eye } = camera(pose, 1024, 747);
      heights.push(pose.target[2]);
      if (eye[2] < m.height(eye[0], eye[1]) + 23) throw Error("Clipped through terrain");
    }
    const jerk = heights.slice(2).map((h, i) => Math.abs(h - 2 * heights[i + 1] + heights[i]));
    expect(Math.max(...jerk)).toBeLessThan(0.04);
    expect(at(360).target[2]).toBeCloseTo(at(0).target[2], 9);
    expect(at(-0.1).target[2]).toBeCloseTo(at(359.9).target[2], 9);
  });
  it("applies the adjacent ridge once at the local survey boundary", () => {
    const layer = (base: number) => ({
      size: 2,
      span: 1000,
      bytes: Uint8Array.from(Array.from({ length: 4 }, () => [4 + base / 32, 0]).flat()),
    });
    const detail = layer(320),
      range = { ...layer(160), span: 28000 };
    const m = {
      detail,
      range,
      stations: [{ at: [458.5, 0, 0] }],
      near: [],
      height: ground({ detail, range }, detail.bytes, range.bytes),
    };
    addPatch(m, { ...layer(960), x: 458.5, y: 0 });
    expect(m.stations[0].at[2]).toBeCloseTo(640, 8);
    expect(m.height(498, 0)).toBe(960);
    expect(m.height(398, 0)).toBe(320);
  });
  it("reuses a single indexed patch with no triangles between rows", () => {
    const indices = strips();
    let count = 0,
      run = 0,
      restarts = 0;
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] === 65535) {
        expect(run).toBe(2 * (side + 1));
        restarts++;
        run = 0;
        continue;
      }
      if (++run < 3) continue;
      const vertex = (n: number) => [n % (side + 1), Math.floor(n / (side + 1))];
      const [[ax, ay], [bx, by], [cx, cy]] = Array.from(indices.subarray(i - 2, i + 1), vertex);
      if (Math.abs((ax - bx) * (cy - by) - (cx - bx) * (ay - by)) !== 1)
        throw Error("Degenerate or nonlocal triangle");
      count++;
    }
    expect(Math.max(...indices.filter((n) => n !== 65535))).toBe((side + 1) ** 2 - 1);
    expect(restarts).toBe(side - 1);
    expect(count).toBe(2 * side * side);
  });
  it("holds the same terrain under overlapping bearings and reuses the instance storage", () => {
    const select = planSurface();
    const view = (yaw: number) => {
      const cam = { target: [0, 0, 1550], yaw, tilt: 10, distance: 6274 };
      const { eye } = camera(cam, 1408, 927);
      return camera({ ...cam, target: [-eye[0], -eye[1], 1550] }, 1408, 927);
    };
    const plan = select(view(101.9), 6274, 56000, 160000, false);
    const storage = plan.blocks,
      first = storage.slice(0, plan.count * 3);
    const a = tiles(plan);
    const b = tiles(select(view(117.9), 6274, 56000, 160000, false));
    let both = 0;
    for (const k of a.keys()) {
      const [x, y, s] = k.split(",").map(Number);
      const other = stepAt(b, x + side * s * 0.5, y + side * s * 0.5);
      if (other) {
        both++;
        if (other !== s) throw Error("Turning resampled a common tile");
      }
    }
    expect(both).toBeGreaterThan(a.size * 0.45);
    const restored = select(view(101.9), 6274, 56000, 160000, false);
    expect(restored.blocks).toBe(storage);
    expect(storage.slice(0, restored.count * 3)).toEqual(first);
  });
  it("keeps the opposite ridge on the same grid as the eye swings around a distant pivot", () => {
    const select = planSurface();
    const slice = (yaw: number) => {
      const view = camera({ target: [0, 0, 1100], distance: 6274, tilt: 10, yaw }, 1408, 927);
      const plan = select(view, 6274, 56000, 160000, false);
      const map = tiles(plan);
      return Array.from({ length: 25 }, (_, i) => {
        const x = 1300 + 1200 * i,
          y = 90;
        const step = stepAt(map, x, y);
        if (!step) throw Error("Missing ridge");
        const r = Math.min(
          Math.hypot(x - view.eye[0], y - view.eye[1], plan.floor),
          Math.hypot(x, y, plan.stableFloor),
        );
        return [step, r / (step * plan.reach)];
      });
    };
    const first = slice(65);
    expect(new Set(first.map(([step]) => step)).size).toBeGreaterThanOrEqual(3);
    for (const angle of [80, 90, 112, 120]) expect(slice(angle)).toEqual(first);
  });
  it("includes bilinear samples on both sides of each local and regional blend", () => {
    const m = scene(),
      span = new Float64Array(2);
    for (let j = -92; j <= 80; j++) {
      const x = 60.3 * j;
      for (const y of [-3410, -2923, 135, 614, 1083, 3214]) {
        const r = j % 3 ? 8 : 128;
        if (!elevationLimits(span, m, x, y, r)) throw Error("Missing survey footprint");
        for (const u of [-r, 0, r])
          for (const v of [-r, 0, r]) {
            const z = m.height(x + u, y + v);
            if (z < span[0] || z > span[1]) throw Error("Lost height at " + [x, y, r, u, v, z, span].join());
          }
      }
    }
    expect(elevationLimits(span, m, 23000, 0, 128)).toBe(false);
  });
  it.each([
    [390, 780, 24, 19, 1],
    [844, 320, 450, 79, 1.8],
    [1408, 927, 6274, 10, 1],
    [1366, 630, 1239, 10, 1.6],
    [2880, 510, 4400, 16, 1],
    [320, 255, 1050, 34, 1],
  ])("bounds work and joins levels without cracks at %i × %i", (w, h, distance, tilt, scale) => {
    const m = scene(),
      select = planSurface();
    const mobile = w < 900;
    let seams = 0,
      visible = 0,
      clipped = 0;
    for (const yaw of [0, 39, 101.9, 213, 299]) {
      const target = [800, 65, m.height(800, 65)];
      const v = camera({ target, tilt, yaw, distance, scale }, w, h);
      const full = select(v, distance, 56000, 160000, mobile).count;
      const plan = select(v, distance, 56000, 160000, mobile, m);
      expect(plan.count).toBeLessThanOrEqual(full);
      expect(plan.count).toBeLessThan(mobile ? 1800 : 3200);
      expect(plan.reach).toBe(reach(v, mobile));
      clipped += full - plan.count;
      const map = tiles(plan);
      for (const key of map.keys()) {
        const [x, y, s] = key.split(",").map(Number),
          l = s * side;
        for (const [a, b] of [
          [-1, 0],
          [0, 1],
          [1, 0],
          [0, -1],
        ]) {
          const u = x + (a + 1) * l * 0.5,
            vv = y + (b + 1) * l * 0.5;
          const next = stepAt(map, u + a * 0.5, vv + b * 0.5);
          if (next <= s) continue;
          if (next !== 2 * s) throw Error("A patch skipped a grid level");
          // Entire edge must be collapsed on the fine side and unchanged
          // on the coarse one. Only the same world vertices can meet.
          for (let j = -side / 2; j <= side / 2; j++) {
            const px = u + b * j * s,
              py = vv + a * j * s;
            const r = Math.min(
              Math.hypot(px - v.eye[0], py - v.eye[1], plan.floor),
              Math.hypot(px, py, plan.stableFloor),
            );
            const k = r / (plan.reach * s);
            if (k < 2 - 1e-6 || k > 2 * joinStart + 1e-6) throw Error("Unstitched edge");
          }
          seams++;
        }
      }
      for (let i = -36; i <= 36; i++)
        for (let j = -36; j <= 36; j++) {
          const x = target[0] + distance * i * 0.034,
            y = target[1] + distance * j * 0.034;
          const [u, vv, z] = v.project([x, y, m.height(x, y)]);
          if (u < 0 || u >= w || vv < 0 || vv >= h || z < 8) continue;
          if (!stepAt(map, x, y)) throw Error("Visible terrain culled at " + [x, y, yaw]);
          visible++;
        }
    }
    expect(seams).toBeGreaterThan(15);
    expect(visible).toBeGreaterThan(10);
    expect(clipped).toBeGreaterThan(0);
  });
});
