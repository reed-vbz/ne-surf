/**
 * The motion-matched radar loop ("C · Motion-matched", Reed 2026-10-14). The worker (workers/nesurf/fetch_radar.py) measures each
 * frame's storm motion in image pixels per 2-minute step and publishes it in index.json; the map cross-fades neighbouring frames
 * while sliding both along that vector, so echoes travel instead of dissolving. These helpers are the pure part: the two layers'
 * opacities through the fade, and a frame's map bounds shifted by a pixel offset (exact in Web Mercator, which the frames are
 * sampled in). Tests: lib/__tests__/radarMotion.test.ts.
 */

/** one frame of the loop, ms (about 6 frames a second) */
export const RADAR_FRAME_MS = 167;
/** frames the loop rests on the newest scan before it starts over */
export const RADAR_HOLD_FRAMES = 8;
/** the radar image's opacity over the map */
export const RADAR_OPACITY = 0.86;

/**
 * The two layers' opacities at fade position f (0 = frame A alone, 1 = frame B alone), keeping the combined coverage where both
 * frames have echo at the layer's own opacity `o`, so the loop does not pulse: (1 − a)(1 − b) = 1 − o throughout.
 */
export function fadeOpacities(f: number, o: number): [number, number] {
  const a = o * (1 - f);
  const b = a >= o ? 0 : Math.max(0, Math.min(o, 1 - (1 - o) / (1 - a)));
  return [a, b];
}

const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unmerc = (y: number) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;

/**
 * A frame's [W, S, E, N] bounds moved by (dx, dy) image pixels (+x east, +y south, image rows running north → south). The frame's
 * rows are evenly spaced in Web Mercator, so the same Mercator offset on both edges is an exact pixel shift.
 */
export function shiftBounds(bounds: [number, number, number, number], imgW: number, imgH: number, dx: number, dy: number): [number, number, number, number] {
  const [W, S, E, N] = bounds;
  if (!imgW || !imgH || (dx === 0 && dy === 0)) return bounds;
  const dlon = (dx * (E - W)) / imgW;
  const mS = merc(S), mN = merc(N), perRow = (mN - mS) / imgH;
  return [W + dlon, unmerc(mS - dy * perRow), E + dlon, unmerc(mN - dy * perRow)];
}
