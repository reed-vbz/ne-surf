import type { BathySpot } from "@/lib/forecastInputs";
import type { Mountain } from "@/lib/mountains";
import type { Place } from "@/components/feed/model";
import { terrainUV, type Frame, type Mesh } from "@/components/terrain/mesh";
import type { Trails } from "@/components/terrain/trails";

export type Position = [number, number];
export type Sample = {
  position: Position;
  distance: number; // metres along this section
  z: number | null; // metres, positive up, null is unknown
};
export type Section = { samples: Sample[]; label: string; left: string; right: string; source: string };
export type RunPath = { path: [number, number, number][]; grade: string; name: string };
const rad = Math.PI / 180;

export function offset(lon: number, lat: number, bearing: number, metres: number): Position {
  const a = bearing * rad, d = metres / 6371000, p = lat * rad;
  const p2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(a));
  const dl = Math.atan2(Math.sin(a) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(p2));
  return [lon + dl / rad, p2 / rad];
}

// Same shoreline origin and orientation as workers/nesurf/bathy.py. A negative
// depth at the shore is dry land. Never extend a transect past its last sample.
export function seafloor(place: Place, data?: BathySpot): Section | null {
  if (!place.spot || !data?.profile?.length) return null;
  const bearing = data.facing_used ?? place.spot.facing_deg;
  const samples = data.profile.map(([distance, depth]) => ({
    distance, z: depth === null || !Number.isFinite(depth) ? null : -depth,
    position: offset(place.lon, place.lat, bearing, distance + (data.shore_offset_m ?? 0)),
  }));
  if (samples.filter(p => p.z !== null).length < 2) return null;
  return { samples, label: "Seafloor", left: "Shore", right: "Offshore", source: "NOAA Coastal Relief Model · average of three shore-normal sections, 100 m samples. Not for navigation." };
}

export function uvPosition(frame: Frame, u: number, v: number): Position {
  const x = frame.origin[0] + (u - .5) * frame.worldSpan;
  const y = frame.origin[1] + (v - .5) * frame.worldSpan;
  return [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / rad];
}

export function height(mesh: Mesh, u: number, v: number): number | null {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
  const n = Math.round(Math.sqrt(mesh.v.length / 6)) - 1;
  const x = Math.min(n - 1, Math.floor(u * n)), y = Math.min(n - 1, Math.floor(v * n));
  const fx = u * n - x, fy = v * n - y;
  const at = (i: number, j: number) => mesh.v[((y + j) * (n + 1) + x + i) * 6 + 2];
  const z = (1 - fy) * ((1 - fx) * at(0, 0) + fx * at(1, 0)) + fy * ((1 - fx) * at(0, 1) + fx * at(1, 1));
  return Number.isFinite(z) ? z : null;
}

export function mountainSection(mt: Mountain, frame: Frame, mesh: Mesh): Section | null {
  // The published mid station often lies off a direct base-to-summit line.
  const [a, b, c] = [mt.base, mt.mid, mt.summit].map(p => terrainUV(frame, p[0], p[1]));
  const length = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]) * frame.span;
  const ab = length(a, b), bc = length(b, c), span = ab + bc;
  if (span < 1) return null;
  const samples = Array.from({ length: 97 }, (_, i) => {
    const distance = span * i / 96;
    const [start, end, f] = distance < ab || !bc ? [a, b, distance / ab] as const : [b, c, (distance - ab) / bc] as const;
    const u = start[0] + (end[0] - start[0]) * f, v = start[1] + (end[1] - start[1]) * f;
    return { distance, z: height(mesh, u, v), position: uvPosition(frame, u, v) };
  });
  return { samples, label: "Elevation", left: "Base", right: "Summit", source: "AWS Terrain Tiles · terrain via the mid station. Snow between stations is estimated by elevation. This line is not a trail." };
}

// The trail pack is in the exact Mercator frame of the 3D mountain. Heights
// come from that same mesh. Resample long segments so they stay on the slope.
export function trailPaths(frame: Frame, mesh: Mesh, trails: Trails): RunPath[] {
  const result: RunPath[] = [];
  for (const [name, grade, points] of trails.runs) {
    let path: RunPath["path"] = [];
    function finish() {
      if (path.length > 1) result.push({ name, grade, path });
      path = [];
    }
    const add = (u: number, v: number) => {
      const z = height(mesh, u, v);
      if (z !== null) path.push([...uvPosition(frame, u, v), z]);
      else finish();
    };
    for (let i = 0; i + 1 < points.length; i += 2) {
      const u = points[i] / 65535, v = points[i + 1] / 65535;
      if (i) {
        const a = points[i - 2] / 65535, b = points[i - 1] / 65535;
        const steps = Math.ceil(Math.hypot(u - a, v - b) * frame.span / 35);
        for (let j = 1; j < steps; j++) add(a + (u - a) * j / steps, b + (v - b) * j / steps);
      }
      add(u, v);
    }
    finish();
  }
  return result;
}

export type Pixels = { data: Uint8ClampedArray; width: number; height: number };
export type Bounds = [number, number, number, number];

// Deck paths cannot contain nulls. Break at every gap rather than drawing a
// fictitious line across missing depth cells or unrelated storms.
export function sectionSegments(line: Section, seabed=false): Position3[][] {
  const segments: Position3[][] = [];
  let part: Position3[] = [];
  for (const {position,z} of line.samples) {
    if (z === null) { part = []; continue; }
    part.push([...position,seabed ? Math.min(0,z) : Math.max(0,z)]);
    if (part.length === 2) segments.push(part);
  }
  return segments;
}

export type Position3 = [number,number,number];
export function includesPoint(bounds: Bounds, lon: number, lat: number) {
  const [w, s, e, n] = bounds;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

// fetch_radar3d.py uses linear geographic rows, unlike the flat radar image.
// The colour texture's alpha marks the unmeasured feather around a storm.
// Use measured columns only, never a peak from a different scan.
export function echoTop(height: Pixels, colour: Pixels, u: number, v: number) {
  if (!(u >= 0 && v >= 0 && u <= 1 && v <= 1)) return null;
  const col = Math.min(colour.width - 1, Math.floor(u * colour.width));
  const row = Math.min(colour.height - 1, Math.floor(v * colour.height));
  if (colour.data[(col + row * colour.width) * 4 + 3] < 250) return null;
  const i = 4 * (Math.round(u * (height.width - 1)) + height.width * Math.round(v * (height.height - 1)));
  const z = (height.data[i] * 256 + height.data[i + 1]) * 10 - 400;
  return z > 0 && z <= 25000 ? z : null;
}

export function echoSection(location: Position, bounds: Bounds, height: Pixels, colour: Pixels): Section | null {
  const [w, s, e, n] = bounds;
  const [lon, lat] = location;
  if (!includesPoint(bounds, lon, lat)) return null;
  const step = 111320 * Math.cos(lat * rad);
  const start = Math.max(w, lon - 120000 / step), end = Math.min(e, lon + 120000 / step);
  const samples = Array.from({ length: 121 }, (_, i): Sample => {
    const x = start + (end - start) * i / 120;
    const z = echoTop(height, colour, (x - w) / (e - w), (n - lat) / (n - s));
    return { distance: (x - start) * step, position: [x, lat], z };
  });
  return { samples, label: "Echo tops", left: "West", right: "East", source: "NOAA MRMS · estimated 18 dBZ echo height. Gaps have no measured top." };
}

// Named runs can have several unconnected parts. Keep each mapped line
// separate. Screen distance is proportional to ground distance even when
// the original line has many more nodes at a bend.
export function trailSection(run: RunPath): Section | null {
  const path = run.path;
  if (path.length < 2) return null;
  const points = path[0][2] >= path[path.length - 1][2] ? path : path.slice().reverse();
  const chain = [0];
  for (let i = 1; i < points.length; i++) {
    const [x,y] = points[i - 1], [lon,lat] = points[i];
    chain.push(chain[i - 1] + 6371000 * rad * Math.hypot((lon - x)*Math.cos((y+lat)*rad/2),lat-y));
  }
  const length = chain[chain.length - 1];
  if (!Number.isFinite(length) || length < 1) return null;
  let i = 1;
  const n = Math.min(384, Math.max(96, Math.ceil(length / 14)));
  const samples = Array.from({length: n+1}, (_, j):Sample => {
    const distance = length * j / n;
    while (i < chain.length - 1 && chain[i] < distance) i++;
    const a = points[i-1], b = points[i];
    const f = Math.min(1, (distance - chain[i-1]) / (chain[i] - chain[i-1] || 1));
    return {distance, position:[a[0]+(b[0]-a[0])*f, a[1]+(b[1]-a[1])*f], z:a[2]+(b[2]-a[2])*f};
  });
  return {samples, label:run.name, left:"Start", right:"End",
    source:"OpenSkiMap and OpenStreetMap · mapped segment and estimated elevations from AWS Terrain Tiles. Snowfall is interpolated by elevation. Check the resort for openings."};
}

export function trailChoices(paths: RunPath[] | null) {
  const seen = new Map<string,number>();
  const choices: {run:RunPath; index:number; part:number}[] = [];
  paths?.forEach((run,index) => {
    if (!run.name?.trim() || run.path.length < 2) return;
    const part = (seen.get(run.name) ?? 0) + 1;
    seen.set(run.name,part);
    choices.push({run,index,part});
  });
  return choices.map(c => ({ ...c, title:c.run.name + ((seen.get(c.run.name) ?? 0) > 1 ? " · " + c.part : "") }))
    .sort((a,b) => a.title.localeCompare(b.title,"en",{numeric:true}));
}
