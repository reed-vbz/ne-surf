"use client";
/**
 * The hourly surf graph at the top of the app: glass on black. One column per forecast hour for the selected (or hotspot)
 * break: bars = estimated surf face height, coloured by rating; cyan line = model swell height (deep water, the spot's
 * WW3 cell); yellow dots = the spot's buoy, observed live; swell period + direction and wind (coloured by how it hits
 * the beach) in rows above and below; tide as a faint band; night shaded from real sunrise/sunset.
 * Hovering reads an hour out; clicking or dragging moves the map to that hour; arrow keys step hours.
 * No backdrop-filter: the "glass" is gradient, hairline and inset light on a near-black band (a blur over the animating
 * map re-renders every frame).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { TIER, TIER_WORD, WIND_ALIGN } from "@/lib/colors";
import { faceLabel } from "@/lib/display";
import type { TimelineDay, TimelineHour, WindLabel } from "@/lib/timeline";

export interface BuoyTrace { id: string; name: string; km: number; obs: Array<{ t: number; hsFt: number; tp: number | null; dir: number | null }> }
interface Props {
  spotName: string;
  hours: TimelineHour[]; days: TimelineDay[]; selectedDay: number;
  activeTime: number | null; now: number; buoy: BuoyTrace | null;
  onPickTime: (t: number) => void; onPickDay: (i: number) => void;
}

const DAY_H = 30, DIR_H = 18, WIND_H = 20, AXIS_H = 13;
const compass = (d: number) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false });
const localHour = (t: number) => Number(hourFmt.format(new Date(t))) % 24;
const whenFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric" });
const BAR = { green: ["#6dffa8", "#1f9d5a"], moderate: ["#ffd9a8", "#c98f4f"], poor: ["#aab4bb", "#4f5b63"] } as const;
const windColor = (l: WindLabel) => (l === "offshore" || l === "cross-off" || l === "glassy" ? WIND_ALIGN.offshore : l === "cross" ? WIND_ALIGN.cross : l === "cross-on" || l === "onshore" ? WIND_ALIGN.onshore : WIND_ALIGN.light);
const windWord = (l: WindLabel) => (l === "cross-off" ? "cross-offshore" : l === "cross-on" ? "cross-onshore" : l === "unknown" ? "" : l);
const niceMax = (v: number) => { const steps = [3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40]; return steps.find((s) => s >= v) ?? Math.ceil(v / 10) * 10; };
/** dark outline under a label drawn over the bars, so it reads on any bar, line or dot */
const HALO = { paintOrder: "stroke", stroke: "#05080b", strokeWidth: 3, strokeLinejoin: "round" } as const;
/** does a day chip hold its name and its size? (Barlow 11 px: ~6.3 px a character in the bold name, ~5 px in the size) */
const chipFits = (w: number, name: string, size: string) => w > 24 + 6.3 * name.length + 5 * size.length;
/** which edges of the scroller have more graph beyond them: "", "l", "r" or "lr" */
const edgesOf = (el: HTMLElement) => `${el.scrollLeft > 1 ? "l" : ""}${el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? "r" : ""}`;
const edgeMask = (e: string) => (e ? `linear-gradient(90deg,${e.includes("l") ? "transparent,#000 28px" : "#000"},${e.includes("r") ? "#000 calc(100% - 28px),transparent" : "#000"})` : undefined);

export function readout(h: TimelineHour): string {
  const parts = [`${whenFmt.format(new Date(h.t)).replace(",", "")}`,
    `Surf ${faceLabel(h.faceFt).toLowerCase()} (${TIER_WORD[h.tier]})`];
  if (h.swellFt != null) parts.push(`Swell ${h.swellFt.toFixed(1)} ft${h.tp != null ? ` @ ${h.tp.toFixed(0)} s` : ""}${h.dp != null ? ` from ${compass(h.dp)}` : ""}`);
  parts.push(h.windKts != null && h.windFrom != null ? `Wind ${Math.round(h.windKts)}${h.gustKts != null && Math.round(h.gustKts) > Math.round(h.windKts) ? `–${Math.round(h.gustKts)}` : ""} kt ${compass(h.windFrom)}${windWord(h.windLabel) ? ` ${windWord(h.windLabel)}` : ""}` : "Wind n/a");
  if (h.tideFt != null) parts.push(`Tide ${h.tideFt.toFixed(1)} ft${h.tidePhase === "rising" ? " ↑" : h.tidePhase === "falling" ? " ↓" : ""}`);
  return parts.join(" · ");
}

export default function SwellTimeline({ spotName, hours, days, selectedDay, activeTime, now, buoy, onPickTime, onPickDay }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [plotH, setPlotH] = useState(88);
  const [edges, setEdges] = useState("");
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    // plot height follows the window: the graph never takes more than about a third of a short screen
    const ro = new ResizeObserver(() => { setWidth(el.clientWidth); setPlotH(window.innerHeight < 760 ? 56 : el.clientWidth < 600 ? 74 : 88); });
    ro.observe(el); return () => ro.disconnect();
  }, []);

  const t0 = days[0]?.start ?? hours[0]?.t ?? 0, t1 = days.at(-1)?.end ?? (hours.at(-1)?.t ?? 0) + 3_600_000;
  const nH = Math.max(1, Math.round((t1 - t0) / 3_600_000));
  const pph = width ? (width < 600 ? Math.max(7, width / nH) : width / nH) : 7;   // px per hour: the week fits from 600 px up, phones scroll
  const W = Math.max(width, pph * nH);
  const xOf = (t: number) => ((t - t0) / 3_600_000) * pph;
  const inRange = useMemo(() => hours.filter((h) => h.t >= t0 && h.t < t1), [hours, t0, t1]);
  const obs = useMemo(() => (buoy?.obs ?? []).filter((o) => o.t >= t0 && o.t <= Math.min(t1, now)), [buoy, t0, t1, now]);
  const yMax = niceMax(Math.max(3, ...inRange.map((h) => Math.max(h.faceFt, h.swellFt ?? 0)), ...obs.map((o) => o.hsFt)) * 1.08);
  const top = DAY_H + DIR_H, base = top + plotH;
  const yOf = (ft: number) => base - (Math.max(0, ft) / yMax) * plotH;
  const H = base + WIND_H + AXIS_H;
  const grid = [yMax / 2, yMax].map((v) => Math.round(v));

  // tide: its own scale in the lower 40 % of the plot
  const tides = inRange.filter((h) => h.tideFt != null);
  const tLo = Math.min(...tides.map((h) => h.tideFt!)), tHi = Math.max(...tides.map((h) => h.tideFt!));
  const yTide = (ft: number) => base - 2 - ((ft - tLo) / Math.max(0.5, tHi - tLo)) * plotH * 0.4;
  const tidePath = tides.length > 1 ? `M${xOf(tides[0].t) + pph / 2},${base} ` + tides.map((h) => `L${(xOf(h.t) + pph / 2).toFixed(1)},${yTide(h.tideFt!).toFixed(1)}`).join(" ") + ` L${xOf(tides.at(-1)!.t) + pph / 2},${base} Z` : "";
  // model swell height line, broken where data is missing
  const swellPath = inRange.reduce((d, h, i) => { if (h.swellFt == null) return d; const prev = inRange[i - 1]; return d + `${prev && prev.swellFt != null && h.t - prev.t <= 3_600_000 ? "L" : "M"}${(xOf(h.t) + pph / 2).toFixed(1)},${yOf(h.swellFt).toFixed(1)} `; }, "");
  // night shading from each hour's daylight flag
  const nights: Array<[number, number]> = [];
  for (const h of inRange) if (!h.daylight) { const last = nights.at(-1); if (last && Math.abs(last[1] - xOf(h.t)) < 0.5) last[1] = xOf(h.t) + pph; else nights.push([xOf(h.t), xOf(h.t) + pph]); }
  const labelEvery = Math.max(1, Math.ceil(30 / pph));   // an arrow + label needs ~30 px
  // every 12 h when even 6 h is too tight for an arrow and its number (a tablet fitting the whole week)
  const step = [1, 2, 3, 6].find((s) => s >= labelEvery) ?? (pph * 6 >= 26 ? 6 : 12);
  const tickStep = pph * 6 >= 20 ? 6 : 12;

  const sel = activeTime ?? null;
  const shown = inRange.find((h) => h.t === (hover ?? sel)) ?? inRange.find((h) => h.t === sel) ?? null;
  const pickAt = (clientX: number) => {
    const el = scroller.current; if (!el) return null;
    const x = clientX - el.getBoundingClientRect().left + el.scrollLeft;
    const t = t0 + Math.floor(x / pph) * 3_600_000;
    return inRange.find((h) => h.t === t)?.t ?? null;
  };
  const dragging = useRef(false), lastCommit = useRef(0);
  const onMove = (e: PointerEvent) => {
    const t = pickAt(e.clientX); setHover(t);
    if (dragging.current && t != null && performance.now() - lastCommit.current > 140) { lastCommit.current = performance.now(); onPickTime(t); }
  };
  const onDown = (e: PointerEvent) => { const t = pickAt(e.clientX); if (t == null) return; dragging.current = true; (e.currentTarget as Element).setPointerCapture(e.pointerId); lastCommit.current = performance.now(); onPickTime(t); };
  const onUp = (e: PointerEvent) => { if (!dragging.current) return; dragging.current = false; const t = pickAt(e.clientX); if (t != null) onPickTime(t); };
  const onKey = (e: KeyboardEvent) => {
    const cur = sel ?? inRange.find((h) => h.t >= now)?.t ?? inRange[0]?.t; if (cur == null) return;
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "PageDown" ? 24 : e.key === "PageUp" ? -24 : 0;
    const target = e.key === "Home" ? inRange[0]?.t : e.key === "End" ? inRange.at(-1)?.t : d ? cur + d * 3_600_000 : null;
    if (target == null) return; e.preventDefault();
    const h = inRange.reduce((b, x) => (Math.abs(x.t - target) < Math.abs(b.t - target) ? x : b), inRange[0]); if (h) onPickTime(h.t);
  };
  // keep the selected day in view on phones (the week is wider than the screen)
  const selStart = days[selectedDay]?.start;
  useEffect(() => {
    const el = scroller.current; if (!el || selStart == null || W <= el.clientWidth) return;
    const x = xOf(selStart); if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 60) el.scrollTo({ left: Math.max(0, x - 8), behavior: "smooth" });
  }, [selStart, W, width]);   // eslint-disable-line react-hooks/exhaustive-deps
  // where the week scrolls (phones), fade the edge that has more graph beyond it
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const id = requestAnimationFrame(() => setEdges(edgesOf(el))); return () => cancelAnimationFrame(id);
  }, [W, width]);

  return (
    <div className="nesurf-timeline">
      <div className="nesurf-timeline-head">
        <span className="nesurf-timeline-read" aria-live="polite">{shown ? readout(shown) : "Loading forecast…"}</span>
      </div>
      <div ref={scroller} className="nesurf-timeline-scroll" onScroll={(e) => setEdges(edgesOf(e.currentTarget))} style={{ maskImage: edgeMask(edges) }}>
        {width > 0 && <svg width={W} height={H} role="slider" tabIndex={0} aria-label={`Hourly surf forecast for ${spotName}`} aria-valuemin={0} aria-valuemax={nH - 1}
          aria-valuenow={sel != null ? Math.round((sel - t0) / 3_600_000) : 0} aria-valuetext={shown ? readout(shown) : undefined}
          onPointerMove={onMove} onPointerDown={onDown} onPointerUp={onUp} onPointerLeave={() => { setHover(null); }} onKeyDown={onKey} style={{ display: "block", touchAction: "pan-x" }}>
          <defs>
            {(["green", "moderate", "poor"] as const).map((k) => <linearGradient key={k} id={`bar-${k}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={BAR[k][0]} /><stop offset="1" stopColor={BAR[k][1]} stopOpacity=".55" /></linearGradient>)}
            <linearGradient id="tide-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7fc4e6" stopOpacity=".22" /><stop offset="1" stopColor="#7fc4e6" stopOpacity=".03" /></linearGradient>
          </defs>
          {/* day columns: header chip (click to pick the day), divider, alternating wash */}
          {days.map((d, i) => { const x = xOf(d.start), w = xOf(d.end) - x, on = i === selectedDay;
            // a narrow chip (a part day) drops the date before it drops the size
            const title = [`${d.name} ${d.date}`, d.name].find((t) => chipFits(w, t, d.size)); return (
            <g key={d.key}>
              {i % 2 === 1 && <rect x={x} y={DAY_H} width={w} height={H - DAY_H} fill="#ffffff" opacity=".018" />}
              <g role="button" aria-label={`${d.name} ${d.date}: best surf ${d.size}`} tabIndex={-1} onPointerDown={(e) => { e.stopPropagation(); onPickDay(i); }} style={{ cursor: "pointer" }}>
                <rect x={x + 1} y={2} width={Math.max(0, w - 2)} height={DAY_H - 6} rx={7} fill={on ? "rgba(255,255,255,.10)" : "rgba(255,255,255,.035)"} stroke={on ? "rgba(255,255,255,.35)" : "rgba(255,255,255,.07)"} />
                <rect x={x + 6} y={DAY_H - 7} width={Math.max(0, w - 12)} height={2.5} rx={1.25} fill={TIER[d.tier]} opacity={on ? 1 : 0.6} />
                <text x={x + 8} y={17} fontSize={11} fontWeight={700} letterSpacing=".06em" fill={on ? "#ffffff" : "#aab8c2"}>{title ?? `${d.name} ${d.date}`}</text>
                {title && <text x={x + w - 8} y={17} fontSize={11} fontWeight={600} textAnchor="end" fill={on ? "#ffffff" : "#c9d6de"}>{d.size}</text>}
              </g>
              {i > 0 && <line x1={x} x2={x} y1={DAY_H} y2={H - AXIS_H} stroke="rgba(255,255,255,.14)" />}
            </g>); })}
          {nights.map(([a, b], i) => <rect key={i} x={a} y={top} width={b - a} height={plotH} fill="#000" opacity=".32" />)}
          {grid.map((v) => <line key={v} x1={0} x2={W} y1={yOf(v)} y2={yOf(v)} stroke="rgba(255,255,255,.07)" strokeDasharray="2 4" />)}
          {tidePath && <path d={tidePath} fill="url(#tide-fill)" stroke="rgba(127,196,230,.35)" strokeWidth={0.8} />}
          {/* surf face bars */}
          {inRange.map((h) => { const y = yOf(h.faceFt); return <rect key={h.t} x={xOf(h.t) + 0.6} y={y} width={Math.max(1, pph - 1.2)} height={Math.max(0, base - y)} rx={Math.min(2, pph / 3)}
            fill={`url(#bar-${h.tier})`} opacity={h.t + 3_600_000 < now ? 0.45 : h.daylight ? 0.95 : 0.7} />; })}
          {/* model swell height */}
          {swellPath && <><path d={swellPath} fill="none" stroke="#39e2ff" strokeOpacity=".25" strokeWidth={4} strokeLinejoin="round" /><path d={swellPath} fill="none" stroke="#39e2ff" strokeWidth={1.5} strokeLinejoin="round" /></>}
          {/* live buoy observations */}
          {obs.map((o) => <circle key={o.t} cx={xOf(o.t)} cy={yOf(o.hsFt)} r={2.3} fill="#ffd166" stroke="#1a1204" strokeWidth={0.6} />)}
          {/* height scale, over the data; the top line stays unlabelled (a label there would crowd the period row) */}
          {grid.filter((v) => yOf(v) > top + 14).map((v) => <text key={v} x={4} y={yOf(v) + 10} fontSize={9} fill="#9fb1bc" {...HALO}>{v} ft</text>)}
          {/* swell period + direction row (arrow points where the swell travels) */}
          {inRange.filter((h) => localHour(h.t) % step === 0 && h.dp != null).map((h) => { const cx = xOf(h.t) + pph / 2, cy = DAY_H + 8; return (
            <g key={h.t} opacity={h.t + 3_600_000 < now ? 0.5 : 1}>
              <g transform={`translate(${cx - 7},${cy}) rotate(${h.dp! + 180})`}><path d="M0,-4.5 L3,2.5 L0,1 L-3,2.5 Z" fill="#9ee9ff" /></g>
              {h.tp != null && <text x={cx + 1} y={cy + 3.5} fontSize={9} fill="#cfe8f5">{h.tp.toFixed(0)}s</text>}
            </g>); })}
          {/* wind row: arrow points downwind, colour = how it hits this beach */}
          {inRange.filter((h) => localHour(h.t) % step === 0 && h.windFrom != null).map((h) => { const cx = xOf(h.t) + pph / 2, cy = base + 10, c = windColor(h.windLabel); return (
            <g key={h.t} opacity={h.t + 3_600_000 < now ? 0.5 : 1}>
              <g transform={`translate(${cx - 7},${cy}) rotate(${h.windFrom! + 180})`}><path d="M0,-4.5 L3,2.5 L0,1 L-3,2.5 Z" fill={c} /></g>
              <text x={cx + 1} y={cy + 3.5} fontSize={9} fill={c}>{Math.round(h.windKts ?? 0)}</text>
            </g>); })}
          {/* hour ticks */}
          {inRange.filter((h) => localHour(h.t) % tickStep === 0 && localHour(h.t) !== 0).map((h) => { const lh = localHour(h.t);
            return <text key={h.t} x={xOf(h.t)} y={H - 2} fontSize={9} textAnchor="middle" fill="#7f919c">{lh === 12 ? "12p" : lh < 12 ? `${lh}a` : `${lh - 12}p`}</text>; })}
          {/* now */}
          {now >= t0 && now <= t1 && <line x1={xOf(now)} x2={xOf(now)} y1={top - 2} y2={base + 2} stroke="#ffffff" strokeOpacity=".55" strokeDasharray="3 3" />}
          {/* hover + selected hour (its line stops at the plot's foot: through the wind row it would strike that hour's number) */}
          {hover != null && hover !== sel && <rect x={xOf(hover)} y={top} width={pph} height={plotH} fill="#ffffff" opacity=".10" pointerEvents="none" />}
          {sel != null && sel >= t0 && sel < t1 && (() => { const h = inRange.find((x) => x.t === sel); const cx = xOf(sel) + pph / 2; return <g pointerEvents="none">
            <line x1={cx} x2={cx} y1={top - 4} y2={base + 2} stroke="#ffffff" strokeWidth={1.4} />
            {h && <circle cx={cx} cy={yOf(h.faceFt)} r={3.5} fill="#ffffff" stroke="#000" strokeWidth={1} />}
          </g>; })()}
          {/* the "now" tag, on top: right of its line, or left of it when the selected-hour line would run through it */}
          {now >= t0 && now <= t1 && (() => { const nx = xOf(now), sx = sel != null ? xOf(sel) + pph / 2 : -1, left = nx > 30 && sx > nx + 3 && sx < nx + 24;
            return <text x={left ? nx - 5 : nx + 5} y={top + 9} fontSize={9} textAnchor={left ? "end" : "start"} fill="#ffffffc0" pointerEvents="none" {...HALO}>now</text>; })()}
        </svg>}
      </div>
      <div className="nesurf-timeline-key">
        <span><i style={{ background: "linear-gradient(#6dffa8,#1f9d5a)" }} />Surf (est. face)</span>
        <span><i style={{ background: "#39e2ff", height: 2 }} />Model swell Hs</span>
        {buoy && <span><i style={{ background: "#ffd166", borderRadius: 4, width: 6, height: 6 }} />Buoy {buoy.id} observed · {buoy.km < 1 ? "<1" : Math.round(buoy.km)} km away</span>}
        <span style={{ color: WIND_ALIGN.offshore }}>▲</span><span style={{ marginLeft: -6 }}>Wind off / <b style={{ color: WIND_ALIGN.cross }}>cross</b> / <b style={{ color: WIND_ALIGN.onshore }}>on</b></span>
      </div>
    </div>
  );
}
