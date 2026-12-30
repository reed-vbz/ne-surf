import { rad } from "./geo.mjs";
// Estimate the steepest descent of the sampled surface, not the grade
// along a ski trail. Widen the footprint wherever the regional grid is used.
export function surfaceAt(m, x, y) {
  const interior = Math.max(Math.abs(x), Math.abs(y)) < m.detail.span * 0.409;
  const patch = m.patch;
  const covered = patch && Math.max(Math.abs(x - patch.x), Math.abs(y - patch.y)) < patch.span * 0.378;
  const core = m.core;
  const precise = core && Math.max(Math.abs(x - core.x), Math.abs(y - core.y)) < core.span * 0.39;
  const grid = precise ? core : interior ? m.detail : covered ? patch : m.range;
  const r = Math.max(15, Math.ceil((2 * grid.span) / grid.size));
  const z = (a, b) => m.height(x + a * r, y + b * r);
  const nw = z(-1, 1),
    ne = z(1, 1),
    sw = z(-1, -1),
    se = z(1, -1);
  const dx = (ne + 2 * z(1, 0) + se - nw - 2 * z(-1, 0) - sw) / (8 * r);
  const dy = (nw + 2 * z(0, 1) + ne - sw - 2 * z(0, -1) - se) / (8 * r);
  const slope = Math.atan(Math.hypot(dx, dy)) / rad;
  const degrees = (Math.atan2(-dx, -dy) / rad + 360) % 360;
  const compass = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return {
    at: [x, y, z(0, 0)],
    span: 2 * r,
    slope,
    aspect: slope >= 2 ? compass[Math.round(degrees / 45) % 8] : null,
  };
}
