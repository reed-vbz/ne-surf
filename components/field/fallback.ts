// Preserve geographic context and the cursor on battery-limited browsers.
// Render only on changes, at a bounded resolution, until WebGL recovers.
import type { Relief, Terrain } from "./assets";
import { elevation } from "./assets";
import type { Flat, Perspective } from "./view";
import { clamp, latOf, layers, type Paint } from "./layers";
import type { Raster } from "./grids";

function colorTable(p: Paint) {
  return layers[p.layer].colors.map((hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)));
}
export function paperMap(
  c: CanvasRenderingContext2D,
  v: Flat,
  p: Paint,
  base: Relief,
  r: Raster | null,
  rough: boolean,
) {
  const step = rough ? 5 : Math.max(1.4, Math.sqrt((v.w * v.h) / 440000));
  const w = Math.ceil(v.w / step),
    h = Math.ceil(v.h / step);
  const tmp = document.createElement("canvas");
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext("2d")!,
    data = ctx.createImageData(w, h);
  const [l, t, b, s] = base.bounds,
    colors = colorTable(p),
    stops = layers[p.layer].stops;
  const land = [31, 48, 62],
    ocean = [9, 27, 42];
  for (let j = 0; j < h; j++) {
    const y = v.y + (((j + 0.5) / h - 0.5) * v.h) / v.scale;
    const lat = latOf(y);
    const index = clamp(Math.floor(((y - t) / (s - t)) * base.h), 0, base.h - 1) * base.w;
    for (let i = 0; i < w; i++) {
      const x = v.x + (((i + 0.5) / w - 0.5) * v.w) / v.scale;
      const k = index + clamp(Math.floor(((x - l) / (b - l)) * base.w), 0, base.w - 1);
      const z = base.values[k],
        a = 4 * (j * w + i);
      let val = p.layer === "depth" && z < 0 ? -z : -1;
      if (r && x >= r.west && x <= r.east && lat <= r.north && lat >= r.south) {
        val =
          r.values[
            Math.round(((r.north - lat) / (r.north - r.south)) * (r.h - 1)) * r.w +
              Math.round(((x - r.west) / (r.east - r.west)) * (r.w - 1))
          ];
      }
      const dark = z < 0 ? ocean : land;
      const ink =
        val >= p.threshold &&
        !(val === 0 && ["snow", "rate", "type"].includes(p.layer)) &&
        !(z >= 0 && ["sea", "period", "depth"].includes(p.layer)) &&
        !(z < 0 && ["snow", "rate", "line"].includes(p.layer));
      let bin = 0;
      while (bin < stops.length - 1 && val >= stops[bin + 1]) bin++;
      const rgb = colors[p.layer === "type" ? Math.round(val) - 1 : bin];
      const shade = clamp((z - (base.values[k - 1] ?? z)) / 620, -0.46, 0.46) + 1;
      for (let j = 0; j < 3; j++)
        data.data[a + j] = shade * (ink && rgb ? dark[j] * (1 - p.alpha) + rgb[j] * p.alpha : dark[j]);
      data.data[a + 3] = 255;
    }
  }
  ctx.putImageData(data, 0, 0);
  c.drawImage(tmp, 0, 0, v.w, v.h);
  tmp.width = tmp.height = 1;
}
export function wire(c: CanvasRenderingContext2D, v: Perspective, m: Terrain, rough: boolean) {
  const n = rough ? 56 : 126;
  c.save();
  c.fillStyle = "#0a1925";
  c.fillRect(0, 0, v.w, v.h);
  const [cos, sin] = v.trig;
  for (let j = -n; j <= n; j++) {
    c.beginPath();
    for (let i = -n; i <= n; i++) {
      const x = 0.5 + (cos * i - sin * j) / (1.46 * n),
        y = 0.5 + (sin * i + cos * j) / (1.46 * n);
      if (x < 0 || x > 1 || y < 0 || y > 1) continue;
      c.lineTo(...v.pt(x, y, elevation(m, x, y)));
    }
    c.strokeStyle = m.water ? "#8be1f3a8" : "#bfdeffba";
    c.lineWidth = 0.85;
    c.stroke();
    c.lineTo(v.w * 4, v.h * 4);
    c.lineTo(-v.w * 4, v.h * 4);
    c.closePath();
    c.fillStyle = "#132c3e";
    c.fill();
  }
  c.restore();
}
