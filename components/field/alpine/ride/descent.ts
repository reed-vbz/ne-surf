import airlifts from "./airlifts.json";
import {
  clamp,
  courseFor,
  idFor,
  mix,
  type Course,
  type Leg,
  type Lift,
  type Line,
  type Start,
  type Survey,
  type XYZ,
} from "./course";
import type { Mountain } from "./mountain";

const kinds = { C: "Chairlift", G: "Gondola", T: "Cable car" } as const;
const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// The lift index is generated from the same matched terminal pairs as the
// aerial models. It never includes a surface tow, tube carpet or guessed peak.
export function liftTops(m: Survey, codes: string = (airlifts as Record<string, string>)[m.id] ?? "") {
  const lifts: Lift[] = [];
  for (let index = 0; index < codes.length; index++) {
    const kind = kinds[codes[index] as keyof typeof kinds];
    const lift = m.lifts[index];
    if (!kind || !lift) continue;
    const [name, path] = lift;
    if (path.length < 4 || path.length % 2) continue;
    const point = (i: number): XYZ => [path[i], path[i + 1], m.height(path[i], path[i + 1])];
    const a = point(0),
      b = point(path.length - 2);
    if (!a.every(Number.isFinite) || !b.every(Number.isFinite) || gap(a, b) < 1) continue;
    const [start, bottom] = a[2] >= b[2] ? [a, b] : [b, a];
    // Catalog trail keys have at most seven digits. Keep this eight-character
    // share key stable when an elevation tile refines or a cable is reversed.
    const key = "l" + idFor(name, [a, b]).padStart(7, "0");
    const label = name.trim() || kind + " " + (index + 1);
    if (!lifts.some((l) => l.key === key)) lifts.push({ label, kind, key, index, start, bottom });
  }
  for (const lift of lifts) {
    if (lifts.filter((l) => l.label === lift.label).length > 1)
      for (const other of lifts.filter((l) => l.label === lift.label))
        other.label += " · " + (other.index + 1);
  }
  return lifts.sort((a, b) => b.start[2] - a.start[2] || a.index - b.index);
}

// Explicit shared links and the inspected trail keep their own starts. The
// general Ride action means the summit terminal, or the highest aerial when
// the last pitch is a hike. Never substitute a tower for a named trail.
export function rideStart(
  summit: number[],
  lifts: Lift[],
  lines: Line[],
  top: Line,
  key?: string,
  selected?: string | null,
  part = 0,
): Start {
  const choice = key
    ? (lines.find((l) => l.key === key) ?? lifts.find((l) => l.key === key))
    : lines.find((l) => l.name === selected && l.part === part);
  if (choice && key !== "1") return choice;
  return lifts.find((l) => gap(l.start, summit) < 1) ?? lifts[0] ?? top;
}

type Entry = { line: Line; i: number; distance: number };
type Link = { next: Entry; penalty: number; end: XYZ };
const stem = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(upper|middle|lower|haut|bas|haute|basse)\b/g, "")
    .trim();

// Leg offsets are measured along the same descent as the rider and flyover.
export function sectionAt(c: Course, s: number) {
  const legs = c.descent?.legs;
  if (!legs) return;
  let i = legs.length - 1;
  while (i > 0 && legs[i].at > s) i--;
  return legs[i];
}

// Only calculate continuations when a rider opens a mountain. Strictly
// descending endpoints make the graph acyclic, even with two-way traverses.
// Share tails between starts, never rescan the resort on each animation frame.
export class Descents {
  readonly lifts: Lift[];
  private readonly floor: number;
  private readonly relief: number;
  private readonly hasExit: boolean;
  private readonly bases: XYZ[];
  private readonly terminals: XYZ[];
  private readonly practiceBase?: XYZ;
  private tails = new Map<Line, Link | null>();
  private routes = new Map<Start, Course>();

  constructor(
    private readonly hill: Mountain,
    lifts = liftTops(hill.model),
  ) {
    this.lifts = lifts;
    const runs = hill.lines.filter((l) => !l.practice);
    this.terminals = lifts.map((l) => l.bottom);
    // Smaller hills can be served entirely by surface lifts. Their loading
    // areas are useful finishes when the piste survey corroborates them.
    // Only the matching aerial index above can provide a selectable start.
    for (const [index, [, path]] of hill.model.lifts.entries()) {
      if (path.length < 4 || path.length % 2 || lifts.some((l) => l.index === index)) continue;
      const point = (i: number): XYZ => [path[i], path[i + 1], hill.model.height(path[i], path[i + 1])];
      const a = point(0),
        b = point(path.length - 2);
      if (!a.every(Number.isFinite) || !b.every(Number.isFinite) || Math.abs(a[2] - b[2]) < 4) continue;
      const base = a[2] < b[2] ? a : b;
      if (runs.some((l) => gap(l.end, base) < 90 && Math.abs(l.end[2] - base[2]) < 7)) {
        this.terminals.push(base);
      }
    }
    // In the absence of any trail survey, the forecast base provides a
    // target altitude for the explicitly simulated practice slope only.
    const anchor = hill.model.stations[2]?.at;
    if (!runs.length && anchor) {
      const [x, y] = anchor;
      const point: XYZ = [x, y, hill.model.height(x, y)];
      if (
        point.every(Number.isFinite) &&
        Math.max(Math.abs(x), Math.abs(y)) < hill.model.detail.span * 0.49
      ) {
        this.practiceBase = point;
        this.terminals.push(point);
      }
    }
    const ends = [...runs.map((l) => l.end), ...this.terminals];
    this.hasExit = ends.length > 0;
    const starts = [...hill.lines.map((l) => l.start), ...lifts.map((l) => l.start)];
    this.floor = ends.length ? Math.min(...ends.map((p) => p[2])) : 0;
    this.relief = Math.max(1, Math.max(...starts.map((p) => p[2])) - this.floor);
    // A forecast anchor can be kilometres away from the actual ski area.
    // Use real lower terminals / valley exits. Mid-mountain chairs don't end a ride.
    this.bases = ends.filter((p) => this.atBase(p));
  }

  atBase(p: XYZ) {
    if (!this.hasExit) return false;
    if (p[2] <= this.floor + Math.max(2, this.relief * 0.09)) return true;
    return this.terminals.some(
      (b) => gap(b, p) < 125 && Math.abs(p[2] - b[2]) <= clamp(this.relief * 0.038, 4, 21),
    );
  }

  private tail(line: Line): Link | null {
    if (this.tails.has(line)) return this.tails.get(line)!;
    const end = line.end;
    const entry = line.path[Math.max(0, line.path.length - 5)];
    const result =
      this.link(end, line, entry) ??
      (!this.atBase(end) ? this.link(end, line, entry, undefined, true) : null);
    this.tails.set(line, result);
    return result;
  }

  private link(at: XYZ, source?: Line, before?: XYZ, launch?: Lift, extended = false) {
    const entries = new Map<Line, Entry>();
    const valley = !!source && this.atBase(at);
    // A chair above the valley can unload onto a plaza wider than the
    // narrow runout at a base. Look across it for a real lower piste.
    const transfer = valley && at[2] > this.floor + this.relief * 0.13;
    const radius = extended
      ? clamp(this.relief * 1.45, 250, 1000)
      : !source
        ? 145
        : valley
          ? transfer
            ? 120
            : 65
          : 150;
    const required = extended
      ? Math.max(6, this.relief * 0.04)
      : valley
        ? clamp(this.relief * 0.018, 1.5, 12)
        : clamp(this.relief * 0.006, 1, 4);
    this.hill.visit(at[0], at[1], radius, ({ line, i }) => {
      if (line === source || line.practice || at[2] - line.end[2] < required) return;
      for (let j = i - 1; j <= i; j++) {
        const p = line.path[j];
        const d = gap(p, at);
        if (
          d > radius ||
          d >= (entries.get(line)?.distance ?? Infinity) ||
          (extended && (d > (at[2] - p[2] + 13) * 9 || d > (at[2] - line.end[2]) * 6)) ||
          p[2] > at[2] + Math.min(5, 1.5 + d * 0.12) ||
          p[2] < at[2] - 2 - 0.85 * d ||
          (line.length * j) / (line.path.length - 1) > line.length - 5
        )
          continue;
        entries.set(line, { line, i: j, distance: d });
      }
    });
    let best: Link | null = null;
    let cost = Infinity;
    for (const entry of entries.values()) {
      const { line, i, distance } = entry;
      const q = line.path[i];
      if (valley && distance > 24 && at[2] - line.end[2] < Math.max(24, distance * 0.5)) continue;
      const v = line.path[Math.min(i + 5, line.path.length - 1)];
      let bend = 0;
      if (before) {
        const dot = (at[0] - before[0]) * (v[0] - at[0]) + (at[1] - before[1]) * (v[1] - at[1]);
        const angle = dot / (gap(before, at) * gap(at, v) || 1);
        if (angle < -0.78 && distance > 9 && !extended) continue;
        bend = 9 * (1 - angle);
      }
      // Reject a tempting but false jump across a ravine or over a ridge.
      if (distance > 9 && !this.clear(at, q)) continue;
      const next = this.tail(line);
      const end = next?.end ?? line.end;
      const exit = this.atBase(end);
      const same = source && stem(source.name) === stem(line.name) && stem(source.name);
      const penalty =
        distance +
        Math.max(0, distance - 18) * 1.2 +
        bend +
        Math.max(0, q[2] - at[2]) * 3 +
        (i === 0 ? -2 : 0) +
        (same ? -17 : 0) +
        (next?.penalty ?? 0) * 0.26;
      const missing = launch ? Math.max(0, end[2] - launch.bottom[2] - 4) : 0;
      const rank =
        penalty + (exit ? 0 : 42 + Math.min(80, (end[2] - this.floor) * 0.33)) + Math.min(185, missing * 3);
      if (rank < cost) {
        best = { next: entry, penalty, end };
        cost = rank;
      }
    }
    return best;
  }
  private clear(a: XYZ, b: XYZ) {
    const n = Math.max(3, Math.ceil(gap(a, b) / 6));
    let low = a[2];
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const h = this.hill.model.height(mix(a[0], b[0], t), mix(a[1], b[1], t));
      if (h > low + 4 || h < b[2] - 4) return false;
      low = Math.min(low, h);
    }
    return true;
  }

  // An explicitly simulated runout handles missing map sections. Keep it
  // on this face of the mountain, seeking a lower exit without crossing a
  // ridge. Never label that corridor with a real trail name.
  private runout(at: XYZ, preferred?: XYZ) {
    if (preferred && preferred[2] < at[2] - 1 && this.clear(at, preferred)) return preferred;
    const targets = this.bases.filter(
      (b) => b[2] < at[2] - 1 && gap(at, b) <= 680 && (!preferred || b[2] <= preferred[2] + 3),
    );
    const score = (b: XYZ) => gap(at, b);
    targets.sort((a, b) => score(a) - score(b));
    return targets.find((b) => this.clear(at, b));
  }

  // A few lifts cross a saddle or have no mapped piste on this face.
  // For game play only, scout short downhill rays on the measured surface.
  // Stop at the local valley rather than skating uphill to the far station.
  private snowfield(at: XYZ, altitude: number, before?: XYZ, remaining = 1650) {
    let best: XYZ | undefined,
      cost = Infinity;
    const m = this.hill.model;
    const reach = Math.min(remaining, clamp((at[2] - altitude) * 26, 185, 1650));
    for (let k = 0; k < 48; k++) {
      const x = Math.sin((k * Math.PI) / 24),
        y = Math.cos((k * Math.PI) / 24);
      const align = before ? (x * (at[0] - before[0]) + y * (at[1] - before[1])) / (gap(at, before) || 1) : 1;
      if (align < -0.34) continue;
      let low = at[2];
      for (let d = 6; d <= reach; d += 6) {
        const u = at[0] + x * d,
          v = at[1] + y * d;
        if (Math.max(Math.abs(u), Math.abs(v)) >= this.hill.limit - 24) break;
        const z = m.height(u, v);
        if (z > low + 2.5) break;
        const score = Math.max(0, z - altitude) + d * 0.016 + 12 * (1 - align);
        if (score < cost && z < at[2] - 1 && (d >= 42 || z <= altitude)) {
          best = [u, v, z];
          cost = score;
        }
        low = Math.min(low, z);
        if (z <= altitude) break;
      }
    }
    return best;
  }

  // Some ski areas have two independent base villages hundreds of metres
  // apart vertically. A group of trail ends without a lower connection is
  // a better local finish than crossing a ridge to the other village.
  private localLanding(end: XYZ) {
    let count = 0;
    for (const line of this.hill.lines) {
      if (line.practice || line.length < 50 || line.drop < 5) continue;
      if (Math.abs(line.end[2] - end[2]) < 7 && gap(end, line.end) < 105 && ++count === 2) return true;
    }
    return false;
  }

  // The chair animation starts on the cable at the terminal. Hand off
  // control on the descent clear of supports, including paired stations.
  private unload(path: XYZ[], step: number) {
    const limit = Math.min(Math.floor(30 / step), Math.floor((path.length - 1) / 4));
    let best = 0,
      space = -1;
    for (let i = 1; i <= limit; i++) {
      const p = path[i];
      if (p[2] < path[path.length - 1][2]) continue;
      let clear = 12;
      for (const l of this.lifts) {
        clear = Math.min(clear, gap(p, l.start), gap(p, l.bottom));
      }
      if (clear > space) {
        space = clear;
        best = i;
      }
      if (clear >= 11.5) break;
    }
    return best;
  }

  // A piste sometimes continues past the junction to a loading platform.
  // When arriving from above, take the junction on the first pass instead
  // of doubling back over our skis. Never shorten the timed starting trail.
  private junction(line: Line, from: number, next: Entry | undefined) {
    const last = line.path.length - 1;
    if (!next || next.distance < 15) return last;
    const target = next.line.path[next.i];
    const stride = line.length / last;
    const first = Math.max(from + 1, last - Math.ceil(Math.min(110, 1.6 * next.distance) / stride));
    let best = last,
      gapLimit = Math.min(12, next.distance * 0.5);
    for (let j = last - 1; j >= first; j--) {
      const p = line.path[j],
        d = gap(p, target);
      if (d >= gapLimit || p[2] < target[2] - 1 || p[2] > target[2] + 2 + d * 0.85) continue;
      if (this.clear(p, target)) {
        best = j;
        gapLimit = d;
      }
    }
    return best;
  }

  course(start: Start): Course {
    const cached = this.routes.get(start);
    if (cached) return cached;
    const course = this.build(start);
    if (this.routes.size >= 5) this.routes.delete(this.routes.keys().next().value!);
    this.routes.set(start, course);
    return course;
  }

  private build(start: Start): Course {
    const lift = "kind" in start;
    if (!lift && start.practice && !this.practiceBase && !this.lifts.length) return this.hill.course(start);
    const path: XYZ[] = [start.start],
      lengths = [0];
    const legs: Leg[] = [];
    let length = 0,
      simulated = false;
    const add = (p: XYZ, d: number) => {
      if (d < 0.001) return;
      length += d;
      path.push(p);
      lengths.push(length);
    };
    const bridge = (p: XYZ, artificial: boolean) => {
      const d = gap(path[path.length - 1], p);
      if (d < 0.001) return;
      if (artificial) {
        legs.push({ at: length, line: null });
        simulated = true;
      }
      add(p, d);
    };
    const first = lift
      ? (this.link(start.start, undefined, undefined, start) ??
        this.link(start.start, undefined, undefined, start, true))
      : null;
    const short =
      lift &&
      first &&
      first.end[2] - start.bottom[2] > Math.max(4, (start.start[2] - start.bottom[2]) * 0.28);
    let step: Entry | undefined = lift
      ? short && (this.clear(start.start, start.bottom) || start.start[2] - first.end[2] < 5)
        ? undefined
        : first?.next
      : { line: start, i: 0, distance: 0 };
    while (step) {
      const { line, i } = step;
      const stride = line.length / (line.path.length - 1);
      bridge(line.path[i], gap(path[path.length - 1], line.path[i]) > 24);
      legs.push({ at: length, line });
      step = line.practice ? undefined : this.tail(line)?.next;
      const end = line === start ? line.path.length - 1 : this.junction(line, i, step);
      for (let j = i + 1; j <= end; j++) add(line.path[j], stride);
    }
    const end = path[path.length - 1];
    if (
      length === 0 ||
      !this.atBase(end) ||
      (lift && end[2] - start.bottom[2] > Math.max(6, (start.start[2] - start.bottom[2]) * 0.22))
    ) {
      const preferred = lift
        ? length === 0 || short
          ? start.bottom
          : undefined
        : start.practice
          ? this.practiceBase
          : undefined;
      const target = preferred ? Math.min(preferred[2], end[2] - 8) : this.floor;
      let at = end,
        before = path.at(-5),
        remaining = 4200;
      // A single straight line can stall on a shoulder above the valley.
      // Follow the slope around it, trying a real exit again after every
      // turn. Bound the search even on long, sparsely mapped mountains.
      for (let turn = 0; turn < 5 && remaining >= 42; turn++) {
        const exit = this.runout(at, preferred);
        if (exit && (turn === 0 || gap(at, exit) <= remaining)) {
          bridge(exit, true);
          break;
        }
        if (!turn && !preferred && this.localLanding(end)) break;
        const next = this.snowfield(at, target, before, remaining);
        if (!next || (length && at[2] - next[2] < (turn ? 2 : 5))) break;
        bridge(next, true);
        if (next[2] <= target + 3 || (!preferred && this.atBase(next))) break;
        remaining -= gap(at, next);
        before = at;
        at = next;
      }
    }
    // Degenerate flat test fixtures and transfers without a viable drop
    // cannot produce a zero-length course.
    if (lift && length === 0) bridge(start.bottom, true);
    if (!lift && legs.length === 1) return this.hill.course(start);
    const last = path[path.length - 1];
    const n = clamp(Math.ceil(length / 3), 36, 4096);
    let k = 1;
    const samples = Array.from({ length: n + 1 }, (_, i): XYZ => {
      const at = (length * i) / n;
      while (k < path.length - 1 && at > lengths[k]) k++;
      const a = path[k - 1],
        b = path[k];
      const t = clamp((at - lengths[k - 1]) / (lengths[k] - lengths[k - 1]), 0, 1);
      const x = mix(a[0], b[0], t),
        y = mix(a[1], b[1], t);
      return [x, y, this.hill.model.height(x, y)];
    });
    if (lift) {
      const step = length / n;
      const skip = this.unload(samples, step);
      const offset = skip * step;
      samples.splice(0, skip);
      length -= offset;
      while (legs.length > 1 && legs[1].at <= offset) legs.shift();
      for (const leg of legs) leg.at = Math.max(0, leg.at - offset);
    }
    const line: Line = {
      key: start.key,
      label: start.label,
      name: lift ? start.label : start.name,
      grade: lift ? start.kind : start.grade,
      part: lift ? 0 : start.part,
      start: lift ? samples[0] : start.start,
      end: last,
      drop: start.start[2] - last[2],
      length,
      path: samples,
      practice: !lift && start.practice,
    };
    const ridden = new Set(legs.map((l) => l.line));
    const course = courseFor(
      line,
      this.hill.model,
      this.hill.lines.filter((l) => !ridden.has(l)),
    );
    course.descent = {
      start,
      legs,
      simulated,
      base: this.atBase(last) || (lift && last[2] <= start.bottom[2] + 3),
    };
    return course;
  }
}
