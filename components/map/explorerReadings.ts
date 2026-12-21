import { compass } from "@/lib/fmt";
import { tempLabel, heightLabel } from "@/lib/display";
import { HOUR_MS, type Face } from "@/lib/faces";
import { sampleSwell, type SwellChart } from "@/lib/swellChart";
import { windAt, tempAt, type WeatherPlanes } from "@/lib/weatherGrid";
import { makeClassifier, mercY } from "@/lib/radarWords";
import type { Radar } from "@/lib/useRadar";
import type { Unit } from "@/lib/units";
import { snowPointValue, type SnowPoints } from "@/lib/snow";
import type { Amounts } from "./ExplorerProfile";
import { includesPoint, type Bounds, type Position } from "./sections";

export function mountainAmounts(points: SnowPoints | null, id: string, t: number | null): Amounts | null {
  if (!points || !points.points[id] || t == null || !Number.isFinite(t)) return null;
  const hour = (t - Date.parse(points.origin)) / HOUR_MS;
  if (hour < points.hours[0] || hour > points.hours[points.hours.length - 1]) return null;
  return [snowPointValue(points, id, 0, t), snowPointValue(points, id, 1, t), snowPointValue(points, id, 2, t)];
}

export function windReading(planes: WeatherPlanes | null, lon: number, lat: number, unit: Unit) {
  const wind = planes && windAt(planes, lon, lat);
  const temp = planes && tempAt(planes, lon, lat);
  return {
    wind: wind ? Math.round(Math.hypot(...wind) * 1.94384) + " kt" +
      (Math.hypot(...wind) < .26 ? "" : " " + compass((Math.atan2(-wind[0], -wind[1]) * 180 / Math.PI + 360) % 360)) : "—",
    temperature: temp == null ? "—" : tempLabel(temp, unit),
  };
}

export function waveReading(chart: SwellChart | null, [lon, lat]: Position, unit: Unit) {
  const cell = chart && !chart.stale && sampleSwell(chart.grid, lon, lat);
  if (!cell) return "No offshore sample";
  return heightLabel(cell[0] / .3048, unit) + " · " + Math.round(cell[1]) + " s " + compass(cell[2]);
}

export function layerBounds(face: Face, chart: SwellChart | null, radar: Radar | null, wx: WeatherPlanes | null): Bounds | null {
  if (radar) return radar.bounds;
  if (face === "snow") return [-78,35,-55,50];
  if (face === "surf" && chart) {
    const { lon0, lat0, resolution: res, shape: [h, w] } = chart.grid;
    return [lon0 - res / 2, lat0 - res / 2, lon0 + res * (w - .5), lat0 + res * (h - .5)];
  }
  if (face === "weather" && wx) {
    const { west, south, res, nlon, nlat } = wx.grid;
    return [west, south, west + res * (nlon - 1), south + res * (nlat - 1)];
  }
  return null;
}

export function coverage(bounds: Bounds | null, view: Bounds) {
  if (!bounds) return "";
  const [w, s, e, n] = view;
  if (bounds[0] > e || bounds[1] > n || bounds[2] < w || bounds[3] < s) return "Outside forecast area";
  if (!includesPoint(bounds, w, s) || !includesPoint(bounds, e, n)) return "Partial coverage";
  return "";
}

const classifiers = new WeakMap<Radar, ReturnType<typeof makeClassifier>>();
export function radarReading(radar: Radar, image: HTMLImageElement | undefined, [lon, lat]: Position) {
  if (!includesPoint(radar.bounds, lon, lat)) return "Out of range";
  if (!image?.naturalWidth) return "Awaiting scan";
  const [w,s,e,n] = radar.bounds;
  const i = Math.min(image.naturalWidth - 1, Math.floor((lon - w) / (e - w) * image.naturalWidth));
  const j = Math.min(image.naturalHeight - 1, Math.floor((mercY(n) - mercY(lat)) / (mercY(n) - mercY(s)) * image.naturalHeight));
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    const ctx = c.getContext("2d");
    if (!ctx) return "No sample";
    ctx.drawImage(image, i, j, 1, 1, 0, 0, 1, 1);
    const [r,g,b,a] = ctx.getImageData(0,0,1,1).data;
    if (!a) return "No echo";
    const classify = classifiers.get(radar) ?? makeClassifier(radar.legend.ramps);
    classifiers.set(radar, classify);
    const hit = classify(r,g,b,a);
    return hit ? radar.legend.words[hit.kind] ?? hit.kind : "No sample";
  } catch { return "No sample"; }
}

// MRMS surface and echo-top products publish independently. A newer surface
// scan is not evidence that the older echo heights still apply.
export function matchingScan(frames: ReadonlyArray<{t:number}>, validTime?: number) {
  if (validTime == null || !Number.isFinite(validTime)) return -1;
  return frames.findIndex(frame => frame.t === validTime);
}
