import { expect, it } from "vitest";
import { fitGpxUpload } from "@/components/features/mountain-activity/recording";
import { maxSamples, maxRecordingBytes, type Fix } from "@/lib/crew/telemetry";

it("fits a 12-hour high-precision watch track without losing timestamps or relaxing speed checks", () => {
  const start = Date.UTC(2026, 0, 10, 12);
  const fixes = Array.from({ length: maxSamples }, (_, i): Fix => [
    start + i * 1000, 44.512348328213 + (i % 360) * 10 / 111195, -71.19277634712385 + (i % 360) * 4 / 111195,
    1112.3728938423 - (i % 360) * 1.438, i % 2 ? 4.000000011920929 : 1.050000011920929,
  ]);
  const first = structuredClone(fixes[0]);
  const size = (tracks: Fix[][]) => JSON.stringify({ action: "import",
    recording: { sport: "snowboard", share: false, humanPowered: false, tracks } }).length;
  expect(size([fixes])).toBeGreaterThan(maxRecordingBytes);
  expect(fitGpxUpload([[structuredClone(first)]])[0][0]).toEqual(first);
  const compact = fitGpxUpload([fixes]);
  expect(size(compact)).toBeLessThan(maxRecordingBytes);
  expect(compact[0]).toHaveLength(maxSamples);
  expect(compact[0][0][1]).toBeCloseTo(first[1], 7);
  expect(compact[0][0][2]).toBeCloseTo(first[2], 7);
  expect(compact[0][0][3]).toBeCloseTo(first[3]!, 2);
  expect(compact[0][0][4]).toBeGreaterThanOrEqual(first[4]!);
  expect(compact[0][1][4]).toBeGreaterThan(4);
  expect(compact[0].every(([stamp], i) => stamp === start + i * 1000)).toBe(true);
});
