"use client";
/**
 * Day cards: the week for the selected break (Reed picked variant C of four cuts, 2026-10-12). One glass card per forecast
 * day: its best daylight hour's size and rating, a sparkline of the day with the night dimmed, the swell, the wind and the
 * times of the tides. A tap on a card picks that day on the map and opens the whole day hour by hour under the row: face
 * bars coloured by rating, swell height and period, wind coloured by how it hits the beach, the tide curve with every high and
 * low timed, sunrise and sunset, and the buoy's water temperature. A tap on an hour moves the map to it. The strip above the
 * cards names the break (with its star), lists the viewer's other starred breaks for a quick switch, and shares the link.
 * Heights print in the viewer's unit. No backdrop-filter (a blur over the animating map re-renders every frame): the glass is
 * gradient, hairline and inset light, like the widget it sits in.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { TIER, TIER_WORD, WIND_ALIGN } from "@/lib/colors";
import { faceLabel, heightLabel, heightNumber, tempLabel } from "@/lib/display";
import { compass, hourWord, M_TO_FT } from "@/lib/fmt";
import type { BuoyTrace, TimelineDay, TimelineHour, WindLabel } from "@/lib/timeline";
import type { Unit } from "@/lib/units";
import "./day-cards.css";
import CamMark from "./CamMark";

export interface TideEvent { t: number; ft: number; type: "H" | "L" }
export interface WaterTemp { tempF: number; buoyId: string; at: number | null }
interface Props {
  spotId: string; spotName: string;
  hours: TimelineHour[]; days: TimelineDay[]; selectedDay: number;
  activeTime: number | null; now: number; buoy: BuoyTrace | null;
  /** the break's tide station's highs and lows across the forecast, feet above MLLW */
  tides: TideEvent[];
  /** the nearest buoy's latest water temperature */
  water: WaterTemp | null;
  unit: Unit;
  starred: boolean; onStar: () => void; onShare: () => void;
  /** the viewer's other starred breaks, for a one-tap switch */
  stars: Array<{ id: string; name: string; cams?: number }>; onPickSpot: (id: string) => void;
  onPickTime: (t: number) => void; onPickDay: (i: number) => void;
}

const NY = "America/New_York";
const vars = (o: Record<string, string | number>) => o as CSSProperties;
const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", hour12: false });
const localHour = (t: number) => Number(hourFmt.format(new Date(t))) % 24;
const hourLabel = (t: number) => { const h = localHour(t); return h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`; };
const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", minute: "2-digit" });
/** "7:07 AM" → "7:07a" */
const clock = (t: number) => clockFmt.format(new Date(t)).replace(/\s*([AP])M$/i, (_, p: string) => p.toLowerCase());
const longFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "long", month: "short", day: "numeric" });
/** The rating palette: the app's TIER tokens (Good green, Fair amber, Poor slate; Reed, 2026-10-12), so the cards, the pins
 *  and every chip agree. */
const RATING = TIER;
const BAR = { green: ["#7CF2AA", "#1E9E5A"], moderate: ["#FFD36B", "#C98A12"], poor: ["#9AA7B0", "#4F5B63"] } as const;
const windColor = (l: WindLabel) => (l === "offshore" || l === "cross-off" || l === "glassy" ? WIND_ALIGN.offshore : l === "cross" ? WIND_ALIGN.cross : l === "cross-on" || l === "onshore" ? WIND_ALIGN.onshore : WIND_ALIGN.light);
const windWord = (l: WindLabel) => (l === "cross-off" ? "cross-off" : l === "cross-on" ? "cross-on" : l === "unknown" ? "" : l);
/** The day's best hour as timelineDays picked it (the widget's day bar rule), so the card prints the chip's number. */
const bestOf = (d: TimelineDay, hs: TimelineHour[]) => hs.find((h) => h.t === d.bestT) ?? null;
/** scroll a horizontal strip so an element sits in its middle */
const centre = (scroller: HTMLElement | null, el: HTMLElement | null, smooth = true) => {
  if (!scroller || !el || scroller.scrollWidth <= scroller.clientWidth + 2) return;
  scroller.scrollTo({ left: Math.max(0, el.offsetLeft - (scroller.clientWidth - el.offsetWidth) / 2), behavior: smooth ? "smooth" : "auto" });
};

const Arrow = ({ deg, size = 9 }: { deg: number; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${(deg + 180) % 360}deg)`, flexShrink: 0 }}>
    <path d="M12 3 L19 19 L12 15 L5 19 Z" fill="currentColor" />
  </svg>
);
const Star = ({ on }: { on: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill={on ? "#FFC247" : "none"} stroke={on ? "#FFC247" : "currentColor"} strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3.2 L14.8 9 L21.2 9.8 L16.6 14.3 L17.7 20.6 L12 17.6 L6.3 20.6 L7.4 14.3 L2.8 9.8 L9.2 9 Z" />
  </svg>
);

export default function DayCards({ spotId, spotName, hours, days, selectedDay, activeTime, now, buoy, tides, water, unit, starred, onStar, onShare, stars, onPickSpot, onPickTime, onPickDay }: Props) {
  const [detail, setDetail] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const n = Math.max(1, days.length);
  const sel = Math.min(Math.max(0, selectedDay), days.length - 1);
  const openDay = detail && days[sel] ? days[sel] : null;
  // one height scale for every card and the open day, so a 2 ft day and a 6 ft day look different
  const yMax = Math.max(2, ...hours.map((h) => h.faceFt), ...(buoy?.obs.filter((o) => o.t >= (days[0]?.start ?? 0)).map((o) => o.hsFt) ?? [])) * 1.12;
  const tideFor = (d: TimelineDay) => tides.filter((e) => e.t >= d.start && e.t < d.end);
  const pick = (i: number) => { if (i === sel) setDetail((v) => !v); else { onPickDay(i); setDetail(true); } };
  // the phone's week sheet grows to its full height when a day opens
  useEffect(() => { window.dispatchEvent(new CustomEvent("nesurf-day-detail", { detail: { open: detail } })); }, [detail]);
  // the selected card stays in view when the row scrolls, and the open day's hour strip centres the map's hour (or now)
  useEffect(() => { centre(rowRef.current, rowRef.current?.querySelector<HTMLElement>(".dc-card[aria-pressed=true]") ?? null); }, [sel, spotId]);
  const openKey = openDay?.key ?? null;
  useEffect(() => {
    if (!openKey) return;
    const sc = scrollRef.current;
    const target = sc?.querySelector<HTMLElement>(".dc-hour[aria-pressed=true]") ?? sc?.querySelector<HTMLElement>(".dc-hour[data-now]") ?? null;
    const id = window.setTimeout(() => centre(sc, target, false), 30);   // after the fold animation has given the strip its width
    return () => window.clearTimeout(id);
  }, [openKey, activeTime, spotId]);
  const num = (ft: number | null | undefined) => (ft == null ? "–" : (unit === "m" ? ft / M_TO_FT : ft).toFixed(1));
  const others = stars.filter((s) => s.id !== spotId);

  return (
    <div className="dc" style={vars({ "--n": n })}>
      <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
        <defs>{(Object.keys(RATING) as Array<keyof typeof RATING>).map((k) => (
          <linearGradient key={k} id={`dc-fill-${k}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={RATING[k]} stopOpacity={k === "poor" ? 0.28 : 0.55} /><stop offset="1" stopColor={RATING[k]} stopOpacity="0.03" />
          </linearGradient>))}
        </defs>
      </svg>
      <div className="dc-strip">
        <span className="dc-strip-lead">
          <span className="dc-strip-name">{spotName}</span>
          <button type="button" className="dc-star hit44" aria-pressed={starred} aria-label={starred ? `Unstar ${spotName}` : `Star ${spotName}`} title={starred ? "Starred" : "Star this break"} onClick={onStar}><Star on={starred} /></button>
          {others.length > 0 && <span className="dc-stars" role="group" aria-label="Starred breaks">
            {others.map((s) => <button key={s.id} type="button" className="dc-star-chip" onClick={() => onPickSpot(s.id)} title={`Switch to ${s.name}`}><Star on /> {s.name.split(" (")[0]}{(s.cams ?? 0) > 0 && <CamMark count={s.cams!} name={s.name.split(" (")[0]} size={11} className="dc-cam" />}</button>)}
          </span>}
        </span>
        <span className="dc-strip-meta">
          <span className="dc-legend" aria-label="Rating colours: green good, amber fair, slate poor"><i className="dc-dot" style={vars({ "--c": RATING.green })} aria-hidden="true" />Good<i className="dc-dot" style={vars({ "--c": RATING.moderate })} aria-hidden="true" />Fair<i className="dc-dot" style={vars({ "--c": RATING.poor })} aria-hidden="true" />Poor</span>
          {water && <span><i className="dc-dot" style={vars({ "--c": "#7fd3ef" })} aria-hidden="true" />Water {tempLabel(water.tempF, unit)}<span className="dc-dim"> · buoy {water.buoyId}</span></span>}
          {buoy && <span><i className="dc-dot" style={vars({ "--c": "#ffd166" })} aria-hidden="true" />Buoy {buoy.id} observed<span className="dc-dim"> · {buoy.km < 1 ? "<1" : Math.round(buoy.km)} km</span></span>}
          <span className="dc-dim dc-hint">Tap a day for its hours</span>
        </span>
        <button type="button" className="dc-share hit44" aria-label="Share this forecast" title="Share" onClick={onShare}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 v12" /><path d="M8 7 l4 -4 4 4" /><path d="M5 12 v7 a2 2 0 0 0 2 2 h10 a2 2 0 0 0 2 -2 v-7" /></svg>
          <span>Share</span>
        </button>
      </div>

      <div className="dc-row" ref={rowRef} role="group" aria-label={`Best surf by day at ${spotName}`}>
        {days.map((d, i) => {
          const hs = hours.filter((h) => h.day === d.key), best = bestOf(d, hs);
          const span = Math.max(1, d.end - d.start);
          const xOf = (t: number) => ((t - d.start) / span) * 100;
          const yOf = (ft: number) => 40 - (Math.min(ft, yMax) / yMax) * 36;
          const line = hs.map((h, k) => `${k ? "L" : "M"}${xOf(h.t + 1_800_000).toFixed(1)},${yOf(h.faceFt).toFixed(1)}`).join("");
          const area = hs.length ? `${line}L${xOf(hs[hs.length - 1].t + 1_800_000).toFixed(1)},40L${xOf(hs[0].t + 1_800_000).toFixed(1)},40Z` : "";
          const night = hs.filter((h) => !h.daylight).map((h) => `M${xOf(h.t).toFixed(1)},0h${(100 / (span / 3_600_000)).toFixed(2)}v40h-${(100 / (span / 3_600_000)).toFixed(2)}Z`).join("");
          const obs = (buoy?.obs ?? []).filter((o) => o.t >= d.start && o.t < d.end);
          const ev = tideFor(d);
          const tier = best?.tier ?? "poor";
          const open = openDay?.key === d.key;
          return (
            <button key={d.key} type="button" className="dc-card" aria-pressed={i === sel} aria-expanded={open} aria-controls="dc-detail" onClick={() => pick(i)}
              data-tier={tier} style={vars({ "--c": RATING[tier] })}
              aria-label={`${d.name} ${d.date}: best surf ${faceLabel(best?.faceFt ?? null, unit)}${best ? ` at ${hourWord(best.t)}, ${TIER_WORD[tier]}` : ""}${ev.length ? `, tides ${ev.map((e) => `${e.type === "H" ? "high" : "low"} ${clock(e.t)}`).join(", ")}` : ""}`}>
              <span className="dc-head"><span>{d.name} {d.date}</span><span className="dc-chip">{TIER_WORD[tier]}</span></span>
              <span className="dc-size"><b>{best ? (best.faceFt < 0.5 ? "Flat" : heightNumber(best.faceFt, unit)) : "—"}</b>{best && best.faceFt >= 0.5 && <span>{unit} at {hourWord(best.t).replace(" ", "").toLowerCase()}</span>}</span>
              <span className="dc-spark" aria-hidden="true">
                <svg viewBox="0 0 100 40" preserveAspectRatio="none">
                  <path d={area} fill={`url(#dc-fill-${tier})`} />
                  <path d={line} fill="none" stroke={RATING[tier]} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
                  <path d={night} fill="rgba(0,0,0,.42)" />
                </svg>
                {obs.map((o) => <i key={o.t} className="dc-obs" style={{ left: `${xOf(o.t).toFixed(1)}%`, bottom: `${((Math.min(o.hsFt, yMax) / yMax) * 90).toFixed(1)}%` }} />)}
                {now >= d.start && now < d.end && <i className="dc-now" style={{ left: `${xOf(now).toFixed(1)}%` }} />}
              </span>
              <span className="dc-meta">
                <span>{best?.dp != null && <Arrow deg={best.dp} />}{best?.swellFt != null ? <>{`${heightLabel(best.swellFt, unit)} @ ${Math.round(best.tp ?? 0)} s`}{best.dp != null && <span className="dc-dir">{compass(best.dp)}</span>}</> : "swell n/a"}</span>
                <span><i className="dc-dot" style={vars({ "--c": best ? windColor(best.windLabel) : WIND_ALIGN.light })} aria-hidden="true" />{best?.windKts != null && best.windFrom != null
                  ? <>{`${Math.round(best.windKts)} kt`}<span className="dc-dir">{compass(best.windFrom)}</span>{windWord(best.windLabel) && <span className="dc-word">{windWord(best.windLabel)}</span>}</> : "wind n/a"}</span>
                <span className="dc-tides">{ev.length ? ev.map((e) => <span key={e.t}><b>{e.type}</b> {clock(e.t)}</span>) : <span className="dc-dim">tides n/a</span>}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="dc-detail" id="dc-detail" data-open={openDay ? "" : undefined} aria-hidden={!openDay}>
        <div className="dc-detail-clip">
          {openDay && (() => {
            const d = openDay, hs = hours.filter((h) => h.day === d.key), N = Math.max(1, hs.length), best = bestOf(d, hs), ev = tideFor(d);
            const start = hs[0]?.t ?? d.start;
            const tideVals = hs.map((h) => h.tideFt).filter((v): v is number => v != null);
            const tLo = tideVals.length ? Math.min(...tideVals, ...ev.map((e) => e.ft)) : 0, tHi = tideVals.length ? Math.max(...tideVals, ...ev.map((e) => e.ft)) : 1;
            const tideY = (ft: number) => 27 - ((ft - tLo) / Math.max(0.1, tHi - tLo)) * 22;
            let tidePath = "", tideArea = "", segStart = -1, segEnd = -1, segPath = "";
            for (let k = 0; k < hs.length; k++) {
              const ft = hs[k].tideFt;
              if (ft == null) {
                if (segPath) { tideArea += `${segPath}L${(segEnd + 0.5).toFixed(2)},30L${(segStart + 0.5).toFixed(2)},30Z`; segPath = ""; }
                continue;
              }
              const pt = `${(k + 0.5).toFixed(2)},${tideY(ft).toFixed(2)}`;
              if (!segPath) { segStart = k; segPath = `M${pt}`; tidePath += `M${pt}`; }
              else { segPath += `L${pt}`; tidePath += `L${pt}`; }
              segEnd = k;
            }
            if (segPath) tideArea += `${segPath}L${(segEnd + 0.5).toFixed(2)},30L${(segStart + 0.5).toFixed(2)},30Z`;
            const obs = (buoy?.obs ?? []).filter((o) => o.t >= start && o.t < start + N * 3_600_000);
            return (
              <div className="dc-detail-in">
                <div className="dc-dhead">
                  <b>{longFmt.format(new Date(d.start + 12 * 3_600_000))}</b>
                  {best && <span>best <strong>{hourWord(best.t)}</strong> · {faceLabel(best.faceFt, unit)} · <strong style={{ color: RATING[best.tier] }}>{TIER_WORD[best.tier]}</strong></span>}
                  {d.sun && <span>sunrise <strong>{clock(d.sun.rise)}</strong> · sunset <strong>{clock(d.sun.set)}</strong></span>}
                  {water && <span>water <strong>{tempLabel(water.tempF, unit)}</strong></span>}
                  {ev.length > 0 && <span className="dc-dhead-tides">tides {ev.map((e) => <span key={e.t}><strong>{e.type === "H" ? "High" : "Low"}</strong> {heightLabel(e.ft, unit)} {clock(e.t)}</span>)}</span>}
                </div>
                <div className="dc-scroll" ref={scrollRef}>
                  <div className="dc-hours" style={vars({ "--cols": N })}>
                    {hs.map((h) => {
                      const pct = Math.min(100, (h.faceFt / yMax) * 100);
                      const active = activeTime != null && Math.abs(activeTime - h.t) < 1_800_000;
                      const isNow = now >= h.t && now < h.t + 3_600_000;
                      return (
                        <button key={h.t} type="button" className="dc-hour" data-night={!h.daylight || undefined} data-now={isNow || undefined} aria-pressed={active}
                          onClick={() => onPickTime(h.t)}
                          aria-label={`${hourWord(h.t)}: surf ${faceLabel(h.faceFt, unit)}, ${TIER_WORD[h.tier]}${h.swellFt != null ? `, swell ${heightLabel(h.swellFt, unit)} at ${Math.round(h.tp ?? 0)} s${h.dp != null ? ` from ${compass(h.dp)}` : ""}` : ""}${h.windKts != null && h.windFrom != null ? `, wind ${Math.round(h.windKts)} kt ${compass(h.windFrom)} ${windWord(h.windLabel)}` : ""}${h.tideFt != null ? `, tide ${heightLabel(h.tideFt, unit)}` : ""}`}>
                          <span className="dc-h">{hourLabel(h.t)}</span>
                          <span className="dc-bar-wrap">
                            <span className="dc-bar" style={vars({ height: `${pct.toFixed(1)}%`, "--b1": BAR[h.tier][0], "--b2": BAR[h.tier][1] })} />
                            <span className="dc-bar-num" style={{ bottom: `calc(${pct.toFixed(1)}% + 3px)` }}>{h.faceFt < 0.5 ? "–" : heightNumber(h.faceFt, unit)}</span>
                          </span>
                          <span className="dc-sw">{num(h.swellFt)}</span>
                          <span className="dc-sw">{h.dp != null && <Arrow deg={h.dp} size={8} />}{h.tp != null ? `${Math.round(h.tp)}s` : ""}</span>
                          <span className="dc-wd" style={vars({ "--w": windColor(h.windLabel) })}>{h.windKts != null ? Math.round(h.windKts) : "–"}{h.windFrom != null && <Arrow deg={h.windFrom} size={8} />}</span>
                          <span className="dc-td">{h.tideFt != null ? num(h.tideFt) : ""}</span>
                        </button>
                      );
                    })}
                    <svg className="dc-tide-svg" viewBox={`0 0 ${N} 30`} preserveAspectRatio="none" aria-hidden="true">
                      <path d={tideArea} fill="rgba(127,196,230,.14)" />
                      <path d={tidePath} fill="none" stroke="rgba(127,196,230,.75)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                    </svg>
                    {ev.map((e) => <span key={e.t} className="dc-ev" data-type={e.type} style={{ left: `${(((e.t - start) / 3_600_000) / N * 100).toFixed(2)}%` }}><i style={{ bottom: `${(30 - tideY(e.ft)).toFixed(1)}px` }} /><span>{e.type} {clock(e.t)}</span></span>)}
                    {obs.map((o) => <i key={o.t} className="dc-obs dc-obs-detail" style={{ left: `${(((o.t - start) / 3_600_000) / N * 100).toFixed(2)}%`, top: `calc(17px + 66px * ${(1 - Math.min(o.hsFt, yMax) / yMax).toFixed(3)})` }} />)}
                  </div>
                </div>
                <div className="dc-key">
                  <span><i className="dc-key-bar" aria-hidden="true" />Surf, est. face ({unit}): <b style={{ color: RATING.green }}>good</b> / <b style={{ color: RATING.moderate }}>fair</b> / <b style={{ color: RATING.poor }}>poor</b></span>
                  <span>Swell {unit} · period and the way it travels</span>
                  <span>Wind kt <b style={{ color: WIND_ALIGN.offshore }}>off</b> / <b style={{ color: WIND_ALIGN.cross }}>cross</b> / <b style={{ color: WIND_ALIGN.onshore }}>on</b></span>
                  <span><i className="dc-key-tide" aria-hidden="true" />Tide {unit}, highs and lows timed</span>
                  {buoy && <span><i className="dc-dot" style={vars({ "--c": "#ffd166" })} aria-hidden="true" />Buoy {buoy.id} observed</span>}
                  <span className="dc-dim">Shaded hours are night</span>
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
