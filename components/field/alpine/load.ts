import type { Parcel, Request, RidgeRequest, Tile, Region } from "./decode";
import { resortStations, type Terrain } from "../assets";
import type { Place } from "../../feed/model";
import { ground, indexTerrain } from "./geo.mjs";

export function parcel(request: Request, signal: AbortSignal): Promise<Parcel>;
export function parcel(request: RidgeRequest, signal: AbortSignal): Promise<Region>;
export async function parcel(request: Request | RidgeRequest, signal: AbortSignal): Promise<Parcel | Region> {
  if (signal.aborted) throw signal.reason;
  // Use short-lived decoders. Termination also frees their gzip buffers
  // and cancels pending tile requests when someone switches mountains quickly.
  let worker: Worker;
  try {
    worker = new Worker(new URL("./alpine.worker.ts", import.meta.url));
  } catch {
    // Keep the base chart usable without Workers. The higher resolution
    // horizon is optional and must never block the main thread.
    if ("ridge" in request || request.basin) throw Error("Regional decoder not available");
    const { load } = await import("./decode");
    return load(request, signal);
  }
  return new Promise<Parcel | Region>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<Parcel | Region | null>) => {
      cleanup();
      if (data) resolve(data);
      else reject(Error("Mountain data unavailable"));
    };
    worker.onerror = () => {
      cleanup();
      reject(Error("Decoder failed"));
    };
    worker.postMessage(request);
  });
}

export async function photo(picture: Blob, expected: number, signal: AbortSignal, height = expected) {
  const img = new Image();
  const src = URL.createObjectURL(picture);
  try {
    img.src = src;
    await img.decode();
    if (img.naturalWidth !== expected || img.naturalHeight !== height) throw Error("Mismatched photograph");
    if (signal.aborted) throw signal.reason;
    return img;
  } finally {
    URL.revokeObjectURL(src);
  }
}

export async function landscape(region: Region, signal: AbortSignal, coverSide = 0) {
  const { size, images } = region;
  const el = document.createElement("canvas");
  el.width = el.height = coverSide || size;
  const ctx = el.getContext("2d", { alpha: false });
  if (!ctx) throw Error("No image surface");
  // Decode at most two optional canopy images concurrently. Identical
  // integer boundaries prevent hairline cracks at stitched tile edges.
  const scale = el.width / size;
  let cursor = 0;
  async function consume() {
    while (cursor < images.length) {
      if (signal.aborted) throw signal.reason;
      const { x, y, picture, size: s } = images[cursor++];
      const img = await photo(picture, coverSide ? 640 : 512, signal);
      const dx = Math.round(x * scale),
        dy = Math.round(y * scale);
      ctx!.drawImage(img, dx, dy, Math.round((x + s) * scale) - dx, Math.round((y + s) * scale) - dy);
    }
  }
  try {
    await Promise.all(Array.from({ length: coverSide ? 2 : images.length }, consume));
  } catch (error) {
    cursor = images.length;
    el.width = el.height = 1;
    throw error;
  }
  return el;
}

// Keep a broader display-only survey separate from the interactive DEM.
// Bound both transfers and browser decodes to two shared tiles at a time.
// Copy whole numerical pixels without resampling in Canvas2D. Keep the
// fractional Mercator origin in the GPU lookup, or rounding the crop can
// shift a distant crest by half a survey cell when the resort changes.
export function skylineFrame(left: number, top: number, side: number, width: number) {
  const pixels = side * 512;
  const size = Math.round(pixels);
  const x = Math.round(-left * 512),
    y = Math.round(-top * 512);
  const mid = (pixels - size) * 0.5;
  return {
    size,
    x,
    y,
    span: (width * size) / pixels,
    offset: [(x + left * 512 + mid) / size, (y + top * 512 + mid) / size],
  };
}

export async function skyline(frame: Terrain["frame"], span: number, signal: AbortSignal) {
  const { tileBounds } = await import("./decode");
  const { x0, y0, cols, rows, left, top, side, width } = tileBounds(frame, span, "sky");
  const canvas = document.createElement("canvas");
  const crop = skylineFrame(left, top, side, width);
  canvas.width = canvas.height = crop.size;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw Error("No skyline surface");
  let i = 0;
  async function consume() {
    while (i < cols * rows) {
      if (signal.aborted) throw signal.reason;
      const index = i++;
      const a = x0 + (index % cols),
        b = y0 + Math.floor(index / cols);
      const res = await fetch("/atlas/alpine/sky/" + a + "-" + b + ".png", { credentials: "omit", signal });
      if (!res.ok) throw Error("No outer terrain");
      const tile = await photo(await res.blob(), 512, signal);
      ctx!.drawImage(tile, a * 512 + crop.x, b * 512 + crop.y);
    }
  }
  try {
    await Promise.all([consume(), consume()]);
  } catch (error) {
    i = cols * rows;
    canvas.width = canvas.height = 1;
    throw error;
  }
  return { canvas, width: crop.span, offset: crop.offset };
}

const cameras: Record<string, string> = {
  "cannon-mountain-nh": "cannon",
  "stowe-mountain-resort-vt": "stowe",
  "wildcat-mountain-nh": "wildcat",
  "sugarloaf-me": "sugarloaf",
  "mcintyre-ski-area-nh": "mcintyre",
  "loon-mountain-resort-nh": "loon",
  "killington-resort-vt": "killington",
  "mount-washington-nh": "washington",
};

export function model(t: Terrain, place: Place, places: Place[], tile: Tile, region: Region) {
  const p = place.mountain!;
  const [cx, cy, cs] = t.frame;
  const world = t.span / cs;
  const convert = (uv: number[]) => uv.map((v, i) => (v / 65535 - 0.5) * t.span * (i % 2 ? -1 : 1));
  const detail = { size: tile.size, span: t.span, lo: tile.lo, hi: tile.hi, bounds: tile.bounds };
  const range = { size: region.size, span: region.span, lo: region.lo, hi: region.hi, bounds: region.bounds };
  const height = ground({ detail, range }, tile.bytes, region.bytes);
  const stations = (["summit", "mid", "base"] as const).map((name, i) => {
    const [x, y] = convert((t.skiPins ?? t.at)[i]);
    return { name, at: [x, y, height(x, y)], m: p[name][2] };
  });
  const near = [];
  for (const { mountain: q } of places) {
    if (!q || q.id === p.id) continue;
    const [lon, lat] = q.summit;
    const pin = resortStations(q.id);
    const x = ((pin ? pin[0] / 1e9 : (lon + 180) / 360) - cx) * world;
    const north = pin ? pin[1] / 1e9 : (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
    const y = (cy - north) * world;
    const d = Math.hypot(x, y);
    if (d > range.span * 0.39 || d < 500 || Math.hypot(x - stations[0].at[0], y - stations[0].at[1]) < 220)
      continue;
    near.push({
      id: q.id,
      name: q.name,
      x,
      y,
      m: q.summit_m,
      detailed: q.page,
      relief: q.summit_m - q.base_m,
      d,
      rank: (q.prominence_m ?? 30) * 0.6 + q.summit_m * 0.3 - d * 0.035 + (q.page ? 175 : 0),
    });
  }
  near.sort((a, b) => b.rank - a.rank);
  return indexTerrain({
    key: cameras[p.id] ?? p.id,
    id: p.id,
    basin: p.page && p.id !== "big-snow-american-dream-nj",
    frame: t.frame,
    lat: p.lat,
    lon: p.lon,
    tz: p.tz,
    name: p.name,
    detail,
    localBytes: tile.bytes,
    range,
    optical: tile.optical,
    coreBox: tile.core,
    stations,
    near: near.slice(0, 35),
    height,
    source: tile.source,
    photo: tile.photo,
    lifts: t.lifts.map(([name, path]) => [name, convert(path)]),
    runs: t.runs.map(([name, difficulty, path]) => [name, difficulty, convert(path)]),
  });
}

export async function loadScene(t: Terrain, place: Place, places: Place[], signal: AbortSignal) {
  if (place.id !== t.id || !place.mountain) throw Error("Wrong mountain");
  const { tile, region } = await parcel({ id: t.id, frame: t.frame, span: t.span }, signal);
  if (!region) throw Error("No horizon");
  const [tree, woods] = await Promise.all([
    photo(tile.picture, tile.pixels, signal),
    landscape(region, signal),
  ]);
  return { m: model(t, place, places, tile, region), a: tile.bytes, b: region.bytes, tree, woods };
}
