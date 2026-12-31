import { closestFrame, type Period } from "@/lib/fieldClock";
import { pickSnowSteps, resolveSnowUrl, type SnowIndex } from "@/lib/snow";
import type { Ww3Index } from "@/lib/forecastInputs";
import { clamp, mix, KT, type Layer } from "./layers";

export type Footprint = { west: number; north: number; east: number; south: number; w: number; h: number };
export type Raster = Footprint & { values: Float32Array };
export type Weather = Footprint & { time: number; lead: number; planes: Int16Array };
export type Sample = { lat: number; lon: number };
export const missing = -10000;
const H = 3600000;
export type File = { url: string; cycle: number; time: number };
type Edge = { a: File; b: File; t: number };
export type Request =
  | { kind: "snow"; start: Edge; end: Edge; hours: number; grid: Footprint }
  | { kind: "line"; step: File; unit: number; grid: Footprint }
  | { kind: "met"; step: File; lead: number; grid: Footprint }
  | { kind: "sea"; step: File; regional?: string; grid: Footprint; layer: "hs" | "tp"; reverse: boolean };

export function snowRequest(
  index: SnowIndex | null,
  url: string,
  period: Period | null,
  rate: boolean,
): Request | null {
  if (!index || !period || !url) return null;
  const {
    steps,
    grid: { west, east, north, south, nx: w, ny: h },
  } = index;
  const cycle = Date.parse(index.origin);
  const times = steps.map((s) => s.h);
  const file = (i: number) => {
    const f = steps[i].field;
    return f ? { url: resolveSnowUrl(url, f), cycle, time: cycle + steps[i].h * H } : null;
  };
  const edge = (at: number) => {
    const { ia, ib, mix: t } = pickSnowSteps(times, cycle, at);
    const a = file(ia),
      b = t === 0 ? a : file(ib);
    return a && b ? { a, b, t } : null;
  };
  if (period.start < cycle || period.end > cycle + times.at(-1)! * H || period.end < period.start) return null;
  const start = edge(period.start),
    end = edge(period.end);
  const hours = rate ? (period.end - period.start) / H : 1;
  return start && end && hours > 0
    ? { kind: "snow", start, end, hours, grid: { west, east, north, south, w, h } }
    : null;
}
export function singleRequest(index: SnowIndex | null, url: string, at: number, met: boolean): Request | null {
  if (!index || !url) return null;
  const a = index.atmosphere;
  if (met && !a) return null;
  const steps = met ? a!.frames : index.steps;
  const times = steps.map((s) => Date.parse(s.valid_time));
  const i = closestFrame(times, at, 3 * H);
  if (i < 0 || at < times[0] || at > times.at(-1)!) return null;
  const cycle = Date.parse(met ? a!.cycle : index.origin);
  const lead = steps[i].h;
  if (met && a) {
    if (lead < 84 && Math.abs(at - times[i]) > 1.5 * H) return null;
    const { west, north, step, nx: w, ny: h } = a.grid;
    return {
      kind: "met",
      step: { url: resolveSnowUrl(url, steps[i].file), time: times[i], cycle },
      lead,
      grid: { w, h, west, north, east: west + (w - 1) * step, south: north - (h - 1) * step },
    };
  }
  const file = index.steps[i].line;
  if (!file) return null;
  const { west, north, east, south, nx: w, ny: h } = index.grid;
  return {
    kind: "line",
    step: { url: resolveSnowUrl(url, file), cycle, time: times[i] },
    unit: index.code.snowLevelStepM,
    grid: { west, north, east, south, w, h },
  };
}
export function seaRequest(index: Ww3Index | undefined, base: string, at: number, layer: Layer): Request | null {
  if (!index || (layer !== "sea" && layer !== "period")) return null;
  const times = index.steps.map((f) => Date.parse(f.valid_time));
  const n = closestFrame(times, at, 1.5 * H);
  if (n < 0 || at < times[0] || at > times.at(-1)!) return null;
  const f = index.steps[n];
  if (!/^(?:steps\/)?[\w-]+\.json$/.test(f.file)) return null;
  const {
    lon,
    lat,
    shape: [h, w],
  } = index;
  const step = { url: base + "/ww3/" + f.file, cycle: Date.parse(index.cycle), time: times[n] };
  return {
    kind: "sea",
    step,
    regional: index.regional === "NEW1" && /^steps\/f\d{3}\.json$/.test(f.file)
      ? step.url.replace(/\.json$/, ".bin") : undefined,
    layer: layer === "sea" ? "hs" : "tp",
    reverse: lat[0] < lat[h - 1],
    grid: {
      w,
      h,
      west: lon[0],
      east: lon[w - 1],
      north: Math.max(lat[0], lat[h - 1]),
      south: Math.min(lat[0], lat[h - 1]),
    },
  };
}

export function decodePlane(buf: ArrayBuffer, magic: "NEA1" | "NES1" | "NSL1" | "NEW1", file: File, grid: Footprint) {
  const h = new DataView(buf);
  const cells = grid.w * grid.h;
  if (
    buf.byteLength !== 16 + cells * (magic === "NEA1" ? 10 : magic === "NEW1" ? 4 : magic === "NES1" ? 2 : 1) ||
    String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== magic ||
    h.getUint32(4, true) * 1000 !== file.cycle ||
    h.getUint32(8, true) * 1000 !== file.time ||
    h.getUint16(12, true) !== grid.w ||
    h.getUint16(14, true) !== grid.h
  )
    throw Error("Field does not match its run");
  return magic === "NEA1"
    ? new Int16Array(buf, 16)
    : magic === "NES1" || magic === "NEW1"
      ? new Uint16Array(buf, 16)
      : new Uint8Array(buf, 16);
}

// NOAA Atlantic grid, north first. NEW1 stores native wave heights and peak
// periods only. The coastal JSON continues to feed the break forecasts.
export const regionalSea = { w: 139, h: 91, west: -78, east: -55, north: 50, south: 35 } as const;
export function decodeRegionalSea(buf: ArrayBuffer, file: File, layer: "hs" | "tp"): Raster {
  const data = decodePlane(buf, "NEW1", file, regionalSea);
  const count = regionalSea.w * regionalSea.h;
  const offset = layer === "hs" ? 0 : count;
  const values = Float32Array.from(data.subarray(offset, offset + count), (n) => n === 65535 ? missing : n / 100);
  return { ...regionalSea, values };
}

export function elapsedRaster(r: Extract<Request, { kind: "snow" }>, get: (file: File) => Uint16Array): Raster {
  const { start, end, hours, grid } = r;
  const a = get(start.a),
    b = get(start.b),
    c = get(end.a),
    d = get(end.b);
  const out = new Float32Array(grid.w * grid.h);
  for (let i = 0; i < out.length; i++) {
    const delta = mix(c[i], d[i], end.t) - mix(a[i], b[i], start.t);
    out[i] =
      a[i] === 65535 || b[i] === 65535 || c[i] === 65535 || d[i] === 65535 || delta < -0.01
        ? missing
        : Math.max(0, delta) / (50 * hours);
  }
  return { ...grid, values: out };
}

function at(values: Int16Array, offset: number, w: number, x: number, y: number, nearest = false) {
  if (nearest) return values[offset + Math.round(y) * w + Math.round(x)];
  const j = Math.floor(y),
    i = Math.floor(x);
  const k = offset + j * w + i;
  const p = mix(values[k], values[k + 1], x - i),
    q = mix(values[k + w], values[k + w + 1], x - i);
  return mix(p, q, y - j);
}
export function sampleWeather(frame: Weather | null, p: Sample) {
  if (!frame || p.lon < frame.west || p.lon > frame.east || p.lat < frame.south || p.lat > frame.north) return null;
  const { w, h, west, north, east, south, planes } = frame;
  const x = clamp(((p.lon - west) * (w - 1)) / (east - west), 0, w - 1.00001);
  const y = clamp(((north - p.lat) * (h - 1)) / (north - south), 0, h - 1.00001);
  const read = (n: number) => at(planes, w * h * n, w, x, y, n === 4);
  const u = read(1) / 10,
    v = read(2) / 10;
  return {
    pressure: read(0) / 10,
    u,
    v,
    speed: Math.hypot(u, v) * KT,
    dir: (Math.atan2(-u, -v) * 180) / Math.PI,
    ice: read(3),
    phase: read(4),
  };
}
export function weatherRaster(frame: Weather | null, layer: Layer): Raster | null {
  if (!frame || !["pressure", "type", "wind", "ice"].includes(layer)) return null;
  const { w, h, west, north, east, south, planes: p } = frame;
  const n = w * h;
  const values = new Float32Array(n);
  for (let i = 0; i < n; i++)
    values[i] =
      layer === "type"
        ? p[4 * n + i]
        : layer === "ice"
          ? p[3 * n + i]
          : layer === "pressure"
            ? p[i] / 10
            : (Math.hypot(p[n + i], p[2 * n + i]) * KT) / 10;
  return { w, h, west, north, east, south, values };
}
