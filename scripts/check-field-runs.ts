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
import { byDay, forecastFor, type ForecastData } from "../lib/forecast";
import { coast } from "../components/feed/model";
import { clock, daysAndBars } from "../components/field/series";
import { surfDay } from "../lib/surfOutlook";
import { validGrid, fresh, acceptEcmwf, type Ww3Index, type Ww3Spots } from "../lib/forecastInputs";
import {
  loadEcmwfSpots,
  loadTidesIndex,
  loadTideStation,
  loadHrrrIndex,
  loadHrrrSpots,
  loadCalibration,
} from "../lib/cache";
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
  const run = waves ? null : root + "/runs/" + (await read(root + "/manifest.json")).revision;
  const waveRoot = waves ?? run + "/ww3";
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
  const index: Ww3Index = await read(waveRoot + "/index.json"),
    spots: Ww3Spots = await read(waveRoot + "/spots.json");
  assert(
    typeof index.model === "string" && typeof index.grid === "string" && Array.isArray(spots.spots),
    "Missing wave metadata",
  );
  assert(validGrid(index) && currentWaves(index, now) && spots.cycle === index.cycle, "Wave run dates");
  const bathy = await read(join("data", "bathymetry.json"));
  const data: ForecastData = { ww3: { index, spots }, hrrr: null, tides: {}, cal: null, bathy, checkedAt: now };
  if (run) {
    const [es, hi, hs, cal, stations] = await Promise.all([
      loadEcmwfSpots(run),
      loadHrrrIndex(run),
      loadHrrrSpots(run),
      loadCalibration(root),
      loadTidesIndex(root),
    ]);
    data.ecmwf = acceptEcmwf(es, index.cycle);
    if (validGrid(hi) && fresh(hi.cycle, 8, now) && hs?.cycle === hi.cycle && Array.isArray(hs.spots))
      data.hrrr = { index: hi, spots: hs };
    if (cal?.cycle === index.cycle && fresh(cal.generated_at, 12, now)) data.cal = cal;
    await Promise.all(
      (stations?.stations ?? []).map(async (st) => {
        const entry = await loadTideStation(st.id, root);
        if (entry && Array.isArray(entry.hilo) && Array.isArray(entry.series)) data.tides[st.id] = entry;
      }),
    );
    console.log(
      "Auxiliary inputs",
      data.ecmwf?.cycle ?? "no ECMWF",
      data.hrrr?.index.cycle ?? "no HRRR",
      Object.keys(data.tides).length,
      "tides",
    );
  }
  const stops = fieldStops(clockStart(now));
  const zone = "America/New_York", local = clock(zone);
  let featured = 0;
  let checked = 0,
    blended = 0,
    wind = 0,
    tides = 0,
    calibrated = 0,
    energy = 0;
  for (const spot of SPOTS) {
    const points = forecastFor(spot, data);
    const place = coast.find(p => p.id === spot.id)!;
    const { days } = daysAndBars(place, stops[0], 0, local, "ft", null, [], points, zone);
    const groups = byDay(points, spot.location, stops[0]);
    for (const d of days) {
      // The final date can extend beyond the map. Compare equal windows only.
      if (d.end > stops.at(-1)!) continue;
      const group = groups.find(g => g.points.some(p => Date.parse(p.valid_time) === d.jump));
      assert(group, spot.id + " " + d.name);
      const report = surfDay(spot, group, stops[0]);
      assert.equal(Date.parse(report.pick.valid_time), d.jump);
      assert.equal(report.pick.result.face_ft, d.value);
      assert.deepEqual(swellEnergy(spot, forecastFor(spot, data, d.jump)[0]), report.energy);
      featured++;
    }
    for (const t of stops) {
      const v = points.find((q) => Date.parse(q.valid_time) === t);
      assert(
        v && v.result.available !== false && Number.isFinite(v.result.face_ft),
        spot.id + " " + new Date(t).toISOString(),
      );
      // Compare the fast nearby-pin query to the full report at every stop.
      assert.deepEqual(forecastFor(spot, data, t)[0], v, spot.id + " at " + v.valid_time);
      if (v.cond.blend) blended++;
      if (v.cond.tide) tides++;
      if (v.cond.wind) wind++;
      if (v.cond.calibration) calibrated++;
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
    { blended, wind, tides, calibrated, featured },
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
