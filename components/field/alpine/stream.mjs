import clearings from "./clearings.json";
import village from "./village.json";
import { parcel, photo, landscape, skyline } from "./load";
import { forestLayout } from "./grove.mjs";
import { placePatch, addPatch, improveRange, overlook } from "./ridges.mjs";
import { timeoutSignal } from "@/lib/abort";

// Optional optical refinement. Request only a settled, quantized patch of
// publicly mapped land. Never ask the device for a GPS location.
export function imagery(m, point) {
  const [cx, cy, side] = m.frame;
  const units = (side * 40075016.68557849) / m.detail.span;
  const x = Math.round(point[0] / 160) * 160,
    y = Math.round(point[1] / 160) * 160;
  const u = (cx - 0.5) * 40075016.68557849 + units * x,
    v = (0.5 - cy) * 40075016.68557849 + units * y;
  const radius = 240 * units;
  const bbox = [u - radius, v - radius, u + radius, v + radius].map((n) => n.toFixed(2)).join(",");
  const args = new URLSearchParams({
    bbox,
    bboxSR: "3857",
    imageSR: "3857",
    size: "1024,1024",
    format: "jpg",
    compressionQuality: "86",
    f: "image",
  });
  return {
    key: x + "/" + y,
    box: [x, y, 480, 1024],
    url:
      "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?" + args,
  };
}

// Fetch and decompress concurrently in the background, but don't swap a
// survey under a user's fingers or upload several large textures on one
// frame. The existing render loop drains this queue, with no idle timer.
export function uploadQueue(busy, requestFrame = () => {}) {
  const pending = [];
  let closed = false,
    used = false;
  return {
    /** @param {((view: unknown) => void) | null} [afterPaint] */
    ready(afterPaint = null, decoration = false) {
      if (closed) return false;
      if (!afterPaint && !used && !pending.length && !busy()) {
        used = true;
        return true;
      }
      return new Promise((resolve) => {
        pending.push({ resolve, afterPaint, decoration });
        if (decoration || !busy()) requestFrame();
      });
    },
    /** @param {unknown} [view] */
    frame(view = null, decorationOnly = false) {
      used = false;
      if (!pending.length || (!decorationOnly && busy())) return false;
      // A ride can paint village and canopy assets. Never change
      // heights, the terrain mesh or the active flight's view during a ride.
      const index = decorationOnly ? pending.findIndex(job => job.decoration && !job.afterPaint) : 0;
      if (index < 0) return false;
      used = true;
      const [{ resolve, afterPaint }] = pending.splice(index, 1);
      afterPaint?.(view);
      resolve(true);
      return decorationOnly ? true : !!afterPaint || pending.length > 0;
    },
    dispose() {
      closed = true;
      for (const { resolve } of pending) resolve(false);
      pending.length = 0;
    },
  };
}

export function stream(m, renderer, light, changed, isAerial, busy, overlookView, { requestFrame, capture }) {
  const uploads = uploadQueue(busy, requestFrame);
  let timer,
    request,
    ready = null,
    last = null,
    dead = false,
    lastRemote = 0;
  let surveyTimer,
    survey,
    requested = false,
    latest;
  const failed = new Set();
  const saved = () =>
    Boolean(navigator.connection?.saveData) || /(^|-)2g$/.test(navigator.connection?.effectiveType ?? "");
  // Keep optional layers out of the path to the first frame. Requests
  // share a cancellation scope and never replace a usable base survey.
  const extras = new AbortController();
  const { signal: extraSignal } = extras;
  async function overlay(folder, available) {
    if (!available.includes(m.id)) return null;
    try {
      const res = await fetch("/atlas/alpine/" + folder + "/" + m.id + ".json", {
        signal: timeoutSignal(12000, extraSignal),
        credentials: "omit",
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (dead || data.id !== m.id || m.frame.some((v, i) => Math.abs(v - data.frame[i]) > 1e-10))
        return null;
      return data;
    } catch {
      return null;
    }
  }
  async function pistes() {
    const [runs, buildings] = await Promise.all([
      overlay("clearings", clearings),
      overlay("village", village),
    ]);
    if ((!runs && !buildings) || !(await uploads.ready(null, true)) || dead) return;
    try {
      renderer.openings({ ...runs, ...buildings });
      if (buildings?.sites) m.sites = buildings.sites;
      if (runs) changed("clearings");
      if (buildings) changed("structures");
    } catch {
      // The original trail network remains available without either survey.
    }
  }
  // A dropped connection on the first ride should not leave this mountain
  // on the photographic fallback. Retry just the missing image once via
  // the same visibility, Data Saver and disposal gates as the initial job.
  const retried = new Set();
  async function forestImage(path, width, height, retry) {
    try {
      const res = await fetch("/atlas/alpine/" + path, {
        signal: timeoutSignal(width === height ? 18000 : 12000, extraSignal),
        credentials: "omit",
        cache: retried.has(path) ? "reload" : "default",
      });
      if (dead) return null;
      if (!res.ok) {
        if (res.status < 500 && res.status !== 408) return null;
        throw Error("Forest asset unavailable");
      }
      return await photo(await res.blob(), width, extraSignal, height);
    } catch {
      if (!dead && !retried.has(path)) {
        retried.add(path);
        pending.set(retry, 1250);
        resume();
      }
      return null;
    }
  }
  async function forest() {
    const side = forestLayout(m).local;
    const data = await forestImage("canopy/" + m.id + ".webp", side, side, forest);
    if (!data || !(await uploads.ready(null, true)) || dead) return;
    try {
      renderer.woodland(data);
      changed("forest");
      pending.set(boughs, 0);
      resume();
    } catch {
      // Imagery and mapped trails are still usable without forest data.
    }
  }
  async function boughs() {
    const atlas = await forestImage("boughs.webp", 1152, 768, boughs);
    if (!atlas || !(await uploads.ready(null, true)) || dead) return;
    try {
      renderer.branches(atlas);
      changed("branches");
    } catch {
      // Retain the canopy heights and simpler silhouettes on limited GPUs.
    }
  }
  async function beyond() {
    if (dead || saved() || document.hidden) return;
    try {
      const far = await skyline(m.frame, m.detail.span, timeoutSignal(22000, extraSignal));
      if ((await uploads.ready()) && !dead && !saved()) {
        renderer.skyline(far.canvas, far.width, far.offset);
        changed("skyline");
      }
      far.canvas.width = far.canvas.height = 1;
    } catch {
      // The original skyline has no dependency on this optional ring.
    }
  }
  // The distant trees have the same registration as the initial range.
  // They can finish during a ride, even while the higher resolution
  // ground survey has to wait for the user to give up the controls.
  async function surroundingForest(region) {
    const side = renderer.coverSide();
    if (!side || dead || saved()) return;
    try {
      const image = await landscape(region, extraSignal, side);
      try {
        if ((await uploads.ready(null, true)) && !dead) {
          renderer.woodland(image, true);
          changed("surroundings");
        }
      } finally {
        image.width = image.height = 1;
      }
    } catch {
      // Retain the range photography if the optional canopy is incomplete.
    }
  }
  async function horizon() {
    if (dead || document.hidden || saved()) return;
    try {
      const region = await parcel({ ridge: true, frame: m.frame, span: m.detail.span }, extraSignal);
      if (region.span !== m.range.span || region.size <= m.range.size || dead) return;
      void surroundingForest(region);
      if (!(await uploads.ready()) || dead) return;
      renderer.landscape(region, light());
      improveRange(m, region);
      changed("horizon");
    } catch {
      // The 28/56 km overview stays in place. Never blank a working scene.
    }
  }
  // One omnidirectional middle survey shares the neighboring peak's slot.
  // Only explicit travel can replace it. Turning the camera never streams
  // another bearing, even at a low grazing angle from the summit.
  const basinJob = { key: m.id, near: true, basin: true, overlook: true };
  const basinAllowed = () => m.basin && !failed.has(m.id) && navigator.connection?.effectiveType !== "3g";
  function homeRange() {
    if (basinAllowed() && !m.patch && !request && !latest) void refine(basinJob);
    else if (latest) schedule(latest);
  }
  // A phone can be locked or backgrounded between first paint and any
  // of these delayed requests. Retain only the unstarted jobs, and
  // re-arm them on return without replaying a completed transfer.
  const pending = new Map([
    [pistes, 0],
    [forest, 70],
    [horizon, 820],
    [homeRange, 1280],
    [beyond, 1760],
  ]);
  const queued = new Map();
  function resume() {
    if (dead || document.hidden || saved()) return;
    for (const [job, delay] of pending) {
      if (queued.has(job)) continue;
      queued.set(
        job,
        window.setTimeout(() => {
          queued.delete(job);
          if (dead || document.hidden || saved()) return;
          pending.delete(job);
          void job();
        }, delay),
      );
    }
  }
  resume();
  const localImage = () => ({ key: "close", box: m.optical, url: "/atlas/alpine/optical/" + m.id + ".webp" });
  async function refine(job) {
    if (dead || !job || ready === job.key || last === job.key || failed.has(job.key)) return;
    request?.abort();
    const jobCtl = new AbortController();
    request = jobCtl;
    const { signal } = jobCtl;
    last = job.key;
    try {
      if (job.near) {
        const { tile } = await parcel(
          job.basin ? { id: m.id, frame: m.frame, span: m.detail.span, basin: true } : { id: job.key },
          signal,
        );
        const patch = placePatch(tile, m);
        patch.basin = !!job.basin;
        if (job.overlook && patch.span / patch.size >= m.range.span / m.range.size) return;
        patch.picture = await photo(tile.picture, tile.pixels, signal);
        const onPaint = job.overlook ? (view) => !signal.aborted && capture(view) : null;
        if (!(await uploads.ready(onPaint)) || dead || signal.aborted) return;
        renderer.attach(patch, light());
        patch.picture = null;
        addPatch(m, patch);
      } else {
        const remote = job.key !== "close";
        if (remote) lastRemote = performance.now();
        const res = await fetch(job.url, {
          signal: timeoutSignal(remote ? 25000 : 15000, signal),
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (!res.ok) throw Error("Optional photograph unavailable");
        const [x, y, span, resolution] = job.box;
        const img = await photo(await res.blob(), resolution, signal);
        if (!(await uploads.ready()) || dead || signal.aborted) return;
        // Reject empty/no-coverage areas of the archive at international edges.
        if (remote) {
          const el = document.createElement("canvas");
          el.width = el.height = 20;
          const ctx = el.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 20, 20);
          const pixels = ctx.getImageData(0, 0, 20, 20).data;
          let over = 0;
          for (let j = 0; j < pixels.length; j += 4) {
            if (
              Math.min(pixels[j], pixels[j + 1], pixels[j + 2]) > 250 ||
              Math.max(pixels[j], pixels[j + 1], pixels[j + 2]) < 4
            )
              over++;
          }
          if (over > 6) throw Error("No optical coverage");
        }
        renderer.optical(img, x, y, span);
      }
      if (!job.near) ready = job.key;
      changed(job.near ? "ridge" : ready === "close" ? "local" : "optical");
    } catch {
      if (!signal.aborted) failed.add(job.key);
    } finally {
      if (request === jobCtl) {
        last = null;
        request = null;
        // A pinch at startup can prioritize a photograph over the basin.
        // Resume the remaining work even if the camera never moves again.
        if (!job.near && latest && !dead && !signal.aborted) schedule(latest);
      }
    }
  }
  async function sharpen() {
    if (dead || requested || !m.coreBox) return;
    requested = true;
    survey = new AbortController();
    try {
      const { tile } = await parcel({ id: m.id, frame: m.frame, close: true }, survey.signal);
      if (!tile.core || tile.core.some((v, i) => v !== m.coreBox[i]) || !(await uploads.ready()) || dead)
        return;
      const [x, y, span] = m.coreBox;
      const patch = { x, y, span, size: tile.size, bytes: tile.bytes, bounds: tile.bounds };
      addPatch(m, patch, true);
      renderer.sharpen(patch, light());
      changed("survey");
    } catch {
      // The already loaded resort grid remains valid without this refinement.
      if (!dead) requested = false;
    }
  }
  function schedule(cam) {
    clearTimeout(timer);
    clearTimeout(surveyTimer);
    latest = cam;
    if (dead) return;
    // Only Aerial needs a remote summer photograph. Restore the registered
    // local atlas on exit, including when the camera is outside its close patch.
    const aerial = isAerial();
    if (!aerial && ready && ready !== "close") {
      renderer.optical(null);
      ready = null;
      changed("atlas");
    }
    if (saved()) {
      request?.abort();
      return;
    }
    const [x, y] = cam.target;
    const c = m.coreBox;
    if (
      c &&
      !requested &&
      cam.distance < Math.min(2250, c[2] * 1.32) &&
      Math.max(Math.abs(c[0] - x), Math.abs(c[1] - y)) < c[2] * 0.61
    ) {
      surveyTimer = setTimeout(sharpen, 185);
    }
    const radial = Math.max(Math.abs(x), Math.abs(y));
    let job;
    if (radial > m.detail.span * 0.428 && cam.distance < 10300) {
      let best = 3750,
        nearest;
      for (const place of m.near) {
        const d = Math.hypot(place.x - x, place.y - y);
        if (d < best) {
          nearest = place;
          best = d;
        }
      }
      // A minor peak can be part of a higher resolution neighbor. Keep
      // that survey when it already covers the selected point.
      const inside =
        m.patch && Math.max(Math.abs(x - m.patch.x), Math.abs(y - m.patch.y)) < 0.39 * m.patch.span;
      if (nearest && nearest.id !== m.patch?.key && (nearest.detailed || !inside))
        job = { key: nearest.id, near: true };
    } else if (radial < m.detail.span * 0.44 && cam.distance < Math.min(m.detail.span * 0.42, 2600)) {
      const inside =
        m.optical && Math.max(Math.abs(m.optical[0] - x), Math.abs(m.optical[1] - y)) < m.optical[2] * 0.42;
      if (inside && ready !== "close" && !failed.has("close") && (!ready || cam.distance > 410))
        job = localImage();
      else if (aerial && m.photo === "NAIP" && cam.distance <= (inside ? 410 : 1120)) {
        job = imagery(m, cam.target);
        if (last === job.key) return;
        if (ready === job.key || failed.has(job.key)) job = undefined;
        else if (lastRemote && performance.now() - lastRemote < 3200) {
          timer = setTimeout(() => schedule(cam), 3300 - (performance.now() - lastRemote));
          return;
        }
      }
    }
    if (!job && basinAllowed() && !m.patch?.basin && radial <= m.detail.span * 0.428) {
      if (!pending.has(homeRange)) job = basinJob;
    } else if (
      !job &&
      !m.patch &&
      cam.distance >= 600 &&
      cam.tilt <= 32 &&
      navigator.connection?.effectiveType !== "3g"
    ) {
      const key = overlook(m, overlookView(cam));
      if (key) job = { key, near: true, overlook: true };
    }
    if (request && last !== job?.key && !(last === m.id && !job)) {
      request.abort();
      request = null;
      last = null;
    }
    if (job && last !== job.key)
      timer = setTimeout(() => refine(job), job.key === "close" ? 140 : job.overlook ? 510 : 460);
  }
  return {
    schedule,
    resume,
    frame: uploads.frame,
    dispose() {
      dead = true;
      uploads.dispose();
      for (const timer of queued.values()) clearTimeout(timer);
      queued.clear();
      pending.clear();
      extras.abort();
      clearTimeout(timer);
      clearTimeout(surveyTimer);
      request?.abort();
      survey?.abort();
    },
  };
}
