import { clamp, rad, smooth, turn } from "./geo.mjs";

// Sample the local tangent only once per gesture. Use a wider baseline at
// resort scale so panning doesn't catch on individual ledges or DEM cells.
export function tangent(cam, m) {
  const [x, y] = cam.target;
  const half = clamp(cam.distance * 0.09, 3, m.detail.span / 5);
  const s = (cam.scale || 1) / (2 * half);
  return [
    s * (m.height(x + half, y) - m.height(x - half, y)),
    s * (m.height(x, y + half) - m.height(x, y - half)),
  ];
}

// Intersect the finger ray with the inclined plane through the aim. A drag
// across a steep face follows its fall line. At a skyline the ray may miss
// the ground entirely, so bound both gain and perspective there.
function offset(cam, at, w, h, slope) {
  const f = Math.min(w * 1.34, h * 1.32);
  const u = (at.x - w * 0.5) / f;
  const v = (h * (w < 620 ? 0.52 : 0.528) - at.y) / f;
  const tilt = cam.tilt * rad;
  const a = cam.yaw * rad,
    c = Math.cos(a),
    s = Math.sin(a);
  const sin = Math.sin(tilt),
    cos = Math.cos(tilt);
  const grade = clamp(slope[0] * s + slope[1] * c, -0.7, 0.95);
  const cross = clamp(slope[0] * c - slope[1] * s, -0.55, 0.55);
  const normal = Math.max(0.4, sin + cos * grade);
  const depth = cam.distance / clamp(1 + (u * cross + v * (sin * grade - cos)) / normal, 0.68, 1.8);
  const across = u * depth;
  const along = ((v - u * cos * cross) * depth) / normal;
  return [across * c + along * s, along * c - across * s];
}

export function ground(m, x, y, lift = 0) {
  const edge = m.range.span * 0.353;
  x = clamp(x, -edge, edge);
  y = clamp(y, -edge, edge);
  return [x, y, m.height(x, y) + lift];
}

// Follow the grade beneath the pivot instead of bobbing over every bump.
// The symmetric footprint leaves a planar slope unchanged. This is a
// camera offset only: picks, pins and slope readings use the full survey.
function carriage(m, x, y, distance) {
  const r = Math.min(64, distance * 0.012);
  const z = m.height;
  const centre = z(x, y);
  const cross = z(x - r, y) + z(x + r, y) + z(x, y - r) + z(x, y + r);
  const corners = z(x - r, y - r) + z(x + r, y - r) + z(x - r, y + r) + z(x + r, y + r);
  const diff = (0.5 * cross + 0.25 * corners - 3 * centre) * 0.25;
  return Math.abs(diff) < 1e-7 ? centre : centre + diff;
}

// Single common pivot for concurrent translate, pinch and twist. Work from
// the original contact pair, so alternating pointer events cannot accumulate
// errors and users can reverse a gesture precisely.
export function gestureCamera(cam, m, w, h, from, to, yaw, distance, lift, slope = tangent(cam, m)) {
  const a = offset(cam, from, w, h, slope);
  const b = offset({ yaw, tilt: cam.tilt, distance }, to, w, h, slope);
  const x = cam.target[0] + (a[0] - b[0]),
    y = cam.target[1] + (a[1] - b[1]);
  const target = ground(m, x, y);
  const [cx, cy, cz] = cam.target;
  // Some framed views look at a level slightly above or below the
  // survey. Ease that difference out over travel, never on first contact.
  const travel = Math.hypot(target[0] - cx, target[1] - cy, distance - cam.distance);
  if (!travel) return { ...cam, yaw, distance, target: cam.target.slice() };
  const weight = 1 - smooth(travel / (0.28 * cam.distance));
  const initial = weight ? cz - (carriage(m, cx, cy, cam.distance) + lift) : 0;
  target[2] =
    carriage(m, target[0], target[1], distance) + Math.min(lift, distance * 0.14) + initial * weight;
  return { ...cam, yaw, distance, target };
}

export function twist(initial, current, last) {
  // Small differences between fingers during a pinch shouldn't yaw the map.
  const angle = last + turn(initial + last, current);
  return { angle, yaw: Math.sign(angle) * Math.max(0, Math.abs(angle) - 4) };
}

export function copyCamera(cam) {
  return { ...cam, target: cam.target.slice() };
}

export function journey(onChange) {
  const list = [];
  let burst = "",
    last = -Infinity;
  return {
    save(cam, kind = "", now = performance.now()) {
      if (!cam) return;
      const grouped = kind && kind === burst && now - last < 480;
      last = now;
      burst = kind;
      if (grouped) return;
      const prev = list.at(-1);
      if (
        prev &&
        Math.abs(turn(prev.yaw, cam.yaw)) < 0.1 &&
        Math.abs(prev.tilt - cam.tilt) < 0.1 &&
        Math.abs(prev.distance - cam.distance) < 0.1 &&
        prev.target.every((v, i) => Math.abs(v - cam.target[i]) < 0.1)
      )
        return;
      list.push(copyCamera(cam));
      if (list.length > 16) list.shift();
      if (list.length === 1) onChange(true);
    },
    back() {
      burst = "";
      const cam = list.pop();
      if (!list.length && cam) onChange(false);
      return cam;
    },
    clear() {
      burst = "";
      if (list.length) {
        list.length = 0;
        onChange(false);
      }
    },
  };
}
