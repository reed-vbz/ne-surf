import { decodePlane, decodeRegionalSea, elapsedRaster, missing, type Request as FieldRequest, type File } from "./grids";
import { unpack, coastline, mountain, type Position, type Terrain, type Atlas } from "./assets";
import supplementary from "./alpine/pistes.json";
import { timeoutSignal } from "@/lib/abort";
import type { Ww3Step } from "@/lib/forecastInputs";

export type Detail = { kind: "detail"; z: number; x: number; y: number; w: number; h: number };
export type Query =
  | Detail
  | FieldRequest
  | { kind: "atlas"; preview?: boolean }
  | { kind: "terrain"; position: Position };

// A short-lived edge 404 can be cached. Only bypass it for the exact
// failed grid on its next request. Normal playback keeps its HTTP cache.
const missed = new Set<string>();
async function receive(url: string, signal: AbortSignal) {
  const retry = missed.delete(url);
  try {
    const res = await fetch(retry ? url + "?sync=" + Date.now() : url, {
      signal: timeoutSignal(16000, signal), cache: retry ? "no-store" : "default",
    });
    if (!res.ok) throw Error("No coverage");
    return res;
  } catch (error) {
    if (!signal.aborted && url.includes("/snow/runs/")) {
      missed.add(url);
      if (missed.size > 8) missed.delete(missed.values().next().value!);
    }
    throw error;
  }
}
async function bytes(url: string, signal: AbortSignal) {
  const res = await receive(url, signal);
  const b = await res.arrayBuffer();
  if (new Uint8Array(b, 0, 2)[0] !== 31) return b;
  const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}
async function json<T>(url: string, signal: AbortSignal): Promise<T> {
  return (await receive(url, signal)).json();
}
const root = "/atlas/field/";
async function atlas(signal: AbortSignal, preview = false): Promise<Atlas> {
  const [file, borders, towns, water] = await Promise.all([
    bytes(root + (preview ? "overview" : "northeast") + ".bin", signal),
    json<Atlas["borders"]>(root + "borders.json", signal).catch(() => []),
    json<Atlas["towns"]>("/data/terrain/towns.json", signal).catch(() => []),
    preview ? undefined : json<Atlas["water"]>(root + "water.json", signal).catch(() => undefined),
  ]);
  const {
    head: { w, h, bounds },
    values,
  } = unpack(file, 1);
  return { land: { w, h, bounds, values }, borders, towns, water };
}

async function local(p: Position, signal: AbortSignal): Promise<Terrain> {
  if (!/^[a-z0-9-]+$/.test(p.id)) throw Error("Unknown location");
  const water = p.facing != null;
  // These additional ski fields include runs that did not fit the old
  // footprint. Keep the original available if the supplement fails to load.
  if (!water && supplementary.includes(p.id)) {
    try {
      const data = await bytes("/atlas/alpine/pistes/" + p.id + ".bin", signal);
      const { head, values } = unpack(data, 0.5);
      if (head.id === p.id && head.runs?.length) return mountain(head, values);
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  const buf = await bytes(root + p.id + ".bin", signal);
  const { head, values } = unpack(buf, water ? 0.1 : 0.5);
  if (head.id !== p.id) throw Error("Missing terrain");
  if (water) return coastline(p, head, values);
  const runs = head.trails
    ? await json<{ frame: string; runs: Terrain["runs"] }>("/atlas/trails/" + p.id + ".json", signal).catch(
        () => undefined,
      )
    : undefined;
  return mountain(head, values, runs);
}

// Bounded per-worker decoded grid cache. Never reuse a filename across cycles.
const snow = new Map<string, Uint16Array>();
function key(file: File) {
  return [file.url, file.cycle, file.time].join("|");
}
export async function load(r: Query, signal: AbortSignal) {
  if (r.kind === "detail") return detailed(r, signal);
  if (r.kind === "terrain") return local(r.position, signal);
  if (r.kind === "atlas") return atlas(signal, r.preview);
  const { grid } = r;
  if (r.kind === "snow") {
    const frames = new Map([r.start.a, r.start.b, r.end.a, r.end.b].map((f) => [key(f), f]));
    const used = new Map<string, Uint16Array>();
    await Promise.all(
      Array.from(frames, async ([k, f]) => {
        const plane = snow.get(k) ?? (decodePlane(await bytes(f.url, signal), "NES1", f, grid) as Uint16Array);
        used.set(k, plane);
        if (signal.aborted) return;
        snow.delete(k);
        snow.set(k, plane);
        if (snow.size > 7) snow.delete(snow.keys().next().value!);
      }),
    );
    if (signal.aborted) throw Error("Superseded");
    return elapsedRaster(r, (f) => used.get(key(f))!);
  }
  const { step } = r;
  if (r.kind === "sea") {
    if (r.regional) {
      try {
        return decodeRegionalSea(await bytes(r.regional, signal), step, r.layer);
      } catch (error) {
        // A rolling publication can briefly expose only the original grid.
        // Its own time and dimensions must still match before showing it.
        if (signal.aborted) throw error;
      }
    }
    const frame = await json<Ww3Step>(step.url, signal);
    const { w, h } = grid;
    const source = frame.fields[r.layer];
    if (
      !source ||
      source.length !== w * h ||
      Date.parse(frame.valid_time) !== step.time ||
      step.cycle + frame.hour * 3600000 !== step.time
    )
      throw Error("Wave model mismatch");
    const values = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = source[(r.reverse ? h - 1 - y : y) * w + x];
        values[y * w + x] = v != null && v >= 0 && Number.isFinite(v) ? v : missing;
      }
    return { ...grid, values };
  }
  const raw = await bytes(step.url, signal);
  if (r.kind === "line")
    return {
      ...grid,
      values: Float32Array.from(decodePlane(raw, "NSL1", step, grid), (v) => (v === 255 ? missing : v * r.unit)),
    };
  return { ...grid, time: step.time, lead: r.lead, planes: decodePlane(raw, "NEA1", step, grid) as Int16Array };
}

// Fetch only the settled viewport. If tiles are offline the local regional
// atlas stays visible. No worldwide terrain during gestures or playback.
const patches = new Map<string, Float32Array>();
async function detailed(r: Detail, signal: AbortSignal) {
  const { z, x, y, w, h } = r;
  const width = w * 256,
    height = h * 256;
  const values = new Float32Array(width * height);
  const scale = 360 / 2 ** z;
  const left = x * scale - 180,
    top = y * scale - 180;
  const bounds: [number, number, number, number] = [left, top, left + w * scale, top + h * scale];
  const queue = Array.from({ length: w * h }, (_, i) => i);
  async function fill() {
    const ctx = new OffscreenCanvas(256, 256).getContext("2d", { willReadFrequently: true });
    if (!ctx) throw Error("No 2D tiles");
    for (let k = queue.shift(); k != null; k = queue.shift()) {
      if (signal.aborted) return;
      const i = k % w,
        j = Math.floor(k / w);
      const key = [z, x + i, y + j].join("/");
      let a = patches.get(key);
      if (!a) {
        const b = await receive("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/" + key + ".png", signal);
        const tile = await createImageBitmap(await b.blob(), { colorSpaceConversion: "none" });
        try {
          if (tile.width !== 256 || tile.height !== 256) throw Error("Missing tile");
          ctx.drawImage(tile, 0, 0);
          const b = ctx.getImageData(0, 0, 256, 256).data;
          a = new Float32Array(65536);
          for (let p = 0; p < a.length; p++) a[p] = b[4 * p] * 256 + b[4 * p + 1] + b[4 * p + 2] / 256 - 32768;
          patches.set(key, a);
          if (patches.size > 24) patches.delete(patches.keys().next().value!);
        } finally {
          tile.close();
        }
      }
      for (let line = 0; line < 256; line++)
        values.set(a.subarray(line * 256, (line + 1) * 256), (j * 256 + line) * width + i * 256);
    }
  }
  await Promise.all([fill(), fill(), fill()]);
  return { w: width, h: height, values, bounds };
}
