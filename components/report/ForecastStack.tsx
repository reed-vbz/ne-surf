"use client";
/**
 * The stacked graphs of the split view (Reed's pick, option 1 of the 2026-11-30 layout review): rating, surf height with the
 * model spread, swell, wind and tide as rows on ONE time axis, so every hour reads straight down a column. A tap on a column
 * sets the page's one clock; a white cursor marks that hour through every row. Numbers come from lib/report.ts (ReportHour).
 */
import { useCallback, useRef, useState, type CSSProperties } from "react";
import { compass16, dayWord, hourWord, WIND_REL_COLOR, type ReportHour } from "@/lib/report";
import type { Unit } from "@/lib/units";

const GOOD = "#3FE08A", FAIR = "#FFC247", POOR = "#5B6B74", M_FT = 3.28084;
const tierColor = (s: number) => (s >= 60 ? GOOD : s >= 30 ? FAIR : POOR);
const tierWord = (s: number) => (s >= 60 ? "Good" : s >= 30 ? "Fair" : "Poor");
const hourShort = (h: number) => (h === 12 ? "noon" : h === 0 ? "12am" : h < 12 ? `${h}am` : `${h - 12}pm`);

export default function ForecastStack({ hours, idx, unit, onPickTime, compact = false, before = 0, after = 0 }: {
  hours: ReportHour[]; /** the selected point's index (ReportHour.i) */ idx: number; unit: Unit; onPickTime: (t: number) => void;
  /** a phone: shorter rows, a narrower label gutter */ compact?: boolean;
  /** empty hour slots before and after, so a part day keeps a whole day's column width */ before?: number; after?: number;
}) {
  const n = hours.length, N = n + before + after;
  // swell and wind are labelled every 3 hours where a label has 30 px, else every 6: the plot's own width decides
  const [plotW, setPlotW] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const plotRef = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect(); ro.current = null;
    if (!el) return;
    ro.current = new ResizeObserver(() => setPlotW(el.clientWidth)); ro.current.observe(el); setPlotW(el.clientWidth);
  }, []);
  if (!n) return null;
  const every = plotW && (plotW / N) * 3 < 30 ? 6 : 3;
  const k = unit === "m" ? 1 / M_FT : 1, u = unit === "m" ? "m" : "ft";
  const top = Math.max(...hours.map((h) => h.faceRange?.hi ?? h.ft), 4);
  const maxFt = Math.ceil((top * 1.08) / 2) * 2;                       // the axis ends on an even foot above the tallest whisker
  const ticks = [maxFt * 0.25, maxFt * 0.5, maxFt * 0.75];
  const x = (i: number) => `${((i + before) / N) * 100}%`, w = `${100 / N}%`, mid = (i: number) => `${((i + before + 0.5) / N) * 100}%`;
  const sel = hours.findIndex((h) => h.i === idx);
  const tides = hours.map((h) => h.tideM).filter((v): v is number => v != null);
  const tmin = Math.min(...tides, 0), tmax = Math.max(...tides, 1), ty = (m: number) => 40 - ((m - tmin) / (tmax - tmin || 1)) * 34;
  const tidePts = hours.map((h, i) => (h.tideM == null ? null : `${(((i + before + 0.5) / N) * 1000).toFixed(1)},${ty(h.tideM).toFixed(1)}`)).filter(Boolean).join(" ");
  const turns = hours.map((h, i) => {
    const a = hours[i - 1]?.tideM, b = h.tideM, c = hours[i + 1]?.tideM;
    if (a == null || b == null || c == null) return null;
    return b >= a && b > c ? { i, type: "H", v: b } : b <= a && b < c ? { i, type: "L", v: b } : null;
  }).filter((v): v is { i: number; type: string; v: number } => !!v);
  const labelHours = N > 36 ? 6 : 3;
  const dayStarts = hours.map((h, i) => ({ h, i })).filter(({ h, i }) => i === 0 || h.dayStart);

  return (
    <div className="fs" data-compact={compact ? "" : undefined} style={{ "--fs-n": N } as CSSProperties}>
      <div className="fs-plot" ref={plotRef}>
        <div className="fs-bg" aria-hidden="true">
          {hours.map((h, i) => (h.light ? null : <i key={h.t} className="fs-night" style={{ left: x(i), width: w }} />))}
          {dayStarts.map(({ h, i }) => (i > 0 ? <i key={h.t} className="fs-daysep" style={{ left: x(i) }} /> : null))}
        </div>

        <div className="fs-head" aria-hidden="true">
          {dayStarts.map(({ h, i }, j) => { const end = dayStarts[j + 1]?.i ?? n; return end - i >= 5 ? <span key={h.t} className="fs-day" style={{ left: x(i) }}>{dayWord(h.t).toUpperCase()}</span> : null; })}
          {hours.map((h, i) => (h.hour % labelHours === 0 && h.hour !== 0 && (sel < 0 || Math.abs(i - sel) > (N > 36 || compact ? 4 : 2)) ? <span key={h.t} className="fs-hr" style={{ left: mid(i) }}>{hourShort(h.hour)}</span> : null))}
        </div>

        <div className="fs-row fs-rating"><span className="fs-lab">Rating</span>
          {hours.map((h, i) => <i key={h.t} style={{ left: x(i), width: w, background: tierColor(h.score) }} />)}
        </div>

        <div className="fs-row fs-surf"><span className="fs-lab">Surf</span>
          {ticks.map((v) => <span key={v} className="fs-grid" style={{ bottom: `${(v / maxFt) * 100}%` }}><em>{+(v * k).toFixed(1)} {u}</em></span>)}
          {hours.map((h, i) => {
            const on = i === sel, lo = h.faceRange?.lo ?? h.ft, hi = Math.min(maxFt, h.faceRange?.hi ?? h.ft);
            return (
              <span key={h.t} className="fs-col" style={{ left: x(i), width: w }}>
                <i className="fs-bar" style={{ height: `${Math.max(1.5, (h.ft / maxFt) * 100)}%`, background: on ? "#EAF2F5" : tierColor(h.score), opacity: h.light || on ? 1 : 0.7 }} />
                {h.faceRange && h.faceRange.hi > h.faceRange.lo && <i className="fs-whisk" style={{ bottom: `${(lo / maxFt) * 100}%`, height: `${((hi - lo) / maxFt) * 100}%` }} />}
              </span>
            );
          })}
        </div>

        <div className="fs-row fs-swell"><span className="fs-lab">Swell<small>period · {u}</small></span>
          {hours.map((h, i) => (h.hour % every === 0 && h.tp != null && h.swellFt != null
            ? <span key={h.t} className="fs-cell" style={{ left: mid(i) }}><b style={{ color: h.tp >= 8 ? "#5CC8E6" : "#C5D2D9" }}>{Math.round(h.tp)}s</b><small>{(h.swellFt * k).toFixed(1)}</small></span> : null))}
        </div>

        <div className="fs-row fs-wind"><span className="fs-lab">Wind<small>kt</small></span>
          {hours.map((h, i) => (h.hour % every === 0 && h.windKts != null && h.windFrom != null
            ? <span key={h.t} className="fs-cell" style={{ left: mid(i) }}>
                <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${(h.windFrom + 180) % 360}deg)` }}><path d="M12 3l6 16-6-4-6 4z" fill={WIND_REL_COLOR[h.rel]} /></svg>
                <b style={{ color: WIND_REL_COLOR[h.rel] }}>{Math.round(h.windKts)}</b>
              </span> : null))}
        </div>

        <div className="fs-row fs-tide"><span className="fs-lab">Tide<small>{u}</small></span>
          {tidePts && <svg viewBox="0 0 1000 44" preserveAspectRatio="none" aria-hidden="true">
            <polygon points={`${tidePts.split(" ")[0].split(",")[0]},44 ${tidePts} ${tidePts.split(" ").slice(-1)[0].split(",")[0]},44`} fill="rgba(92,200,230,.14)" />
            <polyline points={tidePts} fill="none" stroke="#5CC8E6" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
          </svg>}
          {turns.map((t) => (t.i > 0 && t.i < n - 1 ? <span key={t.i} className="fs-turn" data-type={t.type} style={{ left: mid(t.i) }}>{t.type} {(t.v * M_FT * k).toFixed(1).replace(/^-(0\.0)$/, "$1")}</span> : null))}
          {!tidePts && <span className="fs-none">No tide data</span>}
        </div>

        {sel >= 0 && <div className="fs-cursor" style={{ left: mid(sel) }} aria-hidden="true"><span>{dayWord(hours[sel].t).split(" ")[0]} {hourWord(hours[sel].t)}</span></div>}

        {/* one button per hour over the whole column: the time control */}
        <div className="fs-hit">
          {hours.map((h, i) => <button key={h.t} type="button" aria-pressed={i === sel} style={{ left: x(i), width: w }} onClick={() => onPickTime(h.t)}
            aria-label={`${dayWord(h.t)} ${hourWord(h.t)}: ${(h.ft * k).toFixed(1)} ${u}, ${tierWord(h.score)}${h.windKts != null && h.windFrom != null ? `, wind ${Math.round(h.windKts)} kt ${compass16(h.windFrom)}` : ""}`} />)}
        </div>
      </div>
    </div>
  );
}
