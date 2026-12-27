/**
 * Snow textures on the GPU (F-A; docs/snow-contracts.md C2, C12 and docs/snow-design.md 5.2 F10, 5.3 are binding).
 *
 * A module singleton owns every snow texture, so nothing about snow is ever a deck TileLayer prop (F10: any prop change
 * re-runs `renderSubLayers` for every terrain tile):
 * - a fixed ring of 3 step textures (`rgba8unorm` 2d-array, nx x ny x 4 layers: A, B and one spare that keeps the previous
 *   step for scrubbing back); A and B are slot indices, the texture objects keep their identity;
 * - geometry (`rgba8unorm` 2D, once per `dem_hash`), lift (`r8unorm`, `rgba8unorm` if the r8 upload fails; NEAREST, read with
 *   `texelFetch`) and ground (step layout, allocated only while a frame carries it);
 * - 1 x 1 placeholders per device, so all five C12 samplers are bound on every draw.
 *
 * Uploads run one layer per animation frame (an 18.4 MB step never lands in one frame), each `copyExternalImage` of one
 * Worker-cropped bitmap (`z: L, depth: 1`; luma 9.4 cannot offset into a source) followed by `bitmap.close()`. Bitmap ownership
 * follows `SnowTex` in lib/snow.ts: every bitmap handed over in a frame is uploaded or closed here.
 *
 * What is shown is always a consistent, fully uploaded set: until step B is resident the paint shows step A alone (mixT 0),
 * until a new step A is resident it keeps the previous pair (an upload never targets a slot that is on screen). Textures are
 * never destroyed by terrain tiles; `setSnowFrame(null)` (snow mode off) releases them.
 */
import type { Device, Texture } from "@luma.gl/core";
import type { SnowFrame, SnowTex } from "@/lib/snow";
import { SNOW_GRID_E, SNOW_GRID_N, type SnowPaintState, type SnowSamplerName } from "./snowShader";

// ---------------------------------------------------------------------------------------------------------------- C12 API types

/** C12: a/b are the fixed ring textures bound to the A/B slots. */
export interface SnowGpuTextures { a: Texture; b: Texture; ground: Texture | null; geom: Texture; lift: Texture | null; mixT: number; key: string }
/** What the terrain draw reads (a superset of the C12 shape). `paint` = false while ground is shown but not yet resident. */
export interface SnowGpuState extends SnowGpuTextures, SnowPaintState {}

type Grid = SnowPaintState["grid"];
type Scheduler = (cb: () => void) => void;
/** id = what the slot is (being) filled with; ready = the id whose full content the texture holds now (a one-layer texture
 *  keeps showing its previous content until the next upload replaces it in one go). */
interface Slot { tex: Texture | null; id: string | null; mask: number; src: SnowTex | null; used: number; ready: string | null }
const LAYERS_STEP = 4;
const NEAREST = { minFilter: "nearest", magFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" } as const;
const full = (n: number) => (1 << n) - 1;
const emptySlot = (): Slot => ({ tex: null, id: null, mask: 0, src: null, used: 0, ready: null });
const sameGrid = (a: Grid, b: Grid) => a.west === b.west && a.south === b.south && a.east === b.east && a.north === b.north && a.nx === b.nx && a.ny === b.ny;

/** Every texture a frame hands over (bitmap ownership passes to the uploader, lib/snow.ts `SnowTex`). */
export function frameTextures(f: SnowFrame): SnowTex[] {
  const out: SnowTex[] = [];
  for (const t of [f.geometry, f.a, f.b, f.lift, f.ground]) if (t && !out.includes(t)) out.push(t);
  return out;
}

/** Close every still-open bitmap of `t` except those also held by `keep`. */
function closeTex(t: SnowTex | null | undefined, keep?: SnowTex | null) {
  if (!t) return;
  t.layers.forEach((b, i) => {
    if (b && !(keep && keep.layers.includes(b))) b.close();
    t.layers[i] = null;
  });
}

/** Placeholders per device (never destroyed: shared by every tile for the device's lifetime). */
const placeholders = new WeakMap<Device, { array: Texture; tex2d: Texture }>();
export function snowPlaceholders(device: Device): { array: Texture; tex2d: Texture } {
  let p = placeholders.get(device);
  if (!p) {
    // WebGL zero-initialises texture storage: flag 0 everywhere = "no forecast", lift code 0, geometry 0
    p = {
      array: device.createTexture({ id: "snow-empty-array", dimension: "2d-array", format: "rgba8unorm", width: 1, height: 1, depth: LAYERS_STEP, mipLevels: 1, sampler: NEAREST }),
      tex2d: device.createTexture({ id: "snow-empty-2d", dimension: "2d", format: "rgba8unorm", width: 1, height: 1, mipLevels: 1, sampler: NEAREST }),
    };
    placeholders.set(device, p);
  }
  return p;
}

/** The five sampler bindings for one draw: the resident textures, placeholders for anything absent. */
export function snowBindings(device: Device, s: SnowGpuTextures | null): Record<SnowSamplerName, Texture> {
  const p = snowPlaceholders(device);
  return { snowA: s?.a ?? p.array, snowB: s?.b ?? p.array, snowGround: s?.ground ?? p.array, snowGeom: s?.geom ?? p.tex2d, snowLift: s?.lift ?? p.tex2d };
}

export interface SnowGpuOptions {
  /** Runs `cb` on the next animation frame (default `requestAnimationFrame`; tests pass a manual queue). */
  schedule?: Scheduler;
  warn?: (msg: string) => void;
}

export class SnowGpu {
  private device: Device | null = null;
  private supported: boolean | null = null;
  private frame: SnowFrame | null = null;
  private grid: Grid = SNOW_GRID_N;
  private liftGrid: Grid = SNOW_GRID_E;
  private ring: Slot[] = [emptySlot(), emptySlot(), emptySlot()];
  private geom: Slot = emptySlot();
  private lift: Slot = emptySlot();
  private ground: Slot = emptySlot();
  private liftFormat: "r8unorm" | "rgba8unorm" = "r8unorm";
  /** F3: the first r8 upload is checked with gl.getError (a GPU sync); after one success, never again. */
  private liftVerified = false;
  private shown: { a: number; b: number; mix: number } | null = null;
  private state: SnowGpuState | null = null;
  private listeners = new Set<() => void>();
  private scheduled = false;
  private tick = 0;
  private playStepBOnly = false;
  private warned = new Set<string>();
  private readonly schedule: Scheduler;
  private readonly warnFn: (msg: string) => void;
  /** Layers uploaded so far (tests and `?perf`). */
  uploads = 0;

  constructor(opts: SnowGpuOptions = {}) {
    this.schedule = opts.schedule ?? ((cb) => { if (typeof requestAnimationFrame === "function") requestAnimationFrame(cb); else setTimeout(cb, 16); });
    this.warnFn = opts.warn ?? ((m) => console.warn(m));
  }

  // ------------------------------------------------------------------------------------------------------------ public API

  /** The device the terrain draws with (called from every terrain tile draw; cheap when unchanged). */
  attachDevice(device: Device): void {
    if (this.device === device) return;
    if (this.device) this.releaseAll();        // textures belong to the old device (context recreated)
    this.device = device;
    this.supported = device.limits.maxTextureDimension2D >= 2048;
    if (!this.supported) this.warnOnce("snow: maxTextureDimension2D < 2048, snow mode unavailable");
    this.kick();
  }
  /** Full map teardown. Do not upload a new map's bitmaps into the device
   * from a destroyed canvas while its replacement is still loading tiles. */
  detachDevice(): void {
    this.scheduled = false;
    this.setFrame(null);
    this.device = null;
    this.supported = null;
    this.liftFormat = "r8unorm";
    this.liftVerified = false;
  }

  /** null until a device is attached; false when the GPU cannot hold the whole-extent textures (snow mode must not start). */
  isSupported(): boolean | null { return this.supported; }

  setFrame(frame: SnowFrame | null): void {
    if (frame === this.frame) return;
    const prev = this.frame;
    if (!frame) {
      this.frame = null;
      this.releaseAll();
      if (prev) for (const t of frameTextures(prev)) closeTex(t);
      this.publish(true);
      return;
    }
    this.frame = frame;
    const live = new Set<SnowTex>(frameTextures(frame));
    const g = frame.index.grid, lg = frame.index.lift?.grid ?? SNOW_GRID_E;
    if (!sameGrid(g, this.grid) || !sameGrid(lg, this.liftGrid)) { this.releaseAll(live); this.grid = g; this.liftGrid = lg; }
    // every bitmap handed over is ours: adopt it into the slot that holds its id, or keep it pending
    this.adopt(this.geom, frame.geometry, 1);
    for (const t of frame.a === frame.b ? [frame.a] : [frame.a, frame.b]) {
      const s = this.ring.find(r => r.id === t.id);
      if (s) this.adopt(s, t, LAYERS_STEP);
    }
    if (frame.lift) this.adopt(this.lift, frame.lift, 1);
    if (frame.ground) this.adopt(this.ground, frame.ground, LAYERS_STEP);
    // textures that left the frame will never be uploaded from (a re-entering texture comes as a new object with fresh
    // bitmaps): close what they still hold, pending slot sources included (a slot keeps its uploaded layers and id)
    if (prev) for (const t of frameTextures(prev)) if (!live.has(t)) closeTex(t);
    for (const s of [...this.ring, this.geom, this.lift, this.ground]) if (s.src && !live.has(s.src)) { closeTex(s.src); s.src = null; }
    if (!frame.lift && this.lift.tex) this.dropSlot(this.lift);
    if (!frame.ground && this.ground.tex) this.dropSlot(this.ground);
    this.publish(false);
    this.kick();
  }

  /** Current textures; null until geometry and step A are resident. Same object while nothing changed. */
  get(): SnowGpuState | null { return this.state; }

  // Playback must wait for the selected textures, including interpolated hours.
  displayed(): SnowFrame | null {
    const f = this.frame;
    if (!f || !this.state || !this.state.paint || this.ringIndex(f.a.id) < 0 || this.ringIndex(f.b.id) < 0) return null;
    return f;
  }

  subscribe(cb: () => void): () => void { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }

  /** DESIGN F2 fallback: while playing, sample step B only (mixT 1). Off by default. */
  setPlayStepBOnly(on: boolean): void { if (this.playStepBOnly !== on) { this.playStepBOnly = on; this.publish(false); } }

  /** Runs one upload step now (the scheduler calls this; tests call it directly). Returns true if more work remains. */
  pump(): boolean {
    this.scheduled = false;
    this.tick++;
    const did = this.uploadOne();
    this.publish(did);
    const more = this.hasWork();
    if (more) this.kick();
    return more;
  }

  // ------------------------------------------------------------------------------------------------------------ internals

  private kick() {
    if (this.scheduled || !this.device || !this.supported || !this.frame || !this.hasWork()) return;
    const device = this.device;
    this.scheduled = true;
    this.schedule(() => { if (this.scheduled && device === this.device) this.pump(); });
  }

  private warnOnce(msg: string) { if (!this.warned.has(msg)) { this.warned.add(msg); this.warnFn(msg); } }

  /** A different object for the id this slot holds: close what is already uploaded, take the rest as the new source. */
  private adopt(slot: Slot, t: SnowTex, layers: number) {
    if (slot.id !== t.id || slot.src === t) return;
    for (let L = 0; L < layers; L++) if (slot.mask & (1 << L)) { t.layers[L]?.close(); t.layers[L] = null; }
    closeTex(slot.src, t);
    slot.src = t;
  }

  /** Destroys the slot's texture; its pending source is closed unless the current frame still hands it over (`keep`). */
  private dropSlot(slot: Slot, keep?: Set<SnowTex>) {
    if (slot.src && !keep?.has(slot.src)) closeTex(slot.src);
    slot.tex?.destroy();
    Object.assign(slot, emptySlot());
  }

  private releaseAll(keep?: Set<SnowTex>) {
    for (const s of [...this.ring, this.geom, this.lift, this.ground]) this.dropSlot(s, keep);
    this.shown = null;
    if (this.state) { this.state = null; this.notify(); }     // never leave destroyed textures on screen
  }

  private notify() { for (const cb of [...this.listeners]) cb(); }

  private resident(slot: Slot, id: string, layers: number) { return slot.id === id && slot.mask === full(layers) && !!slot.tex; }
  private ringIndex(id: string) { return this.ring.findIndex(r => r.id === id && r.mask === full(LAYERS_STEP) && !!r.tex); }

  /** Next upload as [slot, source, layer count, kind] or null. Priority: geometry, ground (when shown), A, B, lift, ground. */
  private nextJob(): { slot: Slot; tex: SnowTex; layers: number; kind: "geom" | "step" | "lift" | "ground" } | null {
    const f = this.frame;
    if (!f) return null;
    const jobs: { slot: Slot | null; tex: SnowTex; layers: number; kind: "geom" | "step" | "lift" | "ground" }[] = [];
    jobs.push({ slot: this.geom, tex: f.geometry, layers: 1, kind: "geom" });
    if (f.ground && f.show === "ground") jobs.push({ slot: this.ground, tex: f.ground, layers: LAYERS_STEP, kind: "ground" });
    jobs.push({ slot: null, tex: f.a, layers: LAYERS_STEP, kind: "step" });
    if (f.b.id !== f.a.id) jobs.push({ slot: null, tex: f.b, layers: LAYERS_STEP, kind: "step" });
    if (f.lift) jobs.push({ slot: this.lift, tex: f.lift, layers: 1, kind: "lift" });
    if (f.ground && f.show !== "ground") jobs.push({ slot: this.ground, tex: f.ground, layers: LAYERS_STEP, kind: "ground" });
    for (const j of jobs) {
      let slot = j.slot;
      if (j.kind === "step") {
        slot = this.ring.find(r => r.id === j.tex.id) ?? null;
        if (!slot) {
          slot = this.freeSlot(f);
          if (!slot) continue;                                   // every free slot is on screen: wait for A to land
        }
      }
      if (!slot) continue;
      if (this.resident(slot, j.tex.id, j.layers)) continue;
      if (slot.id !== j.tex.id) {                              // (re)start this slot on a new id
        closeTex(slot.src, j.tex);
        slot.id = j.tex.id; slot.mask = 0; slot.src = j.tex;
      }
      const L = [...Array(j.layers).keys()].find(k => !(slot.mask & (1 << k)) && j.tex.layers[k]);
      if (L === undefined) {
        // the remaining layers have no bitmap (already closed): nothing can be uploaded until the client re-sends them
        this.warnOnce(`snow: ${j.kind} ${j.tex.id} has no bitmaps left to upload`);
        continue;
      }
      return { slot, tex: j.tex, layers: j.layers, kind: j.kind };
    }
    return null;
  }

  /** A ring slot for a new step id: never one on screen nor one holding A or B; least recently used first. */
  private freeSlot(f: SnowFrame): Slot | null {
    const busy = new Set<number>();
    if (this.shown) { busy.add(this.shown.a); busy.add(this.shown.b); }
    this.ring.forEach((r, i) => { if (r.id !== null && (r.id === f.a.id || r.id === f.b.id)) busy.add(i); });
    let best: Slot | null = null;
    this.ring.forEach((r, i) => { if (!busy.has(i) && (!best || r.used < best.used)) best = r; });
    return best;
  }

  private hasWork(): boolean { return !!this.nextJob(); }

  private ensureTexture(slot: Slot, kind: "geom" | "step" | "lift" | "ground"): Texture {
    if (slot.tex) return slot.tex;
    const d = this.device!;
    const g = kind === "lift" ? this.liftGrid : this.grid;
    const array = kind === "step" || kind === "ground";
    slot.tex = d.createTexture({
      id: `snow-${kind}${kind === "step" ? this.ring.indexOf(slot) : ""}`, dimension: array ? "2d-array" : "2d",
      format: kind === "lift" ? this.liftFormat : "rgba8unorm", width: g.nx, height: g.ny, ...(array ? { depth: LAYERS_STEP } : {}),
      mipLevels: 1, sampler: NEAREST,
    });
    return slot.tex;
  }

  private uploadOne(): boolean {
    if (!this.device || !this.supported) return false;
    const job = this.nextJob();
    if (!job) return false;
    const { slot, tex, kind } = job;
    const L = [...Array(job.layers).keys()].find(k => !(slot.mask & (1 << k)) && tex.layers[k])!;
    const bmp = tex.layers[L]!;
    const g = kind === "lift" ? this.liftGrid : this.grid;
    tex.layers[L] = null;
    if (bmp.width !== g.nx || bmp.height !== g.ny) {
      this.warnOnce(`snow: ${kind} bitmap ${bmp.width} x ${bmp.height}, expected ${g.nx} x ${g.ny}`);
      bmp.close();
      return false;
    }
    try {
      const t = this.ensureTexture(slot, kind);
      const gl = kind === "lift" && !this.liftVerified ? (this.device as unknown as { gl?: WebGL2RenderingContext }).gl : undefined;
      if (gl) for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) { /* drain earlier errors */ }
      t.copyExternalImage({ image: bmp, x: 0, y: 0, z: kind === "step" || kind === "ground" ? L : 0, width: g.nx, height: g.ny, depth: 1, mipLevel: 0 });
      if (gl && this.liftFormat === "r8unorm" && gl.getError() !== gl.NO_ERROR) {
        // F3: r8 upload from an ImageBitmap refused: fall back to rgba8 (the shader reads .r either way)
        this.warnOnce("snow: r8 lift upload failed, using rgba8");
        this.liftFormat = "rgba8unorm";
        t.destroy(); slot.tex = null;
        this.ensureTexture(slot, kind).copyExternalImage({ image: bmp, x: 0, y: 0, z: 0, width: g.nx, height: g.ny, depth: 1, mipLevel: 0 });
      }
      if (gl) this.liftVerified = true;
    } catch (e) {
      this.warnOnce(`snow: upload failed (${kind}): ${e instanceof Error ? e.message : String(e)}`);
      bmp.close();
      return false;
    }
    bmp.close();
    slot.mask |= 1 << L;
    if (slot.mask === full(job.layers)) slot.ready = slot.id;
    slot.used = this.tick;
    this.uploads++;
    return true;
  }

  /** Recompute what is on screen; notify when it changed (or after an upload). */
  private publish(uploaded: boolean) {
    const f = this.frame;
    let next: SnowGpuState | null = null;
    if (f && this.device && this.supported && this.resident(this.geom, f.geometry.id, 1)) {
      const ia = this.ringIndex(f.a.id), ib = f.b.id === f.a.id ? ia : this.ringIndex(f.b.id);
      if (ia >= 0) this.shown = ib >= 0 ? { a: ia, b: ib, mix: f.b.id === f.a.id ? 0 : f.mix } : { a: ia, b: ia, mix: 0 };
      else if (this.shown && !(this.ring[this.shown.a].mask === full(LAYERS_STEP) && this.ring[this.shown.b].mask === full(LAYERS_STEP))) this.shown = null;
      if (this.shown) {
        const sa = this.ring[this.shown.a], sb = this.ring[this.shown.b];
        sa.used = sb.used = this.tick;
        const mix = this.playStepBOnly && f.playing && this.shown.a !== this.shown.b ? 1 : this.shown.mix;
        // lift is instantaneous (nearest step): until the next one lands (one upload) the previous one stays, no flicker
        const liftOk = !!f.lift && !!this.lift.tex && this.lift.ready !== null;
        const groundOk = !!f.ground && this.resident(this.ground, f.ground.id, LAYERS_STEP);
        const groundOn = f.show === "ground";
        const paint = !groundOn || groundOk, rampOn = f.paintOn;
        const look: 0 | 1 = f.look === "white" ? 1 : 0;
        const key = [look, mix.toFixed(3), `${this.shown.a}:${sa.id}`, `${this.shown.b}:${sb.id}`, f.showLine ? 1 : 0,
          liftOk && f.showLift ? `1:${this.lift.ready}` : 0, groundOn ? `1:${groundOk ? f.ground!.id : "-"}` : 0, paint ? 1 : 0, rampOn ? 1 : 0, this.geom.id].join("|");
        const prev = this.state;
        next = prev && prev.key === key ? prev : {
          a: sa.tex!, b: sb.tex!, geom: this.geom.tex!, lift: liftOk ? this.lift.tex : null, ground: groundOk ? this.ground.tex : null,
          mixT: mix, key, paint, rampOn, look, lineOn: f.showLine, liftOn: f.showLift && liftOk, groundOn,
          code: f.index.code, liftMax: f.index.lift?.sMaxMmH ?? 20, grid: this.grid, liftGrid: this.liftGrid,
        };
      }
    }
    const changed = next !== this.state;
    this.state = next;
    if (changed || uploaded || next) this.notify();
  }
}

// ---------------------------------------------------------------------------------------------------------------- singleton (C12)

const gpu = new SnowGpu();
/** C12: queues per-layer uploads (one layer per animation frame); null releases every snow texture (snow mode off). */
export function setSnowFrame(frame: SnowFrame | null): void { gpu.setFrame(frame); }
/** C12: null until geometry and step A are resident. */
export function snowDisplayed() { return gpu.displayed(); }
export function getSnowTextures(): SnowGpuState | null { return gpu.get(); }
/** C12: fires after an upload or a change of what is shown; the map owner calls `map.triggerRepaint()`. */
export function subscribeSnow(cb: () => void): () => void { return gpu.subscribe(cb); }
/** Called by the terrain tiles with their device (textures are created lazily on it). */
export function attachSnowDevice(device: Device): void { gpu.attachDevice(device); }
export function detachSnowDevice(): void { gpu.detachDevice(); }
/** false when the GPU's maxTextureDimension2D is under 2048 (snow mode must not start); null before the first terrain draw. */
export function snowGpuSupported(): boolean | null { return gpu.isSupported(); }
/** DESIGN F2: sample step B only while playing, if the real-GPU pass misses the frame budget. */
export function setSnowPlayStepBOnly(on: boolean): void { gpu.setPlayStepBOnly(on); }
