"use client";
/**
 * The spot forecast drawer: bottom sheet on phones, docked right from 744 px up. One surface with three tabs, so the charts
 * that used to be a second row of panels along the bottom share this slot (2026-10-12 critique: one surface at a time).
 *   24-Hour  SVG sparklines for face height, swell period, wind (speed + direction arrows) and the tide curve. Tapping or
 *            dragging across them (or the arrow keys) picks an hour; the page moves the knob and swaps the map's fields.
 *   7-Day    one row per day: rating, size, swell, wind.
 *   Charts   swell radar, buoy spectra and the map legend (page.tsx hands them in).
 * The header carries the break's name, a star (favourite), share, and the rating as one chip with its score.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { faceLabel, heightLabel } from "@/lib/display";
import { pickHour } from "@/lib/hourly";
import { M_TO_FT } from "@/lib/timeline";
import { TIER, TIER_WORD, type Tier } from "@/lib/colors";
import type { HourPoint } from "@/lib/hourly";
import type { Unit } from "@/lib/units";
import WaveAvatar, { type WindLabel } from "./WaveAvatar";
import CamMark from "./CamMark";

export type DrawerTab = "hourly" | "daily" | "charts";
export interface DayRow { key: string; label: string; tier: Tier; range: string; period: string; wind: string; active: boolean }
interface Props {
  open: boolean; onClose: () => void; spotName: string; tier: Tier; score: number | null; dayLabel: string;
  hours: HourPoint[]; tide: { series: Array<{ t: number; v: number }>; hilo: Array<{ t: number; v: number; type: "H" | "L" }> };
  activeTime: number | null; onPickTime: (t: number | null) => void; days: DayRow[]; onPickDay: (i: number) => void;
  windAt: (h: HourPoint) => WindLabel;
  /** time (UTC ms) the map is showing when no hour is picked */
  defaultTime: number | null;
  tab: DrawerTab; onTab: (t: DrawerTab) => void;
  /** the Charts tab (swell radar, spectra, legend) */
  charts?: ReactNode;
  unit: Unit;
  starred: boolean; onStar: () => void; onShare: () => void;
  /** live webcams at the break (0 = none); the mark opens the map's viewer */
  cams?: number; onCams?: () => void;
  /** the break report (components/report/BreakReport.tsx): when given, it is the Forecast tab in place of 24-Hour and 7-Day */
  report?: ReactNode;
}
const compass = (d: number) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round(d / 22.5) % 16];
const PAD = 4;   // chart inset: room for the end arrows and the picked-hour dot
const path = (pts: Array<[number, number]>) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const label: React.CSSProperties = { fontSize: 12, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", color: "#9fb1bc" };
/** "5 PM", as the top widget words an hour; the chart axis keeps the compact tick() form */
const hourWord = (h: number) => (h === 0 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} AM` : `${h - 12} PM`);
const tick = (h: number) => (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`);
/** station metres in the viewer's unit, one decimal, never "-0.0" */
const tideLabel = (m: number, unit: Unit) => heightLabel(((Math.round(m * M_TO_FT * 10) / 10) || 0), unit);

const Star = ({ on }: { on: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill={on ? "#FFC247" : "none"} stroke={on ? "#FFC247" : "currentColor"} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3.2 L14.8 9 L21.2 9.8 L16.6 14.3 L17.7 20.6 L12 17.6 L6.3 20.6 L7.4 14.3 L2.8 9.8 L9.2 9 Z" />
  </svg>
);
const Share = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3 v12" /><path d="M8 7 l4 -4 4 4" /><path d="M5 12 v7 a2 2 0 0 0 2 2 h10 a2 2 0 0 0 2 -2 v-7" />
  </svg>
);

/** One chart row; the svg is drawn at its real width (w). `max` is the day's peak, set quietly beside the title so it never
 *  reads as a second current value and never sits on the line. */
function Row({ title, value, max, w, h = 54, children }: { title: string; value: string; max?: string; w: number; h?: number; children: ReactNode }) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={label}>{title}{max && <span style={{ marginLeft: 8, fontWeight: 500, letterSpacing: 0, textTransform: "none", color: "#8ea2ad" }}>{max}</span>}</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#e8eef2", whiteSpace: "nowrap" }}>{value}</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} style={{ display: "block" }}>{children}</svg>
    </div>
  );
}

export default function ForecastDrawer({ open, onClose, spotName, tier, score, dayLabel, hours, tide, activeTime, onPickTime, days, onPickDay, windAt, defaultTime, tab, onTab, charts, unit, starred, onStar, onShare, cams = 0, onCams, report }: Props) {
  // One viewBox unit is one pixel of the body, so a wide sheet stretches the lines and never scales the text.
  const bodyRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(320);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const drag = useRef<{ x: number; moved: boolean } | null>(null), lastPick = useRef(0);

  const cur = pickHour(hours, activeTime, defaultTime);
  const peakFace = Math.max(0, ...hours.map((p) => p.faceFt)), peakTp = Math.max(0, ...hours.map((p) => p.tp ?? 0)), peakWind = Math.max(0, ...hours.map((p) => p.windKts ?? 0));
  const maxFace = Math.max(3, peakFace) * 1.15, maxTp = Math.max(10, peakTp) * 1.1, maxWind = Math.max(15, peakWind) * 1.1;
  const yFace = (ft: number) => 54 - (ft / maxFace) * 50;
  const X0 = PAD, X1 = W - PAD;
  const t0 = hours[0]?.t ?? 0, t1 = hours[hours.length - 1]?.t ?? 1;
  const xT = (t: number) => X0 + ((t - t0) / Math.max(1, t1 - t0)) * (X1 - X0);
  const anchor = (x: number) => (x < X0 + 12 ? "start" : x > X1 - 12 ? "end" : "middle");
  // The station series covers the whole local day; clip it to the forecast hours so it lines up with the rows above.
  const tideIn = tide.series.filter((s) => s.t >= t0 && s.t <= t1), hiloIn = tide.hilo.filter((x) => x.t >= t0 && x.t <= t1);
  const tv = tideIn.map((s) => s.v); const tMin = Math.min(0, ...tv), tMax = Math.max(1, ...tv);
  const yTide = (v: number) => 40 - ((v - tMin) / (tMax - tMin)) * 34;
  const cursor = (h: number) => cur ? <line x1={xT(cur.t)} x2={xT(cur.t)} y1={0} y2={h} stroke="#ffffff" strokeOpacity={0.5} strokeDasharray="2 3" /> : null;
  const ticks = hours.filter((p, i) => p.hour % 6 === 0 || (i === 0 && p.hour % 6 <= 3) || (i === hours.length - 1 && p.hour % 6 >= 3));

  // Tap, or drag sideways, to pick the hour. A vertical swipe scrolls the sheet instead: the browser cancels the pointer.
  const hourAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = t0 + ((e.clientX - e.currentTarget.getBoundingClientRect().left - X0) / Math.max(1, X1 - X0)) * (t1 - t0);
    return hours.reduce((b, p) => (Math.abs(p.t - t) < Math.abs(b.t - t) ? p : b)).t;
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => { drag.current = { x: e.clientX, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || (!d.moved && Math.abs(e.clientX - d.x) < 6)) return;
    d.moved = true;
    if (performance.now() - lastPick.current > 140) { lastPick.current = performance.now(); onPickTime(hourAt(e)); }
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => { if (drag.current) onPickTime(hourAt(e)); drag.current = null; };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = Math.max(0, hours.findIndex((p) => p.t === cur?.t)) + (e.key === "ArrowLeft" ? -1 : 1);
    onPickTime(hours[Math.min(hours.length - 1, Math.max(0, i))].t);
  };
  const curTier: Tier = cur ? cur.tier : tier;
  const curScore = cur ? Math.round(cur.score) : score;
  const iconBtn: React.CSSProperties = { flexShrink: 0, width: 32, height: 32, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(255,255,255,.055)", border: "1px solid rgba(255,255,255,.11)", borderRadius: 999, color: "#d6e8f1", cursor: "pointer", padding: 0 };

  return (
    <>
      <style>{`.nesurf-drawer{position:absolute;left:calc(8px + env(safe-area-inset-left));right:calc(8px + env(safe-area-inset-right));bottom:calc(8px + env(safe-area-inset-bottom));top:max(42%, calc(var(--nesurf-top, 107px) + 8px));z-index:8;display:flex;flex-direction:column;overflow:hidden;transform:translateY(${open ? 0 : "calc(100% + 16px + env(safe-area-inset-bottom))"});transition:transform 260ms cubic-bezier(.2,.8,.2,1)}
        @media (min-width:744px){.nesurf-drawer{left:auto;top:calc(var(--nesurf-top, 107px) + 12px);right:calc(12px + env(safe-area-inset-right));bottom:auto;width:min(420px, calc(100vw - 24px - env(safe-area-inset-left) - env(safe-area-inset-right)));
          max-height:calc(100% - var(--nesurf-top, 107px) - 12px - var(--nesurf-dock-h, 16px));   /* as tall as its content, never past the bottom edge */
          transform:translateX(${open ? 0 : "calc(100% + 24px + env(safe-area-inset-right))"})}}
        .nesurf-drawer-body{overflow-y:auto;scrollbar-width:thin;flex:1;min-height:0}
        .nesurf-drawer .nesurf-drawer-tab{position:relative;width:auto;padding:0 11px;height:30px;font-size:11.5px}
        .nesurf-drawer-tab::after{content:"";position:absolute;inset:-7px 0}
        .nesurf-drawer-charts:focus-visible{outline-offset:-1px}
        .nesurf-drawer-icon:hover{background:rgba(255,255,255,.11)!important}
        .nesurf-rating{display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:#9fb1bc}
        .nesurf-rating-chip{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--c);background:color-mix(in srgb,var(--c) 16%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--c) 40%,transparent)}`}</style>
      <section aria-label="Surf forecast" aria-hidden={!open} inert={!open} className="nesurf-drawer nesurf-glass rounded-[20px] p-4 text-white"
        style={{ fontFamily: "'Barlow', system-ui, sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
          <div style={{ minWidth: 0, flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, letterSpacing: ".08em", textTransform: "uppercase", color: "#f2f7fa", overflow: "hidden", textOverflow: "ellipsis" }}>{spotName}</div>
            <div style={{ fontSize: 12, color: "#9fb1bc", letterSpacing: ".04em", textTransform: "uppercase", overflow: "hidden", textOverflow: "ellipsis" }}>{dayLabel}{cur ? ` · ${hourWord(cur.hour)}` : ""}</div>
          </div>
          {cams > 0 && <CamMark count={cams} name={spotName} onClick={onCams} />}
          <button type="button" className="nesurf-drawer-icon hit44" aria-pressed={starred} aria-label={starred ? "Unstar this break" : "Star this break"} title={starred ? "Starred" : "Star"} onClick={onStar} style={iconBtn}><Star on={starred} /></button>
          <button type="button" className="nesurf-drawer-icon hit44" aria-label="Share this forecast" title="Share" onClick={onShare} style={iconBtn}><Share /></button>
          <button type="button" className="hit44" aria-label="Close forecast" onClick={onClose} style={{ ...iconBtn, background: "transparent", border: 0, marginRight: -8 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
          <div role="group" aria-label="Forecast range" style={{ display: "flex", gap: 4 }}>
            {(report ? (["hourly", "charts"] as const) : (["hourly", "daily", "charts"] as const)).map((k) => <button key={k} type="button" className="nesurf-glass-btn nesurf-drawer-tab" aria-pressed={k === "hourly" && report ? tab !== "charts" : tab === k} onClick={() => onTab(k)}>{k === "hourly" ? (report ? "Forecast" : "24-Hour") : k === "daily" ? "7-Day" : "Charts"}</button>)}
          </div>
          {tab !== "charts" && !report && <span className="nesurf-rating" style={{ "--c": TIER[curTier] } as React.CSSProperties}><span className="nesurf-rating-chip">{TIER_WORD[curTier]}</span>{curScore != null && <span>{curScore}<span style={{ color: "#6f818c" }}>/100</span></span>}</span>}
        </div>

        <div ref={bodyRef} className="nesurf-drawer-body" style={{ display: "flex", flexDirection: "column", gap: tab === "hourly" ? 10 : tab === "charts" ? 8 : 4, touchAction: "pan-y" }}>
          {tab === "charts" ? (charts ?? <div style={{ fontSize: 12, color: "#9fb1bc" }}>No charts for this break yet.</div>)
          : report ? report
          : tab === "daily" ? days.map((d, i) => (
            <button key={d.key} onClick={() => onPickDay(i)} style={{ display: "grid", gridTemplateColumns: "58px 18px 1fr auto", alignItems: "center", gap: 8, minHeight: 44, padding: "0 8px", borderRadius: 10, border: 0, cursor: "pointer", textAlign: "left", background: d.active ? "rgba(145,237,255,.14)" : "rgba(255,255,255,.04)", color: "#e8eef2", boxShadow: d.active ? "inset 0 0 0 1px rgba(145,237,255,.45)" : undefined }}>
              <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".04em", textTransform: "uppercase" }}>{d.label}</span>
              <span role="img" aria-label={TIER_WORD[d.tier]} style={{ width: 12, height: 12, borderRadius: 6, background: TIER[d.tier], boxShadow: `0 0 10px ${TIER[d.tier]}88` }} />
              <span style={{ fontSize: 12, fontWeight: 600 }}>{d.range} <span style={{ color: "#9fb1bc" }}>{d.period}</span></span>
              <span style={{ fontSize: 12, color: "#b8c7d1", whiteSpace: "nowrap" }}>{d.wind}</span>
            </button>))
          : hours.length === 0 ? <div style={{ fontSize: 12, color: "#9fb1bc" }}>No hourly data for this day yet.</div> : <>
            {cur && <div style={{ width: "100%", maxWidth: 420, margin: "0 auto", borderRadius: 12, background: "linear-gradient(180deg, rgba(54,121,145,.12), rgba(8,24,39,.75))", border: "1px solid rgba(155,206,219,.12)", overflow: "hidden" }}><WaveAvatar faceFt={cur.faceFt} tpS={cur.tp} wind={windAt(cur)} windKts={cur.windKts} nearshore={cur.nearshore} /></div>}
            <div role="group" tabIndex={0} className="nesurf-drawer-charts" aria-label="Hourly forecast. Left and right arrows change the hour." onKeyDown={onKey}
              onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { drag.current = null; }}
              style={{ display: "flex", flexDirection: "column", gap: 10, cursor: "pointer", borderRadius: 4 }}>
              <Row title="Estimated face height" value={cur ? faceLabel(cur.faceFt, unit) : "—"} max={`max ${faceLabel(peakFace, unit)}`} w={W}>
                <path d={`${path(hours.map((p) => [xT(p.t), yFace(p.faceFt)]))} L${xT(hours[hours.length - 1].t)},54 L${xT(hours[0].t)},54 Z`} fill="#00E5FF" fillOpacity={0.18} />
                <path d={path(hours.map((p) => [xT(p.t), yFace(p.faceFt)]))} fill="none" stroke="#00E5FF" strokeWidth={1.8} strokeLinejoin="round" />
                {cur && <circle cx={xT(cur.t)} cy={yFace(cur.faceFt)} r={3.5} fill="#fff" />}
                {cursor(54)}
              </Row>
              <Row title="Swell period" value={cur?.tp != null ? `${cur.tp.toFixed(0)} s${cur.dp != null ? ` · ${compass(cur.dp)}` : ""}` : "—"} max={peakTp > 0 ? `max ${peakTp.toFixed(0)} s` : undefined} w={W} h={40}>
                <path d={path(hours.filter((p) => p.tp != null).map((p) => [xT(p.t), 40 - ((p.tp ?? 0) / maxTp) * 36]))} fill="none" stroke="#8A2BE2" strokeWidth={1.8} strokeLinejoin="round" />
                {hours.filter((p) => p.tp != null && p.hour % 4 === 2 && p.dp != null).map((p) => <g key={p.iso} transform={`translate(${xT(p.t)},${40 - ((p.tp ?? 0) / maxTp) * 36}) rotate(${(p.dp ?? 0) + 180})`}><path d="M0,-5 L3,2 L0,0.5 L-3,2 Z" fill="#c9a2ff" /></g>)}
                {cursor(40)}
              </Row>
              <Row title="Wind" value={cur?.windKts != null ? `${Math.round(cur.windKts)} kt${cur.windFrom != null ? ` from ${compass(cur.windFrom)}` : ""}` : "—"} max={hours.some((p) => p.windKts != null) ? `max ${Math.round(peakWind)} kt` : undefined} w={W} h={44}>
                <path d={path(hours.filter((p) => p.windKts != null).map((p) => [xT(p.t), 30 - ((p.windKts ?? 0) / maxWind) * 26]))} fill="none" stroke="#64d5cc" strokeWidth={1.6} strokeLinejoin="round" />
                {hours.filter((p) => p.windFrom != null && p.hour % 2 === 0).map((p) => <g key={p.iso} transform={`translate(${xT(p.t)},39) rotate(${(p.windFrom ?? 0) + 180})`}><path d="M0,-4.5 L3,2 L0,0.5 L-3,2 Z" fill={p.t === cur?.t ? "#fff" : "#64d5cc"} /></g>)}
                {cursor(44)}
              </Row>
              <Row title="Tide" value={tide.hilo.length ? tide.hilo.map((x) => `${x.type} ${tideLabel(x.v, unit)}`).join(" · ") : "—"} w={W} h={44}>
                {tideIn.length > 1 && <>
                  <path d={`${path(tideIn.map((s) => [xT(s.t), yTide(s.v)]))} L${xT(tideIn[tideIn.length - 1].t)},44 L${xT(tideIn[0].t)},44 Z`} fill="#4798b7" fillOpacity={0.25} />
                  <path d={path(tideIn.map((s) => [xT(s.t), yTide(s.v)]))} fill="none" stroke="#7fc4e6" strokeWidth={1.6} />
                  {hiloIn.map((x) => <text key={x.t} x={xT(x.t)} y={x.type === "H" ? 9 : 43} fontSize={11} fill="#cfe0ea" textAnchor={anchor(xT(x.t))}>{x.type === "H" ? "▲" : "▼"} {tideLabel(x.v, unit)}</text>)}
                </>}
                {cursor(44)}
              </Row>
              <svg viewBox={`0 0 ${W} 13`} width="100%" height={13} style={{ display: "block" }}>{ticks.map((p) => <text key={p.iso} x={xT(p.t)} y={11} fontSize={11} fill="#9fb1bc" textAnchor={anchor(xT(p.t))}>{tick(p.hour)}</text>)}</svg>
            </div>
          </>}
        </div>
      </section>
    </>
  );
}
