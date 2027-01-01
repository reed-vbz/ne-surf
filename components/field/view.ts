import { REGION } from "@/lib/mapViews";
import { elevation, type Point, type Terrain } from "./assets";
import { clamp, mix, rad, warp } from "./layers";

export interface Camera {
  yaw: number;
  pitch: number;
  k: number;
  center: Point;
  h: number;
}
export type Pan = { x: number; y: number; scale: number };
export const presets = ["Overview", "Summit", "Aspect", "Orbit"];
export const coastal = ["Overview", "Shore", "Depth", "Orbit"];
export const minLong = REGION[0][0],
  maxLong = REGION[1][0],
  minY = warp(REGION[1][1]),
  maxY = warp(REGION[0][1]);
export function fit(w: number, h: number) {
  return Math.max(w / (maxLong - minLong), h / (maxY - minY));
}
export function mapView(w: number, h: number, p: Pan) {
  const scale = clamp(p.scale, fit(w, h), 8200);
  const dx = w / scale / 2,
    dy = h / scale / 2;
  const x = clamp(p.x, minLong + dx, maxLong - dx),
    y = clamp(p.y, minY + dy, maxY - dy);
  const pt = (a: number, b: number): Point => [(a - x) * scale + w / 2, (b - y) * scale + h / 2];
  return {
    w,
    h,
    x,
    y,
    scale,
    pt,
    ll: (a: number, b: number) => pt(a, warp(b)),
    from: (a: number, b: number): Point => [x + (a - w / 2) / scale, y + (b - h / 2) / scale],
  };
}
export type Flat = ReturnType<typeof mapView>;
export function home(lon: number, lat: number, w: number, h: number, storm: boolean, surf: boolean): Pan {
  const scale = storm
    ? Math.min(w / 9, h / 7.6)
    : surf
      ? Math.min(w / 2.6, h / 3.2)
      : Math.min(Math.max(w / 8.5, h / 8), Math.min(w / 3.8, h / 4));
  const p = { x: lon, y: warp(lat), scale: Math.max(fit(w, h), scale) };
  if (!surf && lon > -74.5 && lon < -68.3 && lat > 42 && lat < 46) {
    const focal = { ...p, x: w > h ? -71.08 : -71.64, y: warp(storm ? 44 : 44.19) };
    const [x, y] = mapView(w, h, focal).ll(lon, lat);
    if (x > 70 && x < w - 126 && y > 80 && y < h - 100) return focal;
  }
  return p;
}
export function zoom(v: Flat, start: Point, end: Point, factor: number): Pan {
  const scale = clamp(v.scale * factor, fit(v.w, v.h), 8200);
  const [a, b] = v.from(...start);
  return { x: a - (end[0] - v.w / 2) / scale, y: b - (end[1] - v.h / 2) / scale, scale };
}
export function aim(m: Terrain, preset: number, facing = 0): Camera {
  const pins = m.skiPins ?? m.at;
  const [u, v] = pins[0];
  const summit = elevation(m, u / 65535, v / 65535);
  const [bx, by] = pins.at(-1)!;
  const base = elevation(m, bx / 65535, by / 65535);
  const back = Math.atan2(u - bx, by - v) / rad;
  if (m.water) {
    return {
      yaw: preset === 2 ? 0 : facing + (preset === 1 ? 215 : 143),
      pitch: preset === 2 ? 65 : preset === 1 ? 24 : 28,
      k: preset === 1 ? 1.88 : preset === 2 ? 1 : 1.03,
      center: preset === 1 ? [u / 65535, v / 65535] : [0.5, 0.5],
      h: m.min * 0.24,
    };
  }
  if (preset === 1)
    return {
      yaw: back - 39,
      pitch: 22,
      k: 1.77,
      center: [(u / 65535) * 0.75 + 0.125, (v / 65535) * 0.75 + 0.125],
      h: mix(base, summit, 0.83),
    };
  return {
    yaw: preset === 2 ? 0 : back + 41,
    pitch: preset === 2 ? 69 : 18,
    k: preset === 2 ? 1.22 : 1.06,
    center: [0.5, 0.5],
    h: mix(base, summit, 0.715),
  };
}
export function tween(a: Camera, b: Camera, p: number): Camera {
  const turn = ((((b.yaw - a.yaw) % 360) + 540) % 360) - 180;
  const t = p * p * (3 - 2 * p);
  return {
    yaw: a.yaw + turn * t,
    pitch: mix(a.pitch, b.pitch, t),
    k: mix(a.k, b.k, t),
    center: [mix(a.center[0], b.center[0], t), mix(a.center[1], b.center[1], t)],
    h: mix(a.h, b.h, t),
  };
}
export function ridge(w: number, h: number, c: Camera, spot: Terrain, lift: number) {
  const yaw = c.yaw * rad,
    pitch = c.pitch * rad,
    factor = lift / spot.span;
  const C = Math.cos(yaw),
    S = Math.sin(yaw),
    A = Math.sin(pitch),
    B = Math.cos(pitch),
    perspective = 0.52;
  const scale = Math.min(Math.max(w * 1.22, h * (h < 400 ? 1.5 : 1.82)), w * 2.24, h * 2.36) * c.k;
  function pt(x: number, y: number, z: number): Point {
    x -= c.center[0];
    y -= c.center[1];
    const rx = C * x + S * y,
      toward = -S * x + C * y,
      e = (z - c.h) * factor;
    const sy = toward * A - e * B,
      depth = toward * B + e * A,
      k = scale / (1 - perspective * depth);
    return [w / 2 + rx * k, h / 2 + sy * k];
  }
  function hidden(x: number, y: number, z: number) {
    const ex = c.center[0] - (S * B) / perspective,
      ey = c.center[1] + (C * B) / perspective,
      ez = c.h + A / (perspective * factor);
    const n = Math.hypot(ex - x, ey - y) * 185;
    for (let i = 1; i < n; i++) {
      const a = mix(x, ex, i / n),
        b = mix(y, ey, i / n);
      if (a < 0 || a > 1 || b < 0 || b > 1) break;
      if (elevation(spot, a, b) > mix(z, ez, i / n) + 8 / lift) return true;
    }
    return false;
  }
  return {
    w,
    h,
    center: c.center,
    centerH: c.h,
    scale,
    yaw: c.yaw,
    trig: [C, S, A, B],
    factor,
    perspective,
    pt,
    hidden,
  };
}
export type Perspective = ReturnType<typeof ridge>;
