'use client';
/**
 * Snow mode data hook (F-B; CONTRACTS C4-C6, C12, C15; DESIGN 5.3).
 *
 * `useSnowField(on, base, time, view?)` reads `<base>/manifest.json` -> the run's `index.json` (or `base` itself when it names an
 * index file: `?snowReplay=<id>` and `?snowFixture=1`, see `snowSourceBase`), validates it, and returns the frame for `time`:
 * steps A/B (C3 time blend), geometry, and the lift / ground textures when the view asks for them. PNGs are fetched into a
 * bounded LRU of compressed files and decoded in `lib/snowDecode.worker.ts` (one decode, 4 per-layer crops per step).
 *
 * Identity rules (so nothing downstream re-renders or re-uploads for nothing): the minute re-check keeps the same `index`,
 * `points` and `frame` objects while the run is unchanged; a frame is replaced only when its time, textures or view change; a
 * new frame appears only when every texture it needs is decoded (the previous frame stays until then, so Play waits for data
 * instead of flashing). Bitmap ownership: see `SnowTex` in lib/snow.ts.
 *
 * The optional 4th argument is an additive extension of the C12 signature: it carries the UI state the frame reports and
 * decides whether lift (`showLift`) and ground (`show: "ground"`) textures are fetched at all.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  BlobLru, DEFAULT_SNOW_VIEW, SnowDataError, isDirectSnowIndex, parseSnowIndex, parseSnowManifest, parseSnowPoints,
  pickSnowSteps, resolveSnowUrl, snowImageSpec, snowStepTimes,
  type SnowDecodeRequest, type SnowDecodeResponse, type SnowFrame, type SnowImageKind, type SnowImageSpec, type SnowIndex,
  type SnowManifest, type SnowPoints, type SnowTex, type SnowView,
} from "./snow";
import { SNOW_DELAYED, snowExpired, useSnowExpiry, watchLiveSnow } from "./useSnowExpiry";
import { timeoutSignal } from "./abort";

/** What `useSnowField` returns (C12). */
export interface SnowFieldResult { index: SnowIndex | null; frame: SnowFrame | null; points: SnowPoints | null; error: string | null }
const EMPTY: SnowFieldResult = Object.freeze({ index: null, frame: null, points: null, error: null });

interface FetchLike { ok: boolean; status: number; json(): Promise<unknown>; blob(): Promise<Blob> }
/** Injected I/O (tests pass fakes; the browser uses `fetch` and the decode Worker). */
export interface SnowClientDeps {
  now?(): number;
  fetch(url: string, init: { signal: AbortSignal; cache?: RequestCache }): Promise<FetchLike>;
  decode(blob: Blob, spec: SnowImageSpec): Promise<ImageBitmap[]>;
  /** Stops the decoder; called once from `dispose()`. */
  close?(): void;
  blobs?: SnowBlobStore;
  warn?(message: string): void;
}

/** Compressed files shared by every client: an LRU bounded by bytes and entries, plus in-flight de-duplication. */
export class SnowBlobStore {
  readonly lru: BlobLru;
  private inflight = new Map<string, Promise<Blob>>();
  constructor(maxBytes: number, maxEntries: number) { this.lru = new BlobLru(maxBytes, maxEntries); }
  get(url: string, load: () => Promise<Blob>): Promise<Blob> {
    const hit = this.lru.get(url);
    if (hit) return Promise.resolve(hit);
    let p = this.inflight.get(url);
    if (!p) {
      p = load().then(b => { this.lru.set(url, b); return b; }).finally(() => { this.inflight.delete(url); });
      this.inflight.set(url, p);
    }
    return p;
  }
}
/** About 120 step PNGs at the 0.4 MB budget (DESIGN 3.3: <= 30 MB per run) plus lifts, ground and geometry. */
export const SNOW_BLOBS = new SnowBlobStore(48 * 2 ** 20, 256);

const JSON_TIMEOUT_MS = 20_000, BLOB_TIMEOUT_MS = 30_000;
const errMsg = (e: unknown, fallback = "Snow forecast unavailable") => (e instanceof Error && e.message ? e.message : fallback);
const closeTex = (t: SnowTex) => { for (const b of t.layers) b?.close(); };

interface RunUrls { step(i: number): string; lift(i: number): string; ground: string; geometry: string; points: string }

/** The data side of snow mode, without React. One instance per (on, base); `dispose()` ends it. */
export class SnowFieldClient {
  private listeners = new Set<() => void>();
  private snap: SnowFieldResult = EMPTY;
  private disposed = false;
  private readonly ac = new AbortController();
  private indexUrl: string | null = null;
  private index: SnowIndex | null = null;
  private hours: number[] = [];
  private times: number[] = [];
  private urls: RunUrls | null = null;
  private time: number | null = null;
  private view: SnowView = DEFAULT_SNOW_VIEW;
  /** Textures of the current frame (bitmaps owned by the uploader once returned). */
  private handed = new Map<string, SnowTex>();
  /** Decoded, not yet returned (owned here: closed when no longer wanted). */
  private ready = new Map<string, SnowTex>();
  private pending = new Set<string>();
  private failed = new Map<string, string>();
  private wanted = new Set<string>();
  private polling: Promise<void> | null = null;
  private loadingPoints: SnowIndex | null = null;

  constructor(readonly base: string, private readonly deps: SnowClientDeps) {}

  subscribe = (cb: () => void): (() => void) => { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; };
  getSnapshot = (): SnowFieldResult => this.snap;

  /** Epoch ms to show; null = the run's origin. */
  setTime(t: number | null): void {
    if (t === this.time || (Number.isNaN(t) && Number.isNaN(this.time))) return;
    this.time = t;
    this.update();
  }
  setView(v: Partial<SnowView>): void {
    const next: SnowView = { ...DEFAULT_SNOW_VIEW, ...v }, cur = this.view;
    if (next.look === cur.look && next.show === cur.show && next.showLine === cur.showLine && next.showLift === cur.showLift && next.playing === cur.playing && next.paintOn === cur.paintOn) return;
    this.view = next;
    this.update();
  }

  /** Reads the manifest/index (one poll at a time). Unchanged runs keep every object; failed files are retried. */
  poll(): Promise<void> {
    if (!this.polling) this.polling = this.doPoll().finally(() => { this.polling = null; });
    return this.polling;
  }

  /** Once the map clears its GPU resources, its handed-off bitmaps are
   * closed. Reopening the same URL must decode again, even from cache. */
  retire(idx: SnowIndex | null): void {
    if (this.disposed || this.index !== idx) return;
    this.index = null; this.indexUrl = null; this.urls = null;
    this.wanted.clear(); this.handed.clear();
    for (const t of this.ready.values()) closeTex(t);
    this.ready.clear();
    this.emit({ ...EMPTY, error: SNOW_DELAYED });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ac.abort();
    for (const t of this.ready.values()) closeTex(t);
    this.ready.clear(); this.handed.clear(); this.pending.clear(); this.wanted.clear();
    this.deps.close?.();
    this.listeners.clear();
  }

  // ------------------------------------------------------------------------------------------------ index and points

  private async doPoll(): Promise<void> {
    if (this.disposed) return;
    this.failed.clear();
    try {
      let indexUrl = this.base;
      let manifest: SnowManifest | undefined;
      if (!isDirectSnowIndex(this.base)) {
        const manifestUrl = `${this.base.replace(/\/+$/, "")}/manifest.json`;
        manifest = parseSnowManifest(await this.json(manifestUrl, true));
        indexUrl = resolveSnowUrl(manifestUrl, manifest.index);
        if (this.index && Date.parse(manifest.nbm_cycle) < Date.parse(this.index.inputs.nbm.cycle)) return;
        if (snowExpired(manifest.nbm_cycle, this.deps.now?.() ?? Date.now())) {
          this.retire(this.index);
          return;
        }
        if (this.index && indexUrl === this.indexUrl) {
          this.update();
          if (!this.snap.points && this.urls) void this.loadPoints(this.index, this.urls.points);
          return;
        }
      }
      const idx = parseSnowIndex(await this.json(indexUrl, true), manifest);
      if (this.disposed) return;
      const cur = this.index;
      if (cur && indexUrl === this.indexUrl && idx.run === cur.run && idx.built_at === cur.built_at) { this.update(); return; }
      this.switchRun(idx, indexUrl);
    } catch (e) {
      if (this.disposed) return;
      // keep showing the run we have; surface the error only when there is nothing to show
      if (this.index) this.deps.warn?.(`Snow forecast refresh failed: ${errMsg(e)}`);
      else this.emit({ error: errMsg(e) });
    }
  }

  private switchRun(idx: SnowIndex, indexUrl: string): void {
    const q = `?b=${encodeURIComponent(idx.built_at)}`;   // replay/fixture folders are rebuilt under the same file names
    const rel = (f: string) => resolveSnowUrl(indexUrl, f);
    this.index = idx; this.indexUrl = indexUrl;
    this.hours = idx.steps.map(s => s.h); this.times = snowStepTimes(idx);
    this.urls = {
      step: i => rel(idx.steps[i].file) + q,
      lift: i => rel(idx.steps[i].lift ?? "") + q,
      ground: idx.ground ? rel(idx.ground.file) + q : "",
      geometry: rel(idx.levels.geometry),                  // shared across runs; the name carries dem_hash
      points: rel(idx.points) + q,
    };
    // Never put the previous run under a new expiry clock. Clearing the frame
    // releases the GPU's bitmaps, so re-decode geometry from the shared blob.
    this.handed.clear();
    this.emit({ index: idx, frame: null, points: null, error: null });
    this.update();
    void this.loadPoints(idx, this.urls.points);
  }

  private async loadPoints(idx: SnowIndex, url: string): Promise<void> {
    if (this.loadingPoints === idx || this.disposed) return;
    this.loadingPoints = idx;
    try {
      const points = parseSnowPoints(await this.json(url, false), idx);
      if (!this.disposed && this.index === idx) this.emit({ points });
    } catch (e) {
      if (this.disposed || this.index !== idx) return;
      this.deps.warn?.(`Snow point forecasts unavailable: ${errMsg(e)}`);
      this.emit({ points: null });                        // never keep an older run's points next to this run
    } finally {
      if (this.loadingPoints === idx) this.loadingPoints = null;
    }
  }

  private async json(url: string, noCache: boolean): Promise<unknown> {
    const signal = timeoutSignal(JSON_TIMEOUT_MS, this.ac.signal);
    const r = await this.deps.fetch(url, { signal, cache: noCache ? "no-cache" : "default" });
    if (!r.ok) throw new SnowDataError(`Snow forecast unavailable (${r.status})`);
    return r.json();
  }

  // ------------------------------------------------------------------------------------------------ textures and frame

  private update(): void {
    const idx = this.index, urls = this.urls;
    if (this.disposed || !idx || !urls) return;
    const v = this.view, n = this.hours.length;
    const t = this.time === null || Number.isNaN(this.time) ? this.times[0] : this.time;
    const pick = pickSnowSteps(this.hours, this.times[0], t);
    const aId = urls.step(pick.ia), bId = pick.mix === 0 && !v.playing ? aId : urls.step(pick.ib), gId = urls.geometry;
    const liftStep = pick.mix < 0.5 ? pick.ia : pick.ib;  // lift is instantaneous: nearest step, no blend (DESIGN 5.4)
    const liftOn = v.showLift && !!idx.lift?.shown;
    const liftId = liftOn && idx.steps[liftStep].lift ? urls.lift(liftStep) : null;
    const groundId = v.show === "ground" && idx.ground ? urls.ground : null;
    const next = pick.ib + 1;
    const want: [string, SnowImageKind][] = [[gId, "geometry"], [aId, "step"], [bId, "step"]];
    if (liftId) want.push([liftId, "lift"]);
    if (groundId) want.push([groundId, "ground"]);
    if (v.playing && next < n) {                                        // decode one step ahead (and its lift when shown)
      want.push([urls.step(next), "step"]);
      if (liftOn && idx.steps[next].lift) want.push([urls.lift(next), "lift"]);
    }
    this.wanted = new Set(want.map(w => w[0]));
    for (const [id, tex] of this.ready) if (!this.wanted.has(id)) { closeTex(tex); this.ready.delete(id); }
    for (const [id, kind] of want) this.ensure(id, kind);
    if (v.playing) for (let k = next + 1; k <= next + 2 && k < n; k++) this.prefetchBlob(urls.step(k));

    const broken = [gId, aId, bId].find(id => this.failed.has(id));
    if (broken) { this.emit({ error: this.failed.get(broken)! }); return; }
    const tex = (id: string | null) => (id ? this.handed.get(id) ?? this.ready.get(id) ?? null : null);
    const a = tex(aId), b = tex(bId), geometry = tex(gId);
    const lift = liftId && !this.failed.has(liftId) ? tex(liftId) : null;       // a missing lift/ground file shows without it
    const ground = groundId && !this.failed.has(groundId) ? tex(groundId) : null;
    const waiting = (id: string | null, got: SnowTex | null) => !!id && !got && !this.failed.has(id);
    if (!a || !b || !geometry || waiting(liftId, lift) || waiting(groundId, ground)) return;   // keep the previous frame

    const used = new Map<string, SnowTex>();
    for (const x of [geometry, a, b, lift, ground]) if (x) { used.set(x.id, x); this.ready.delete(x.id); }
    this.handed = used;
    const key = [idx.run, a.id, b.id, pick.mix.toFixed(3), lift?.id ?? "-", ground?.id ?? "-", v.look, v.show,
      +v.showLine, +v.showLift, +v.playing, +v.paintOn].join("|");
    const prev = this.snap.frame;
    const frame: SnowFrame = prev && prev.key === key && prev.t === t && prev.index === idx && prev.a === a && prev.b === b
      && prev.geometry === geometry && prev.lift === lift && prev.ground === ground ? prev
      : { key, index: idx, t, mix: pick.mix, a, b, geometry, lift, ground, look: v.look, show: v.show, showLine: v.showLine,
          showLift: v.showLift, playing: v.playing, paintOn: v.paintOn };
    this.emit({ frame, error: null });
  }

  private ensure(id: string, kind: SnowImageKind): void {
    if (this.handed.has(id) || this.ready.has(id) || this.pending.has(id) || this.failed.has(id)) return;
    this.pending.add(id);
    (async () => {
      const blob = await this.blob(id);
      if (this.disposed || !this.wanted.has(id)) return;
      const layers = await this.deps.decode(blob, snowImageSpec(kind));
      const tex: SnowTex = { id, layers };
      if (this.disposed || !this.wanted.has(id)) closeTex(tex);
      else this.ready.set(id, tex);
    })().then(
      () => { this.pending.delete(id); if (!this.disposed) this.update(); },
      e => { this.pending.delete(id); if (this.disposed) return; this.failed.set(id, errMsg(e, "Snow forecast image unavailable")); this.update(); },
    );
  }

  private blob(url: string): Promise<Blob> {
    return (this.deps.blobs ?? SNOW_BLOBS).get(url, async () => {
      const r = await this.deps.fetch(url, { signal: timeoutSignal(BLOB_TIMEOUT_MS) });
      if (!r.ok) throw new SnowDataError(`Snow forecast image unavailable (${r.status})`);
      return r.blob();
    });
  }

  private prefetchBlob(url: string): void { this.blob(url).catch(() => {}); }

  private emit(patch: Partial<SnowFieldResult>): void {
    const s = this.snap, next = { ...s, ...patch };
    if (next.index === s.index && next.frame === s.frame && next.points === s.points && next.error === s.error) return;
    this.snap = next;
    for (const cb of [...this.listeners]) cb();
  }
}

// ---------------------------------------------------------------------------------------------------------------- browser wiring

/** Decoder backed by one module Worker per client; replies for abandoned jobs are closed on arrival. */
function workerDecoder(): Pick<SnowClientDeps, "decode" | "close"> {
  let worker: Worker | null = null, seq = 0;
  const waiting = new Map<number, { resolve: (l: ImageBitmap[]) => void; reject: (e: Error) => void }>();
  const failAll = (message: string) => { for (const j of waiting.values()) j.reject(new SnowDataError(message)); waiting.clear(); };
  const get = (): Worker => {
    if (worker) return worker;
    const w = new Worker(new URL("./snowDecode.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<SnowDecodeResponse>) => {
      const job = waiting.get(e.data.id);
      if (!job) { e.data.layers.forEach(b => b.close()); return; }
      waiting.delete(e.data.id);
      if (e.data.error) job.reject(new SnowDataError(e.data.error)); else job.resolve(e.data.layers);
    };
    w.onerror = e => { failAll(e.message || "Snow decoder could not load"); w.terminate(); if (worker === w) worker = null; };
    worker = w;
    return w;
  };
  return {
    decode: (blob, spec) => new Promise<ImageBitmap[]>((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      const req: SnowDecodeRequest = { id, blob, spec };
      get().postMessage(req);
    }),
    close: () => { worker?.terminate(); worker = null; failAll("Snow decode cancelled"); },
  };
}

function browserDeps(): SnowClientDeps {
  return { fetch: (url, init) => fetch(url, init), ...workerDecoder(), warn: m => console.warn(m) };
}

/** Holds the current client so React subscribes once per hook instance. */
class SnowStore {
  private client: SnowFieldClient | null = null;
  private unsub: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private time: number | null = null;
  private view: Partial<SnowView> = DEFAULT_SNOW_VIEW;
  subscribe = (cb: () => void): (() => void) => { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; };
  getSnapshot = (): SnowFieldResult => this.client?.getSnapshot() ?? EMPTY;
  attach(c: SnowFieldClient): void {
    this.unsub?.();
    this.client = c;
    c.setView(this.view); c.setTime(this.time);
    this.unsub = c.subscribe(this.notify);
    this.notify();
  }
  detach(c: SnowFieldClient): void {
    if (this.client !== c) return;
    this.unsub?.(); this.unsub = null; this.client = null;
    this.notify();
  }
  setTime(t: number | null): void { this.time = t; this.client?.setTime(t); }
  setView(v: Partial<SnowView>): void { this.view = v; this.client?.setView(v); }
  retire(idx: SnowIndex): void { this.client?.retire(idx); }
  private notify = (): void => { for (const cb of [...this.listeners]) cb(); };
}

const serverSnapshot = (): SnowFieldResult => EMPTY;

/**
 * Snow data for the map (C12). `on` = snow mode; `base` = `snowSourceBase(searchParams, cacheBase)`; `time` = epoch ms to show
 * (null = run origin). Re-checks the manifest every minute while the page is visible, and on `visibilitychange` / `online`.
 */
export function useSnowField(on: boolean, base: string, time: number | null, view?: Partial<SnowView>, retry = 0): SnowFieldResult {
  const [store] = useState(() => new SnowStore());
  const look = view?.look ?? DEFAULT_SNOW_VIEW.look, show = view?.show ?? DEFAULT_SNOW_VIEW.show;
  const showLine = view?.showLine ?? DEFAULT_SNOW_VIEW.showLine, showLift = view?.showLift ?? DEFAULT_SNOW_VIEW.showLift;
  const playing = view?.playing ?? DEFAULT_SNOW_VIEW.playing, paintOn = view?.paintOn ?? DEFAULT_SNOW_VIEW.paintOn;
  useEffect(() => { store.setTime(time); }, [store, time]);
  useEffect(() => { store.setView({ look, show, showLine, showLift, playing, paintOn }); }, [store, look, show, showLine, showLift, playing, paintOn]);
  useEffect(() => {
    if (!on || !base) return;
    const client = new SnowFieldClient(base, browserDeps());
    store.attach(client);
    const unwatch = watchLiveSnow(() => client.poll(), 60_000);
    return () => {
      unwatch();
      store.detach(client);
      client.dispose();
    };
  }, [on, base, store, retry]);
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
  const expired = useSnowExpiry(on && !isDirectSnowIndex(base) ? snap.index?.inputs.nbm.cycle : undefined);
  useEffect(() => { if (expired && snap.index) store.retire(snap.index); }, [expired, snap.index, store]);
  if (expired) return { ...EMPTY, error: SNOW_DELAYED };
  return on ? snap : EMPTY;
}
