// Run against a local preview. Device capabilities and private accounts are fixtures.
import assert from "node:assert/strict";
import { chromium, devices, webkit } from "playwright-core";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
assert(["localhost", "127.0.0.1"].includes(base.hostname), "Use a local preview");
const iphone = process.argv[3] === "iphone";
const browser = iphone
  ? await webkit.launch({ executablePath: process.env.WEBKIT_PATH })
  : await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });

try {
  // A fresh phone browser must reach private signup directly from the
  // installation prompt, even with a forecast URL and no installed app.
  const first = await browser.newPage({
    ...devices[iphone ? "iPhone 13" : "Pixel 5"],
    viewport: { width: 382, height: 580 }, serviceWorkers: "block",
  });
  first.setDefaultTimeout(12000);
  await first.route("**/api/account", route => route.fulfill({ json: { name: null } }));
  await first.goto(new URL("/?face=snow&place=cannon-mountain-nh&token=private", base).href);
  const enter = first.getByRole("link", { name: "Create profile or sign in" });
  await enter.waitFor();
  assert(await enter.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.height >= 44 && r.top >= 0 && r.bottom <= innerHeight &&
      el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), "Profile action hidden on a new phone");
  await enter.tap();
  await first.getByRole("button", { name: "Create profile", exact: true }).waitFor();
  assert.equal(first.url(), new URL("/crew/profile", base).href);
  assert.equal(await first.locator("input[name=invite]").count(), 0);
  await first.getByRole("button", { name: "Already registered? Sign in" }).tap();
  await first.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  await first.close();

  const context = await browser.newContext({
    viewport: iphone ? { width: 375, height: 812 } : { width: 1366, height: 850 },
    hasTouch: iphone, isMobile: iphone, serviceWorkers: "block",
  });
  const errors = [], writes = [];
  let member = null;
  await context.route("**/api/account", async route => {
    const request = route.request();
    assert.equal(new URL(request.url()).origin, base.origin);
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push(body);
      assert(member);
      assert.equal(body.action, "save");
      assert.equal(body.user, member.name);
      assert.equal(body.binding, member.binding);
      assert.equal(body.revision, member.revision);
      member = { ...member, stars: body.stars, revision: body.revision + 1 };
    }
    await route.fulfill({ json: member ?? { name: null } });
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
    Object.defineProperty(navigator, "share", { value: async data => { window.lastShare = data; } });
    Object.defineProperty(navigator, "geolocation", {
      value: { getCurrentPosition(ok) { window.located = true; ok({ coords: { latitude: 43, longitude: -71 } }); } },
    });
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  const go = path => page.goto(new URL(path, base).href, { waitUntil: "domcontentloaded" });
  const press = locator => iphone ? locator.tap() : locator.click();
  const star = page.locator(".report-nav button[aria-pressed]").first();
  const more = page.locator(".report-nav summary");
  const saved = () => page.evaluate(() => localStorage.getItem("ne-surf-stars"));

  await go("/spots/rye-rocks-nh?at=42&token=private#join=private");
  await press(star);
  await page.waitForFunction(() => localStorage.getItem("ne-surf-stars") !== null);
  assert.deepEqual(JSON.parse(await saved()), ["rye-rocks-nh"]);
  assert.equal(writes.length, 0);
  await press(more);
  await press(page.getByRole("button", { name: "m", exact: true }));
  assert.equal(await page.evaluate(() => localStorage.getItem("ne-surf-units")), "m");
  await press(page.getByRole("button", { name: "Share this forecast" }));
  await page.waitForFunction(() => window.lastShare);
  const url = new URL(await page.evaluate(() => window.lastShare.url));
  assert.equal(url.pathname, "/spots/rye-rocks-nh");
  assert.equal(url.searchParams.get("at"), "42");
  assert.equal(url.searchParams.has("token"), false);
  assert.equal(url.hash, "");

  member = { name: "fixture", binding: "a".repeat(43), personal: true, stars: ["cannon-mountain-nh"], revision: 1 };
  await go("/mountains/cannon-mountain-nh");
  // Wait for the member's saved state rather than a fixed delay after hydration.
  await page.getByRole("button", { name: "Remove mountain from my feed" }).waitFor();
  const change = async () => {
    await Promise.all([
      page.waitForResponse(response => response.request().method() === "POST" && response.url() === new URL("/api/account", base).href),
      press(star),
    ]);
  };
  await change();
  await page.getByRole("button", { name: "Save mountain to my feed" }).waitFor();
  await change();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].stars, []);
  assert.deepEqual(writes[1].stars, ["cannon-mountain-nh"]);
  assert.deepEqual(JSON.parse(await saved()), ["rye-rocks-nh"]);
  member = null;

  // The regional explorer owns device location. The surf field's
  // crosshair recenters the selected break without requesting GPS.
  await go("/?map=1&face=surf&spot=rye-rocks-nh");
  await press(page.getByRole("button", { name: "Recenter on selected location" }));
  assert.equal(await page.evaluate(() => window.located), undefined);
  await go("/?map=1&face=weather");
  await press(page.getByRole("button", { name: "Map layers", exact: true }));
  const locate = page.getByRole("button", { name: "Find my location" });
  await locate.waitFor();
  assert.equal(await page.evaluate(() => window.located), undefined);
  await press(locate);
  await page.waitForFunction(() => window.located === true);
  assert.deepEqual(errors, []);
  console.log("Passed pre-install signup, guest and account isolation, units, public sharing and user-initiated location.");
} finally {
  await browser.close();
}
