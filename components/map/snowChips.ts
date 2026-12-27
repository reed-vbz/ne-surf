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
 * - "poi" style (the default, Reed 2026-10-13 "a better looking, less cluttered way"): one mark per mountain. The camera pin or a
 *   summit dot sits exactly on the summit and the short name (`shortMountainName`) reads to its right: the label is still anchored
 *   "middle", its POSITION is moved east by `POI_LABEL_GAP_PX` + half its measured width (`labelWidthPx`, canvas-measured in the
 *   browser) in degrees per pixel at the zoom (`lonPerPx`). Two deck 9.4 traps forced that: `getPixelOffset` on these layers draws
 *   nothing, and `getTextAnchor` other than "middle" (constant or accessor) blanks EVERY TextLayer on the map, towns and lakes
 *   include, with no error. `placePoiChips` then lays the labels out in pixel space (right of the mark, else left, else dropped)
 *   so no name runs under a neighbouring pin or another label.
 *
 * Everything except the layers is pure (tests in lib/__tests__/snowChips.test.ts; `labelWidthPx` falls back to a per-character
 * estimate without a DOM). `stableSnowChips` keeps unchanged chip objects
 * and the array itself identical across polls and Play frames, so deck skips attribute updates when nothing visible changed.
 *
 * deck 9.4 APIs used (verified in node_modules): TextLayer props `background`, `getBackgroundColor`, `getBorderColor`, `getBorderWidth`,
 * `backgroundBorderRadius`, `backgroundPadding`, `characterSet`, `fontSettings` (@deck.gl/layers/dist/text-layer/text-layer.d.ts);
 * CollisionFilterExtension props `getCollisionPriority`, `collisionEnabled`, `collisionGroup`
 * (@deck.gl/extensions/dist/collision-filter/collision-filter-extension.d.ts).
 */
import { TextLayer } from "@deck.gl/layers";
import { CollisionFilterExtension, type CollisionFilterExtensionProps } from "@deck.gl/extensions";
import type { PickingInfo, WebMercatorViewport } from "@deck.gl/core";
import type { Mountain } from "@/lib/mountains";
import { snowPointValue, type SnowPoints } from "@/lib/snow";
import { dateFmt, usNumber } from "@/lib/fmt";

import type { Unit } from "@/lib/units";
import { formatSnowInches, snowLabel, SNOW_CHIP_ZERO_IN, SNOW_RAMP_BREAKS, snowChipColor, snowChipInk, snowRampBand, type Rgba } from "./snowColors";
// the chip colours and numbers live in snowColors.ts (no deck.gl), so the page's snow card does not pull deck.gl into the first load
export { formatSnowInches, SNOW_CHIP_ZERO_IN, SNOW_RAMP_BREAKS, snowChipColor, snowChipInk, snowRampBand, type Rgba };

/** How a dry curated mountain reads (the "0" question, Reed 2026-10-13; `?chips=` picks one until he decides):
 *  zeros = a "0" chip (as built) · hide = no chip, a summit dot · names = the name as a quiet label, no box · dash = a ghosted "–" chip ·
 *  merge = one mark per mountain: its camera mark where it has cameras, a summit dot where it has none, the chip only with snow. */
export type SnowChipStyle = "zeros" | "hide" | "names" | "dash" | "merge" | "poi";
export const SNOW_CHIP_STYLES: readonly SnowChipStyle[] = ["zeros", "hide", "names", "dash", "merge", "poi"];

/** The map label of a mountain: the catalogue name without the resort boilerplate ("Loon Mountain Resort" → "Loon",
 *  "Bretton Woods Ski Area" → "Bretton Woods", "Kanc Recreation Area" → "Kanc", "Crotched Mountain Ski & Ride" → "Crotched");
 *  a name with ";" or "," keeps its first part; plain mountain names ("Cannon Mountain", "Mount Washington") stay whole. */
export function shortMountainName(name: string): string {
  let s = name.split(/[;,]/)[0].trim();
  for (let i = 0; i < 3; i++) {
    const t = s.replace(/\s+(?:Recreation Area|Outing Club|Ski Hill|Ski Tow|Rope Tow|Ski Slopes|Ski Bowl)$/i, "")
      .replace(/\s+(?:Mountain\s+)?(?:Ski\s+(?:&\s+Ride\s*)?(?:Resort|Area|Center|Centre)?|Resort|Area|Center|Centre)$/i, "")
      .replace(/\s+at\s+.+$/i, "").trim();
    if (t === s || t.length < 3) break;
    s = t;
  }
  // "Blue", "Elk", "Loon" alone say nothing: a short single word that lost its "Mountain" keeps it
  if (!s.includes(" ") && s.length <= 4 && /\sMountain\b/i.test(name)) s = `${s} Mountain`;
  return s;
}

/** Collision group of the chips (their own, so chips and town/lake names never suppress each other). */
export const SNOW_CHIP_GROUP = "snow-chips";
/** From this zoom a chip reads "Name 14 in"; below it, the number only. */
export const SNOW_CHIP_NAME_ZOOM = 9;
/** Chips sit this far above the summit (m, before the water z-scale). */
export const SNOW_CHIP_LIFT_M = 30;
/** Priority of a chip that reads 0 (CollisionFilterExtension range is -1000..1000). */
export const SNOW_CHIP_ZERO_PRIORITY = -100;

// ---------------------------------------------------------------------------------------------------------------- ramp colours

/** The "dash" style: the same neutral, ghosted, with a dim ink. */
const DASH_DARK: Rgba = [34, 44, 50, 120];
const DASH_LIGHT: Rgba = [238, 241, 243, 140];
const DASH_INK_DARK: Rgba = [170, 186, 196, 255];
const DASH_INK_LIGHT: Rgba = [90, 104, 112, 255];
/** The "names" style: no box; the label ink (a halo comes from the name layer). */
const NAME_INK_DARK: Rgba = [226, 238, 244, 240];
const NAME_INK_LIGHT: Rgba = [20, 30, 38, 240];
const NO_BG: Rgba = [0, 0, 0, 0];

// ---------------------------------------------------------------------------------------------------------------- numbers and text

/** Collision priority: bigger totals win; chips that read 0 get -100. */
export function snowChipPriority(inches: number): number {
  if (!(inches >= SNOW_CHIP_ZERO_IN)) return SNOW_CHIP_ZERO_PRIORITY;
  return Math.max(-1000, Math.min(1000, Math.round(10 * inches)));
}


/** Chip text by zoom: the number only below zoom 9, "Name 14 in" from zoom 9. */
export function snowChipText(name: string, inches: number, zoom: number): string {
  const n = formatSnowInches(inches);
  return zoom >= SNOW_CHIP_NAME_ZOOM ? `${name} ${n} in` : n;
}

/** A ski area's vertical (m): summit to base. */
export const skiVertical = (m: Pick<Mountain, "summit_m" | "base_m">): number => Math.max(0, m.summit_m - m.base_m);

/** "poi": the label's left edge (text, or the chip's box) sits this many px east of the summit, clear of the camera pin (r <= 8.5) or dot (r 4). */
export const POI_LABEL_GAP_PX = 13;
/** The fonts the two layers draw with (`snowNameLayer` 13 px / 600, `snowChipLayer` 13 px / 700) and their width per character without a DOM. */
export const NAME_LABEL_FONT = "600 13px Geist, Arial, sans-serif", NAME_PX_PER_CHAR = 6.5;
export const CHIP_LABEL_FONT = "700 13px Geist, Arial, sans-serif", CHIP_PX_PER_CHAR = 6.4;
/** the chip layer's box around its text: `backgroundPadding` 5 px + 1 px border, each side */
export const CHIP_BOX_PX = 6;
/** Degrees of longitude per screen pixel at a zoom (512 px tiles, as MapLibre): the same at every latitude. */
export const lonPerPx = (zoom: number): number => 360 / (512 * 2 ** zoom);

const widthCache = new Map<string, number>();
let measureCtx: CanvasRenderingContext2D | null | undefined;
/**
 * On-screen width of a label in px: canvas-measured once the font has loaded (deck scales its 64 px SDF atlas to the layer's size,
 * so the widths match), a per-character estimate before that and without a DOM (tests).
 */
export function labelWidthPx(text: string, font: string, perChar: number): number {
  const key = `${font}|${text}`, hit = widthCache.get(key);
  if (hit !== undefined) return hit;
  if (measureCtx === undefined) measureCtx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * perChar;
  const loaded = typeof document !== "undefined" && !!document.fonts?.check(font);
  measureCtx.font = font;
  const w = measureCtx.measureText(text).width || text.length * perChar;
  if (loaded) widthCache.set(key, w);   // Arial stands in until Geist arrives: never cache that
  return w;
}
/** the on-screen width of a chip: its text, plus the box for a chip with a background */
export const chipWidthPx = (text: string, boxed: boolean): number =>
  boxed ? labelWidthPx(text, CHIP_LABEL_FONT, CHIP_PX_PER_CHAR) + 2 * CHIP_BOX_PX : labelWidthPx(text, NAME_LABEL_FONT, NAME_PX_PER_CHAR);
/** "poi": the summit position moved east (side 1) or west (-1) so the label's near edge sits `POI_LABEL_GAP_PX` from the mark on the summit. */
export function poiLabelPosition(m: Pick<Mountain, "summit" | "summit_m">, text: string, boxed: boolean, zoom: number, side: 1 | -1 = 1): [number, number, number] {
  return [m.summit[0] + side * (POI_LABEL_GAP_PX + chipWidthPx(text, boxed) / 2) * lonPerPx(zoom), m.summit[1], m.summit_m + SNOW_CHIP_LIFT_M];
}

// ------------------------------------------------------------------------------------------------------------ poi placement

/** A mark on the map a label must not run across: a camera pin or a summit dot, with its on-screen radius (stroke included). */
export interface MapMark { lon: number; lat: number; r: number; elevation?: number }
/** half-heights of the two label kinds in px (name text 13 px; chip text 13 px + 4 px padding + 1 px border) and the breathing room round every box */
const NAME_HALF_H = 6.5, CHIP_HALF_H = 11.5, LABEL_MARGIN_PX = 2;
/** a placed label's box in px, [width, height], centred on its position: the town and lake names keep clear of it (MarineMap) */
export const snowLabelSize = (c: Pick<SnowChip, "kind" | "text">): [number, number] => {
  const boxed = c.kind !== "name";
  return [chipWidthPx(c.text, boxed), 2 * (boxed ? CHIP_HALF_H : NAME_HALF_H)];
};
interface PxBox { x0: number; x1: number; y0: number; y1: number }
/** Web Mercator screen pixels at a zoom (512 px tiles): only differences matter here, so no origin shift. */
const xPx = (lon: number, zoom: number) => lon / lonPerPx(zoom);
const yPx = (lat: number, zoom: number) => (-Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 512 * 2 ** zoom) / (2 * Math.PI);
const boxesMeet = (a: PxBox, b: PxBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const circleMeetsBox = (x: number, y: number, r: number, b: PxBox) => {
  const dx = Math.max(b.x0 - x, 0, x - b.x1), dy = Math.max(b.y0 - y, 0, y - b.y1);
  return dx * dx + dy * dy < r * r;
};

/**
 * "poi": place every label beside its mark so nothing runs under anything (Reed, 2026-10-13: "less cluttered"). Highest priority
 * first (west first among equals), each label takes the right of its summit, else the left, else it is dropped, when its box
 * (2 px margin) would touch a kept label or any mark but its own. The marks are every camera pin and summit dot on screen.
 * Pure and zoom-bound: the caller rebuilds on every view change. deck's collision pass stays on behind it (it only tests a
 * label's centre point, so it cannot see a pin under the tail of a name; this can).
 */
export function placePoiChips(chips: readonly SnowChip[], marks: readonly MapMark[], zoom: number): SnowChip[] {
  const mk = marks.map((m) => ({ x: xPx(m.lon, zoom), y: yPx(m.lat, zoom), r: m.r + LABEL_MARGIN_PX }));
  const order = [...chips].sort((a, b) => b.priority - a.priority || a.mountain.summit[0] - b.mountain.summit[0]);
  const kept: PxBox[] = [], out: SnowChip[] = [];
  for (const c of order) {
    const boxed = c.kind !== "name", w = chipWidthPx(c.text, boxed), hh = (boxed ? CHIP_HALF_H : NAME_HALF_H) + LABEL_MARGIN_PX;
    const sx = xPx(c.mountain.summit[0], zoom), sy = yPx(c.mountain.summit[1], zoom);
    for (const side of [1, -1] as const) {
      const x0 = side > 0 ? sx + POI_LABEL_GAP_PX - LABEL_MARGIN_PX : sx - POI_LABEL_GAP_PX - w - LABEL_MARGIN_PX;
      const box: PxBox = { x0, x1: x0 + w + 2 * LABEL_MARGIN_PX, y0: sy - hh, y1: sy + hh };
      if (mk.some((m) => !(Math.abs(m.x - sx) < 1 && Math.abs(m.y - sy) < 1) && circleMeetsBox(m.x, m.y, m.r, box))) continue;
      if (kept.some((k) => boxesMeet(k, box))) continue;
      kept.push(box);
      out.push({ ...c, position: poiLabelPosition(c.mountain, c.text, boxed, zoom, side) });
      break;
    }
  }
  return out;
}

/** Use actual summit coordinates at the regional scale. Keep the same
 * landmarks as the forecast plays, with the selected one always first. */
export function regionalSummits(list: readonly Mountain[], selected: string | undefined, zoom: number) {
  const ordered = list.filter(m => m.curated || m.id === selected).sort((a, b) =>
    Number(b.id === selected) - Number(a.id === selected) ||
    Number(b.page) - Number(a.page) || Number(b.kind === "ski") - Number(a.kind === "ski") ||
    skiVertical(b) - skiVertical(a) || a.id.localeCompare(b.id));
  const kept: Mountain[] = [], points: [number, number][] = [];
  const gap = Math.min(62, Math.max(32, 60 - 18 * (zoom - 4.75)));
  for (const mt of ordered) {
    const x = xPx(mt.summit[0], zoom), y = yPx(mt.summit[1], zoom);
    if (points.some(([u, v]) => (x - u)**2 + (y - v)**2 < gap**2)) continue;
    points.push([x, y]);
    kept.push(mt);
  }
  return kept;
}

/** Place billboards in the tilted camera, then convert the label centre back to
 * its summit plane for Deck picking. Keep the pin at its actual coordinates.
 * Re-evaluate after a pan or rotation without measuring the DOM per frame. */
export function placeSummitLabels(
  chips: readonly SnowChip[], marks: readonly MapMark[], vp: WebMercatorViewport,
  lift: number, controls: readonly [number, number, number, number][],
): SnowChip[] {
  const kept: PxBox[] = controls.map(([x0, y0, x1, y1]) => ({x0, y0, x1, y1}));
  const pins = marks.map(mark => {
    const [x, y] = vp.project([mark.lon, mark.lat, (mark.elevation ?? 0) * lift]);
    return { x, y, r: mark.r + LABEL_MARGIN_PX };
  }).filter(p => p.x >= -p.r && p.x <= vp.width + p.r && p.y >= -p.r && p.y <= vp.height + p.r);
  const order = [...chips].sort((a,b) => b.priority - a.priority || a.mountain.summit[0] - b.mountain.summit[0]);
  const placed: SnowChip[] = [];
  const named: [number, number][] = [];
  for (const chip of order) {
    const height = chip.position[2], targetZ = height * lift;
    const [x, y, z] = vp.project([chip.mountain.summit[0], chip.mountain.summit[1], targetZ]);
    if (!(x >= 0 && x <= vp.width && y >= 0 && y <= vp.height && z >= -1 && z <= 1)) continue;
    if (named.some(([a,b]) => (a-x)**2 + (b-y)**2 < 16**2)) continue;
    const [w, h] = snowLabelSize(chip);
    const hw = w / 2 + 3, hh = h / 2 + 2;
    const side = POI_LABEL_GAP_PX + hw, rise = POI_LABEL_GAP_PX + hh;
    const horizontal = [[x + side, y], [x - side, y]];
    const vertical = [[x, y - rise], [x, y + rise]];
    // Prefer the side opposite the downhill run, including a south-facing
    // camera where a north-up offset would hide the upper trails.
    if (chip.priority === 1000) {
      const [bx, by, bz] = chip.mountain.base;
      const [baseX, baseY] = vp.project([bx, by, bz * lift]);
      if (baseY < y) vertical.reverse();
      if (baseX > x) horizontal.reverse();
    }
    const centres = chip.priority === 1000
      ? [vertical[0], ...horizontal, vertical[1]] : [...horizontal, ...vertical];
    for (const [u, v] of centres) {
      const box = { x0: u - hw, x1: u + hw, y0: v - hh, y1: v + hh };
      if (box.x0 < 5 || box.x1 > vp.width - 5 || box.y0 < 5 || box.y1 > vp.height - 24 ||
          kept.some(k => boxesMeet(k, box)) || pins.some(p => circleMeetsBox(p.x, p.y, p.r, box))) continue;
      const [lon, lat] = vp.unproject([u, v], {targetZ});
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      kept.push(box);
      named.push([x, y]);
      placed.push({...chip, position: [lon, lat, height]});
      break;
    }
  }
  return placed;
}
/** From which zoom a dry ski area's NAME shows ("names" style): the big hills with the region, the small ones close up, the tows closer
 *  still (the catalogue's minZoom is 7 for all but the 22 largest, which would put every rope tow on the overview). */
export function skiNameZoom(m: Pick<Mountain, "summit_m" | "base_m" | "curated">): number {
  if (m.curated) return 0;
  const v = skiVertical(m);
  return v >= 300 ? 7.5 : v >= 150 ? 8.5 : 10;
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
  /** Summit total (in) at this time. Null on a terrain-only label. */
  inches: number | null;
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
  /** "poi": the mountains whose camera pin is on screen right now; each gets its name whatever its zoom gates say (a pin with no name was the first complaint). */
  pinned?: ReadonlySet<string>;
  /** Show geographic names independent of forecast availability or time. */
  labelsOnly?: boolean;
  selected?: string;
  /** Explorer pins use the same units and precision as the reading panel. */
  unit?: Unit;
}

/** The chips for one moment and zoom (no layer; pure). Mountains missing from points.json get no chip. */
export function buildSnowChips({ mountains, points, t, zoom, dark, show = "new", style = "zeros", pinned, labelsOnly, selected, unit }: SnowChipInput): SnowChip[] {
  if (!labelsOnly && (!points || show === "ground" || !Number.isFinite(t))) return [];
  const out: SnowChip[] = [];
  for (const m of mountains) {
    const active = selected === m.id;
    const pinnedHere = style === "poi" && (active || !!pinned?.has(m.id));
    if (!pinnedHere && !isSnowChipCandidate(m, zoom)) continue;
    const v = labelsOnly || !points ? null : snowPointValue(points, m.id, 0, t);
    if (labelsOnly || (active && (v === null || !Number.isFinite(v)))) {
      if (!pinnedHere && !m.curated && zoom < (m.kind === "ski" ? skiNameZoom(m) : 8.5)) continue;
      const text = shortMountainName(m.name);
      const priority = active ? 1000 : pinnedHere ? 900 : m.curated ? 800 : m.kind === "ski" ? 700 : 0;
      out.push({ id:m.id, kind:"name", mountain:m, position:poiLabelPosition(m, text, false, zoom),
        inches:null, text, priority, bg:[...NO_BG], ink:dark ? [...NAME_INK_DARK] : [...NAME_INK_LIGHT] });
      continue;
    }
    if (v === null || !Number.isFinite(v)) continue;
    const inches = Math.max(0, v);
    // a dry catalogue peak gets no chip: only the curated headline mountains read "0" (a wall of "0 in" labels over a dry range
    // said nothing; Reed, 2026-10-12: as clean as the ocean marks). A dry curated chip still ranks below every snowy one (-100).
    // In the "names" style every ski area is labelled too, from its own minZoom (Reed, 2026-10-13: "you're missing mountain
    // names for ski areas"); dry peaks that are not headline mountains stay bare (993 of them).
    const dry = !(inches >= SNOW_CHIP_ZERO_IN);
    const labelled = style === "names" || style === "poi";
    if (dry && !m.curated && !pinnedHere && !(labelled && m.kind === "ski" && zoom >= skiNameZoom(m))) continue;
    const position: SnowChip["position"] = [m.summit[0], m.summit[1], m.summit_m + SNOW_CHIP_LIFT_M];
    if (dry) {   // a dry mountain, in the chosen style
      if (style === "hide" || style === "merge") continue;
      if (labelled) {
        // headline mountains outrank ski areas; among ski areas the bigger vertical wins the room. "poi": the short name, moved east
        // of the summit so it reads beside the summit dot / camera pin that stays exactly on the summit (poiLabelPosition)
        const priority = active ? 1000 : m.curated ? SNOW_CHIP_ZERO_PRIORITY : SNOW_CHIP_ZERO_PRIORITY - 300 + Math.max(0, Math.min(190, Math.round(skiVertical(m) / 5)));
        const text = style === "poi" ? shortMountainName(m.name) : m.name;
        out.push({ id: m.id, kind: "name", mountain: m, position: style === "poi" ? poiLabelPosition(m, text, false, zoom) : position, inches, text, priority, bg: [...NO_BG], ink: dark ? [...NAME_INK_DARK] : [...NAME_INK_LIGHT] }); continue;
      }
      if (style === "dash") { out.push({ id: m.id, kind: "dash", mountain: m, position, inches, text: "–", priority: SNOW_CHIP_ZERO_PRIORITY, bg: dark ? [...DASH_DARK] : [...DASH_LIGHT], ink: dark ? [...DASH_INK_DARK] : [...DASH_INK_LIGHT] }); continue; }
      const bg0 = snowChipColor(inches, dark);
      out.push({ id: m.id, kind: "zero", mountain: m, position, inches, text: snowChipText(m.name, inches, zoom), priority: SNOW_CHIP_ZERO_PRIORITY, bg: bg0, ink: snowChipInk(bg0) });
      continue;
    }
    const name = style === "poi" ? shortMountainName(m.name) : m.name;
    const precise = unit && (active || zoom >= SNOW_CHIP_NAME_ZOOM);
    const amount = unit ? snowLabel(inches,unit) : "";
    const text = precise ? name + " " + amount : unit ? amount.split(" ")[0] : snowChipText(name,inches,zoom);
    const bg: Rgba = precise ? [9,19,28,242] : snowChipColor(inches, dark);
    out.push({
      id: m.id, kind: "snow", mountain: m, position: style === "poi" ? poiLabelPosition(m, text, true, zoom) : position, inches,
      text, priority: active ? 1000 : snowChipPriority(inches), bg, ink: precise ? [237,245,251,255] : snowChipInk(bg),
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
  const parts = dateFmt({ weekday: "short", hour: "numeric", hour12: true, timeZone: tz }).formatToParts(new Date(t));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("weekday")} ${get("hour")} ${get("dayPeriod")}`.trim();
}

/** Desktop hover tip: "Mount Washington · summit 6,289 ft · 14 in by Sat 7 AM"; dry, with the run's end: "… · no new snow through Sat 2 AM". */
export function snowChipTooltip(chip: Pick<SnowChip, "mountain" | "inches">, t: number, end?: number): string {
  const m = chip.mountain;
  const ft = usNumber.format(Math.round(m.summit_m * 3.28084));
  if (chip.inches === null) return `${m.name} · summit ${ft} ft`;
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
  activeId?: string;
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
    fontFamily: "Geist, Arial, sans-serif",
    fontWeight: 700,
    characterSet: o.characterSet,
    fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 },
    background: true,
    getBackgroundColor: (c) => c.bg,
    getBorderColor: (c) => c.id === o.activeId ? [255,151,92,255] :
      o.activeId ? [120,151,170,230] : o.dark ? [6, 12, 18, 200] : [255, 255, 255, 230],
    getBorderWidth: (c) => (c.kind === "dash" ? 0 : 1),
    backgroundBorderRadius: 4,
    backgroundPadding: [5, 4],
    getTextAnchor: "middle",
    getAlignmentBaseline: "center",
    // no `getPixelOffset` here: any value (constant or accessor) made this layer draw nothing (deck 9.4 TextLayer +
    // CollisionFilterExtension + modelMatrix, verified 2026-10-13); the camera marks step aside instead (MarineMap, snow mode)
    updateTriggers: { getBorderColor: [o.dark, o.activeId] },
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
    getSize: 13,
    getColor: (c) => c.ink,
    fontFamily: "Geist, Arial, sans-serif",
    fontWeight: 600,
    characterSet: o.characterSet,
    fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 },
    outlineWidth: 3,
    outlineColor: o.dark ? [10, 30, 40, 230] : [240, 248, 250, 230],
    getAlignmentBaseline: "center",
    // "middle" only: `getTextAnchor` "start" / "end" (constant or accessor) blanked EVERY TextLayer on the map, towns and lakes
    // included, with no error (deck 9.4 + CollisionFilterExtension + modelMatrix, verified 2026-10-13); "poi" moves the position instead
    getTextAnchor: "middle",
    updateTriggers: { outlineColor: o.dark },
    pickable: !!o.onPick,
    onClick: o.onPick ? (info: PickingInfo<SnowChip>) => { if (info.object) o.onPick?.(info.object.mountain); return !!info.object; } : undefined,
    parameters: { depthCompare: "always" },
  });
}
