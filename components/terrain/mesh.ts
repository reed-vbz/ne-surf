import type { Mountain } from "@/lib/mountains";

const RAD = Math.PI / 180;
const EARTH = 40075016.686;
const project = (lon: number, lat: number) => [
  (lon + 180) / 360,
  (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2,
];

// Tile coordinates grow south. The renderer uses east, north and height in metres.
export function frameFor(m: Mountain) {
  const metres = EARTH * Math.cos(m.summit[1] * RAD);
  const [x, y] = project(m.summit[0], m.summit[1]);
  const positions = [m.summit, m.mid, m.base].map(([lon, lat]) => {
    const [u, v] = project(lon, lat);
    return [(u - x) * metres, (y - v) * metres];
  });
  const [bx, by] = positions[2];
  const cx = bx * 0.34,
    cy = by * 0.34;
  const radius = Math.max(...positions.map(([a, b]) => Math.hypot(a - cx, b - cy)));
  const span = Math.max(1100, radius * 4, (m.summit_m - m.base_m) * 5);
  let z = Math.min(14, Math.floor(Math.log2((metres / span) * 1.28)));
  for (; ; z--) {
    const scale = 256 * 2 ** z;
    const width = (span / metres) * scale;
    const left = (x + cx / metres) * scale - width / 2 - 0.5,
      top = (y - cy / metres) * scale - width / 2 - 0.5;
    const x0 = Math.floor(left / 256),
      y0 = Math.floor(top / 256);
    const nx = Math.floor((left + width + 1) / 256) - x0 + 1,
      ny = Math.floor((top + width + 1) / 256) - y0 + 1;
    if (nx > 2 || ny > 2) continue;
    const tiles = Array.from(
      { length: nx * ny },
      (_, i) => z + "/" + (x0 + (i % nx)) + "/" + (y0 + Math.floor(i / nx)),
    );
    return {
      tiles,
      origin: [x + cx / metres, y - cy / metres],
      worldSpan: span / metres,
      nx,
      left: left - x0 * 256,
      top: top - y0 * 256,
      width,
      span,
      positions: positions.map(([u, v]) => [(u - cx) / span, (v - cy) / span]),
      yaw: Math.atan2(bx, -by) + 0.48,
    };
  }
}

export type Frame = ReturnType<typeof frameFor>;
export function terrainMesh(f: Frame, tiles: Uint8ClampedArray[]) {
  const n = Math.min(208, Math.ceil(f.width)),
    stride = n + 1;
  const v = new Float32Array(stride * stride * 6),
    indices = new Uint16Array(n * n * 6);
  const h = (x: number, y: number) => {
    const bytes = tiles[(y >> 8) * f.nx + (x >> 8)],
      i = 4 * ((y & 255) * 256 + (x & 255));
    return (bytes[i] - 128) * 256 + bytes[i + 1] + bytes[i + 2] / 256;
  };
  function elevation(u: number, w: number) {
    const a = f.left + u * f.width,
      b = f.top + w * f.width,
      x = Math.floor(a),
      y = Math.floor(b),
      s = a - x,
      t = b - y;
    return (1 - t) * ((1 - s) * h(x, y) + s * h(x + 1, y)) + t * ((1 - s) * h(x, y + 1) + s * h(x + 1, y + 1));
  }
  let k = 0;
  const step = 1 / n;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const p = j * stride + i,
        x = i / n,
        y = j / n;
      v[p * 6] = x - 0.5;
      v[p * 6 + 1] = 0.5 - y;
      v[p * 6 + 2] = elevation(x, y);
      if (i < n && j < n) {
        indices[k++] = p;
        indices[k++] = p + stride;
        indices[k++] = p + 1;
        indices[k++] = p + 1;
        indices[k++] = p + stride;
        indices[k++] = p + stride + 1;
      }
    }
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const p = (j * stride + i) * 6;
      const dx = (v[p + (i < n ? 6 : 0) + 2] - v[p - (i > 0 ? 6 : 0) + 2]) / (step * f.span * (i && i < n ? 2 : 1));
      const dy =
        (v[p + (j < n ? stride * 6 : 0) + 2] - v[p - (j > 0 ? stride * 6 : 0) + 2]) /
        (step * f.span * (j && j < n ? 2 : 1));
      v[p + 3] = -dx;
      v[p + 4] = dy;
      // Store local convexity in the unused third slope channel. Two radii
      // pick up narrow spurs and broad basins, independently of camera angle.
      const radius = Math.min(i, j, n - i, n - j);
      const near = Math.min(2, radius), far = Math.min(9, radius);
      v[p + 5] = radius ? relief(p, near) + relief(p, far) : 0;
    }
  function relief(p: number, r: number) {
    const d = r * 6, h = p + 2;
    const around = (v[h - d] + v[h + d] + v[h - d * stride] + v[h + d * stride]) / 4;
    return (v[h] - around) / (r * step * f.span);
  }
  const pins = f.positions.map(([x, y]) => [x, y, elevation(x + 0.5, 0.5 - y)]);
  return { v, indices, pins };
}
export type Mesh = ReturnType<typeof terrainMesh>;

// Shared with the offline trail packer. UV starts at the north-west corner.
export function terrainUV(f: Frame, lon: number, lat: number) {
  const [x, y] = project(lon, lat);
  return [0.5 + (x - f.origin[0]) / f.worldSpan, 0.5 + (y - f.origin[1]) / f.worldSpan];
}

// Reject stale packs if the mountain location or terrain framing changes.
export function frameKey(f: Frame) {
  return [...f.origin, f.worldSpan].map(v => Math.round(v * 1e9)).join("/");
}
