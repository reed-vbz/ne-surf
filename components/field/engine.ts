import type { FieldView } from "@/lib/fieldClock";
import { renderer, type Slice } from "./gpu";
import type { Hit, Scene } from "./graphics";
import { anchors, annotate, hitAt, vectors, rays, wavefronts } from "./graphics";
import { paperMap, wire } from "./fallback";
import type { Flat, Perspective, Pan, Camera } from "./view";
import { mapView, home, zoom, aim, tween, ridge } from "./view";
import type { Atlas, Terrain, Point, Relief } from "./assets";
import { clamp } from "./layers";
import type { Raster } from "./grids";
import type { Detail } from "./fetchField";

export interface ChartProps extends Scene {
  view: FieldView;
  atlas: Atlas | null;
  terrain: Terrain | null;
  detail: Relief | null;
  raster: Raster | null;
  slice: Slice;
  preset: number;
  onPick: (p: Hit) => void;
  onOrbit: () => void;
  onHome: () => void;
  onPause: () => void;
  onDetail: (request: Detail | null) => void;
  onBackup: (used: boolean) => void;
}
type Hold = { id: number; x: number; y: number; sx: number; sy: number; t: number; drag: boolean };
const sizeOf = (v: Flat): Detail | null => {
  const z = clamp(Math.round(Math.log2(((v.scale * 360) / 256) * 0.82)), 8, 13);
  const unit = 360 / 2 ** z;
  const left = (v.x + 180 - v.w / v.scale / 2) / unit,
    top = (v.y + 180 - v.h / v.scale / 2) / unit;
  const x = Math.floor(left),
    y = Math.floor(top);
  const w = Math.ceil(left + v.w / v.scale / unit) - x,
    h = Math.ceil(top + v.h / v.scale / unit) - y;
  return w * h <= 28 ? { kind: "detail", z, x, y, w, h } : null;
};

export function createChart(
  host: HTMLElement,
  stage: HTMLCanvasElement,
  symbols: HTMLCanvasElement,
  motion: HTMLCanvasElement,
) {
  const ctx = symbols.getContext("2d")!,
    wind = motion.getContext("2d")!;
  const needle = host.querySelector<HTMLElement>("[data-bearing]")!;
  const quiet = matchMedia("(prefers-reduced-motion:reduce)");
  const listeners = new AbortController(),
    options = { signal: listeners.signal };
  const pointers = new Map<number, Hold>();
  let gpu: ReturnType<typeof renderer> = null;
  let data: ChartProps, flat: Flat | undefined, model: Perspective | undefined, pan: Pan | undefined;
  let cam: Camera | undefined,
    anim: { start: number; from: Camera; to: Camera } | undefined,
    move = false;
  let hits: Hit[] = [],
    busy: Hit[] = [],
    reserved: Hit[] = [];
  let request = 0,
    settle = 0,
    tileTime = 0,
    resize = true,
    dirty = true,
    previous = 0,
    ratio = 1;
  let width = 0,
    height = 0,
    rayData: ReturnType<typeof rays> = null;
  let activeId = "",
    currentView: FieldView | undefined,
    selected = -1,
    hasMesh = false,
    lastTile = "",
    lastTrain = "";
  let slow = 0,
    lastMotion = 0,
    reduced = false;
  function schedule() {
    dirty = true;
    if (!request && !document.hidden) request = requestAnimationFrame(draw);
  }
  function release() {
    window.clearTimeout(settle);
    move = false;
    resize = true;
    schedule();
  }
  function interact() {
    if (!move) {
      resize = true;
      move = true;
      data.onPause();
    }
    anim = undefined;
    window.clearTimeout(settle);
    if (!pointers.size) settle = window.setTimeout(release, 150);
    schedule();
  }
  function context() {
    try {
      gpu = renderer(stage, schedule);
    } catch {
      gpu = null;
    }
    data.onBackup(!gpu);
    resize = true;
    schedule();
  }
  stage.addEventListener(
    "webglcontextlost",
    (e) => {
      e.preventDefault();
      gpu?.destroy();
      gpu = null;
      data.onBackup(true);
      schedule();
    },
    options,
  );
  stage.addEventListener("webglcontextrestored", context, options);
  function measure(rough: boolean) {
    const box = host.getBoundingClientRect();
    width = box.width;
    height = box.height;
    if (!width || !height) return;
    ratio = Math.min(devicePixelRatio, 2.25, Math.sqrt(3400000 / (width * height)));
    const terrain = data.view === "terrain";
    const maxRatio = terrain ? (reduced ? 0.85 : 1.2) : reduced ? 1 : 1.35;
    const maxPixels = reduced ? (terrain ? 340000 : 560000) : 1250000;
    const movingRatio = Math.min(ratio, maxRatio, Math.sqrt(maxPixels / (width * height)));
    for (const el of [stage, symbols, motion]) {
      // Resizing a canvas discards its entire backing store. Leave the
      // labels and vector overlay sharp and stable for the whole gesture.
      const density = el === stage && rough ? movingRatio : ratio;
      const w = Math.round(width * density),
        h = Math.round(height * density);
      if (el.width !== w) el.width = w;
      if (el.height !== h) el.height = h;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    wind.setTransform(ratio, 0, 0, ratio, 0, 0);
    reserved = Array.from(host.querySelectorAll<HTMLElement>("[data-avoid]"))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
      })
      .filter((b) => b.w > 0 && b.h > 0);
    resize = false;
  }
  function reset() {
    pan = undefined;
    cam = undefined;
    anim = undefined;
    move = false;
    resize = true;
    selected = -1;
    data.onHome();
    schedule();
  }
  let hasAnimation = false;
  function weatherMotion(t: number, animate: boolean) {
    // Static marks share the label pass. Updating another full-screen
    // transparent canvas for each pointer move is expensive on mobile.
    if (hasAnimation) wind.clearRect(0, 0, width, height);
    hasAnimation = animate;
    const view = model ?? flat;
    if (!view) return;
    const target = animate ? wind : ctx;
    target.save();
    if (model && data.terrain && rayData && data.paint.waves && data.train) {
      // The animated canvas sits above the labels. Use the same disjoint
      // marker and reading bounds as hit testing, even in reduced motion.
      target.beginPath();
      target.rect(0, 0, width, height);
      for (const { x, y, w, h } of hits) {
        // One extra pixel around the anti-aliased outline.
        target.roundRect(x - 1, y - 1, w + 2, h + 2, w === h ? w / 2 + 1 : 5);
      }
      target.clip("evenodd");
      wavefronts(target, model, data.terrain, rayData, data.train, t);
    }
    vectors(target, view, data, data.terrain, busy, t);
    target.restore();
  }
  function draw(t: number) {
    request = 0;
    if (!data || document.hidden) return;
    const mesh = data.view === "terrain" ? data.terrain : null;
    const pose = anim;
    if (pose) {
      const progress = clamp((t - pose.start) / 520, 0, 1);
      cam = tween(pose.from, pose.to, progress);
      dirty = true;
      if (progress >= 1) {
        anim = undefined;
        resize = true;
      }
    }
    const rough = move || !!anim;
    if (lastMotion) {
      // Sample the next frame only. Time between independent taps isn't
      // a missed frame, and time in the background doesn't count.
      const ms = t - lastMotion;
      lastMotion = 0;
      if (ms < 1200) {
        // Two slow frames, or one large stall. Don't swap backing
        // stores back and forth in the middle of the same gesture.
        slow = clamp(slow + (ms > 40 ? 2 : ms > 28 ? 1 : -0.025), 0, 5);
        if (!reduced && slow >= 1.9) {
          reduced = true;
          resize = true;
        }
      }
    }
    if (!rough && !slow) reduced = false;
    if (resize && dirty) measure(rough);
    if (width < 1 || height < 1) return;
    const refresh = dirty;
    if (refresh) {
      dirty = false;
      ctx.clearRect(0, 0, width, height);
      flat = undefined;
      model = undefined;
      busy = [];
      hits = [];
      if (data.view === "terrain" && mesh) {
        cam ??= aim(mesh, Math.max(0, selected), data.place.spot?.facing_deg);
        model = ridge(width, height, cam, mesh, data.paint.lift);
        if (gpu)
          try {
            gpu.terrain(model, data.paint, mesh, data.slice, rough, reduced);
          } catch (e) {
            console.error("Terrain renderer", e);
            gpu.destroy();
            gpu = null;
            data.onBackup(true);
          }
        if (!gpu) wire(ctx, model, mesh, rough);
        const labels = anchors(ctx, model, mesh, data, reserved);
        busy = labels.busy;
        hits = labels.hits;
        const train = data.train;
        const key = train && mesh.water && data.paint.waves ? [mesh.id, train.dp, train.tp, train.hs].join("/") : "";
        if (lastTrain !== key) {
          lastTrain = key;
          rayData = key ? rays(mesh, data.place, train) : null;
        }
      } else if (data.view !== "terrain") {
        pan ??= home(data.place.lon, data.place.lat, width, height, data.storm, !!data.place.spot);
        flat = mapView(width, height, pan);
        pan = { x: flat.x, y: flat.y, scale: flat.scale };
        if (data.atlas) {
          if (gpu)
            try {
              gpu.flat(flat, data.paint, data.atlas.land, data.detail, data.raster);
            } catch (e) {
              console.error("Regional renderer", e);
              gpu.destroy();
              gpu = null;
              data.onBackup(true);
            }
          if (!gpu) paperMap(ctx, flat, data.paint, data.atlas.land, data.raster, rough);
        } else {
          ctx.fillStyle = "#0e1e2a";
          ctx.fillRect(0, 0, width, height);
        }
        const labels = annotate(ctx, flat, data, reserved, data.atlas, rough);
        busy = labels.busy;
        hits = labels.hits;
        if (!rough && gpu && data.atlas) {
          const q = sizeOf(flat),
            key = JSON.stringify(q);
          if (key !== lastTile) {
            lastTile = key;
            window.clearTimeout(tileTime);
            tileTime = window.setTimeout(() => data.onDetail(q), 150);
          }
        }
      } else {
        ctx.fillStyle = "#0b1823";
        ctx.fillRect(0, 0, width, height);
      }
      if (needle) needle.style.transform = "rotate(" + -(model?.yaw ?? 0) + "deg)";
      if (rough) lastMotion = t;
      if ((mesh || data.atlas) && !host.dataset.chartReady) {
        host.dataset.chartReady = "1";
        window.dispatchEvent(new Event("noreast-chart-ready"));
      }
    }
    const live =
      !!model &&
      !!mesh &&
      !quiet.matches &&
      !(rough && reduced) &&
      !!gpu &&
      (mesh.water ? !!rayData && data.paint.waves : !!data.forecast && data.paint.winds);
    if (refresh || (live && t - previous > 47)) {
      previous = t;
      weatherMotion(live ? t : 0, live);
    }
    if ((anim || live || lastMotion) && !request) request = requestAnimationFrame(draw);
  }
  function update(next: ChartProps) {
    const initial = !data;
    data = next;
    if (initial) context();
    const has = !!data.terrain;
    if (data.place.id !== activeId || data.view !== currentView || (has && !hasMesh)) {
      if (activeId !== data.place.id || currentView === "storm" || data.view === "storm") pan = undefined;
      delete host.dataset.chartReady;
      activeId = data.place.id;
      currentView = data.view;
      cam = undefined;
      anim = undefined;
      selected = -1;
      lastTrain = "";
      rayData = null;
    }
    hasMesh = has;
    if (data.view === "terrain" && data.terrain && selected !== data.preset) {
      selected = data.preset;
      if (selected !== 3 || !cam) {
        const to = aim(data.terrain, selected, data.place.spot?.facing_deg);
        if (cam && !quiet.matches && gpu) anim = { start: performance.now(), from: cam, to };
        else cam = to;
      }
    }
    resize = true;
    schedule();
  }
  function adjust(factor: number, point: Point = [width / 2, height / 2]) {
    if (cam && data.view === "terrain") cam = { ...cam, k: clamp(cam.k * factor, 0.48, 4.6) };
    else if (flat) pan = zoom(mapView(width, height, pan ?? flat), point, point, factor);
    interact();
  }
  const coords = (e: PointerEvent | WheelEvent): Point => {
    const r = host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  function down(e: PointerEvent) {
    if (e.button !== 0 || pointers.size === 2) return;
    data.onPause();
    const [x, y] = coords(e);
    pointers.set(e.pointerId, { x, y, sx: x, sy: y, id: e.pointerId, t: performance.now(), drag: false });
    if (pointers.size === 2) for (const h of pointers.values()) h.drag = true;
    symbols.setPointerCapture(e.pointerId);
    anim = undefined;
  }
  function motionAt(e: PointerEvent) {
    const a = pointers.get(e.pointerId);
    if (!a) return;
    const [x, y] = coords(e);
    if (!a.drag && Math.hypot(x - a.sx, y - a.sy) < 4) return;
    const b = Array.from(pointers.values()).find((p) => p !== a);
    const mid = (u: number, v: number): Point => (b ? [(u + b.x) / 2, (v + b.y) / 2] : [u, v]);
    const pinch = b
      ? clamp(Math.hypot(x - b.x, y - b.y) / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), 0.75, 1.33)
      : 1;
    if (cam && data.view === "terrain") {
      if (b) cam = { ...cam, k: clamp(cam.k * pinch, 0.48, 4.6) };
      else {
        if (!a.drag) data.onOrbit();
        cam = { ...cam, yaw: cam.yaw + (x - a.x) * 0.32, pitch: clamp(cam.pitch + (y - a.y) * 0.25, 7, 82) };
      }
    } else if (flat) pan = zoom(mapView(width, height, pan ?? flat), mid(a.x, a.y), mid(x, y), pinch);
    a.x = x;
    a.y = y;
    a.drag = true;
    interact();
  }
  function up(e: PointerEvent) {
    const a = pointers.get(e.pointerId);
    if (!a) return;
    pointers.delete(e.pointerId);
    if (!a.drag && e.type === "pointerup" && performance.now() - a.t < 550) {
      const p = hitAt(hits, ...coords(e));
      if (p && (p.id || p.level != null || p.buoy)) data.onPick(p);
    }
    if (!pointers.size) release();
  }
  symbols.addEventListener("pointerdown", down, options);
  symbols.addEventListener("pointermove", motionAt, options);
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    symbols.addEventListener(ev, up, options);
  symbols.addEventListener(
    "dblclick",
    (e) => {
      if (!(e instanceof PointerEvent) || e.pointerType === "mouse") {
        const rect = host.getBoundingClientRect();
        adjust(1.65, [e.clientX - rect.left, e.clientY - rect.top]);
      }
    },
    options,
  );
  symbols.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      adjust(Math.exp(clamp(-e.deltaY * (e.ctrlKey ? 0.011 : e.deltaMode ? 0.036 : 0.0019), -0.4, 0.4)), coords(e));
    },
    { ...options, passive: false },
  );
  symbols.addEventListener(
    "keydown",
    (e) => {
      if (!["+", "=", "-", "Home", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      if (e.key === "Home") {
        reset();
        return;
      }
      if (!e.key.startsWith("Arrow")) {
        adjust(e.key === "-" ? 1 / 1.4 : 1.4);
        return;
      }
      const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft"),
        dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
      if (cam && data.view === "terrain") {
        data.onOrbit();
        cam = { ...cam, yaw: cam.yaw + dx * 10, pitch: clamp(cam.pitch - dy * 5, 7, 82) };
      } else if (flat)
        pan = { x: flat.x + (dx * 75) / flat.scale, y: flat.y + (dy * 75) / flat.scale, scale: flat.scale };
      interact();
    },
    options,
  );
  const changed = () => {
    lastMotion = 0;
    resize = true;
    schedule();
  };
  const observer = new ResizeObserver(changed);
  observer.observe(host);
  document.addEventListener("visibilitychange", changed, options);
  quiet.addEventListener("change", changed, options);
  document.fonts.addEventListener("loadingdone", changed, options);
  return {
    update,
    adjust,
    reset,
    destroy() {
      listeners.abort();
      observer.disconnect();
      cancelAnimationFrame(request);
      window.clearTimeout(settle);
      window.clearTimeout(tileTime);
      gpu?.destroy();
    },
  };
}
