import { FACES, type Face } from "./faces";

export const LAYOUTS = ["expand", "focus", "profile"] as const;
export type MapLayout = typeof LAYOUTS[number];
export type MapView = { layout: MapLayout; tilted: boolean };
export type MapViews = {
  defaults: Record<Face, MapView>;
  remember: boolean;
  last: Partial<Record<Face, MapView>>;
};

const standard: MapView = { layout: "expand", tilted: false };
export function initialViews(): MapViews {
  return { defaults: { surf: { ...standard }, snow: { ...standard }, weather: { ...standard } }, remember: false, last: {} };
}
function valid(view: unknown): view is MapView {
  if (!view || typeof view !== "object") return false;
  const { layout, tilted } = view as MapView;
  return LAYOUTS.includes(layout) && typeof tilted === "boolean";
}

// The preference deliberately contains no GPS position, search history, time or identity.
export function readViews(raw: string | null | undefined): MapViews {
  const result = initialViews();
  if (!raw) return result;
  try {
    const source = JSON.parse(raw);
    result.remember = source?.remember === true;
    for (const face of FACES) {
      const first = source?.defaults?.[face];
      const last = source?.last?.[face];
      if (valid(first)) result.defaults[face] = { layout: first.layout, tilted: first.tilted };
      if (result.remember && valid(last)) result.last[face] = { layout: last.layout, tilted: last.tilted };
    }
  } catch { /* Unknown saved formats start on the standard map. */ }
  return result;
}

export function startingView(p: MapViews, face: Face): MapView {
  return (p.remember && p.last[face]) || p.defaults[face];
}

export function setStartingView(p: MapViews, face: Face, patch: Partial<MapView>): MapViews {
  const last = { ...p.last };
  delete last[face];
  return { ...p, defaults: { ...p.defaults, [face]: { ...p.defaults[face], ...patch } }, last };
}

export function rememberView(p: MapViews, face: Face, view: MapView): MapViews {
  return p.remember ? { ...p, last: { ...p.last, [face]: view } } : p;
}

export function dragLayout(layout: MapLayout, dy: number, speed: number): MapLayout {
  if (Math.abs(dy) < 10 || (Math.abs(dy) < 36 && Math.abs(speed) < .45)) return layout;
  if (dy > 0) return "focus";
  return layout === "focus" ? "expand" : "profile";
}

type Extent = [[number,number], [number,number]];
export const REGION: Extent = [[-77.9,35.1],[-55.1,49.85]];
export const PITCH_REGION: Extent = [[-76.7,36],[-56.3,48.55]];

// Keep the original regional boundary even for a direct feed link. A few
// outlying ski areas fit in the flat map but not the pitched camera's inset.
export function fitsRegion(p: {lon:number;lat:number}, tilted = false) {
  const [[w,s],[e,n]] = tilted ? PITCH_REGION : REGION;
  return p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n;
}
