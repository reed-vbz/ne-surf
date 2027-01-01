import { clamp, type Lift, type Line, type Survey, type XYZ } from "../components/field/alpine/ride/course";

const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const first = <T>(options: T[], cost: (p: T) => number) =>
  options.reduce((a, b) => (cost(a) <= cost(b) ? a : b));

// Build once from the actual ski survey. A forecast summit can be a separate
// peak, a forecast midpoint can be in the next drainage, and a summit chair
// can load halfway up the hill. None of those is a usable ski-area frame.
export function skiStations(m: Survey, runs: Line[], lifts: Lift[], baseHint: number[]) {
  const pistes = runs.filter((l) => !l.practice);
  const paths = lifts.map(({ start, bottom }) => ({ start, bottom }));
  if (!paths.length) {
    // Surface lifts can locate a hill without being selectable aerial rides.
    for (const [, path] of m.lifts) {
      if (path.length < 4 || path.length % 2) continue;
      const end = (i: number): XYZ => [path[i], path[i + 1], m.height(path[i], path[i + 1])];
      const a = end(0),
        b = end(path.length - 2);
      if (a.every(Number.isFinite) && b.every(Number.isFinite) && Math.abs(a[2] - b[2]) > 1)
        paths.push(a[2] >= b[2] ? { start: a, bottom: b } : { start: b, bottom: a });
    }
  }
  if (!pistes.length && !paths.length) return;
  const high = Math.max(...pistes.map((p) => p.start[2]), ...paths.map((p) => p.start[2]));
  const low = Math.min(...pistes.map((p) => p.end[2]), ...paths.map((p) => p.bottom[2]));
  const relief = high - low;
  if (relief <= 1) return;
  const upper = paths.filter((p) => high - p.start[2] <= clamp(relief * 0.045, 2, 18));
  // Prefer a full chair over a short transfer on the same summit plateau.
  // Keep higher hike-to terrain distinct from a lower lift when it exists.
  const summit = upper.length
    ? first(upper, (p) => high - p.start[2] - (p.start[2] - p.bottom[2]) * 0.024).start
    : first(pistes, (p) => high - p.start[2] - Math.min(p.drop, 120) * 0.012).start;
  const lower = paths.filter((p) => p.bottom[2] - low <= clamp(relief * 0.13, 3, 55));
  const base = lower.length
    ? first(
        lower,
        (p) =>
          (p.bottom[2] - low) * 6 +
          Math.min(distance(baseHint, p.bottom), 400) +
          distance(summit, p.start) * 0.09 -
          (p.start[2] - p.bottom[2]) * 0.28,
      ).bottom
    : first(pistes, (p) => p.end[2] - low + Math.min(distance(baseHint, p.end), 400) * 0.009).end;
  const target = (summit[2] + base[2]) / 2;
  const centre = [(summit[0] + base[0]) / 2, (summit[1] + base[1]) / 2];
  // The ground DEM measures the lot under an indoor slope. Project the
  // midpoint onto the mapped lift instead of following a bump in the lot.
  if (!pistes.length && relief < 4) {
    for (const [, path] of m.lifts) {
      const a = path.slice(0, 2),
        b = path.slice(-2);
      if (Math.min(distance(a, summit) + distance(b, base), distance(b, summit) + distance(a, base)) > 1)
        continue;
      let mid: XYZ | undefined;
      for (let i = 2; i < path.length; i += 2) {
        const x = path[i - 2],
          y = path[i - 1],
          dx = path[i] - x,
          dy = path[i + 1] - y;
        const t = clamp(((centre[0] - x) * dx + (centre[1] - y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        const p: XYZ = [x + t * dx, y + t * dy, m.height(x + t * dx, y + t * dy)];
        if (!mid || distance(p, centre) < distance(mid, centre)) mid = p;
      }
      if (mid) return [summit, mid, base];
    }
  }
  let mid: XYZ | undefined;
  let best = Infinity;
  // Bisect the actual elevation crossing on the run, rather than a line
  // between terminals. Prefer a central open piste over a glade or traverse.
  function consider(a: XYZ, b: XYZ, penalty: number) {
    if ((a[2] - target) * (b[2] - target) > 0) return;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 16; i++) {
      const t = (hi + lo) / 2;
      const x = a[0] + t * (b[0] - a[0]),
        y = a[1] + t * (b[1] - a[1]);
      const z = m.height(x, y);
      if (z < target === b[2] >= a[2]) lo = t;
      else hi = t;
      const cost = distance([x, y], centre) + penalty;
      if (cost < best && Math.abs(z - target) < 0.1) {
        best = cost;
        mid = [x, y, z];
      }
    }
  }
  for (const line of pistes) {
    const penalty =
      (/glade|woods|sous.bo[iy]s/i.test(line.name) ? 135 : 0) +
      (line.length < 90 ? 80 : 0) -
      Math.min(70, line.drop * 0.28);
    for (let i = 1; i < line.path.length; i++) consider(line.path[i - 1], line.path[i], penalty);
  }
  if (!mid) {
    // Partial piste coverage or only a lift survey. Stay on the mapped line.
    for (const [, path] of m.lifts) {
      const p = (i: number): XYZ => [path[i], path[i + 1], m.height(path[i], path[i + 1])];
      for (let i = 2; i + 1 < path.length; i += 2) consider(p(i - 2), p(i), 0);
    }
  }
  if (!mid && pistes.length) {
    mid = first(
      pistes.flatMap((p) => p.path),
      (p) => Math.abs(p[2] - target),
    );
  }
  if (!mid || !(summit[2] > mid[2] && mid[2] > base[2])) return;
  return [summit, mid, base];
}
