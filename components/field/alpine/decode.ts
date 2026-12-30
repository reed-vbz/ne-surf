import type { Terrain } from "../assets";
import { timeoutSignal } from "@/lib/abort";

// Keep this wire format paired with scripts/alpine/bake.py. The photograph can
// be decoded in hardware. Elevation must survive a trip through WebKit without
// passing through colour management, premultiplication or a lossy image codec.
type Frame = Terrain["frame"];
type Header = {
  version: number;
  key: string;
  size: number;
  step: number;
  pixels: number;
  length: number;
  lo: number;
  hi: number;
  source?: string;
  photo?: string;
  frame?: Frame;
  optical?: [number, number, number, number] | null;
  core?: [number, number, number, number] | null;
};
export type Tile = Header & { bytes: Uint8Array<ArrayBuffer>; picture: Blob };
export type Region = {
  span: number;
  size: number;
  lo: number;
  hi: number;
  bytes: Uint8Array<ArrayBuffer>;
  images: { x: number; y: number; size: number; picture: Blob }[];
};
export type Parcel = { tile: Tile; region?: Region };
export type Request = { id: string; frame?: Frame; span?: number; close?: boolean };

export async function unpack(b: ArrayBuffer, key: string, close = false): Promise<Tile> {
  const n = new DataView(b).getUint32(0, true);
  if (n > 2048 || n + 4 >= b.byteLength) throw Error("Invalid landscape");
  const h: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n)));
  const { size, length, step, pixels } = h;
  if (
    h.key !== key ||
    h.version !== 1 ||
    !Number.isInteger(size) ||
    size < 64 ||
    size > 2048 ||
    ![0.125, 0.25, 0.5, 1, 2].includes(step) ||
    !Number.isInteger(length) ||
    length < 20 ||
    !Number.isInteger(pixels) ||
    (close
      ? pixels !== 0 || n + 4 + length !== b.byteLength || h.core?.[3] !== size
      : pixels < 64 || pixels > 3072 || n + 4 + length >= b.byteLength)
  )
    throw Error("Terrain dimensions");
  const offset = 4 + n;
  const compressed = new Blob([new Uint8Array(b, offset, length)]);
  const raw = new Uint8Array(
    await new Response(compressed.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(),
  );
  const count = size * size,
    stride = step * 8;
  if (raw.length !== count * 2) throw Error("Terrain incomplete");
  const row = new Int32Array(size);
  const bytes = new Uint8Array(count * 2);
  for (let i = 0; i < count;) {
    let dx = 0;
    for (let col = 0; col < size; col++, i++) {
      dx += ((raw[i] | (raw[count + i] << 8)) << 16) >> 16;
      const value = (row[col] += dx) * stride;
      if (value < 200 || value > 21100) throw Error("Invalid regional height");
      bytes[2 * i] = value >> 8;
      bytes[2 * i + 1] = value;
    }
  }
  return { ...h, bytes, picture: new Blob([new Uint8Array(b, offset + length)], { type: "image/webp" }) };
}

async function read(folder: string, key: string, signal: AbortSignal) {
  if (!/^[a-z0-9-]+$/.test(key)) throw Error("Invalid place");
  const r = await fetch("/atlas/alpine/" + folder + "/" + key + ".bin", { signal: timeoutSignal(16000, signal) });
  if (!r.ok) throw Error("Terrain unavailable");
  return unpack(await r.arrayBuffer(), key, folder === "close");
}

// Range tiles are shared by neighbouring peaks. Sample continuously across
// seams in Mercator coordinates, then discard the source tiles.
export function tileBounds([x, y, s]: Frame, span: number) {
  const width = span < 5000 ? 28000 : 56000;
  const side = (512 * s * width) / span;
  const left = x * 512 - side / 2,
    top = y * 512 - side / 2;
  const x0 = Math.floor(left),
    y0 = Math.floor(top);
  const cols = Math.ceil(left + side) - x0,
    rows = Math.ceil(top + side) - y0;
  if (!Number.isFinite(side) || side <= 0 || cols * rows > 9) throw Error("Outside regional extent");
  return { width, side, left, top, x0, y0, cols, rows };
}

async function mosaic(frame: Frame, span: number, signal: AbortSignal): Promise<Region> {
  const { width, side, left, top, x0, y0, cols, rows } = tileBounds(frame, span);
  const size = Math.ceil(side * 512);
  const tiles = await Promise.all(
    Array.from({ length: rows * cols }, (_, i) =>
      read("range", x0 + (i % cols) + "-" + (y0 + Math.floor(i / cols)), signal),
    ),
  );
  if (tiles.some((t) => t.size !== 512 || t.pixels !== 512)) throw Error("Unmatched tiles");
  const images = tiles.map(({ picture }, i) => ({
    x: ((x0 + (i % cols) - left) * size) / side,
    y: ((y0 + Math.floor(i / cols) - top) * size) / side,
    size: size / side,
    picture,
  }));
  const out = new Uint8Array(size * size * 2);
  const sample = (col: number, row: number) => {
    const tile = tiles[(row >> 9) * cols + (col >> 9)].bytes;
    const index = 2 * ((row & 511) * 512 + (col & 511));
    return tile[index] * 256 + tile[index + 1];
  };
  const pixel = (offset: number, i: number, bound: number) =>
    Math.max(0, Math.min(bound * 512 - 1.00001, (offset + ((i + 0.5) * side) / size) * 512 - 0.5));
  for (let i = 0; i < size; i++) {
    const y = pixel(top - y0, i, rows),
      b = Math.floor(y),
      v = y - b;
    for (let j = 0; j < size; j++) {
      const x = pixel(left - x0, j, cols),
        a = Math.floor(x),
        u = x - a;
      const value = Math.round(
        (sample(a, b) * (1 - u) + sample(a + 1, b) * u) * (1 - v) +
          (sample(a, b + 1) * (1 - u) + sample(a + 1, b + 1) * u) * v,
      );
      const pos = 2 * (i * size + j);
      out[pos] = value >> 8;
      out[pos + 1] = value;
    }
  }
  return {
    span: width,
    size,
    bytes: out,
    images,
    lo: Math.min(...tiles.map((t) => t.lo)),
    hi: Math.max(...tiles.map((t) => t.hi)),
  };
}
export async function load({ id, frame, span, close }: Request, signal: AbortSignal): Promise<Parcel> {
  const [tile, region] = await Promise.all([
    read(close ? "close" : "local", id, signal),
    frame && span && !close ? mosaic(frame, span, signal) : undefined,
  ]);
  if (
    !tile.frame ||
    !tile.source ||
    (!close && !tile.photo) ||
    frame?.some((v, i) => Math.abs(v - tile.frame![i]) > 1e-10)
  )
    throw Error("Mismatched registration");
  return { tile, region };
}
