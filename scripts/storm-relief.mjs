// Build once, outside the request path. Mapzen Terrain Tiles on AWS (Terrarium).
// XYZ z7 x=36..41, y=43..49. Keep the crop in sync with storm/project.ts.
import sharp from "sharp";
import { PNG } from "pngjs";
const width = 1536,
  height = 1792,
  dem = new Float32Array(width * height);
let next = 0;
async function worker() {
  while (next < 42) {
    const index = next++,
      x = index % 6,
      y = Math.floor(index / 6);
    const url =
      "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/7/" + (36 + x) + "/" + (43 + y) + ".png";
    const response = await fetch(url, { signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw Error(url + " " + response.status);
    const { data } = PNG.sync.read(Buffer.from(await response.arrayBuffer()));
    for (let i = 0; i < 65536; i++)
      dem[(256 * y + (i >> 8)) * width + x * 256 + (i % 256)] =
        data[4 * i] * 256 + data[4 * i + 1] + data[4 * i + 2] / 256 - 32768;
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
const out = Buffer.alloc(width * height * 3);
for (let i = 0; i < dem.length; i++) {
  const z = dem[i];
  const dx = (dem[i + 1] ?? z) - (dem[i - 1] ?? z),
    dy = (dem[i + width] ?? z) - (dem[i - width] ?? z);
  const light = (dx + dy * 0.72) / Math.hypot(dx, dy, 150);
  const shade = z > 0 ? Math.max(9, 30 + z * 0.038 + light * 37) : Math.max(5, 14 + z * 0.018);
  out[3 * i] = shade;
  out[3 * i + 1] = shade + (z > 0 ? 10 : 20);
  out[3 * i + 2] = shade + (z > 0 ? 15 : 35);
}
await sharp(out, { raw: { width, height, channels: 3 } })
  .webp({ quality: 82 })
  .toFile("public/atlas/storm-relief.webp");

// Keep the model's actual height separate from the shaded image. Zero = water or
// below sea level. One byte per sample, 8 m per step, matching the z7 projection.
const heights = Buffer.from(dem.map((z) => (z > 0 ? Math.min(255, Math.max(1, Math.round(z / 8))) : 0)));
await sharp(heights, { raw: { width, height, channels: 1 } })
  .toColourspace("b-w")
  .png()
  .toFile("public/atlas/storm-heights.png");
