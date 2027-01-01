// Local, signed-out WebGL journey. For the data checks run scripts/check-ride.ts.
// node scripts/check-ride-ui.mjs http://127.0.0.1:3000 [--desktop | --insets]
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";

const origin = new URL(process.argv[2] || "http://127.0.0.1:3000");
assert(["127.0.0.1", "localhost"].includes(origin.hostname));
const desktop = process.argv.includes("--desktop");
const margins = process.argv.includes("--insets");
const { WEBKIT_PATH, CHROME_PATH, PROOF_DIR } = process.env;
const browser = WEBKIT_PATH
  ? await webkit.launch({ executablePath: WEBKIT_PATH })
  : await chromium.launch({
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : { channel: "chrome" }),
      args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
    });
const dims = desktop
  ? [
      [1440, 900],
      [1920, 1080],
      [1024, 768],
    ]
  : margins
    ? [
        [466, 678, 0, 84, 34, 0],
        [466, 678, 82, 0, 34, 0],
        [669, 951, 82, 0, 34, 0],
        [951, 669, 0, 84, 34, 0],
        [951, 669, 0, 0, 34, 84],
        [951, 669, 82, 0, 34, 0],
      ]
    : [
        [382, 580],
        [382, 618],
        [669, 867],
        [669, 902],
        [951, 620],
        [951, 585],
        [375, 812],
        [852, 393],
        [320, 568],
        [568, 320],
      ];
const [w, h] = dims[0];
const p = await browser.newPage({
  viewport: { width: w, height: h },
  deviceScaleFactor: desktop ? 1.5 : 2,
  hasTouch: !desktop,
  isMobile: !desktop,
  serviceWorkers: "block",
  timezoneId: "America/New_York",
  colorScheme: "dark",
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
p.on("console", (m) => {
  if (
    /WebGL: INVALID|too many (active )?WebGL contexts|Alpine ride unavailable|uncaught|hydration failed/i.test(
      m.text(),
    )
  )
    errors.push(m.text());
});
p.on("request", (req) => {
  if (req.url().includes("/api/crew/ride")) errors.push("Attempted guest write or load");
});
p.setDefaultTimeout(30000);
await p.addInitScript(() => {
  Object.defineProperty(navigator, "standalone", { get: () => true });
  localStorage.setItem("noreaster-install-seen-v1", "1");
  window.addEventListener(
    "webglcontextlost",
    () => {
      window.lostRide = true;
    },
    true,
  );
  Object.defineProperty(navigator, "share", {
    value: async (data) => {
      window.sharedTrail = data.url;
    },
  });
});
const button = (name) => p.getByRole("button", { name, exact: true }).filter({ visible: true }).last();
const activate = (target) => (desktop ? target.click() : target.tap());
const hit = (name) => activate(button(name));
const box = p.locator('dialog[aria-label="Alpine Ride"]');
const select = box.getByLabel("Choose a trail to ride");
const url = new URL("/?face=snow&map=1&view=terrain&window=day&m=cannon-mountain-nh", origin);
let screens = 0;
const photo = async (tag) => {
  if (PROOF_DIR) await p.screenshot({ path: join(PROOF_DIR, tag + ".jpg"), quality: 93 });
};
async function check(tag, poses) {
  for (const [width, height, top = 0, right = 0, bottom = 0, left = 0] of poses) {
    await p.setViewportSize({ width, height });
    await box.evaluate(
      (dialog, insets) => {
        for (const [side, n] of Object.entries(insets)) {
          const value = n ? n + "px" : "";
          dialog.style.setProperty("--" + side, value);
        }
      },
      { top, right, bottom, left },
    );
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(200);
    const broken = await box.evaluate(
      (dialog, safe) => {
        const issues = [];
        if (window.lostRide) issues.push("context lost");
        const cv = dialog.querySelector("canvas");
        if (!cv || cv.width * cv.height < 100000 || cv.getContext("webgl2")?.getError() !== 0)
          issues.push("render");
        for (const control of dialog.querySelectorAll('a,select,button,input[type="range"]')) {
          const rect = control.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          const name = control.ariaLabel || control.textContent.trim().slice(0, 25);
          const center = document.elementFromPoint(
            rect.left + rect.width * 0.5,
            rect.top + rect.height * 0.5,
          );
          if (!control.contains(center)) issues.push(name + " covered");
          if (
            rect.right > innerWidth - safe.right + 1 ||
            rect.left < safe.left - 1 ||
            rect.top < safe.top - 1 ||
            rect.bottom > innerHeight - safe.bottom + 1 ||
            control.scrollWidth > control.clientWidth + 3
          )
            issues.push(name + " clipped");
        }
        return issues;
      },
      { top, right, bottom, left },
    );
    const label = tag + "-" + width + "x" + height + "-" + left + "-" + right;
    if (broken.length) errors.push(label + " " + broken.join(", "));
    await photo(label);
    screens++;
  }
}
// Exercise actual multi-pointer capture and cancellation in Chromium.
// Touchscreen.tap alone cannot hold a carve while taking another action.
async function touchControls() {
  const session = await p.context().newCDPSession(p);
  const point = async (key, id) => {
    const b = await box.locator("[data-hold=" + key + "]").boundingBox();
    assert(b);
    return { id, x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  };
  const send = async (type, points, held) => {
    await session.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    await p.waitForTimeout(80);
    const keys = await box
      .locator("[data-held]")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.hold).sort());
    assert.deepEqual(keys, held.sort());
  };
  try {
    const left = await point("left", 1),
      right = await point("right", 1),
      tuck = await point("tuck", 2),
      brake = await point("brake", 2);
    await send("touchStart", [left, tuck], ["left", "tuck"]);
    await send("touchMove", [right, brake], ["right", "brake"]);
    await send("touchMove", [left, tuck], ["left", "tuck"]);
    await send("touchStart", [left, tuck, await point("jump", 3)], ["left", "tuck", "jump"]);
    await send("touchCancel", [], []);
  } finally {
    await session.detach();
  }
}
try {
  await p.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60000 });
  await p.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
  await p.locator('[data-chart-ready="alpine"]').waitFor();
  const atlas = p.locator(".a-stage canvas").first();
  await atlas.evaluate((c) => {
    window.ridingCanvas = c;
  });
  await photo("mountain");
  await hit("Ride from summit");
  await select.waitFor();
  assert(await box.evaluate((el) => el.querySelector("canvas") === window.ridingCanvas));
  assert.equal(await select.inputValue(), "1t0d5m8");
  await check("start", dims);
  await hit("Fly over");
  await hit("Pause flyover");
  const seek = box.getByRole("slider", { name: "Flyover position" });
  await seek.fill("383");
  assert.equal(await seek.inputValue(), "383");
  await hit("Flyover speed 1×");
  await button("Flyover speed 2×").waitFor();
  await check("preview", dims);
  await p.locator('[data-forest="canopy"][data-trees="modeled"]').first().waitFor({ state: "attached" });
  await hit("Ride from here");
  await button("Pause ride").waitFor();
  await p.waitForTimeout(1720);
  await p.keyboard.down("ArrowRight");
  await p.waitForTimeout(710);
  await p.keyboard.up("ArrowRight");
  await hit("Pause ride");
  await check("recover", dims);
  await hit("Return to trail");
  await hit("Pause ride");
  await hit("Change trail");
  await select.waitFor();
  await hit("Browse trail map");
  const trailMap = box.getByRole("dialog", { name: "Trail map" });
  await trailMap.getByRole("searchbox").fill("Banshee");
  await activate(trailMap.getByRole("button", { name: /Banshee/ }).first());
  await hit("Fit selected trail");
  await hit("Fly over selected trail");
  await hit("Back to trail");
  assert.notEqual(await select.inputValue(), "1t0d5m8");
  await select.selectOption("1t0d5m8");
  await hit("Browse trail map");
  await trailMap.getByRole("searchbox").fill("Banshee");
  await activate(trailMap.getByRole("button", { name: /Banshee/ }).first());
  await hit("Use trail");
  assert.notEqual(await select.inputValue(), "1t0d5m8");
  await select.selectOption("1t0d5m8");
  await hit("Browse trail map");
  await trailMap.waitFor();
  await p.keyboard.press("Escape");
  await trailMap.waitFor({ state: "hidden" });
  await hit("Customize rider");
  await hit("Snowboarder");
  await hit("Right foot forward");
  await hit("Lilac");
  await hit("Goggles");
  await hit("Ice");
  await check("gear", dims);
  await hit("Turn rider");
  await hit("Done");
  await check("board", dims.slice(0, 1));
  await hit("Gates");
  await hit("Start ride");
  await button("Pause ride").waitFor();
  await p.waitForTimeout(2500);
  if (!WEBKIT_PATH && !desktop && !margins) await touchControls();
  await check("gates", dims);
  await hit("Show upcoming turns");
  await hit("Wide camera");
  await hit("Helmet camera");
  await hit("Close camera");
  await p.keyboard.down("ArrowRight");
  await p.keyboard.press("Space");
  await p.keyboard.up("ArrowRight");
  await p.keyboard.press("KeyP");
  await button("Resume ride").waitFor();
  await hit("Share trail");
  const link = await p.evaluate(() => window.sharedTrail);
  assert.equal(link, url.href + "&ride=1t0d5m8");
  await hit("Resume ride");
  await hit("Pause ride");
  await hit("Back to terrain");
  await box.waitFor({ state: "detached" });
  await p.setViewportSize({ width: w, height: h });
  await p.getByLabel("Select ski trail", { exact: true }).selectOption("Easy Link");
  await button("Ride this trail").waitFor();
  await photo("trail");
  await hit("Ride this trail");
  await select.waitFor();
  assert.match(await select.locator("option:checked").textContent(), /^Easy Link/);
  await hit("Back to terrain");
  await box.waitFor({ state: "detached" });
  await hit("Fly trail");
  await p.waitForTimeout(450);
  await photo("flight");
  await hit("Ride this trail");
  await select.waitFor();
  await select.selectOption("1ejzfjz");
  await hit("Gates");
  await hit("Start ride");
  await box.getByText("Run complete", { exact: true }).waitFor({ timeout: 60000 });
  assert.match(await box.innerText(), /1\/1 gate/);
  await photo("finished");
  await check("results", dims);
  await hit("Change trail");
  await hit("Back to terrain");
  await p.waitForTimeout(450);
  assert(await atlas.evaluate((c) => c === window.ridingCanvas && c.getContext("webgl2").getError() === 0));
  assert.deepEqual(errors, []);
  console.log(
    "PASS",
    screens,
    "layouts, one GL context, customization, canopy, flyover, drop-in, controls, recovery, sharing, Fly, trail selection and a completed gate run",
  );
} catch (error) {
  await photo("failure").catch(() => {});
  console.error(
    await p
      .locator(".a-stage,.a-quick-ride,.a-ride-top")
      .evaluateAll((e) =>
        e.map((x) => [x.className, x.offsetWidth, x.offsetHeight, getComputedStyle(x).display]),
      ),
  );
  console.error("Alpine Ride", screens, errors, String(error).slice(0, 540));
  process.exitCode = 1;
} finally {
  await browser.close();
}
