import type { CSSProperties } from "react";
import type { ForecastPoint } from "./forecast";
import { assessWind, type Spot } from "./quality";

const clamp = (v: number) => Math.max(0, Math.min(1, v));
type ArtStyle = CSSProperties & Record<`--art-${string}`, string | number>;

// Illustrative scales. Always use the same native units as the model, even in metric mode.
export function waveStyle(
  height: number | undefined,
  period?: number,
  offshore?: number,
  cross?: number,
): ArtStyle {
  if (height == null || !Number.isFinite(height) || height < 0) return { "--art-image": "none" };
  const power = Math.sqrt(clamp(height / 9));
  const stretch = period && Number.isFinite(period) ? clamp((period - 4) / 12) : 0.5;
  const lean = Math.max(-1, Math.min(1, (offshore || 0) / 20));
  const chop = clamp(Math.abs(cross || 0) / 24);
  return {
    "--art-image": height < 0.5 ? "url(/atlas/ripples.svg)" : "url(/atlas/breaker.webp)",
    "--art-transform": `scale(${0.86 + stretch * 0.25},${height < 0.5 ? 0.4 : 0.38 + 0.62 * power}) skewX(${lean * 10}deg)`,
    "--art-filter": `brightness(${0.86 + power * 0.23 + lean * 0.09}) saturate(${1.02 - 0.42 * chop})`,
  };
}

export function surfStyle(point: ForecastPoint | undefined, spot?: Spot): ArtStyle {
  const wind = point?.cond.wind;
  const axis = wind && spot ? assessWind(spot, wind) : null;
  return waveStyle(
    point?.result.available === false ? undefined : point?.result.face_ft,
    point?.result.dominant?.tp,
    axis?.offshore_kts,
    axis?.cross_kts,
  );
}

export function mountainStyle(id: string | undefined, inches: number | null | undefined): ArtStyle {
  // Indoor slopes have no usable outdoor relief.
  if (!id || id === "big-snow-american-dream-nj") return { "--art-image": "none" };
  const known = inches != null && Number.isFinite(inches) && inches >= 0;
  const snow = known ? Math.sqrt(clamp(inches / 12)) : 0;
  return {
    "--art-image": `url("/atlas/ridges/${encodeURIComponent(id)}.webp")`,
    "--art-filter": known
      ? `brightness(${0.93 + snow * 0.73}) saturate(${1.1 - snow * 0.85})`
      : "brightness(.72) grayscale(1)",
  };
}

/** A still from Alpine. No terrain downloads or WebGL on the home screen. */
export function alpineStyle(id: string, inches: number | null | undefined): ArtStyle {
  const known = inches != null && Number.isFinite(inches) && inches >= 0;
  const snow = known ? Math.sqrt(clamp(inches / 12)) : 0;
  return {
    "--art-image": `url("/atlas/alpine/feed/${encodeURIComponent(id)}.webp")`,
    "--art-filter": known
      ? `brightness(${1 + snow * 0.09}) saturate(${1.06 - snow * 0.12})`
      : "brightness(.85) saturate(.7)",
  };
}
