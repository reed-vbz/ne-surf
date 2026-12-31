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
  const land = [20, 31, 41],
    ocean = [6, 17, 29],
    relief = [48, 68, 78],
    shelf = [13, 28, 36];
  const stepX = base.w, lastRow = (base.h - 1) * stepX;
  const skipDry = ["snow", "rate", "type"].includes(p.layer);
  const marine = ["sea", "period", "depth"].includes(p.layer);
  const terrestrial = ["snow", "rate", "line"].includes(p.layer);
  for (let j = 0; j < h; j++) {
    const y = v.y + (((j + 0.5) / h - 0.5) * v.h) / v.scale;
    const lat = latOf(y);
    const index = clamp(Math.floor(((y - t) / (s - t)) * base.h), 0, base.h - 1) * base.w;
    for (let i = 0; i < w; i++) {
      const x = v.x + (((i + 0.5) / w - 0.5) * v.w) / v.scale;
      const column = clamp(Math.floor(((x - l) / (b - l)) * base.w), 0, base.w - 1);
      const k = index + column;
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
        !(val === 0 && skipDry) && !(z >= 0 && marine) && !(z < 0 && terrestrial);
      let bin = 0;
      while (bin < stops.length - 1 && val >= stops[bin + 1]) bin++;
      const rgb = colors[p.layer === "type" ? Math.round(val) - 1 : bin];
      const dx = base.values[column < stepX - 1 ? k + 1 : k] - base.values[column > 0 ? k - 1 : k];
      const dy = base.values[index < lastRow ? k + stepX : k] - base.values[index ? k - stepX : k];
      const shade = clamp((.8 * dx + .6 * dy) / (base.w > 720 ? 400 : 610), -.65, .7);
      const level = z < 0 ? clamp(1 + z / 345, 0, 1) : clamp(z / 1500, 0, 1);
      const fill = z < 0 ? shelf : relief;
      for (let channel = 0; channel < 3; channel++) {
        const baseColor = (dark[channel] + level * fill[channel]) * (1 + shade);
        const field = ink && rgb ? rgb[channel] * (1 + shade * (z < 0 ? .1 : .37)) : baseColor;
        data.data[a + channel] = baseColor + (field - baseColor) * p.alpha;
      }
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
