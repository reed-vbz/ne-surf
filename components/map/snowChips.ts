/**
 * Snow chips: inch numbers on mountains (F-E; docs/snow-design.md 5.5 and 6.2 "F-E", docs/snow-contracts.md C6, C8, C12 are binding).
 *
 * - Candidates: the curated headline set at every zoom, every other catalogue entry from its `minZoom` (C8) and only while it
 *   reads at least the first ramp break (a dry peak gets no chip; a dry curated mountain reads "0").
 * - Value: the mountain's summit total from `points.json` (float path, C6), blended in time exactly like the paint (C3, F5), through
 *   `snowPointValue` in lib/snow.ts, the same helper the mountain page uses, so a chip and its page always agree.
 * - Priority: `min(1000, round(10 x inches))`; chips that read 0 get -100, so a zero never hides a 6 in chip (bigger totals win).
 * - Look: background chip in the ramp colour of the total (the same stepped cmocean `ice` / `dense` colours as the paint in
 *   snowShader.ts), dark text on light swatches and light text on dark; number only below zoom 9, "Name 14 in" from zoom 9.
 * - Layer: `TextLayer` + `CollisionFilterExtension` in its own collision group `snow-chips` (chips never overlap each other and do not
 *   compete with town and lake names); position `[lon, lat, summit_m + 30]` at the summit, drawn with the caller's water z-scale model
 *   matrix so the chip sits on the lifted summit in 3D; pickable, tap -> `onPick(mountain)`.
 *
 * Everything except `snowChipLayer` is pure (tests in lib/__tests__/snowChips.test.ts). `stableSnowChips` keeps unchanged chip objects
 * and the array itself identical across polls and Play frames, so deck skips attribute updates when nothing visible changed.
 *
 * deck 9.4 APIs used (verified in node_modules): TextLayer props `background`, `getBackgroundColor`, `getBorderColor`, `getBorderWidth`,
 * `backgroundBorderRadius`, `backgroundPadding`, `characterSet`, `fontSettings` (@deck.gl/layers/dist/text-layer/text-layer.d.ts);
 * CollisionFilterExtension props `getCollisionPriority`, `collisionEnabled`, `collisionGroup`
 * (@deck.gl/extensions/dist/collision-filter/collision-filter-extension.d.ts).
 */
import { TextLayer } from "@deck.gl/layers";
import { CollisionFilterExtension, type CollisionFilterExtensionProps } from "@deck.gl/extensions";
import type { PickingInfo } from "@deck.gl/core";
import type { Mountain } from "@/lib/mountains";
import { snowPointValue, type SnowPoints } from "@/lib/snow";

export type Rgba = [number, number, number, number];

/** How a dry curated mountain reads (the "0" question, Reed 2026-10-13; `?chips=` picks one until he decides):
 *  zeros = a "0" chip (as built) · hide = no chip, a summit dot · names = the name as a quiet label, no box · dash = a ghosted "–" chip ·
 *  merge = one mark per mountain: its camera mark where it has cameras, a summit dot where it has none, the chip only with snow. */
export type SnowChipStyle = "zeros" | "hide" | "names" | "dash" | "merge";
export const SNOW_CHIP_STYLES: readonly SnowChipStyle[] = ["zeros", "hide", "names", "dash", "merge"];

/** Collision group of the chips (their own, so chips and town/lake names never suppress each other). */
export const SNOW_CHIP_GROUP = "snow-chips";
/** From this zoom a chip reads "Name 14 in"; below it, the number only. */
export const SNOW_CHIP_NAME_ZOOM = 9;
/** Chips sit this far above the summit (m, before the water z-scale). */
export const SNOW_CHIP_LIFT_M = 30;
/** Priority of a chip that reads 0 (CollisionFilterExtension range is -1000..1000). */
export const SNOW_CHIP_ZERO_PRIORITY = -100;
/** Below this total (in) a chip reads 0: the same threshold where the paint starts (first ramp break). */
export const SNOW_CHIP_ZERO_IN = 0.1;

// ---------------------------------------------------------------------------------------------------------------- ramp colours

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
/** The "dash" style: the same neutral, ghosted, with a dim ink. */
const DASH_DARK: Rgba = [34, 44, 50, 120];
const DASH_LIGHT: Rgba = [238, 241, 243, 140];
const DASH_INK_DARK: Rgba = [170, 186, 196, 255];
const DASH_INK_LIGHT: Rgba = [90, 104, 112, 255];
/** The "names" style: no box; the label ink (a halo comes from the name layer). */
const NAME_INK_DARK: Rgba = [226, 238, 244, 240];
const NAME_INK_LIGHT: Rgba = [20, 30, 38, 240];
const NO_BG: Rgba = [0, 0, 0, 0];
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

// ---------------------------------------------------------------------------------------------------------------- numbers and text

/** Collision priority: bigger totals win; chips that read 0 get -100. */
export function snowChipPriority(inches: number): number {
  if (!(inches >= SNOW_CHIP_ZERO_IN)) return SNOW_CHIP_ZERO_PRIORITY;
  return Math.max(-1000, Math.min(1000, Math.round(10 * inches)));
}

/** The number on a chip: "0" below 0.1 in, one decimal below 1 in ("0.4"), whole inches from there ("14"). */
export function formatSnowInches(inches: number): string {
  if (!(inches >= SNOW_CHIP_ZERO_IN)) return "0";
  if (inches < 0.95) return (Math.round(inches * 10) / 10).toFixed(1);
  return String(Math.round(inches));
}

/** Chip text by zoom: the number only below zoom 9, "Name 14 in" from zoom 9. */
export function snowChipText(name: string, inches: number, zoom: number): string {
  const n = formatSnowInches(inches);
  return zoom >= SNOW_CHIP_NAME_ZOOM ? `${name} ${n} in` : n;
}

/** Candidate at this zoom: curated entries at every zoom, the others from their `minZoom` (C8). */
export function isSnowChipCandidate(m: Pick<Mountain, "curated" | "minZoom">, zoom: number): boolean {
  return m.curated || zoom >= m.minZoom;
}

/** Every character a chip can show for this catalogue (fixed per catalogue, so the font atlas is built once). */
export function snowChipCharacterSet(mountains: readonly Pick<Mountain, "name">[]): string {
  const set = new Set<string>();
  for (let c = 32; c < 127; c++) set.add(String.fromCharCode(c));
  for (const m of mountains) for (const ch of m.name) set.add(ch);
  return [...set].join("");
}

// ---------------------------------------------------------------------------------------------------------------- chips

export interface SnowChip {
  id: string;
  /** snow = a total ≥ 0.1 in; zero / dash / name = a dry curated mountain in that style */
  kind: "snow" | "zero" | "dash" | "name";
  mountain: Mountain;
  /** [lon, lat, summit_m + 30] at the summit (true metres; the layer's model matrix applies the 3D z-scale). */
  position: [number, number, number];
  /** Summit total (in) at the time, blended exactly like the paint. */
  inches: number;
  text: string;
  priority: number;
  bg: Rgba;
  ink: Rgba;
}

export interface SnowChipInput {
  mountains: readonly Mountain[];
  points: SnowPoints | null;
  /** Displayed time, epoch ms (SnowFrame.t). */
  t: number;
  zoom: number;
  /** Midnight (dark land) palette. */
  dark: boolean;
  /** What the paint shows. points.json carries new snow only, so "ground" shows no chips (a new-snow number on a depth map would
   *  contradict the paint). Default "new". */
  show?: "new" | "ground";
  /** How dry curated mountains read (default "zeros"). */
  style?: SnowChipStyle;
}

/** The chips for one moment and zoom (no layer; pure). Mountains missing from points.json get no chip. */
export function buildSnowChips({ mountains, points, t, zoom, dark, show = "new", style = "zeros" }: SnowChipInput): SnowChip[] {
  if (!points || show === "ground" || !Number.isFinite(t)) return [];
  const out: SnowChip[] = [];
  for (const m of mountains) {
    if (!isSnowChipCandidate(m, zoom)) continue;
    const v = snowPointValue(points, m.id, 0, t);
    if (v === null || !Number.isFinite(v)) continue;
    const inches = Math.max(0, v);
    // a dry catalogue peak gets no chip: only the curated headline mountains read "0" (a wall of "0 in" labels over a dry range
    // said nothing; Reed, 2026-10-12: as clean as the ocean marks). A dry curated chip still ranks below every snowy one (-100).
    if (!m.curated && !(inches >= SNOW_CHIP_ZERO_IN)) continue;
    const position: SnowChip["position"] = [m.summit[0], m.summit[1], m.summit_m + SNOW_CHIP_LIFT_M];
    if (!(inches >= SNOW_CHIP_ZERO_IN)) {   // a dry curated mountain, in the chosen style
      if (style === "hide" || style === "merge") continue;
      if (style === "names") { out.push({ id: m.id, kind: "name", mountain: m, position, inches, text: m.name, priority: SNOW_CHIP_ZERO_PRIORITY, bg: [...NO_BG], ink: dark ? [...NAME_INK_DARK] : [...NAME_INK_LIGHT] }); continue; }
      if (style === "dash") { out.push({ id: m.id, kind: "dash", mountain: m, position, inches, text: "–", priority: SNOW_CHIP_ZERO_PRIORITY, bg: dark ? [...DASH_DARK] : [...DASH_LIGHT], ink: dark ? [...DASH_INK_DARK] : [...DASH_INK_LIGHT] }); continue; }
      const bg0 = snowChipColor(inches, dark);
      out.push({ id: m.id, kind: "zero", mountain: m, position, inches, text: snowChipText(m.name, inches, zoom), priority: SNOW_CHIP_ZERO_PRIORITY, bg: bg0, ink: snowChipInk(bg0) });
      continue;
    }
    const bg = snowChipColor(inches, dark);
    out.push({
      id: m.id, kind: "snow", mountain: m, position, inches,
      text: snowChipText(m.name, inches, zoom), priority: snowChipPriority(inches), bg, ink: snowChipInk(bg),
    });
  }
  return out;
}

const sameRgba = (a: Rgba, b: Rgba) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
const samePos = (a: SnowChip["position"], b: SnowChip["position"]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
/** Same on screen: what the layer draws and sorts by (the exact inches may differ within the same text). */
export function sameSnowChip(a: SnowChip, b: SnowChip): boolean {
  return a.id === b.id && a.kind === b.kind && a.mountain === b.mountain && a.text === b.text && a.priority === b.priority && sameRgba(a.bg, b.bg) &&
    sameRgba(a.ink, b.ink) && samePos(a.position, b.position);
}

/**
 * Keep identities stable: every chip that looks the same as in `prev` is the `prev` object, and if every chip is unchanged and in
 * the same order the `prev` array itself is returned (deck then skips the attribute update).
 */
export function stableSnowChips(prev: readonly SnowChip[] | null | undefined, next: SnowChip[]): SnowChip[] {
  if (!prev || !prev.length) return next;
  const byId = new Map(prev.map((c) => [c.id, c]));
  let same = prev.length === next.length;
  const out = next.map((c, i) => {
    const p = byId.get(c.id);
    const keep = p && sameSnowChip(p, c) ? p : c;
    if (same && keep !== prev[i]) same = false;
    return keep;
  });
  return same ? (prev as SnowChip[]) : out;
}

// ---------------------------------------------------------------------------------------------------------------- hover tip

/** "Sat 7 AM" in the given IANA zone (the mountain's `tz`). */
export function formatSnowTime(t: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", hour12: true, timeZone: tz }).formatToParts(new Date(t));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("weekday")} ${get("hour")} ${get("dayPeriod")}`.trim();
}

/** Desktop hover tip: "Mount Washington · summit 6,289 ft · 14 in by Sat 7 AM"; dry, with the run's end: "… · no new snow through Sat 2 AM". */
export function snowChipTooltip(chip: Pick<SnowChip, "mountain" | "inches">, t: number, end?: number): string {
  const m = chip.mountain;
  const ft = Math.round(m.summit_m * 3.28084).toLocaleString("en-US");
  if (!(chip.inches >= SNOW_CHIP_ZERO_IN) && end !== undefined) return `${m.name} · summit ${ft} ft · no new snow through ${formatSnowTime(end, m.tz)}`;
  return `${m.name} · summit ${ft} ft · ${formatSnowInches(chip.inches)} in by ${formatSnowTime(t, m.tz)}`;
}

// ---------------------------------------------------------------------------------------------------------------- the dry line

export interface SnowDryLine {
  /** the run's last step, epoch ms */
  through: number;
  /** the first step after `t` where any catalogue mountain's summit reaches 0.1 in, or null when the whole run stays dry */
  first: { t: number; id: string; name: string } | null;
}

/**
 * When every mountain reads 0 at the displayed time, what the snow bar says instead of "new snow since …" (Reed picked the
 * "names" chips, 2026-10-13: the map no longer says "dry" per mountain, so the bar says it once). Null while any summit has
 * ≥ 0.1 in at `t`. "First snow" is the earliest step after `t` where any summit crosses 0.1 in (ties: the biggest total at
 * that step), so the line can read "Dry now · first snow Thu 7 PM at Mount Washington".
 */
export function snowDryLine(points: SnowPoints, mountains: readonly Pick<Mountain, "id" | "name">[], t: number): SnowDryLine | null {
  const origin = Date.parse(points.origin), hours = points.hours;
  if (!hours.length || !Number.isFinite(origin)) return null;
  const through = origin + hours[hours.length - 1] * 3_600_000;
  for (const m of mountains) {
    const v = snowPointValue(points, m.id, 0, t);
    if (v !== null && v >= SNOW_CHIP_ZERO_IN) return null;
  }
  let best: SnowDryLine["first"] = null, bestStep = Infinity, bestIn = 0;
  for (const m of mountains) {
    const p = points.points[m.id];
    if (!p) continue;
    const row = p.cum[0];
    for (let i = 0; i < hours.length && i <= bestStep; i++) {
      const at = origin + hours[i] * 3_600_000;
      if (at <= t) continue;
      const inches = row[i] * points.scale;
      if (!(inches >= SNOW_CHIP_ZERO_IN)) continue;
      if (i < bestStep || (i === bestStep && inches > bestIn)) { bestStep = i; bestIn = inches; best = { t: at, id: m.id, name: m.name }; }
      break;
    }
  }
  return { through, first: best };
}

// ---------------------------------------------------------------------------------------------------------------- layer

/** One extension instance for every chip layer (deck compares extensions by identity). */
const chipCollision = new CollisionFilterExtension();

export interface SnowChipLayerOptions {
  chips: SnowChip[];
  /** From `snowChipCharacterSet(catalogue)`; fixed per catalogue. */
  characterSet: string;
  /** Midnight palette (border colour). */
  dark: boolean;
  /** The map's water z-scale matrix (MarineMap `waterMatrix`), so chips sit on the lifted summits in 3D. */
  modelMatrix?: Float32Array | null;
  /** Tap on a chip (MarineMap opens the mountain page). */
  onPick?: (m: Mountain) => void;
  /** Hover (desktop tip); null when the pointer leaves a chip. */
  onHover?: (chip: SnowChip | null, x: number, y: number) => void;
  visible?: boolean;
  id?: string;
}

/** The chip layer (TextLayer + CollisionFilterExtension, group `snow-chips`). */
type ChipLayer = TextLayer<SnowChip, CollisionFilterExtensionProps<SnowChip>>;
export function snowChipLayer(o: SnowChipLayerOptions): ChipLayer {
  return new TextLayer<SnowChip, CollisionFilterExtensionProps<SnowChip>>({
    id: o.id ?? "snow-chips",
    data: o.chips,
    visible: o.visible ?? true,
    extensions: [chipCollision],
    collisionEnabled: true,
    collisionGroup: SNOW_CHIP_GROUP,
    getCollisionPriority: (c: SnowChip) => c.priority,
    ...(o.modelMatrix ? { modelMatrix: o.modelMatrix } : {}),
    billboard: true,
    getPosition: (c) => c.position,
    getText: (c) => c.text,
    getSize: 13,
    getColor: (c) => c.ink,
    fontFamily: "Barlow, Arial, sans-serif",
    fontWeight: 700,
    characterSet: o.characterSet,
    fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 },
    background: true,
    getBackgroundColor: (c) => c.bg,
    getBorderColor: o.dark ? [6, 12, 18, 200] : [255, 255, 255, 230],
    getBorderWidth: (c) => (c.kind === "dash" ? 0 : 1),
    backgroundBorderRadius: 4,
    backgroundPadding: [5, 2],
    getTextAnchor: "middle",
    getAlignmentBaseline: "center",
    // no `getPixelOffset` here: any value (constant or accessor) made this layer draw nothing (deck 9.4 TextLayer +
    // CollisionFilterExtension + modelMatrix, verified 2026-10-13); the camera marks step aside instead (MarineMap, snow mode)
    updateTriggers: { getBorderColor: o.dark },
    pickable: !!(o.onPick || o.onHover),
    onClick: o.onPick ? (info: PickingInfo<SnowChip>) => { if (info.object) o.onPick?.(info.object.mountain); return !!info.object; } : undefined,
    onHover: o.onHover ? (info: PickingInfo<SnowChip>) => { o.onHover?.(info.object ?? null, info.x, info.y); } : undefined,
    parameters: { depthCompare: "always" },
  });
}

/** The "names" style's labels (chips of kind "name"): no box, a halo like the town names, in the chips' collision group. */
export function snowNameLayer(o: SnowChipLayerOptions): ChipLayer {
  return new TextLayer<SnowChip, CollisionFilterExtensionProps<SnowChip>>({
    id: o.id ?? "snow-names",
    data: o.chips,
    visible: o.visible ?? true,
    extensions: [chipCollision],
    collisionEnabled: true,
    collisionGroup: SNOW_CHIP_GROUP,
    getCollisionPriority: (c: SnowChip) => c.priority,
    ...(o.modelMatrix ? { modelMatrix: o.modelMatrix } : {}),
    billboard: true,
    getPosition: (c) => c.position,
    getText: (c) => c.text,
    getSize: 11,
    getColor: (c) => c.ink,
    fontFamily: "Barlow, Arial, sans-serif",
    fontWeight: 600,
    characterSet: o.characterSet,
    fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 },
    outlineWidth: 3,
    outlineColor: o.dark ? [10, 30, 40, 230] : [240, 248, 250, 230],
    getTextAnchor: "middle",
    getAlignmentBaseline: "center",
    updateTriggers: { outlineColor: o.dark },
    pickable: !!o.onPick,
    onClick: o.onPick ? (info: PickingInfo<SnowChip>) => { if (info.object) o.onPick?.(info.object.mountain); return !!info.object; } : undefined,
    parameters: { depthCompare: "always" },
  });
}
