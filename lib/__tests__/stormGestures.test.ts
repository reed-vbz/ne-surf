import { describe, expect, it } from "vitest";
import { intent, moveCamera, navigate, type Point, type Camera } from "../../components/storm/gestures";
import { north } from "../../components/storm/model";

const camera = { x: -71.7, y: north(44), zoom: 2 };
const scale = 50;
function location(c: Camera, [x, y]: Point) {
  return [c.x + x / (scale * c.zoom), c.y - y / (scale * c.zoom)];
}
function match(a: number[], b: number[]) {
  expect(a[0]).toBeCloseTo(b[0], 9);
  expect(a[1]).toBeCloseTo(b[1], 9);
}
describe("Storm map touch", () => {
  it("keeps an off-center double tap under the finger", () => {
    const at: Point = [-83, 52],
      after = navigate(camera, scale, at, at, 1.8);
    expect(after.zoom).toBeCloseTo(3.6);
    match(location(camera, at), location(after, at));
  });
  it("holds the stationary finger and tracks a moving pinch midpoint", () => {
    const anchor: Point = [-80, 30];
    const after = moveCamera(camera, scale, [0, 30], [80, 30], anchor);
    expect(after.zoom).toBe(4);
    match(location(camera, anchor), location(after, anchor));
    match(location(camera, [-40, 30]), location(after, [0, 30]));
  });
  it("pans with both fingers together and continues with one finger", () => {
    const a = moveCamera(camera, scale, [-60, 0], [-32, 16], [60, 0]);
    const b = moveCamera(a, scale, [60, 0], [88, 16], [-32, 16]);
    expect(b.zoom).toBeCloseTo(camera.zoom);
    match(location(camera, [0, 0]), location(b, [28, 16]));
    const c = moveCamera(b, scale, [88, 16], [93, 20]);
    match(location(camera, [60, 0]), location(c, [93, 20]));
  });
  it("clamps zoom without shifting the anchor or creating infinite values", () => {
    const at: Point = [40, -24];
    const z = navigate(camera, scale, at, at, 30);
    expect(z.zoom).toBe(12);
    const back = navigate(z, scale, at, at, 0.001);
    expect(back.zoom).toBe(0.7);
    match(location(camera, at), location(back, at));
    const collapsed = moveCamera(camera, scale, [0, 0], [0, 0], [0, 0]);
    expect(collapsed).toEqual(camera);
  });
});

describe("storm map and sheet interaction", () => {
  it("reserves a deliberate downward edge gesture for the sheet", () => {
    expect(intent(1, 3, true)).toBe("tap");
    expect(intent(1, 55, false)).toBe("move");
    expect(intent(1, 55, true)).toBe("pull");
    expect(intent(18, 16, true)).toBe("move");
    expect(intent(1, -55, true)).toBe("move");
  });
});
