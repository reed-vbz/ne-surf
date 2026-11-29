"use client";
/**
 * The break report ("instrument" redesign, canvas E93UGWeMVhXtjskrUY7uqL, 2026-11-29): one hour of one break, answer first,
 * then the inputs a surfer checks in order: the next 72 hours (rating bars, model spread, wind arrows, tide), the swell trains,
 * wind and tide, why the score is what it is, the week, and what the water is doing. The 72-hour chart is the time control: a
 * tap sets the page's one clock, so the map and every reading here follow it. The same component fills the phone sheet and the
 * desktop panel; only the container's width differs. Numbers come from lib/report.ts.
 */
import { useMemo, type CSSProperties } from "react";
import { roundHeight } from "@/lib/display";
import { buildReport, dayWord, hourWord, WIND_REL_COLOR, type Report } from "@/lib/report";
import type { ForecastPoint } from "@/lib/forecast";
import type { Spot } from "@/lib/quality/types";
import type { TideStation } from "@/lib/cache";
import type { SecondOpinions } from "@/lib/secondOpinions";
import type { Unit } from "@/lib/units";
import "./report.css";

const BAR_GOOD = "#3FE08A", BAR_FAIR = "#FFC247", BAR_POOR = "#5B6B74";
const barColor = (s: number) => (s >= 60 ? BAR_GOOD : s >= 30 ? BAR_FAIR : BAR_POOR);
const M_FT = 3.28084;
/** one decimal, never "-0.0" */
const h1 = (ft: number, unit: Unit) => (unit === "m" ? ft / M_FT : ft).toFixed(1).replace(/^-(0\.0)$/, "$1");
const big = (ft: number, unit: Unit) => (ft < 0.5 ? "Flat" : String(roundHeight(ft, unit)));

function Arrow({ deg, color, size = 12 }: { deg: number; color: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${deg}deg)` }}><path d="M12 3l6 16-6-4-6 4z" fill={color} /></svg>;
}

export interface BreakReportProps {
  spot: Spot; points: ForecastPoint[]; tide: TideStation | null; second: SecondOpinions | null;
  /** the page's clock (UTC ms), null = the first hour */ t: number | null;
  /** the chart starts here (normally now) */ from: number | null;
  onPickTime: (t: number) => void;
  unit: Unit;
  water?: string | null;
}

export default function BreakReport({ spot, points, tide, second, t, from, onPickTime, unit, water }: BreakReportProps) {
  const r: Report | null = useMemo(() => buildReport(spot, points, t, { tide, second, from, span: 72 }), [spot, points, t, tide, second, from]);
  if (!r) return <p className="rp-empty">No forecast for this break right now.</p>;
  const u = unit === "m" ? "m" : "ft";
  const maxFt = Math.max(5, ...r.hours.map((h) => h.ft + (h.spreadFt ?? 0)));
  const tides = r.hours.map((h) => h.tideM).filter((v): v is number => v != null);
  const tmin = Math.min(...tides, 0), tmax = Math.max(...tides, 1);
  const n = r.hours.length || 1;
  const tidePath = r.hours.map((h, i) => (h.tideM == null ? null : `${i ? "L" : "M"}${(((i + 0.5) / n) * 1000).toFixed(1)} ${(27 - ((h.tideM - tmin) / (tmax - tmin || 1)) * 24).toFixed(1)}`)).filter(Boolean).join(" ").replace(/^L/, "M");
  const prev = points[r.idx - 1], next = points[r.idx + 1];
  const segs = Math.max(0, Math.min(5, Math.ceil(r.score / 20)));
  const ripNote = r.rip ? `${r.rip.word} · ${r.rip.pct}%` : null;

  return (
    <div className="rp">
      <div className="rp-clock">
        <button type="button" aria-label="Previous hour" disabled={!prev} onClick={() => prev && onPickTime(Date.parse(prev.valid_time))}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg></button>
        <div><b>{dayWord(r.t)} · {hourWord(r.t)}</b><span className="rp-mono">SURF FACE HEIGHT</span></div>
        <button type="button" aria-label="Next hour" disabled={!next} onClick={() => next && onPickTime(Date.parse(next.valid_time))}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg></button>
      </div>

      <div className="rp-hero">
        <div className="rp-hero-num"><span>{big(r.ft, unit)}</span>{r.ft >= 0.5 && <small>{u}</small>}</div>
        <div className="rp-hero-side">
          <span className="rp-tier" style={{ "--c": r.tierColor } as CSSProperties}><i />{r.tierWord}</span>
          <span className="rp-meter" aria-hidden="true">{[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ background: i < segs ? r.tierColor : undefined }} />)}</span>
          <span className="rp-mono">SCORE {r.score}/100</span>
        </div>
      </div>
      {r.reasons.length > 0 && <p className="rp-verdict">{r.reasons.join(". ")}.</p>}
      <div className="rp-chips">
        {r.spreadFt != null && <span>±{h1(r.spreadFt, unit)} {u} model spread{r.confidence ? ` · confidence ${r.confidence}` : ""}</span>}
        {r.sources.find((s) => s.startsWith("buoy")) && <span>{r.sources.find((s) => s.startsWith("buoy"))!.replace("buoy", "Buoy")}</span>}
      </div>

      <section className="rp-sec" aria-label="Next 72 hours">
        <div className="rp-sec-head"><h3>NEXT 72 HOURS</h3><span className="rp-mono">Tap an hour</span></div>
        <div className="rp-chart">
          <div className="rp-ticks" aria-hidden="true">
            {r.hours.map((h, i) => h.dayStart ? <div key={h.t} className="rp-tick" style={{ left: `${(i / n) * 100}%` }}><span>{dayWord(h.t).split(" ")[0].toUpperCase()}</span></div> : null)}
          </div>
          <div className="rp-bars">
            {r.hours.map((h) => {
              const on = h.i === r.idx;
              return (
                <button key={h.t} type="button" aria-pressed={on} aria-label={`${dayWord(h.t)} ${hourWord(h.t)}: ${big(h.ft, unit)} ${u}, ${h.score >= 60 ? "Good" : h.score >= 30 ? "Fair" : "Poor"}`} onClick={() => onPickTime(h.t)}>
                  {h.spreadFt != null && <span className="rp-cap" style={{ height: `${(Math.min(h.spreadFt, h.ft + 2) / maxFt) * 100}%` }} />}
                  <span className="rp-bar" style={{ height: `${Math.max(2, (h.ft / maxFt) * 100)}%`, background: on ? "#EAF2F5" : barColor(h.score) }} />
                </button>
              );
            })}
          </div>
          <div className="rp-winds" aria-hidden="true">
            {r.hours.map((h, i) => (i % 3 === 0 ? <span key={h.t}>{h.windFrom != null && <Arrow deg={(h.windFrom + 180) % 360} color={WIND_REL_COLOR[h.rel]} />}</span> : null))}
          </div>
          {tidePath && <svg className="rp-tide" viewBox="0 0 1000 30" preserveAspectRatio="none" aria-hidden="true"><path d={tidePath} fill="none" stroke="#5E8FA3" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg>}
          <div className="rp-legend rp-mono">
            <span><i style={{ background: BAR_GOOD }} />GOOD</span><span><i style={{ background: BAR_FAIR }} />FAIR</span><span><i style={{ background: BAR_POOR }} />POOR</span>
            {r.hours.some((h) => h.spreadFt != null) && <span><i className="rp-whisker" style={{ background: "rgba(234,242,245,.45)" }} />MODEL SPREAD</span>}<span>ARROWS = WIND</span><span>LINE = TIDE</span>
          </div>
        </div>
      </section>

      {r.trains.length > 0 && <section className="rp-sec" aria-label="Swell at the break">
        <h3>SWELL AT THE BREAK</h3>
        <div className="rp-table">
          <div className="rp-tr rp-th rp-mono"><span /><span>TRAIN</span><span>HEIGHT</span><span>PERIOD</span><span>FROM</span></div>
          {r.trains.map((s, i) => {
            const col = s.kind === "swell" ? "#5CC8E6" : "#A99BF2";
            return (
              <div key={i} className="rp-tr">
                <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${(s.dp + 180) % 360}deg)` }}><path d="M12 2v18M6 14l6 6 6-6" fill="none" stroke={col} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <div><b>{s.kind === "swell" ? "Swell" : "Wind sea"}{s.primary ? " · primary" : ""}</b><span className="rp-share"><i style={{ width: `${Math.round(s.share * 100)}%`, background: col }} /></span></div>
                <span className="rp-num">{h1(s.ft, unit)}<small> {u}</small></span>
                <span className="rp-num">{Math.round(s.tp)}<small> s</small></span>
                <span className="rp-dir">{s.dir}</span>
              </div>
            );
          })}
        </div>
        <p className="rp-foot rp-mono">BAR = SHARE OF WAVE ENERGY (H²·T)</p>
      </section>}

      <div className="rp-pair">
        <div className="rp-card">
          <span className="rp-k">WIND</span>
          {r.wind ? <>
            <div className="rp-card-big"><Arrow deg={(r.wind.from + 180) % 360} color={r.wind.color} size={26} /><b>{r.wind.kts}</b><small>kt</small></div>
            <span className="rp-card-word" style={{ color: r.wind.color }}>{r.wind.relWord}</span>
            <span className="rp-mono rp-card-sub">{r.wind.dir}{r.wind.gust ? ` · gusts ${r.wind.gust} kt` : ""}</span>
          </> : <span className="rp-card-word">No wind data</span>}
        </div>
        <div className="rp-card">
          <span className="rp-k">TIDE</span>
          {r.tide ? <>
            <div className="rp-card-big"><b>{h1(r.tide.ft, unit)}</b><small>{u}</small></div>
            <span className="rp-card-word">{r.tide.rising ? "Rising" : "Falling"}</span>
            {r.tide.next && <span className="rp-mono rp-card-sub">{r.tide.next.type === "H" ? "High" : "Low"} {hourWord(r.tide.next.t)} · {h1(r.tide.next.ft, unit)} {u}</span>}
          </> : <span className="rp-card-word">No tide data</span>}
        </div>
      </div>

      <section className="rp-sec" aria-label={`Why it scores ${r.score}`}>
        <h3>WHY IT SCORES {r.score}</h3>
        {r.why.map((y) => (
          <div key={y.label} className="rp-why">
            <span>{y.label}</span>
            <span className="rp-track"><i style={{ width: `${Math.max(4, y.v * 100)}%`, background: y.bar }} /></span>
            <span className="rp-mono" style={{ color: y.color }}>{y.word}</span>
          </div>
        ))}
      </section>

      {r.days.length > 0 && <section className="rp-sec" aria-label="This week">
        <h3>THIS WEEK · BEST DAYLIGHT HOUR</h3>
        {r.days.map((d) => {
          const c = d.score >= 60 ? BAR_GOOD : d.score >= 30 ? BAR_FAIR : "#7C8A94";
          return (
            <button key={d.key} type="button" className="rp-day" aria-pressed={Math.abs(d.t - r.t) < 1800_000} onClick={() => onPickTime(d.t)}
              aria-label={`${d.label} best at ${hourWord(d.t)}: ${big(d.ft, unit)} ${u}, ${d.score >= 60 ? "Good" : d.score >= 30 ? "Fair" : "Poor"}`}>
              <span><b>{d.label}</b><span className="rp-mono">{hourWord(d.t)}</span></span>
              <span className="rp-day-mid"><span style={{ color: c }}><i style={{ background: c }} />{d.score >= 60 ? "Good" : d.score >= 30 ? "Fair" : "Poor"}</span><span className="rp-mono">{d.detail}</span></span>
              <span className="rp-num rp-day-ft">{big(d.ft, unit)}{d.ft >= 0.5 && <small> {u}</small>}</span>
            </button>
          );
        })}
      </section>}

      {(r.rip || r.breaker || water) && <section className="rp-sec" aria-label="In the water">
        <h3>IN THE WATER</h3>
        <div className="rp-water">
          {r.rip && <div><span className="rp-k">RIP CURRENT</span><b style={{ color: r.rip.color }}>{ripNote}</b></div>}
          {r.breaker && <div><span className="rp-k">BREAKER</span><b>{r.breaker}</b></div>}
          {water && <div><span className="rp-k">WATER</span><b>{water.replace(/^Water\s*/, "")}</b></div>}
        </div>
        {r.nearshore && <p className="rp-foot rp-mono">NWS NEARSHORE MODEL AT {r.nearshore.contour.toUpperCase()}: {h1(r.nearshore.ft, unit)} {u.toUpperCase()}{r.nearshore.tp ? ` · ${Math.round(r.nearshore.tp)} S` : ""}</p>}
      </section>}

      <p className="rp-sources rp-mono">{r.sources.join(" · ").toUpperCase()}</p>
    </div>
  );
}
