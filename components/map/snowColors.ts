/**
 * The snow chips' colours and numbers (the paint's stepped ramp, WCAG inks, "0.4" / "14"), apart from snowChips.ts so the
 * page's snow card (SnowCardBody) and the time bar's key can use them without deck.gl in the page's first download.
 */
import type { Unit } from "@/lib/units";

export function snowLabel(inches: number | null, unit: Unit) {
  if (inches === null || !Number.isFinite(inches)) return "—";
  const v = inches * (unit === "m" ? 2.54 : 1);
  return (v > 0 && v < .05 ? "<0.1" : String(+v.toFixed(1))) + (unit === "m" ? " cm" : " in");
}

export type Rgba = [number, number, number, number];

/** Below this total (in) a chip reads 0: the same threshold where the paint starts (first ramp break). */
export const SNOW_CHIP_ZERO_IN = 0.1;

/** Ramp breaks in inches (snowShader.ts SNOW_RS; DESIGN 5.2: 0.1, 1, 2, 4, 6, 9, 12, 18+). */
export const SNOW_RAMP_BREAKS = [0.1, 1, 2, 4, 6, 9, 12, 18] as const;
/** cmocean `ice` on dark land (Midnight), the paint's `D` table in snowShader.ts (MIT). */
const RAMP_DARK: readonly (readonly [number, number, number])[] = [
  [0x3f, 0x57, 0xa3], [0x42, 0x7b, 0xb7], [0x57, 0x9c, 0xc3], [0x79, 0xbe, 0xd0],
  [0xaf, 0xdd, 0xe1], [0xea, 0xfd, 0xfd], [0xe9, 0xdc, 0xff], [0xff, 0xc8, 0xee],
];
/** cmocean `dense` on light land, the paint's `Lc` table in snowShader.ts (MIT). */
const RAMP_LIGHT: readonly (readonly [number, number, number])[] = [
  [0xb1, 0xd6, 0xe3], [0x86, 0xb9, 0xe3], [0x73, 0x97, 0xe4], [0x78, 0x71, 0xd5],
  [0x78, 0x4e, 0xb3], [0x6f, 0x2e, 0x85], [0x5a, 0x18, 0x51], [0x36, 0x0e, 0x24],
];
/** Chip of a 0 total: no ramp colour exists below the first break, so a quiet neutral. */
const ZERO_DARK: Rgba = [34, 44, 50, 215];
const ZERO_LIGHT: Rgba = [238, 241, 243, 225];

/** Inks near the extremes so every ramp band clears WCAG AA 4.5:1 (the tightest, `ice` 1-2 in #427bb7, reads 4.6:1 on INK_DARK;
 *  a softer [14, 20, 28] ink gave only 4.2:1 there). */
const INK_DARK: Rgba = [3, 6, 10, 255];
const INK_LIGHT: Rgba = [255, 255, 255, 255];

/** Ramp band of a total: -1 below 0.1 in, else the index of the last break <= inches (0..7; 7 = 18+). */
export function snowRampBand(inches: number): number {
  if (!(inches >= SNOW_RAMP_BREAKS[0])) return -1;
  let k = 0;
  for (let i = 1; i < SNOW_RAMP_BREAKS.length; i++) if (inches >= SNOW_RAMP_BREAKS[i]) k = i;
  return k;
}

/** Background colour of a chip: the paint's stepped ramp colour of the total (opaque), a neutral for 0. */
export function snowChipColor(inches: number, dark: boolean): Rgba {
  const k = snowRampBand(inches);
  if (k < 0) return dark ? [...ZERO_DARK] : [...ZERO_LIGHT];
  const c = (dark ? RAMP_DARK : RAMP_LIGHT)[k];
  return [c[0], c[1], c[2], 255];
}

/** Relative luminance (sRGB, WCAG) of 0-255 channels. */
function luminance([r, g, b]: Rgba): number {
  const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Text colour on a chip background: whichever of dark or light ink has the higher WCAG contrast. */
export function snowChipInk(bg: Rgba): Rgba {
  const L = luminance(bg);
  const onDark = (luminance(INK_LIGHT) + 0.05) / (L + 0.05), onLight = (L + 0.05) / (luminance(INK_DARK) + 0.05);
  return onLight >= onDark ? [...INK_DARK] : [...INK_LIGHT];
}

/** The number on a chip: "0" below 0.1 in, one decimal below 1 in ("0.4"), whole inches from there ("14"). */
export function formatSnowInches(inches: number): string {
  if (!(inches >= SNOW_CHIP_ZERO_IN)) return "0";
  if (inches < 0.95) return (Math.round(inches * 10) / 10).toFixed(1);
  return String(Math.round(inches));
}
