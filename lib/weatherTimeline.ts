/**
 * One timeline for the radar and the snow forecast ("B · One timeline, one Now", Reed 2026-10-14): the last two hours of radar on
 * the left, the forecast days on the right, a Now mark between them. The two sides have their own scales (two hours would be a
 * sliver next to five days), so the track is piecewise linear: `tToX` / `xToT` convert between epoch ms and a 0..1 position.
 * Pure; the bar (components/map/WeatherBar.tsx) draws it and the map decides what each side paints.
 */
import { dateFmt } from "./fmt";
export interface TimelineSides {
  /** the radar's oldest frame and newest frame (the newest is "now"); null when the radar is off or stale */
  radar: { start: number; end: number } | null;
  /** the snow run's origin and end; null when snow is off or not loaded */
  snow: { start: number; end: number } | null;
  /** the wall clock, used when there is no radar to say what "now" is */
  now: number;
}
export interface Timeline {
  tMin: number; tMax: number; now: number;
  /** position (0..1) of the Now mark; null when the forecast side is the only side and now lies outside it */
  split: number | null;
  hasRadar: boolean; hasSnow: boolean;
}
/** how much of the track the radar's two hours take when both sides are shown */
export const RADAR_SHARE = 0.3;

export function timeline({ radar, snow, now }: TimelineSides): Timeline | null {
  const radarOk = !!radar && radar.end > radar.start;
  const nowT = radarOk ? radar!.end : now;
  const snowOk = !!snow && snow.end > nowT;   // a run that ends before now has nothing ahead to show
  if (radarOk && snowOk) return { tMin: radar!.start, tMax: snow!.end, now: nowT, split: RADAR_SHARE, hasRadar: true, hasSnow: true };
  if (radarOk) return { tMin: radar!.start, tMax: nowT, now: nowT, split: 1, hasRadar: true, hasSnow: false };
  if (snow && snow.end > snow.start) {
    const inside = nowT >= snow.start && nowT <= snow.end;
    return { tMin: snow.start, tMax: snow.end, now: nowT, split: inside ? (nowT - snow.start) / (snow.end - snow.start) : null, hasRadar: false, hasSnow: true };
  }
  return null;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function tToX(tl: Timeline, t: number): number {
  if (tl.hasRadar && tl.hasSnow) {
    return t <= tl.now
      ? clamp01((t - tl.tMin) / (tl.now - tl.tMin)) * RADAR_SHARE
      : RADAR_SHARE + clamp01((t - tl.now) / (tl.tMax - tl.now)) * (1 - RADAR_SHARE);
  }
  return clamp01((t - tl.tMin) / (tl.tMax - tl.tMin));
}

export function xToT(tl: Timeline, x: number): number {
  const u = clamp01(x);
  if (tl.hasRadar && tl.hasSnow) {
    return u <= RADAR_SHARE
      ? tl.tMin + (u / RADAR_SHARE) * (tl.now - tl.tMin)
      : tl.now + ((u - RADAR_SHARE) / (1 - RADAR_SHARE)) * (tl.tMax - tl.now);
  }
  return tl.tMin + u * (tl.tMax - tl.tMin);
}

export interface TimelineTick { x: number; label: string; strong?: boolean; /** held inside the track at its start or end instead of centred on its tick */ align?: "start" | "end" }
/** a tick label's width in px: the bar's 9.5 px bold capitals with their letter spacing, rounded up so two labels never touch */
export const tickLabelWidth = (label: string) => label.length * 7 + 2;
const HOUR = 3_600_000;

/**
 * Tick labels: "−2 h", "−1 h", "now" on the radar side; each local midnight's weekday on the forecast side. A label closer than
 * `minGap` (a share of the track) to the one before it is skipped, so a narrow bar shows every other day. Given the track's
 * width in px, each label's box (centred on its tick, or held inside the track at an end) must also clear every other by
 * 6 px: "now" goes first, then left to right, and whatever would touch is left out (a squeezed bar keeps "now" and a day or two).
 */
export function timelineTicks(tl: Timeline, tz = "America/New_York", minGap = 0.06, widthPx = 0): TimelineTick[] {
  const out: TimelineTick[] = [];
  if (tl.hasRadar) {
    // the oldest frame is a scan or two short of the full two hours: "−2 h" still marks the start of the track; a narrow bar
    // (a wide minGap) has no room for "−1 h" beside it
    for (const h of minGap > 0.1 ? [2] : [2, 1]) { const t = tl.now - h * HOUR; if (t >= tl.tMin - 5 * 60_000) out.push({ x: tToX(tl, Math.max(tl.tMin, t)), label: `−${h} h` }); }
  }
  if (tl.split !== null) out.push({ x: tl.split, label: "now", strong: true });
  if (tl.hasSnow) {
    const from = tl.hasRadar ? tl.now : tl.tMin;
    const day = dateFmt({ timeZone: tz, weekday: "short" });
    const parts = dateFmt({ timeZone: tz, hour: "numeric", minute: "numeric", hour12: false });
    // walk hour by hour from the first whole hour after `from`, labelling each local midnight; after one, the next is 23 to 25
    // hours on (a DST day), so the walk resumes 23 hours later
    for (let t = Math.ceil(from / HOUR) * HOUR; t <= tl.tMax; t += HOUR) {
      const hm = parts.formatToParts(new Date(t)); const hh = Number(hm.find((p) => p.type === "hour")?.value ?? "1") % 24;
      if (hh !== 0) continue;
      const x = tToX(tl, t);
      if (!out.some((o) => Math.abs(o.x - x) < minGap)) out.push({ x, label: day.format(new Date(t)) });   // not too close to Now or the day before
      t += 22 * HOUR;
    }
  }
  out.sort((a, b) => a.x - b.x);
  if (!(widthPx > 0)) return out.map((k) => (k.x < 0.02 ? { ...k, align: "start" as const } : k.x > 0.98 ? { ...k, align: "end" as const } : k));
  const kept: TimelineTick[] = [], boxes: [number, number][] = [];
  for (const k of [...out.filter((o) => o.strong), ...out.filter((o) => !o.strong)]) {
    const c = k.x * widthPx, w = tickLabelWidth(k.label);
    const align = c - w / 2 < 0 ? "start" as const : c + w / 2 > widthPx ? "end" as const : undefined;
    const a = align === "start" ? c : align === "end" ? c - w : c - w / 2, b = a + w;
    if (a < 0 || b > widthPx || boxes.some(([p, q]) => a < q + 6 && b > p - 6)) continue;
    kept.push(align ? { ...k, align } : k); boxes.push([a, b]);
  }
  return kept.sort((a, b) => a.x - b.x);
}

/** keyboard steps: 2 minutes on the radar side; on the forecast side an hour (the snow frames) or the swell's 3 hours */
export function timelineStep(tl: Timeline, t: number, forecastStep = HOUR): number {
  return tl.hasRadar && t <= tl.now ? 2 * 60_000 : forecastStep;
}
