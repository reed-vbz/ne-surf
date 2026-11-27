/**
 * Swell-direction style plug-ins. Each style is its own module (fronts.ts, the map's default) exporting `label` and
 * `layers(frame, cache)`; MarineMap calls the chosen one once per animation frame (≤ 30 fps) and draws its layers where the
 * swell arrows went: over the swell-height colour, under the land. They read the same refracted dominant-train field as
 * the arrows (swellFlow.ts). Picked 2026-09-30 from four trial styles (the others are in workers/.scratch).
 */
import type { Layer } from "@deck.gl/core";
import type { FlowPoint } from "../swellFlow";

export type Box = [number, number, number, number];   // west, south, east, north (degrees)
export type RGB = [number, number, number];
export interface StyleFrame {
  /** animation time in seconds (stops while paused or with reduced motion) and the step since the last frame */
  t: number;
  dt: number;
  zoom: number;
  /** the visible map, lon/lat, and its size in CSS px */
  view: Box;
  width: number;
  height: number;
  /** metres per CSS px at a latitude (screen-constant sizes and speeds) */
  mppAt: (lat: number) => number;
  /** the swell at a point: e/n = unit direction of TRAVEL (east, north), tp = period s, hs = height m, h = depth m, clarity
   *  0-1 (low where trains cross or the pick is unsure), secondary train e2/n2/tp2/hs2, hsTot; null = land / no flow */
  at: (lon: number, lat: number) => FlowPoint | null;
  /** the map's swell-chart colour for a height in feet (the chosen palette), and a readable ink over it (white or navy) */
  color: (ft: number) => RGB;
  ink: (ft: number) => RGB;
  /** spread into every layer's props: clips it to the water (the land mask, inverted) */
  clip: Record<string, unknown>;
  /** true while the swell animation is paused or reduced motion is on: draw a still, good-looking frame */
  still: boolean;
}
export interface SwellStyleModule {
  label: string;
  /** Layers for this frame. `cache` persists between frames (per style): keep seeds and anything costly there. Every layer
   *  id must start with "swell-x-". Budget: ~2 ms of CPU per frame at the overview on a laptop. */
  layers: (frame: StyleFrame, cache: Record<string, unknown>) => Layer[];
}
