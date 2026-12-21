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

  // Verify a canceled drag returns to the original stop, and that
  // the sheet follows the finger before committing a change on release.
  await page.locator(".miniMap").tap();
  const grip = page.locator(".d-sheet .d-grab");
  await grip.waitFor();
  await page.locator(".atlas-entry").waitFor({ state: "detached" });
  const drag = async (dy, cancel = false) => {
    const box = await grip.boundingBox();
    const point = (step) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 + dy * step / 6 });
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
    for (let i = 1; i <= 6; i++) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(i)] });
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const travel = (await grip.boundingBox()).y - box.y;
    assert(Math.abs(travel - dy) < 3, "Expected sheet travel " + dy + ", got " + travel);
    await touch.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
  };
  await drag(-80, true);
  assert.equal(await grip.getAttribute("aria-expanded"), "false");
  await drag(-90);
  await page.locator('.d-grab[aria-expanded="true"]').first().waitFor();
  await drag(80);
  assert.equal(await grip.getAttribute("aria-expanded"), "false");
  assert.deepEqual(await dock.boundingBox(), initial);
  await page.locator(".map-home").tap();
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
