"use client";
/** Regional chrome follows ui-reference.html. One surface at a time (2026-10-12 critique): the top card, then either the
 * forecast drawer (24-Hour · 7-Day · Charts) or, on phones, the week sheet; the old row of bottom panels survives only for
 * the reference fixture page. */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { mountainStyle } from "@/lib/forecastArt";
import TopWidget from "./chrome/VariantD";
import WeekSheet from "./WeekSheet";
import { OPEN_MOUNTAIN_EVENT } from "./SpotList";
import FirstRun, { dismissFirstRun } from "./FirstRun";
import { usePhone } from "@/lib/useMedia";
import { TIER, TIER_WORD, WIND_ALIGN, type Tier } from "@/lib/colors";
import type { Face } from "@/lib/faces";
import { SnowWeekList, type SnowCard } from "./chrome/SnowCardBody";
import Glyph from "@/components/ui/Glyph";
import InstallButton from "@/components/app/InstallButton";
import AccountButton from "@/components/app/AccountButton";
import DPhone, { type DModel } from "@/components/d/DPhone";

export interface ScreenModel {
  dateLabel: string;
  /** one per day, for the SAME break as the Forecast tool (the selected break, else the day's best): range = that break's best
   *  face height of the day exactly as the Forecast tool's 7-day list prints it; ft = the same number (null when unknown) */
  /** per day at the focused break: best face height (range/ft), its dominant swell (period tp s, direction dp ° it comes from), rating */
  days: Array<{ name: string; filled: boolean; active: boolean; range: string; ft?: number | null; tp?: number | null; dp?: number | null; rating?: string; meta: string; tierColor: string }>;
  /** the Forecast tool's current readout for that break at the chosen hour (its "Estimated face height"); `now` = the lines the
   *  widget shows beside the day cards in place of the week strip (water, wind, tide) */
  spot?: { name: string; size: string; faceFt: number | null; meta: string; tierColor: string; rating: string; time: string; starred?: boolean; cams?: number; now?: Array<{ k: string; v: string; c?: string }> };
  selectedIndex: number;
  callouts: Array<{ id: string; name: string; body: string; left: number; top: number; color?: string }>;
  hotspot: { rating: string; ratingColor: string; line1: string; line2: string; pinColor: string };
}

export interface ScreenHandlers {
  onPrev: () => void; onNext: () => void; onPickDay: (i: number) => void;
  onForecast: () => void; onHotspot: () => void;
  /** opens the drawer on its Charts tab */
  onCharts?: () => void;
  /** the week sheet opened on a phone: the page closes the drawer */
  onWeek?: () => void;
  onStar?: () => void;
  /** opens the break's live webcams (the map's viewer) */
  onCams?: () => void;
}

/** Dock card box; pair it with className "nesurf-glass" for the shared black glass. Its width comes from the dock (see the <style> below). */
export const dockCard: CSSProperties = { height: 192, borderRadius: 16, boxSizing: "border-box", padding: "10px 10px 8px 10px", display: "flex", flexDirection: "column", gap: 6, scrollSnapAlign: "start" };
export const panelTitle9: CSSProperties = { fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#e8eef2" };
const legendRow: CSSProperties = { display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 500, color: "#ffffff" };
const calloutStyle = (left: number, top: number): CSSProperties => ({
  position: "absolute", left, top, height: 24, padding: "0px 8px", borderRadius: 4, background: "#0e212a", boxShadow: "0px 3px 10px rgba(0,0,0,0.4)",
  display: "flex", alignItems: "center", gap: 4, whiteSpace: "nowrap", fontSize: 12, fontWeight: 500, color: "#ffffff", zIndex: 3,
});
const pill = (tier: Tier) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "center" }}>
    <div style={{ width: "100%", height: 8, borderRadius: 4, background: TIER[tier] }} />
    <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: TIER[tier] }}>{TIER_WORD[tier]}</div>
  </div>
);

/** The map legend (ocean depth, wind on the beach), a card of the drawer's Charts tab and of the reference dock. */
export function Legend({ title = true }: { title?: boolean }) {
  return (
    <>
      {title && <div style={panelTitle9}>Legend</div>}
      <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#b8c7d1" }}>Ocean depth · m</div>
      <div style={{ height: 8, borderRadius: 4, background: "linear-gradient(90deg, #387477 0%, #2E666F 25%, #235665 50%, #13384C 75%, #091725 100%)" }}></div>
      <div style={legendRow}><span>0</span><span>2</span><span>5</span><span>20</span><span>150+</span></div>
      <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#b8c7d1", marginTop: 4 }}>Wind on the beach</div>
      <div style={{ height: 8, borderRadius: 4, background: `linear-gradient(90deg, ${WIND_ALIGN.offshore}, ${WIND_ALIGN.cross}, ${WIND_ALIGN.onshore})` }}></div>
      <div style={legendRow}><span>Off</span><span>Cross</span><span>On</span></div>
      <div style={{ fontSize: 12, color: "#b9d3df" }}>Pale: light wind · Gray: unavailable</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6, marginTop: 4 }}>{pill("green")}{pill("moderate")}{pill("poor")}</div>
    </>
  );
}

export default function OverviewScreen({ m, h, feedHref, localPlace, map, dockExtras, children, collapsibleDock = false, timeline, spotList, status, loading = false, forecastOpen = false, chartsOpen = false, palette = "forecast", onPalette = () => {}, face = "surf", onFace = () => {}, placeOpen = false, snowCard = null, toast = null, hints = false, d = null, split = false, splitPlaces = false }: {
  m: ScreenModel; h: ScreenHandlers; map: ReactNode; dockExtras?: ReactNode; children?: ReactNode; collapsibleDock?: boolean; timeline?: ReactNode;
  /** the app's face (Surf · Snow · Weather, lib/faces.ts) and its switch, shown as a row in the top card */ face?: Face; onFace?: (f: Face) => void;
  /** a place sheet (a break's or a mountain's) is open: on a phone it takes the bottom of the screen, so the other sheets close */ placeOpen?: boolean;
  /** the Snow face's card headline (SnowCardBody.tsx), when the snow run is in */ snowCard?: SnowCard | null;
  /** the spot list (SpotList): a panel at the left of the map on wide screens, a bottom sheet on phones */ spotList?: ReactNode;
  feedHref?: string;
  localPlace?: { name: string; value: string; mountainId?: string };
  /** the selected time + data details (page.tsx), shown in the widget bar */ status?: ReactNode; loading?: boolean; forecastOpen?: boolean; chartsOpen?: boolean;
  /** swell chart colour option, shared by the map and the widget */ palette?: string; onPalette?: (id: string) => void;
  /** the split view (page.tsx): the page draws its own top bar and forecast panel, so the card and the pills are not shown here;
   *  splitPlaces = the Places list is open (the top bar's search opens it) */ split?: boolean; splitPlaces?: boolean;
  /** a short confirmation ("Link copied"), announced politely */ toast?: { id: number; text: string } | null;
  /** show the first-run hint (never on the reference page) */ hints?: boolean;
  /** the phone layout (components/d/DPhone.tsx, Reed's pick D, 2026-10-18): on a phone it takes the place of the top card, the week
   *  sheet and the bottom row; null on the reference page */ d?: DModel | null;
}) {
  const phone = usePhone();
  const dOn = phone && !!d;
  // the day cards can fold back to the compact card; remembered per viewer. Phones and short windows start folded (the cards
  // would otherwise cover most of the map); on a phone the cards live in a bottom sheet instead of the card. Under 1100 px
  // the cards wrap under the summary and the card is 502 px tall (65 % of a 1024 x 768 window), so there they start open only
  // on a tall screen
  const [graphOpen, setGraphOpen] = useState(() => { try { const v = localStorage.getItem("ne-surf-graph"); if (v) return v !== "closed"; } catch { /* per-viewer convenience only */ } return false; });
  const [weekOpen, setWeekOpen] = useState(false);
  // the spot list: open by default on a wide, tall screen (the coast is the hero); remembered per viewer on wide screens, a sheet on phones
  const [spotsOpen, setSpotsOpen] = useState(() => { try { const v = localStorage.getItem("ne-surf-spots"); if (v) return v === "open"; } catch { /* per-viewer convenience only */ } return false; });
  const toggleGraph = () => setGraphOpen((v) => { try { localStorage.setItem("ne-surf-graph", v ? "closed" : "open"); } catch { /* per-viewer convenience only */ } return !v; });
  const toggleWeek = () => { if (!weekOpen) { h.onWeek?.(); if (phone) setSpotsOpen(false); } setWeekOpen(!weekOpen); };   // the page's drawer closes first; never from inside an updater
  const toggleSpots = () => {
    // the Places pill: the breaks on Surf and Weather; on the Snow face the map's mountains list (MarineMap listens)
    if (face === "snow") { window.dispatchEvent(new Event("nesurf-open-mountains")); return; }
    const next = !spotsOpen;
    if (next && phone) { h.onWeek?.(); setWeekOpen(false); }
    if (!phone) { try { localStorage.setItem("ne-surf-spots", next ? "open" : "closed"); } catch { /* per-viewer convenience only */ } }
    setSpotsOpen(next);
  };
  // a mountain picked from the Places search opens its peek on the map (not a sheet): on a phone the Places sheet steps aside
  useEffect(() => {
    if (!phone) return;
    const close = () => setSpotsOpen(false);
    window.addEventListener(OPEN_MOUNTAIN_EVENT, close);
    return () => window.removeEventListener(OPEN_MOUNTAIN_EVENT, close);
  }, [phone]);
  // one surface at a time on a phone: the drawer, the week sheet and the spot sheet share the bottom of the screen
  const drawerUp = phone && (forecastOpen || chartsOpen || placeOpen);
  const [prevDrawerUp, setPrevDrawerUp] = useState(drawerUp);
  if (drawerUp !== prevDrawerUp) { setPrevDrawerUp(drawerUp); if (drawerUp) { setWeekOpen(false); setSpotsOpen(false); } }
  // the first-run hint has done its job once the viewer opens any surface
  useEffect(() => { if (weekOpen || forecastOpen || chartsOpen || (phone && spotsOpen)) dismissFirstRun(); }, [weekOpen, forecastOpen, chartsOpen, phone, spotsOpen]);
  // Everything under the top chrome (map rail, webcam viewer, drawer, map fit padding) is placed from --nesurf-top = the bottom edge
  // of the element the layout hands to topRef, so it follows the graph opening, closing and wrapping.
  // The map rail stands at the right edge: under the card where the card reaches it, else from the top of the screen
  // (--nesurf-rail-top), as on a phone on its side, where under the card it had 13 px and wrapped into a 552 px strip.
  const topOff = useRef<(() => void) | null>(null);
  const topRef = useCallback((el: HTMLElement | null) => {
    topOff.current?.(); topOff.current = null;
    if (!el) return;
    // only a moved edge is news: the variable restyles the whole page and the event re-fits the map and its labels
    let last = NaN, lastRail = NaN;
    const set = () => {
      const r = el.getBoundingClientRect(), v = Math.round(r.bottom), rail = r.right > window.innerWidth - 112 ? v : Math.round(document.querySelector(".atlas-mast")?.getBoundingClientRect().bottom ?? 0);
      if (rail !== lastRail) { lastRail = rail; document.documentElement.style.setProperty("--nesurf-rail-top", `${rail}px`); }
      if (v === last) return; last = v; document.documentElement.style.setProperty("--nesurf-top", `${v}px`); window.dispatchEvent(new Event("nesurf-top"));
    };
    const ro = new ResizeObserver(set); ro.observe(el); window.addEventListener("resize", set); set();
    topOff.current = () => { ro.disconnect(); window.removeEventListener("resize", set); };
  }, []);
  // --nesurf-pills-r = the bottom row's right edge: on a short window the time bar stands beside the row (map.css), and the row
  // grows while the Install button is in it. A resize also moves the row (the safe area beside a notch), which no ResizeObserver sees
  const pillsOff = useRef<(() => void) | null>(null);
  const pillsRef = useCallback((el: HTMLElement | null) => {
    pillsOff.current?.(); pillsOff.current = null;
    if (!el) return;
    let last = NaN;
    const set = () => { const v = Math.round(el.getBoundingClientRect().right); if (v !== last) { last = v; document.documentElement.style.setProperty("--nesurf-pills-r", `${v}px`); } };
    const ro = new ResizeObserver(set); ro.observe(el); window.addEventListener("resize", set); set();
    pillsOff.current = () => { ro.disconnect(); window.removeEventListener("resize", set); };
  }, []);
  const dockVisible = !collapsibleDock;
  // --nesurf-dock-h = what the bottom of the screen holds (the reference dock: 192 px cards + 8 px padding, then a 16 px gap)
  useEffect(() => {
    document.documentElement.style.setProperty("--nesurf-dock-h", `calc(${dockVisible ? 216 : 16}px + env(safe-area-inset-bottom))`);
  }, [dockVisible]);
  return (
    <div className="nesurf-overview" data-places={!phone && face === "surf" && spotList && (split ? splitPlaces : spotsOpen) ? "" : undefined} data-split={split ? "" : undefined} style={{ ...(face === "snow" && localPlace?.mountainId ? {"--local-terrain": mountainStyle(localPlace.mountainId, null)["--art-image"]} : {}), width: "100%", height: "100%", position: "relative", overflow: "clip", background: "#0e2029", boxSizing: "border-box", fontFamily: "'Barlow', system-ui, sans-serif" }}>

      {/* MAP LAYER */}
      {map}

      {/* TOP CHROME: the widget card (components/screen/chrome/VariantD.tsx; Reed picked it from four layouts on 2026-09-29) */}
      {!dOn && !split && <TopWidget localPlace={localPlace} feedHref={feedHref} m={m} h={h} status={status} timeline={phone ? undefined : timeline} hasWeek={!!timeline} phone={phone} weekOpen={weekOpen} onWeek={toggleWeek}
        graphOpen={graphOpen} toggleGraph={toggleGraph} forecastOpen={forecastOpen} loading={loading} topRef={topRef} palette={palette} onPalette={onPalette} face={face} onFace={onFace} snow={snowCard} />}
      {/* THE PHONE LAYOUT: the time chip, one sheet with the face's answer, the tab bar (the Places search opens the sheet below) */}
      {dOn && <DPhone feedHref={feedHref} d={{ ...d!, away: d!.away || spotsOpen, h: { ...d!.h, onPlaces: toggleSpots } }} status={status} topRef={topRef} />}

      {/* THE WEEK ON A PHONE: a bottom sheet under the compact card */}
      {phone && !dOn && (face === "snow" && snowCard
        ? <WeekSheet open={weekOpen} title="New snow this week" onClose={() => setWeekOpen(false)}><SnowWeekList snow={snowCard} /></WeekSheet>
        : timeline && <WeekSheet open={weekOpen} title={`This week${m.spot ? ` · ${m.spot.name}` : ""}`} onClose={() => setWeekOpen(false)}>{timeline}</WeekSheet>)}

      {/* THE BREAKS: a panel at the left of the map (wide screens), a bottom sheet on phones */}
      {!phone && face === "surf" && spotList && <aside className="nesurf-spots nesurf-glass" aria-label="Places" aria-hidden={!(split ? splitPlaces : spotsOpen)} hidden={!(split ? splitPlaces : spotsOpen)}>{spotList}</aside>}
      {phone && face === "surf" && spotList && <WeekSheet open={spotsOpen} title="Places" onClose={() => setSpotsOpen(false)}>{spotList}</WeekSheet>}

      {/* BREAK CALLOUTS */}
      {m.callouts.map((c) => (
        <div key={c.id} style={calloutStyle(c.left, c.top)}>
          <span style={{ fontWeight: 700, color: c.color ?? "#41c776", letterSpacing: "0.02em" }}>{c.name}:</span>
          <span>{c.body}</span>
        </div>
      ))}

      {/* BOTTOM-LEFT PILLS: Places (the breaks; on the Snow face the mountains), Charts (the drawer on its Charts tab: the swell radar, the buoy spectra and the legend) and Install */}
      {collapsibleDock && !dOn && !split && (spotList || h.onCharts) && <div ref={pillsRef} className="nesurf-pills" style={{ position: "absolute", left: "calc(12px + env(safe-area-inset-left))", bottom: "calc(16px + env(safe-area-inset-bottom))", zIndex: 6, display: "flex", gap: 8 }}>
        {spotList && <button type="button" className="nesurf-dock-toggle nesurf-glass" aria-pressed={face === "snow" ? undefined : spotsOpen} aria-expanded={face === "snow" ? undefined : spotsOpen} onClick={toggleSpots} style={{ position: "static" }}>
          <Glyph name={face === "snow" ? "snow" : "breaks"} size={13} />
          Places
        </button>}
        {face === "surf" && h.onCharts && <button type="button" className="nesurf-dock-toggle nesurf-glass" aria-pressed={chartsOpen} onClick={h.onCharts} style={{ position: "static" }}>
          <Glyph name="charts" size={13} />
          Charts
        </button>}
        {/* Install: puts Nor’easter on the home screen (components/app/InstallButton.tsx); absent once installed */}
        <InstallButton />
        <AccountButton />
      </div>}

      {/* REFERENCE DOCK (pixel-diff fixture only): the legacy row of panels */}
      {dockVisible && <div id="forecast-panels" className="nesurf-dock" style={{ position: "absolute", left: 0, right: 0, bottom: 0, display: "flex", gap: 8, alignItems: "stretch", overflowX: "auto", scrollSnapType: "x mandatory", scrollbarWidth: "none", zIndex: 4 }}>
        <div role="button" tabIndex={0} className="nesurf-glass" onClick={h.onHotspot} onKeyDown={(e) => e.key === "Enter" && h.onHotspot()} style={{ ...dockCard, justifyContent: "space-between", cursor: "pointer" }}>
          <div style={panelTitle9}>Surf Quality Hotspot</div>
          <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
            <svg width="16" height="20" viewBox="0 0 16 20" fill={m.hotspot.pinColor} style={{ flexShrink: 0, marginTop: 1 }}><path d="M8 0 C3.6 0 0 3.5 0 7.8 C0 13.4 8 20 8 20 C8 20 16 13.4 16 7.8 C16 3.5 12.4 0 8 0 Z"></path><circle cx="8" cy="7.8" r="3" fill="#0e2029"></circle></svg>
            <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: m.hotspot.ratingColor }}>{m.hotspot.rating}</div>
              <div style={{ fontSize: 12, fontWeight: 500, color: "#ffffff", lineHeight: 1.3 }}>{m.hotspot.line1}</div>
              <div style={{ fontSize: 12, fontWeight: 500, color: "#ffffff", lineHeight: 1.3 }}>{m.hotspot.line2}</div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 6 }}>
            {pill("green")}{pill("moderate")}{pill("poor")}
          </div>
        </div>
        {dockExtras}
        <div className="nesurf-glass" style={dockCard}><Legend /></div>
      </div>}
      {/* the cards (not the chart panels' expand dialogs) scroll-snap on phones; from 760 px the row fits and they share it equally,
          so none is cut at the edge, between the same 12 px edges as the top widget (whose open width stops at 1480 px) */}
      <style>{`.nesurf-dock{padding:0 8px calc(8px + env(safe-area-inset-bottom))}.nesurf-dock::-webkit-scrollbar{display:none}.nesurf-dock>:not(dialog){flex:none;width:clamp(216px,66vw,256px)}
@media(min-width:760px){.nesurf-dock{padding-inline:12px;max-width:1504px}.nesurf-dock>:not(dialog){flex:1 1 0;min-width:0;width:auto}}
.nesurf-dock-toggle{position:absolute;left:12px;z-index:6;display:flex;align-items:center;gap:7px;padding:0 16px;min-height:40px;color:#e8eef2;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.03em;cursor:pointer}.nesurf-dock-toggle:hover{filter:brightness(1.25)}.nesurf-dock-toggle:focus-visible{outline:2px solid #91edff;outline-offset:2px}
.nesurf-dock-toggle[aria-pressed=true]{color:#91edff}
.nesurf-spots{position:absolute;left:calc(12px + env(safe-area-inset-left));top:calc(var(--nesurf-top,107px) + 12px);bottom:calc(68px + env(safe-area-inset-bottom));width:304px;z-index:5;border-radius:18px;padding:12px 10px 10px 12px;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden}
.nesurf-spots[hidden]{display:none}
/* the list's width and gap as --nesurf-places-w: the time bar stands right of it (map.css). A side panel on the right puts the bar
   under the list below 1400 px, so the list ends above the bar (--nesurf-wx-top, WeatherBar); under 901 px a place panel is a
   bottom sheet and the list steps aside until it closes (its pill is under the sheet too) */
.nesurf-overview[data-places]{--nesurf-places-w:calc(316px + env(safe-area-inset-left))}
@media(min-width:744px) and (max-width:1399px){.nesurf-map[data-drawer]:not([data-sheet]) ~ .nesurf-spots{bottom:max(calc(68px + env(safe-area-inset-bottom)),calc(100% - var(--nesurf-wx-top,100%) + 12px))}}
@media(min-width:901px) and (max-width:1399px){.nesurf-map[data-sheet] ~ .nesurf-spots{bottom:max(calc(68px + env(safe-area-inset-bottom)),calc(100% - var(--nesurf-wx-top,100%) + 12px))}}
@media(max-width:900px){.nesurf-map[data-sheet] ~ .nesurf-spots{display:none}}
.nesurf-toast{position:absolute;left:50%;bottom:max(calc(68px + env(safe-area-inset-bottom)),calc(100% - var(--nesurf-wx-top,100%) + 10px));transform:translateX(-50%);z-index:40;padding:9px 16px;border-radius:999px;font:600 12.5px 'Barlow',system-ui,sans-serif;color:#eef5f9;width:max-content;max-width:calc(100vw - 24px - env(safe-area-inset-left) - env(safe-area-inset-right));box-sizing:border-box;text-align:center;animation:nesurf-toast 2.6s ease both;pointer-events:none}
@keyframes nesurf-toast{0%{opacity:0;transform:translate(-50%,6px)}10%,80%{opacity:1;transform:translate(-50%,0)}100%{opacity:0}}`}</style>

      {/* a short confirmation, read out politely; over the place panels (z 30), where "Link copied" from a panel's Share landed under the panel */}
      <div aria-live="polite" aria-atomic="true">{toast && <div key={toast.id} className="nesurf-toast nesurf-glass">{toast.text}</div>}</div>
      {hints && !dOn && <FirstRun phone={phone} />}

      {children}
    </div>
  );
}
