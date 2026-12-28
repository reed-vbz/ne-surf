import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BlobLru, SNOW_BITMAP_OPTIONS, SNOW_GRID, blendSnow, decodeGreyPng, decodeSnowImage, evalSnow, evalSnowAux, isDirectSnowIndex, liftDecode,
  parseSnowIndex, parseSnowManifest, parseSnowPoints, parseSnowReplay, pickSnowSteps, pngInfo, rateDecode, resolveSnowUrl,
  snowDecode, snowEncode, snowImageSpec, snowLayerRect, snowPointSeries, snowPointValue, snowReplayUrl, snowSourceBase,
  type CreateImageBitmapFn, type SnowImageSpec, type SnowIndex, type SnowPoints,
} from "../snow";
import { loadRun } from "../../components/mountains/mountainLoad";
import { readSnowPublication } from "../snowPublication";
import { SnowBlobStore, SnowFieldClient, type SnowClientDeps } from "../useSnowField";
import { SNOW_DELAYED, snowExpired, watchLiveSnow } from "../useSnowExpiry";

const ROOT = join(__dirname, "..", "..");
const H = 3_600_000;

// ------------------------------------------------------------------------------------------------ synthetic data

const HASH = "ccfdc1be72de5f401e3b9c5cff011831690f36576add29c4afabef260b571050";
const RUN = "2026012412-0123abcd";
const ORIGIN = "2026-01-24T12:00:00Z";
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
function makeIndex(hours = [0, 1, 2, 3, 6], over: Partial<Record<keyof SnowIndex, unknown>> = {}): SnowIndex {
  const o = Date.parse(ORIGIN);
  return {
    version: 1, run: RUN, origin: ORIGIN, end: iso(o + hours[hours.length - 1] * H), built_at: "2026-10-02T13:52:11Z",
    source: "NOAA NBM v5.0, adjusted by ne-surf for terrain",
    inputs: { nbm: { version: "blendv4.3", cycle: ORIGIN }, gfs: { cycle: "2026-01-24T06:00:00Z", via: "s3" },
              fill: { source: "ecmwf", cycle: "2026-01-24T00:00:00Z", tail_from: null }, ground: { snodas: "2026-01-23", caldas: null } },
    method: { id: "lt_additive-a0.5-t1000", config_sha256: "a".repeat(64), unscored: true },
    grid: { ...SNOW_GRID },
    levels: { kind: "per-node", n: 9, geometry: `../../static/geometry-${HASH}.png`, dem_hash: HASH, zUnitM: 10 },
    code: { maxIn: 150, snowLevelStepM: 20, rateMaxMmH: 25 },
    lift: { grid: { west: -78, south: 35, east: -55, north: 50, nx: 1841, ny: 1876 }, sMaxMmH: 20, shown: true },
    steps: hours.map(h => ({ h, valid_time: iso(o + h * H), file: `step_${String(h).padStart(3, "0")}.png`,
      lift: `lift_${String(h).padStart(3, "0")}.png`, max_in: h })),
    ground: { valid_time: "2026-01-24T09:00:00Z", file: "ground.png", sources: ["SNODAS"] },
    points: "points.json", credits: ["NOAA NBM", "NOAA GFS"],
    ...over,
  } as SnowIndex;
}
function makePoints(index: SnowIndex, over: Record<string, unknown> = {}): SnowPoints {
  const n = index.steps.length;
  return {
    version: 1, run: index.run, origin: index.origin, hours: index.steps.map(s => s.h), scale: 0.1,
    windows: { "24h": { start: "2026-01-24T18:00:00Z", end: "2026-01-25T18:00:00Z" },
               "72h": { start: "2026-01-24T18:00:00Z", end: "2026-01-27T18:00:00Z" } },
    points: { "mt-washington-nh": {
      z: [1917, 1290, 663],
      cum: [Array.from({ length: n }, (_, i) => i * 10), Array.from({ length: n }, (_, i) => i * 5), Array.from({ length: n }, () => 0)],
      sl: Array.from({ length: n }, (_, i) => (i === n - 1 ? -1 : 50 + i)),
      pct: { "24h": [[20, 45, 80], [10, 30, 55], [0, 10, 25]], "72h": [[40, 90, 160], [20, 60, 110], [5, 20, 50]] },
      flag: 170,
    } },
    ...over,
  } as SnowPoints;
}
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** PNG row filter `ft` (0-4) applied to one row with `bpp` bytes per pixel (the encoder side of the PNG spec). */
function filterRow(ft: number, row: Uint8Array, up: Uint8Array | null, bpp: number): Uint8Array {
  const out = new Uint8Array(row.length);
  for (let x = 0; x < row.length; x++) {
    const a = x >= bpp ? row[x - bpp] : 0, b = up ? up[x] : 0, c = up && x >= bpp ? up[x - bpp] : 0;
    const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
    const p = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][ft];
    out[x] = (row[x] - p) & 255;
  }
  return out;
}
/** Minimal PNG writer: 8-bit, row filter `filter(y)` (default 0), optional extra chunks before IDAT. */
function png(w: number, h: number, colorType: 0 | 6, px: Uint8Array, extra: [string, Uint8Array][] = [], filter: (y: number) => number = () => 0): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    const td = new Uint8Array(4 + data.length);
    td.set(Buffer.from(type, "ascii")); td.set(data, 4);
    out.set(td, 4);
    dv.setUint32(8 + data.length, crc32(td) >>> 0);
    return out;
  };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = colorType;
  const ch = colorType === 6 ? 4 : 1, raw = new Uint8Array(h * (1 + w * ch));
  for (let y = 0; y < h; y++) {
    const row = px.subarray(y * w * ch, (y + 1) * w * ch), ft = filter(y);
    raw[y * (1 + w * ch)] = ft;
    raw.set(filterRow(ft, row, y ? px.subarray((y - 1) * w * ch, y * w * ch) : null, ch), y * (1 + w * ch) + 1);
  }
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), ...extra.map(([t, d]) => chunk(t, d)),
    chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

class FakeImageData { constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {} }
interface FakeBitmap { width: number; height: number; ch: number; data: Uint8Array; closed: boolean; close(): void; src: string }
/** A createImageBitmap stand-in that really decodes the test PNGs (filter 0 only) and crops; records every call. */
function fakeCib() {
  const calls: { src: "blob" | "bitmap" | "imagedata"; rect: number[] | null; options: unknown }[] = [];
  const made: FakeBitmap[] = [];
  const bitmap = (width: number, height: number, ch: number, data: Uint8Array, src: string): FakeBitmap => {
    const b: FakeBitmap = { width, height, ch, data, closed: false, src, close() { b.closed = true; } };
    made.push(b); return b;
  };
  const cib = (async (source: unknown, ...args: unknown[]) => {
    if (source instanceof FakeImageData) {
      calls.push({ src: "imagedata", rect: null, options: args[0] });
      return bitmap(source.width, source.height, 4, Uint8Array.from(source.data), "imagedata");
    }
    if (source instanceof Blob) {
      calls.push({ src: "blob", rect: null, options: args[0] });
      const bytes = new Uint8Array(await source.arrayBuffer()), dv = new DataView(bytes.buffer);
      const w = dv.getUint32(16), h = dv.getUint32(20), ch = bytes[25] === 6 ? 4 : 1;
      const idat: Uint8Array[] = [];
      for (let o = 8; o < bytes.length;) {
        const len = dv.getUint32(o), t = Buffer.from(bytes.subarray(o + 4, o + 8)).toString("ascii");
        if (t === "IDAT") idat.push(bytes.subarray(o + 8, o + 8 + len));
        o += 12 + len;
      }
      const raw = new Uint8Array(inflateSync(Buffer.concat(idat))), data = new Uint8Array(w * h * ch);
      for (let y = 0; y < h; y++) data.set(raw.subarray(y * (1 + w * ch) + 1, (y + 1) * (1 + w * ch)), y * w * ch);
      return bitmap(w, h, ch, data, "blob");
    }
    const [sx, sy, sw, sh, options] = args as [number, number, number, number, unknown];
    calls.push({ src: "bitmap", rect: [sx, sy, sw, sh], options });
    const s = source as FakeBitmap, data = new Uint8Array(sw * sh * s.ch);
    for (let y = 0; y < sh; y++) data.set(s.data.subarray(((sy + y) * s.width + sx) * s.ch, ((sy + y) * s.width + sx + sw) * s.ch), y * sw * s.ch);
    return bitmap(sw, sh, s.ch, data, "crop");
  }) as unknown as CreateImageBitmapFn;
  return { cib, calls, made };
}

// ------------------------------------------------------------------------------------------------ C3 golden vectors (C13)

describe("golden vectors (C13)", () => {
  const golden = JSON.parse(readFileSync(join(ROOT, "workers/tests/fixtures/snow/golden_eval.json"), "utf8"));
  const { nx, ny } = SNOW_GRID;
  const { i0, j0, nx: cw, ny: chh } = golden.crop;
  const idx = makeIndex();
  const geom = new Uint8Array(nx * ny * 4);
  const steps = [golden.stepA_rgba, golden.stepB_rgba].map((layers: number[][][]) => {
    const s = new Uint8Array(nx * ny * 4 * 4);
    layers.forEach((nodes, L) => nodes.forEach((rgba, n) => s.set(rgba, ((L * ny + j0 + Math.floor(n / cw)) * nx + i0 + (n % cw)) * 4)));
    return s;
  });
  (golden.geometry_rgba as number[][]).forEach((rgba, n) => geom.set(rgba, ((j0 + Math.floor(n / cw)) * nx + i0 + (n % cw)) * 4));

  it("has the contract's header and enough samples", () => {
    expect(golden.version).toBe(1);
    expect(golden.code).toEqual(idx.code);
    expect([cw, chh]).toEqual([4, 4]);
    expect(golden.samples.length).toBeGreaterThanOrEqual(60);
  });

  it("reproduces the Python paint path within 1e-4 in (inches, has, snow level, rate, every mixT)", () => {
    let worst = 0;
    for (const s of golden.samples) {
      const a = evalSnow(s.lon, s.lat, s.h, steps[0], geom, idx), b = evalSnow(s.lon, s.lat, s.h, steps[1], geom, idx);
      const inches = blendSnow(a.inches, b.inches, s.mixT), has = blendSnow(a.has, b.has, s.mixT);
      worst = Math.max(worst, Math.abs(inches - s.paint_in));
      expect(Math.abs(inches - s.paint_in), `${s.kind} ${s.lon},${s.lat},${s.h} m ${s.mixT}`).toBeLessThan(1e-4);
      expect(Math.abs(has - s.has)).toBeLessThan(1e-9);
      const xa = evalSnowAux(s.lon, s.lat, steps[0], idx), xb = evalSnowAux(s.lon, s.lat, steps[1], idx);
      expect(Math.abs(blendSnow(xa.snowLevelM, xb.snowLevelM, s.mixT) - s.snowlevel_m)).toBeLessThan(1e-6);
      expect(Math.abs(blendSnow(xa.rateMmH, xb.rateMmH, s.mixT) - s.rate_mm_h)).toBeLessThan(1e-6);
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it("treats a flag-0 node as no data and points off the grid as zero", () => {
    // golden notes: step A has flag 0 at crop node (j, i) = (1, 1)
    const lon = -78 + 0.02 * (i0 + 1), lat = 50 - 0.015 * (j0 + 1);
    expect(evalSnow(lon, lat, 1500, steps[0], geom, idx).has).toBeLessThan(1e-9);
    expect(evalSnow(lon, lat, 1500, steps[1], geom, idx).has).toBeCloseTo(1, 9);
    expect(evalSnow(-80, 44, 1000, steps[0], geom, idx)).toEqual({ inches: 0, has: 0 });
    expect(evalSnow(-70, 51, 1000, steps[0], geom, idx)).toEqual({ inches: 0, has: 0 });
    expect(Number.isNaN(evalSnow(lon + 0.02, lat, NaN, steps[1], geom, idx).inches)).toBe(true);
    expect(() => evalSnow(lon, lat, 0, steps[0].subarray(4), geom, idx)).toThrow();
  });
});

// ------------------------------------------------------------------------------------------------ codecs

describe("byte codes (C2)", () => {
  it("round-trips every snow code and matches the decode formula", () => {
    for (let b = 0; b < 256; b++) expect(snowEncode(snowDecode(b, 150), 150)).toBe(b);
    expect(snowDecode(255, 150)).toBe(150);
    expect(snowEncode(1e9, 150)).toBe(255);
    expect(snowEncode(-3, 150)).toBe(0);
    expect(snowEncode(NaN, 150)).toBe(0);
  });
  it("decodes rate and lift", () => {
    expect(rateDecode(255, 25)).toBe(25);
    expect(rateDecode(0, 25)).toBe(0);
    expect(Number.isNaN(liftDecode(0, 20))).toBe(true);
    expect(liftDecode(128, 20)).toBe(0);
    expect(liftDecode(255, 20)).toBe(20);
    expect(liftDecode(1, 20)).toBe(-20);
  });
});

// ------------------------------------------------------------------------------------------------ validation

describe("index and manifest validation (C4, C5)", () => {
  it("ages live forecasts from the original model, even after a rebuild with a later origin", () => {
    const idx = makeIndex();
    idx.inputs.nbm.cycle = "2026-01-24T06:00:00Z";
    const m = parseSnowManifest({ version: 1, revision: RUN, index: `runs/${RUN}/index.json`,
      generated_at: ORIGIN, nbm_cycle: idx.inputs.nbm.cycle });
    const live = parseSnowIndex(idx, m);
    const midnight = Date.parse("2026-01-25T00:00:00Z");
    expect(snowExpired(live.inputs.nbm.cycle, midnight)).toBe(true);
    expect(snowExpired(live.origin, midnight)).toBe(false);
    expect(() => parseSnowIndex(idx, { ...m, nbm_cycle: ORIGIN })).toThrow(/cycle/);
    expect(() => parseSnowIndex(idx, { ...m, revision: "2026012412-00000000" })).toThrow(/revision/);
    idx.inputs.nbm.cycle = "invalid";
    expect(() => parseSnowIndex(idx, m)).toThrow(/cycle/);
    expect(parseSnowIndex(idx)).toBe(idx); // direct historical fixtures
  });

  it("accepts a contract index and rejects wrong version, dims, levels, lift grid and steps", () => {
    expect(parseSnowIndex(clone(makeIndex()))).toBeTruthy();
    const bad: [string, (x: SnowIndex & Record<string, unknown>) => void][] = [
      ["version", x => { (x as Record<string, unknown>).version = 2; }],
      ["nx", x => { x.grid.nx = 1150; }],
      ["ny", x => { x.grid.ny = 1000; }],
      ["west", x => { x.grid.west = -77; }],
      ["levels.n", x => { (x.levels as Record<string, unknown>).n = 8; }],
      ["zUnitM", x => { (x.levels as Record<string, unknown>).zUnitM = 1; }],
      ["geometry name", x => { x.levels.geometry = "../../static/geometry-other.png"; }],
      ["geometry url", x => { x.levels.geometry = "https://evil.example/geometry-" + HASH + ".png"; }],
      ["lift grid", x => { x.lift!.grid.nx = 1151; }],
      ["code", x => { x.code.maxIn = 0; }],
      ["empty steps", x => { x.steps = []; }],
      ["first step", x => { x.steps = x.steps.slice(1); }],
      ["order", x => { x.steps = [x.steps[0], x.steps[2], x.steps[1]]; }],
      ["valid_time", x => { x.steps[1].valid_time = x.steps[2].valid_time; }],
      ["file", x => { x.steps[1].file = "../step_001.png"; }],
      ["lift file", x => { x.steps[1].lift = "lift.png"; }],
      ["run", x => { x.run = "latest"; }],
      ["origin", x => { x.origin = "2026-01-24 12:00"; }],
      ["points", x => { x.points = "other.json"; }],
      ["unscored with backtest", x => { x.method.backtest = { report_sha256: "b".repeat(64), passed: true, skill_band_balanced: 0.1 }; }],
      ["inputs", x => { (x as Record<string, unknown>).inputs = null; }],
    ];
    for (const [what, mutate] of bad) {
      const x = clone(makeIndex()) as SnowIndex & Record<string, unknown>;
      mutate(x);
      expect(() => parseSnowIndex(x), what).toThrow();
    }
    expect(() => parseSnowIndex(null)).toThrow();
    expect(parseSnowIndex({ ...clone(makeIndex()), lift: null, ground: null })).toBeTruthy();
    const mixed = clone(makeIndex()); (mixed.inputs.gfs as Record<string, unknown>).via = "mixed";   // atmos.py:451 can report it
    expect(parseSnowIndex(mixed)).toBeTruthy();
  });
  it("reads only runs/<revision>/index.json from the manifest", () => {
    const m = { version: 1, revision: RUN, index: `runs/${RUN}/index.json`, generated_at: "2026-10-02T13:52:30Z", nbm_cycle: ORIGIN };
    expect(parseSnowManifest(m).index).toBe(`runs/${RUN}/index.json`);
    expect(() => parseSnowManifest({ ...m, version: 2 })).toThrow();
    expect(() => parseSnowManifest({ ...m, index: "replay/E09/index.json" })).toThrow();
    expect(() => parseSnowManifest({ ...m, index: `runs/${RUN}/../../x.json` })).toThrow();
  });
  it("parses replay.json", () => {
    const r = { version: 1, event: "E09", lead: "L0", cycle: ORIGIN, label: "Nor'easter, 25-28 Jan 2026", now: ORIGIN,
      window_utc: [ORIGIN, "2026-01-28T12:00:00Z"], obs: "obs.json", notes: ["Canadian snow on the ground is not available for winter 2025-26."] };
    expect(parseSnowReplay(r).now).toBe(ORIGIN);
    expect(() => parseSnowReplay({ ...r, version: 0 })).toThrow();
  });
});

// ------------------------------------------------------------------------------------------------ paths (C15)

describe("source paths (C15)", () => {
  const q = (s: string) => new URLSearchParams(s);
  it("picks the live root, a replay index or the fixture index", () => {
    expect(snowSourceBase(q(""))).toBe("/cache/snow");
    expect(snowSourceBase(null, "/cache/")).toBe("/cache/snow");
    expect(snowSourceBase(q("snowReplay=E09"))).toBe("/cache/snow/replay/E09/index.json");
    expect(snowSourceBase(q("snowReplay=E09"), "https://cdn.example/cache")).toBe("https://cdn.example/cache/snow/replay/E09/index.json");
    expect(snowSourceBase(q("snowFixture=1&snowReplay=E09"))).toBe("/snow-fixture/index.json");
    expect(snowSourceBase(q("snowReplay=../../etc"))).toBe("/cache/snow");
    expect(snowSourceBase(q("snowReplay=E09%2F..%2Fx"))).toBe("/cache/snow");
    expect(isDirectSnowIndex("/cache/snow")).toBe(false);
    expect(isDirectSnowIndex("/cache/snow/replay/E09/index.json")).toBe(true);
    expect(snowReplayUrl("/cache/snow/replay/E09/index.json")).toBe("/cache/snow/replay/E09/replay.json");
    expect(snowReplayUrl("/snow-fixture/index.json")).toBeNull();
  });
  it("resolves run files, static geometry and the fixture geometry", () => {
    const run = `/cache/snow/runs/${RUN}/index.json`;
    expect(resolveSnowUrl(run, "step_000.png")).toBe(`/cache/snow/runs/${RUN}/step_000.png`);
    expect(resolveSnowUrl(run, `../../static/geometry-${HASH}.png`)).toBe(`/cache/snow/static/geometry-${HASH}.png`);
    expect(resolveSnowUrl("/snow-fixture/index.json", `static/geometry-${HASH}.png`)).toBe(`/snow-fixture/static/geometry-${HASH}.png`);
    expect(resolveSnowUrl("/cache/snow/manifest.json", `runs/${RUN}/index.json`)).toBe(run);
    expect(resolveSnowUrl("https://cdn.example/cache/snow/manifest.json", `runs/${RUN}/index.json`)).toBe(`https://cdn.example${run}`);
  });
});

// ------------------------------------------------------------------------------------------------ time

describe("step pick and mixT (C3)", () => {
  const o = Date.parse(ORIGIN), hours = [0, 1, 2, 3, 6, 12];
  it("picks A = last step <= t, B = next, with the right mix over irregular spacing", () => {
    expect(pickSnowSteps(hours, o, o - 5 * H)).toEqual({ ia: 0, ib: 1, mix: 0 });
    expect(pickSnowSteps(hours, o, o)).toEqual({ ia: 0, ib: 1, mix: 0 });
    expect(pickSnowSteps(hours, o, o + 0.25 * H)).toEqual({ ia: 0, ib: 1, mix: 0.25 });
    expect(pickSnowSteps(hours, o, o + 2 * H)).toEqual({ ia: 2, ib: 3, mix: 0 });
    expect(pickSnowSteps(hours, o, o + 4.5 * H)).toEqual({ ia: 3, ib: 4, mix: 0.5 });
    expect(pickSnowSteps(hours, o, o + 9 * H)).toEqual({ ia: 4, ib: 5, mix: 0.5 });
    expect(pickSnowSteps(hours, o, o + 12 * H)).toEqual({ ia: 5, ib: 5, mix: 0 });
    expect(pickSnowSteps(hours, o, o + 99 * H)).toEqual({ ia: 5, ib: 5, mix: 0 });
    expect(pickSnowSteps(hours, o, NaN)).toEqual({ ia: 0, ib: 1, mix: 0 });
    expect(pickSnowSteps([0], o, o + H)).toEqual({ ia: 0, ib: 0, mix: 0 });
    for (let k = 0; k < 500; k++) {
      const t = o + Math.random() * 12 * H, p = pickSnowSteps(hours, o, t), th = (t - o) / H;
      expect(hours[p.ia] <= th && th < hours[p.ib]).toBe(true);
      expect(p.mix).toBeGreaterThanOrEqual(0); expect(p.mix).toBeLessThan(1);
    }
  });
});

describe("points.json (C6)", () => {
  const idx = makeIndex(), pts = makePoints(idx), o = Date.parse(ORIGIN);
  it("parses tenths into inches, decametres into metres and keeps the window spans", () => {
    const p = parseSnowPoints(clone(pts), idx);
    const s = snowPointSeries(p, "mt-washington-nh")!;
    expect(s.cumIn[0]).toEqual([0, 1, 2, 3, 4]);
    expect(s.cumIn[1]).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(s.snowLevelM).toEqual([500, 510, 520, 530, null]);
    expect(s.pctIn["24h"][0]).toEqual([2, 4.5, 8]);
    expect(s.times).toEqual([0, 1, 2, 3, 6].map(h => o + h * H));
    expect(Date.parse(s.windows["24h"].end) - Date.parse(s.windows["24h"].start)).toBe(24 * H);
    expect(Date.parse(s.windows["72h"].end) - Date.parse(s.windows["72h"].start)).toBe(72 * H);
    expect(snowPointSeries(p, "nowhere")).toBeNull();
  });
  it("rejects windows that do not span exactly 24 / 72 h from the origin, and other contract breaks", () => {
    const bad: [string, (x: SnowPoints) => void][] = [
      ["24h span", x => { x.windows["24h"].end = "2026-01-25T17:00:00Z"; }],
      ["72h span", x => { x.windows["72h"].end = "2026-01-27T19:00:00Z"; }],
      ["start before origin", x => { x.windows["24h"] = { start: "2026-01-24T06:00:00Z", end: "2026-01-25T06:00:00Z" }; }],
      ["version", x => { (x as unknown as Record<string, unknown>).version = 2; }],
      ["run", x => { x.run = "2026012412-ffffffff"; }],
      ["hours", x => { x.hours = [0, 1, 2, 3, 9]; }],
      ["cum length", x => { x.points["mt-washington-nh"].cum[0].pop(); }],
      ["cum fraction", x => { x.points["mt-washington-nh"].cum[0][1] = 0.5; }],
      ["pct order", x => { x.points["mt-washington-nh"].pct["24h"][0] = [50, 45, 80]; }],
      ["flag", x => { (x.points["mt-washington-nh"] as unknown as Record<string, unknown>).flag = 3; }],
      ["sl", x => { x.points["mt-washington-nh"].sl[0] = -2; }],
    ];
    for (const [what, mutate] of bad) { const x = clone(pts); mutate(x); expect(() => parseSnowPoints(x, idx), what).toThrow(); }
  });
  it("blends chip values in time exactly like the paint", () => {
    const p = parseSnowPoints(clone(pts), idx);
    expect(snowPointValue(p, "mt-washington-nh", 0, o)).toBe(0);
    expect(snowPointValue(p, "mt-washington-nh", 0, o + 0.5 * H)).toBeCloseTo(0.5, 12);
    expect(snowPointValue(p, "mt-washington-nh", 0, o + 4.5 * H)).toBeCloseTo(3.5, 12);   // 3 h -> 6 h, half way
    expect(snowPointValue(p, "mt-washington-nh", 1, o + 99 * H)).toBeCloseTo(2, 12);
    expect(snowPointValue(p, "mt-washington-nh", 0, o - H)).toBe(0);
    expect(snowPointValue(p, "nowhere", 0, o)).toBeNull();
    const t = o + 2.3 * H, pick = pickSnowSteps(p.hours, o, t), row = p.points["mt-washington-nh"].cum[0];
    expect(snowPointValue(p, "mt-washington-nh", 0, t)).toBe(blendSnow(row[pick.ia], row[pick.ib], pick.mix) * 0.1);
  });
});

// ------------------------------------------------------------------------------------------------ PNG + Worker crop

describe("PNG checks and the Worker's per-layer crop", () => {
  const W = 5, LAYER_H = 3, spec: SnowImageSpec = { width: W, height: LAYER_H * 4, colorType: 6, layers: 4 };
  const px = new Uint8Array(W * LAYER_H * 4 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) % 251));
  const blob = (b: Uint8Array) => new Blob([b.slice().buffer as ArrayBuffer]);

  it("reads the IHDR and the chunks before IDAT", () => {
    const info = pngInfo(png(W, 12, 6, px, [["gAMA", new Uint8Array(4)]]));
    expect(info).toMatchObject({ width: 5, height: 12, bitDepth: 8, colorType: 6 });
    expect(info.chunks).toEqual(["IHDR", "gAMA"]);
    expect(() => pngInfo(new Uint8Array(40))).toThrow();
  });

  it("crops 4 per-layer bitmaps per step (rows L*h .. L*h+h-1), untouched bytes, and closes the full decode", async () => {
    const { cib, calls, made } = fakeCib();
    const layers = (await decodeSnowImage(blob(png(W, 12, 6, px)), spec, cib)) as unknown as FakeBitmap[];
    expect(layers).toHaveLength(4);
    expect(calls[0]).toEqual({ src: "blob", rect: null, options: SNOW_BITMAP_OPTIONS });
    expect(calls.slice(1).map(c => c.rect)).toEqual([0, 1, 2, 3].map(L => [0, L * LAYER_H, W, LAYER_H]));
    expect(calls.every(c => c.options === SNOW_BITMAP_OPTIONS)).toBe(true);
    layers.forEach((b, L) => {
      expect([b.width, b.height]).toEqual([W, LAYER_H]);
      expect(Array.from(b.data)).toEqual(Array.from(px.subarray(L * LAYER_H * W * 4, (L + 1) * LAYER_H * W * 4)));
      expect(b.closed).toBe(false);
    });
    expect(made.find(b => b.src === "blob")!.closed).toBe(true);
  });

  it("uses the contract sizes for each kind", () => {
    expect(snowImageSpec("step")).toEqual({ width: 1151, height: 4004, colorType: 6, layers: 4 });
    expect(snowImageSpec("ground")).toEqual({ width: 1151, height: 4004, colorType: 6, layers: 4 });
    expect(snowImageSpec("geometry")).toEqual({ width: 1151, height: 1001, colorType: 6, layers: 1 });
    expect(snowImageSpec("lift")).toEqual({ width: 1841, height: 1876, colorType: 0, layers: 1 });
    expect(snowLayerRect(snowImageSpec("step"), 3)).toEqual([0, 3003, 1151, 1001]);
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it("decodes grey lift PNGs in JS (every row filter) to R = G = B = L, A = 255, without the browser's colour management", async () => {
    vi.stubGlobal("ImageData", FakeImageData);
    const w = 7, h = 10, grey = new Uint8Array(w * h).map((_, i) => [0, 1, 127, 128, 129, 254, 255][i % 7] ^ (i * 37 & 64));
    const file = png(w, h, 0, grey, [], y => y % 5);       // filters None, Sub, Up, Average, Paeth
    const nodeInflate = async (z: Uint8Array) => new Uint8Array(inflateSync(z));
    expect(Array.from((await decodeGreyPng(file, nodeInflate)).data)).toEqual(Array.from(grey));
    expect(Array.from((await decodeGreyPng(file)).data)).toEqual(Array.from(grey));          // platform DecompressionStream
    const { cib, calls } = fakeCib();
    const [lift] = (await decodeSnowImage(blob(file), { width: w, height: h, colorType: 0, layers: 1 }, cib)) as unknown as FakeBitmap[];
    expect(calls.map(c => c.src)).toEqual(["imagedata"]);
    expect(calls[0].options).toBe(SNOW_BITMAP_OPTIONS);
    for (let i = 0; i < w * h; i++) expect(Array.from(lift.data.subarray(i * 4, i * 4 + 4))).toEqual([grey[i], grey[i], grey[i], 255]);
    await expect(decodeGreyPng(png(w, h, 6, new Uint8Array(w * h * 4)))).rejects.toThrow(/grey/);
  });

  it("refuses wrong size, colour type or colour chunks", async () => {
    const { cib } = fakeCib();
    await expect(decodeSnowImage(blob(png(W, 12, 6, px)), { ...spec, width: 6 }, cib)).rejects.toThrow(/5 x 12/);
    await expect(decodeSnowImage(blob(png(W, 12, 6, px)), { ...spec, colorType: 0 }, cib)).rejects.toThrow(/colour type/);
    await expect(decodeSnowImage(blob(png(W, 12, 6, px, [["iCCP", new Uint8Array(8)]])), spec, cib)).rejects.toThrow(/iCCP/);
    await expect(decodeSnowImage(blob(png(W, 12, 6, px, [["sRGB", new Uint8Array(1)]])), spec, cib)).rejects.toThrow(/sRGB/);
  });

  it("closes what it made when a crop fails", async () => {
    const { cib, made } = fakeCib();
    let n = 0;
    const flaky = (async (...a: unknown[]) => { if (a[0] instanceof Blob || ++n !== 3) return (cib as (...x: unknown[]) => unknown)(...a); throw new Error("crop"); }) as unknown as CreateImageBitmapFn;
    await expect(decodeSnowImage(blob(png(W, 12, 6, px)), spec, flaky)).rejects.toThrow();
    expect(made.every(b => b.closed)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ LRU

describe("compressed-file LRU", () => {
  it("evicts least recently used entries past the byte and entry bounds", () => {
    const lru = new BlobLru(100, 3), b = (n: number) => new Blob([new Uint8Array(n)]);
    lru.set("a", b(40)); lru.set("b", b(40));
    lru.get("a");
    lru.set("c", b(40));                                  // 120 > 100: evicts b (a was used more recently)
    expect([lru.has("a"), lru.has("b"), lru.has("c")]).toEqual([true, false, true]);
    expect(lru.bytes).toBe(80);
    lru.set("d", b(5)); lru.set("e", b(5));               // 4 entries > 3: evicts a
    expect(lru.has("a")).toBe(false); expect(lru.size).toBe(3);
    lru.set("big", b(101));
    expect(lru.has("big")).toBe(false);
    lru.set("c", b(10)); expect(lru.bytes).toBe(20);
    lru.delete("c"); lru.clear(); expect([lru.size, lru.bytes]).toEqual([0, 0]);
  });
});

// ------------------------------------------------------------------------------------------------ client (hook core)

interface FakeTexBitmap { closed: boolean; close(): void; tag: string }
function harness(opts: { base?: string; index?: SnowIndex; blobBytes?: number; lru?: [number, number] } = {}) {
  const base = opts.base ?? "/cache/snow";
  let index = opts.index ?? makeIndex();
  let revision = index.run;
  const files = new Map<string, () => unknown>();
  const fetches: string[] = [];
  const setRun = (idx: SnowIndex) => {
    index = idx; revision = idx.run;
    files.set(`${base}/manifest.json`, () => ({ version: 1, revision, index: `runs/${revision}/index.json`, generated_at: "2026-10-02T13:52:30Z", nbm_cycle: ORIGIN }));
    files.set(`${base}/runs/${revision}/index.json`, () => clone(index));
    files.set(`${base}/runs/${revision}/points.json`, () => makePoints(index));
  };
  setRun(index);
  const missing = new Set<string>();
  const deps: SnowClientDeps = {
    now: () => Date.parse(ORIGIN),
    fetch: vi.fn(async (url: string) => {
      fetches.push(url);
      const path = url.split("?")[0];
      if (missing.has(path)) return { ok: false, status: 404, json: async () => null, blob: async () => new Blob() };
      if (path.endsWith(".png")) return { ok: true, status: 200, json: async () => null, blob: async () => new Blob([new Uint8Array(opts.blobBytes ?? 10)]) };
      const f = files.get(path);
      return f ? { ok: true, status: 200, json: async () => f(), blob: async () => new Blob() } : { ok: false, status: 404, json: async () => null, blob: async () => new Blob() };
    }),
    decode: vi.fn(async (_blob: Blob, spec: SnowImageSpec) =>
      Array.from({ length: spec.layers }, (_, L) => { const b: FakeTexBitmap = { closed: false, tag: `${spec.height}/${L}`, close() { b.closed = true; } }; return b as unknown as ImageBitmap; })),
    close: vi.fn(),
    blobs: new SnowBlobStore(...(opts.lru ?? [1 << 20, 64])),
    warn: vi.fn(),
  };
  const client = new SnowFieldClient(base, deps);
  return { client, deps, fetches, setRun, missing, files };
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)); };
const decodedUrls = (deps: SnowClientDeps) => (deps.decode as ReturnType<typeof vi.fn>).mock.calls.length;

describe("snow field client (useSnowField core)", () => {
  const o = Date.parse(ORIGIN);

  it("reads manifest -> index -> textures, decodes through the decoder, and returns a frame at the origin", async () => {
    const { client, deps, fetches } = harness();
    await client.poll(); await settle();
    const s = client.getSnapshot();
    expect(s.error).toBeNull();
    expect(s.index!.run).toBe(RUN);
    expect(s.points!.points["mt-washington-nh"]).toBeTruthy();
    const f = s.frame!;
    expect(f.t).toBe(o); expect(f.mix).toBe(0);
    expect(f.a.id).toMatch(new RegExp(`^/cache/snow/runs/${RUN}/step_000\\.png\\?b=`));
    expect(f.b).toBe(f.a);
    expect(decodedUrls(deps)).toBe(2); // geometry + selected step
    expect(f.geometry.id).toBe(`/cache/snow/static/geometry-${HASH}.png`);
    expect(f.a.layers).toHaveLength(4); expect(f.geometry.layers).toHaveLength(1);
    expect(f.lift).toBeNull(); expect(f.ground).toBeNull();
    expect([f.look, f.show, f.showLine, f.showLift, f.playing]).toEqual(["ramp", "new", true, false, false]);
    expect(fetches[0]).toBe("/cache/snow/manifest.json");
    const specs = (deps.decode as ReturnType<typeof vi.fn>).mock.calls.map(c => (c[1] as SnowImageSpec).layers);
    expect(specs.filter(l => l === 4)).toHaveLength(1);       // steps: 4 per-layer crops each
    expect(fetches.some(u => u.includes("lift_"))).toBe(false);                // lift only when shown
    expect(fetches.some(u => u.includes("ground.png"))).toBe(false);           // ground only when shown
  });

  it("starts a static shared forecast directly at its requested hour", async () => {
    const { client, fetches } = harness();
    client.setTime(o + 3 * H);
    await client.poll(); await settle();
    expect(fetches.filter(url => url.includes("step_"))).toHaveLength(1);
    expect(client.getSnapshot().frame!.a.id).toContain("step_003.png");
    client.setTime(o + 4.5 * H); await settle();
    expect(client.getSnapshot().frame!.mix).toBeCloseTo(0.5);
    expect(fetches.filter(url => url.includes("step_"))).toHaveLength(2);
    client.dispose();
  });

  it("keeps every object identical across polls of an unchanged run", async () => {
    const { client, fetches } = harness();
    await client.poll(); await settle();
    const s1 = client.getSnapshot();
    const n = fetches.length;
    await client.poll(); await settle();
    await client.poll(); await settle();
    const s2 = client.getSnapshot();
    expect(s2).toBe(s1);
    expect(s2.index).toBe(s1.index); expect(s2.frame).toBe(s1.frame); expect(s2.points).toBe(s1.points);
    expect(fetches.slice(n)).toEqual(["/cache/snow/manifest.json", "/cache/snow/manifest.json"]);
    client.setTime(null); expect(client.getSnapshot()).toBe(s1);
    client.setView({}); expect(client.getSnapshot()).toBe(s1);
  });

  it("re-reads a replay/fixture index directly and keeps identity while it is unchanged", async () => {
    const base = "/cache/snow/replay/E09/index.json";
    const { client, files, fetches } = harness({ base: "/x" });
    files.set(base, () => clone(makeIndex()));
    files.set("/cache/snow/replay/E09/points.json", () => makePoints(makeIndex()));
    const c2 = new SnowFieldClient(base, (client as unknown as { deps: SnowClientDeps }).deps);
    await c2.poll(); await settle();
    const s1 = c2.getSnapshot();
    expect(s1.frame!.a.id).toMatch(/^\/cache\/snow\/replay\/E09\/step_000\.png/);
    expect(s1.frame!.geometry.id).toBe(`/cache/snow/static/geometry-${HASH}.png`);
    expect(fetches).not.toContain("/x/manifest.json");
    await c2.poll(); await settle();
    expect(c2.getSnapshot()).toBe(s1);
  });

  it("moves through time with the C3 pick, waits for decodes, and reuses textures that stay in the frame", async () => {
    const { client } = harness();
    client.setView({ playing: true });
    await client.poll(); await settle();
    client.setTime(o + 0.5 * H);
    const f1 = client.getSnapshot().frame!;
    expect(f1.mix).toBe(0.5); expect(f1.a.id).toMatch(/step_000/); expect(f1.b.id).toMatch(/step_001/);
    client.setTime(o + 1.25 * H);                        // B (step 2) was prefetched: the frame is ready at once
    const f2 = client.getSnapshot().frame!;
    expect(f2.t).toBe(o + 1.25 * H); expect(f2.mix).toBeCloseTo(0.25, 12);
    expect(f2.a).toBe(f1.b);                             // step 1 stayed in the frame: same object (uploader owns it)
    expect(f2.geometry).toBe(f1.geometry);
    client.setTime(o + 4.5 * H);                         // steps 3 and 6 are not decoded yet: the old frame stays
    expect(client.getSnapshot().frame).toBe(f2);
    await settle();
    const f3 = client.getSnapshot().frame!;
    expect(f3.a.id).toMatch(/step_003/); expect(f3.b.id).toMatch(/step_006/); expect(f3.mix).toBeCloseTo(0.5, 12);
    client.setTime(o + 0.5 * H); await settle();         // step 0 re-enters: a NEW object with fresh bitmaps, same id
    const f4 = client.getSnapshot().frame!;
    expect(f4.a.id).toBe(f1.a.id); expect(f4.a).not.toBe(f1.a);
    client.setTime(o + 0.5 * H);
    expect(client.getSnapshot().frame).toBe(f4);
  });

  it("fetches lift (nearest step) and ground only when the view asks for them", async () => {
    const { client, fetches } = harness();
    await client.poll(); await settle();
    client.setTime(o + 0.75 * H);
    client.setView({ showLift: true, show: "ground", look: "white" });
    await settle();
    const f = client.getSnapshot().frame!;
    expect(f.lift!.id).toMatch(/lift_001\.png/);         // mix 0.75: nearest step is B
    expect(f.lift!.layers).toHaveLength(1);
    expect(f.ground!.id).toMatch(/ground\.png/); expect(f.ground!.layers).toHaveLength(4);
    expect([f.look, f.show, f.showLift]).toEqual(["white", "ground", true]);
    expect(fetches.some(u => u.includes("lift_001.png"))).toBe(true);
    client.setView({ showLift: false });
    expect(client.getSnapshot().frame!.lift).toBeNull();
  });

  it("shows a missing lift file as no lift, but reports a missing step", async () => {
    const { client, missing } = harness();
    missing.add(`/cache/snow/runs/${RUN}/lift_000.png`);
    await client.poll(); await settle();
    client.setView({ showLift: true }); await settle();
    expect(client.getSnapshot().frame!.lift).toBeNull();
    missing.add(`/cache/snow/runs/${RUN}/step_003.png`);
    client.setTime(o + 3.5 * H); await settle();
    expect(client.getSnapshot().error).toMatch(/404/);
    missing.clear();
    await client.poll(); await settle();                 // the next poll retries
    expect(client.getSnapshot().error).toBeNull();
    expect(client.getSnapshot().frame!.a.id).toMatch(/step_003/);
  });

  it("retires expired textures and decodes them again on a same-revision recovery", async () => {
    const { client, deps, fetches } = harness();
    await client.poll(); await settle();
    const old = client.getSnapshot().frame!;
    deps.now = () => o + 18 * H;
    await client.poll();
    expect(client.getSnapshot()).toEqual({ index: null, frame: null, points: null, error: SNOW_DELAYED });
    deps.now = () => o + 17 * H;
    await client.poll(); await settle();
    expect(client.getSnapshot().points?.run).toBe(RUN);
    expect(client.getSnapshot().frame?.geometry.id).toBe(old.geometry.id);
    expect(client.getSnapshot().frame?.geometry).not.toBe(old.geometry);
    expect(fetches.filter(u => u === old.geometry.id)).toHaveLength(1);
    client.dispose();
  });

  it("does not queue a second retry budget on initial page show but refreshes a restored page", async () => {
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    let done!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { done = resolve; }));
    const stop = watchLiveSnow(load, 60_000);
    try {
      win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
      done(); await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(1);
      win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
      expect(load).toHaveBeenCalledTimes(2);
      done(); await Promise.resolve();
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("queues a single wake-up if a phone reconnects during a pending poll", async () => {
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    let done!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { done = resolve; }));
    const stop = watchLiveSnow(load, 60_000);
    try {
      win.dispatchEvent(new Event("online"));
      win.dispatchEvent(new Event("pageshow"));
      expect(load).toHaveBeenCalledTimes(1);
      done(); await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(2);
      win.dispatchEvent(new Event("online"));
      stop(); done(); await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("does not issue extra requests on an offline wake and polls on reconnect", async () => {
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", { onLine: false });
    const load = vi.fn(async () => {});
    const stop = watchLiveSnow(load, 60_000);
    try {
      await Promise.resolve();
      win.dispatchEvent(new Event("pageshow"));
      doc.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(1);
      win.dispatchEvent(new Event("online"));
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("does not carry expired pixels or points under a new clock and retries missing files on the next poll", async () => {
    const { client, setRun, missing } = harness();
    await client.poll(); await settle();
    const next = makeIndex([0, 1, 2], { run: "2026012412-89abcdef" });
    setRun(next);
    missing.add(`/cache/snow/runs/${next.run}/points.json`);
    missing.add(`/cache/snow/runs/${next.run}/step_000.png`);
    await client.poll(); await settle();
    expect(client.getSnapshot()).toMatchObject({ index: { run: next.run }, frame: null, points: null });
    missing.clear();
    await client.poll(); await settle();
    expect(client.getSnapshot().points?.run).toBe(next.run);
    expect(client.getSnapshot().frame?.index.run).toBe(next.run);
    client.dispose();
  });

  it("switches revision, reuses the geometry download, and closes prefetched bitmaps it still owns", async () => {
    const { client, setRun, deps, fetches } = harness();
    client.setView({ playing: true });
    await client.poll(); await settle();
    const f1 = client.getSnapshot().frame!, i1 = client.getSnapshot().index;
    const next = makeIndex([0, 1, 2], { run: "2026012413-89abcdef" });
    setRun(next);
    await client.poll(); await settle();
    const s = client.getSnapshot();
    expect(s.index).not.toBe(i1); expect(s.index!.run).toBe("2026012413-89abcdef");
    expect(s.frame!.a.id).toMatch(/2026012413-89abcdef\/step_000/);
    expect(s.frame!.geometry.id).toBe(f1.geometry.id);
    expect(s.frame!.geometry).not.toBe(f1.geometry);
    expect(fetches.filter(u => u === f1.geometry.id)).toHaveLength(1);
    expect(s.points!.run).toBe("2026012413-89abcdef");
    const results = await Promise.all((deps.decode as ReturnType<typeof vi.fn>).mock.results.map(r => r.value as Promise<FakeTexBitmap[]>));
    const inFrame = new Set([s.frame!.a, s.frame!.b, s.frame!.geometry].flatMap(t => t.layers));
    client.dispose();
    expect(deps.close).toHaveBeenCalledTimes(1);
    let owned = 0;
    for (const layers of results) for (const b of layers) {
      const handed = inFrame.has(b as unknown as ImageBitmap) || [f1.a, f1.b, f1.geometry].some(t => t.layers.includes(b as unknown as ImageBitmap));
      if (!handed) { owned++; expect(b.closed, b.tag).toBe(true); }   // decoded-but-never-returned bitmaps are closed by the client
      else expect(b.closed).toBe(false);                 // returned bitmaps belong to the uploader
    }
    expect(owned).toBeGreaterThan(0);                    // the old run's prefetched step 2 and the new run's step 2
  });

  it("reports an error when there is nothing to show, and keeps the old run when a refresh fails", async () => {
    const bad = harness();
    bad.files.set("/cache/snow/manifest.json", () => ({ version: 2 }));
    await bad.client.poll(); await settle();
    expect(bad.client.getSnapshot().error).toMatch(/version/);
    expect(bad.client.getSnapshot().frame).toBeNull();
    const { client, files, deps } = harness();
    await client.poll(); await settle();
    const s1 = client.getSnapshot();
    files.set("/cache/snow/manifest.json", () => ({ version: 1, revision: "2026012414-00000000", index: "runs/2026012414-00000000/index.json", generated_at: "2026-10-02T13:52:30Z", nbm_cycle: ORIGIN }));
    await client.poll(); await settle();
    expect(client.getSnapshot()).toBe(s1);
    expect(deps.warn).toHaveBeenCalled();
  });

  it("keeps the compressed-file cache inside its bounds while playing through a run", async () => {
    const hours = Array.from({ length: 40 }, (_, i) => i);
    const { client, deps } = harness({ index: makeIndex(hours), blobBytes: 1000, lru: [5000, 4] });
    await client.poll(); await settle();
    client.setView({ playing: true });
    for (let h = 0; h < 39; h += 0.5) { client.setTime(o + h * H); await settle(); }
    const lru = deps.blobs!.lru;
    expect(lru.bytes).toBeLessThanOrEqual(5000); expect(lru.size).toBeLessThanOrEqual(4);
    expect(client.getSnapshot().frame!.a.id).toMatch(/step_038/);
    expect(decodedUrls(deps)).toBeGreaterThan(39);
  }, 30_000); // ~2,300 macrotask hops: 3 s idle, >5 s when the machine is busy (review w1: was flaky at the 5 s default)
});

// ------------------------------------------------------------------------------------------------ client fixture (C13), when present

const FIXTURE = join(ROOT, "public/snow-fixture/index.json");
describe.skipIf(!existsSync(FIXTURE))("client fixture public/snow-fixture (C13)", () => {
  const dir = join(ROOT, "public/snow-fixture");
  it("validates index, points and PNG headers", () => {
    const idx = parseSnowIndex(JSON.parse(readFileSync(FIXTURE, "utf8")));
    expect(idx.steps.length).toBeGreaterThanOrEqual(2);
    const pts = parseSnowPoints(JSON.parse(readFileSync(join(dir, idx.points), "utf8")), idx);
    expect(Object.keys(pts.points).length).toBeGreaterThan(0);
    const head = (rel: string) => pngInfo(new Uint8Array(readFileSync(join(dir, rel)).subarray(0, 4096)));
    const check = (rel: string, kind: Parameters<typeof snowImageSpec>[0]) => {
      const i = head(rel), s = snowImageSpec(kind);
      expect([i.width, i.height, i.bitDepth, i.colorType], rel).toEqual([s.width, s.height, 8, s.colorType]);
      expect(i.chunks.filter(c => ["gAMA", "cHRM", "sRGB", "iCCP"].includes(c)), rel).toEqual([]);
    };
    check(idx.levels.geometry, "geometry");
    for (const s of idx.steps) { check(s.file, "step"); if (idx.lift && s.lift) check(s.lift, "lift"); }
    if (idx.ground) check(idx.ground.file, "ground");
  });
});

describe("live snow publication handoff", () => {
  const next = "2026012412-fedcba98";
  const manifest = (revision: string) => ({
    version: 1, revision, index: `runs/${revision}/index.json`, generated_at: ORIGIN, nbm_cycle: ORIGIN,
  });
  const calls: { path: string; cache?: RequestCache }[] = [];
  function serve(response: (url: URL) => unknown) {
    calls.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://cache.test");
      calls.push({ path, cache: init.cache });
      const value = response(url);
      return typeof value === "number"
        ? { ok: false, status: value }
        : { ok: true, status: 200, json: async () => value };
    });
  }
  const body = (url: URL, id: string) => {
    const idx = makeIndex(undefined, { run: id });
    if (url.pathname.endsWith("/manifest.json")) return manifest(id);
    return url.pathname.endsWith("/index.json") ? idx : makePoints(idx);
  };
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("keeps the fast path and reuses a verified snapshot on an unchanged manifest", async () => {
    serve(url => body(url, RUN));
    const signal = new AbortController().signal;
    const snap = await readSnowPublication(signal);
    expect(await readSnowPublication(signal, snap)).toBe(snap);
    expect(calls.map(c => c.cache)).toEqual(["no-cache", "default", "default", "no-cache"]);
    expect(calls.every(c => !c.path.includes("?"))).toBe(true);
  });
  it("recovers both a retired index and a not-yet-available new point file without mixing runs", async () => {
    let pass = 0;
    serve(url => {
      if (url.pathname.endsWith("/manifest.json")) pass++;
      if (pass === 1 && url.pathname.endsWith("/index.json")) return 404;
      if (pass === 2 && url.pathname.endsWith("/points.json")) return 404;
      return body(url, pass === 1 ? RUN : next);
    });
    const task = readSnowPublication(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(4000);
    const snapshot = await task;
    expect(pass).toBe(3);
    expect(snapshot.index.run).toBe(next);
    expect(snapshot.points.run).toBe(next);
    expect(snapshot.url).toMatch(new RegExp(next + "/index.json$"));
    expect(calls.slice(3).every(c => c.path.includes("?") && c.cache === "no-store")).toBe(true);
    expect(new Set(calls.filter(c => c.path.includes("manifest.json")).map(c => c.path)).size).toBe(3);
  });
  it("rechecks the publication when a cross-origin missing file is reported as a network error", async () => {
    serve(url => {
      if (!url.search && url.pathname.endsWith("/points.json")) throw new TypeError("Load failed");
      return body(url, RUN);
    });
    const task = readSnowPublication(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await task).points.run).toBe(RUN);
    expect(calls).toHaveLength(6);
  });
  it("forces a fresh manifest after a missing overlay but keeps unchanged points", async () => {
    serve(url => body(url, RUN));
    const signal = new AbortController().signal;
    const first = await readSnowPublication(signal);
    expect(await readSnowPublication(signal, first, true)).toBe(first);
    expect(calls).toHaveLength(4);
    expect(calls.at(-1)).toMatchObject({ cache: "no-store", path: expect.stringContaining("manifest.json?") });
  });
  it("does not publish mismatched points or retry an invalid contract", async () => {
    serve(url => body(url, url.pathname.endsWith("/points.json") ? next : RUN));
    await expect(readSnowPublication(new AbortController().signal)).rejects.toThrow(/points run/);
    expect(calls).toHaveLength(3);
  });
  it("stops immediately when a reader leaves during backoff", async () => {
    serve(() => 404);
    const controller = new AbortController();
    const result = expect(readSnowPublication(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await vi.advanceTimersByTimeAsync(30000);
    await result;
    expect(calls).toHaveLength(1);
  });
  it("bounds retries and exposes a persistent outage", async () => {
    serve(() => 404);
    const result = expect(readSnowPublication(new AbortController().signal)).rejects.toThrow("404");
    await vi.advanceTimersByTimeAsync(30000);
    await result;
    expect(calls).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("never retries a permissions error", async () => {
    serve(() => 403);
    await expect(readSnowPublication(new AbortController().signal)).rejects.toThrow("403");
    expect(calls).toHaveLength(1);
  });
  it("returns the requested mountain's series after a retired report disappears", async () => {
    serve(url => {
      if (url.pathname.endsWith("/manifest.json")) return manifest(url.search ? next : RUN);
      if (url.pathname.includes(RUN)) return 410;
      return body(url, next);
    });
    const task = loadRun("mt-washington-nh", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await task;
    expect(result.index.run).toBe(next);
    expect(result.series).toEqual(snowPointSeries(makePoints(result.index), "mt-washington-nh"));
    expect(result.series).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not keep retrying when the phone goes offline", async () => {
    serve(() => { throw new TypeError("Offline"); });
    vi.stubGlobal("navigator", { onLine: false });
    await expect(readSnowPublication(new AbortController().signal)).rejects.toThrow("Network unavailable");
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cancels a stalled sibling when a run is retired", async () => {
    vi.useFakeTimers();
    let aborted = 0;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://cache.test");
      if (!url.search && path.endsWith("/index.json")) return { ok: false, status: 503 };
      if (!url.search && path.endsWith("/points.json")) {
        return new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => {
          aborted++;
          reject(init.signal!.reason);
        }, { once: true }));
      }
      return { ok: true, json: async () => body(url, url.search ? next : RUN) };
    });
    const task = readSnowPublication(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await task).points.run).toBe(next);
    expect(aborted).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("shares one timeout budget across attempts, including a stalled recovery", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (!path.includes("?")) return { ok: false, status: 502 };
      return new Promise((_resolve, reject) =>
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    });
    const result = expect(readSnowPublication(new AbortController().signal)).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(15000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });
});
