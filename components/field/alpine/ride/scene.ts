import type { Outfit } from "@/lib/crew/rider";
import { Kit, type Lease, type Uniforms, saveProjection } from "./gl";
import { type Course } from "./course";
import { chase, type Fitting } from "./camera";
import type { Downhill } from "./physics";
import { athlete } from "./rider";
import { lightFor, snowfall, type Weather } from "./weather";
import { winter } from "./winter";
import { flags } from "./markers";

import { drift } from "./spray";

// Do not allocate a second GL context, fetch another survey, or draw into
// the forecast chart while riding. Pause at full native detail (up to UHD).
export function gameScene(lease: Lease) {
  const { g, params, max, paint, scenery } = lease.surface;
  const canvas = g.canvas as HTMLCanvasElement;
  const kit = new Kit(g);
  try {
    const hill = winter(kit, lease.surface.branches),
      avatar = athlete(kit),
      posts = flags(kit),
      powder = drift(kit),
      snow = snowfall(kit);
    const camera = chase(lease.model);
    let course: Course | null = null;
    const compact = matchMedia("(pointer: coarse)").matches;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const previousClip = new Float32Array(16);
    let riding = false,
      lastLens = -1,
      lastReset = -1,
      lastRun: Downhill | undefined;
    let late = 0,
      fast = 0,
      quality = 2,
      delay = 0,
      clock = 0;
    let source: Course["points"][number] | undefined;
    return {
      draw(
        run: Downhill,
        o: Outfit,
        dt: number,
        spin: number,
        lens: number,
        w: number,
        h: number,
        moving: boolean,
        weather: Weather,
        fitting?: Fitting,
      ) {
        if (g.isContextLost() || !w || !h) return;
        if (course !== run.course) {
          course = run.course;
          if (!run.connected || !source) source = course.points[0];
        }
        if (moving && dt > 0) {
          delay = Math.max(0, delay - dt);
          late = dt > 0.031 ? late + 1 : Math.max(0, late - 1);
          fast = dt < 0.02 ? fast + dt : 0;
          if (late >= 5 && quality > 0) {
            quality--;
            late = 0;
            delay = 3;
          }
          if (fast >= 1.2 && quality < 3 && delay === 0) {
            quality++;
            fast = 0;
            delay = 2;
          }
          clock += dt;
        }
        const {
          view,
          p,
          riderAngle,
          dive,
          roll,
          departure,
          hideBody: helmet,
        } = camera(run, w, h, dt, spin, lens, fitting);
        const { eye, forward, up, right, off, f } = view;
        const active = moving && run.phase === "riding" && !run.flight;
        const continuous =
          riding &&
          active &&
          run === lastRun &&
          lens === lastLens &&
          run.cameraReset === lastReset &&
          dt > 0 &&
          dt < 0.08 &&
          !reduced.matches;
        const shutter = continuous && quality > 0 ? Math.min(0.76, 0.006 / dt) : 0;
        const budget = compact ? [460000, 695000, 1150000, 2100000] : [870000, 1530000, 2592000, 3840 * 2160];
        const cap = moving ? budget[quality] : compact ? 3000000 : 3840 * 2160;
        const d = Math.min(Math.sqrt(cap / (w * h)), max / w, max / h, Math.max(1.4, devicePixelRatio || 1));
        const width = Math.round(w * d),
          height = Math.round(h * d);
        if (width !== canvas.width || height !== canvas.height) {
          canvas.width = width;
          canvas.height = height;
        }
        g.viewport(0, 0, width, height);
        const u: Uniforms = {
          ...params,
          fit: [(2 * f) / w, (2 * f) / h],
          principal: 1 - (2 * off) / h,
          dir: forward,
          eye,
          rightV: right,
          upV: up,
          helmet: +helmet,
          clock,
          shutter,
          frameTime: dt,
          previousClip,
          ...lightFor(source || course.points[0], weather),
          onPiste: 1,
          viewport: [w, h],
          rider: [p.x, p.y, p.z],
          clearRider: +!run.flight,
          ahead: [p.dx, p.dy],
          terrainDistance: 8,
        };
        hill.draw(view, u, paint, quality === 0 && moving, run);
        scenery(u, moving, quality > 0 || !moving, departure);
        posts(u, run, p, riderAngle, roll);
        if (!run.flight) {
          avatar(u, run, p, o, riderAngle, dive, roll, Math.sin(clock * 2.5), departure?.seated);
          if (!reduced.matches && active) powder(u, run, p, riderAngle, continuous, quality === 0);
        }
        saveProjection(previousClip, view);
        riding = active && !reduced.matches;
        lastRun = run;
        lastLens = lens;
        lastReset = run.cameraReset;
        snow(u, d, (quality === 0 && moving) || reduced.matches);
      },
      destroy: () => kit.free(),
    };
  } catch (e) {
    kit.free();
    throw e;
  }
}
