// node scripts/check-duo.mjs http://127.0.0.1:3000 [--insets|--reserved] [--journeys|--controls]
// WebKit's published Safari 27.1 single-tab viewports, with both toolbar
// heights. These are test cases, never device detection in the application.
// https://webkit.org/blog/18486/
import { chromium, webkit } from "playwright-core";
import { strict as assert } from "node:assert";
import { join } from "node:path";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
assert(["localhost", "127.0.0.1"].includes(origin.hostname), "Use an isolated local app");
const { WEBKIT_PATH, CHROME_PATH, PROOF_DIR } = process.env;
// Test installed windows with side or top system chrome separately. These
// are deliberately conservative native-inset stress cases. Safari manages
// its own viewport, so never subtract the simulated margins in production.
// A host may already reserve room outside the page. Exercise the
// remaining width without subtracting the status column a second time.
const reserved = process.argv.includes("--reserved");
const insetTest = process.argv.includes("--insets");
assert(!reserved || !insetTest);
const poses = reserved
  ? [
      [382, 644],
      [385, 571],
      [669, 835],
      [669, 951],
      [867, 635],
      [951, 553],
    ]
  : insetTest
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
      ];
const browser = WEBKIT_PATH
  ? await webkit.launch({ executablePath: WEBKIT_PATH })
  : await chromium.launch({
      ...(CHROME_PATH ? { executablePath: CHROME_PATH } : { channel: "chrome" }),
      args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
    });
const errors = new Set();
const p = await browser.newPage({
  viewport: { width: 382, height: 580 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 3,
  serviceWorkers: "block",
  timezoneId: "America/New_York",
  colorScheme: "dark",
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.1 Mobile/15E148 Safari/604.1",
});
if (insetTest) {
  await p.route("**/*.css*", async (route) => {
    if (new URL(route.request().url()).origin !== origin.origin) return route.continue();
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /env\(safe-area-inset-(top|right|bottom|left)(?:,[^)]*)?\)/g,
      "var(--test-$1,0px)",
    );
    await route.fulfill({ response, body });
  });
}
p.on("pageerror", (error) => errors.add(error.message));
p.on("console", (msg) => {
  if (/WebGL: INVALID|too many (active )?WebGL contexts|uncaught|hydration failed/i.test(msg.text()))
    errors.add(msg.text());
});
await p.addInitScript(() => {
  // Nor’easter intentionally requires installing the app on iOS.
  Object.defineProperty(navigator, "standalone", { get: () => true });
  window.addEventListener(
    "webglcontextlost",
    () => {
      window.duoLost = true;
    },
    true,
  );
});

const button = (name) => p.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
const touch = async (name) => button(name).tap({ timeout: 7000 });
const ready = async () =>
  p.locator('.f-stage[data-chart-ready][aria-busy="false"]').waitFor({ timeout: 50000 });
let count = 0;
async function check(label, expected = []) {
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(380);
  const size = p.viewportSize();
  const tag = label + "-" + size.width + "x" + size.height + margin;
  const result = await p.evaluate(() => {
    const issues = [];
    const css = getComputedStyle(document.documentElement);
    const safe = (side) => parseFloat(css.getPropertyValue("--test-" + side)) || 0;
    const root = document.querySelector("dialog[open]") ?? document;
    if (window.duoLost) issues.push("context lost");
    if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("horizontal overflow");
    const nodes = [...root.querySelectorAll("button,a[href],select,input,summary")];
    for (const a of nodes) {
      const r = a.getBoundingClientRect();
      if (
        !r.width ||
        !r.height ||
        a.closest("[hidden],[inert]") ||
        a.closest("details:not([open]) > :not(summary)") ||
        getComputedStyle(a).visibility !== "visible"
      )
        continue;
      const scope = a.closest(
        ".f-header,.forecast-home header,.forecast-home .relief-open,.modal > .head,.phone-dock,.a-head,.a-nav,.a-foot,.a-rail,.a-run,.a-panel,.a-locator,.f-toolbar,.f-bottom-tools,.f-zoom,.f-peek,.f-timehead,.f-sheet header,.f-overlay,.report-nav,.ex-header,.ex-toolbar,.ex-tools,.ex-modal header",
      );
      if (!scope || a.closest(".f-days") || a.closest("[aria-hidden=true]")) continue;
      const title = a.getAttribute("aria-label") || a.textContent?.trim()?.slice(0, 26) || a.className;
      if (a.matches(".forecast-home a.relief-open") && (r.height < 44 || r.height > 60))
        issues.push("stretched or undersized " + title);
      if (
        r.left < safe("left") - 1 ||
        r.top < safe("top") - 1 ||
        r.right > innerWidth - safe("right") + 1 ||
        r.bottom > innerHeight - safe("bottom") + 1
      )
        issues.push("edge " + title);
      // A center-only test missed a tilt button intruding onto Zoom In.
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.16, 0.5],
        [0.84, 0.5],
        [0.5, 0.16],
        [0.5, 0.84],
      ]) {
        const el = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (!a.contains(el) && !a.disabled && !a.labels?.[0]?.contains(el)) {
          issues.push(
            "covered " + title + " by " + (el?.className?.baseVal ?? el?.className ?? el?.tagName ?? "edge"),
          );
          break;
        }
      }
      if (!a.matches("select,input,.f-name,.a-pin") && a.scrollWidth > a.clientWidth + 2)
        issues.push("clipped " + title);
    }
    return { issues, w: innerWidth, h: innerHeight, stage: document.querySelector(".f-stage")?.clientHeight };
  });
  for (const name of expected) if (!(await button(name).isVisible())) result.issues.push("missing " + name);
  if (label === "feed" || label === "surf-feed") {
    const name = label === "feed" ? "Explore mountain in 3D" : "Explore seafloor in 3D";
    const link = p.getByRole("link", { name, exact: true });
    if (!(await link.isVisible())) result.issues.push("missing " + name);
  }
  if (size.width !== result.w) result.issues.push("viewport " + result.w);
  if (result.issues.length) errors.add(tag + ": " + result.issues.join(", "));
  console.log(tag, result.stage ?? "", result.issues.join(", "));
  if (PROOF_DIR) await p.screenshot({ path: join(PROOF_DIR, tag + ".jpg"), quality: 92, scale: "css" });
  count++;
}
let margin = "";
async function at([width, height, ...insets]) {
  if (insetTest) {
    margin = insets[0] ? "-top" : insets[1] ? "-right" : "-left";
    await p.evaluate((m) => {
      ["top", "right", "bottom", "left"].forEach((s, i) =>
        document.documentElement.style.setProperty("--test-" + s, m[i] + "px"),
      );
    }, insets);
  }
  await p.setViewportSize({ width, height });
  await p.waitForTimeout(320);
}
async function sweep(label, controls, positions = poses) {
  for (const pose of positions) {
    await at(pose);
    await check(label, controls);
  }
}
const header = ["Forecast sources", "Find a location", "Layers and sensors", "Zoom in", "Zoom out"];
const expanded = [
  ...header.slice(2),
  "Alpine",
  "Aerial",
  "Contour",
  "Explore mountain",
  "Mountain overview",
  "Pan map",
  "Rotate map",
];
const alpine = [...header.slice(0, 2), ...expanded];
const wideTools = [
  "Resort",
  "Summit",
  "Range",
  "Topo",
  "Orbit mountain",
  "First light",
  "High sun",
  "Late light",
  "Daylight",
];
async function controls() {
  const [closed, , tall, , wide, low] = poses;
  const sizes = insetTest ? [poses[3], wide, low, tall] : [wide, low, tall, poses[3]];
  const direct = "/?face=snow&map=1&window=day&view=terrain&m=saddleback-mountain-me";
  await p.goto(new URL(direct, origin).href, { waitUntil: "domcontentloaded" });
  await ready();
  const stage = p.locator('.a-stage[data-chart-ready="alpine"]');
  const canvas = await stage.locator("canvas.f-ink").elementHandle();
  const time = () => p.locator(".f-cursor time").getAttribute("datetime");
  const when = await time();
  const current = (attr) => stage.getAttribute("data-" + attr);
  await sweep("saddleback", [...alpine, ...wideTools], sizes);
  await touch("Summit");
  await touch("Rotate map");
  await touch("Unlock tilt");
  await touch("Late light");
  await at(low);
  await check("summit", [...wideTools, "Lock tilt"]);
  for (const name of ["Rotate map", "Late light"])
    assert.equal(await button(name).getAttribute("aria-pressed"), "true", name);
  await touch("Lock tilt");
  await touch("Pan map");
  await touch("Daylight");
  await touch("Play daylight");
  await button("Pause daylight").waitFor();
  await sweep("daylight", ["Pause daylight", "Done", "Zoom in", "Zoom out"], [tall, low, closed]);
  await touch("Pause daylight");
  await touch("Done");
  await touch("Mountain overview");
  const locator = "Move viewpoint on overview";
  await sweep(
    "locator",
    [locator, "Restore forecast", "Zoom in", "Zoom out"],
    [closed, tall, ...sizes.slice(0, 3)],
  );
  const before = await current("aim");
  const rect = await button(locator).boundingBox();
  await button(locator).tap({ position: { x: rect.width * 0.34, y: rect.height * 0.65 } });
  await p.waitForFunction((start) => document.querySelector(".a-stage")?.dataset.aim !== start, before);
  await touch("Mountain overview");
  if (await button("Restore forecast").isVisible()) await touch("Restore forecast");
  await ready();
  await p.waitForTimeout(650);
  const zoom = Number(await current("distance"));
  await touch("Zoom in");
  await p.waitForFunction(
    (start) => Number(document.querySelector(".a-stage")?.dataset.distance) < start,
    zoom,
  );
  await touch("Zoom out");
  await touch("Layers and sensors");
  await sweep("layers", ["Close"], [closed, tall, ...sizes.slice(0, 3)]);
  await touch("Close");
  await touch("Explore mountain");
  await sweep("explore", ["Close"], [...sizes.slice(0, 3), tall, closed]);
  await p.locator(".a-levels button").nth(1).tap();
  await sweep("mid", ["Focus on mid", "Dismiss inspection"], [closed, tall, low]);
  await touch("Dismiss inspection");
  assert.equal(await time(), when, "folding changed the forecast time");
  assert(
    await stage.evaluate((el, first) => el.querySelector("canvas.f-ink") === first, canvas),
    "folding remounted the canvas",
  );
}
async function journeys() {
  const short = [poses[0], poses[2], poses[5]];
  const visit = async (path, selector) => {
    await p.goto(new URL(path, origin).href, { waitUntil: "domcontentloaded" });
    await p.locator(selector).first().waitFor();
    await p.evaluate(() => document.fonts.ready);
  };
  await visit("/?place=cannon-mountain-nh", ".forecast-home .hero .loc");
  await touch("Find a place");
  await sweep("find", ["Close"]);
  await touch("Close");
  for (const [name, path] of [
    ["snow", "/mountains/cannon-mountain-nh"],
    ["surf", "/spots/rye-rocks-nh"],
  ]) {
    await visit(path, ".report-nav");
    await sweep(name + "-report", []);
    await p.getByLabel("More forecast options").tap();
    await sweep(name + "-options", [], short);
  }
  await visit("/crew", ".forecast-home header");
  await sweep("crew", [], short);
  await visit("/?place=rye-rocks-nh&mode=surf", ".forecast-home a.relief-open");
  await sweep("surf-feed", ["Open map", "Find a place"]);
  await visit("/?place=cannon-mountain-nh&mode=weather", ".forecast-home .hero .loc");
  await sweep("weather", ["Open map", "Find a place"], short);
  await touch("Open map");
  await p.locator(".ex-header").waitFor();
  await sweep("weather-map", ["Find a place", "Map settings", "Map layers", "Radar", "Wind"]);
  await touch("Map layers");
  await sweep("weather-layers", ["Close"], short);
  await touch("Close");
}

async function mapChecks() {
  const art = [];
  const onRequest = (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/atlas/alpine/")) art.push(path);
  };
  p.on("request", onRequest);
  await p.goto(new URL("/?place=cannon-mountain-nh", origin).href, { waitUntil: "domcontentloaded" });
  await p.locator(".forecast-home .hero .loc").waitFor();
  await p.locator(".forecast-home a.relief-open").waitFor();
  await sweep("feed", ["Open map", "Find a place"]);
  p.off("request", onRequest);
  assert.deepEqual([...new Set(art)], ["/atlas/alpine/feed/cannon-mountain-nh.webp"]);
  assert.equal(await p.locator(".forecast-home .hero canvas").count(), 0);
  await touch("Open map");
  await ready();
  await sweep("snow", header, [...poses].reverse());
  await touch("3D terrain");
  await ready();
  await p.locator(".a-stage[data-horizon=ridge][data-survey-area=resort]").waitFor({ timeout: 45000 });
  await sweep("terrain", [...alpine, "Expand terrain"]);
  const when = await p.locator(".f-cursor time").getAttribute("datetime");
  await touch("Expand terrain");
  await touch("Mountain overview");
  await sweep("expanded", [...expanded, "Restore forecast"], [...poses].reverse());
  await touch("Mountain overview");
  const trail = p.getByLabel("Select ski trail", { exact: true });
  await trail.selectOption({
    label: (await trail.locator("option").allTextContents()).find((s) => s.startsWith("Upper Cannon")),
  });
  const chosen = await trail.inputValue();
  assert(chosen && chosen.startsWith("Upper Cannon"));
  await p.getByLabel("Position on trail").waitFor();
  for (const pos of [poses[0], poses[2], poses[5]]) {
    await at(pos);
    await check("trail", [...expanded, "Fly trail", "Play trail", "Close trail"]);
    assert.equal(await trail.inputValue(), chosen);
    for (const item of ["Aerial", "Contour", "Alpine"]) await touch(item);
    await touch("Layers and sensors");
    await touch("Close");
    await touch("Explore mountain");
    await touch("Close");
  }
  await touch("Close trail");
  await touch("Restore forecast");
  await ready();
  assert.equal(await p.locator(".f-cursor time").getAttribute("datetime"), when);
  await touch("Explore mountain");
  await p.getByRole("button", { name: /Lodges & parking/ }).tap();
  await p.getByRole("button", { name: /Peabody Base Lodge Building/ }).tap();
  await p.locator(".a-site-name").getByText("Peabody Base Lodge").waitFor();
  await sweep("lodge", ["Places", "Dismiss inspection", "Zoom in", "Zoom out"], [poses[5], poses[2], poses[0]]);
  await touch("Places");
  await p
    .getByRole("button", { name: /^Lot 2/ })
    .first()
    .tap();
  await p.locator(".a-site-name").getByText("Lot 2").waitFor();
  await check("lot", ["Dismiss inspection", "Zoom in", "Zoom out"]);
  await touch("Dismiss inspection");
  await touch("Find a location");
  await sweep("picker", ["Close"], [poses[2], poses[5]]);
  await touch("Close");
  await touch("Storm Mode");
  await ready();
  await sweep("storm", header, [...poses].reverse());
  await p.goto(new URL("/?face=surf&map=1", origin).href, { waitUntil: "domcontentloaded" });
  await ready();
  await sweep("surf", header);
  await touch("3D seafloor");
  await ready();
  await sweep("seafloor", header, [poses[5], poses[2], poses[0]]);
}
try {
  if (process.argv.includes("--journeys")) await journeys();
  else if (process.argv.includes("--controls")) await controls();
  else await mapChecks();
  assert.deepEqual([...errors], []);
  console.log(count, "checks passed");
} finally {
  await browser.close();
}
