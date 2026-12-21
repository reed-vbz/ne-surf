import { snapDistance } from "../ui/sheetMotion";
import { north } from "./model";

export type Camera = { x: number; y: number; zoom: number };
export type Point = [number, number];
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

// Points are CSS pixels relative to the center of the map. Keep the same
// geographic point under the moving midpoint, including at the zoom limits.
export function navigate(c: Camera, baseScale: number, from: Point, to: Point, factor = 1): Camera {
  const zoom = clamp(c.zoom * factor, 0.7, 12);
  return {
    x: clamp(c.x + (from[0] / c.zoom - to[0] / zoom) / baseScale, -78, -55),
    y: clamp(c.y - (from[1] / c.zoom - to[1] / zoom) / baseScale, north(35), north(50)),
    zoom,
  };
}

export function moveCamera(c: Camera, scale: number, old: Point, next: Point, other?: Point) {
  if (!other) return navigate(c, scale, old, next);
  const midpoint = (p: Point): Point => [(p[0] + other[0]) / 2, (p[1] + other[1]) / 2];
  const span = (p: Point) => Math.max(12, Math.hypot(p[0] - other[0], p[1] - other[1]));
  return navigate(c, scale, midpoint(old), midpoint(next), span(next) / span(old));
}

export const portrait = "(max-width:899px) and (orientation:portrait)";


// Lock the initial direction. A pinch or pan must not turn into a sheet pull.
export function intent(dx: number, dy: number, atEdge: boolean) {
  if (Math.hypot(dx, dy) < 5) return "tap";
  return atEdge && dy > Math.abs(dx) * 1.8 ? "pull" : "move";
}

// The browser coalesces these writes before layout. The map stays attached to
// the moving edge, without a React update for every raw pointer event.
export function pullPanel(surface: HTMLElement, distance?: number) {
  const root = surface.closest<HTMLElement>(".storm");
  if (!root) return;
  if (distance === undefined) {
    root.removeAttribute("data-pulling");
    root.style.removeProperty("--storm-pull");
    return;
  }
  root.dataset.pulling = distance >= snapDistance ? "ready" : "drag";
  root.style.setProperty("--storm-pull", Math.max(0, distance) + "px");
}
