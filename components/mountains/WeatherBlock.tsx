"use client";
/**
 * The weather at a mountain: the official point forecast (NWS in the US, Environment Canada in Canada), live. One block,
 * used by the map's mountain panel and the mountain page so both read the same thing. Shows the current hour, then the next
 * 12-hour periods (three days), the source and what the forecast is actually for (the NWS grid cell's elevation, not the
 * summit), and a link to the source's own page.
 */
import type { Mountain } from "@/lib/mountains";
import type { MountainWeather, WxHour } from "@/lib/mountainWeather";
import { feet } from "./mountainData";
import type { Load } from "./mountainLoad";
import "./weather-block.css";

const PERIODS = 6;

/** The hour the forecast calls "now": the latest hour that has started (or the first one, before the run starts). */
function currentHour(hours: WxHour[], now: number): WxHour | null {
  let cur: WxHour | null = null;
  for (const h of hours) { if (h.t <= now) cur = h; else break; }
  return cur ?? hours[0] ?? null;
}
const degF = (t: number | null) => (t === null ? "—" : `${Math.round(t)}°`);
const windWord = (w: { wind: string | null; windDir: string | null }) => (w.wind ? `${w.windDir ? `${w.windDir} ` : ""}${w.wind}` : null);

export default function WeatherBlock({ mountain, wx, now, compact }: { mountain: Mountain; wx: Load<MountainWeather>; now: number; compact?: boolean }) {
  if (wx.state === "loading") return <div className="nesurf-wx" aria-busy="true"><p className="nesurf-wx-note">Loading the forecast…</p></div>;
  if (wx.state !== "ok") return <div className="nesurf-wx"><p className="nesurf-wx-note">{wx.state === "error" ? wx.message : "No point forecast for this mountain."}</p></div>;
  const w = wx.data, cur = currentHour(w.hours, now);
  const when = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: mountain.tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(t));
  const forWord = w.source === "nws"
    ? `${w.sourceWord} · forecast for its 2.5 km grid cell${w.elevM !== null ? ` at ${feet(w.elevM)} ft` : ""}, not the summit`
    : `${w.sourceWord} · the nearest city page, in the valley, not the summit`;
  const periods = w.periods.slice(0, compact ? PERIODS : PERIODS * 2);
  return (
    <div className="nesurf-wx">
      {cur && <div className="nesurf-wx-now">
        <span className="nesurf-wx-temp">{degF(cur.tempF)}<small>F</small></span>
        <span className="nesurf-wx-cond"><b>{cur.short || "—"}</b><small>{[windWord(cur) && `wind ${windWord(cur)}`, cur.pop !== null && cur.pop > 0 ? `${cur.pop}% precip` : null, `at ${when(cur.t)}`].filter(Boolean).join(" · ")}</small></span>
      </div>}
      {periods.length > 0 && <ul className="nesurf-wx-periods">
        {periods.map((p, i) => <li key={`${p.name}-${p.start}-${i}`} data-night={p.day ? undefined : ""}>
          <span className="nesurf-wx-pname">{p.name || when(p.start)}</span>
          <span className="nesurf-wx-ptemp">{degF(p.tempF)}</span>
          <span className="nesurf-wx-pshort">{p.short}{p.pop !== null && p.pop >= 20 ? <i> · {p.pop}%</i> : null}</span>
          <span className="nesurf-wx-pwind">{windWord(p) ?? ""}</span>
        </li>)}
      </ul>}
      <p className="nesurf-wx-note">
        {forWord}{w.updated ? ` · issued ${when(w.updated)}` : ""} · <a href={w.page} target="_blank" rel="noopener noreferrer">Full forecast ↗</a>
      </p>
    </div>
  );
}
