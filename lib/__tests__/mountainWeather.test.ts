import { afterEach, describe, expect, it, vi } from "vitest";
import { higherSummitsForecast, loadMountainWeather, mountainForecastAt, pointHourAt, refreshPointIn } from "../mountainWeather";

const HOUR = 3_600_000;
const t = Date.parse("2026-12-31T08:00:00Z");
const iso = (offset: number) => new Date(t + offset * HOUR).toISOString();
const point = { id: "cannon-nh", lat: 44.15669, lon: -71.69862 };
const period = (from: number, to: number) => ({
  startTime: iso(from), endTime: iso(to), temperatureUnit: "C", temperature: -10,
  windSpeed: "12 mph", shortForecast: "Snow",
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mockUS(issued = -2, hourlyIssued = -2, failDaily = false) {
  const fetcher = vi.fn(async (url: string) => {
    const properties = url.includes("/points/") ? { forecast: "daily", forecastHourly: "hourly" }
      : url === "daily" ? { updateTime: iso(issued), periods: [period(-6, 0), period(0, 6)] }
      : { updateTime: iso(hourlyIssued), elevation: { value: 714 }, periods: [
        period(3, 4), { ...period(1, 2), startTime: "invalid" }, period(0, .75),
      ] };
    return Response.json({ properties }, { status: url === "daily" && failDaily ? 503 : 200 });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

describe("Mountain point weather", () => {
  it("links the exposed Mount Washington locations to the observatory", () => {
    expect(higherSummitsForecast("mount-washington-nh")).toContain("mountwashington.org/");
    expect(higherSummitsForecast("tuckerman-ravine-nh")).toEqual(higherSummitsForecast("mount-washington-nh"));
    expect(higherSummitsForecast("mont-tremblant-qc")).toBeNull();
  });

  it("respects exact NWS end times, missing hours, unit metadata, and independent issuance", async () => {
    mockUS(-2, -1);
    const wx = await loadMountainWeather(point);
    expect(wx.hours).toHaveLength(2);
    const at = (h: number) => mountainForecastAt(wx, t + h * HOUR);
    expect(at(0).hour?.tempF).toBe(14);
    expect(at(0).periods).toHaveLength(1);
    expect(at(.75).hour).toBeNull();
    expect(at(1).hour).toBeNull();
    expect(at(2.5).upcoming).toBe(true);
    expect(pointHourAt(wx, t + 2.5 * HOUR, t)).toBeNull();
    expect(pointHourAt(wx, t + 3 * HOUR, t)?.t).toBe(t + 3 * HOUR);
    expect(pointHourAt(wx, t + 3 * HOUR, t + 20 * HOUR)).toBeNull();
    expect(at(3).upcoming).toBe(false);
    expect(at(4).hour).toBeNull();
    expect(at(6).periods).toHaveLength(0);
    const expired = mountainForecastAt({ ...wx, hourlyUpdated: t - 18 * HOUR }, t);
    expect(expired.hour).toBeNull();
    expect(expired.periods).toHaveLength(1);
    expect(mountainForecastAt({ ...wx, hourlyUpdated: t + HOUR }, t).hour).toBeNull();
  });

  it("keeps a fresh hourly result if the NWS daily endpoint is unavailable", async () => {
    mockUS(-2, -1, true);
    const wx = await loadMountainWeather({ ...point, id: "hourly-nh" });
    expect(wx.elevM).toBe(714);
    expect(mountainForecastAt(wx, t).hour?.wind).toBe("12 mph");
    expect(wx.periods).toEqual([]);
  });

  it("identifies the next slot in a Canadian city forecast without claiming it is current", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ features: [{
      geometry: { coordinates: [-74.6, 46.12] },
      properties: {
        name: { en: "Mont-Tremblant" }, lastUpdated: iso(0),
        forecastGroup: { timestamp: { en: iso(-11) }, forecasts: [] },
        hourlyForecastGroup: { timestamp: { en: iso(12) }, hourlyForecasts: [
          { timestamp: "invalid" },
          { timestamp: iso(1), temperature: { value: { en: -5 } },
            wind: { speed: { value: { en: 25 } }, direction: { value: { en: "W" } } } },
        ] },
      },
    }] }));
    const wx = await loadMountainWeather({ id: "tremblant-qc", lat: 46.24885, lon: -74.56006 });
    expect(wx.hours).toHaveLength(1);
    const result = mountainForecastAt(wx, t + HOUR / 2);
    expect(result.upcoming).toBe(true);
    expect(result.hour).toMatchObject({ t: t + HOUR, tempF: 23, wind: "16 mph", windDir: "W" });
    expect(mountainForecastAt(wx, t + 2 * HOUR).hour).toBeNull();
  });

  it("shares identical lookups but revalidates after 20 minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(t);
    const mountain = { ...point, id: "recheck-nh" };
    const calls = mockUS();
    const first = loadMountainWeather(mountain);
    expect(loadMountainWeather(mountain)).toBe(first);
    await first;
    expect(calls).toHaveBeenCalledTimes(3);
    vi.setSystemTime(t + 15 * 60_000);
    expect(refreshPointIn(mountain.id)).toBe(5 * 60_000);
    vi.setSystemTime(t + 20 * 60_000);
    await loadMountainWeather(mountain);
    expect(calls).toHaveBeenCalledTimes(6);
  });
});
