// node scripts/check-field-ui.mjs http://127.0.0.1:3000 [--sweep] [--layers] [--touch] [--alpine]
// Optionally set WEBKIT_PATH or CHROME_PATH and local SNOW_DIR / WW3_DIR
// for pre-publication checks. Never substitute data on the public host.
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { chromium, webkit } from "playwright-core";

const url = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
const site = url.origin;
const local = ["localhost", "127.0.0.1"].includes(url.hostname);
// Only this project's public site and its own branch previews may use real data.
const preview = /^https:\/\/ne-surf-git-[a-z0-9-]+-vbz-s-projects\.vercel\.app$/.test(site);
assert(local || site === "https://ne-surf.vercel.app" || preview);
const { WEBKIT_PATH, CHROME_PATH, SNOW_DIR, WW3_DIR } = process.env;
assert(local || (!SNOW_DIR && !WW3_DIR), "Live checks require the real forecast");
const browser = WEBKIT_PATH
  ? await webkit.launch({ executablePath: WEBKIT_PATH })
  : await chromium.launch({
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : { channel: "chrome" }),
      args: ["--enable-unsafe-swiftshader"],
    });
const errors = [];
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = async (p, name) => button(p, name).click();

async function pageFor(width, height, fallback = false, deviceScaleFactor = 1) {
  const phone = width < 744;
  const p = await browser.newPage({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    deviceScaleFactor,
    serviceWorkers: "block",
    timezoneId: "America/New_York",
    reducedMotion: fallback ? "reduce" : "no-preference",
    ...(phone
      ? {
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        }
      : {}),
  });
  if (preview) {
    // Vercel can inject the preview-only toolbar even with its opt-out
    // request header. Its feedback iframe tries to fetch the site across
    // origins in WebKit. Exclude that one external script on branch previews.
    await p.route("https://vercel.live/_next-live/feedback/feedback.js*", (route) => route.abort("blockedbyclient"));
  }
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (msg) => {
    if (/WebGL: INVALID|too many (active )?WebGL contexts|uncaught|hydration failed/i.test(msg.text())) errors.push(msg.text().slice(0, 100));
  });
  await p.addInitScript(
    ({ phone, fallback }) => {
      if (phone) Object.defineProperty(navigator, "standalone", { value: true });
      else localStorage.setItem("noreaster-install-seen-v1", "1");
      if (fallback) {
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
          return type.startsWith("webgl") ? null : get.call(this, type, ...args);
        };
      }
    },
    { phone, fallback },
  );
  if (local && (SNOW_DIR || WW3_DIR)) {
    await p.route(/\/(snow|ww3)\//, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const m = path.match(/\/(snow|ww3)\/((?:runs\/[\w-]+\/)?(?:steps\/)?[\w.-]+\.(?:json|bin))$/);
      if (!m || m[2] === "reports.json") return route.continue();
      const root = m[1] === "snow" ? SNOW_DIR : WW3_DIR;
      if (!root) return route.continue();
      const file = resolve(root, m[2]);
      assert(file.startsWith(resolve(root) + sep));
      await route.fulfill({
        path: file,
        headers: {
          "access-control-allow-origin": "*",
          "content-type": file.endsWith(".bin") ? "application/octet-stream" : "application/json",
        },
      });
    });
  }
  return p;
}

async function ready(p) {
  await p.locator('.f-stage[data-chart-ready][aria-busy="false"]').waitFor();
  await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const error = p.locator(".f-stage .f-status.is-error");
  if (await error.count()) throw Error(await error.innerText());
  const problems = await p.evaluate(layout);
  assert.deepEqual(problems, [], p.url() + " " + JSON.stringify(problems));
}
function layout() {
  const $ = (s) => Array.from(document.querySelectorAll(s)).filter((e) => e.offsetWidth && e.offsetHeight);
  const records = [];
  if (
    document.scrollingElement.scrollWidth > innerWidth + 1 ||
    document.scrollingElement.scrollHeight > innerHeight + 1
  )
    records.push(["doc", document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight]);
  const modal = document.querySelector("dialog.f-sheet[open]");
  // A modal makes the chart controls underneath inert. Compare only controls
  // that can be hit together, including those in the visible scroll viewport.
  const nodes = modal
    ? $("dialog.f-sheet[open] :is(button,a,select,input)").filter((n) => {
        const scroll = n.closest(".f-scroll");
        if (!scroll) return true;
        const box = scroll.getBoundingClientRect(),
          r = n.getBoundingClientRect();
        return r.top >= box.top && r.bottom <= box.bottom;
      })
    : $(".f-console :is(button,a,select,input):not(.f-side *,.f-days *,.f-status *)");
  function name(e) {
    return (e.className || e.getAttribute("aria-label") || e.innerText || e.tagName).toString().trim().slice(0, 26);
  }
  // Dots aren't buttons. A clear hit area alone doesn't prove that all the
  // altitude and snowfall values can still be read behind the next point.
  if (!modal) {
    const labels = $(".a-stage .a-pin").map((el) => [el.getBoundingClientRect(), el.getAttribute("aria-label")]);
    for (const dot of $(".a-stage .a-anchor .pinDot")) {
      const r = dot.getBoundingClientRect();
      for (const [s, title] of labels) {
        if (r.left < s.right && r.right > s.left && r.top < s.bottom && r.bottom > s.top)
          records.push(["dot over label", title]);
      }
    }
  }
  for (const [i, a] of nodes.entries()) {
    const r = a.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
      records.push(["edge", name(a), Math.round(r.right), Math.round(r.bottom)]);
    if (a.tagName !== "SELECT" && a.scrollWidth > a.clientWidth + 1)
      records.push(["clip", name(a), a.scrollWidth - a.clientWidth]);
    for (let b of nodes.slice(i + 1)) {
      if (a.contains(b) || b.contains(a)) continue;
      const s = b.getBoundingClientRect();
      if (
        Math.min(r.right, s.right) - Math.max(r.left, s.left) > 2 &&
        Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 2
      )
        records.push(["overlap", name(a), name(b)]);
    }
  }
  return records;
}
async function journey(phone, fallback = false) {
  const p = await pageFor(...(phone ? [390, 844] : [1366, 850]), fallback);
  const value = async () =>
    (await p.locator(phone ? ".f-peek-stat strong" : ".f-side .f-hero strong").innerText()).replace(/\s+/g, "");
  const time = () => p.locator(".f-cursor time").getAttribute("datetime");
  const detail = async () => {
    if (phone) await click(p, "Local readings");
  };
  const close = () => click(p, "Close");
  const switchTo = async (name) => {
    await click(p, name);
    await ready(p);
  };
  const terrain = () => switchTo("3D terrain");
  try {
    const loads = [];
    p.on("request", (r) => loads.push(new URL(r.url()).pathname));
    await p.goto(site + "/?map=1&face=snow&m=cannon-mountain-nh", { waitUntil: "domcontentloaded" });
    await ready(p);
    assert.equal(
      loads.some((u) => u.includes("/ww3/")),
      false,
      "cold snow only",
    );
    assert.equal(
      loads.some((u) => u.includes("cannon-mountain-nh.bin")),
      false,
      "mesh must be deferred",
    );
    if (fallback) await p.getByText(/Reduced graphics/).waitFor();
    const day = p.locator(".f-days button").nth(1);
    await day.click();
    await ready(p);
    const shown = await value();
    assert.match(shown, /[\d.]+in/);
    assert.equal((await day.locator("strong").innerText()).replace(/\s+/g, ""), shown);
    const selected = await time();
    await terrain();
    assert.equal(await time(), selected);
    assert.equal(await value(), shown);
    const trail = p.getByLabel("Select ski trail");
    await trail.selectOption({ index: 1 });
    await trail.selectOption({ index: 2 });
    await click(p, "Zoom in");
    await click(p, "Recenter on selected location");
    await click(p, "Layers and sensors");
    await click(p, "Metres / cm");
    await close();
    await ready(p);
    assert.match(await value(), /cm$/);
    await click(p, "Layers and sensors");
    await click(p, "Feet / inches");
    await close();
    await ready(p);
    assert.equal(await value(), shown);
    await detail();
    await p.locator(".f-levels:visible button").last().click();
    await ready(p);
    const report = p.locator(".f-report:visible").first();
    const baseReading = (await p.locator(".f-hero:visible strong").first().innerText()).replace(/\s+/g, "");
    const target = new URL(await report.getAttribute("href"), site);
    assert.equal(target.searchParams.get("level"), "2");
    assert.equal(target.searchParams.get("window"), "day");
    assert.equal(Number(target.searchParams.get("at")), Date.parse(selected));
    await report.click();
    await p.locator(".ne-number").first().waitFor();
    assert.equal((await p.locator(".ne-number").first().innerText()).replace(/\s+/g, ""), baseReading);
    const levels = p.getByRole("group", { name: "Choose elevation" }).getByRole("button");
    await levels.first().click();
    await p.waitForURL(url => url.searchParams.get("level") === "0");
    await levels.last().click();
    await p.waitForURL(url => url.searchParams.get("level") === "2");
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.locator(".ne-number").first().waitFor();
    assert.equal(await levels.last().getAttribute("aria-pressed"), "true");
    assert.equal((await p.locator(".ne-number").first().innerText()).replace(/\s+/g, ""), baseReading);
    await p.locator(".relief-open").first().click();
    await ready(p);
    assert.equal(await value(), baseReading);
    assert.equal(await time(), selected);
    await switchTo("Storm Mode");
    if (await p.locator(".f-jump").count()) {
      await p.locator(".f-jump").click();
      await ready(p);
    }
    await click(p, "Go to current forecast hour");
    await ready(p);
    await click(p, "Play forecast");
    await p.waitForFunction(() => Number(document.querySelector(".f-scrub input").value) > 0);
    await click(p, "Pause forecast");
    await ready(p);
    const hour = p.getByRole("slider", { name: "Forecast hour" });
    await hour.press("End");
    await ready(p);
    assert.equal(await hour.inputValue(), "168");
    assert(await button(p, "Next forecast step").isDisabled());
    await click(p, "Previous forecast step");
    await ready(p);
    assert.equal(await hour.inputValue(), "162");
    await click(p, "Go to current forecast hour");
    await ready(p);
    if (phone) {
      const height = async () => (await p.locator(".f-stage").boundingBox()).height;
      const before = await height();
      await click(p, "Enlarge map");
      assert((await height()) > before);
      await click(p, "Show forecast timeline");
    }
    await click(p, "Find a location");
    await click(p, "Breaks");
    await p.getByRole("searchbox").fill("Rye Rocks");
    await p.locator(".f-sheet .f-row").first().click();
    await switchTo("Surf map");
    const featured = p.locator(".f-days button").nth(1);
    assert(await featured.isEnabled(), "the featured hour has finished loading");
    const jump = await featured.locator("time").getAttribute("datetime");
    await featured.click();
    await ready(p);
    assert.equal(await time(), jump);
    const sea = await value();
    assert.match(sea, /ft$|^Flat$/);
    assert.equal((await featured.locator("strong").innerText()).replace(/\s+/g, ""), sea);
    await switchTo("3D seafloor");
    assert.equal(await value(), sea);
    await click(p, "Layers and sensors");
    await p.getByText("Refracted swell trains").waitFor();
    await close();
    await detail();
    await p.locator(".f-report:visible").first().click();
    const hourly = p.getByRole("slider", { name: "Swell forecast hour" });
    await hourly.waitFor();
    const firstHour = Number(await hourly.inputValue());
    const step = firstHour === 0 ? 1 : -1;
    await hourly.press(step > 0 ? "ArrowRight" : "ArrowLeft");
    const expected = Date.parse(jump) + step * 3600000;
    await p.waitForURL(url => Number(url.searchParams.get("at")) === expected);
    // The wind and station tide load independently from the wave run.
    // Require the complete report on both sides of a real network reload.
    async function completeReading() {
      if (!local) {
        await p.waitForFunction(() => {
          const reading = document.querySelector('input[aria-label="Swell forecast hour"]')?.getAttribute("aria-valuetext");
          return reading?.includes("knots from") && reading.includes("tide ");
        });
      }
      return hourly.getAttribute("aria-valuetext");
    }
    const displayed = await completeReading();
    await p.reload({ waitUntil: "domcontentloaded" });
    await hourly.waitFor();
    assert.equal(Number(await hourly.inputValue()), firstHour + step);
    assert.equal(await completeReading(), displayed);
    await p.locator(".relief-open").first().click();
    await ready(p);
    assert.equal(Date.parse(await time()), expected);
    if (fallback) {
      // A slow route transition must survive the chart's delayed URL sync.
      await p.route((url) => url.pathname === "/" && url.searchParams.has("mode"), async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        await route.continue();
      });
    }
    await p.getByRole("link", { name: "Back to feed" }).click();
    await p.waitForURL((url) =>
      url.searchParams.get("mode") === "surf" &&
      url.searchParams.get("place") === "rye-rocks-nh" &&
      Number(url.searchParams.get("at")) === expected,
    );
    await p.locator(".hero .heroDesc").waitFor();
    assert.match(await p.locator(".hero").first().innerText(), /Rye Rocks/);
    console.log(
      phone ? "Phone" : "Desktop",
      fallback ? "reduced graphics" : "GPU",
      selected,
      shown,
      baseReading,
      sea,
      "passed",
    );
  } catch (error) {
    console.error("Journey failed", { phone, fallback, url: p.url(), errors, visible: (await p.locator("body").innerText()).slice(0, 175) });
    throw error;
  } finally {
    await p.close();
  }
}

// Chromium's touch protocol sends real multipointer input through hit testing.
// Require actual movement, unchanged forecast time and restored drawing density.
// Report timing separately. Headless software GPUs are not hardware benchmarks.
async function gestures(p, view) {
  assert(!WEBKIT_PATH, "--touch requires Chromium");
  const cdp = await p.context().newCDPSession(p);
  try {
    const canvas = p.locator(".f-ink");
    const box = await canvas.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const clock = () => p.locator(".f-cursor time").getAttribute("datetime");
    const resolution = () => p.locator(".f-stage canvas").first().evaluate((el) => el.width);
    const at = await clock();
    const pixels = await resolution();
    assert.equal(await p.getByText(/Reduced graphics/).count(), 0);
    for (const pinch of [false, true]) {
      await canvas.evaluate((el) => {
        const stage = el.parentElement.querySelector("canvas");
        const anchors = [...el.closest(".f-stage").querySelectorAll(".a-anchor")];
        const poses = new Set();
        const d = { frames: [], delays: [], active: true, n: 0, widths: new Set() };
        const move = (e) => {
          d.n++;
          requestAnimationFrame(() => d.delays.push(performance.now() - e.timeStamp));
        };
        el.addEventListener("pointermove", move, { passive: true });
        function tick(t) {
          if (!d.active) return;
          d.widths.add(stage.width);
          if (anchors.length) poses.add(anchors.map((a) => a.style.transform).join("|"));
          if (d.last) d.frames.push(t - d.last);
          d.last = t;
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        el.endMeasurement = () => {
          d.active = false;
          el.removeEventListener("pointermove", move);
          const p95 = (values) => {
            const v = values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
            return Math.round(v * 10) / 10;
          };
          return { events: d.n, widths: [...d.widths], poses: poses.size, frameMs: p95(d.frames), inputMs: p95(d.delays) };
        };
      });
      const points = (t) => pinch
        ? [{ x: x - 50 - 42 * t, y: y + 9 * t, id: 0 }, { x: x + 50 + 42 * t, y: y - 10 * t, id: 1 }]
        : [{ x: x - 66 + 132 * t, y: y + 14 - 28 * t, id: 0 }];
      const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
      await send("touchStart", points(0));
      for (let j = 1; j <= 62; j++) {
        await send("touchMove", points(0.5 - 0.5 * Math.cos(j / 62 * Math.PI * 2)));
        await p.waitForTimeout(10);
      }
      const stats = await canvas.evaluate((el) => el.endMeasurement());
      await send("touchEnd", []);
      console.log(view, pinch ? "pinch" : "drag", "p95", stats);
      assert(stats.events > 24);
      assert(stats.widths.length && stats.widths.every((w) => w > 0 && w <= pixels));
      // Alpine can stay at native density while moving. Verify actual
      // reprojection of surveyed anchors in both rotate and zoom gestures.
      if (view === "3D terrain") assert(stats.poses > 8, "Mountain anchors did not move");
      else assert(stats.widths.some((w) => w < pixels));
      assert(Number.isFinite(stats.frameMs) && Number.isFinite(stats.inputMs));
      await p.waitForFunction((w) => document.querySelector(".f-stage canvas")?.width === w, pixels, { timeout: 3000 });
      await ready(p);
      assert.equal(await resolution(), pixels);
      assert.equal(await clock(), at);
    }
  } finally {
    await cdp.detach();
  }
}

async function surfaces(sizes, exerciseLayers, touch) {
  const p = await pageFor(390, 844, false, touch ? 2 : 1);
  const variants = ["Snow map", "3D terrain", "Storm Mode", "Surf map", "3D seafloor"];
  try {
    await p.goto(site + "/?map=1&face=snow&m=cannon-mountain-nh", { waitUntil: "domcontentloaded" });
    await ready(p);
    for (const variant of variants) {
      await p.setViewportSize({ width: 390, height: 844 });
      if (variant === "Surf map") {
        await click(p, "Find a location");
        await click(p, "Breaks");
        await p.getByRole("searchbox").fill("Rye Rocks");
        await p.locator(".f-sheet .f-row").first().click();
      }
      await click(p, variant);
      await ready(p);
      if (touch) await gestures(p, variant);
      for (const [width, height] of sizes) {
        await p.setViewportSize({ width, height });
        // Let media queries, ResizeObserver and the gestures' quality ramp settle.
        await p.waitForTimeout(180);
        const issues = await p.evaluate(layout);
        assert.deepEqual(issues, [], [variant, width, height, JSON.stringify(issues)].join(" "));
      }
      if (sizes.length) console.log(variant, sizes.length, "viewport sizes passed");
      if (!exerciseLayers) continue;
      await p.setViewportSize({ width: 390, height: 844 });
      await click(p, "Layers and sensors");
      const options = p.locator(".f-layer-list button");
      const count = await options.count();
      assert(count > 0);
      const selected = [];
      for (let i = 0; i < count; i++) {
        const option = options.nth(i);
        if (await option.isDisabled()) continue;
        const label = await option.locator("span").first().innerText();
        await option.click();
        await ready(p);
        await click(p, "Layers and sensors");
        assert.equal(await option.getAttribute("aria-pressed"), "true", label);
        selected.push(label);
      }
      assert(selected.length > 0);
      console.log(variant, "selected", selected.join(", "));
      await click(
        p,
        variant.startsWith("Surf") || variant === "3D seafloor" ? "Buoys & cameras" : "Mountain observations",
      );
      const link = p.getByRole("link", { name: /MRMS radar/ });
      await link.waitFor();
      assert.equal(new URL(await link.getAttribute("href"), site).searchParams.get("face"), "weather");
      await click(p, "Close");
      await ready(p);
    }
  } finally {
    await p.close();
  }
}

// Exercise the real app, with a valid forecast and an actual 3D scene, on
// both sides of the mobile breakpoint. A silent fallback must fail this test.
async function exploreTerrain(p, chart, phone) {
  const lens = await chart.locator("canvas.f-ink").elementHandle();
  const pose = () =>
    chart.evaluate((el) => [el.dataset.aim, el.dataset.heading, el.dataset.angle, el.dataset.distance]);
  const first = await pose();
  const originalHeight = await chart.evaluate((el) => el.clientHeight);
  const moved = (from, same) =>
    p.waitForFunction(
      ([origin, reset]) => {
        const aim = document.querySelector(".a-stage")?.dataset.aim;
        return aim && (aim === origin) === reset;
      },
      [from, same],
      { timeout: 3000 },
    );
  assert.equal(await button(p, "Pan map").getAttribute("aria-pressed"), "true");
  await click(p, "Rotate map");
  assert.equal(await button(p, "Rotate map").getAttribute("aria-pressed"), "true");
  await click(p, "Pan map");
  await click(p, "Mountain overview");
  if (!phone) await click(p, "Expand terrain");
  await ready(p);
  assert((await chart.evaluate((el) => el.clientHeight)) > originalHeight);
  const locator = button(p, "Move viewpoint on overview");
  // The north-up relief is one reusable 2D surface, independent of the
  // WebGL context. A blank or unpainted canvas should fail the journey.
  await p.waitForFunction(() => {
    const tile = document.querySelector(".a-locator canvas");
    if (tile?.width !== 256 || tile.height !== 256) return false;
    const pixels = tile.getContext("2d").getImageData(0,0,256,256).data;
    const tones = new Set();
    for (let i = 0; i < pixels.length; i += 4) tones.add(pixels[i]);
    return tones.size > 16;
  }, null, {timeout: 3000});
  const bounds = await locator.boundingBox();
  const at = { position: { x: bounds.width * 0.32, y: bounds.height * 0.61 } };
  if (phone) await locator.tap(at);
  else await locator.click(at);
  await moved(first[0], false);
  await click(p, "Previous view");
  await moved(first[0], true);
  await click(p, "Mountain overview");
  if (!phone) await click(p, "Restore forecast");
  await ready(p);
  assert.equal(await chart.evaluate((el) => el.clientHeight), originalHeight);
  assert(await chart.evaluate((el, before) => el.querySelector("canvas.f-ink") === before, lens));
  // Restoring the forecast preserves the manually chosen aim. Reset to
  // the best fit for the original dimensions before testing a gesture.
  await click(p, "Recenter on selected location");
  await p.waitForTimeout(550);
  assert.deepEqual(await pose(), first);
  await lens.focus();
  await p.keyboard.press("ArrowRight");
  await moved(first[0], false);
  await p.keyboard.press("Backspace");
  await moved(first[0], true);
  assert.deepEqual(await pose(), first);
  await click(p, "Explore mountain");
  await p.locator(".a-levels button").nth(1).click();
  await click(p, "Focus on mid");
  await p.waitForFunction((d) => Number(document.querySelector(".a-stage")?.dataset.distance) < Number(d), first[3]);
  await click(p, "Previous view");
  await p.waitForFunction((d) => document.querySelector(".a-stage")?.dataset.distance === d, first[3]);
  assert.deepEqual(await pose(), first);
  await ready(p);
}
async function alpine(width, height, mountain) {
  const p = await pageFor(width, height, false, width < 744 ? 2 : 1);
  const chart = p.locator('.a-stage[data-chart-ready="alpine"]');
  const values = () =>
    chart.locator('.a-pin:is([data-type="summit"],[data-type="mid"],[data-type="base"]) b').allTextContents();
  const time = () => p.locator(".f-cursor time").getAttribute("datetime");
  const optional = [], remotePhotos = [];
  p.on("request", (r) => {
    if (r.url().includes("imagery.nationalmap.gov/")) remotePhotos.push(r.url());
    if (/\/atlas\/alpine\/(close|optical)\//.test(r.url())) optional.push(r.url());
  });
  try {
    await p.goto(site + "/?face=snow&map=1&window=day&view=terrain&m=" + mountain, {
      waitUntil: "domcontentloaded",
    });
    await ready(p);
    await chart.waitFor({ timeout: 4000 });
    assert.equal(await chart.getAttribute("data-surface"), "Alpine");
    const day = await values();
    assert.equal(day.length, 3);
    assert(day.every((value) => /\d/.test(value)));
    assert.deepEqual(optional, []);
    const start = await time();
    await exploreTerrain(p, chart, width < 744);
    // The inspection selected Mid. Return to Summit for the rest of the journey.
    await click(p, "Explore mountain");
    await p.locator(".a-levels button").first().click();
    await click(p, "Dismiss inspection");
    assert.equal(await time(), start);
    assert.deepEqual(await values(), day);
    const field = p.getByLabel("Snowfall period");
    for (const name of ["Aerial", "Contour", "Alpine"]) {
      await click(p, name);
      await ready(p);
      assert.equal(await chart.getAttribute("data-surface"), name);
      assert.deepEqual(await values(), day);
    }
    for (const span of ["week", "day"]) {
      await field.selectOption(span);
      await ready(p);
      await click(p, "Explore mountain");
      await p.locator(".a-levels").waitFor();
      assert.deepEqual(await p.locator(".a-levels b").allTextContents(), await values());
      await click(p, "Close");
    }
    assert.deepEqual(await values(), day);
    await click(p, "Explore mountain");
    await p.getByRole("button", { name: /Fly over mountain/ }).click();
    await p.locator('.a-stage[data-flyover="true"]').waitFor();
    await p.waitForTimeout(720);
    await click(p, "End mountain flyover");
    await ready(p);
    assert.equal(await chart.getAttribute("data-flyover"), null);
    await click(p, "Recenter on selected location");
    await p.waitForTimeout(550);
    assert.deepEqual(await values(), day);
    await p.getByLabel("Select ski trail").selectOption({ index: 1 });
    await p.locator(".a-run:not([hidden])").waitFor();
    assert(await button(p, "Rotate map").isVisible());
    await ready(p);
    await click(p, "Fly trail");
    await p.locator('.a-stage[data-flying="true"]').waitFor();
    await p.waitForTimeout(600);
    await click(p, "Pause trail");
    const scrub = p.getByLabel("Position on trail");
    const paused = Number(await scrub.inputValue());
    assert(paused > 0 && paused < 1000);
    await p.waitForTimeout(90);
    assert.equal(Number(await scrub.inputValue()), paused);
    await scrub.press("End");
    await click(p, "Replay trail");
    await p.waitForTimeout(150);
    await click(p, "Pause trail");
    assert(Number(await scrub.inputValue()) < 1000);
    await click(p, "Follow trail marker");
    await scrub.press("End");
    await p.waitForTimeout(520);
    await ready(p);
    await p.waitForFunction(() => Number(document.querySelector(".a-stage")?.dataset.distance) < 300);
    await click(p, "Close trail");
    await p.waitForTimeout(560);
    for (let j = 0; j < 12; j++) await click(p, "Zoom in");
    await p.locator('.a-stage[data-survey="close"]').waitFor();
    // Survey downloads can finish before the last animated zoom. Check
    // the settled optical distance, which is written on the final frame.
    await p.waitForFunction(() => Number(document.querySelector(".a-stage")?.dataset.distance) <= 165, null, {timeout: 3000});
    await ready(p);
    const distance = Number(await chart.getAttribute("data-distance"));
    assert(distance >= 24 && distance <= 165);
    assert.deepEqual(remotePhotos, [], "Alpine flights and close-ups should use the local atlas");
    assert.deepEqual(await values(), day);
    assert.equal(await time(), start);
    await click(p, "Recenter on selected location");
    await p.waitForTimeout(580);
    assert(Number(await chart.getAttribute("data-distance")) > distance);
    await ready(p);
    // A new place should load in Alpine on the same GPU surface, even if
    // we left the previous place in a different style. WebKit limits contexts.
    const canvas = await chart.locator("canvas.f-ink").elementHandle();
    await click(p, "Aerial");
    await click(p, "Find a location");
    await p.getByRole("searchbox").fill("King Pine");
    await p.locator("dialog button.f-row").filter({ has: p.getByText("King Pine", { exact: true }) }).first().click();
    await chart.locator('canvas[aria-label^="3D terrain at King Pine."]').waitFor();
    await ready(p);
    assert(await p.evaluate((before) => document.querySelector(".a-stage canvas.f-ink") === before, canvas));
    assert.equal(await chart.getAttribute("data-surface"), "Alpine");
    assert.equal((await values()).filter((value) => /\d/.test(value)).length, 3);
    assert.equal(await time(), start);
    if (width === 390) {
      // At this ski area the base marker is close to both Mid and the tilt lock.
      await click(p, "Find a location");
      await p.getByRole("searchbox").fill("Quoggy Jo");
      await p.locator("dialog button.f-row").filter({ hasText: "Quoggy Jo Ski Center" }).first().click();
      await chart.locator('canvas[aria-label^="3D terrain at Quoggy Jo Ski Center."]').waitFor();
      await ready(p);
      for (const tier of ["summit", "mid", "base"])
        await chart.locator('.a-pin[data-type="' + tier + '"]').waitFor({ state: "visible" });
    }
    console.log("Alpine verified", mountain, width, height, day, distance, "m");
  } finally {
    await p.close();
  }
}

try {
  const sweep = process.argv.includes("--sweep"),
    layers = process.argv.includes("--layers"),
    touch = process.argv.includes("--touch");
  if (process.argv.includes("--alpine")) {
    await alpine(390,844,"cannon-mountain-nh");
    await alpine(1366,850,"attitash-mountain-resort-nh");
  } else if (sweep || layers || touch) {
    await surfaces(
      sweep
        ? [
            [320, 568],
            [360, 640],
            [568, 320],
            [568, 340],
            [620, 310],
            [1024, 530],
            [375, 812],
            [390, 844],
            [430, 932],
            [667, 375],
            [740, 360],
            [844, 390],
            [932, 430],
            [768, 1024],
            [900, 740],
            [1024, 768],
            [1280, 720],
            [1440, 900],
            [1920, 1080],
          ]
        : [],
      layers,
      touch,
    );
  } else {
    await journey(true);
    await journey(false);
    await journey(true, true);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
