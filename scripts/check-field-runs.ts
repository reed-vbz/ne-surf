/** Run with tsx scripts/check-field-runs.ts <snow root> <ww3 root>.
 * Use either two local paths or the base URL of the deployed data site. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { parseSnowIndex, parseSnowManifest, parseSnowPoints, snowPointSeries, snowRange } from "../lib/snow";
import {
  clockStart,
  fieldStops,
  fieldPeriod,
  intervalSnow,
  reportTotals,
  sourceIntervals,
  type Level,
} from "../lib/fieldClock";
import { forecastDays } from "../components/mountains/mountainData";
import { parseMountains } from "../lib/mountains";
import { SPOTS } from "../lib/spots";
import { forecastFor, type ForecastData } from "../lib/forecast";
import { validGrid } from "../lib/forecastInputs";
import { currentWaves } from "../lib/surfValidity";
import { snowExpired } from "../lib/useSnowExpiry";
import { swellEnergy } from "../lib/swellEnergy";
import { HOUR_MS } from "../lib/faces";

async function read(path: string) {
  if (!path.startsWith("https://")) return JSON.parse(await readFile(path, "utf8"));
  const res = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(30000) });
  assert(res.ok, path + " " + res.status);
  return await res.json();
}

async function main() {
  const [root, waves] = process.argv.slice(2);
  const now = Date.now();
  const snow = waves ? root : root + "/snow";
  const waveRoot = waves ?? root + "/runs/" + (await read(root + "/manifest.json")).revision + "/ww3";
  const m = parseSnowManifest(await read(snow + "/manifest.json"));
  const idx = parseSnowIndex(await read(snow + "/" + m.index), m);
  const p = parseSnowPoints(await read(snow + "/runs/" + m.revision + "/" + idx.points), idx);
  const catalogue = parseMountains(await read("public/data/mountains.json"));
  const anchor = clockStart(now, p.origin);
  assert(!snowExpired(m.nbm_cycle, now), "Expired snow run");
  let periods = 0,
    ranges = 0;
  for (const site of catalogue) {
    const { id, tz } = site;
    const series = snowPointSeries(p, id);
    assert(series?.flag, "Missing point " + id);
    const days = forecastDays(series, tz);
    const week = fieldPeriod("week", anchor, anchor, tz, p);
    for (const level of [0, 1, 2] as Level[]) {
      const rate = sourceIntervals(idx, p, id, level);
      for (const window of ["24h", "72h"] as const) {
        const range = snowRange(series, window, level);
        if (range) {
          assert(range[0] <= range[1] && range[1] <= range[2]);
          ranges++;
        }
      }
      assert(week && intervalSnow(p, id, level, week) != null, id + " week");
      assert(
        Math.abs(reportTotals(series, week)![level] - intervalSnow(p, id, level, week)!) < 1e-5,
        id + " weekly report",
      );
      for (const d of days) {
        const day = fieldPeriod("day", d.start, anchor, tz, p)!;
        const amount = intervalSnow(p, id, level, day);
        assert(amount != null && Math.abs(amount - d.newIn[level]) < 1e-5, id + " " + d.date + " " + level);
        assert(Math.abs(reportTotals(series, day)![level] - amount) < 1e-5, id + " report " + d.date);
        assert(day.start === d.start && day.end === d.end);
        periods++;
      }
      assert(rate.length && rate.every((r) => r.rate >= 0 && Number.isFinite(r.rate)), id);
      assert(
        Math.abs(
          rate.reduce((a, r) => a + ((r.end - r.start) * r.rate) / HOUR_MS, 0) -
            intervalSnow(p, id, level, { start: rate[0].start, end: rate.at(-1)!.end, partial: false })!,
        ) < 1e-5,
        id + " rate integral",
      );
    }
  }
  console.log(
    "Snow",
    idx.run,
    idx.inputs.nbm,
    idx.steps.length,
    "steps",
    catalogue.length,
    "locations",
    periods,
    "local day/elevation totals",
    ranges,
    "ranges",
  );
  const index = await read(waveRoot + "/index.json"),
    spots = await read(waveRoot + "/spots.json");
  assert(validGrid(index) && currentWaves(index, now) && spots.cycle === index.cycle, "Wave run dates");
  const bathy = await read(join("data", "bathymetry.json"));
  const data = { ww3: { index, spots }, hrrr: null, tides: {}, cal: null, bathy } as ForecastData;
  const stops = fieldStops(clockStart(now));
  let checked = 0,
    energy = 0;
  for (const spot of SPOTS) {
    const points = forecastFor(spot, data);
    for (const t of stops) {
      const v = points.find((q) => Date.parse(q.valid_time) === t);
      assert(
        v && v.result.available !== false && Number.isFinite(v.result.face_ft),
        spot.id + " " + new Date(t).toISOString(),
      );
      if (swellEnergy(spot, v)) energy++;
      checked++;
    }
  }
  console.log(
    "Surf",
    index.cycle,
    index.steps.length,
    "native steps",
    SPOTS.length,
    "breaks",
    checked,
    "points",
    energy,
    "energy estimates",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
