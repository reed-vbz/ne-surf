// Keep decoding, terrain lookup and elevation interpolation off the interface thread.
import {
  parseSnowIndex,
  parseSnowManifest,
  resolveSnowUrl,
  evalSnow,
  pickSnowSteps,
  SNOW_BITMAP_OPTIONS,
  type SnowIndex,
} from "@/lib/snow";
import { snowChipColor, SNOW_RAMP_BREAKS, snowRampBand } from "../map/snowColors";
import type { View } from "./field";

export type Job = {
  id: number;
  view: View;
  start: number;
  time: number;
  root: string;
  run: string;
  contours: boolean;
  playing: boolean;
};
const colors = SNOW_RAMP_BREAKS.map((n) => snowChipColor(n, true));
let current = 0;
let active: AbortController;
const bitmap = new OffscreenCanvas(1, 1);
const ctx = bitmap.getContext("2d", { willReadFrequently: true })!;
async function get(url: string, signal: AbortSignal) {
  // The live manifest may have just changed in the foreground. Revalidate it
  // before matching this worker's raster revision to the point forecast.
  const response = await fetch(url, { signal, cache: url.endsWith("/manifest.json") ? "no-cache" : "default" });
  if (!response.ok) throw Error("Missing snow data");
  return response;
}
// Small compressed cache avoids another network transfer on zoom and backsteps.
const recent = new Map<string, Blob>();
async function pixels(url: string, w: number, h: number, signal: AbortSignal) {
  const blob = recent.get(url) ?? (await (await get(url, signal)).blob());
  const img = await createImageBitmap(blob, SNOW_BITMAP_OPTIONS);
  try {
    if (signal.aborted || img.width !== w || img.height !== h) throw Error("Invalid snow raster");
    if (h === 4004 && blob.size < 2500000 && !recent.has(url)) {
      if (recent.size >= 5) recent.delete(recent.keys().next().value!);
      recent.set(url, blob);
    }
    if (bitmap.width !== w || bitmap.height !== h) {
      bitmap.width = w;
      bitmap.height = h;
    }
    ctx.drawImage(img, 0, 0);
    return new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer);
  } finally {
    img.close();
  }
}
async function load(job: Job, signal: AbortSignal) {
  const path = job.root + "/manifest.json";
  const manifest = parseSnowManifest(await (await get(path, signal)).json());
  const url = resolveSnowUrl(path, manifest.index);
  const idx = parseSnowIndex(await (await get(url, signal)).json(), manifest);
  if (idx.run !== job.run) throw Error("Run changed");
  const { nx, ny } = idx.grid;
  const [geometry, png] = await Promise.all([
    pixels(resolveSnowUrl(url, idx.levels.geometry), nx, ny, signal),
    pixels("/atlas/storm-heights.png", 1536, 1792, signal),
  ]);
  const heights = new Uint8Array(1536 * 1792);
  for (let i = 0; i < heights.length; i++) heights[i] = png[i * 4];
  return { idx, url, geometry, heights };
}
type Source = Awaited<ReturnType<typeof load>>;
let source: Source | undefined;
let shape = "";
const cache = new Map<number, Float32Array>();
// Overscan while panning. Only resample once the gesture settles.
function project(v: View, heights: Uint8Array) {
  const ratio = Math.min(1.6, Math.sqrt(490000 / (v.w * v.h)));
  const w = Math.ceil(v.w * ratio),
    h = Math.ceil(v.h * ratio);
  const lon = new Float64Array(w),
    lat = new Float64Array(h),
    z = new Float32Array(w * h);
  const sx = (128 * 256) / 360;
  for (let i = 0; i < w; i++) lon[i] = v.x + (((i + 0.5) / w - 0.5) * v.w) / v.scale;
  for (let j = 0; j < h; j++) {
    const y = v.y - (((j + 0.5) / h - 0.5) * v.h) / v.scale;
    lat[j] = (Math.atan(Math.sinh((y * Math.PI) / 180)) * 180) / Math.PI;
    const b = (180 - y) * sx - 43 * 256 - 0.5;
    const iy = Math.floor(b),
      f = b - iy;
    for (let i = 0; i < w; i++) {
      const a = (lon[i] + 180) * sx - 36 * 256 - 0.5;
      const ix = Math.floor(a),
        g = a - ix,
        k = iy * 1536 + ix;
      if (ix < 0 || ix >= 1535 || iy < 0 || iy >= 1791) continue;
      const m =
        (heights[k] * (1 - g) + heights[k + 1] * g) * (1 - f) +
        (heights[k + 1536] * (1 - g) + heights[k + 1537] * g) * f;
      z[j * w + i] = m * 8;
    }
  }
  return { w, h, lon, lat, z };
}
// Refine the physical surface at close zoom only. Weather nodes stay on
// their native forecast grid. Keep the packaged elevation fallback on failure.
const tiles = new Map<string, Float32Array>();
async function refine(t: ReturnType<typeof project>, v: View, signal: AbortSignal) {
  if (v.scale < 135) return;
  const level = v.scale >= 450 ? 10 : v.scale >= 245 ? 9 : 8;
  const n = 2 ** level;
  const d = (256 * n) / 360;
  const originX = (v.x + 180 - v.w / (2 * v.scale)) * d,
    originY = (180 - v.y - v.h / (2 * v.scale)) * d;
  const right = originX + (v.w / v.scale) * d,
    bottom = originY + (v.h / v.scale) * d;
  const tasks: Array<() => Promise<void>> = [];
  for (let ty = Math.floor(originY / 256); ty <= Math.floor(bottom / 256); ty++)
    for (let tx = Math.floor(originX / 256); tx <= Math.floor(right / 256); tx++) {
      const id = level + "/" + tx + "/" + ty;
      tasks.push(async () => {
        let data = tiles.get(id);
        if (!data) {
          const raw = await pixels(
            "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/" + id + ".png",
            256,
            256,
            limit,
          );
          data = new Float32Array(65536);
          for (let k = 0; k < 65536; k++)
            data[k] = Math.max(0, raw[4 * k] * 256 + raw[4 * k + 1] + raw[4 * k + 2] / 256 - 32768);
          if (tiles.size >= 32) tiles.delete(tiles.keys().next().value!);
          tiles.set(id, data);
        }
        const l = Math.max(0, Math.floor(((tx * 256 - originX) * t.w) / (right - originX)));
        const r = Math.min(t.w, Math.ceil((((tx + 1) * 256 - originX) * t.w) / (right - originX)));
        for (let j = 0; j < t.h; j++) {
          const py = originY + ((j + 0.5) * (bottom - originY)) / t.h - ty * 256;
          if (py < 0 || py >= 256) continue;
          const y = Math.max(0, Math.min(254.999, py - 0.5)),
            iy = Math.floor(y),
            fy = y - iy;
          for (let i = l; i < r; i++) {
            const px = originX + ((i + 0.5) * (right - originX)) / t.w - tx * 256;
            if (px < 0 || px >= 256) continue;
            const x = Math.max(0, Math.min(254.999, px - 0.5)),
              ix = Math.floor(x),
              fx = x - ix,
              k = iy * 256 + ix;
            t.z[j * t.w + i] =
              (data[k] * (1 - fx) + data[k + 1] * fx) * (1 - fy) +
              (data[k + 256] * (1 - fx) + data[k + 257] * fx) * fy;
          }
        }
      });
    }
  if (tasks.length > 24) return;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
  async function consume() {
    while (!limit.aborted && tasks.length) await tasks.shift()!().catch(() => {});
  }
  await Promise.all(Array.from({ length: 4 }, consume));
}
type Projection = ReturnType<typeof project>;
let terrain: Projection;
function plan(idx: SnowIndex, t: number) {
  if (t < Date.parse(idx.origin) || t > Date.parse(idx.end)) throw Error("Time outside coverage");
  const { ia, ib, mix } = pickSnowSteps(
    idx.steps.map((s) => s.h),
    Date.parse(idx.origin),
    t,
  );
  return { a: ia, b: mix ? ib : ia, mix };
}
async function sample(src: Source, t: Projection, k: number, signal: AbortSignal) {
  if (cache.has(k)) return;
  const { idx, url, geometry } = src;
  const bytes = await pixels(resolveSnowUrl(url, idx.steps[k].file), idx.grid.nx, 4 * idx.grid.ny, signal);
  if (signal.aborted) return;
  const vals = new Float32Array(t.z.length);
  for (let j = 0; j < t.h; j++)
    for (let i = 0; i < t.w; i++) {
      const offset = j * t.w + i;
      if (!t.z[offset]) continue;
      const { inches, has } = evalSnow(t.lon[i], t.lat[j], t.z[offset], bytes, geometry, idx);
      vals[offset] = has > 0.99 ? inches : NaN;
    }
  cache.set(k, vals);
}
function render(
  t: Projection,
  start: ReturnType<typeof plan>,
  end: ReturnType<typeof plan>,
  contours: boolean,
) {
  const { w, h, z } = t;
  const field = (p: typeof start) => {
    const a = cache.get(p.a)!,
      b = cache.get(p.b)!;
    return (i: number) => a[i] + (b[i] - a[i]) * p.mix;
  };
  const baseline = field(start),
    total = field(end);
  const image = new ImageData(w, h),
    out = image.data;
  const bands = new Int8Array(w).fill(-1);
  for (let j = 1; j < h - 1; j++) {
    let left = -1;
    for (let i = 1; i < w - 1; i++) {
      const k = j * w + i,
        m = z[k],
        n = total(k) - baseline(k);
      const band = snowRampBand(n),
        edge = band >= 0 && ((left >= 0 && left !== band) || (bands[i] >= 0 && bands[i] !== band));
      left = band;
      bands[i] = band;
      if (!m || !Number.isFinite(n)) continue;
      const dx = z[k + 1] - z[k - 1],
        dy = z[k + w] - z[k - w];
      const gradient = Math.hypot(dx, dy);
      const light = (dx + dy * 0.74) / Math.hypot(gradient, 155);
      const interval = w / (t.lon[w - 1] - t.lon[0]) > 200 ? 100 : 200;
      const distance = Math.abs(m - Math.round(m / interval) * interval);
      const ridge =
        contours && m > interval * 0.95
          ? Math.max(0, 1 - distance / Math.max(0.1, Math.min(interval * 0.28, gradient * 0.49)))
          : 0;
      if (band < 0 && !ridge) continue;
      const c = band < 0 ? [149, 201, 236] : colors[band];
      const shade = Math.max(0.35, 0.94 + light * 0.31 - ridge * 0.32 - (edge ? 0.15 : 0));
      for (let q = 0; q < 3; q++) out[k * 4 + q] = c[q] * shade;
      out[k * 4 + 3] = band < 0 ? 80 * ridge : 223;
    }
  }
  return image;
}
async function draw(job: Job, signal: AbortSignal) {
  if (!source || source.idx.run !== job.run) {
    source = await load(job, signal);
    shape = "";
  }
  if (signal.aborted) return;
  const { idx } = source;
  const key = JSON.stringify(job.view);
  if (shape !== key) {
    const updated = project(job.view, source.heights);
    await refine(updated, job.view, signal);
    if (signal.aborted) return;
    terrain = updated;
    cache.clear();
    shape = key;
  }
  const a = plan(idx, job.start),
    b = plan(idx, job.time);
  const needed = new Set([a.a, a.b, b.a, b.b]);
  for (const k of cache.keys()) if (!needed.has(k)) cache.delete(k);
  // Fetch compressed files concurrently but keep only one full-size decoded step at a time.
  const preload = Array.from(needed)
    .filter((k) => !cache.has(k))
    .map(async (k) => {
      const url = resolveSnowUrl(source!.url, idx.steps[k].file);
      if (recent.has(url)) return;
      const blob = await (await get(url, signal)).blob();
      if (signal.aborted || blob.size >= 2500000) return;
      if (recent.size >= 5) recent.delete(recent.keys().next().value!);
      recent.set(url, blob);
    });
  await Promise.all(preload);
  for (const k of needed) {
    if (signal.aborted) return;
    await sample(source, terrain, k, signal);
  }
  if (signal.aborted) return;
  const img = render(terrain, a, b, job.contours);
  self.postMessage({ id: job.id, img }, { transfer: [img.data.buffer] });
  if (job.playing && job.time + 10800000 <= Math.min(Date.parse(idx.end), job.start + 72 * 3600000)) {
    const next = plan(idx, job.time + 10800000);
    try {
      await sample(source, terrain, next.a, signal);
      if (signal.aborted) return;
      await sample(source, terrain, next.b, signal);
      if (signal.aborted) return;
      const future = render(terrain, a, next, job.contours);
      self.postMessage({ id: job.id, next: future }, { transfer: [future.data.buffer] });
    } catch {
      /* A missing prefetched step will retry when selected. */
    }
  }
}
self.onmessage = ({ data: job }: MessageEvent<Job>) => {
  active?.abort();
  active = new AbortController();
  current = job.id;
  const controller = active;
  const timeout = setTimeout(() => controller.abort(), 20000);
  draw(job, controller.signal)
    .catch(() => {
      if (current === job.id) self.postMessage({ id: job.id, error: true });
    })
    .finally(() => clearTimeout(timeout));
};
