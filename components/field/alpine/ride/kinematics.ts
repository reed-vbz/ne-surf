import { type XYZ, clamp } from "./course";
import { add, cross, sub } from "./gl";

// Solve the circle where two spheres intersect in binding space, in metres.
// The bend vector is a direction (knee forward or elbow out), not a point.
// Clamp the end to the reach of the limb so a far grip cannot stretch a sleeve.
export function solveLimb(start: XYZ, target: XYZ, bend: XYZ, upper: number, lower: number) {
  const delta = sub(target, start);
  const length = Math.hypot(...delta);
  const axis: XYZ = length < 1e-7 ? [0, 0, -1] : [delta[0] / length, delta[1] / length, delta[2] / length];
  const reach = clamp(length, Math.abs(upper - lower) + 1e-5, upper + lower - 1e-5);
  let across = cross(cross(axis, bend), axis);
  let span = Math.hypot(...across);
  if (span < 1e-6) {
    across = cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    span = Math.hypot(...across);
  }
  const along = (reach * reach + upper * upper - lower * lower) / (2 * reach);
  const radius = Math.sqrt(Math.max(0, upper * upper - along * along));
  return {
    joint: add(add(start, axis, along), across, radius / span),
    end: add(start, axis, reach),
  };
}
