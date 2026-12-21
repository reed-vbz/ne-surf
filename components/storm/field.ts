import { windAt, tempAt, type WeatherPlanes } from "@/lib/weatherGrid";
import { latitude, crossing } from "./model";
export type View = { w: number; h: number; x: number; y: number; scale: number };
export type Layer = "Wind" | "Temperature";
const ramps = {
  Wind: [
    [0, 24, 42, 68],
    [8, 36, 111, 163],
    [16, 35, 198, 205],
    [24, 159, 237, 213],
    [34, 255, 177, 82],
    [48, 255, 84, 55],
  ],
  Temperature: [
    [-10, 137, 125, 220],
    [15, 83, 137, 230],
    [32, 96, 209, 255],
    [40, 83, 196, 161],
    [53, 226, 190, 99],
    [70, 255, 99, 49],
  ],
};
export const ramp = (layer: Layer) =>
  "linear-gradient(to right," +
  ramps[layer]
    .map(
      ([n, r, g, b]) =>
        "rgb(" +
        [r, g, b].join(",") +
        ") " +
        (layer === "Wind" ? (n / 48) * 100 : ((n + 10) / 80) * 100) +
        "%",
    )
    .join(",") +
  ")";
export function paint(
  ctx: CanvasRenderingContext2D,
  view: View,
  p: WeatherPlanes,
  layer: Layer,
  flow: boolean,
  moving = false,
) {
  const { w, h, x, y, scale } = view;
  const lon = (i: number) => x + (i - w / 2) / scale,
    lat = (j: number) => latitude(y - (j - h / 2) / scale);
  const buf = document.createElement("canvas");
  // Sample at or just above the source resolution. No full-screen pixel loop.
  buf.width = Math.min(moving ? 100 : 340, Math.ceil((w / scale / p.grid.res) * 2));
  buf.height = Math.min(moving ? 90 : 290, Math.ceil((h / scale / p.grid.res) * 2));
  const paths = new Path2D();
  const g = buf.getContext("2d");
  if (!g) return paths;
  const img = g.createImageData(buf.width, buf.height);
  const stops = ramps[layer];
  const temp = layer === "Temperature" ? new Float32Array(buf.width * buf.height).fill(NaN) : null;
  for (let j = 0; j < buf.height; j++) {
    const b = lat(((j + 0.5) * h) / buf.height);
    for (let i = 0; i < buf.width; i++) {
      const a = lon(((i + 0.5) * w) / buf.width);
      const wind = windAt(p, a, b);
      if (!wind) continue;
      const n = layer === "Wind" ? Math.hypot(...wind) * 1.94384 : tempAt(p, a, b)!;
      if (temp) temp[j * buf.width + i] = n;
      let k = 1;
      while (k < stops.length - 1 && n > stops[k][0]) k++;
      const lo = stops[k - 1],
        hi = stops[k],
        f = Math.max(0, Math.min(1, (n - lo[0]) / (hi[0] - lo[0])));
      const idx = 4 * (j * buf.width + i);
      for (let c = 0; c < 3; c++) img.data[idx + c] = lo[c + 1] * (1 - f) + hi[c + 1] * f;
      img.data[idx + 3] = layer === "Wind" ? Math.min(183, 50 + 5 * n) : 133;
    }
  }
  g.putImageData(img, 0, 0);
  ctx.drawImage(buf, 0, 0, w, h);
  if (temp) {
    // March through cell triangles, interpolating the 32 F isotherm in the sampled grid.
    const dx = w / buf.width,
      dy = h / buf.height;
    const path = new Path2D();
    const segment = (x: number, y: number, s: number, a: number, b: number, c: number) => {
      const ab = crossing(a, b, 32),
        ac = crossing(a, c, 32),
        bc = crossing(b, c, 32);
      if (ab !== null && ac !== null) {
        path.moveTo(x + s * dx * ab, y);
        path.lineTo(x, y + s * dy * ac);
      } else if (bc !== null && (ab !== null || ac !== null)) {
        path.moveTo(x + s * dx * (ab ?? 0), y + s * dy * (ac ?? 0));
        path.lineTo(x + s * dx * (1 - bc), y + s * dy * bc);
      }
    };
    for (let j = 0; j < buf.height - 1; j++)
      for (let i = 0; i < buf.width - 1; i++) {
        const k = j * buf.width + i;
        segment((i + 0.5) * dx, (j + 0.5) * dy, 1, temp[k], temp[k + 1], temp[k + buf.width]);
        segment(
          (i + 1.5) * dx,
          (j + 1.5) * dy,
          -1,
          temp[k + buf.width + 1],
          temp[k + buf.width],
          temp[k + 1],
        );
      }
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#061a2a70";
    ctx.stroke(path);
    ctx.lineWidth = 1.45;
    ctx.strokeStyle = "#f2fdff";
    ctx.stroke(path);
  }
  if (!flow) return paths;
  // Short streamlines integrated in projected space. Their arrowheads point
  // downwind. No decorative particle loop consuming frames while paused.
  const gap = Math.max(32, Math.sqrt((w * h) / 540));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 1;
  for (let j = 0; j < h / gap; j++)
    for (let i = 0; i < w / gap; i++) {
      let u = (i + 0.2 + (j % 2) * 0.5) * gap,
        v = (j + 0.35) * gap;
      const initial = windAt(p, lon(u), lat(v));
      if (!initial) continue;
      const speed = Math.hypot(...initial);
      if (speed < 0.6) continue;
      const len = Math.min(0.88, 0.18 + speed * 0.039) * gap;
      ctx.beginPath();
      ctx.moveTo(u, v);
      paths.moveTo(u, v);
      let dx = 0,
        dy = 0;
      for (let k = 0; k < 5; k++) {
        const a = windAt(p, lon(u), lat(v));
        if (!a) break;
        const m = Math.hypot(...a) || 1;
        dx = a[0] / m;
        dy = -a[1] / m;
        u += (dx * len) / 5;
        v += (dy * len) / 5;
        ctx.lineTo(u, v);
        paths.lineTo(u, v);
      }
      ctx.moveTo(u - dx * 3 + dy * 2, v - dy * 3 - dx * 2);
      ctx.lineTo(u, v);
      ctx.lineTo(u - dx * 3 - dy * 2, v - dy * 3 + dx * 2);
      ctx.strokeStyle = "rgba(222,246,255," + Math.min(0.79, 0.35 + speed * 0.025) + ")";
      ctx.stroke();
    }
  return paths;
}
