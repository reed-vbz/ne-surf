import { clamp, type Line, type Lift, type XYZ } from "./course";

// Track space is in local metres with north positive. Keep the axes at
// the same scale on narrow phones and wide displays.
export function mapFrame(lines: Line[], width: number, height: number, terminals: XYZ[] = []) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const path of [...lines.map((line) => line.path), terminals])
    for (const [x, y] of path) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  const x = (minX + maxX) / 2,
    y = (minY + maxY) / 2;
  const scale = Math.min(width / Math.max(80, maxX - minX), height / Math.max(80, maxY - minY)) * 0.83;
  return {
    x,
    y,
    scale,
    span: Math.max(width, height) / scale,
    px: (a: number) => width * 0.5 + (a - x) * scale,
    py: (b: number) => height * 0.5 - (b - y) * scale,
    ground: (u: number, v: number): [number, number] => [
      x + (u - width * 0.5) / scale,
      y - (v - height * 0.5) / scale,
    ],
  };
}

// A second tap cycles through terminals that overlap at this map scale.
export function liftAt(lifts: Lift[], x: number, y: number, reach: number, current?: Lift) {
  const distance = (lift: Lift) => Math.hypot(x - lift.start[0], y - lift.start[1]);
  const close = lifts.filter((l) => distance(l) <= reach).sort((a, b) => distance(a) - distance(b));
  if (!close.length) return null;
  const near = close.filter((l) => distance(l) <= distance(close[0]) + reach * 0.38);
  const index = near.findIndex((l) => l === current);
  return near[(index + 1) % near.length];
}

// A finger needn't hit a vertex. Test the full segment and allow nearby
// overlapping lines to be cycled on repeated taps.
export function trailAt(lines: Line[], x: number, y: number, reach: number, current?: Line) {
  const candidates: { line: Line; distance: number }[] = [];
  for (const line of lines) {
    let best = Infinity;
    for (let i = 1; i < line.path.length; i++) {
      const a = line.path[i - 1],
        b = line.path[i];
      const dx = b[0] - a[0],
        dy = b[1] - a[1];
      const k = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      best = Math.min(best, (x - a[0] - k * dx) ** 2 + (y - a[1] - k * dy) ** 2);
    }
    if (best < reach * reach) candidates.push({ line, distance: Math.sqrt(best) });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.distance - b.distance);
  const close = candidates.filter((p) => p.distance <= candidates[0].distance + reach * 0.26);
  const index = close.findIndex((p) => p.line === current);
  return close[(index + 1) % close.length].line;
}
