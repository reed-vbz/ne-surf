"use client";
/**
 * The weather at a mountain: the official point forecast (NWS in the US, Environment Canada in Canada), live. One block,
 * used by the map's mountain panel and the mountain page so both read the same thing. Shows the current hour, then the next
 * 12-hour periods (three days), the source and what the forecast is actually for (the NWS grid cell's elevation, not the
 * summit), and a link to the source's own page.
 */
import type { Mountain } from "@/lib/mountains";
import { higherSummitsForecast, mountainForecastAt, type MountainWeather } from "@/lib/mountainWeather";
import { feet } from "./mountainData";
import type { Load } from "./mountainLoad";
import "./weather-block.css";
import { dateFmt } from "@/lib/fmt";

const PERIODS = 6;

const degF = (t: number | null) => (t === null ? "—" : `${Math.round(t)}°`);
const windWord = (w: { wind: string | null; windDir: string | null }) => (w.wind ? `${w.windDir ? `${w.windDir} ` : ""}${w.wind}` : null);

export default function WeatherBlock({ mountain, wx, now, compact }: { mountain: Mountain; wx: Load<MountainWeather>; now: number; compact?: boolean }) {
  if (wx.state === "loading") return <div className="nesurf-wxb" aria-busy="true"><p className="nesurf-wxb-note">Loading the forecast…</p></div>;
  const link = higherSummitsForecast(mountain.id);
  const summit = link && <a href={link} target="_blank" rel="noopener noreferrer">Higher Summits Forecast ↗</a>;
  if (wx.state !== "ok") return <div className="nesurf-wxb"><p className="nesurf-wxb-note">{wx.state === "error" ? wx.message : "No point forecast for this mountain."} {summit}</p></div>;
  const w = wx.data;
  const { hour: cur, upcoming, periods: validPeriods } = mountainForecastAt(w, now);
  const when = (t: number) => dateFmt({ timeZone: mountain.tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(t));
  const forWord = w.source === "nws"
    ? `${w.sourceWord} · forecast for its 2.5 km grid cell${w.elevM !== null ? ` at ${feet(w.elevM)} ft` : ""}, not the summit`
    : `${w.sourceWord} · the nearest city page, in the valley, not the summit`;
  const periods = validPeriods.slice(0, compact ? PERIODS : PERIODS * 2);
  return (
    <div className="nesurf-wxb">
      {cur && <div className="nesurf-wxb-now">
        <span className="nesurf-wxb-temp">{degF(cur.tempF)}<small>F</small></span>
        <span className="nesurf-wxb-cond"><b>{upcoming && "Next · "}{cur.short || "—"}</b><small>{[windWord(cur) && `wind ${windWord(cur)}`, cur.pop !== null && cur.pop > 0 ? `${cur.pop}% precip` : null, `at ${when(cur.t)}`].filter(Boolean).join(" · ")}</small></span>
      </div>}
      {!cur && <p className="nesurf-wxb-note">No hourly forecast for this time.</p>}
      {periods.length > 0 && <details className="ne-periods"><summary>Upcoming weather</summary><ul className="nesurf-wxb-periods">
        {periods.map((p, i) => <li key={`${p.name}-${p.start}-${i}`} data-night={p.day ? undefined : ""}>
          <span className="nesurf-wxb-pname">{p.name || when(p.start)}</span>
          <span className="nesurf-wxb-ptemp">{degF(p.tempF)}</span>
          <span className="nesurf-wxb-pshort">{p.short}{p.pop !== null && p.pop >= 20 ? <i> · {p.pop}%</i> : null}</span>
          <span className="nesurf-wxb-pwind">{windWord(p) ?? ""}</span>
        </li>)}
      </ul></details>}
      <p className="nesurf-wxb-note">
        {forWord}{periods.length > 0 && w.updated ? ` · issued ${when(w.updated)}` : ""} · <a href={w.page} target="_blank" rel="noopener noreferrer">Full forecast ↗</a>
        {summit && <> · {summit}</>}
      </p>
    </div>
  );
}
