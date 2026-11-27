/** CC BY 4.0 (Open-Meteo): wherever the ECMWF blend reaches a height, the page links Open-Meteo and the licence and says what changed. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import bathyJson from "@/data/bathymetry.json";
import SpotPanel, { EcmwfCredit } from "@/components/spots/SpotPanel";
import SpotView from "@/components/spots/SpotView";
import type { EcmwfSpots, Ww3SpotRecord } from "../cache";
import { conditionsFor } from "../conditions";
import { forecastFor, usesEcmwf, type ForecastData } from "../forecast";
import { scoreSpot } from "../quality/score";
import type { Spot } from "../quality/types";
import { SPOTS } from "../spots";

const state = vi.hoisted(() => ({ data: null as unknown }));
vi.mock("@/lib/useForecastData", () => ({ useForecastData: () => state.data }));

const H = 3_600_000, cycle = "2026-09-22T00:00:00Z", at = (h: number) => new Date(Date.parse(cycle) + h * H).toISOString().replace(".000Z", "Z");
// a spot shown only on its own page (the main map covers NH / southern Maine)
const spot = SPOTS.find((s) => s.id === "nauset-beach-ma") as Spot;
const hours = Array.from({ length: 49 }, (_, h) => h);
const rec = (h: number): Ww3SpotRecord => ({ hour: h, valid_time: at(h), hs: 1.4, tp: 11, dp: 90, swell1_hs: 1.2, swell1_tp: 11, swell1_dp: 90, wind_speed: 4, wind_dir: 270 });
const ecmwf = (from: number, to: number, c = cycle): EcmwfSpots => ({ model: "ECMWF WAM 9 km", cycle: c, generated_at: c,
  spots: [{ id: spot.id, series: hours.filter((h) => h >= from && h <= to).map((h) => ({ hour: h, valid_time: at(h), hs: 1, tp: 10, dp: 95 })) }] });
const data = (ec: EcmwfSpots | null) => ({
  ww3: { index: { cycle, steps: hours.map((h) => ({ hour: h, valid_time: at(h), file: "" })) }, spots: { cycle, spots: [{ id: spot.id, name: spot.name, series: hours.map(rec) }] } },
  hrrr: null, tides: {}, cal: null, bathy: bathyJson, ecmwf: ec, ndbc: null, error: null, loading: false, checkedAt: Date.now(),
}) as unknown as ForecastData;

const LINKS = ['href="https://open-meteo.com/"', ">Weather data by Open-Meteo.com</a>", 'href="https://creativecommons.org/licenses/by/4.0/"', ">CC BY 4.0</a>", "ECMWF WAM, blended 50/50 with NOAA GFS-Wave"];
const credits = (html: string) => html.split('data-credit="open-meteo"').length - 1;
const hasCredit = (html: string) => LINKS.every((s) => html.includes(s));
const view = (ec: EcmwfSpots | null) => { state.data = data(ec); return renderToStaticMarkup(createElement(SpotView, { id: spot.id })); };

describe("ECMWF credit (CC BY 4.0)", () => {
  it("names Open-Meteo with a link, links the licence and says the data were blended", () => {
    const html = renderToStaticMarkup(createElement(EcmwfCredit));
    expect(hasCredit(html)).toBe(true);
    expect(credits(html)).toBe(1);
  });
  it("usesEcmwf is true when any hour carries the blend", () => {
    expect(usesEcmwf(forecastFor(spot, data(ecmwf(0, 48))))).toBe(true);
    expect(usesEcmwf(forecastFor(spot, data(ecmwf(30, 31))))).toBe(true);
    expect(usesEcmwf(forecastFor(spot, data(null)))).toBe(false);
    expect(usesEcmwf(forecastFor(spot, data(ecmwf(0, 48, at(-18)))))).toBe(false);   // rejected run: GFS-Wave only
    expect(usesEcmwf([])).toBe(false);
  });
  it("SpotPanel credits the data next to a blended height and says nothing about ECMWF without one", () => {
    const panel = (ec?: Parameters<typeof conditionsFor>[7]) => {
      const cond = conditionsFor(spot, at(6), hours.map(rec), undefined, null, null, null, ec);
      return renderToStaticMarkup(createElement(SpotPanel, { spot, result: scoreSpot(spot, cond), cond, buoys: [], bathy: null, onClose: () => {}, hideClose: true }));
    };
    const blended = panel({ ecmwf: ecmwf(0, 48).spots[0].series });
    expect(blended).toContain("ECMWF 3.3 ft averaged");
    expect(hasCredit(blended)).toBe(true);
    for (const html of [panel(), panel({ ecmwf: [] })]) { expect(credits(html)).toBe(0); expect(html).not.toContain("ECMWF"); }
  });
  it("the spot page shows the credit by its heights whenever any hour is blended", () => {
    const all = view(ecmwf(0, 48));
    expect(hasCredit(all)).toBe(true);
    expect(credits(all)).toBe(2);   // page header (week, chart, tables) and the panel for the selected, blended hour
    const later = view(ecmwf(30, 40));   // the selected first hour is GFS-Wave alone, later hours are blended
    expect(hasCredit(later)).toBe(true);
    expect(credits(later)).toBe(1);
  });
  it("the spot page shows no ECMWF credit when nothing is blended", () => {
    for (const ec of [null, ecmwf(0, 48, at(-18)), ecmwf(0, 48, at(13))]) {
      const html = view(ec);
      expect(html).toContain("Best of the week");   // the page did render its forecast
      expect(credits(html)).toBe(0);
    }
  });
});
