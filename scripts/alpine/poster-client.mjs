// Offline only. Draw the same Alpine terrain, mapped runs and surveyed
// treeline as the field console. Never start a WebGL session on the feed.
import { mountain, unpack } from "../../components/field/assets";
import { load, mosaic } from "../../components/field/alpine/decode";
import { landscape, model, photo, skyline } from "../../components/field/alpine/load";
import { camera, defaults } from "../../components/field/alpine/geo.mjs";
import { keepClear } from "../../components/field/alpine/control.mjs";
import { addPatch, placePatch, improveRange } from "../../components/field/alpine/ridges.mjs";
import { renderer, lighting } from "../../components/field/alpine/view.mjs";
import { forestLayout } from "../../components/field/alpine/grove.mjs";
import villages from "../../components/field/alpine/village.json";
import clearings from "../../components/field/alpine/clearings.json";
import pistes from "../../components/field/alpine/pistes.json";

const canvas = document.createElement("canvas");
const signal = new AbortController().signal;
const atlas = "/atlas/alpine/";
const overlay = (name, id) => fetch(atlas + name + "/" + id + ".json").then((r) => r.json());

export async function still(place) {
  const id = place.id;
  const field = await fetch((pistes.includes(id) ? atlas + "pistes/" : "/atlas/field/") + id + ".bin");
  const raw = await new Response(field.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const { head, values } = unpack(raw, 0.5);
  const trail = head.trails ? await fetch("/atlas/trails/" + id + ".json").then((r) => r.json()) : null;
  const t = mountain(head, values, trail);
  const { frame, span } = t;
  const { tile, region } = await load({ id, frame, span }, signal);
  const m = model(t, { mountain: place }, [], tile, region);
  const gpu = renderer(canvas);
  const shade = lighting[0];
  const woods = await landscape(region, signal);
  const tree = await photo(tile.picture, tile.pixels, signal);
  try {
    gpu.populate({ m, a: tile.bytes, b: region.bytes, tree, woods }, shade);
    woods.width = woods.height = 1;
    const opening = clearings.includes(id) ? await overlay("clearings", id) : null;
    const village = villages.includes(id) ? await overlay("village", id) : null;
    gpu.openings({ ...opening, ...village });
    const far = await skyline(frame, span, signal);
    gpu.skyline(far.canvas, far.width, far.offset);
    far.canvas.width = far.canvas.height = 1;
    const ridges = await mosaic(frame, span, signal, true);
    gpu.landscape(ridges, shade);
    improveRange(m, ridges);
    const cover = await fetch(atlas + "canopy/" + id + ".webp").then((r) => r.blob());
    gpu.woodland(await photo(cover, forestLayout(m).local, signal));
    const trees = await landscape(ridges, signal, gpu.coverSide());
    gpu.woodland(trees, true);
    trees.width = trees.height = 1;
    const basin = await load({ id, frame, span, basin: true }, signal);
    const patch = placePatch(basin.tile, m);
    patch.picture = await photo(patch.picture, patch.pixels, signal);
    patch.basin = true;
    gpu.attach(patch, shade);
    addPatch(m, patch);
    const w = 960,
      h = 480;
    const cam = defaults(m, w, h, "resort");
    // A wide, label-free crop. Leave the left side for the live value
    // and the lower edge for the selected forecast interval.
    cam.distance *= 0.88;
    const view = camera(keepClear(cam, m), w, h);
    const state = {
      cam,
      light: 0,
      style: 0,
      paint: { layer: "snow", trails: true, lifts: true, lines: false, alpha: 0, threshold: 0 },
      slice: { totals: [-1, -1, -1], elevations: m.stations.map((s) => s.m) },
    };
    gpu.draw(view, state, false, performance.now());
    const gl = canvas.getContext("webgl2");
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error("Incomplete Alpine surface");
    return canvas.toDataURL("image/png");
  } finally {
    gpu.dispose();
  }
}
