#!/usr/bin/env node
/**
 * Re-verify every webcam in data/webcams.json and write the list the map reads, public/data/webcams.json.
 *
 *   node scripts/check-webcams.mjs            check all, write public/data/webcams.json
 *   node scripts/check-webcams.mjs --dry      check all, print, write nothing
 *   node scripts/check-webcams.mjs --mountains   the mountain cameras: data/mountain-cams.json -> public/data/mountain-cams.json
 *                                                (same checks; no shore placement: the markers sit where the census put them)
 *
 * Per camera:
 *   page    must answer < 400 (else status "offline")
 *   youtube oEmbed must answer 200 (embedding allowed; 401/403 = the owner turned embedding off -> kind "link").
 *           With a channel id, the channel's /live page gives the CURRENT live video id (ids change when a stream restarts).
 *   iframe  the player must allow framing: no X-Frame-Options DENY/SAMEORIGIN and no restrictive CSP frame-ancestors
 *           (else kind "link").
 *   image   must be an image; also tried with the cache-busting parameter the viewer adds (bust:false when that breaks it).
 * Marker placement (shore point + view bearing) comes from data/webcam-shore.json (workers/nesurf/webcam_shore.py).
 * Only cameras that can play inside the app are published; link-only ones stay in data/webcams.json in case their owner allows
 * embedding later. data/webcams.json is never modified; the result is written only to public/.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MOUNTAINS = process.argv.includes("--mountains");
const SRC = join(ROOT, MOUNTAINS ? "data/mountain-cams.json" : "data/webcams.json"), OUT = join(ROOT, MOUNTAINS ? "public/data/mountain-cams.json" : "public/data/webcams.json"), SHORE = join(ROOT, "data/webcam-shore.json");
const DRY = process.argv.includes("--dry");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36 ne-surf-webcam-check";

async function get(url, { method = "GET", ms = 20000, text = false } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { method, redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" } });
    // only pages are read; for players and images the headers decide (a motion-JPEG camera never ends its body)
    const body = text ? await r.text() : (await r.body?.cancel().catch(() => {}), "");
    return { status: r.status, headers: r.headers, body, url: r.url };
  } catch (e) { return { status: 0, headers: new Headers(), body: "", url, error: String(e?.name ?? e) }; }
  finally { clearTimeout(t); }
}

/** true when the response forbids being shown in someone else's page */
function blocksFraming(h) {
  const xfo = (h.get("x-frame-options") ?? "").toLowerCase();
  if (xfo.includes("deny") || xfo.includes("sameorigin")) return true;
  const fa = /frame-ancestors([^;]*)/i.exec(h.get("content-security-policy") ?? "");
  if (!fa) return false;
  const sources = fa[1].trim().split(/\s+/);
  return !sources.some((s) => s === "*" || s === "https:" || s === "https://*");   // anything else names specific sites
}

const isLive = async (id) => /"isLiveNow":true/.test((await get(`https://www.youtube.com/watch?v=${id}`, { text: true })).body);

/** Stored video first. Only when it is not live, the channel's /live page may supply the current id, and never an id another
 *  camera already uses: channels that run several streams at once (Boston and Maine Live has six) answer /live with just one. */
async function checkYouTube(c, claimed) {
  const note = [];
  let id = c.embed, live = !!id && (await isLive(id));
  if (!live && c.youtubeChannelId) {
    const page = await get(`https://www.youtube.com/channel/${c.youtubeChannelId}/live`, { text: true });
    const canon = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(page.body);
    if (canon && canon[1] !== id && !claimed.has(canon[1]) && /"isLiveNow":true/.test(page.body)) { note.push(`restarted: ${id} -> ${canon[1]}`); id = canon[1]; live = true; }
  }
  if (!id) return { ...c, status: "offline", note: "no video id" };
  const oe = await get(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`);
  if (oe.status === 401 || oe.status === 403) return { ...c, kind: "link", embed: null, status: "unknown", note: [...note, "embedding disabled by owner"].join("; ") };
  if (oe.status !== 200) return { ...c, embed: id, status: "offline", note: [...note, `oEmbed ${oe.status}`].join("; ") };
  return { ...c, embed: id, status: live ? "live" : "offline", note: [...note, live ? "live" : "not live now"].join("; ") };
}

async function check(c, claimed) {
  const page = await get(c.page);
  if (page.status === 0 || page.status >= 400) return { ...c, status: "offline", note: `page ${page.status || page.error}` };
  if (c.kind === "youtube") return checkYouTube(c, claimed);
  if (c.kind === "iframe") {
    const p = await get(c.embed);
    if (p.status === 0 || p.status >= 400) return { ...c, status: "offline", note: `player ${p.status || p.error}` };
    if (blocksFraming(p.headers)) return { ...c, kind: "link", embed: null, status: "unknown", note: "player refuses framing" };
    return { ...c, status: "live", note: "player ok" };
  }
  if (c.kind === "image") {
    const im = await get(c.embed);
    const type = im.headers.get("content-type") ?? "";
    const mjpeg = type.startsWith("multipart/x-mixed-replace");   // a live motion-JPEG stream: <img> plays it as video
    if (im.status !== 200 || !(type.startsWith("image/") || mjpeg)) return { ...c, status: "offline", note: `image ${im.status || im.error} ${type}` };
    if (mjpeg) return { ...c, bust: false, status: "live", note: "motion-JPEG stream" };
    const u = new URL(c.embed); u.searchParams.set("nesurf", "1");
    const b = await get(u.toString());
    const bust = b.status === 200 && (b.headers.get("content-type") ?? "").startsWith("image/");
    return { ...c, bust, status: "live", note: `image ok (${im.headers.get("last-modified") ?? "no last-modified"})` };
  }
  return { ...c, status: "unknown", note: "link" };
}

const src = JSON.parse(readFileSync(SRC, "utf8"));
const out = new Array(src.cams.length);
const claimed = new Set(src.cams.filter((c) => c.kind === "youtube" && c.embed).map((c) => c.embed));   // every stored video id
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < src.cams.length) { const i = next++; out[i] = { ...(await check(src.cams[i], claimed)), checkedAt: new Date().toISOString() }; }
}));
const tally = {};
for (const c of out) { const k = `${c.kind}/${c.status}`; tally[k] = (tally[k] ?? 0) + 1; if (c.note && c.note !== "link") console.log(`${c.id.padEnd(40)} ${c.kind.padEnd(8)} ${c.status.padEnd(8)} ${c.note}`); }
console.log(tally);
if (!DRY) {
  // marker placement from workers/nesurf/webcam_shore.py: the waterline of the beach each camera films, and its view bearing
  let shore = {};
  if (!MOUNTAINS) try { shore = JSON.parse(readFileSync(SHORE, "utf8")); } catch { console.log("no data/webcam-shore.json: markers stay at the census coordinates"); }
  // only cameras that play inside the app are published (Reed, 2026-09-29): a camera whose owner allows no embedding, or turns it
  // off later, drops out here and comes back by itself if the owner allows it again
  // mountain cameras the census could not confirm look at the mountain (night frames, "unsure") stay out until someone looks
  const playable = out.filter((c) => c.kind !== "link" && !(MOUNTAINS && c.confidence === "unsure"));
  for (const c of out) if (c.kind === "link") console.log(`not published (plays only on the owner's site): ${c.id}`);
  for (const c of out) if (MOUNTAINS && c.kind !== "link" && c.confidence === "unsure") console.log(`not published (census unsure it shows the mountain): ${c.id}`);
  const cams = playable.map((c) => {
    const o = { ...c }; delete o.note; delete o.evidence; delete o.confidence;
    const p = shore[c.id]; if (p) { o.shore = [p.lon, p.lat]; o.faces = p.faces; }
    if (MOUNTAINS && typeof c.facesDeg === "number") o.faces = c.facesDeg;
    return o;
  });
  writeFileSync(OUT, JSON.stringify({ generated_at: new Date().toISOString(), source: MOUNTAINS ? "data/mountain-cams.json" : "data/webcams.json", cams }, null, 1) + "\n");
  console.log(`wrote ${OUT} (${cams.length} cameras)`);
}
