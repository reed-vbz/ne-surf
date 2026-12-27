import { expect, it, vi } from "vitest";
import { forecastFor } from "../forecast";
import { coast } from "@/components/feed/model";
import { snowTotal, stormTimes } from "@/components/storm/model";

// Catch indirect dependencies too. These models should run with plain inputs
// in a worker, a packaged app or a server job with no React tree or network.
vi.mock("react", () => { throw new Error("Forecast models cannot mount UI"); });
vi.mock("../cache", () => { throw new Error("Pass forecast data to the model"); });
vi.mock("../platform", () => { throw new Error("Forecast models cannot use device services"); });

it("computes a surf forecast and a storm timeline without a web client", () => {
  const spot = coast.find(p => p.id === "rye-rocks-nh")!.spot!;
  const cycle = "2026-12-14T12:00:00.000Z";
  const start = Date.parse(cycle);
  const step = { hour: 0, valid_time: cycle, file: "steps/f000.json" };
  const series = [{ ...step, hs: 1, tp: 10, dp: 90, swell1_hs: 1, swell1_tp: 10, swell1_dp: 90 }];
  const points = forecastFor(spot, {
    ww3: {
      index: { cycle, generated_at: cycle, model: "fixture", grid: "fixture", shape: [1, 1],
        lat: [43], lon: [-71], steps: [step] },
      spots: { cycle, spots: [{ id: spot.id, name: spot.name, series }] },
    },
    bathy: { generated_at: cycle, source: "fixture", spots: {} },
    tides: {}, cal: null, hrrr: null, checkedAt: start,
  });
  expect(points).toHaveLength(1);
  expect(points[0].cond.wave_status).toBe("available");
  const timeline = stormTimes(start);
  expect(timeline[0]).toEqual(Date.parse(points[0].valid_time));
  expect(snowTotal(null, "cannon-mountain-nh", timeline[0], timeline[1])).toBeNull();
});
