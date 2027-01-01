import { clamp, mix, type Course, type Sample, type Survey, type XYZ } from "./course";

export const UNLOAD_SECONDS = 3.65;
const APPROACH = 1.15;
const SPEED = 2.4;
const smooth = (v: number) => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};

// The chair travels on the incoming cable. The downhill may run almost
// directly back underneath it. Leave on the outside of the bullwheel and
// curve onto the first playable sample rather than spinning on the spot.
export function prepareUnload(m: Survey, course: Course) {
  const lift = course.descent?.start;
  if (!lift || !("kind" in lift)) return;
  const [x, y, z] = lift.start;
  const raw = m.lifts[lift.index][1];
  const step = Math.hypot(raw[0] - x, raw[1] - y) < 0.25 ? 2 : -2;
  let dx = 0,
    dy = 0;
  for (let i = step > 0 ? 2 : raw.length - 4; i >= 0 && i < raw.length; i += step) {
    dx = x - raw[i];
    dy = y - raw[i + 1];
    const length = Math.hypot(dx, dy);
    if (length < 0.25) continue;
    dx /= length;
    dy /= length;
    break;
  }
  const end = course.sample(0);
  const side = (end.x - x) * dy - (end.y - y) * dx < 0 ? -1 : 1;
  const cabin = lift.kind !== "Chairlift";
  const gap = cabin ? 2.34 : 1.78;
  const u = x + side * gap * dy,
    v = y - side * gap * dx;
  // A terminal can straddle steep rock. Seat the horizontal cabin floor
  // above its entire footprint. A short ramp meets the unmodified DEM.
  let platform = m.height(u, v);
  if (cabin) {
    for (const f of [-1.6, 0, 0.8])
      for (const r of [-1.24, 0, 1.24])
        platform = Math.max(platform, m.height(u + f * dx + r * dy, v + f * dy - r * dx) + 0.11);
  }
  const ramp: XYZ[] = [];
  const station = { x, y, z, dx, dy, side, gap, cabin, index: lift.index, platform, ramp };
  const bend = 1 - clamp(((end.x - u) * dx) / 12 + ((end.y - v) * dy) / 12, -1, 1);
  const outward = side * (0.35 + 3.6 * bend);
  // A quartic curve matches both tangents, including diagonal side exits.
  // Tabulate arc length once per lift selection so the rider moves at a
  // consistent speed through tight U turns, independent of frame rate.
  const along = 3.1 + 1.15 * bend;
  const arc = [{ x: u, y: v, s: 0 }];
  for (let i = 1; i <= 48; i++) {
    const t = i / 48,
      a = 1 - t;
    const coord = (p: number, q: number, axis: number, right: number, tail: number) =>
      a ** 4 * p +
      4 * t * a ** 3 * (p + axis * along) +
      6 * t * t * a * a * (0.5 * (p + q) + axis * along + right * outward) +
      4 * t ** 3 * a * (q - tail * 3) +
      t ** 4 * q;
    const px = coord(u, end.x, dx, dy, end.dx);
    const py = coord(v, end.y, dy, -dx, end.dy);
    const last = arc[i - 1];
    arc.push({ x: px, y: py, s: last.s + Math.hypot(px - last.x, py - last.y) });
  }
  const length = arc[arc.length - 1].s;
  // Retain the widest part of the turn for the static snow and tree mask.
  // A straight top-to-course cut can put a tree on the outside of a U-turn.
  const deviation = (p: (typeof arc)[number]) => Math.abs((p.x - x) * (end.y - y) - (p.y - y) * (end.x - x));
  const turn = arc.reduce((a, b) => (deviation(a) > deviation(b) ? a : b));
  const rampLength = Math.min(length * 0.75, 6);
  const deck = (s: number) => (cabin ? 1 - smooth((s - 0.5) / (rampLength - 0.5)) : 0);
  const snow = (x: number, y: number, s: number) => {
    const ground = m.height(x, y);
    return ground + Math.max(0, platform - ground) * deck(s);
  };
  if (cabin) {
    for (const p of arc) {
      ramp.push([p.x, p.y, snow(p.x, p.y, p.s)]);
      if (p.s >= rampLength) break;
    }
  }
  const follow = UNLOAD_SECONDS - APPROACH;
  function at(time: number) {
    const progress = clamp(time / UNLOAD_SECONDS, 0, 1);
    const t = clamp((time - APPROACH) / follow, 0, 1);
    const seated = cabin ? 0 : 1 - smooth((time - 0.76) / 0.65);
    const liftBar = smooth((time - 0.08) / 0.8);
    const cable = SPEED * (time - APPROACH);
    let p: Sample;
    if (time <= APPROACH) {
      const px = u + cable * dx,
        py = v + cable * dy;
      const height = m.height(px, py);
      const rise = (cabin ? 0.36 : 0.82) * (1 - smooth(time / APPROACH));
      p = { x: px, y: py, z: Math.max(height, platform + cable * 0.12) + rise, dx, dy, slope: 0 };
    } else {
      const s = SPEED * follow * t + (length - SPEED * follow) * smooth(t);
      let k = 1;
      while (k < arc.length - 1 && arc[k].s < s) k++;
      const a = arc[k - 1],
        b = arc[k];
      const f = clamp((s - a.s) / Math.max(0.0001, b.s - a.s), 0, 1);
      const px = mix(a.x, b.x, f),
        py = mix(a.y, b.y, f);
      const prev = arc[Math.max(0, k - 2)],
        next = arc[Math.min(arc.length - 1, k + 1)];
      const tx = mix(b.x - prev.x, next.x - a.x, f);
      const ty = mix(b.y - prev.y, next.y - a.y, f);
      const d = Math.hypot(tx, ty) || 1;
      const slope = Math.atan(
        snow(px - (tx / d) * 0.5, py - (ty / d) * 0.5, s - 0.5) -
          snow(px + (tx / d) * 0.5, py + (ty / d) * 0.5, s + 0.5),
      );
      p = { x: px, y: py, z: snow(px, py, s), dx: tx / d, dy: ty / d, slope };
      if (t === 1) p = end;
    }
    return { p, station, progress, seated, liftBar, cable };
  }
  return { at, station, turn };
}

export type Departure = ReturnType<NonNullable<ReturnType<typeof prepareUnload>>["at"]>;

// One compact mask for the terrain, trees, shadows and terminal buildings.
// Each segment stores its origin and delta in local metres. Derive it only
// when the route changes, never from the viewer or moving athlete.
export function landingStrip(course: Course, turn?: { x: number; y: number }) {
  const entry = course.descent?.start;
  const a = course.sample(0);
  const lift = entry && "kind" in entry ? entry : undefined;
  const start = lift ? { x: lift.start[0], y: lift.start[1] } : a;
  const path = lift
    ? [start, turn ?? start, a, course.sample(12), course.sample(24)]
    : [start, course.sample(9), course.sample(18), course.sample(27), course.sample(36)];
  const exit = new Float32Array(20);
  exit.set([start.x, start.y, lift ? 8.6 : 4.7, lift ? 4.5 : 3.4]);
  for (let j = 1; j < path.length; j++) {
    const p = path[j - 1],
      q = path[j];
    exit.set([p.x, p.y, q.x - p.x, q.y - p.y], 4 * j);
  }
  return exit;
}
