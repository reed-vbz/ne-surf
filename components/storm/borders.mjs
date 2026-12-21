// Rebuild with node components/storm/borders.mjs after updating the OSM terrain data.
// Project then simplify to within 0.002° in projected space (< 1px at 500px/°).
import { readFileSync, writeFileSync } from "node:fs";
const { features, attribution } = JSON.parse(readFileSync("public/data/terrain/borders.geojson", "utf8"));
function trace(points, i, j) {
  const [x, y] = points[i],
    dx = points[j][0] - x,
    dy = points[j][1] - y;
  let limit = 0.002,
    pivot;
  for (let k = i + 1; k < j; k++) {
    const a = points[k][0] - x,
      b = points[k][1] - y,
      t = Math.max(0, Math.min(1, (a * dx + b * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(a - t * dx, b - t * dy);
    if (d > limit) {
      pivot = k;
      limit = d;
    }
  }
  if (pivot) return trace(points, i, pivot) + trace(points, pivot, j);
  return "L" + points[j].map((v) => v.toFixed(4)).join(",");
}
const outlines = features
  .map((f) => {
    const pts = f.geometry.coordinates.map(([lon, lat]) => [
      lon,
      (-180 / Math.PI) * Math.asinh(Math.tan((lat * Math.PI) / 180)),
    ]);
    return "M" + pts[0].map((v) => v.toFixed(4)).join(",") + trace(pts, 0, pts.length - 1);
  })
  .join("");
writeFileSync(
  new URL("./boundaries.json", import.meta.url),
  JSON.stringify({ attribution, outlines }) + "\n",
);
