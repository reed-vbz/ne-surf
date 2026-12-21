/**
 * The Weather face's wind (lib/useWeather.ts planes → a TripsLayer in MarineMap): streamlines of the 10 m wind traced from seeds
 * spread over the view, each drawn as a comet that runs along its line. Speeds are shown, not simulated in real time: a comet moves
 * PX_PER_MS screen pixels a second for each m/s of wind at any zoom, so calm air barely drifts and a gale streaks. Rebuilt when the
 * camera settles or the hour changes (the lines are geographic, so they stay put while the map moves). Pure.
 */
import { windAt, type WeatherPlanes } from "@/lib/weatherGrid";

export interface WindTrip { path: [number, number][]; times: number[] }
export interface WindFlow {
  trips: WindTrip[];
  /** the animation clock runs `rate` path-seconds per real second; it loops every `loop` path-seconds */
  rate: number; loop: number;
  /** each comet's tail, path-seconds */
  trail: number;
}

export const PX_PER_MS = 3;            // screen px per second per m/s of wind
const SEED_PX = 26;                    // one line per SEED_PX × SEED_PX screen pixels
const STEP_PX = 8;                     // a 10 m/s wind advances this many screen pixels per path step
const STEPS = 30;                      // path steps per line
const TRAIL_S = 2.4;                   // a comet's tail, in real seconds of its own travel: a 3 m/s land breeze draws ~22 px, a gale ~90 px
const CALM_MS = 0.4;                   // a line stops where the wind drops below this

/** A small deterministic generator, so a rebuild for the same view and hour seeds the same lines (no flicker when it settles). */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/**
 * Lines over the view (`west..east`, `south..north`, lon/lat) at the view's metres per pixel `mpp`, seeded `seedPx` apart.
 * Each line is traced forward with a midpoint step from a jittered seed; its comet starts at a random point of the loop.
 */
export function windFlow(p: WeatherPlanes, view: { west: number; south: number; east: number; north: number }, mpp: number, viewPx: { w: number; h: number }, seedPx = SEED_PX): WindFlow {
  const dt = (STEP_PX * mpp) / 10;                                   // path-seconds per step: 10 m/s → STEP_PX px
  const loop = 2 * STEPS * dt;
  const rate = PX_PER_MS * mpp;                                      // path-seconds per real second (see the header)
  const nx = Math.max(4, Math.round(viewPx.w / seedPx)), ny = Math.max(4, Math.round(viewPx.h / seedPx));
  const dLon = (view.east - view.west) / nx, dLat = (view.north - view.south) / ny;
  const rand = rng(Math.round(view.west * 1000) ^ Math.round(view.north * 1000) ^ nx * 7919);
  const trips: WindTrip[] = [];
  const advance = (lon: number, lat: number, u: number, v: number, h: number): [number, number] => {
    const k = Math.cos((lat * Math.PI) / 180);
    return [lon + (u * h) / (111_320 * Math.max(0.2, k)), lat + (v * h) / 111_320];
  };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let lon = view.west + (i + rand()) * dLon, lat = view.south + (j + rand()) * dLat;
      const path: [number, number][] = [[lon, lat]];
      for (let s = 0; s < STEPS; s++) {
        const w0 = windAt(p, lon, lat); if (!w0 || Math.hypot(w0[0], w0[1]) < CALM_MS) break;
        const [mlon, mlat] = advance(lon, lat, w0[0], w0[1], dt / 2);
        const w1 = windAt(p, mlon, mlat); if (!w1) break;
        [lon, lat] = advance(lon, lat, w1[0], w1[1], dt);
        path.push([lon, lat]);
      }
      if (path.length < 3) continue;
      const t0 = rand() * loop;
      trips.push({ path, times: path.map((_, k) => t0 + k * dt) });
    }
  }
  return { trips, rate, loop: loop + STEPS * dt, trail: TRAIL_S * rate };
}
