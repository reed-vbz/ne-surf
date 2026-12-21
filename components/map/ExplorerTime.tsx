"use client";
import { useEffect, useRef } from "react";
import Glyph from "@/components/ui/Glyph";
import type { Face } from "@/lib/faces";
import type { Radar } from "@/lib/useRadar";
import { HOUR_MS } from "@/lib/faces";

export type TimeControl = {
  side: "radar" | "forecast";
  radar: Radar | null;
  index: number;
  scanIndex: number;
  range: { start: number; end: number } | null;
  t: number;
  playing: boolean;
  play(): void;
  scrub(t: number): void;
  now: number;
};
const stamp = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
const hours = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric" });
const days = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", day:"numeric" });
export const clock = (t: number) => stamp.format(t).replace(":00 ", " ");
const short = (t: number, wide: boolean) => wide ? days.format(t) : hours.format(t);

export default function ExplorerTime({ control, face, origin, ground }: {
  control: TimeControl; face: Face; origin?: string; ground?: string;
}) {
  const { side, radar, index, range, t, playing, play, scrub, now } = control;
  const queued = useRef(0);
  useEffect(() => () => cancelAnimationFrame(queued.current), [face, side]);
  if (ground) return <div className="ex-fixed-clock"><Glyph name="clock" size={18}/>Snow depth · {clock(Date.parse(ground))} ET</div>;
  const scans = side === "radar" && radar?.frames.length ? radar.frames : null;
  if (!scans && (!range || range.end <= range.start)) return <div className="ex-fixed-clock">Forecast timeline unavailable</div>;
  const current = scans ? scans[index]?.t ?? now : t;
  const first = scans ? scans[0].t : range!.start, end = scans ? scans[scans.length - 1].t : range!.end;
  const max = scans ? scans.length - 1 : Math.round((end - first) / HOUR_MS);
  const value = scans ? index : Math.round((t - first) / HOUR_MS);
  const safe = Math.max(0, Math.min(value, max));
  const ms = (i: number) => scans ? scans[i].t : first + i * HOUR_MS;
  const label = clock(current) + " ET";
  const match = scans && !playing && control.scanIndex >= 0 && index !== control.scanIndex;
  const { title, action } = match ? {
    title: "3D scan", action: () => scrub(scans[control.scanIndex].t),
  } : scans ? {
    title: index === max ? "Latest scan" : "Latest", action: () => scrub(end),
  } : {
    title: Math.abs(current - now) > HOUR_MS ? "Now" : face === "snow" && origin ? "Since " + clock(Date.parse(origin)) : face === "surf" ? "3h swell" : "Forecast",
    action: () => scrub(now),
  };
  return <section className="ex-time" aria-label={scans ? "Radar playback" : "Forecast playback"}>
    <button className="ex-play" type="button" aria-label={(playing ? "Pause " : "Play ") + (scans ? "radar" : "forecast")} disabled={max < 1} onClick={play}>
      <Glyph name={playing ? "pause" : "play"} size={17}/>
    </button>
    <div className="ex-track">
      <div className="ex-date"><b>{label}</b>
        {(scans ? (match || index !== max) : Math.abs(current - now) > HOUR_MS) ? <button onClick={action}>{title}<Glyph name="back" size={13}/></button> : <span>{title}</span>}
      </div>
      <div className="ex-scrub">
        <div><b style={{ width: (max ? safe / max * 100 : 0) + "%" }} /></div>
        <input type="range" aria-label={scans ? "Radar scan" : "Forecast hour"} aria-valuetext={label}
          value={safe} min={0} max={Math.max(max, 1)} disabled={!max} step={1}
          onChange={event => {
            const next = ms(+event.currentTarget.value);
            cancelAnimationFrame(queued.current);
            queued.current = requestAnimationFrame(() => scrub(next));
          }} />
      </div>
      <div aria-hidden="true" className="ex-axis">
        {[0, .25, .5, .75, 1].map(f => {
          const tick = ms(Math.round(f * max));
          return <span key={f}>{scans ? stamp.format(tick).split(" ").slice(-2).join("") : short(tick, end - first > 3 * 86400000)}</span>;
        })}
      </div>
    </div>
  </section>;
}
