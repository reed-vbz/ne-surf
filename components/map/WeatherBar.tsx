"use client";
/**
 * The one bar for the radar and the snow forecast ("B · One timeline, one Now", Reed 2026-10-14; lib/weatherTimeline.ts): Play,
 * the clock with its subtitle, one track with the last two hours of radar on the left, a cyan Now mark, and the forecast days on
 * the right, the ticks under it, and the key for whichever side the thumb is on (radar colours, or inches of new snow). With snow
 * on, the second row keeps the snow switches. The map paints the radar for a time on the left and the forecast snow for a time
 * on the right, never both (MarineMap `side`); the bar only says which and asks for a time (`onScrub`).
 */
import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { Radar } from "@/lib/useRadar";
import type { SnowIndex, SnowView } from "@/lib/snow";
import { timeline, timelineStep, timelineTicks, tToX, xToT } from "@/lib/weatherTimeline";
import { SNOW_RAMP_BREAKS, snowChipColor, type SnowDryLine } from "./snowChips";
import { isEmptySnowRun, snowClock, snowOriginLabel, snowRunRange } from "./snowMode";
import Glyph from "@/components/ui/Glyph";

const clock = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(t));
const dayLabel = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" }).format(new Date(t));
const rgba = (c: [number, number, number, number]) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;
const KEY_WORDS = { rain: "rain, light → heavy", snow: "snow (estimated)", hail: "mixed / hail" };
/** a tap this close to the Now mark, in pixels, snaps to Now */
const NOW_SNAP_PX = 12;

export interface WeatherBarSnow {
  index: SnowIndex | null; error: string | null;
  /** the forecast hour on screen (epoch ms) */
  t: number; view: SnowView;
  /** set when every mountain reads 0 at `t` (snowChips.ts snowDryLine): the bar says "dry" once instead of the map saying it 36 times */
  dry: SnowDryLine | null;
}

export default function WeatherBar({ radar, radarIndex, snow, side, now, playing, dark, narrow, notice, onScrub, onPlay, onView, onMountains }: {
  /** fresh radar frames, or null when the radar is off or stale */
  radar: Radar | null;
  /** the frame on screen while the radar side shows */
  radarIndex: number;
  /** null when snow mode is off */
  snow: WeatherBarSnow | null;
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
  const n = radar?.frames.length ?? 0;
  const tl = timeline({
    radar: radar && n > 1 ? { start: radar.frames[0].t, end: radar.frames[n - 1].t } : null,
    snow: snow?.index ? (([start, end]) => ({ start, end }))(snowRunRange(snow.index)) : null,
    now,
  });
  if (!tl) {
    return <div className="nesurf-radar nesurf-wx nesurf-glass" role="status"><div className="nesurf-radar-time">
      <b>{snow?.error ? "Snow forecast unavailable" : "Loading the snow forecast…"}</b>{snow?.error && <span>{snow.error}</span>}</div></div>;
  }
  const onRadar = side === "radar" && tl.hasRadar && !!radar;
  const frame = onRadar ? radar!.frames[Math.min(Math.max(0, radarIndex), n - 1)] : null;
  const t = frame ? frame.t : Math.min(tl.tMax, Math.max(tl.tMin, snow?.t ?? tl.now));
  const empty = !!snow?.index && isEmptySnowRun(snow.index);

  let title: string, sub: string, subClass: string | undefined;
  if (frame && radar) {
    const latest = radarIndex >= n - 1;
    title = clock(frame.t);
    sub = latest ? `live · ${Math.max(0, Math.round(radar.ageMin))} min ago · radar` : `${Math.round((radar.frames[n - 1].t - frame.t) / 60000)} min earlier · radar`;
    subClass = latest ? "nesurf-radar-live" : undefined;
  } else if (snow?.index) {
    const [origin, end] = snowRunRange(snow.index);
    title = snowClock(t); subClass = "nesurf-wx-fcast";
    sub = snow.view.show === "ground" ? `snow on the ground · ${snow.index.ground ? "estimated" : "not available"}`
      : empty ? `No snow forecast through ${dayLabel(end)}`
      : snow.dry ? (snow.dry.first ? `Dry now · first snow ${snowClock(snow.dry.first.t)} at ${snow.dry.first.name}` : `Dry through ${snowClock(snow.dry.through)}`)
      : `forecast · new snow since ${snowOriginLabel(origin)}`;
  } else {
    title = snowClock(t); sub = snow?.error ?? "loading the snow forecast…"; subClass = "nesurf-wx-fcast";
  }

  const seek = (clientX: number) => {
    const r = track.current?.getBoundingClientRect(); if (!r || r.width <= 0) return;
    const u = (clientX - r.left) / r.width;
    // a tap within NOW_SNAP_PX of the Now mark lands exactly on Now (the newest frame): aiming at the mark must never land hours
    // into the forecast (my own walkthrough of task 5 did, docs/snow-radar-usability-test.md)
    onScrub(tl.split !== null && Math.abs(u - tl.split) * r.width <= NOW_SNAP_PX ? tl.now : xToT(tl, u));
  };
  const down = (e: PointerEvent<HTMLDivElement>) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e.clientX); };
  const move = (e: PointerEvent<HTMLDivElement>) => { if (e.buttons & 1) seek(e.clientX); };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = timelineStep(tl, t);
    if (e.key === "ArrowLeft") onScrub(Math.max(tl.tMin, t - step));
    else if (e.key === "ArrowRight") onScrub(Math.min(tl.tMax, t + step));
    else if (e.key === "Home") onScrub(tl.tMin);
    else if (e.key === "End") onScrub(tl.tMax);
    else return;
    e.preventDefault();
  };
  const ticks = timelineTicks(tl, "America/New_York", narrow ? 0.11 : 0.06);
  const sw = (on: boolean, label: string, onClick: () => void, titleText?: string) => (
    <button type="button" className="nesurf-snow-chip" aria-pressed={on} title={titleText} onClick={onClick}>{label}</button>
  );
  const words = radar?.legend.words ?? KEY_WORDS;
  return (
    <div className="nesurf-radar nesurf-wx nesurf-glass" role="group" aria-label="Radar and snow forecast">
      <div className="nesurf-snow-top">
        <button className="nesurf-radar-play" onClick={onPlay} disabled={!onRadar && empty}
          aria-label={onRadar ? (playing ? "Pause the radar loop" : "Play the last 2 hours of radar") : (playing ? "Pause the snow forecast" : "Play the snow forecast")}>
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
              style={{ left: `${k.x * 100}%`, transform: k.x < 0.02 ? "none" : k.x > 0.98 ? "translateX(-100%)" : undefined }}>{k.label}</span>)}
          </div>
        </div>
        {onRadar && radar
          ? <div className="nesurf-radar-key" aria-label="Radar colours">
              <span><i style={{ background: `linear-gradient(90deg, ${radar.legend.rain.map(([, c]) => c).join(", ")})` }} />{words.rain}</span>
              <span><i style={{ background: `linear-gradient(90deg, ${radar.legend.snow.map(([, c]) => c).join(", ")})` }} />{words.snow}</span>
              <span><i style={{ background: radar.legend.hail }} />{words.hail}</span>
            </div>
          : <div className="nesurf-snow-key" aria-label="Inches of new snow">
              {SNOW_RAMP_BREAKS.map((b, i) => <span key={b} style={{ background: rgba(snowChipColor(b, dark)) }} title={`${i === SNOW_RAMP_BREAKS.length - 1 ? `${b}+` : b} in`}>{i === 0 ? "" : i === SNOW_RAMP_BREAKS.length - 1 ? `${b}+` : b}</span>)}
              <small>in</small>
            </div>}
      </div>
      {snow?.index && <div className="nesurf-snow-row" role="group" aria-label="Snow layer options">
        {sw(snow.view.show === "new", "New snow", () => onView({ show: "new" }))}
        {sw(snow.view.show === "ground", "On the ground", () => onView({ show: "ground" }), "Estimated snow depth (SNODAS / ECCC CaLDAS analysis)")}
        <i aria-hidden="true" />
        {sw(snow.view.look === "ramp", "Inches", () => onView({ look: "ramp" }))}
        {sw(snow.view.look === "white", "White", () => onView({ look: "white" }))}
        <i aria-hidden="true" />
        {sw(snow.view.showLine, "Snow level", () => onView({ showLine: !snow.view.showLine }), "Rain below this height, snow above (shown where precipitation is falling)")}
        {snow.index.lift?.shown && sw(snow.view.showLift, "Lift", () => onView({ showLift: !snow.view.showLift }), "Orographic lift: air rising over the ranges (windward) or sinking (lee)")}
        <i aria-hidden="true" />
        <button type="button" className="nesurf-snow-chip" onClick={onMountains}>Mountains</button>
        <a className="nesurf-snow-chip" href="/about#sources">About</a>
      </div>}
    </div>
  );
}
