import { gateCount } from "@/lib/crew/rider";
import { sections } from "../lines.mjs";

// Use the same east/north survey metres, trail joins and ordering as the
// flight inspector. Widths and gate locations belong to the simulation.
export type XYZ = [number, number, number];
type Track = { label: string; grade: string; lines: number[][] };
export type Survey = {
  id: string;
  name: string;
  height: (x: number, y: number) => number;
  detail: { span: number; size: number };
  stations: { at: number[] }[];
  runs: [string, string, number[]][];
  tracks: Map<string, Track>;
  lifts: [string, number[]][];
};
export type Line = {
  key: string;
  name: string;
  label: string;
  part: number;
  grade: string;
  start: XYZ;
  end: XYZ;
  length: number;
  drop: number;
  path: XYZ[];
  practice: boolean;
};
export type Lift = {
  key: string;
  label: string;
  kind: "Chairlift" | "Gondola" | "Cable car";
  index: number;
  start: XYZ;
  bottom: XYZ;
};
export type Start = Line | Lift;
export type Leg = { at: number; line: Line | null };
export type Descent = {
  start: Start;
  legs: Leg[];
  simulated: boolean;
  base: boolean;
};
export type Sample = { x: number; y: number; z: number; dx: number; dy: number; slope: number };
export type Gate = { at: number; offset: number; radius: number; point: Sample };
export type Fork = { at: number; line: Line };
export type Course = {
  line: Line;
  descent?: Descent;
  width: number;
  sample: (s: number, offset?: number) => Sample;
  gates: Gate[];
  forks: Fork[];
  next: Line[];
  steepest: number;
  points: Sample[];
};
export const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
export const mix = (a: number, b: number, f: number) => a + (b - a) * f;
const gap = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
export const radians = Math.PI / 180;
export const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export function idFor(name: string, path: number[][]) {
  // Stable across reloads and improved elevation tiles. A rerouted trail
  // gets its own record, even if the resort reuses the same name.
  let n = 0x811c9dc5;
  for (const c of name) n = Math.imul(n ^ c.codePointAt(0)!, 16777619);
  // Elevation can refine while the atlas streams. Hash in a stable direction.
  const a = path[0],
    b = path[path.length - 1];
  const forward = a[0] !== b[0] ? a[0] < b[0] : a[1] <= b[1];
  for (const [x, y] of forward ? path : path.slice().reverse()) {
    n = Math.imul(n ^ Math.round(x * 10), 16777619);
    n = Math.imul(n ^ Math.round(y * 10), 16777619);
  }
  return (n >>> 0).toString(36);
}
function split(track: Track, m: Survey, practice = false) {
  const parts = sections(track, m);
  return parts.map((raw, part): Line => {
    const path = raw.samples as XYZ[];
    const key = practice ? "practice" : idFor(track.label, raw.path);
    const label = track.label + (parts.length > 1 ? " · " + (part + 1) + "/" + parts.length : "");
    return {
      name: track.label,
      label,
      grade: track.grade,
      key,
      part,
      path,
      length: raw.distance,
      drop: raw.drop,
      start: path[0],
      end: path[path.length - 1],
      practice,
    };
  });
}

function practiceSlope(m: Survey) {
  // At uncharted mountains, offer a short, explicitly simulated course on
  // the survey. This is never published as a real trail or navigation line.
  const [x, y] = m.stations[0].at;
  const length = clamp(m.detail.span * 0.17, 160, 1050);
  let lowest = Infinity,
    end = [x, y];
  for (let i = 0; i < 48; i++) {
    const a = (i / 24) * Math.PI,
      u = x + Math.cos(a) * length,
      v = y + Math.sin(a) * length;
    const z = m.height(u, v) + 0.25 * m.height((x + u) / 2, (y + v) / 2);
    if (z < lowest) {
      lowest = z;
      end = [u, v];
    }
  }
  return split({ label: "Practice slope", grade: "Simulated", lines: [[x, y, ...end]] }, m, true);
}

export function linesAt(m: Survey) {
  let lines: Line[] = [];
  const seen = new Set<string>();
  const add = (track: Track) => {
    for (const line of split(track, m)) {
      if (!seen.has(line.key) && line.length > 0.2 && Number.isFinite(line.drop)) {
        seen.add(line.key);
        lines.push(line);
      }
    }
  };
  for (const track of m.tracks.values()) add(track);
  let n = 0;
  for (const [label, grade, line] of m.runs)
    if (!label && line.length >= 4) {
      add({ label: "Unnamed trail " + ++n, grade, lines: [line] });
    }
  if (!lines.length) lines = practiceSlope(m);
  const summit = m.stations[0].at;
  const score = (a: Line) =>
    gap(summit, a.start) -
    Math.min(140, a.drop * 0.42) -
    Math.min(a.length * 0.08, 68) +
    (a.length < 85 ? 300 : 0);
  const top = lines.reduce((a, b) => (score(a) <= score(b) ? a : b));
  lines.sort((a, b) => a.name.localeCompare(b.name) || a.part - b.part);
  return { lines, top };
}

// A junction joins two mapped centrelines, which need not meet exactly.
// Round only the transition ridden in Explore. The measured route and
// its gate course remain immutable when starting again at the top.
function join(points: Sample[], step: number, entry: Sample, m: Survey) {
  const k = Math.min(points.length - 1, Math.max(1, Math.round(30 / step)));
  const end = points[k],
    next = points[Math.min(k + 2, points.length - 1)];
  const theta = Math.atan2(next.x - end.x, next.y - end.y);
  const tangent = Math.min(k * step, Math.hypot(end.x - entry.x, end.y - entry.y) * 1.08);
  for (let i = 0; i < k; i++) {
    const t = i / k,
      inv = 1 - t,
      blend = t * t * (3 - 2 * t);
    const a = t * inv * inv * tangent,
      b = t * t * inv * tangent;
    const p = points[i];
    p.x = mix(entry.x, end.x, blend) + a * entry.dx - b * Math.sin(theta);
    p.y = mix(entry.y, end.y, blend) + a * entry.dy - b * Math.cos(theta);
    p.z = m.height(p.x, p.y);
  }
}

export function courseFor(line: Line, m: Survey, all: Line[], entry?: Sample): Course {
  const { path, length } = line;
  const last = path.length - 1,
    step = length / last;
  const width = /glade|chute|expert|woods|extreme/i.test(line.name + " " + line.grade) ? 7.2 : 10.4;
  const blur = (i: number, axis: number) => {
    if (i === 0 || i === last) return path[i][axis];
    let v = 0;
    for (let n = -2; n <= 2; n++) v += path[clamp(i + n, 0, last)][axis] * (3 - Math.abs(n));
    return v / 9;
  };
  const points: Sample[] = path.map((p, i) => {
    const x = blur(i, 0),
      y = blur(i, 1);
    return { x, y, z: m.height(x, y), dx: 0, dy: 0, slope: 0 };
  });
  if (entry) join(points, step, entry, m);
  let steepest = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      r = clamp(Math.ceil(5 / step), 1, last);
    const a = points[Math.max(0, i - r)],
      b = points[Math.min(last, i + r)];
    let dx = b.x - a.x,
      dy = b.y - a.y;
    if (Math.hypot(dx, dy) < 0.01) {
      dx = (points[i - 1] || points[0]).dx;
      dy = (points[i - 1] || points[0]).dy || 1;
    }
    const norm = Math.hypot(dx, dy);
    p.dx = dx / norm;
    p.dy = dy / norm;
    const k = Math.ceil(12 / step),
      u = Math.max(0, i - k),
      v = Math.min(last, i + k);
    p.slope = clamp(Math.atan2(points[u].z - points[v].z, (v - u) * step), -0.45, 1.1);
    steepest = Math.max(steepest, p.slope);
  }
  if (entry) {
    points[0].dx = entry.dx;
    points[0].dy = entry.dy;
  }
  function sample(s: number, offset = 0): Sample {
    const f = clamp(s / step, 0, last),
      i = Math.min(last - 1, Math.floor(f)),
      t = f - i,
      a = points[i],
      b = points[i + 1];
    const angle = Math.atan2(a.dx, a.dy);
    const h = angle + turn(angle, Math.atan2(b.dx, b.dy)) * t;
    const dx = Math.sin(h),
      dy = Math.cos(h);
    const x = mix(a.x, b.x, t) + dy * offset,
      y = mix(a.y, b.y, t) - dx * offset;
    return { x, y, z: m.height(x, y), dx, dy, slope: mix(a.slope, b.slope, t) };
  }
  const gates: Gate[] = [];
  const count = gateCount(length);
  for (let i = 0; i < count; i++) {
    const at = length * ((i + 1) / (count + 1));
    const offset =
      count === 1
        ? 0
        : (i % 2 ? 1 : -1) * width * (0.3 + 0.2 * Math.sin(i * 1.63) ** 2) * Math.min(1, at / 30);
    gates.push({ at, offset, radius: Math.min(3.35, width * 0.38), point: sample(at, offset) });
  }
  // Explore only offers a trail that starts very near the current line.
  // A nearby overpass or remote continuation isn't an inferred connection.
  const forks: Fork[] = [],
    next: Line[] = [];
  for (const route of all) {
    if (route === line || route.length < 16) continue;
    const d = gap(line.end, route.start);
    if (d < 46 && Math.abs(line.end[2] - route.start[2]) < 15) {
      next.push(route);
      continue;
    }
    if (route.length < 60 || route.drop < 3) continue;
    let best = 12,
      at = 0;
    for (let i = Math.ceil(44 / step); i < last - 30 / step; i += Math.max(1, Math.floor(4 / step))) {
      const p = points[i],
        x = route.start[0] - p.x,
        y = route.start[1] - p.y;
      if (Math.abs(x) > best || Math.abs(y) > best || Math.abs(route.start[2] - p.z) > 6) continue;
      const near = Math.hypot(x, y);
      if (near < best) {
        best = near;
        at = i * step;
      }
    }
    if (at > 0) forks.push({ line: route, at });
  }
  forks.sort((a, b) => a.at - b.at || b.line.drop - a.line.drop);
  next.sort((a, b) => gap(a.start, line.end) - gap(b.start, line.end) || b.drop - a.drop);
  return { line, width, sample, gates, steepest, forks, next, points };
}
