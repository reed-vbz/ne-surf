"use client";
/**
 * The forecast panel of the split view (Reed's pick, option 1 of the 2026-11-30 layout review): the right-hand, solid side of
 * the desktop page. One selected hour drives every number here and on the map: the conditions bar, the sentence, the score's
 * parts, then the stacked graphs (ForecastStack) whose columns are the time control, the week, the swell trains and the water.
 * The numbers are lib/report.ts's, the same ones the phone's break report reads.
 */
import { useMemo, type ReactNode } from "react";
import { roundHeight } from "@/lib/display";
import { buildReport, dayWord, hourWord, type Report } from "@/lib/report";
import type { ForecastPoint } from "@/lib/forecast";
import type { Spot } from "@/lib/quality/types";
import type { TideStation } from "@/lib/cache";
import type { SecondOpinions } from "@/lib/secondOpinions";
import type { Unit } from "@/lib/units";
import ForecastStack from "./ForecastStack";
import "./split.css";

const M_FT = 3.28084;
const h1 = (ft: number, unit: Unit) => (unit === "m" ? ft / M_FT : ft).toFixed(1).replace(/^-(0\.0)$/, "$1");
const big = (ft: number, unit: Unit) => (ft < 0.5 ? "Flat" : String(roundHeight(ft, unit)));
const tierKey = (s: number) => (s >= 60 ? "good" : s >= 30 ? "fair" : "poor");
const tierWord = (s: number) => (s >= 60 ? "Good" : s >= 30 ? "Fair" : "Poor");
const dot = (s: number) => (s >= 60 ? "#3FE08A" : s >= 30 ? "#FFC247" : "#7C8A94");
const clock = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(t));
const Chev = ({ d }: { d: string }) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;

export interface SplitPanelProps {
  name: string; spot: Spot | null; points: ForecastPoint[]; tide: TideStation | null; second: SecondOpinions | null;
  /** the page's clock (UTC ms) */ t: number | null; /** the graphs start here (normally now) */ from: number | null;
  onPickTime: (t: number) => void; unit: Unit; water?: string | null; loading?: boolean;
  starred?: boolean; onStar?: () => void; cams?: number; onCams?: () => void; onShare?: () => void;
  /** the swell radar and the buoy spectra, under the tables */ charts?: ReactNode;
}

export default function SplitPanel({ name, spot, points, tide, second, t, from, onPickTime, unit, water, loading, starred, onStar, cams = 0, onCams, onShare, charts }: SplitPanelProps) {
  const r: Report | null = useMemo(() => (spot ? buildReport(spot, points, t, { tide, second, from, span: 72 }) : null), [spot, points, t, tide, second, from]);
  const u = unit === "m" ? "m" : "ft";
  if (!r || !spot) return <section className="sv sv-panel" aria-label="Forecast"><p className="sv-empty">{loading ? "Loading the forecast…" : "No surf forecast right now."}</p></section>;
  const prev = points[r.idx - 1], next = points[r.idx + 1];
  const sw = r.trains[0] ?? null;
  const bestToday = r.days.find((d) => dayWord(d.t) === dayWord(r.t)) ?? null;
  const waterBits = water ? water.replace(/^Water\s*/, "").split(" · ") : null;

  return (
    <section className="sv sv-panel" aria-label={`${name} forecast`}>
      <div className="sv-hd">
        <h1>{name}</h1>
        <div className="sv-clock" role="group" aria-label="Hour">
          <button type="button" aria-label="Previous hour" disabled={!prev} onClick={() => prev && onPickTime(Date.parse(prev.valid_time))}><Chev d="M15 18l-6-6 6-6" /></button>
          <b>{dayWord(r.t)} · {hourWord(r.t)}</b>
          <button type="button" aria-label="Next hour" disabled={!next} onClick={() => next && onPickTime(Date.parse(next.valid_time))}><Chev d="M9 18l6-6-6-6" /></button>
        </div>
        <span className="sv-hd-sp" />
        {onStar && <button type="button" className="sv-btn" aria-pressed={!!starred} onClick={onStar}><svg width="16" height="16" viewBox="0 0 24 24" fill={starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9 6.8 19.7l1-5.9L3.5 9.7l5.9-.8z" /></svg>{starred ? "Saved" : "Save"}</button>}
        {cams > 0 && onCams && <button type="button" className="sv-btn" onClick={onCams}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="7" width="12" height="10" rx="2" /><path d="M15 11l6-3v8l-6-3z" /></svg>{cams > 1 ? `${cams} cams` : "Cam"}</button>}
        {onShare && <button type="button" className="sv-btn" onClick={onShare}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6" /></svg>Share</button>}
      </div>

      <div className="sv-cond">
        <div>
          <div className="sv-lab">Surf face height</div>
          <div className="sv-big sv-hero">{big(r.ft, unit)}{r.ft >= 0.5 && <small>{u}</small>}<span className="sv-chip" data-tier={tierKey(r.score)}>{r.tierWord}</span></div>
          <div className="sv-sub">{r.spreadFt != null ? <>±{h1(r.spreadFt, unit)} {u} between models{r.confidence ? ` · confidence ${r.confidence}` : ""}</> : "Model spread not available for this hour"}</div>
        </div>
        <div>
          <div className="sv-lab">Swell</div>
          {sw ? <><div className="sv-big">{h1(sw.ft, unit)}<small>{u}</small></div><div className="sv-sub">{Math.round(sw.tp)} s from {sw.dir}</div></> : <div className="sv-sub">No swell data</div>}
        </div>
        <div>
          <div className="sv-lab">Wind</div>
          {r.wind ? <><div className="sv-big">{r.wind.kts}<small>kt</small><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${(r.wind.from + 180) % 360}deg)` }}><path d="M12 3l6 16-6-4-6 4z" fill={r.wind.color} /></svg></div>
            <div className="sv-sub"><b style={{ color: r.wind.color, fontWeight: 600 }}>{r.wind.relWord}</b> · {r.wind.dir}{r.wind.gust ? ` · gusts ${r.wind.gust}` : ""}</div></> : <div className="sv-sub">No wind data</div>}
        </div>
        <div>
          <div className="sv-lab">Tide</div>
          {r.tide ? <><div className="sv-big">{h1(r.tide.ft, unit)}<small>{u}</small></div>
            <div className="sv-sub">{r.tide.rising ? "Rising" : "Falling"}{r.tide.next ? ` · ${r.tide.next.type === "H" ? "high" : "low"} ${clock(r.tide.next.t)}` : ""}</div></> : <div className="sv-sub">No tide data</div>}
        </div>
        <div>
          <div className="sv-lab">Water</div>
          {waterBits ? <><div className="sv-big" style={{ fontSize: 26 }}>{waterBits[0]}</div><div className="sv-sub">{waterBits.slice(1).join(" · ")}</div></> : <div className="sv-sub">No buoy reading</div>}
        </div>
      </div>

      {r.reasons.length > 0 && <p className="sv-say">{r.reasons.join(". ")}.{bestToday && Math.abs(bestToday.t - r.t) > 1800_000 ? <span style={{ color: "var(--dim)" }}> Best daylight hour that day is {hourWord(bestToday.t)}.</span> : null}</p>}
      <div className="sv-why"><span className="sv-lab">Score {r.score}/100</span>{r.why.map((y) => <span key={y.label}><i style={{ background: y.bar }} />{y.label} <b>{y.word.toLowerCase()}</b></span>)}</div>

      <div className="sv-sec"><ForecastStack hours={r.hours} idx={r.idx} unit={unit} onPickTime={onPickTime} /></div>

      {r.days.length > 0 && <>
        <div className="sv-lab sv-h">This week · best daylight hour</div>
        <div className="sv-wk">
          {r.days.map((d) => (
            <button key={d.key} type="button" aria-pressed={Math.abs(d.t - r.t) < 1800_000} onClick={() => onPickTime(d.t)} aria-label={`${d.label}, best at ${hourWord(d.t)}: ${big(d.ft, unit)} ${u}, ${tierWord(d.score)}`}>
              <span className="sv-lab" style={{ fontSize: 10 }}>{d.label}</span>
              <span className="sv-wk-n"><b>{big(d.ft, unit)}</b>{d.ft >= 0.5 && <span>{u}</span>}<i style={{ background: dot(d.score) }} /></span>
              <small>{tierWord(d.score)} · {hourWord(d.t)}</small>
            </button>
          ))}
        </div>
      </>}

      <div className="sv-two">
        {r.trains.length > 0 && <div>
          <div className="sv-lab sv-h">Swell at the break</div>
          <div className="sv-tr sv-th"><span>Train</span><span>Height</span><span>Period</span><span>From</span></div>
          {r.trains.map((s, i) => <div key={i} className="sv-tr"><span>{s.kind === "swell" ? "Swell" : "Wind sea"}{s.primary ? " · primary" : ""} <span style={{ color: "var(--faint)", fontFamily: "inherit" }}>{Math.round(s.share * 100)}% of energy</span></span><span>{h1(s.ft, unit)} {u}</span><span>{Math.round(s.tp)} s</span><span>{s.dir}</span></div>)}
        </div>}
        {(r.rip || r.breaker || r.nearshore) && <div>
          <div className="sv-lab sv-h">In the water</div>
          {r.rip && <div className="sv-kv"><span>Rip current</span><b style={{ color: r.rip.color }}>{r.rip.word} · {r.rip.pct}%</b></div>}
          {r.breaker && <div className="sv-kv"><span>Breaker</span><b>{r.breaker}</b></div>}
          {r.nearshore && <div className="sv-kv"><span>NWS nearshore model, {r.nearshore.contour}</span><b>{h1(r.nearshore.ft, unit)} {u}{r.nearshore.tp ? ` · ${Math.round(r.nearshore.tp)} s` : ""}</b></div>}
        </div>}
      </div>

      {charts && <><div className="sv-lab sv-h">Charts</div><div className="sv-charts">{charts}</div></>}
      <p className="sv-src">{r.sources.join(" · ")}</p>
    </section>
  );
}
