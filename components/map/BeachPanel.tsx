"use client";
/**
 * The place sheet for a beach ("A · One sheet, two data shapes", Reed's pick 2026-10-14): the mountain panel's shape
 * (MountainPanel.tsx; mountain-panel.css), filled with a break's data. Same position (a right panel on wide screens, a bottom
 * sheet on phones), same close gesture (×, Esc, a tap on the map), same order: the hero camera with its LIVE pill and the
 * other cameras as a strip, then the now line (surf, wind, tide at the app's hour), the next line (the day's best window),
 * the week as bars (each day's best, in the swell chart's colours; a bar sets the day), the water and the buoy in the slot a
 * mountain gives its resort report, and the foot (Hours and Charts open the drawer's tabs; the forecast page). Every number
 * is the page's own (app/page.tsx builds `BeachPlace` from the same points the top card and the drawer read).
 */
import { useEffect, useRef, useState } from "react";
import type { Tier } from "@/lib/colors";
import { TIER } from "@/lib/colors";
import { viewOf, type CamGroup, type Webcam } from "@/lib/webcams";
import { hsCss, type PaletteId } from "./swellChartLook";
import { camThumb, Chevron, CloseIcon, HeroPlayer, LivePill, Ridge, Thumb } from "./MountainPanel";
import "./mountain-panel.css";

export interface BeachPlace {
  id: string; name: string; lat: number; lon: number;
  /** peek: the small card on the pin (Open brings the panel); panel: the full sheet */
  stage: "peek" | "panel";
  /** the camera to lead with (a camera mark was tapped); null = the first */
  cam: string | null;
  /** "Beach break · York, Maine" */
  kicker: string;
  /** short facts under the name: "Faces E", "Likes mid/high tide", "Offshore W" */
  facts: string[];
  /** the break at the app's hour (null before the forecast is in) */
  now: {
    /** "Wed 7 AM" */ time: string;
    /** the big figure and its unit: "3" + "ft", or "Flat" + ""; faceFt colours it as the swell chart would */ size: string; unit: string; faceFt: number | null;
    tier: Tier; rating: string;
    /** "7 s ESE swell" */ swell: string;
    /** "12 kt W · offshore", with the wind colour; null when the wind is unknown */ wind: string | null; windColor: string | null;
  } | null;
  /** the chosen day's best window: "Best Sat · 7 AM · ~4 ft · W wind, offshore" */
  next: string | null;
  tide: { line: string; next: string | null } | null;
  /** "58 °F · buoy 44005" */
  water: string | null;
  /** the break's buoy, as the map's marker reads it */
  buoy: string | null;
  /** the week: each day's best face height and rating; `active` = the chosen day */
  days: Array<{ key: string; tag: string; /** feet, for the bar's height and colour */ ft: number | null; /** the number in the viewer's unit */ size: string; tier: Tier | null; label: string; today: boolean; active: boolean }>;
  /** the spot's own page */
  page: string;
  /** "GFS-Wave run Oct 13, 8 PM EDT" */
  run: string | null;
}

const BIG_FT = 10;   // the week's bars: this many feet fill the chart

/** The peek: the mountain peek's card (name, the headline number, two cameras, one line, Open) for a break. */
export function BeachPeek({ place, group, palette, flip, sheet, lift, onOpen, onClose }: {
  place: BeachPlace; group: CamGroup | null; palette: PaletteId;
  /** flip: caret on top (the card hangs below the pin); sheet: a fixed card at the foot of the screen (phones); lift: how far above the weather bar */
  flip?: boolean; sheet?: boolean; lift?: "bar" | "snow" | false; onOpen: (cam: Webcam | null) => void; onClose: () => void;
}) {
  const [now] = useState(() => Date.now());
  const cams = group?.cams ?? [];
  const shown = cams.slice(0, 2);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const n = place.now;
  return (
    <section className="nesurf-mpeek" data-flip={flip ? "" : undefined} data-sheet={sheet ? "" : undefined} data-lift={lift || undefined} role="dialog" aria-label={`${place.name}, peek`}>
      <div className="nesurf-mpeek-head">
        <div>
          <span className="nesurf-mkick">{place.kicker} · {place.facts[0]}</span>
          <b className="nesurf-mpeek-name">{place.name}</b>
        </div>
        <div>
          <span className="nesurf-mbig"><b style={{ color: n?.faceFt != null ? hsCss(n.faceFt, palette) : "#dbe7ee" }}>{n?.size ?? "—"}</b>{n?.unit && <span>{n.unit}</span>}</span>
          <span className="nesurf-mkick" style={{ letterSpacing: ".06em", whiteSpace: "nowrap", color: n ? TIER[n.tier] : undefined }}>{n ? `${n.rating} · ${n.time}` : "loading"}</span>
        </div>
        <button type="button" className="nesurf-mx" aria-label="Close" onClick={onClose}><CloseIcon /></button>
      </div>
      {cams.length > 0 && <div className="nesurf-mpeek-cams">
        {shown.map((c) => {
          const src = camThumb(c, now);
          return <button key={c.id} type="button" className="nesurf-mthumb" aria-label={`Open the ${viewOf(c)} camera`} onClick={() => onOpen(c)}>
            {src ? <Thumb src={src} /> : <Ridge />}
            <LivePill cam={c} /><span>{viewOf(c)}</span>
          </button>;
        })}
        <button type="button" className="nesurf-mmore" aria-label={`All ${cams.length} cameras`} onClick={() => onOpen(cams[0])}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.5 7h10a2 2 0 0 1 2 2v1.3l4.3-2.7a.6.6 0 0 1 .9.5v7.8a.6.6 0 0 1-.9.5l-4.3-2.7V15a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" /></svg>
          <b>{cams.length} {cams.length === 1 ? "cam" : "cams"}</b>
        </button>
      </div>}
      <div className="nesurf-mpeek-foot">
        <span>{place.next ?? (n?.wind ? `Wind ${n.wind}` : cams.length ? "" : "No public camera at this break")}</span>
        <button type="button" className="nesurf-mbtn" data-primary="" onClick={() => onOpen(cams[0] ?? null)}>Open<Chevron /></button>
      </div>
    </section>
  );
}

export default function BeachPanel({ place, group, cam, palette, onPickCam, onPickDay, onHours, onCharts, onFly, onClose }: {
  place: BeachPlace; group: CamGroup | null; cam: Webcam | null; palette: PaletteId;
  onPickCam: (c: Webcam) => void; onPickDay: (key: string) => void; onHours: () => void; onCharts: () => void; onFly: () => void; onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [place.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {   // stills refresh once a minute while the sheet is open
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const cams = group?.cams ?? [];
  const live = cams.filter((c) => c.status !== "offline" && c.kind !== "link").length;
  const n = Math.max(1, place.days.length);
  const cols = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  const top = Math.max(1, BIG_FT, ...place.days.map((d) => d.ft ?? 0));
  const nowCol = place.days.findIndex((d) => d.today);
  const tierVar = (t: Tier | null) => ({ "--c": t ? TIER[t] : "#4b5c66" }) as React.CSSProperties;
  return (
    <section ref={panel} tabIndex={-1} className="nesurf-mpanel" role="dialog" aria-label={place.name}>
      <div className="nesurf-mpanel-head">
        <div>
          <span className="nesurf-mkick">{place.kicker}</span>
          <h1 className="nesurf-mpanel-name">{place.name}</h1>
          <div className="nesurf-mfacts">
            {place.facts.map((f, i) => <span key={f}>{i > 0 && <i aria-hidden="true" style={{ marginRight: 10 }}>·</i>}{f}</span>)}
            {cams.length > 0 && <><i aria-hidden="true">·</i><span className="nesurf-mpill"><i aria-hidden="true" />{live > 0 ? `${live} ${live === 1 ? "cam" : "cams"} live` : `${cams.length} ${cams.length === 1 ? "cam" : "cams"}`}</span></>}
          </div>
        </div>
        <button type="button" className="nesurf-mx" aria-label="Close the beach panel" onClick={onClose}><CloseIcon /></button>
      </div>

      {cam && <figure className="nesurf-mhero">
        <HeroPlayer key={cam.id} cam={cam} now={now} />
        <figcaption>
          <span><b>{viewOf(cam)}<LivePill cam={cam} /></b><small>{cam.provider}{cam.views ? ` · ${cam.views}` : ""}</small></span>
          <a href={cam.page} target="_blank" rel="noopener noreferrer" aria-label={`Watch on ${cam.provider}`} style={{ fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>{cam.provider} ↗</a>
        </figcaption>
      </figure>}
      {cams.length > 1 && <div className="nesurf-mstrip" role="tablist" aria-label={`Cameras at ${place.name}`}>
        {cams.map((c) => {
          const src = camThumb(c, now), off = c.status === "offline" || c.kind === "link";
          return <button key={c.id} type="button" role="tab" aria-selected={cam?.id === c.id} data-off={off ? "" : undefined} onClick={() => onPickCam(c)}>
            <span>{src ? <Thumb src={src} /> : off ? (c.kind === "link" ? "OWNER'S SITE" : "NOT LIVE") : <Ridge />}{!off && !src && <LivePill cam={c} />}</span>
            <span>{viewOf(c)}</span>
          </button>;
        })}
      </div>}
      {cams.length === 0 && <p className="nesurf-mnote">No public camera at this break yet.</p>}

      <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">{place.now ? `Surf · ${place.now.time}` : "Surf"}</span><small>{place.run ?? ""}</small></div>
        <div className="nesurf-mtiles">
          <div className="nesurf-mtile">
            <span>Faces</span>
            <span className="nesurf-mbig"><b style={{ color: place.now?.faceFt != null ? hsCss(place.now.faceFt, palette) : undefined }}>{place.now?.size ?? "—"}</b>{place.now?.unit && <span>{place.now.unit}</span>}</span>
            <span>{place.now ? <><span className="nesurf-mrate" style={tierVar(place.now.tier)}><i aria-hidden="true" />{place.now.rating}</span>{place.now.swell ? ` ${place.now.swell}` : ""}</> : "forecast loading"}</span>
          </div>
          <div className="nesurf-mtile">
            <span>Wind</span>
            <span className="nesurf-mbig"><b style={{ fontSize: 19, color: place.now?.windColor ?? undefined }}>{place.now?.wind ?? "—"}</b></span>
            <span>{place.now?.wind ? "at the beach" : "wind unavailable"}</span>
          </div>
          <div className="nesurf-mtile">
            <span>Tide</span>
            <span className="nesurf-mbig"><b style={{ fontSize: 19 }}>{place.tide?.line ?? "—"}</b></span>
            <span>{place.tide?.next ?? "no tide station"}</span>
          </div>
        </div>
        {place.next && <p className="nesurf-mnote" style={{ color: "#dbe7ee" }}>{place.next}</p>}
      </div>

      {place.days.length > 0 && <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">The week · best each day</span><small>tap a day to set the clock</small></div>
        <div className="nesurf-mweek" style={cols}>
          {place.days.map((d) => {
            const hpx = d.ft === null ? 3 : Math.max(5, Math.round((Math.min(d.ft, top) / top) * 52));
            return <button key={d.key} type="button" className="nesurf-mweek-bar" aria-pressed={d.active} aria-label={`${d.label}: ${d.ft === null ? "no forecast" : `about ${d.size}`}${d.tier ? `, ${d.tier === "green" ? "good" : d.tier === "moderate" ? "fair" : "poor"}` : ""}`}
              data-today={d.today ? "" : undefined} style={{ height: hpx, background: d.ft === null ? undefined : hsCss(d.ft, palette) }} onClick={() => onPickDay(d.key)} />;
          })}
          {nowCol >= 0 && <i aria-hidden="true" style={{ left: `${((nowCol + 0.5) / n) * 100}%` }} />}
        </div>
        <div className="nesurf-mweek-days" style={cols}>{place.days.map((d) => <span key={d.key} data-today={d.today ? "" : undefined} data-active={d.active ? "" : undefined}>{d.tag}</span>)}</div>
        <div className="nesurf-mweek-vals" style={cols}>{place.days.map((d) => <span key={d.key} style={{ color: d.tier ? TIER[d.tier] : undefined }}>{d.size}</span>)}</div>
      </div>}

      <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">Water and buoy</span><small>latest observed</small></div>
        <div className="nesurf-mlines">
          <span><b>Water</b>{place.water ?? "no buoy reporting the temperature"}</span>
          <span><b>Buoy</b>{place.buoy ?? "no buoy listed for this break"}</span>
        </div>
      </div>

      <div className="nesurf-mpanel-foot">
        <small>Cameras by their owners · NOAA GFS-Wave, HRRR, tides</small>
        <span>
          <button type="button" className="nesurf-mbtn" onClick={onFly}>Fly here</button>
          <button type="button" className="nesurf-mbtn" onClick={onHours}>Hours</button>
          <button type="button" className="nesurf-mbtn" onClick={onCharts}>Charts</button>
          <a className="nesurf-mbtn" data-primary="" href={place.page}>Forecast page<Chevron /></a>
        </span>
      </div>
    </section>
  );
}
