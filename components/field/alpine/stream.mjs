import { parcel, photo } from "./load";
import { placePatch, addPatch } from "./ridges.mjs";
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
    url: "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?" + args,
  };
}

export function stream(m, renderer, light, changed) {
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
  const saved = () => Boolean(navigator.connection?.saveData);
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
        const { tile } = await parcel({ id: job.key }, signal);
        const patch = placePatch(tile, m);
        patch.picture = await photo(tile.picture, tile.pixels, signal);
        if (dead || signal.aborted) return;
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
        if (dead || signal.aborted) return;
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
      ready = job.key;
      changed(job.near ? "ridge" : ready === "close" ? "local" : "optical");
    } catch {
      if (!signal.aborted) failed.add(job.key);
    } finally {
      if (request === jobCtl) {
        last = null;
        request = null;
        // A single pinch can jump straight to trail scale. After the bundled
        // image loads, the same settled camera can qualify for a finer photo.
        if (job.key === "close" && latest?.distance <= 410 && !dead) schedule(latest);
      }
    }
  }
  async function sharpen() {
    if (dead || requested || !m.coreBox) return;
    requested = true;
    survey = new AbortController();
    try {
      const { tile } = await parcel({ id: m.id, frame: m.frame, close: true }, survey.signal);
      if (dead || !tile.core || tile.core.some((v, i) => v !== m.coreBox[i])) return;
      const [x, y, span] = m.coreBox;
      const patch = { x, y, span, size: tile.size, bytes: tile.bytes };
      renderer.sharpen(patch, light());
      addPatch(m, patch, true);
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
    if (dead || saved()) return;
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
      let best = Infinity;
      for (const place of m.near) {
        const d = Math.hypot(place.x - x, place.y - y);
        if (d < Math.min(best, 3750)) {
          job = { key: place.id, near: true };
          best = d;
        }
      }
      if (job?.key === m.patch?.key) job = null;
    } else if (radial < m.detail.span * 0.44 && cam.distance < Math.min(m.detail.span * 0.42, 2600)) {
      const inside =
        m.optical && Math.max(Math.abs(m.optical[0] - x), Math.abs(m.optical[1] - y)) < m.optical[2] * 0.42;
      if (inside && !failed.has("close") && (!ready || cam.distance > 410)) job = localImage();
      else if (m.photo === "NAIP" && cam.distance <= (inside ? 410 : 1120)) {
        job = imagery(m, cam.target);
        if (ready === job.key || last === job.key) return;
        if (lastRemote && performance.now() - lastRemote < 3200) {
          timer = setTimeout(() => schedule(cam), 3300 - (performance.now() - lastRemote));
          return;
        }
      }
    }
    if (request && last !== job?.key) {
      request.abort();
      request = null;
      last = null;
    }
    if (job) timer = setTimeout(() => refine(job), job.key === "close" ? 140 : 460);
  }
  return {
    schedule,
    dispose() {
      dead = true;
      clearTimeout(timer);
      clearTimeout(surveyTimer);
      request?.abort();
      survey?.abort();
    },
  };
}
