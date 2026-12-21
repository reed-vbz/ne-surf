import type { Unit } from "./units";
import { M_TO_FT, usNumber } from "./fmt";

/** Half a foot, or a tenth of a metre: the rounding every surf height on the site prints at. */
export function roundHeight(feet: number, unit: Unit = "ft"): number {
  return unit === "m" ? Math.round((feet / M_TO_FT) * 10) / 10 : Math.round(feet * 2) / 2;
}
/** An estimate rounded to half a foot (a tenth of a metre); do not invent set-height or confidence intervals. */
export function faceLabel(feet: number | null | undefined, unit: Unit = "ft"): string {
  if (feet == null || !Number.isFinite(feet) || feet < 0) return "Unavailable";
  if (feet < 0.5) return "Flat";
  return `~${usNumber.format(roundHeight(feet, unit))} ${unit}`;
}
/** A height with one decimal in the viewer's unit, no tilde: swell heights, tide heights ("4.8 ft", "1.5 m"). */
export function heightLabel(feet: number | null | undefined, unit: Unit = "ft", digits = 1): string {
  if (feet == null || !Number.isFinite(feet)) return "–";
  const v = unit === "m" ? feet / M_TO_FT : feet;
  return `${(+v.toFixed(digits) || 0).toFixed(digits)} ${unit}`;   // || 0: a tide a hair under zero reads "0.0", never "-0.0"
}
/** Just the number, for a big figure: 2.5 (ft) or 0.8 (m). */
export const heightNumber = (feet: number, unit: Unit = "ft") => String(roundHeight(feet, unit));
/** Water temperature from °F in the unit that goes with the height unit (feet → °F, metres → °C). */
export function tempLabel(f: number, unit: Unit = "ft"): string {
  return unit === "m" ? `${Math.round(((f - 32) * 5) / 9)}°C` : `${Math.round(f)}°F`;
}
const forecastFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", timeZoneName: "short" });
export function forecastTime(iso: string): string {
  return forecastFmt.format(new Date(iso));
}

/** Range between two projections at the same hour, not the spread of sets at the beach. */
export function faceRangeLabel(range: { lo: number; hi: number } | undefined, unit: Unit): string | null {
  if (!range || !Number.isFinite(range.lo + range.hi) || range.lo < 0 || range.hi < 0.5) return null;
  const lo = roundHeight(range.lo, unit), hi = roundHeight(range.hi, unit);
  return lo < hi ? `Models ${lo}–${hi} ${unit}` : null;
}
