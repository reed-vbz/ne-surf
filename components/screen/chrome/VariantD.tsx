"use client";
/**
 * Layout D · Widget card: an iOS-weather-widget style black glass card, top-left on desktop and full width on phones.
 * Header: brand, the selected time (opens the data details), the swell-chart colour option, Hourly + Forecast.
 * Readout: the Forecast tool's own numbers for the same break at the chosen hour (its "Estimated face height", swell, rating),
 * so the widget and the drawer never disagree. Week: a swell line (Reed's pick, 2026-09-29) through that break's best face
 * height of each day (the Forecast tool's 7-day list), coloured exactly as the map's swell chart paints each height, with the
 * day's size on its point and its swell (direction arrow + period) under its name; a day is one tap column.
 * Hourly grows the card: on wide screens into a full-width panel with the graph beside the widget; on narrower ones the graph
 * unfolds below, and on phones it folds away while the forecast sheet is open (the sheet carries the hours).
 * Everything else on the screen hangs from the card's bottom edge (topRef).
 */
import { settleSheet } from "../../ui/sheetMotion";
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { hsCss, PALETTES, SWELL_THEMES, type PaletteId } from "@/components/map/swellChartLook";
import ForecastNav, {openSaved} from "@/components/feed/ForecastNav";
import { FACE_WORD } from "@/lib/faces";
import Link from "next/link";
import Icon from "@/components/feed/Icon";
import { useRadarWords } from "@/lib/useRadarWords";
import SnowCardBody from "./SnowCardBody";
import LogoMark from "@/components/brand/LogoMark";
import type { ChromeProps } from "./types";
import "./variant-d.css";
import CamMark from "../CamMark";
import Glyph from "@/components/ui/Glyph";

const vars = (o: Record<string, string | number>) => o as CSSProperties;
/** Below 744 px the spot forecast is a bottom sheet (ForecastDrawer), with no room for the hourly graph above it. */
const SHEET_MQ = "(max-width: 743px)";
const subscribeSheet = (cb: () => void) => { const q = window.matchMedia(SHEET_MQ); q.addEventListener("change", cb); return () => q.removeEventListener("change", cb); };
const sheetLayout = () => window.matchMedia(SHEET_MQ).matches;
/**
 * The card folds to its header row: tap the card (anywhere but a control) or swipe it up; tap or swipe down to open it again.
 * Remembered per viewer (localStorage, with an in-memory fallback when storage is blocked). Until the viewer chooses, it starts
 * folded on a short window (a phone on its side), where the open card took 249 of 390 px and the time bar ran under it.
 */
const FOLD_KEY = "ne-surf-top";
const SHORT_MQ = "(max-height: 500px)";
let foldMem: boolean | null = null;
const foldSubs = new Set<() => void>();
const readFold = () => {
  if (foldMem !== null) return foldMem;
  try { const v = localStorage.getItem(FOLD_KEY); if (v) return v === "folded"; } catch { /* per-viewer convenience only */ }
  return typeof window !== "undefined" && window.matchMedia(SHORT_MQ).matches;
};
const subscribeFold = (f: () => void) => {
  foldSubs.add(f); const q = window.matchMedia(SHORT_MQ); q.addEventListener("change", f);
  return () => { foldSubs.delete(f); q.removeEventListener("change", f); };
};
const setFold = (v: boolean) => { foldMem = v; try { localStorage.setItem(FOLD_KEY, v ? "folded" : "open"); } catch { /* per-viewer convenience only */ } foldSubs.forEach((f) => f()); };
/** what a tap on the card must leave alone: its controls, the popovers and the hourly graph */
const CONTROLS = "button, summary, a, input, select, textarea, [role=radio], .nesurf-status-pop, .d-colors-pop, .d-graph";
/** a vertical drag this long (px), mostly vertical, is a swipe */


/** Surf size in feet from a size label: "~5 ft" → 5, "4.5–6 ft" → 6 (the top of the range), "Flat" → 0, anything else → null. */
function sizeFt(label: string): number | null {
  if (/\bflat\b/i.test(label)) return 0;
  const nums = label.match(/\d+(?:\.\d+)?/g);
  if (!nums) return null;
  const v = Math.max(...nums.map(Number));
  return Number.isFinite(v) ? v : null;
}
/** A size label in parts for display: "~4.5 ft" → approx, "4.5", "ft"; "3–4 ft" → "3–4", "ft"; "Flat" → "Flat"; anything else → "—". */
function splitSize(label: string): { approx: boolean; value: string; unit: string } {
  const s = label.trim();
  const m = s.match(/^(~)?\s*(\d[\d.,]*(?:\s*[–-]\s*\d[\d.,]*)?)\s*(ft|m)?$/i);
  if (m) return { approx: !!m[1], value: m[2].replace(/\s+/g, ""), unit: m[3] ?? "" };
  if (/\bflat\b/i.test(s)) return { approx: false, value: "Flat", unit: "" };
  return { approx: false, value: "—", unit: "" };
}
/** A palette as a CSS gradient (0–15 ft), for the colour swatches. */
const rampCss = (id: PaletteId) => `linear-gradient(90deg, ${[0, 1, 2, 3, 4, 5, 6, 8, 10, 15].map((ft) => hsCss(ft, id)).join(", ")})`;

/** The points sit this % of the chart's height inside its top and bottom edges (as the dots do in variant-d.css). */
const LINE_INSET = 9;
/** The swell line's height range: the week's own (from a foot under its smallest day), so a 3-6 ft week still rises and falls. */
function lineDomain(hs: Array<number | null>): [number, number] {
  const v = hs.filter((x): x is number => x != null);
  if (!v.length) return [0, 3];
  const lo = Math.max(0, Math.floor(Math.min(...v)) - 1);
  return [lo, Math.max(lo + 2, Math.max(...v))];
}
/** 0..1 up the line chart for a height in feet */
const lineFrac = (v: number, [lo, hi]: [number, number]) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
/** y in the chart's viewBox (0 top, 100 bottom) for a height: in % of the chart, so it matches the dots at any chart height */
const lineY = (v: number, dom: [number, number]) => 100 - (LINE_INSET + lineFrac(v, dom) * (100 - 2 * LINE_INSET));
/** A smooth curve through the days' sizes (Catmull-Rom as cubic Béziers), in a viewBox n*100 wide and 100 tall. */
function swellLine(hs: Array<number | null>, dom: [number, number]): { line: string; area: string } | null {
  const pts = hs.map((v, i) => (v == null ? null : [i * 100 + 50, lineY(v, dom)] as [number, number])).filter((p): p is [number, number] => !!p);
  if (pts.length < 2) return null;
  const all: Array<[number, number]> = [[0, pts[0][1]], ...pts, [hs.length * 100, pts[pts.length - 1][1]]];
  const clampY = (y: number) => Math.min(100, Math.max(0, y));
  let d = `M${all[0][0]},${all[0][1].toFixed(2)}`;
  for (let k = 0; k < all.length - 1; k++) {
    const p0 = all[Math.max(0, k - 1)], p1 = all[k], p2 = all[k + 1], p3 = all[Math.min(all.length - 1, k + 2)];
    d += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)},${clampY(p1[1] + (p2[1] - p0[1]) / 6).toFixed(2)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)},${clampY(p2[1] - (p3[1] - p1[1]) / 6).toFixed(2)} ${p2[0]},${p2[1].toFixed(2)}`;
  }
  return { line: d, area: `${d} L${hs.length * 100},100 L0,100 Z` };
}
const Chevron = ({ dir }: { dir: "left" | "right" }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points={dir === "left" ? "15 5 8 12 15 19" : "9 5 16 12 9 19"} />
  </svg>
);

const StarIcon = ({ on }: { on: boolean }) => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill={on ? "#FFC247" : "none"} stroke={on ? "#FFC247" : "currentColor"} strokeWidth="2.2" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3.2 L14.8 9 L21.2 9.8 L16.6 14.3 L17.7 20.6 L12 17.6 L6.3 20.6 L7.4 14.3 L2.8 9.8 L9.2 9 Z" />
  </svg>
);

function WeatherCard(){
  const radar=useRadarWords(true);
  return <div style={{padding:"16px 4px",lineHeight:1.45}}>
    <strong style={{fontSize:19}}>Weather across New England</strong>
    <p style={{marginTop:8}} aria-live="polite">{radar?.sentence ?? "Checking the latest radar scan…"}</p>
    <p style={{marginTop:10,color:"#bcd2da",fontSize:14}}>Use Layers for wind, temperature and radar. The timeline changes the forecast hour.</p>
  </div>;
}
export default function VariantD({ m, h, feedHref, localPlace, status, timeline, hasWeek, phone, weekOpen, onWeek, graphOpen, toggleGraph, forecastOpen, loading, topRef, palette, onPalette, face, onFace, snow }: ChromeProps) {
  // while the forecast sheet is open the graph folds away (the sheet carries the hours) and the card is the compact one, so
  // the tapped beach stays visible between the card and the sheet; asking for the graph then closes the sheet
  const folded = useSyncExternalStore(subscribeSheet, sheetLayout, () => false) && forecastOpen;
  const collapsed = useSyncExternalStore(subscribeFold, readFold, () => false);
  const showGraph = !!timeline && graphOpen && !folded && !collapsed;
  // Hourly on a folded card opens the card with the graph
  const onHourly = collapsed ? () => { setFold(false); if (!graphOpen) toggleGraph(); }
    : folded ? () => { if (!graphOpen) toggleGraph(); h.onForecast(); } : toggleGraph;
  // swipe up folds the card, swipe down opens it; a swipe that starts on a day or a button does not also press it
  const swipe = useRef<{ id: number; x: number; y: number; at: number; done: boolean } | null>(null);
  const swallowClick = useRef(false);
  const dragged = useRef(false);   // the pointer moved: a mouse drag still ends in a click, which must not fold the card
  const onPointerDown = (e: React.PointerEvent) => {
    if (!e.isPrimary) return;
    swallowClick.current = false; dragged.current = false;
    if (e.button !== 0 || (e.target as Element).closest(".d-graph, .nesurf-status-pop, .d-colors-pop")) { swipe.current = null; return; }
    swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, done: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = swipe.current; if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (Math.hypot(dx, dy) > 8) dragged.current = true;
    if (!g.done && (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx) * 1.3)) return;
    if (!g.done) {
      g.done = true;
      swallowClick.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const pull = collapsed ? Math.max(0, dy) : Math.min(0, dy);
    (e.currentTarget as HTMLElement).style.translate = "0 " + 18 * Math.tanh(pull / 48) + "px";
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    const g = swipe.current;
    if (g?.id !== e.pointerId) return;
    swipe.current = null;
    const el = e.currentTarget as HTMLElement;
    el.style.removeProperty("translate");
    if (e.type === "pointerup" && g.done && settleSheet((e.clientY - g.y) * (collapsed ? 1 : -1), e.timeStamp - g.at)) setFold(!collapsed);
  };
  const onClickCapture = (e: React.MouseEvent) => { if (swallowClick.current && e.detail !== 0) { swallowClick.current = false; e.preventDefault(); e.stopPropagation(); } };
  const onCardClick = (e: React.MouseEvent) => { if (!dragged.current && !(e.target as Element).closest(CONTROLS)) setFold(!collapsed); };
  // the graph stays mounted through its closing animation, then unmounts (mounted, it redraws on every hover)
  const [shown, setShown] = useState(showGraph);
  const [closing, setClosing] = useState(false);
  if (shown !== showGraph) { setShown(showGraph); setClosing(!showGraph); }
  useEffect(() => {
    if (!closing) return;
    const t = window.setTimeout(() => setClosing(false), 320);
    return () => window.clearTimeout(t);
  }, [closing]);
  const graphState = showGraph ? "open" : closing && timeline ? "closing" : null;

  // colour options: a small popover of swell-chart ramps; Escape or a click outside closes it
  const [colorsOpen, setColorsOpen] = useState(false);
  const colorsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!colorsOpen) return;
    const off = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !colorsRef.current?.contains(e.target as Node)) setColorsOpen(false); };
    document.addEventListener("pointerdown", off); document.addEventListener("keydown", off);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", off); };
  }, [colorsOpen]);
  const pal = (palette in PALETTES ? palette : "forecast") as PaletteId;

  const n = Math.max(1, m.days.length);
  const sel = Math.min(Math.max(0, m.selectedIndex), n - 1);
  const day = m.days[sel];
  const sizes = m.days.map((d) => (d.ft != null && Number.isFinite(d.ft) ? d.ft : sizeFt(d.range)));
  const dom = lineDomain(sizes);
  // the readout: the Forecast tool's current numbers (falls back to the chosen day's best when there is no break yet)
  const read = m.spot ?? null;
  const hero = splitSize(read?.size ?? day?.range ?? "—");
  const heroFt = read?.faceFt ?? sizes[sel] ?? null;
  const atStart = sel <= 0, atEnd = sel >= m.days.length - 1;

  return (
    <>
    <div className="atlas-mast">
      <Link className="nesurf-brand" href={feedHref ?? "/"} prefetch={false} aria-label="Back to my feed">
        <LogoMark size={34} /> Nor’easter
      </Link>
      <ForecastNav className="atlas-modes" face={face} select={onFace} openFeed={()=>openSaved(feedHref)} />
      <Link href={feedHref ?? "/"} prefetch={false} className="atlas-return">
        <Chevron dir="left" /> Back to feed
      </Link>
    </div>
    <header data-mode={face} ref={topRef} className="nesurf-ui-d" data-graph={showGraph ? "" : undefined} data-collapsed={collapsed ? "" : undefined}>
      <div className="nesurf-glass d-card" onClickCapture={onClickCapture} onClick={onCardClick}>
        <div className="d-main" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onLostPointerCapture={onPointerEnd}>
          <div className="d-bar">
            <span className="atlas-mode"><Icon name="map" /> {FACE_WORD[face]} map</span>
            <div className="d-status">{status ?? <span className="nesurf-status-pill">{m.dateLabel}</span>}</div>
            {face==="surf" && <div className="d-actions">
              <div className="d-colors" ref={colorsRef}>
                <button type="button" className="nesurf-glass-btn d-icon hit44" aria-expanded={colorsOpen} aria-haspopup="true" aria-label={`Swell chart colours: ${PALETTES[pal].label}`} title="Swell chart colours" onClick={() => setColorsOpen((v) => !v)}>
                  <Glyph name="colours" size={15} />
                </button>
                {colorsOpen && <div className="nesurf-glass d-colors-pop" role="radiogroup" aria-label="Swell chart colours">
                  <div className="d-colors-title">Swell chart colours</div>
                  {SWELL_THEMES.map((id) => <button key={id} type="button" role="radio" aria-checked={id === pal} onClick={() => { onPalette(id); setColorsOpen(false); }}>
                    <span className="d-colors-ramp" style={{ background: rampCss(id) }} aria-hidden="true" />{PALETTES[id].label}
                  </button>)}
                  <div className="d-colors-note">Recolours the map and this widget together.</div>
                </div>}
              </div>
              {(timeline || hasWeek) && <button type="button" className="nesurf-glass-btn d-icon hit44" aria-pressed={phone ? weekOpen : showGraph}
                aria-label={phone ? (weekOpen ? "Hide the week" : "Show the week") : (showGraph ? "Hide the day cards" : "Show the day cards")} title={phone ? "This week" : "Day cards"} onClick={phone ? onWeek : onHourly}>
                <Glyph name="cards" size={15} />
              </button>}
              <button type="button" className="nesurf-glass-btn d-icon hit44" aria-pressed={!!forecastOpen} aria-label="Spot forecast" title="Spot forecast" onClick={h.onForecast}>
                <Glyph name="panel" size={15} />
              </button>
            </div>}
          </div>
          <div className="d-collapse" inert={collapsed}><div className="d-collapse-clip">
          {localPlace && <div className="atlas-local"><strong>{localPlace.name}</strong><span>{localPlace.value}</span></div>}
          {face === "weather" ? <WeatherCard /> : face === "snow" ? snow ? <SnowCardBody snow={snow} /> : <div style={{padding:16}}>Checking mountain snow…</div> : <div className="d-body">
            <div className="d-hero">
              <span className="d-accent" style={vars({ "--c": heroFt != null ? hsCss(heroFt, pal) : "rgba(255,255,255,.2)" })} aria-hidden="true" />
              <div className="d-size" aria-label={`Estimated face height ${read?.size ?? day?.range ?? "unavailable"}`}>
                {hero.approx && <span className="d-size-approx">~</span>}
                <span className="d-size-num">{hero.value}</span>
                {hero.unit && <span className="d-size-unit">{hero.unit}</span>}
              </div>
              <div className="d-info">
                <div className="d-day">
                  <span>{read?.name ?? day?.name ?? ""}</span>
                  {read?.rating && <span className="d-chip" style={vars({ "--c": read.tierColor })}><i aria-hidden="true" />{read.rating}</span>}
                  {read && h.onStar && <button type="button" className="d-star hit44" aria-pressed={!!read.starred} aria-label={read.starred ? `Unstar ${read.name}` : `Star ${read.name}`} title={read.starred ? "Starred" : "Star this break"} onClick={h.onStar}><StarIcon on={!!read.starred} /></button>}
                  {read && (read.cams ?? 0) > 0 && <CamMark count={read.cams!} name={read.name} onClick={h.onCams} className="d-cam" />}
                </div>
                <div className="d-meta">{[read?.time && `${day?.name ? `${day.name.charAt(0)}${day.name.slice(1).toLowerCase()} ` : ""}${read.time}`, read?.meta].filter(Boolean).join(" · ") || day?.meta || ""}</div>
              </div>
              <div className="d-pager">
                <button type="button" className="d-round hit44" aria-label="Previous day" aria-disabled={atStart} onClick={h.onPrev}><Chevron dir="left" /></button>
                <button type="button" className="d-round hit44" aria-label="Next day" aria-disabled={atEnd} onClick={h.onNext}><Chevron dir="right" /></button>
              </div>
            </div>

            {read?.now && read.now.length > 0 && <div className="d-now" aria-label="Right now">
              {read.now.map((l) => <span key={l.k} className="d-now-line"><b>{l.k}</b>{l.c && <i style={vars({ "--c": l.c })} aria-hidden="true" />}{l.v}</span>)}
            </div>}
            <div className="d-fold">
              <div className="d-fold-clip">
                <div className="d-chart" role="group" aria-label={`Best surf by day${read ? ` at ${read.name}` : ""}`} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
                  {(() => {
                    const c = swellLine(sizes, dom); if (!c) return null;
                    const grad = `d-line-${pal}`;
                    // the gradient runs up the chart: each height gets the map's colour for that height; the fill under the
                    // line fades out downwards
                    const stops = Array.from({ length: 25 }, (_, k) => dom[0] + (k / 24) * (dom[1] - dom[0]));
                    return <svg className="d-line" viewBox={`0 0 ${n * 100} 100`} preserveAspectRatio="none" aria-hidden="true">
                      <defs>
                        <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1="0" y1="100" x2="0" y2="0">
                          {stops.map((ft) => <stop key={ft} offset={(1 - lineY(ft, dom) / 100).toFixed(3)} stopColor={hsCss(ft, pal)} />)}
                        </linearGradient>
                        <linearGradient id={`${grad}-fade`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
                          <stop offset="0" stopColor="#fff" stopOpacity=".55" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
                        </linearGradient>
                        <mask id={`${grad}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width={n * 100} height="100"><rect x="0" y="0" width={n * 100} height="100" fill={`url(#${grad}-fade)`} /></mask>
                      </defs>
                      <path d={c.area} fill={`url(#${grad})`} mask={`url(#${grad}-mask)`} />
                      <path d={c.line} fill="none" stroke={`url(#${grad})`} strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
                    </svg>;
                  })()}
                  {m.days.map((d, i) => {
                    const v = sizes[i], lab = splitSize(d.range);
                    return (
                      <button key={d.name + i} type="button" className="d-col" aria-pressed={i === sel} data-none={v == null || undefined}
                        aria-label={`${d.name || `Day ${i + 1}`}: best surf ${d.range}${d.meta ? `, ${d.meta}` : ""}${d.rating ? `, ${d.rating}` : ""}`} onClick={() => h.onPickDay(i)}
                        style={vars({ "--c": v == null ? "rgba(255,255,255,.2)" : hsCss(v, pal), "--hl": v == null ? 0 : lineFrac(v, dom).toFixed(3) })}>
                        <span className="d-track"><span className="d-dot" /><span className="d-dot-num">{lab.value}</span></span>
                        <span className="d-col-name">{d.name}</span>
                        <span className="d-col-rate" style={vars({ "--c": d.tierColor })}>{d.rating ?? ""}</span>
                      </button>
                    );
                  })}
                  <span className="d-rule" aria-hidden="true" />
                </div>
              </div>
            </div>
          </div>}
          </div></div>
          <button type="button" className="d-grab" aria-expanded={!collapsed} aria-label={collapsed ? "Open the forecast card" : "Fold the forecast card"} title={collapsed ? "Open (or swipe down)" : "Fold (or swipe up)"} onClick={() => setFold(!collapsed)} />
        </div>

        {graphState && <div className="d-graph" data-state={graphState} inert={graphState === "closing"}>
          <div className="d-graph-clip"><div className="d-graph-in">{timeline}</div></div>
        </div>}
        {loading && <div className="nesurf-top-progress" aria-hidden="true" />}
      </div>
    </header>
    </>
  );
}
