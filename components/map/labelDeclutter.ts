/**
 * Name placement for the map's town and lake labels (deck.gl TextLayers): the most important name first, each kept only where
 * its box clears every box already kept, so no two names ever overlap. deck's CollisionFilterExtension alone tests one point
 * per label (its anchor) against the others' glyphs, so two labels whose anchors stayed clear of each other's text still
 * overlapped (Norfolk and Virginia Beach until about zoom 7.3).
 *
 * Top-down the map only scales as it zooms: two names' screen distance is their Web Mercator distance times 2^zoom, whatever
 * the pan. The kept set therefore depends on the zoom alone; MarineMap computes it once per 1/16 zoom and reuses it.
 */
export interface LabelBox {
  key: string; lon: number; lat: number; elevation?: number;
  /** the label's size on screen in CSS px (text centred on the point) */
  w: number; h: number;
  /** higher goes first */
  priority: number;
  /** not shown below this zoom */
  minZoom: number;
}
/** a screen box at zoom 0 scale (Web Mercator, 512 px world): [x0, y0, x1, y1] in world pixels, grown to `zoom` by 2^zoom */
export type WorldBox = [number, number, number, number];

export const mercX = (lon: number) => ((lon + 180) / 360) * 512;
export const mercY = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 512; };

/**
 * The keys of the labels to draw at `zoom`. `pad` is the clearance in px between two names; `obstacles` are boxes at this zoom,
 * in screen px from the world origin (the beach pins), that no name may cover.
 */
export type LabelCamera = {
  width: number;
  height: number;
  project: (lon: number, lat: number, elevation?: number) => [number, number];
};

export function declutter(labels: readonly LabelBox[], zoom: number, pad = 4, obstacles: readonly WorldBox[] = [], camera?: LabelCamera): Set<string> {
  const k = 2 ** zoom, out = new Set<string>();
  const kept: WorldBox[] = [...obstacles];
  const order = labels.filter((l) => zoom >= l.minZoom).sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key));
  for (const l of order) {
    const [x, y] = camera ? camera.project(l.lon, l.lat, l.elevation) : [mercX(l.lon) * k, mercY(l.lat) * k];
    const hw = l.w / 2 + pad, hh = l.h / 2 + pad;
    const x0 = x - hw, x1 = x + hw, y0 = y - hh, y1 = y + hh;
    // Leave room for map attribution. Never draw a partial name at the
    // viewport edge or across the visible horizon on a pitched map.
    if (camera && !(x0 >= 0 && y0 >= 0 && x1 <= camera.width && y1 <= camera.height - 23)) continue;
    let clear = true;
    for (const q of kept) if (x0 < q[2] && x1 > q[0] && y0 < q[3] && y1 > q[1]) { clear = false; break; }
    if (!clear) continue;
    kept.push([x0, y0, x1, y1]); out.add(l.key);
  }
  return out;
}
