import { clamp, mix, type Course, type Survey, type XYZ } from "./course";
import { add, cross, unit, type View } from "./gl";

// A preview has a separate clock from the rider. Scrubbing or replaying
// a flight can never advance the race, claim a gate, or generate a score.
export class Flight {
  playing: boolean;
  distance = 0;
  rate = 1;
  readonly duration: number;
  constructor(
    readonly course: Course,
    reducedMotion: boolean,
  ) {
    this.playing = !reducedMotion;
    this.duration = clamp(course.line.length / 27, 6, 85);
  }
  get end() {
    return this.distance >= this.course.line.length;
  }
  toggle() {
    if (this.end) this.distance = 0;
    this.playing = !this.playing;
  }
  seek(ratio: number) {
    this.distance = clamp(ratio, 0, 1) * this.course.line.length;
    this.playing = false;
  }
  update(dt: number) {
    if (!this.playing) return;
    const length = this.course.line.length;
    this.distance = Math.min(
      length,
      this.distance + (length * this.rate * clamp(dt, 0, 0.12)) / this.duration,
    );
    if (this.end) this.playing = false;
  }
}

// A deterministic survey-space rail. A scrub and a real-time pass over the
// same place have the same camera. Look through bends rather than turning
// abruptly at each knot. Check clearance along the whole sight line.
export function overhead(c: Course, m: Survey, s: number, w: number, h: number): View {
  const reach = clamp(c.line.length * 0.18, 9, 40);
  const p = c.sample(s);
  const a = c.sample(s - reach * 0.69),
    b = c.sample(s + reach * 1.13);
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const yaw = Math.hypot(dx, dy) < 0.5 ? Math.atan2(p.dx, p.dy) : Math.atan2(dx, dy);
  const back = 0.78 * reach,
    rise = 0.79 * reach + 10;
  const slope = clamp((a.z - b.z) / Math.max(2, Math.hypot(dx, dy)), -0.2, 0.9);
  const fx = Math.sin(yaw),
    fy = Math.cos(yaw);
  const x = p.x - fx * back,
    y = p.y - fy * back;
  let z = p.z + rise + slope * back;
  for (let i = 2; i <= 6; i++) {
    const t = i / 6;
    z = Math.max(z, p.z + (m.height(mix(p.x, x, t), mix(p.y, y, t)) - p.z) / t + 16);
  }
  const pitch = Math.atan2(z - p.z, back) - (w < h ? 0.2 : 0.16);
  const right: XYZ = [fy, -fx, 0];
  const forward: XYZ = [fx * Math.cos(pitch), fy * Math.cos(pitch), -Math.sin(pitch)];
  return {
    w,
    h,
    eye: [x, y, z],
    forward,
    right,
    up: unit(cross(right, forward)),
    f: h * (w < h ? 0.66 : 0.88),
    off: h * 0.45,
  };
}

export function blendView(a: View, b: View, t: number) {
  const blend = (v: XYZ, w: XYZ) => add(add([0, 0, 0], v, 1 - t), w, t);
  const forward = unit(blend(a.forward, b.forward));
  const up = unit(cross(blend(a.right, b.right), forward));
  return {
    ...b,
    forward,
    up,
    right: unit(cross(forward, up)),
    eye: blend(a.eye, b.eye),
    f: mix(a.f, b.f, t),
    off: mix(a.off, b.off, t),
  };
}
