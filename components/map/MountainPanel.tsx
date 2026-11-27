"use client";
/**
 * The mountain panel and its peek card (design canvas "Mountain cams and snow", Reed 2026-10-13: "a better way that allows for
 * the webcams and the mountains' snow reports to show … visually stunning and modern … open up, make it easy to see").
 *
 * Two steps. The PEEK rides a MapLibre marker above the mountain's point (MarineMap mounts it): name, the headline new-snow
 * number in its ramp colour, the two best cameras as thumbnails, a "N cams" tile, one line of context, Open. The PANEL is a
 * right panel on wide screens and a bottom sheet on phones: the hero camera (the owner's player, still or stream, as in
 * CamViewer), the other cameras as a strip of tabs, the snow report as three tiles (new through the run, on the ground,
 * snow level), the past 7 days and the week ahead as bars with the now rule, nearby mountains with cameras, Fly here and the
 * forecast page. Every number comes from the same files as the mountain page (mountainLoad.ts): nothing is computed elsewhere.
 * The map never moves while either is open; Esc, × or a tap on the map closes them.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Mountain } from "@/lib/mountains";
import { camPlayerSrc, freshImage, groupPlays, nearbyGroups, viewOf, type CamGroup, type Webcam } from "@/lib/webcams";
import type { MountainCam } from "@/lib/mountainCams";
import {
  cumAt, dateLabel, depthSourceWord, feet, forecastDays, inches, joinDays, kindWord, latestDepth, localDayKey, snowLevelWord,
  type ChartDay,
} from "@/components/mountains/mountainData";
import type { MountainSnow } from "@/components/mountains/useMountainSnow";
import { useMountainWeather } from "@/components/mountains/useMountainWeather";
import WeatherBlock from "@/components/mountains/WeatherBlock";
import ResortReportBlock, { useResortStatus } from "@/components/mountains/ResortReportBlock";
import { snowChipColor } from "./snowChips";
import { snowEndWord } from "@/lib/snowSummary";
import "./mountain-panel.css";
import { dateFmt } from "@/lib/fmt";

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];
/** "W7": weekday initial and day of month of a local day key */
function dayTag(key: string): string {
  const d = new Date(`${key}T12:00:00Z`);
  return `${WEEKDAY[d.getUTCDay()]}${d.getUTCDate()}`;
}
/** The chip ramp colour of a new-snow total as CSS; white when dry. */
function snowInk(v: number | null): string {
  if (v === null || !(v >= 0.1)) return "#ffffff";
  const c = snowChipColor(v, true);
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
/** The camera's own picture for a thumbnail: YouTube's frame, the owner's still, or null (a player with no frame to fetch). */
export function camThumb(c: Webcam, now: number): string | null {
  if (c.status === "offline") return null;
  if (c.kind === "youtube" && c.embed) return `https://i.ytimg.com/vi/${encodeURIComponent(c.embed)}/mqdefault.jpg`;
  if (c.kind === "image" && c.embed) return c.bust === false ? c.embed : freshImage(c.embed, now, 300);
  return null;
}
const liveKind = (c: Webcam): "live" | "still" | "offline" | "link" => (c.status === "offline" ? "offline" : c.kind === "link" ? "link" : c.kind === "image" ? "still" : "live");
const liveWord = (c: Webcam) => ({ live: "LIVE", still: "STILL", offline: "NOT LIVE NOW", link: "OWNER'S SITE" }[liveKind(c)]);
const where = (c: Webcam) => (c as MountainCam).where;
const whereWord = (c: Webcam) => ({ summit: "summit", mid: "mid-mountain", base: "base", pass: "pass road", view: "view of the mountain" }[where(c) ?? "view"] ?? "");

/** The owner's live frame as a thumbnail (YouTube's frame or their still): not a static asset, so not next/image. */
export function Thumb({ src }: { src: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- the owner's live frame, refreshed per view
  return <img src={src} alt="" />;
}
export function Ridge() {
  return (
    <svg className="nesurf-mridge" viewBox="0 0 184 84" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="0,70 40,40 80,56 120,22 160,50 184,40 184,84 0,84" fill="#1b2d38" />
      <polyline points="0,70 40,40 80,56 120,22 160,50 184,40" fill="none" stroke="#91edff" strokeOpacity="0.3" strokeWidth="1.5" />
    </svg>
  );
}
export function LivePill({ cam }: { cam: Webcam }) {
  return <span className="nesurf-mlive" data-kind={liveKind(cam)}><i aria-hidden="true" />{liveWord(cam)}</span>;
}
const CamIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.5 7h10a2 2 0 0 1 2 2v1.3l4.3-2.7a.6.6 0 0 1 .9.5v7.8a.6.6 0 0 1-.9.5l-4.3-2.7V15a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" /></svg>;
export const Chevron = () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>;
export const CloseIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>;

/** The headline numbers both the peek and the panel read from the loaded snow. */
function useHeadline(mountain: Mountain, snow: MountainSnow) {
  return useMemo(() => {
    const series = snow.run.state === "ok" ? snow.run.data.series : null;
    const past = snow.past.state === "ok" ? snow.past.data : null;
    const tz = mountain.tz;
    const fdays = series ? forecastDays(series, tz) : [];
    const end = series && series.times.length ? series.times[series.times.length - 1] : null;
    const total = series && end !== null ? cumAt(series, end) : null;
    const endWord = series && end !== null ? snowEndWord(end, series.times[0], tz) : null;
    const depth = latestDepth(past);
    let best: { day: string; v: number } | null = null;
    for (const d of fdays) if (d.newIn[0] >= 0.1 && (!best || d.newIn[0] > best.v)) best = { day: dayTag(d.date), v: d.newIn[0] };
    const level = fdays.find((d) => d.snowLevelM)?.snowLevelM ?? null;
    return { series, past, fdays, total, endWord, depth, best, level, loading: snow.run.state === "loading", missing: snow.run.state === "missing" || snow.run.state === "error" };
  }, [mountain.tz, snow.run, snow.past]);
}

export function MountainPeek({ mountain, group, snow, flip, sheet, lift, onOpen, onClose }: {
  mountain: Mountain; group: CamGroup | null; snow: MountainSnow;
  /** flip: caret on top (the card hangs below the point); sheet: a fixed card at the foot of the screen (phones); lift: the weather bar is below it ("snow" = with its snow switches row) */
  flip?: boolean; sheet?: boolean; lift?: "bar" | "snow" | false; onOpen: (cam: Webcam | null) => void; onClose: () => void;
}) {
  const h = useHeadline(mountain, snow);
  const [now] = useState(() => Date.now());
  const cams = group?.cams ?? [];
  const shown = cams.slice(0, 2);
  const groundWord = h.depth && h.depth.depth_in && h.depth.depth_in[0] !== null ? `${inches(h.depth.depth_in[0])} in on the ground` : null;
  const context = [groundWord, h.best ? `${h.best.day} is the day: ${inches(h.best.v)} in` : h.total ? "no new snow in the run" : null].filter(Boolean).join(" · ");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <section className="nesurf-mpeek" data-flip={flip ? "" : undefined} data-sheet={sheet ? "" : undefined} data-lift={lift || undefined} role="dialog" aria-label={`${mountain.name}, peek`}>
      <div className="nesurf-mpeek-head">
        <div>
          <span className="nesurf-mkick">{kindWord(mountain.kind)} · {mountain.region} · {feet(mountain.summit_m)} ft</span>
          <b className="nesurf-mpeek-name">{mountain.name}</b>
        </div>
        <div>
          {h.total && !(h.total[0] >= 0.1)
            ? <><span className="nesurf-mbig"><b style={{ fontSize: 17, color: "#dbe7ee" }}>No new snow</b></span>
                <span className="nesurf-mkick" style={{ letterSpacing: ".06em" }}>{h.endWord ? `through ${h.endWord}` : ""}</span></>
            : <><span className="nesurf-mbig"><b style={{ color: snowInk(h.total ? h.total[0] : null) }}>{h.total ? inches(h.total[0]) : h.loading ? "…" : "—"}</b><span>in</span></span>
                <span className="nesurf-mkick" style={{ letterSpacing: ".06em" }}>{h.endWord ? `new by ${h.endWord}` : h.loading ? "loading" : "no forecast"}</span></>}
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
        <button type="button" className="nesurf-mmore" aria-label={`All ${cams.length} cameras`} onClick={() => onOpen(cams[0])}><CamIcon /><b>{cams.length} {cams.length === 1 ? "cam" : "cams"}</b></button>
      </div>}
      <div className="nesurf-mpeek-foot">
        <span>{context || (h.missing ? "Snow forecast unavailable" : cams.length ? "" : "No public camera on this mountain")}</span>
        <button type="button" className="nesurf-mbtn" data-primary="" onClick={() => onOpen(cams[0] ?? null)}>Open<Chevron /></button>
      </div>
    </section>
  );
}

export function HeroPlayer({ cam, now }: { cam: Webcam; now: number }) {
  const [broken, setBroken] = useState(false);
  const offline = cam.status === "offline";
  const src = offline ? null : camPlayerSrc(cam);
  return (
    <>
      {src && !broken && (cam.kind === "youtube" || cam.kind === "iframe") &&
        <iframe src={src} title={`${cam.name} live camera from ${cam.provider}`} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />}
      {src && !broken && cam.kind === "image" &&
        // eslint-disable-next-line @next/next/no-img-element -- the owner's live still, not a static asset
        <img src={cam.bust === false ? src : freshImage(src, now)} alt={`Latest still from the ${cam.name} camera`} onError={() => setBroken(true)} />}
      {(!src || broken) && <><Ridge /><div className="nesurf-mout">
        <p>{offline ? "This camera was not broadcasting at the last check." : broken ? "The owner's image isn't loading right now." : `This camera plays on ${cam.provider}'s own site.`}</p>
        <a href={cam.page} target="_blank" rel="noopener noreferrer">Watch on {cam.provider} ↗</a>
      </div></>}
    </>
  );
}

export default function MountainPanel({ mountain, group, groups, cam, snow, onPickCam, onNearby, onFly, onClose }: {
  mountain: Mountain; group: CamGroup | null; groups: CamGroup[]; cam: Webcam | null; snow: MountainSnow;
  onPickCam: (c: Webcam) => void; onNearby: (g: CamGroup) => void; onFly: () => void; onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [now, setNow] = useState(() => Date.now());
  const h = useHeadline(mountain, snow);
  const wx = useMountainWeather(mountain);
  const rr = useResortStatus(mountain.kind === "ski" ? mountain.id : null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [mountain.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {   // stills refresh once a minute while the panel is open
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const cams = group?.cams ?? [];
  const live = cams.filter((c) => c.status !== "offline" && c.kind !== "link").length;
  const rows = useMemo<ChartDay[]>(() => {
    const all = joinDays(h.past, h.fdays);
    const fc = all.filter((r) => r.kind === "forecast").slice(0, 7), fcDates = new Set(fc.map((r) => r.date));
    // today's analysis page is usually not in yet: an empty past row for a day the forecast covers would only print a dash
    const past = all.filter((r) => r.kind === "past" && !(fcDates.has(r.date) && (r.newIn?.[0] ?? null) === null)).slice(-7);
    return [...past, ...fc];
  }, [h.past, h.fdays]);
  const todayKey = localDayKey(now, mountain.tz);
  const topIn = Math.max(0.1, ...rows.map((r) => (r.newIn && r.newIn[0] !== null ? r.newIn[0] : 0)));
  const nowCol = rows.findIndex((r) => r.date >= todayKey);
  const near = group ? nearbyGroups(group, groups) : [];
  const built = h.series && snow.run.state === "ok" ? dateFmt({ timeZone: mountain.tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(snow.run.data.index.built_at)) : null;
  const cols = { gridTemplateColumns: `repeat(${Math.max(1, rows.length)}, minmax(0, 1fr))` };
  return (
    <section ref={panel} tabIndex={-1} className="nesurf-mpanel" role="dialog" aria-label={mountain.name}>
      <div className="nesurf-mpanel-head">
        <div>
          <span className="nesurf-mkick">{kindWord(mountain.kind)} · {mountain.region}</span>
          <h1 className="nesurf-mpanel-name">{mountain.name}</h1>
          <div className="nesurf-mfacts">
            <span>{feet(mountain.summit_m)} ft summit</span><i aria-hidden="true">·</i><span>{feet(mountain.base_m)} ft base</span>
            {cams.length > 0 && <><i aria-hidden="true">·</i><span className="nesurf-mpill"><i aria-hidden="true" />{live > 0 ? `${live} ${live === 1 ? "cam" : "cams"} live` : `${cams.length} ${cams.length === 1 ? "cam" : "cams"}`}</span></>}
          </div>
        </div>
        <button type="button" className="nesurf-mx" aria-label="Close the mountain panel" onClick={onClose}><CloseIcon /></button>
      </div>

      {cam && <figure className="nesurf-mhero">
        <HeroPlayer key={cam.id} cam={cam} now={now} />
        <figcaption>
          <span><b>{viewOf(cam)}<LivePill cam={cam} /></b><small>{cam.provider} · {whereWord(cam)}{cam.views ? ` · ${cam.views}` : ""}</small></span>
          <a href={cam.page} target="_blank" rel="noopener noreferrer" aria-label={`Watch on ${cam.provider}`} style={{ fontSize: 12, fontWeight: 700, whiteSpace: "nowrap" }}>{cam.provider} ↗</a>
        </figcaption>
      </figure>}
      {cams.length > 1 && <div className="nesurf-mstrip" role="tablist" aria-label={`Cameras at ${mountain.name}`}>
        {cams.map((c) => {
          const src = camThumb(c, now), off = c.status === "offline" || c.kind === "link";
          return <button key={c.id} type="button" role="tab" aria-selected={cam?.id === c.id} data-off={off ? "" : undefined} onClick={() => onPickCam(c)}>
            <span>{src ? <Thumb src={src} /> : off ? (c.kind === "link" ? "OWNER'S SITE" : "NOT LIVE") : <Ridge />}{!off && !src && <LivePill cam={c} />}</span>
            <span>{viewOf(c)}</span>
          </button>;
        })}
      </div>}
      {cams.length === 0 && <p className="nesurf-mnote">No public camera on this mountain yet. The nearest ones are below.</p>}

      <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">Snow report</span><small>{built ? `NOAA NBM · built ${built}` : h.loading ? "loading…" : "forecast unavailable"}</small></div>
        <div className="nesurf-mtiles">
          <div className="nesurf-mtile">
            <span>{h.endWord ? `New through ${h.endWord}` : "New snow"}</span>
            <span className="nesurf-mbig"><b style={{ color: snowInk(h.total ? h.total[0] : null) }}>{h.total ? inches(h.total[0]) : "—"}</b><span>in</span></span>
            <span>{h.total ? `summit · ${inches(h.total[1])} mid · ${inches(h.total[2])} base` : "summit"}</span>
          </div>
          <div className="nesurf-mtile">
            <span>On the ground</span>
            <span className="nesurf-mbig"><b>{h.depth && h.depth.depth_in && h.depth.depth_in[0] !== null ? inches(h.depth.depth_in[0]) : "—"}</b><span>in</span></span>
            <span>{h.depth ? `${depthSourceWord(h.depth.depth_source)} · ${dateLabel(h.depth.date)} · estimated` : "not analysed"}</span>
          </div>
          <div className="nesurf-mtile">
            <span>Snow level</span>
            <span className="nesurf-mbig"><b style={{ fontSize: h.level ? (h.level.min === h.level.max ? 24 : 19) : undefined }}>{h.level ? snowLevelWord(h.level) : "—"}</b></span>
            <span>{h.level ? "rain below, snow above" : "no precipitation in the run"}</span>
          </div>
        </div>
      </div>

      {rows.length > 0 && <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">Past 7 days and the week ahead · summit</span><small>hatched = NOHRSC analysis</small></div>
        <div className="nesurf-mweek" style={cols}>
          {rows.map((r) => {
            const v = r.newIn && r.newIn[0] !== null ? r.newIn[0] : null;
            const hpx = v === null || v < 0.05 ? 3 : Math.max(5, Math.round((v / topIn) * 52));
            return <div key={`${r.kind}-${r.date}`} data-past={r.kind === "past" ? "" : undefined} data-snow={r.kind === "past" && v !== null && v >= 0.1 ? "" : undefined} data-today={r.date === todayKey ? "" : undefined}
              style={{ height: hpx, background: r.kind === "forecast" && v !== null && v >= 0.1 ? snowInk(v) : undefined }} title={`${dateLabel(r.date)}: ${v === null ? "n/a" : `${inches(v)} in`}`} />;
          })}
          {nowCol >= 0 && <i aria-hidden="true" style={{ left: `${((nowCol + 0.5) / rows.length) * 100}%` }} />}
        </div>
        <div className="nesurf-mweek-days" style={cols}>{rows.map((r) => <span key={`${r.kind}-${r.date}`} data-today={r.date === todayKey ? "" : undefined}>{dayTag(r.date)}</span>)}</div>
        <div className="nesurf-mweek-vals" style={cols}>{rows.map((r) => <span key={`${r.kind}-${r.date}`}>{r.newIn && r.newIn[0] !== null ? (r.newIn[0] < 0.05 ? "0" : inches(r.newIn[0])) : "–"}</span>)}</div>
      </div>}

      {mountain.kind === "ski" && rr.state === "ok" && rr.data.entry && <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">Resort report</span><small>{rr.data.report ? "the resort's own numbers" : ""}</small></div>
        <ResortReportBlock mountain={mountain} st={rr} now={now} />
      </div>}

      <div className="nesurf-msec">
        <div className="nesurf-msec-head"><span className="nesurf-mkick">Weather</span><small>{wx.state === "ok" ? (wx.data.source === "nws" ? "NWS point forecast" : "Environment Canada") : ""}</small></div>
        <WeatherBlock mountain={mountain} wx={wx} now={now} compact />
      </div>

      {near.length > 0 && <div className="nesurf-msec">
        <span className="nesurf-mkick">Nearby mountains with cameras</span>
        <div className="nesurf-mnear">
          {near.map(({ group: g, km }) => <button key={g.id} type="button" onClick={() => onNearby(g)} aria-label={`${g.title}, ${g.cams.length} ${g.cams.length === 1 ? "camera" : "cameras"}, ${km < 1 ? "under 1" : Math.round(km)} km`}>
            <i aria-hidden="true" style={groupPlays(g) ? undefined : { background: "transparent", boxShadow: "inset 0 0 0 1.5px #ffc440" }} />{g.title}{g.cams.length > 1 && <b>{g.cams.length}</b>}<span>{km < 1 ? "<1" : Math.round(km)} km</span>
          </button>)}
        </div>
      </div>}

      <div className="nesurf-mpanel-foot">
        <small>Cameras by their owners · Snow: NOAA NBM, SNODAS</small>
        <span>
          <button type="button" className="nesurf-mbtn" onClick={onFly}>Fly here</button>
          {mountain.page && <a className="nesurf-mbtn" data-primary="" href={`/mountains/${mountain.id}`}>Forecast page<Chevron /></a>}
        </span>
      </div>
    </section>
  );
}
