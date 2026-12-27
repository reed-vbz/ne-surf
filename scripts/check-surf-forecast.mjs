// Run with a local forecast, e.g. node scripts/check-surf-forecast.mjs http://127.0.0.1:3000
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
assert(["localhost", "127.0.0.1"].includes(base.hostname), "Use a local preview");
const browser = process.env.WEBKIT_PATH
  ? await webkit.launch({ executablePath: process.env.WEBKIT_PATH })
  : await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block",
    timezoneId: "America/New_York", reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await page.route("**/api/account", route => route.fulfill({ json: { name: null } }));
  await page.goto(new URL("/?place=misquamicut-ri&mode=surf", base).href, { waitUntil: "domcontentloaded" });

  const days = page.getByRole("group", { name: "Daily surf forecast" }).getByRole("button");
  const hour = page.getByRole("slider", { name: "Swell forecast hour" });
  const dock = page.getByRole("navigation", { name: "Forecast", exact: true });
  const tab = name => dock.getByRole("button", { name, exact: true });
  const tomorrow = days.nth(1);
  await tomorrow.waitFor();
  await tomorrow.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await tomorrow.tap();
  await hour.waitFor();
  assert.equal(await tomorrow.getAttribute("aria-pressed"), "true");
  const energy = (await tomorrow.innerText()).split("\n").find(v => v.endsWith(" kJ"));
  assert(energy && (await hour.getAttribute("aria-valuetext")).includes(energy), "Featured hour and daily energy disagree");
  const start = await hour.inputValue();
  await hour.press(start === "0" ? "ArrowRight" : "ArrowLeft");
  assert.notEqual(await hour.inputValue(), start);
  const selected = await hour.getAttribute("aria-valuetext");

  // Put the transparent range input directly under the dock. An escaped
  // stacking context used to intercept the Snow tap while the chart was open.
  const snow = tab("Snow");
  const { y, height } = await snow.boundingBox();
  const middle = y + height / 2;
  const box = await hour.boundingBox();
  await page.evaluate(top => window.scrollBy({ top, behavior: "instant" }), box.y + box.height / 2 - middle);
  const overlap = await hour.boundingBox();
  assert(overlap.y < middle && overlap.y + overlap.height > middle, "Expected chart behind navigation");
  for (const name of ["Snow", "Weather", "Surf"]) {
    await tab(name).tap();
    await page.locator('.forecast-home[data-mode="' + name.toLowerCase() + '"]').waitFor();
    assert.equal(await hour.count(), name === "Surf" ? 1 : 0);
  }
  await tomorrow.waitFor();
  assert.equal(await hour.getAttribute("aria-valuetext"), selected);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.deepEqual(errors, []);
  console.log("Passed surf day selection, energy, hour changes and dock taps through the chart.");
} finally {
  await browser.close();
}
