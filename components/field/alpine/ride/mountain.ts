import { clamp, courseFor, mix, turn, type Course, type Line, type Sample, type Survey } from "./course";
import { Descents, sectionAt } from "./descent";

// Survey-space metres. Index complete segments (including the middles of
// long crossing runs), independent of which trail was selected at the top.
const CELL = 32;
const cell = (v: number) => Math.floor(v / CELL);
const key = (x: number, y: number) => x * 65536 + y;
type Segment = { line: Line; i: number };
type Match = { line: Line; s: number; offset: number; gap: number; alignment: number };
const bearing = (p: Sample) => Math.atan2(p.dx, p.dy);
export class Mountain {
  private grid = new Map<number, Segment[]>();
  private cache = new Map<Line, Course>();
  readonly limit: number;
  readonly descents: Descents;

  constructor(
    readonly model: Survey,
    readonly lines: Line[],
  ) {
    let extent = 0;
    for (const line of lines) {
      for (let i = 1; i < line.path.length; i++) {
        const [x, y] = line.path[i - 1],
          [u, v] = line.path[i];
        const segment = { line, i };
        extent = Math.max(extent, Math.abs(x), Math.abs(y), Math.abs(u), Math.abs(v));
        for (let j = cell(Math.min(x, u)); j <= cell(Math.max(x, u)); j++)
          for (let k = cell(Math.min(y, v)); k <= cell(Math.max(y, v)); k++) {
            const id = key(j, k);
            const list = this.grid.get(id);
            if (list) list.push(segment);
            else this.grid.set(id, [segment]);
          }
      }
    }
    this.descents = new Descents(this);
    for (const { start, bottom } of this.descents.lifts)
      extent = Math.max(
        extent,
        Math.abs(start[0]),
        Math.abs(start[1]),
        Math.abs(bottom[0]),
        Math.abs(bottom[1]),
      );
    this.limit = Math.max(extent + 180, model.detail.span * 0.49);
  }

  course(line: Line) {
    let value = this.cache.get(line);
    if (!value) {
      value = courseFor(line, this.model, this.lines);
      if (this.cache.size >= 6) this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(line, value);
    return value;
  }

  // Searching a small local rectangle keeps work tied to the visible
  // junction. The map can reuse it for a moving, heading-up trail guide.
  visit(x: number, y: number, radius: number, visit: (s: Segment) => void) {
    for (let i = cell(x - radius); i <= cell(x + radius); i++)
      for (let j = cell(y - radius); j <= cell(y + radius); j++) {
        const bucket = this.grid.get(key(i, j));
        if (bucket) for (const segment of bucket) visit(segment);
      }
  }

  nearest(p: Sample, prefer?: Line, avoid?: Line, radius = 18, along?: number): Match | null {
    let result: Match | null = null;
    let best = Infinity;
    const consider = (line: Line, i: number) => {
      if (line === avoid) return;
      const a = line.path[i - 1],
        b = line.path[i];
      const x = p.x - a[0],
        y = p.y - a[1];
      const dx = b[0] - a[0],
        dy = b[1] - a[1];
      const sq = dx * dx + dy * dy;
      if (sq < 0.000001) return;
      const t = clamp((x * dx + y * dy) / sq, 0, 1);
      const gap = Math.hypot(x - dx * t, y - dy * t);
      if (gap > radius) return;
      const len = Math.sqrt(sq);
      const alignment = (p.dx * dx + p.dy * dy) / len;
      const s = ((i - 1 + t) * line.length) / (line.path.length - 1);
      // At a crossing the through trail should keep its name until the
      // rider takes a different bearing, or gets clear of the junction.
      const rank = gap + 3.4 * (1 - alignment) - (line === prefer ? 1.6 : 0);
      if (rank >= best) return;
      best = rank;
      result = { line, s, offset: (x * dy - y * dx) / len, gap, alignment };
    };
    // The combined route is not in the resort index. Compare the small
    // section around the skier to the real alternatives. Searching the whole
    // descent could jump to a different switchback at the same intersection.
    if (prefer && along !== undefined) {
      const step = prefer.length / (prefer.path.length - 1);
      const a = Math.max(1, Math.floor((along - radius) / step));
      const b = Math.min(prefer.path.length - 1, Math.ceil((along + radius) / step) + 1);
      for (let i = a; i <= b; i++) consider(prefer, i);
    }
    this.visit(p.x, p.y, radius, ({ line, i }) => consider(line, i));
    return result;
  }
}

// Continuous Explore simulation. The trail is an optional guide for a
// neutral stick. A carve uses world-space velocity, and a neutral rider
// can ease back into the guide. Changing trails never teleports the skier.
export class Glide {
  position: Sample;
  s: number;
  offset = 0;
  gap = 0;
  bank = 0;
  full: boolean;
  private guided = true;
  private blend?: { x: number; y: number; yaw: number; length: number; left: number };
  private heading: number;
  private seeking = 0;
  private settle = 0;
  private intent = 0;
  private steeringArc = 0;
  private traverse = false;
  private origin = 0;
  private check = 0;
  private previous: Line | undefined;
  private lastS: number;
  private startZ: number;

  constructor(
    readonly mountain: Mountain,
    public course: Course,
    start: number,
  ) {
    this.lastS = this.s = start;
    this.position = course.sample(start);
    this.heading = bearing(this.position);
    this.startZ = this.position.z;
    this.full = start === 0 && !(course.descent && "kind" in course.descent.start);
  }

  get vertical() {
    return Math.max(0, this.startZ - this.position.z);
  }

  get onTrail() {
    return this.gap <= this.course.width + 1.5;
  }

  private join(line: Line, s: number) {
    this.full = false;
    this.guided = false;
    this.blend = undefined;
    this.previous = sectionAt(this.course, this.s)?.line ?? this.course.line;
    this.traverse = false;
    this.steeringArc = 0;
    this.course = this.mountain.descents.course(line);
    this.lastS = this.s = s;
    this.settle = 0.65;
    const v = this.course.sample(s);
    this.gap = Math.hypot(this.position.x - v.x, this.position.y - v.y);
    this.offset = (this.position.x - v.x) * v.dy - (this.position.y - v.y) * v.dx;
  }

  follow(line: Line) {
    this.join(line, 0);
    this.seeking = 1.25;
    this.intent = 0;
  }

  private match(radius = 18, avoid?: Line) {
    const { course, s } = this;
    return this.mountain.nearest(this.position, course.line, avoid, radius, course.descent ? s : undefined);
  }

  // An explicit recovery action only. Never award a timed run after a reset.
  recover() {
    this.full = false;
    const near = this.match(90);
    if (near && near.line !== this.course.line) this.join(near.line, near.s);
    this.lastS = this.s = clamp(near?.s ?? this.s, 0, Math.max(0, this.course.line.length - 4));
    this.guided = true;
    this.blend = undefined;
    this.traverse = false;
    this.position = this.course.sample(this.s);
    this.heading = bearing(this.position);
    this.offset = this.gap = this.bank = this.seeking = this.settle = this.intent = this.check = 0;
  }

  move(dt: number, speed: number, steer: number, lean: number, airborne: boolean, board: boolean) {
    const p = this.position;
    const c = this.course;
    const distance = speed * Math.cos(p.slope) * dt;
    const manual = Math.abs(steer) > 0.025;
    if (manual && !airborne) {
      if (!this.intent) {
        this.origin = this.heading;
        this.steeringArc = 0;
      }
      this.guided = false;
      this.blend = undefined;
      this.seeking = 0;
      this.intent = 0.33;
    } else this.intent = Math.max(0, this.intent - dt);
    if (this.guided) {
      this.lastS = this.s = Math.min(c.line.length, this.s + distance);
      this.position = c.sample(this.s);
      this.heading = bearing(this.position);
      const blend = this.blend;
      if (blend) {
        // Decay the remaining position and heading error over snow distance.
        // A stopped rider stays put. New steering interrupts immediately.
        blend.left = Math.max(0, blend.left - distance);
        const t = blend.left / blend.length;
        const f = t * t * (3 - 2 * t);
        const q = this.position;
        q.x += blend.x * f;
        q.y += blend.y * f;
        q.z = this.mountain.model.height(q.x, q.y);
        this.heading += blend.yaw * f;
        q.dx = Math.sin(this.heading);
        q.dy = Math.cos(this.heading);
        this.gap = Math.hypot(blend.x, blend.y) * f;
        this.offset = (blend.x * q.dy - blend.y * q.dx) * f;
        this.bank = f ? this.bank * Math.exp(-dt * 9) : 0;
        if (!f) this.blend = undefined;
      }
      return this.s >= c.line.length;
    }

    const m = this.mountain.model;
    const reach = clamp(speed * 0.7 + 5, 7, 20);
    const target = c.sample(this.s + reach);
    // A committed turn is a request to traverse. Do not pull the rider
    // back to the old centerline the moment they release the stick.
    const crossing = turn(bearing(target), this.heading);
    // A hairpin moves the look-ahead target across the slope even after a
    // short tap. Only count the turn the rider made, never the guide's
    // correction after lifting their thumb, as intent to leave the route.
    if (
      this.intent &&
      Math.abs(this.steeringArc) > Math.PI / 6 &&
      this.gap > 1 &&
      Math.abs(crossing) > 0.81 &&
      Math.sin(crossing) * this.offset > 0
    )
      this.traverse = true;
    if (
      this.traverse &&
      Math.abs(crossing) < 0.44 &&
      this.gap < c.width &&
      Math.sin(crossing) * this.offset <= 0
    )
      this.traverse = false;
    const near = (!this.traverse && this.gap < c.width + 3) || this.seeking > 0;
    const toLine = Math.atan2(target.x - p.x, target.y - p.y);
    // Sample a short, terrain-locked fall line outside the groomed corridor.
    // Suppress oscillation over quantized elevation steps and on flat snow.
    let goal = toLine;
    if (!near) {
      const gx = m.height(p.x - 5, p.y) - m.height(p.x + 5, p.y);
      const gy = m.height(p.x, p.y - 5) - m.height(p.x, p.y + 5);
      goal = Math.hypot(gx, gy) > 0.42 ? Math.atan2(gx, gy) : this.heading;
    }
    const turnRate = (board ? 1.42 : 1.62) * clamp(1.27 - speed * 0.021, 0.68, 1.1);
    const catchUp = near ? (this.seeking > 0 ? 4.8 : 3.35) : 0.74;
    const neutral = (1 - clamp(this.intent / 0.33, 0, 1)) * (1 - Math.abs(lean));
    const guide = clamp(turn(this.heading, goal) * catchUp, -2.1, 2.1);
    // A held key or thumb maintains an across-slope traverse instead of
    // spinning in circles. Releasing and carving again starts a new arc.
    const arc = turn(this.origin, this.heading) * Math.sign(lean);
    const control = 1 - clamp((arc - 0.98) / 0.53, 0, 1);
    const userRate = lean * turnRate * control;
    const rate = (userRate + guide * neutral) * (airborne ? 0.08 : 1);
    this.bank = mix(this.bank, clamp(rate / 1.55, -1, 1), 1 - Math.exp(-dt * 9));
    const travel = dt * clamp(speed * 0.5, 0, 1);
    if (this.intent && !airborne) this.steeringArc += userRate * travel;
    this.heading += rate * travel;
    const dx = Math.sin(this.heading),
      dy = Math.cos(this.heading);
    const x = p.x + dx * distance,
      y = p.y + dy * distance;
    const z = m.height(x, y);
    const pitch = Math.atan2(m.height(x - dx * 3, y - dy * 3) - m.height(x + dx * 3, y + dy * 3), 6);
    this.position = { x, y, z, dx, dy, slope: mix(p.slope, clamp(pitch, -0.52, 1.1), 1 - Math.exp(-dt * 9)) };
    if (Math.max(Math.abs(x), Math.abs(y)) >= this.mountain.limit) {
      this.full = false;
      return true;
    }

    this.seeking = Math.max(0, this.seeking - dt);
    this.settle = Math.max(0, this.settle - dt);
    this.check -= dt;
    if (this.check <= 0) {
      this.check = 0.045;
      const match = this.match(18, this.settle > 0 ? this.previous : undefined);
      if (
        match &&
        match.line !== c.line &&
        this.seeking <= 0 &&
        match.gap <= 9 &&
        match.alignment > -0.16 &&
        match.line.length - match.s > 1
      ) {
        this.join(match.line, match.s);
        return false;
      }
      if (match?.line === c.line) {
        this.s = match.s;
        this.gap = match.gap;
        this.offset = match.offset;
        if (this.s - this.lastS > 4 || this.gap > c.width + 2) this.full = false;
        this.lastS = this.s;
        // A small correction must not disable downhill assistance for the
        // rest of the mountain. Rejoin only after the turn is over and the
        // rider is already pointing along the piste, never during a traverse.
        if (!this.intent && !this.traverse && !this.seeking && !airborne && this.gap < c.width) {
          const centre = c.sample(this.s);
          const yaw = turn(bearing(centre), this.heading);
          const dx = x - centre.x,
            dy = y - centre.y;
          const gap = Math.hypot(dx, dy);
          // The index follows surveyed corners while the camera guide rounds
          // them. Allow that small difference only if the raw match is
          // inside the piste and we are already pointing downhill.
          if (gap < c.width + 2 && Math.abs(yaw) < 0.65) {
            const length = Math.max(10, gap * 7);
            this.blend = { x: dx, y: dy, yaw, length, left: length };
            this.guided = true;
          }
        }
      } else {
        const where = c.sample(this.s);
        this.gap = Math.hypot(x - where.x, y - where.y);
        if (this.gap > c.width + 2) this.full = false;
      }
    }
    // Cross the finish plane, even a few metres either side of a trail sign.
    // A deliberate turn can always peel off before reaching the line.
    if (this.s > c.line.length - 3 && this.gap < c.width + 2) {
      const end = c.points.at(-1)!;
      if ((x - end.x) * end.dx + (y - end.y) * end.dy >= -0.08 && !manual) {
        this.s = c.line.length;
        return true;
      }
    }
    return false;
  }
}
