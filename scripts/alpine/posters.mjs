// Offline, never run in next build. Use CHROME_PATH for a local Chromium.
// node scripts/alpine/posters.mjs [mountain-id ...]
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import sharp from "sharp";

const dest = process.env.POSTER_OUT || "public/atlas/alpine/feed";
const ids = new Set(process.argv.slice(2));
const places = JSON.parse(readFileSync("public/data/mountains.json")).mountains.filter(
  (p) => p.page && p.id !== "big-snow-american-dream-nj" && (!ids.size || ids.has(p.id)),
);
assert(places.length && (!ids.size || places.length === ids.size));
mkdirSync(dest, { recursive: true });
const code = (
  await build({
    entryPoints: ["scripts/alpine/poster-client.mjs"],
    format: "iife",
    globalName: "posters",
    bundle: true,
    write: false,
    supported: { "import-meta": true },
    platform: "browser",
    target: "es2022",
  })
).outputFiles[0].text;
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
  args: process.platform === "darwin" ? ["--use-angle=metal"] : [],
});
const host = "http://127.0.0.1";
const page = await browser.newPage({ viewport: { width: 960, height: 480 }, deviceScaleFactor: 2 });
await page.route("**/*", (route) => {
  const { origin, pathname } = new URL(route.request().url());
  if (origin !== host) return route.abort();
  if (pathname === "/")
    return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Alpine</title>" });
  if (!/^\/atlas\/[\w\-\/]+\.(bin|json|png|webp)$/.test(pathname)) return route.abort();
  return route.fulfill({ path: join("public", pathname) });
});
try {
  let index = 0;
  for (const p of places) {
    const file = join(dest, p.id + ".webp");
    if (!ids.size && existsSync(file)) continue;
    // One canvas and bounded JS heap. Periodically release decoded photos.
    if (index++ % 12 === 0) {
      await page.goto(host);
      await page.addScriptTag({ content: code });
    }
    const data = await page.evaluate((place) => window.posters.still(place), p);
    assert(data.startsWith("data:image/png;base64,"));
    const image = sharp(Buffer.from(data.split(",")[1], "base64"));
    const stat = await image.clone().stats();
    assert(stat.channels[0].stdev > 9 && stat.channels[2].max > 80, p.id + " blank image");
    let out;
    for (const quality of [85, 76, 68, 57, 45]) {
      out = await image.clone().resize(1280, 640).webp({ quality, effort: 5 }).toBuffer();
      if (out.length < 132000) break;
    }
    assert(out.length < 132000, p.id + " poster budget");
    writeFileSync(file, out);
    console.log(p.id, out.length);
  }
} finally {
  await browser.close();
}
