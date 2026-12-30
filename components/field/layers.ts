import type { FieldView, Span } from "@/lib/fieldClock";
import type { Unit } from "@/lib/units";

export const FT = 1 / 0.3048;
export const KT = 3600 / 1852;
export const rad = Math.PI / 180;
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(x, b));
export const mix = (a: number, b: number, f: number) => a + (b - a) * f;
export const warp = (lat: number) => -Math.asinh(Math.tan(lat * rad)) / rad;
export const latOf = (y: number) => Math.atan(Math.sinh(-y * rad)) / rad;
export const names = ["Summit", "Mid", "Base"];
export const modes = { day: "Day", week: "7 days", rolling: "24 hr", elapsed: "To time" };
export const spans: Span[] = ["day", "week", "rolling", "elapsed"];

// Quantities match the decoded rasters, independent of the viewer's units.
// A field has exactly one scale. The same stops feed the key and the shader.
const levelColors = ["344382", "507bbe", "60b6e6", "ace8ed", "efd39e", "d89370"];
const levelStops = [0, 300, 600, 900, 1200, 1500];
const data = (id: number, name: string, units: string, stops: number[], colors: string[], labels?: string[]) => ({
  id,
  name,
  units,
  stops,
  colors,
  labels,
});
export const layers = {
  snow: data(
    0,
    "Snowfall",
    "in",
    [0, 1, 3, 6, 12, 24],
    ["35466f", "416bc4", "2ba6cc", "98e4eb", "c0b7fa", "f4d5ff"],
    ["Trace", "1–3", "3–6", "6–12", "12–24", "24+"],
  ),
  rate: data(
    1,
    "Snow rate",
    "in/h",
    [0, 0.05, 0.1, 0.2, 0.5, 1],
    ["415777", "457cc6", "35b8d8", "b2eef3", "c2b0ff", "f8dafd"],
    ["<.05", ".05", ".1", ".2", ".5", "1+"],
  ),
  type: data(
    2,
    "Precipitation",
    "",
    [0, 1, 2, 3],
    ["8bd8ff", "b9a8fd", "ff86a7", "60bda6"],
    ["Snow", "Sleet / mix", "Frz. rain", "Rain"],
  ),
  ice: data(3, "Freezing level", "m", levelStops, levelColors),
  line: data(4, "Rain / snow line", "m", levelStops, levelColors),
  wind: data(
    5,
    "10 m wind",
    "kt",
    [0, 5, 10, 20, 30, 40],
    ["334365", "4b79b6", "48abbb", "b2dfd8", "efd79c", "ef966c"],
  ),
  aspect: data(6, "Aspect", "", [0, 1, 2, 3], ["a9eaff", "7f9cf9", "dabe96", "a38cbd"], ["N", "E", "S", "W"]),
  grade: data(7, "Slope", "°", [0, 10, 20, 30, 40, 50], ["374c69", "6599a1", "b8ddbd", "f6d58b", "d68872", "ae7392"]),
  depth: data(
    8,
    "Bathymetry",
    "m",
    [0, 5, 10, 20, 40, 80],
    ["90dcca", "48b0bd", "297a9e", "245581", "253766", "162443"],
  ),
  sea: data(
    9,
    "Offshore waves",
    "m",
    [0, 0.6, 1.2, 1.8, 3, 4.5],
    ["193664", "266994", "30b1be", "a4e1c7", "f8c571", "f08053"],
  ),
  period: data(
    10,
    "Peak period",
    "s",
    [0, 5, 8, 11, 14, 17],
    ["1e3157", "4468a6", "219dbb", "83dccc", "d8cdff", "f7dbac"],
  ),
  pressure: data(
    11,
    "Sea-level pressure",
    "hPa",
    [950, 980, 990, 1000, 1010, 1020],
    ["a88edf", "6268a2", "4367a0", "2a7287", "315361", "223742"],
  ),
};
export type Layer = keyof typeof layers;
export function legend(layer: Layer, unit: Unit) {
  const l = layers[layer];
  const factor = l.units === "m" && unit === "ft" ? FT : l.units.startsWith("in") && unit === "m" ? 2.54 : 1;
  const units = factor === FT ? "ft" : factor === 2.54 ? l.units.replace("in", "cm") : l.units;
  const digits = (n: number) => Number((n * factor).toFixed(n * factor >= 10 ? 0 : n * factor < 1 ? 2 : 1));
  const labels =
    (factor === 1 && l.labels) ||
    l.stops.map((n, i) =>
      n === 0 && layer === "snow" ? "Trace" : String(digits(n)) + (i === l.stops.length - 1 ? "+" : ""),
    );
  return { ...l, labels, units, digits };
}
export function choices(surf: boolean, view: FieldView): Layer[] {
  if (view === "terrain") return surf ? ["depth", "grade", "aspect"] : ["snow", "grade", "aspect"];
  const common: Layer[] = ["wind", "type", "ice", "pressure"];
  return surf ? ["sea", "period", "depth", ...common] : ["snow", "rate", "line", ...common];
}
export function defaultLayer(surf: boolean, view: FieldView): Layer {
  if (surf) return view === "terrain" ? "depth" : "sea";
  return view === "storm" ? "rate" : "snow";
}
export type Toggles = {
  lines: boolean;
  trails: boolean;
  lifts: boolean;
  winds: boolean;
  lows: boolean;
  spread: boolean;
  waves: boolean;
  buoys: boolean;
  places: boolean;
};
export const initial: Toggles = {
  lines: true,
  trails: true,
  lifts: true,
  winds: true,
  lows: true,
  spread: true,
  waves: true,
  buoys: true,
  places: true,
};
export type Paint = Toggles & {
  layer: Layer;
  alpha: number;
  threshold: number;
  plane: "off" | "line" | "ice";
  selectedTrail: string;
  tint?: boolean;
  lift: number;
};
export const direction = (degrees: number) =>
  ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][
    Math.round(degrees / 22.5 + 16) % 16
  ];
