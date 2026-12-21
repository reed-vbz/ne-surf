import type { Triple } from "../mountains/mountainData";

// Interpolate only within a strictly ordered three-point profile. No
// extrapolation above the summit or below the published base elevation.
export function estimateAt(levels: Triple, values: Triple, z: number) {
  const [top, mid, base] = levels;
  if (!(top > mid && mid > base && z >= base && z <= top)) return null;
  const upper = z > mid ? 0 : 1;
  const lower = upper + 1;
  const mix = (z - levels[lower]) / (levels[upper] - levels[lower]);
  return values[lower] * (1 - mix) + values[upper] * mix;
}
