// The Weather face's data (lib/useWeather.ts) and the wind lines drawn from it (components/map/windFlow.ts).
import { describe, expect, it } from "vitest";
import { tempAt, weatherFrameAt, windAt, type Weather, type WeatherPlanes } from "../weatherGrid";
import { weatherIndex } from "../weatherIndex";
import { windFlow, PX_PER_MS } from "@/components/map/windFlow";

const HOUR = 3_600_000;
const t0 = Date.parse("2026-10-14T21:00:00Z");
const weather = (times: number[]): Weather => ({
  frames: times.map((t) => ({ t, pic: "", data: "", src: "hrrr+gfs" })),
  bounds: [-80, 34, -53, 51], grid: { west: -80, south: 34, res: 0.1, nlat: 171, nlon: 271 }, ramp: [], attribution: "",
});

describe("weatherFrameAt", () => {
  const w = weather([t0, t0 + HOUR, t0 + 2 * HOUR, t0 + 5 * HOUR]);
  it("shows the newest frame at or before the hour", () => {
    expect(weatherFrameAt(w, t0 + 90 * 60_000)).toBe(1);
    expect(weatherFrameAt(w, t0 + 2 * HOUR)).toBe(2);
    expect(weatherFrameAt(w, t0 + 4 * HOUR)).toBe(2);              // a 3-hour gap still shows the frame before it
  });
  it("stops exactly at the boundaries of the published run", () => {
    expect(weatherFrameAt(w, t0 - 1)).toBe(-1);
    expect(weatherFrameAt(w, t0 + 5 * HOUR)).toBe(3);
    expect(weatherFrameAt(w, t0 + 5 * HOUR + 1)).toBe(-1);
    expect(weatherFrameAt(w, t0 - 2 * HOUR)).toBe(-1);
    expect(weatherFrameAt(w, t0 + 9 * HOUR)).toBe(-1);
    expect(weatherFrameAt(null, t0)).toBe(-1);
  });
});

/** a small grid: temperature rising east, a steady wind toward the east-north-east */
function planes(u: number, v: number): WeatherPlanes {
  const grid = { west: -71, south: 42, res: 0.1, nlat: 21, nlon: 31 }, n = grid.nlat * grid.nlon;
  const temp = new Int8Array(n), U = new Int8Array(n), V = new Int8Array(n);
  for (let j = 0; j < grid.nlat; j++) for (let i = 0; i < grid.nlon; i++) { const k = j * grid.nlon + i; temp[k] = 40 + i; U[k] = u * 2; V[k] = v * 2; }
  return { grid, temp, u: U, v: V };
}

describe("sampling the planes", () => {
  const p = planes(6, 2);
  it("reads temperature bilinearly in F and wind in m/s", () => {
    expect(tempAt(p, -70.95, 42.5)).toBeCloseTo(40.5, 5);
    expect(windAt(p, -70.5, 42.5)).toEqual([6, 2]);
  });
  it("reads nothing off the grid", () => {
    expect(tempAt(p, -72, 42.5)).toBeNull();
    expect(windAt(p, -70.5, 45)).toBeNull();
  });
});

describe("windFlow", () => {
  const view = { west: -70.8, south: 42.2, east: -68.4, north: 43.8 }, px = { w: 600, h: 400 };
  it("traces lines downwind, timed so a comet moves PX_PER_MS px a second per m/s", () => {
    const f = windFlow(planes(6, 2), view, 500, px);
    expect(f.trips.length).toBeGreaterThan(50);
    for (const tr of f.trips.slice(0, 20)) {
      const [a, b] = [tr.path[0], tr.path[tr.path.length - 1]];
      expect(b[0]).toBeGreaterThan(a[0]);                           // toward the east
      expect(b[1]).toBeGreaterThan(a[1]);                           // and a little north
      expect(tr.times.length).toBe(tr.path.length);
    }
    expect(f.rate).toBeCloseTo(PX_PER_MS * 500, 5);
    expect(f.loop).toBeGreaterThan(Math.max(...f.trips.map((t) => t.times[t.times.length - 1])) - 1e-6);
  });
  it("draws nothing in calm air", () => {
    expect(windFlow(planes(0, 0), view, 500, px).trips).toHaveLength(0);
  });
});

describe("regional weather publication", () => {
  const file = (hour: number) => {
    const t = new Date(t0 + hour * HOUR).toISOString();
    const stem = t.slice(0,13).replaceAll("-", "") + "Z-h1418g1418";
    return { t, data: stem + ".bin", pic: stem + ".t.png", src: "hrrr+gfs" };
  };
  const doc = { sources: { gfs: { cycle: new Date(t0 - 3 * HOUR).toISOString() } }, generated_at: file(0).t,
    grid: weather([]).grid, bounds: weather([]).bounds, frames: [file(0), file(2), file(48), file(51)] };
  it("keeps real three-hour frames but leaves a failed hourly fetch empty", () => {
    const run = weatherIndex(doc, "/cache", t0);
    expect(weatherFrameAt(run, t0 + HOUR)).toBe(-1);
    expect(weatherFrameAt(run, t0 + 2 * HOUR)).toBe(1);
    expect(weatherFrameAt(run, t0 + 50 * HOUR)).toBe(2);
  });
  it("checks named model cycles, source coverage and the binary grid's units", () => {
    const scale = { temp_f: 1, u_half_ms: 0.5, v_half_ms: 0.5 };
    const grid = { ...doc.grid, planes: ["temp_f", "u_half_ms", "v_half_ms"], scale };
    const sources = { ...doc.sources, hrrr: doc.sources.gfs };
    const full = { ...doc, sources, grid, sources_key: { hrrr: "2026101418", gfs: "2026101418" },
      frames: [file(0), { ...file(48), src: "gfs" }] };
    expect(weatherIndex(full, "", t0).frames).toHaveLength(2);
    const noFine = { ...full, sources: { ...sources, hrrr: { cycle: null } },
      sources_key: { ...full.sources_key, hrrr: null }, frames: [{ ...file(0), src: "gfs",
        data: file(0).data.replace("h1418", "hxxxx"), pic: file(0).pic.replace("h1418", "hxxxx") }] };
    expect(weatherIndex(noFine, "", t0).frames).toHaveLength(1);
    for (const change of [
      { grid: { ...grid, planes: [...grid.planes].reverse() } },
      { grid: { ...grid, scale: { ...scale, u_half_ms: 1 } } },
      { sources_key: { ...full.sources_key, gfs: "2026101412" } },
      { frames: [file(48)] },
      { frames: [{ ...file(0), data: file(0).data.replace("g1418","g1412"), pic: file(0).pic.replace("g1418","g1412") }] },
    ]) expect(() => weatherIndex({ ...full, ...change }, "", t0)).toThrow();
  });
  it("rejects future, re-stamped old, stale and inconsistent runs", () => {
    expect(() => weatherIndex(doc, "", t0 - HOUR)).toThrow();
    expect(() => weatherIndex(doc, "", t0 + 12 * HOUR)).toThrow();
    expect(() => weatherIndex({ ...doc, generated_at: file(16).t }, "", t0 + 16 * HOUR)).toThrow();
    for (const frames of [[file(1),file(0)], [file(0),file(0)], [{...file(0), data: file(1).data}]])
      expect(() => weatherIndex({...doc, frames}, "", t0)).toThrow();
    expect(() => weatherIndex({...doc, grid:{...doc.grid, nlat:0}}, "", t0)).toThrow();
  });
});
