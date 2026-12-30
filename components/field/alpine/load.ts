import type { Parcel, Request, Tile, Region } from "./decode";
import type { Terrain } from "../assets";
import type { Place } from "../../feed/model";
import { ground, indexTerrain } from "./geo.mjs";

export async function parcel(request: Request, signal: AbortSignal): Promise<Parcel> {
  if (signal.aborted) throw signal.reason;
  // One short-lived decoder at a time. Termination also frees the gzip buffers
  // and cancels pending tile requests when someone switches mountains quickly.
  let worker: Worker;
  try {
    worker = new Worker(new URL("./alpine.worker.ts", import.meta.url));
  } catch {
    const { load } = await import("./decode");
    return load(request, signal);
  }
  return new Promise<Parcel>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<Parcel | null>) => {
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

export async function photo(picture: Blob, expected: number, signal: AbortSignal) {
  const img = new Image();
  const src = URL.createObjectURL(picture);
  try {
    img.src = src;
    await img.decode();
    if (img.naturalWidth !== expected || img.naturalHeight !== expected) throw Error("Mismatched photograph");
    if (signal.aborted) throw signal.reason;
    return img;
  } finally {
    URL.revokeObjectURL(src);
  }
}

async function landscape(region: Region, signal: AbortSignal) {
  const { size, images } = region;
  const el = document.createElement("canvas");
  el.width = el.height = size;
  const ctx = el.getContext("2d", { alpha: false });
  if (!ctx) throw Error("No image surface");
  // Aligned origins and identical integer boundaries prevent hairline cracks.
  const parts = await Promise.all(images.map((t) => photo(t.picture, 512, signal)));
  images.forEach(({ x, y, size: s }, i) => {
    const dx = Math.round(x),
      dy = Math.round(y);
    ctx.drawImage(parts[i], dx, dy, Math.round(x + s) - dx, Math.round(y + s) - dy);
  });
  return el;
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
  const detail = { size: tile.size, span: t.span, lo: tile.lo, hi: tile.hi };
  const range = { size: region.size, span: region.span, lo: region.lo, hi: region.hi };
  const height = ground({ detail, range }, tile.bytes, region.bytes);
  const stations = (["summit", "mid", "base"] as const).map((name, i) => {
    const [x, y] = convert(t.at[i]);
    return { name, at: [x, y, height(x, y)], m: p[name][2] };
  });
  const near = [];
  for (const { mountain: q } of places) {
    if (!q || q.id === p.id) continue;
    const [lon, lat] = q.summit;
    const x = ((lon + 180) / 360 - cx) * world;
    const y = (cy - (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world;
    const d = Math.hypot(x, y);
    if (d > range.span * 0.39 || d < 500 || Math.hypot(x - stations[0].at[0], y - stations[0].at[1]) < 220)
      continue;
    near.push({
      id: q.id,
      name: q.name,
      x,
      y,
      m: q.summit_m,
      d,
      rank: (q.prominence_m ?? 30) * 0.6 + q.summit_m * 0.3 - d * 0.035 + (q.page ? 175 : 0),
    });
  }
  near.sort((a, b) => b.rank - a.rank);
  return indexTerrain({
    key: cameras[p.id] ?? p.id,
    id: p.id,
    frame: t.frame,
    lat: p.lat,
    lon: p.lon,
    tz: p.tz,
    name: p.name,
    detail,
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
  const [tree, woods] = await Promise.all([photo(tile.picture, tile.pixels, signal), landscape(region, signal)]);
  return { m: model(t, place, places, tile, region), a: tile.bytes, b: region.bytes, tree, woods };
}
