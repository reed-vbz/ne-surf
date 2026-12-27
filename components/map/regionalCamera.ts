import type { LngLatBoundsLike, Map as MapLibre } from "maplibre-gl";
import type { Face } from "@/lib/faces";

// Keep the original Northeast extent. This is independent of the selected
// forecast's (often smaller) footprint. The old pitched view uses an inset
// rectangle and a narrower field of view to protect the far edge.
export const BOUNDS: LngLatBoundsLike = [[-74.5,40],[-63.5,45.5]];
import { REGION, PITCH_REGION } from "@/lib/mapViews";
export { REGION, PITCH_REGION, fitsRegion } from "@/lib/mapViews";

export function zoomFloor(face: Face, tilted: boolean, overview: number, width: number, height: number) {
  if (!tilted) return face === "snow" ? 0 : overview;
  return Math.max(overview, Math.log2(360 * Math.max(height / 3.5, width / 6) / 512));
}

export function regionalPadding(height: number) {
  const vertical = Math.max(4, Math.min(60, height/5));
  return { top: vertical, bottom: vertical, left: 8, right: 8 };
}

// Re-evaluate the regional minimum when the details panel changes the canvas,
// without moving a camera that's already inside the valid range.
export function constrainRegion(m: MapLibre, face: Face, tilted: boolean) {
  m.setMaxBounds(tilted ? PITCH_REGION : REGION);
  const resize = () => {
    const {clientHeight: h,clientWidth: w} = m.getCanvas();
    if (h < 28 || w < 28) return;
    const view = m.cameraForBounds(BOUNDS,{padding:regionalPadding(h)});
    const floor = zoomFloor(face, tilted, view?.zoom ?? 0, w, h);
    if (Math.abs(m.getMinZoom() - floor) > .001) m.setMinZoom(floor);
  };
  resize();
  m.on("resize", resize);
  return () => { m.off("resize", resize); };
}
