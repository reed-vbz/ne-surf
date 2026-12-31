// Bounded offline OSM extract. No access from the viewer or the forecast jobs.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

export function terminals() {
  const areas = [];
  for (const { id, kind } of JSON.parse(readFileSync("public/data/mountains.json")).mountains) {
    if (kind !== "ski" || id === "big-snow-american-dream-nj") continue;
    const supplement = "public/atlas/alpine/pistes/" + id + ".bin";
    const data = gunzipSync(
      readFileSync(existsSync(supplement) ? supplement : "public/atlas/field/" + id + ".bin"),
    );
    const { frame, span, lifts, at } = JSON.parse(data.subarray(4, data.readUInt32LE() + 4));
    const stops = [at[0], at[2], ...lifts.flatMap(([, uv]) => [uv.slice(0, 2), uv.slice(-2)])];
    areas.push({ id, stops, frame, span });
  }
  return areas;
}

function extent({ stops, frame, span }) {
  const [u, v, d] = frame;
  const lng = (x) => 360 * (u + x * d - 0.5);
  const lat = (y) => (Math.atan(Math.sinh((1 - 2 * (v + y * d)) * Math.PI)) * 180) / Math.PI;
  const axis = (i) => stops.map((p) => p[i] / 65535 - 0.5);
  const low = (a) => Math.max(-0.5, Math.min(...axis(a)) - 780 / span);
  const high = (a) => Math.min(0.5, Math.max(...axis(a)) + 780 / span);
  return [lat(high(1)), lng(low(0)), lat(low(1)), lng(high(0))].map((n) => n.toFixed(6)).join(",");
}

const dir = join(process.env.ALPINE_CACHE || "workers/.scratch/alpine", "sites");
const limit = 12 * 1024 * 1024;
function queryFor(areas) {
  const parts = areas.flatMap((a) => {
    const box = "(" + extent(a) + ");";
    return [
      'nwr["amenity"="parking"]',
      'wr["building"]["name"]',
      'wr["building"="lodge"]',
      'node["name"~"lodge|chalet|warming hut|day lodge|pavillon|ski school|alpine hut",i]',
    ].map((tags) => tags + box);
  });
  return "[out:json][timeout:55];(" + parts.join("") + ");out geom qt;";
}

function parse(data) {
  const result = JSON.parse(data);
  if (!result.osm3s?.timestamp_osm_base || !Array.isArray(result.elements) || result.remark) {
    throw Error(result.remark || "Incomplete OpenStreetMap response");
  }
  return result;
}

export async function sites(areas, download) {
  const found = new Map();
  const sorted = [...areas].sort((a, b) => a.frame[0] - b.frame[0] || a.id.localeCompare(b.id));
  const groups = [];
  for (let i = 0; i < sorted.length; i += 6) groups.push(sorted.slice(i, i + 6));
  if (download) mkdirSync(dir, { recursive: true });
  let requests = 0,
    total = 0;
  const pending = groups.map((group, i) => ({ group, i, tries: 0 }));
  const missing = [];
  const fileFor = (query) => join(dir, createHash("sha256").update(query).digest("hex").slice(0, 16) + ".json");
  for (const { group, i, tries } of pending) {
    const original = queryFor(group);
    // Small sites require very little time on a busy Overpass instance.
    const query =
      group.length === 1 && !existsSync(fileFor(original))
        ? original.replace("timeout:55", "timeout:16")
        : original;
    const file = fileFor(query);
    // If a large bounding box times out, subdivide just that request.
    if (!existsSync(file) && group.length > 1) {
      const split = Math.ceil(group.length / 2);
      const halves = [group.slice(0, split), group.slice(split)];
      if (
        tries > 0 ||
        !download ||
        (process.argv.includes("--split") && group.length > 3) ||
        halves.some((a) => existsSync(fileFor(queryFor(a))))
      ) {
        for (const part of halves) pending.push({ group: part, i, tries: 0 });
        continue;
      }
    }
    if (download && !existsSync(file)) {
      if (++requests > 140 || total > 160 * 1024 * 1024) throw Error("Extract budget exceeded");
      if (requests > 1) await wait(8500);
      try {
        const bytes = execFileSync(
          "curl",
          [
            "-fsS",
            "--compressed",
            "--max-time",
            "88",
            "--max-filesize",
            String(limit),
            "-A",
            "Noreaster-AlpineAtlas/1.0 (+https://ne-surf.vercel.app/about)",
            "-d",
            "data=" + encodeURIComponent(query),
            "https://overpass.private.coffee/api/interpreter",
          ],
          { maxBuffer: limit, stdio: ["ignore", "pipe", "pipe"] },
        );
        total += bytes.length;
        parse(bytes);
        writeFileSync(file, bytes, { flag: "wx" });
        console.log("Extract", i + 1, "/", groups.length, bytes.length, group.length);
      } catch (e) {
        console.error("Group", i + 1, String(e.stderr || e.message).slice(0, 160));
        if (tries < 2) {
          if (group.length === 1) await wait(30000);
          pending.push({ group, i, tries: tries + 1 });
        } else missing.push(i + 1);
        continue;
      }
    }
    if (!existsSync(file)) {
      missing.push(group.map((a) => a.id).join(" + "));
      continue;
    }
    const data = parse(readFileSync(file));
    for (const a of group) found.set(a.id, data);
  }
  if (missing.length) throw Error("Missing OSM groups " + missing.join(", "));
  return found;
}

if (process.argv.includes("--fetch-sites")) await sites(terminals(), true);
