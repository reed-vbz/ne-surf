"use client";
/**
 * The app's one clock ("B · One clock for everything", Reed 2026-10-14; lib/weatherTimeline.ts): Play, the clock with its
 * subtitle, one track with the last two hours of radar on the left, a cyan Now mark, and the forecast days on the right, the
 * ticks under it, and the key for whichever side the thumb is on (radar colours; inches of new snow with the snow run on
 * screen; else the swell chart's heights). With snow on, the second row keeps the snow switches. The map paints the radar for
 * a time on the left and the forecast for a time on the right, never both (MarineMap `side`); the bar only says which and
 * asks for a time (`onScrub`), which MarineMap sends up to the page as the hour the swell, the pins and the snow are on.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Radar } from "@/lib/useRadar";
import type { SnowIndex, SnowView } from "@/lib/snow";
import type { Unit } from "@/lib/units";
import { timeline, timelineStep, timelineTicks, tToX, xToT } from "@/lib/weatherTimeline";
import { SNOW_RAMP_BREAKS, snowChipColor } from "./snowColors";
import type { SnowDryLine } from "./snowChips";
import { isEmptySnowRun, snowClock, snowOriginLabel, snowRunRange } from "./snowMode";
import { hsCss, type PaletteId } from "./swellChartLook";
import Glyph from "@/components/ui/Glyph";

const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const clock = (t: number) => clockFmt.format(new Date(t));
const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });
const dayLabel = (t: number) => dayFmt.format(new Date(t));
const rgba = (c: [number, number, number, number]) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;
/** a tap this close to the Now mark, in pixels, snaps to Now */
const NOW_SNAP_PX = 12;
/** the swell key: the chart's colours from flat to this many feet, labelled at a few heights */
/** the temperature key's span (F) and its marks */
const TEMP_KEY_F: [number, number] = [-10, 100];
const TEMP_KEY_MARKS = [0, 32, 60, 90];
const SWELL_KEY_FT = 15;
const SWELL_KEY_MARKS: Record<Unit, Array<[number, string]>> = { ft: [[0, "0"], [3, "3"], [6, "6"], [10, "10+ ft"]], m: [[0, "0"], [3.28, "1"], [6.56, "2"], [9.84, "3+ m"]] };

export interface WeatherBarSnow {
  index: SnowIndex | null; error: string | null; view: SnowView;
  /** set when every mountain reads 0 at the shown hour (snowChips.ts snowDryLine): the bar says "dry" once instead of the map saying it 36 times */
  dry: SnowDryLine | null;
}

export default function WeatherBar({ radar, radarIndex, snow, forecast, forecastT, stepMs, swellKey, tempKey = null, side, now, playing, dark, narrow, notice, onScrub, onPlay, onView, onMountains }: {
  /** fresh radar frames, or null when the radar is off or stale */
  radar: Radar | null;
  /** the frame on screen while the radar side shows */
  radarIndex: number;
  /** null when snow mode is off */
  snow: WeatherBarSnow | null;
  /** the forecast side's span (the snow run, else from this hour to the end of the swell run); null until a run is in */
  forecast: { start: number; end: number } | null;
  /** the thumb's hour on the forecast side (epoch ms) */
  forecastT: number;
  /** the keyboard's step on the forecast side: an hour with the snow run on screen, else the swell's 3 hours */
  stepMs: number;
  /** show the swell chart's colours as the forecast side's key (the snow key wins when the snow run is on screen) */
  swellKey: { palette: PaletteId; unit: Unit } | null;
  /** the temperature layer's colours (F → hex stops, fetch_weather.TEMP_RAMP) while it shows; drawn beside whichever key is up */
  tempKey?: Array<[number, string]> | null;
  side: "radar" | "forecast";
  /** what "now" is: the newest frame's time with radar, else the wall clock */
  now: number;
  playing: boolean; dark: boolean;
  /** a phone-width bar: the day ticks are spaced wider (every other day) */
  narrow?: boolean;
  /** a short warning beside the clock, e.g. the radar is on but its newest scan is too old to draw */
  notice?: string | null;
  onScrub: (t: number) => void; onPlay: () => void; onView: (patch: Partial<SnowView>) => void; onMountains: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  // the bar's top edge as --nesurf-wx-top, so the map rail on a phone stops above it (map.css) whatever the bar's height, and the
  // spot list ends above it where the bar stands under the list. The bar also moves without resizing when a side panel or the list
  // opens (map.css), so those switches measure it again once their styles apply. Only a moved edge is news: it restyles the page
  const edgeOff = useRef<(() => void) | null>(null);
  const barRef = useCallback((el: HTMLDivElement | null) => {
    edgeOff.current?.(); edgeOff.current = null;
    const root = document.documentElement;
    if (!el) { root.style.removeProperty("--nesurf-wx-top"); return; }
    let last = NaN, raf = 0;
    const set = () => { raf = 0; const v = Math.round(el.getBoundingClientRect().top); if (v === last) return; last = v; root.style.setProperty("--nesurf-wx-top", `${v}px`); };
    const soon = () => { if (!raf) raf = requestAnimationFrame(set); };
    const ro = new ResizeObserver(set); ro.observe(el); window.addEventListener("resize", set);
    const mo = new MutationObserver(soon);
    for (let a = el.parentElement; a; a = a.parentElement) if (a.matches(".nesurf-map, .nesurf-overview")) mo.observe(a, { attributes: true, attributeFilter: ["data-sheet", "data-drawer", "data-places"] });
    set();
    edgeOff.current = () => { ro.disconnect(); mo.disconnect(); cancelAnimationFrame(raf); window.removeEventListener("resize", set); };
  }, []);
  // a short track (a phone, or a sheet holding the right side) spaces the day ticks wider, whatever the viewport says
  const [trackW, setTrackW] = useState(0);
  useEffect(() => {
    const el = track.current; if (!el) return;
    const ro = new ResizeObserver(() => setTrackW(el.getBoundingClientRect().width));
    ro.observe(el); setTrackW(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  const tight = narrow || (trackW > 0 && trackW < 430);
  // a drag reports the pointer at the screen's rate or faster (120 Hz on a ProMotion iPhone, more from a mouse); each seek can
  // move the whole app's clock, so a drag seeks once per frame, at the pointer's latest position
  const dragX = useRef<number | null>(null), dragRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(dragRaf.current), []);
  const n = radar?.frames.length ?? 0;
  const tl = timeline({ radar: radar && n > 1 ? { start: radar.frames[0].t, end: radar.frames[n - 1].t } : null, snow: forecast, now });
  if (!tl) {
    return <div className="nesurf-radar nesurf-wx nesurf-glass" role="status"><div className="nesurf-radar-time">
      <b>{snow?.error ? "Snow forecast unavailable" : "Loading the forecast…"}</b>{snow?.error && <span>{snow.error}</span>}</div></div>;
  }
  const onRadar = side === "radar" && tl.hasRadar && !!radar;
  const frame = onRadar ? radar!.frames[Math.min(Math.max(0, radarIndex), n - 1)] : null;
  const t = frame ? frame.t : Math.min(tl.tMax, Math.max(tl.tMin, forecastT));
  const snowRun = snow?.index ?? null;
  const empty = !!snowRun && isEmptySnowRun(snowRun);

  let title: string, sub: string, subClass: string | undefined;
  if (frame && radar) {
    const latest = radarIndex >= n - 1;
    title = clock(frame.t);
    sub = latest ? `live · ${Math.max(0, Math.round(radar.ageMin))} min ago · radar` : `${Math.round((radar.frames[n - 1].t - frame.t) / 60000)} min earlier · radar`;
    subClass = latest ? "nesurf-radar-live" : undefined;
  } else if (snowRun) {
    const [origin, end] = snowRunRange(snowRun);
    title = snowClock(t); subClass = "nesurf-wx-fcast";
    sub = snow!.view.show === "ground" ? `snow on the ground · ${snowRun.ground ? "estimated" : "not available"}`
      : empty ? `No snow forecast through ${dayLabel(end)}`
      : snow!.dry ? (snow!.dry.first ? `Dry now · first snow ${snowClock(snow!.dry.first.t)} at ${snow!.dry.first.name}` : `Dry through ${snowClock(snow!.dry.through)}`)
      : `Snow since ${snowOriginLabel(origin)}`;
  } else if (snow) {
    title = snowClock(t); sub = snow.error ?? "loading the snow forecast…"; subClass = "nesurf-wx-fcast";
  } else {
    title = snowClock(t); sub = swellKey ? "Swell · 3h steps" : "forecast"; subClass = "nesurf-wx-fcast";
  }

  const seek = (clientX: number) => {
    const r = track.current?.getBoundingClientRect(); if (!r || r.width <= 0) return;
    const u = (clientX - r.left) / r.width;
    // a tap within NOW_SNAP_PX of the Now mark lands exactly on Now (the newest frame): aiming at the mark must never land hours
    // into the forecast (my own walkthrough of task 5 did, docs/snow-radar-usability-test.md)
    onScrub(tl.split !== null && Math.abs(u - tl.split) * r.width <= NOW_SNAP_PX ? tl.now : xToT(tl, u));
  };
  const down = (e: PointerEvent<HTMLDivElement>) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e.clientX); };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!(e.buttons & 1)) return;
    dragX.current = e.clientX;
    if (!dragRaf.current) dragRaf.current = requestAnimationFrame(() => { dragRaf.current = 0; const x = dragX.current; dragX.current = null; if (x !== null) seek(x); });
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = timelineStep(tl, t, stepMs);
    if (e.key === "ArrowLeft") onScrub(Math.max(tl.tMin, t - step));
    else if (e.key === "ArrowRight") onScrub(Math.min(tl.tMax, t + step));
    else if (e.key === "Home") onScrub(tl.tMin);
    else if (e.key === "End") onScrub(tl.tMax);
    else return;
    e.preventDefault();
  };
  const ticks = timelineTicks(tl, "America/New_York", tight ? 0.11 : 0.06, trackW);
  const sw = (on: boolean, label: string, onClick: () => void, titleText?: string) => (
    <button type="button" className="nesurf-snow-chip" aria-pressed={on} title={titleText} onClick={onClick}>{label}</button>
  );
  const playLabel = onRadar ? (playing ? "Pause the radar loop" : "Play the last 2 hours of radar")
    : snowRun ? (playing ? "Pause the snow forecast" : "Play the snow forecast") : (playing ? "Pause the forecast" : "Play the forecast");
  const key = onRadar && radar
    ? <div className="nesurf-radar-key" aria-label="Radar colours">
        {radar.legend.order.map((k) => radar.legend.ramps[k] && <span key={k}>
          <i style={{ background: `linear-gradient(90deg, ${radar.legend.ramps[k].map(([, c]) => c).join(", ")})` }} />{radar.legend.words[k] ?? k}
        </span>)}
        {radar.legend.note && <small className="nesurf-radar-note" title={radar.legend.note}>{radar.legend.note.replace(/^Beyond radar range: (NOAA )?/i, "Offshore: ")}</small>}
      </div>
    : snowRun
    ? <div className="nesurf-snow-key" aria-label={snow?.view.show === "ground" ? "Snow depth in inches" : "Inches of new snow"}>
        {SNOW_RAMP_BREAKS.map((b, i) => <span key={b} style={{ background: rgba(snowChipColor(b, dark)) }} title={`${i === SNOW_RAMP_BREAKS.length - 1 ? `${b}+` : b} in`}>{i === 0 ? "" : i === SNOW_RAMP_BREAKS.length - 1 ? `${b}+` : b}</span>)}
        <small>in</small>
      </div>
    : swellKey
    ? <div className="nesurf-swell-key" aria-label={`Swell height, ${swellKey.unit === "ft" ? "feet" : "metres"}`}>
        <i style={{ background: `linear-gradient(90deg, ${[0, 1, 2, 3, 4, 5, 6, 8, 10, 15].map((ft) => `${hsCss(ft, swellKey.palette)} ${((ft / SWELL_KEY_FT) * 100).toFixed(1)}%`).join(", ")})` }} />
        <span>{SWELL_KEY_MARKS[swellKey.unit].map(([ft, label]) => <b key={label} style={{ left: `${(ft / SWELL_KEY_FT) * 100}%` }}>{label}</b>)}</span>
      </div>
    : null;
  const tempEl = tempKey && tempKey.length > 1 ? (() => {
    const lo = TEMP_KEY_F[0], hi = TEMP_KEY_F[1], x = (f: number) => ((f - lo) / (hi - lo)) * 100;
    return <div className="nesurf-swell-key nesurf-temp-key" aria-label="Temperature, degrees Fahrenheit">
      <i style={{ background: `linear-gradient(90deg, ${tempKey.filter(([f]) => f >= lo && f <= hi).map(([f, c]) => `${c} ${x(f).toFixed(1)}%`).join(", ")})` }} />
      <span>{TEMP_KEY_MARKS.map((f, i) => <b key={f} style={{ left: `${x(f)}%` }}>{i === TEMP_KEY_MARKS.length - 1 ? `${f}°F` : `${f}°`}</b>)}</span>
    </div>;
  })() : null;
  return (
    <div ref={barRef} className="nesurf-radar nesurf-wx nesurf-glass" role="group" aria-label="Radar and forecast time">
      <div className="nesurf-snow-top">
        {!onRadar && snow?.view.show === "ground" ? <div className="nesurf-radar-time">
          <b>Depth</b><span>{snowRun?.ground ? "Estimated · " + dayLabel(Date.parse(snowRun.ground.valid_time)) : "Unavailable"}</span>
        </div> : <>
        <button className="nesurf-radar-play" onClick={onPlay} disabled={!onRadar && empty && !swellKey} aria-label={playLabel}>
          {playing ? <Glyph name="pause" size={15} /> : <Glyph name="play" size={15} />}
        </button>
        <div className="nesurf-radar-mid">
          <div className="nesurf-radar-time"><b>{title}</b><span className={subClass}>{sub}</span>{notice && <small className="nesurf-wx-notice">{notice}</small>}</div>
          <div ref={track} className="nesurf-wx-track" role="slider" tabIndex={0} aria-label="Time: the last two hours of radar, then the forecast"
            aria-valuemin={tl.tMin} aria-valuemax={tl.tMax} aria-valuenow={t} aria-valuetext={`${title} · ${sub}`}
            onPointerDown={down} onPointerMove={move} onKeyDown={keys}>
            {tl.split !== null && <><i className="nesurf-wx-past" style={{ width: `${tl.split * 100}%` }} /><i className="nesurf-wx-now" style={{ left: `${tl.split * 100}%` }} /></>}
            <i className="nesurf-wx-thumb" style={{ left: `${tToX(tl, t) * 100}%` }} />
          </div>
          <div className="nesurf-wx-ticks" aria-hidden="true">
            {ticks.map((k) => <span key={`${k.label}@${k.x.toFixed(3)}`} className={k.strong ? "on" : undefined}
              style={{ left: `${k.x * 100}%`, transform: k.align === "start" ? "none" : k.align === "end" ? "translateX(-100%)" : undefined }}>{k.label}</span>)}
          </div>
        </div>
        </>}
        {key}
        {tempEl}
      </div>
      {snowRun && <div className="nesurf-snow-row" role="group" aria-label="Snow layer options">
        {sw(snow!.view.show === "new", "New snow", () => onView({ show: "new" }))}
        {sw(snow!.view.show === "ground", "Depth", () => onView({ show: "ground" }), "Estimated snow depth (SNODAS / ECCC CaLDAS analysis)")}
        <span className="snow-display-options">
        <i aria-hidden="true" />
        {sw(snow!.view.look === "ramp", "Inches", () => onView({ look: "ramp" }))}
        {sw(snow!.view.look === "white", "White", () => onView({ look: "white" }))}
        <i aria-hidden="true" />
        {sw(snow!.view.showLine, "Snow level", () => onView({ showLine: !snow!.view.showLine }), "Rain below this height, snow above (shown where precipitation is falling)")}
        </span>
        {snowRun.lift?.shown && sw(snow!.view.showLift, "Lift", () => onView({ showLift: !snow!.view.showLift }), "Orographic lift: air rising over the ranges (windward) or sinking (lee)")}
        <i aria-hidden="true" />
        <button type="button" className="nesurf-snow-chip" onClick={onMountains}>Mountains</button>
        <a className="nesurf-snow-chip" href="/about#sources">About</a>
      </div>}
    </div>
  );
}
