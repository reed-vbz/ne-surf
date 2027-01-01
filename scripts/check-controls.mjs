// Run against a local dev server with node scripts/check-controls.mjs http://127.0.0.1:3000
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
assert(["localhost", "127.0.0.1"].includes(base.hostname), "Use a local preview");
const browser = await chromium.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH }
  : { channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block",
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/account", r => r.fulfill({ json: { name: null } }));
  // Run with a populated forecast cache. A guest opening an inland link
  // should only pay for the coastal models after choosing Surf.
  if (process.argv.includes("--coastal")) {
    const data = [];
    const observe = request => {
      const path = new URL(request.url()).pathname;
      if (/\/(?:tides|ww3)\//.test(path)) data.push(path);
    };
    page.on("request", observe);
    const reading = mode => page.waitForFunction(face => {
      const value = document.querySelector(`.forecast-home[data-mode="${face}"] .hero .number`);
      return value && /\d|Flat/.test(value.textContent);
    }, mode);
    for (const face of ["snow", "weather"]) {
      await page.goto(new URL(`/?place=cannon-mountain-nh&mode=${face}`, base).href, { waitUntil: "domcontentloaded" });
      await reading(face);
      assert.deepEqual(data, [], face + " loaded coastal models before selecting Surf");
    }
    await page.locator('.phone-dock [data-face="surf"]').tap();
    await reading("surf");
    assert(data.some(path => path.includes("/ww3/")));
    assert(data.some(path => path.includes("/tides/")));
    page.off("request", observe);
    console.log("Passed inland cold loads and on-demand switch to Surf.");
  }
  await page.goto(new URL("/?place=rye-rocks-nh&mode=surf", base).href, { waitUntil: "domcontentloaded" });
  const star = page.locator(".hero .heart");
  const dock = page.locator(".phone-dock");
  await dock.waitFor();
  const initial = await dock.boundingBox();
  const idle = () => page.locator("[data-contact]").waitFor({ state: "detached", timeout: 1500 });

  // Swipe starting on a real button. Native scrolling must win over activation.
  const touch = await page.context().newCDPSession(page);
  await star.waitFor();
  const at = await star.boundingBox();
  const point = dy => ({ x: at.x + at.width / 2, y: at.y + at.height / 2 + dy });
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
  assert.equal(await star.getAttribute("data-contact"), "");
  for (const dy of [-16, -32, -52, -68]) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(dy)] });
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await idle();
  await page.waitForFunction(() => window.scrollY > 0);
  assert.equal(await star.getAttribute("aria-pressed"), "false");
  await page.evaluate(() => window.scrollTo(0, 0));

  // Rapid input must leave exactly the last selection and no stuck highlights.
  for (const face of ["snow", "weather", "surf", "snow"]) {
    await dock.locator('[data-face="' + face + '"]').tap();
  }
  await page.locator('.forecast-home[data-mode="snow"]').waitFor();
  await idle();
  assert.deepEqual(await dock.boundingBox(), initial);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await dock.evaluate(el => getComputedStyle(el, "::before").transitionDuration), "0s");
  await star.focus();
  await page.keyboard.down("Space");
  assert.equal(await star.getAttribute("data-contact"), "");
  assert.equal(await star.locator("svg").evaluate(el => getComputedStyle(el).scale), "none");
  await page.keyboard.up("Space");
  await idle();
  assert.equal(await star.getAttribute("aria-pressed"), "true");

  // The current map handle provides bounded feedback during a drag,
  // resizing the WebGL canvas only after release.
  await page.locator(".miniMap").tap();
  const grip = page.locator(".f-console .f-collapse");
  await grip.waitFor();
  await page.locator(".atlas-entry").waitFor({ state: "detached" });
  const stage = page.locator(".f-stage");
  const initialHeight = (await stage.boundingBox()).height;
  const drag = async (dy, cancel = false) => {
    const box = await grip.boundingBox();
    const height = (await stage.boundingBox()).height;
    const point = (step) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 + dy * step / 6 });
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
    for (let i = 1; i <= 6; i++) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(i)] });
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const travel = (await grip.boundingBox()).y - box.y;
    const expected = Math.sign(dy) * Math.min(18, Math.abs(dy) * 0.36);
    assert(Math.abs(travel - expected) < 2, "Expected handle travel " + expected + ", got " + travel);
    assert.equal((await stage.boundingBox()).height, height);
    await touch.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
    await page.locator(".f-console[data-pull]").waitFor({ state: "detached" });
  };
  await drag(35, true);
  assert.equal(await grip.getAttribute("aria-pressed"), "false");
  assert.equal((await stage.boundingBox()).height, initialHeight);
  await drag(90);
  await page.getByRole("button", { name: "Show forecast timeline", pressed: true }).waitFor();
  assert((await stage.boundingBox()).height > initialHeight);
  await drag(-80);
  await page.getByRole("button", { name: "Enlarge map", pressed: false }).waitFor();
  assert.equal((await stage.boundingBox()).height, initialHeight);
  assert.deepEqual(await dock.boundingBox(), initial);
  await page.getByRole("link", { name: "Back to feed" }).tap();
  await page.locator(".read-more").tap();
  const levels = page.locator(".ne-hero .ne-trio button");
  await levels.nth(1).tap();
  assert.equal(await levels.nth(1).getAttribute("aria-pressed"), "true");
  const edge = await page.locator(".ne-hero .ne-trio").evaluate(el => {
    const style = getComputedStyle(el, "::before");
    return { x: new DOMMatrix(style.transform).m41, width: el.clientWidth, duration: style.transitionDuration };
  });
  assert.equal(edge.duration, "0s");
  assert(Math.abs(edge.x - edge.width / 3) < 1);
  const days = page.locator(".ne-days button");
  await days.nth(1).tap();
  assert.equal(await days.nth(1).getAttribute("aria-pressed"), "true");
  await idle();
  assert.deepEqual(errors, []);
  console.log("Passed touch cancellation, rapid tabs, sheet travel, keyboard, reduced motion and mountain controls.");
} finally {
  await browser.close();
}
