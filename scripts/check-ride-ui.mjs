// Local, signed-out WebGL journey. For the data checks run scripts/check-ride.ts.
// node scripts/check-ride-ui.mjs http://127.0.0.1:3000 [--desktop | --insets | --duo] [--tuck] [--lift-run] [--keyboard]
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";

const origin = new URL(process.argv[2] || "http://127.0.0.1:3000");
assert(["127.0.0.1", "localhost"].includes(origin.hostname));
const desktop = process.argv.includes("--desktop");
const margins = process.argv.includes("--insets");
const tuckRun = process.argv.includes("--tuck");
const liftRun = process.argv.includes("--lift-run");
const duo = process.argv.includes("--duo");
const { WEBKIT_PATH, CHROME_PATH, PROOF_DIR } = process.env;
const browser = WEBKIT_PATH
  ? await webkit.launch({ executablePath: WEBKIT_PATH })
  : await chromium.launch({
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : { channel: "chrome" }),
      args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
    });
// Both Safari toolbar states. https://webkit.org/blog/18486/webkit-features-for-safari-27-1/
const dims = duo
  ? [
      [382, 580],
      [382, 618],
      [669, 867],
      [669, 902],
      [951, 585],
      [951, 620],
      [385, 571],
      [385, 609],
      [594, 368],
      [594, 406],
    ]
  : desktop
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
const select = box.getByLabel("Choose a trail or lift to ride");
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
        for (const name of dialog.querySelectorAll(
          "label span[title], dialog[open][data-lifts] footer strong",
        )) {
          if (name.scrollHeight > name.clientHeight + 1 || name.scrollWidth > name.clientWidth + 1)
            issues.push("Name cut off: " + name.textContent);
        }
        if (window.lostRide) issues.push("context lost");
        const cv = dialog.querySelector("canvas");
        if (!cv || cv.width * cv.height < 100000 || cv.getContext("webgl2")?.getError() !== 0)
          issues.push("render");
        const buttons = [];
        const overlay = dialog.querySelector("dialog[open]");
        for (const control of (overlay ?? dialog).querySelectorAll("a,select,button,input")) {
          const rect = control.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          // Long lift and trail lists scroll. The active item must be reachable.
          if (overlay && control.closest("[data-filter]") && control.ariaPressed !== "true") continue;
          const name = control.ariaLabel || control.textContent.trim().slice(0, 25);
          const center = document.elementFromPoint(
            rect.left + rect.width * 0.5,
            rect.top + rect.height * 0.5,
          );
          if (!control.contains(center)) issues.push(name + " covered");
          if (overlay && (rect.width < 43 || rect.height < 43)) issues.push(name + " small touch target");
          for (const [peer, other] of buttons) {
            if (control.contains(peer) || peer.contains(control)) continue;
            if (
              Math.min(rect.right, other.right) - Math.max(rect.left, other.left) > 2 &&
              Math.min(rect.bottom, other.bottom) - Math.max(rect.top, other.top) > 2
            )
              issues.push(name + " overlaps " + (peer.ariaLabel || peer.textContent.trim().slice(0, 25)));
          }
          buttons.push([control, rect]);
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
    await send("touchStart", [tuck], ["tuck"]);
    await send("touchStart", [tuck, await point("brake", 3)], ["brake"]);
    await send("touchCancel", [], []);
  } finally {
    await session.detach();
  }
}
// Optional real-time regression on a surveyed pitch, from the starting
// gate through a held tuck and the finish. No time or state injection.
async function fullDescent(lift = false) {
  await p.setViewportSize({ width: w, height: h });
  await p.goto(url.href + "&ride=" + (lift ? "l1uitwyo" : "32fpqo"), { waitUntil: "domcontentloaded" });
  await button("Start ride").waitFor();
  assert.match(await select.locator("option:checked").textContent(), lift ? /^Zoomer Triple/ : /^Avalanche/);
  await hit("Explore");
  if (!desktop) await hit("Snowboard");
  if (lift) await photo("lift-seated");
  await hit("Start ride");
  await button("Pause ride").waitFor();
  if (lift) {
    assert.match(await box.innerText(), /Unloading/i);
    await photo("lift-unload");
  }
  const session = !desktop && !WEBKIT_PATH ? await p.context().newCDPSession(p) : null;
  if (session) {
    const b = await box.locator('[data-hold="tuck"]').boundingBox();
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ id: 1, x: b.x + b.width / 2, y: b.y + b.height / 2 }],
    });
  } else await p.keyboard.down("ArrowUp");
  try {
    if (lift) {
      await box.getByText("Zoomalanche", { exact: true }).first().waitFor();
      await photo("lift-departure");
      await box.getByText("Avalanche", { exact: true }).first().waitFor({ timeout: 90000 });
      assert(await button("Pause ride").isVisible());
      await photo("lift-continuation");
      await box.getByText("Base reached", { exact: true }).waitFor({ timeout: 100000 });
      assert.match(await box.innerText(), /Free ride · Unranked/i);
      await photo("lift-finish");
      await hit("Share trail");
      assert.equal(await p.evaluate(() => window.sharedTrail), url.href + "&ride=l1uitwyo");
      await hit("Ride again");
      await button("Pause ride").waitFor();
      await hit("Pause ride");
      await hit("Change trail");
      assert.equal(await select.inputValue(), "l1uitwyo");
      console.log("PASS Zoomer Triple through Zoomalanche and Avalanche to base, replay and sharing");
      return;
    }
    const limit = box.locator('[data-limit="true"]');
    await limit.waitFor({ timeout: 60000 });
    assert.match(await limit.innerText(), /65 mph/);
    await photo("full-tuck");
    await box.getByText("Run complete", { exact: true }).waitFor({ timeout: 60000 });
    assert.match(await box.innerText(), /65 mph\s+Top speed/i);
    await photo("personal-top-speed");
  } finally {
    if (session) {
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    } else await p.keyboard.up("ArrowUp");
  }
  console.log("PASS 65 mph on Avalanche", desktop ? "ski" : "snowboard", session ? "touch" : "keyboard");
}
// Desktop engines do not open the iOS keyboard. Exercise the same visual
// viewport events with an occluded lower area, leaving the layout size intact.
async function searchKeyboard(chart, search) {
  for (const [width, height, visible] of [
    [382, 580, 266],
    [669, 867, 530],
    [951, 585, 275],
    [594, 368, 156],
  ]) {
    await p.setViewportSize({ width, height });
    await search.fill("Zoomer");
    await p.evaluate((value) => {
      Object.defineProperty(visualViewport, "height", { configurable: true, value });
      visualViewport.dispatchEvent(new Event("resize"));
    }, visible);
    try {
      const match = chart.getByRole("button", { name: /Zoomer Triple/ });
      await match.waitFor();
      const row = await match.boundingBox();
      assert(row && row.y >= 0 && row.y + row.height <= visible + 1, "Lift hidden by keyboard at " + width);
      assert.equal(await button("Dismiss keyboard").isVisible(), visible < 370);
      await photo("keyboard-" + width);
      await activate(match);
      assert.equal(await search.evaluate((input) => document.activeElement === input), false);
    } finally {
      await p.evaluate(() => {
        delete visualViewport.height;
        visualViewport.dispatchEvent(new Event("resize"));
      });
    }
    await button("Use lift").waitFor();
    await search.clear();
  }
  console.log("PASS lift search with four simulated keyboard sizes");
}
async function liftPicker() {
  const chart = box.getByRole("dialog", { name: "Trail map" });
  await hit("Choose a lift top");
  await chart.waitFor();
  const search = chart.getByRole("searchbox");
  assert.equal(await search.getAttribute("aria-label"), "Search lifts");
  await check("lifts", dims);
  if (process.argv.includes("--keyboard")) await searchKeyboard(chart, search);
  await hit("Trails");
  assert.equal(await search.getAttribute("aria-label"), "Search trails");
  await hit("Lifts");
  await search.fill("Zoomer");
  await activate(chart.getByRole("button", { name: /Zoomer Triple/ }));
  await hit("Fit selected descent");
  await photo("zoomed-lift");
  await hit("Fly over from lift top");
  await hit("Pause flyover");
  await box.getByRole("slider", { name: "Flyover position" }).fill("650");
  await hit("Ride from here");
  await button("Pause ride").waitFor();
  await box.getByText("Avalanche", { exact: true }).first().waitFor();
  await hit("Pause ride");
  await hit("Change trail");
  assert.equal(await select.inputValue(), "l1uitwyo");
  assert(await button("Gates").isDisabled());
  await hit("Choose a lift top");
  await search.fill("Peabody");
  await activate(chart.getByRole("button", { name: /Peabody Express Quad/ }));
  await hit("Use lift");
  assert.equal(await select.inputValue(), "l1ba5ojr");
  await check("lift-ready", dims);
  // The layout sweep ends in closed landscape. Begin the toolbar test
  // in closed portrait so its first resize is not also a rotation.
  await p.setViewportSize({ width: w, height: h });
  await hit("Start ride");
  await button("Pause ride").waitFor();
  if (duo && !WEBKIT_PATH) {
    const session = await p.context().newCDPSession(p);
    try {
      const a = await box.locator("[data-hold=left]").boundingBox();
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ id: 1, x: a.x + a.width / 2, y: a.y + a.height / 2 }],
      });
      await box.locator("[data-hold=left][data-held]").waitFor();
      // Browser chrome and intermediate hinge frames should not leave
      // an active turn stuck when the outer display unfolds in stages.
      for (const width of [382, 412, 442]) {
        await p.setViewportSize({ width, height: 618 });
        await p.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        assert.equal(await box.locator("[data-hold=left][data-held]").count(), width < 442 ? 1 : 0);
      }
      await p.setViewportSize({ width: 669, height: 867 });
      await box.locator("[data-held]").waitFor({ state: "detached" });
      await session.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    } finally {
      await session.detach();
    }
  }
  await check("lift-downhill", dims);
  await hit("Pause ride");
  await hit("Change trail");
  assert.equal(await select.inputValue(), "l1ba5ojr");
  await select.selectOption("1t0d5m8");
  assert(await button("Gates").isEnabled());
  await p.setViewportSize({ width: w, height: h });
  console.log("PASS lift picker, flyover drop-in, mode switching, fold and rotation");
}
// The last lift on a large resort can move off screen when the keyboard
// closes or the phone folds. Its stage number matters when the name wraps.
async function longLiftList() {
  const address = new URL(url);
  address.searchParams.set("m", "killington-resort-vt");
  address.searchParams.set("ride", "l1yc7p41");
  await p.setViewportSize({ width: w, height: h });
  await p.goto(address.href, { waitUntil: "domcontentloaded" });
  await p.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
  await button("Start ride").waitFor();
  assert.equal(await select.inputValue(), "l1yc7p41");
  await hit("Choose a lift top");
  const chart = box.getByRole("dialog", { name: "Trail map" });
  const stage = (n) => chart.getByRole("button", { name: new RegExp("Skyeship Express Gondola Stage " + n) });
  await chart.waitFor();
  assert.equal(await stage(1).getAttribute("aria-pressed"), "true");
  await check("long-list", dims);
  await chart.getByRole("searchbox").fill("Stage 2");
  await activate(stage(2));
  await hit("Use lift");
  assert.equal(await select.inputValue(), "l147jze0");
  await check("long-name", dims);
  console.log("PASS Killington stage selection and long lift names");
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
  assert.equal(await select.inputValue(), "l1jhvlhv");
  assert.match(await select.locator("option:checked").textContent(), /^Cannonball Quad/);
  await check("start", dims);
  await liftPicker();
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
  await p.keyboard.down("ArrowUp");
  await box.locator('[data-hold="tuck"][data-held]').waitFor();
  await p.keyboard.down("ArrowDown");
  await box.locator('[data-hold="brake"][data-held]').waitFor();
  assert.equal(await box.locator('[data-hold="tuck"][data-held]').count(), 0);
  await p.keyboard.up("ArrowDown");
  await box.locator('[data-hold="tuck"][data-held]').waitFor();
  await p.keyboard.up("ArrowUp");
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
  if (tuckRun) await fullDescent();
  if (liftRun) await fullDescent(true);
  if (duo) await longLiftList();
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
  console.error("Alpine Ride", screens, errors, (error.stack ?? String(error)).slice(0, 780));
  process.exitCode = 1;
} finally {
  await browser.close();
}
