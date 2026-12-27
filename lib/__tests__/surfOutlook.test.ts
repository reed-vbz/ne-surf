import { describe, expect, it } from "vitest";
import { coast, feedDays } from "@/components/feed/model";
import { clock, daysAndBars } from "@/components/field/series";
import { HOUR_MS } from "@/lib/faces";
import { byDay, dayKeyOf, type ForecastPoint } from "@/lib/forecast";
import { scoreSpot, type Conditions } from "@/lib/quality";
import { spotById } from "@/lib/spots";
import { availableHour, bestSurfDay, chartColumns, faceSpan, surfDay } from "@/lib/surfOutlook";
import { swellEnergy, swellHours } from "@/lib/swellEnergy";

const spot = spotById("the-wall-nh")!;
const start = Date.parse("2026-12-26T05:00Z"); // midnight on the New Hampshire coast

function reading(hour: number, feet: number, score = 40): ForecastPoint {
  const cond: Conditions = { trains: [{ kind: "swell", hs: feet / 3, tp: 10, dp: 120 }],
    wave_status: "available", wind: null, tide: null };
  return { cond, hour, valid_time: new Date(start + hour * HOUR_MS).toISOString(),
    result: { ...scoreSpot(spot, cond), face_ft: feet, score } };
}
const model = (points: ForecastPoint[], from = start) =>
  byDay(points, spot.location, from).map(d => surfDay(spot, d, from));

describe("daily surf outlook", () => {
  it("uses daylight face heights and the featured hour's energy, not the overnight maximum", () => {
    const readings = [reading(1, 8, 99), reading(8, 2), reading(12, 4, 65), reading(15, 2.5), reading(22, 10, 90)];
    const [d] = model(readings);
    expect(d.periods.map(p => p?.hour)).toEqual([8, 12, 15]);
    expect(d.low).toBe(2);
    expect(d.high).toBe(4);
    expect(d.pick).toBe(readings[2]);
    expect(d.energy?.kj).toBe(swellEnergy(spot, readings[2])?.kj);
    expect(d.energy?.kj).toBeLessThan(swellEnergy(spot, readings[4])!.kj);
    expect(faceSpan(d.low, d.high, "ft")).toBe("2–4");
    expect(faceSpan(d.low, d.high, "m")).toBe("0.6–1.2");
  });

  it("keeps the day shortcut at the featured hour and the overnight peak on its own clock", () => {
    const rows = [reading(1, 8, 99), reading(8, 2), reading(12, 4, 65), reading(15, 2.5), reading(22, 10, 90)];
    const zone = "America/New_York", local = clock(zone);
    const place = coast.find(p => p.id === spot.id)!;
    const timeline = () => daysAndBars(place, start, 0, local, "ft", null, [], rows, zone);
    const { days, peak } = timeline();
    expect(days[0].jump).toBe(Date.parse(model(rows)[0].pick.valid_time));
    expect(local.time(days[0].jump)).toBe("12:00");
    expect(days[0].detail).toBe("4");
    expect(peak?.start).toBe(start + 22 * HOUR_MS);
    expect(peak?.value).toBe(10);
    for (const point of rows.slice(1, 4)) point.result.available = false;
    expect(timeline().days[0].value).toBeNull();
    expect(timeline().days[0].detail).toBe("—");
    expect(timeline().bars).toHaveLength(2);
    const night = daysAndBars(place, start + 20 * HOUR_MS, 0, local, "ft", null, [], rows, zone);
    expect(local.time(night.days[0].jump)).toBe("22:00");
    expect(night.days[0].value).toBe(10);
  });

  it("keeps missing, flat, variable and same-height forecasts distinct", () => {
    expect(faceSpan(Infinity, -Infinity, "ft")).toBe("—");
    expect(faceSpan(0, .49, "ft")).toBe("Flat");
    expect(faceSpan(.15, 2.6, "ft")).toBe("0–2.5");
    expect(faceSpan(3.8, 4.1, "ft")).toBe("4");
    const missing = reading(10, 9, 87);
    missing.result.available = false;
    const [d] = model([missing, reading(14, 1)]);
    expect(d.low).toBe(1);
    expect(d.high).toBe(1);
    expect(d.pick.hour).toBe(14);
    const [unknown] = model([missing]);
    expect(unknown.energy).toBeNull();
    expect(bestSurfDay([unknown], start)).toBeUndefined();
    expect(bestSurfDay(model([reading(13, .3)]), start)).toBeUndefined();
  });

  it("does not reuse elapsed hours, or promote night-only readings to best of week", () => {
    const rows = [reading(8, 8, 90), reading(12, 2), reading(15, 3), reading(21, 6, 80), reading(36, 3.5, 50)];
    const [today] = model(rows, start + 11 * HOUR_MS);
    expect(today.periods.map(p => p?.hour)).toEqual([undefined, 12, 15]);
    expect(today.high).toBe(3);
    const evening = start + 18 * HOUR_MS;
    const days = model(rows, evening);
    expect(days[0].night).toBe(true);
    expect(days[0].pick.hour).toBe(21);
    expect(bestSurfDay(days, evening)?.pick.hour).toBe(36);
  });

  it("retains a seven-day surf rail across both DST changes without expanding snow or weather", () => {
    for (const t of ["2026-03-08T04:00Z", "2026-11-01T03:00Z"]) {
      const now = Date.parse(t);
      const week = feedDays(now, undefined, undefined, true);
      expect(week).toHaveLength(7);
      expect(week[1]).toHaveLength(t.includes("03-") ? 23 : 25);
      expect(new Set(week.map(d => dayKeyOf(d[0]))).size).toBe(7);
      expect(feedDays(now)).toEqual(week.slice(0,4));
    }
  });
});

describe("linked hourly plots", () => {
  it("keeps time samples on real hours even on short, long and partial days", () => {
    for (const length of [0,1,3,5,6,12,23,24,25]) {
      const ticks = chartColumns(length);
      expect(new Set(ticks).size).toBe(Math.min(6,length));
      expect(ticks.every(i => i >= 0 && i < length)).toBe(true);
    }
    expect(chartColumns(24)).toEqual([2,6,10,14,18,22]);
  });
  it("allows the cursor to skip a sparse interval in either direction and stay on the last reading at the ends", () => {
    const hours = swellHours(spot, [reading(1, 2), reading(4, 4)], start, start + 5 * HOUR_MS);
    expect(availableHour(hours, 1, 2)).toBe(4);
    expect(availableHour(hours, 4, 3)).toBe(1);
    expect(availableHour(hours, 4, 5)).toBe(4);
    expect(availableHour(hours, 1, 0)).toBe(1);
  });
});
