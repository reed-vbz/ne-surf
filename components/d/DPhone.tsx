"use client";
/**
 * The phone layout (D · "A + C", Reed's pick 2026-10-18; canvas BCDxQBfxSZjwFA12GA4782): the map, a time chip at the top, one
 * sheet that is only as tall as its answer, and the Surf · Snow · Weather tab bar. Each face opens on a plain sentence: Surf on
 * the week's good windows (lib/answers.ts), with the map lighting only the breaks in the answer and the day strip as the one
 * time control; a break opens in the same sheet; Snow says when nothing is coming instead of a row of zeros; Weather reads the
 * radar in words (lib/useRadarWords.ts). The map's Layers and Locate buttons, the Layers sheet and the time bar are MarineMap's
 * own (components/d/DLayers.tsx, the sheet's slot). Wider screens keep the full layout (OverviewScreen).
 */
import { followSheet, settleSheet } from "../ui/sheetMotion";
import Link from "next/link";
import { useDock } from "@/components/feed/ForecastFrame";
import {openSaved} from "@/components/feed/ForecastNav";
import Icon from "@/components/feed/Icon";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Glyph from "@/components/ui/Glyph";
import InstallButton from "@/components/app/InstallButton";
import AccountButton from "@/components/app/AccountButton";
import { TIER, TIER_WORD, type Tier } from "@/lib/colors";
import { FACE_WORD, FACES, type Face } from "@/lib/faces";
import { useRadarWords } from "@/lib/useRadarWords";
import { setSheetSlot } from "./slot";
import "./d.css";

/** A day of a strip: its best (or, for snow, its new snow), the bar's height and the time a tap sets. */
export interface DStripDay {
  key: string; label: string;
  /** the number under the bar, null when the day has none */ value: string | null;
  tier: Tier | null;
  /** the bar's colour when it is not a rating (snow) */ color?: string;
  bar: number; t: number | null; on: boolean; aria: string;
}
export interface DSurf {
  /** the sheet's first line */ title: string;
  /** the week's best window: Good, or the best chance when nothing is */
  answer: null | { good: boolean; when: string; tier: Tier; line: string; value: string; unit: string; aria: string };
  also: null | { text: string; t: number };
  days: DStripDay[];
}
export interface DBreak {
  id: string; name: string; area: string; starred: boolean; cams: number;
  best: null | { value: string; unit: string; tier: Tier; when: string; wind: string | null; t: number };
  tiles: Array<{ k: string; big: string; small: string | null }>;
  days: DStripDay[];
  water: string | null;
  /** the full break report (components/report/BreakReport.tsx); when present it replaces the best card, tiles, strip and water line */
  report?: ReactNode;
}
export interface DSnow {
  headline: string;
  lead: null | { label: string; name: string; where: string; value: string };
  /** the coming days' new snow, when New England has some */ days: DStripDay[] | null;
}
export interface DWeather { wind: string | null }
export interface DHandlers {
  onFace: (f: Face) => void;
  /** a strip day, the second window: the app's clock goes there */ onPickTime: (t: number) => void;
  onAnswer: () => void; onPlaces: () => void;
  onBack: () => void; onStar: () => void; onCams: () => void; onHours: () => void; onCharts: () => void; onShare: () => void; onMore: () => void;
  onMountains: () => void;
}
export interface DModel {
  local?: {name: string; value: string; href: string};
  compact?: { title: string; value: string };
  face: Face; surf: DSurf | null; brk: DBreak | null; snow: DSnow | null; weather: DWeather | null;
  /** something else holds the bottom of the screen (the forecast drawer, a place or mountain panel, Places): the sheet steps aside */
  away: boolean;
  /** the forecast failed or is missing (not still loading): said in place of the loading line, so the sheet never waits forever */
  missing?: string | null;
  h: DHandlers;
}

/** Height of a strip bar, 8 px to 36 px: 6 ft (or 6 in) and up is full. */
export const stripBar = (v: number | null) => (v == null ? 4 : Math.round(8 + Math.min(1, Math.max(0, v) / 6) * 28));

function Strip({ label, days, onPick }: { label: string; days: DStripDay[]; onPick: (t: number) => void }) {
  return (
    <div className="d-strip" role="group" aria-label={label}>
      {days.map((d) => (
        <button key={d.key} type="button" aria-pressed={d.on} aria-label={d.aria} disabled={d.t == null} onClick={() => d.t != null && onPick(d.t)}>
          <span className="d-bar" style={{ height: d.bar, background: d.tier ? TIER[d.tier] : d.color ?? "rgba(255,255,255,.16)" }} />
          <b>{d.value ?? "–"}</b>
          <span className="d-day">{d.label}</span>
        </button>
      ))}
    </div>
  );
}
const Pill = ({ tier }: { tier: Tier }) => <span className="d-pill" style={{ "--tier": TIER[tier] } as CSSProperties}>{TIER_WORD[tier]}</span>;

/**
 * The sheet: as tall as what it holds, up to the room under the chip; drag (or tap) the grabber to fold it to its first line.
 * It publishes --d-foot (window bottom to its top edge) for the map's framing and the toast, and glides to a new height when
 * its content changes (a face, a break) instead of jumping.
 */
function Sheet({ label, k, away, compact, children }: { compact?: DModel["compact"]; label: string; k: string; away: boolean; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  // Opening the inset is a request to see the map. Keep the sheet low
  // during the initial transition from regional to spot data.
  const query = useSearchParams();
  const [entry] = useState(() => {
    return query.has("map") && (query.has("spot") || query.has("m")) ? query : null;
  });
  const [folded, setFolded] = useState(!!entry);
  const [prevK, setPrevK] = useState(k);
  const [opening, setOpening] = useState(!!entry);
  if (k !== prevK) {
    setPrevK(k);
    if (!entry || (!opening && prevK.startsWith("brk-") && k.startsWith("brk-"))) setFolded(false);
    setOpening(false);
  }
  // glide: from the old top edge to the new one (FLIP on the sheet's own translate, so nothing lays out twice). The settled top
  // is kept by the measure below; while gliding, the measure waits for the glide to land
  const lastTop = useRef<number | null>(null), gliding = useRef(0), awayRef = useRef(away);
  useEffect(() => { awayRef.current = away; });
  useLayoutEffect(() => {
    const el = ref.current; if (!el || el.hasAttribute("data-dragging")) return;
    const top = el.getBoundingClientRect().top, was = lastTop.current;
    if (was == null || awayRef.current || Math.abs(was - top) < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.style.transition = "none"; el.style.translate = `0 ${Math.round(was - top)}px`;
    void el.offsetHeight;
    el.style.transition = ""; el.style.translate = "";
    window.clearTimeout(gliding.current);
    gliding.current = window.setTimeout(() => { gliding.current = 0; el.dispatchEvent(new Event("d-landed")); }, 290);
  }, [k]);
  // --d-foot: what the sheet (or, while it is away, the tab bar) covers at the bottom of the window; the map re-frames to it
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const root = document.documentElement; let raf = 0;
    const set = () => {
      raf = 0;
      if (el.hasAttribute("data-dragging") || gliding.current || el.getAnimations().some(a => "transitionProperty" in a && a.transitionProperty === "transform" && a.playState === "running")) return;
      const top = el.getBoundingClientRect().top;
      if (!away) lastTop.current = top;
      const tabs = el.closest(".forecast-frame")?.querySelector<HTMLElement>(".phone-dock")?.getBoundingClientRect();
      const foot = Math.round(Math.max(tabs?.height ?? 0, away ? 0 : (tabs?.bottom ?? window.innerHeight) - top));
      if (root.style.getPropertyValue("--d-foot") === `${foot}px`) return;
      root.style.setProperty("--d-foot", `${foot}px`);
      window.dispatchEvent(new Event("nesurf-top"));
    };
    const soon = () => { if (!raf) raf = requestAnimationFrame(set); };
    const ro = new ResizeObserver(soon); ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    el.addEventListener("transitionend", soon); el.addEventListener("transitioncancel", soon); el.addEventListener("d-landed", soon); window.addEventListener("resize", soon);
    soon();
    return () => { ro.disconnect(); el.removeEventListener("transitionend", soon); el.removeEventListener("transitioncancel", soon); el.removeEventListener("d-landed", soon); window.removeEventListener("resize", soon); cancelAnimationFrame(raf); };
  }, [away, folded]);
  useEffect(() => () => window.clearTimeout(gliding.current), []);
  useEffect(() => () => { document.documentElement.style.removeProperty("--d-foot"); }, []);
  // Keep the map camera still while the sheet tracks the finger. The
  // existing transform transition handles the remainder once released.
  const drag = useRef<{ id: number; y: number; x: number; at: number; height: number; travel: number; offset: number; folded: boolean } | null>(null);
  const ignoreClick = useRef(false);
  const track = (el: HTMLElement, offset: number, height: number) => {
    el.dataset.dragging = "";
    // Forecast rows may arrive mid-drag. Anchor a folded sheet to the dock.
    if (!folded) el.style.height = height + "px";
    el.style.transform = folded
      ? "translateY(max(0px, calc(100% - var(--sheet-peek, 74px) - " + offset + "px)))"
      : "translateY(" + offset + "px)";
  };
  const down = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    ignoreClick.current = false;
    const target = e.target as Element;
    const handle = target.closest<HTMLElement>(".d-grab,.atlas-compact,.d-head");
    if (!handle || target.closest(".d-head button,a,input,select")) return;
    const el = e.currentTarget;
    const style = getComputedStyle(el);
    const peek = parseFloat(style.getPropertyValue("--sheet-peek")) || 74;
    handle.setPointerCapture(e.pointerId);
    const height = el.getBoundingClientRect().height;
    // A second grab can interrupt the return animation. Freeze its visible
    // position immediately, then track movement relative to that frame.
    const travel = height - peek;
    const y = style.transform === "none" ? 0 : new DOMMatrixReadOnly(style.transform).m42;
    const offset = followSheet(folded ? travel - y : y, travel);
    drag.current = { id: e.pointerId, y: e.clientY, x: e.clientX, at: e.timeStamp, height, travel, folded, offset };
    if (offset > 0.5) track(el, offset, height);
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const g = drag.current;
    if (!g || g.id !== e.pointerId || folded !== g.folded) return;
    const dy = (e.clientY - g.y) * (folded ? -1 : 1);
    if (!ignoreClick.current && (Math.abs(dy) < 5 || Math.abs(dy) < Math.abs(e.clientX - g.x))) return;
    ignoreClick.current = true;
    track(e.currentTarget, followSheet(g.offset + dy, g.travel), g.height);
  };
  const up = (e: React.PointerEvent<HTMLElement>) => {
    const g = drag.current;
    if (g?.id !== e.pointerId) return;
    drag.current = null;
    const el = e.currentTarget;
    delete el.dataset.dragging;
    el.style.removeProperty("transform");
    el.style.removeProperty("height");
    const dy = (e.clientY - g.y) * (folded ? -1 : 1);
    const change = settleSheet(dy, e.timeStamp - g.at) || g.offset + dy > g.travel / 2;
    if (ignoreClick.current && e.type === "pointerup" && g.folded === folded && change) {
      setFolded(!folded);
    }
  };
  return (
    <section ref={ref} className="d-sheet" aria-label={label} data-folded={folded || undefined} data-away={away || undefined} inert={away}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      onClickCapture={e=>{if(ignoreClick.current && e.detail!==0){ e.preventDefault(); e.stopPropagation(); ignoreClick.current=false; }}}>
      <button type="button" className="d-grab" aria-label={folded ? `Show ${label}` : `Fold ${label} away`} aria-expanded={!folded} onClick={() => setFolded((v) => !v)}><span /></button>
      {folded && compact && <button type="button" className="atlas-compact" onClick={() => setFolded(false)}>
        <strong>{compact.title}</strong><span>{compact.value}</span><Icon name="down" />
      </button>}
      <div key={k} className="d-sheet-body" inert={folded}>{children}</div>
      {/* the map's own pieces (the radar switch, the time bar) arrive here: MarineMap portals into the registered slot */}
      <div ref={setSheetSlot} className="d-slot" inert={folded} />
    </section>
  );
}

function SurfSheet({ s, h, phoneInstall }: { s: DSurf; h: DHandlers; phoneInstall: ReactNode }) {
  const a = s.answer;
  return (
    <>
      <div className="d-head">
        <h1 className="d-title">{s.title}</h1>
        <button type="button" className="d-icon" aria-label="Find a break" onClick={h.onPlaces}><Glyph name="search" size={18} /></button>
      </div>
      {a && <button type="button" className="d-answer" data-good={a.good || undefined} style={{ "--tier": TIER[a.tier] } as CSSProperties} aria-label={a.aria} onClick={h.onAnswer}>
        <span className="d-answer-text">
          {!a.good && <span className="d-k">BEST CHANCE</span>}
          <span className="d-answer-when"><b>{a.when}</b><Pill tier={a.tier} /></span>
          <span className="d-answer-line">{a.line}</span>
        </span>
        <span className="d-big">{a.value}<small>{a.unit}</small></span>
      </button>}
      {s.also && <button type="button" className="d-also" onClick={() => h.onPickTime(s.also!.t)}><span className="d-k">ALSO GOOD</span><span>{s.also.text}</span></button>}
      {s.days.length > 0 && <Strip label="The best of each day" days={s.days} onPick={h.onPickTime} />}
      {phoneInstall}
    </>
  );
}

function BreakSheet({ b, h }: { b: DBreak; h: DHandlers }) {
  return (
    <>
      <div className="d-head">
        <button type="button" className="d-icon" aria-label="Back to this week" onClick={h.onBack}><Glyph name="back" size={18} /></button>
        <div className="d-head-text"><h1 className="d-title">{b.name}</h1><span>{b.area}</span></div>
        {b.cams > 0 && <button type="button" className="d-icon" aria-label={b.cams > 1 ? `${b.cams} webcams` : "Webcam"} onClick={h.onCams}><Glyph name="cam" size={18} /></button>}
        <button type="button" className="d-icon" aria-label={b.starred ? "Starred" : "Star this break"} aria-pressed={b.starred} onClick={h.onStar}><Glyph name="star" size={18} /></button>
      </div>
      {b.report ? <div className="d-report">{b.report}</div> : <>
      {b.best && <div className="d-best" style={{ "--tier": TIER[b.best.tier] } as CSSProperties}>
        <span className="d-k">BEST THIS WEEK</span>
        <div className="d-best-row">
          <span className="d-big">{b.best.value}<small>{b.best.unit}</small></span>
          <span className="d-best-text">
            <span className="d-answer-when"><Pill tier={b.best.tier} /><b>{b.best.when}</b></span>
            {b.best.wind && <span className="d-answer-line">{b.best.wind}</span>}
          </span>
        </div>
      </div>}
      {b.tiles.length > 0 && <div className="d-tiles">
        {b.tiles.map((t) => <div key={t.k} className="d-tile"><span className="d-k">{t.k}</span><b>{t.big}</b>{t.small && <span>{t.small}</span>}</div>)}
      </div>}
      {b.days.length > 0 && <Strip label={`${b.name}, day by day`} days={b.days} onPick={h.onPickTime} />}
      {b.water && <p className="d-note">{b.water}</p>}
      </>}
      <div className="d-actions">
        <button type="button" onClick={h.onHours}><Glyph name="clock" size={16} />Hours</button>
        <button type="button" onClick={h.onCharts}><Glyph name="charts" size={16} />Charts</button>
        <button type="button" onClick={h.onShare}><Glyph name="share" size={16} />Share</button>
        <button type="button" onClick={h.onMore}><Glyph name="more" size={16} />More</button>
      </div>
    </>
  );
}

function SnowSheet({ s, h }: { s: DSnow; h: DHandlers }) {
  return (
    <>
      <div className="d-head">
        <h1 className="d-title">{s.headline}</h1>
        <button type="button" className="d-icon" aria-label="Find a mountain, forecast or webcam" onClick={h.onMountains}><Glyph name="search" size={18} /></button>
      </div>
      {s.lead && <div className="d-lead">
        <span className="d-card-text"><span className="d-k">{s.lead.label}</span><b>{s.lead.name}</b><span>{s.lead.where}</span></span>
        <span className="d-big">{s.lead.value}<small>in</small></span>
      </div>}
      {s.days && <Strip label="New snow, day by day" days={s.days} onPick={h.onPickTime} />}

    </>
  );
}

function WeatherSheet({ w }: { w: DWeather }) {
  const words = useRadarWords(true);
  return (
    <>
      <div className="d-head"><h1 className="d-title" aria-live="polite">{words?.sentence ?? "Reading the radar…"}</h1></div>
      {w.wind && <div className="d-wind"><Glyph name="wind" size={22} /><span className="d-row-text"><span className="d-k">WIND AT THE COAST</span><span>{w.wind}</span></span></div>}
    </>
  );
}

export default function DPhone({ d, status, topRef, feedHref }: { feedHref?:string; d: DModel; status: ReactNode; topRef: (el: HTMLElement | null) => void }) {
  // html[data-d]: the panels that live outside this tree (the mountain peek, the Places sheet, the toast) sit above the tab bar
  useEffect(() => { const r = document.documentElement; r.setAttribute("data-d", ""); return () => r.removeAttribute("data-d"); }, []);
  const { face, h } = d;
  const install = <div className="d-install"><InstallButton /><AccountButton /></div>;
  const onKeyTabs = useCallback((e: React.KeyboardEvent) => {
    const i = FACES.indexOf(face), n = FACES.length;
    const j = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i + n - 1) % n : -1;
    if (j < 0) return; e.preventDefault(); h.onFace(FACES[j]);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.d-tabs [data-face="${FACES[j]}"]`)?.focus());
  }, [face, h]);
  useDock("map", { face, select: h.onFace, onKeyDown: onKeyTabs, openFeed: () => openSaved(feedHref) });
  let body: ReactNode = null, label = FACE_WORD[face], key: string = face;
  if (face === "surf" && d.brk) { body = <BreakSheet b={d.brk} h={h} />; label = `${d.brk.name} forecast`; key = `brk-${d.brk.id}`; }
  else if (face === "surf") body = d.surf ? <SurfSheet s={d.surf} h={h} phoneInstall={install} /> : d.missing ? <><p className="d-title">No surf forecast right now</p><p className="d-note">{d.missing}</p></> : <p className="d-title">Loading the forecast…</p>;
  else if (face === "snow") body = d.snow ? <SnowSheet s={d.snow} h={h} /> : <p className="d-title">Loading the snow forecast…</p>;
  else body = <WeatherSheet w={d.weather ?? { wind: null }} />;
  return (
    <>
      <div ref={topRef} className="d-top">{status}</div>
      <Sheet compact={d.compact} label={label} k={key} away={d.away}>
        {d.local && <Link prefetch={false} href={d.local.href} className="map-local">
          <strong>{d.local.name}</strong>
          <span>{d.local.value || "View forecast"}</span><Icon name="next" />
        </Link>}
        {body}
      </Sheet>
    </>
  );
}
