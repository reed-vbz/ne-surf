"use client";
/**
 * The spot page: the map overview's black glass carried to one break. A top pill row (← Map, brand, star, share, ft | m), a
 * header card with the selected hour's size in its rating colour, seven glass day cards (best hour, sparkline with the night
 * shaded, swell, wind, tides) that open the day hour by hour under them, and "Why this score" beside it (SpotPanel).
 * One rating vocabulary everywhere: TIER / TIER_WORD / tierFor from lib/colors, the word plus the score, never the seven bands
 * and never a "1–2 ft" range (faceLabel / heightLabel / heightNumber in the viewer's unit).
 */
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import SpotPanel, { EcmwfCredit } from "@/components/spots/SpotPanel";
import TopBar from "@/components/spots/TopBar";
import { TIER, TIER_WORD, WIND_ALIGN, tierFor, type Tier } from "@/lib/colors";
import { faceLabel, heightLabel, heightNumber } from "@/lib/display";
import { bestWindow, byDay, forecastFor, isDaylight, usesEcmwf, type ForecastPoint } from "@/lib/forecast";
import { assessWind, type Spot } from "@/lib/quality";
import { spotById } from "@/lib/spots";
import { sunTimes } from "@/lib/sun";
import { useUnit, type Unit } from "@/lib/units";
import { useForecastData } from "@/lib/useForecastData";
import { useWebcams } from "@/lib/useWebcams";
import { groupCams } from "@/lib/webcams";
import "./spot-page.css";

const NY = "America/New_York", H = 3_600_000, M_TO_FT = 3.28084;
const vars = (o: Record<string, string | number>) => o as CSSProperties;
const compass = (d: number) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round((((d % 360) + 360) % 360) / 22.5) % 16];
const fmtWhen = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", timeZone: NY });
const fmtDayName = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: NY });
const fmtDayNum = new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: NY });
const fmtLong = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: NY });
const hmFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", minute: "numeric", hourCycle: "h23" });
/** minutes since New York midnight */
const nyMinutes = (t: number) => { const p = hmFmt.formatToParts(new Date(t)); const h = Number(p.find((x) => x.type === "hour")?.value ?? 0) % 24, m = Number(p.find((x) => x.type === "minute")?.value ?? 0); return h * 60 + m; };
const localHour = (t: number) => Math.floor(nyMinutes(t) / 60);
const hourLabel = (t: number) => { const h = localHour(t); return h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`; };
const hourWord = (t: number) => { const h = localHour(t); return h === 0 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} AM` : `${h - 12} PM`; };
const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", minute: "2-digit" });
const clock = (t: number) => clockFmt.format(new Date(t)).replace(/\s*([AP])M$/i, (_, p: string) => p.toLowerCase());
type WindLabel = ReturnType<typeof assessWind>["label"];
const windColor = (l: WindLabel) => (l === "offshore" || l === "cross-off" || l === "glassy" ? WIND_ALIGN.offshore : l === "cross" ? WIND_ALIGN.cross : l === "cross-on" || l === "onshore" ? WIND_ALIGN.onshore : WIND_ALIGN.light);
const windWord = (l: WindLabel) => (l === "unknown" ? "" : l);
/** The tier colour as text: Poor's slate is too dark to read, so it prints in the chip's pale grey. */
const tierText = (t: Tier) => (t === "poor" ? "#aab6be" : TIER[t]);
const BAR = { green: ["#7CF2AA", "#1E9E5A"], moderate: ["#FFD36B", "#C98A12"], poor: ["#9AA7B0", "#4F5B63"] } as const;
/** one-decimal height in the viewer's unit, no unit word (the strip's columns are 44 px) */
const num1 = (ft: number, unit: Unit) => (unit === "m" ? ft / M_TO_FT : ft).toFixed(1);

const Arrow = ({ deg, size = 9 }: { deg: number; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${(deg + 180) % 360}deg)`, flexShrink: 0 }}>
    <path d="M12 3 L19 19 L12 15 L5 19 Z" fill="currentColor" />
  </svg>
);
const Chip = ({ tier }: { tier: Tier }) => <span className="sp-chip" data-tier={tier} style={vars({ "--c": TIER[tier] })}>{TIER_WORD[tier]}</span>;

interface TideEv { t: number; ft: number; type: "H" | "L" }

export default function SpotView({ id }: { id: string }) {
  const spot = spotById(id);
  const data = useForecastData();
  const unit = useUnit();
  const [sel, setSel] = useState(0);
  const [now, setNow] = useState(0);   // 0 on the server: nothing is "now" until the page is on a clock
  // `data` is a new object on every poll (checkedAt), so this recomputes each minute: a buoy going quiet can never stay applied here
  const points = useMemo(() => (spot ? forecastFor(spot, data) : []), [spot, data]);
  // live webcams at this break (the map's own 1.2 km attach rule), for the camera mark in the top row
  const cams = useWebcams();
  const camCount = useMemo(() => (spot ? groupCams(cams, [{ id: spot.id, name: spot.name, lat: spot.location.lat, lon: spot.location.lon }]).find((g) => g.spotId === spot.id)?.cams.length ?? 0 : 0), [cams, spot]);
  // Open on the hour nearest now, once the forecast is in (was: the run's first hour, 2 PM on a 9 PM visit). A pick the
  // reader has made is kept across the minute re-poll.
  const picked = useRef(false);
  const choose = (i: number) => { picked.current = true; setSel(i); };
  // the page's clock (the "now" line on today's card, the dot under the current hour): set once painted, then each minute
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const raf = requestAnimationFrame(tick), id = setInterval(tick, 60_000);
    return () => { cancelAnimationFrame(raf); clearInterval(id); };
  }, []);
  useEffect(() => {
    if (picked.current || !points.length) return;
    const t = Date.now();
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(Date.parse(points[i].valid_time) - t) < Math.abs(Date.parse(points[best].valid_time) - t)) best = i;
    setSel(best);
  }, [points]);

  if (!spot) {
    return (
      <main className="sp">
        <TopBar />
        <div className="sp-card nesurf-glass sp-doc-intro">
          <h1>Unknown break</h1>
          <p>There is no spot called &ldquo;{id}&rdquo; in the forecast. <Link href="/">Back to the map</Link></p>
        </div>
      </main>
    );
  }

  const best = bestWindow(points, spot.location);
  const days = byDay(points, spot.location);
  const cur: ForecastPoint | undefined = points[sel];
  const openDay = cur ? days.find((d) => d.points.includes(cur)) : undefined;
  const station = data.tides[spot.tide.station_id] ?? null;
  const hilo: TideEv[] = (station?.hilo ?? []).map((e) => ({ t: Date.parse(e.t), ft: e.v * M_TO_FT, type: e.type }));
  // one height scale for every card and the open day, so a 2 ft day and a 6 ft day look different
  const yMax = Math.max(2, ...points.map((p) => p.result.face_ft)) * 1.12;
  const loading = data.loading && !points.length;

  return (
    <main className="sp">
      <TopBar spotId={spot.id} spotName={spot.name} cams={camCount} />
      <div className="sp-grid">
        <div className="sp-main">
          <header className="sp-card nesurf-glass sp-head">
            <div className="sp-title">
              <h1>{spot.name}</h1>
              <p>{[spot.area ?? spot.state, spot.break_type, `faces ${compass(spot.facing_deg)}`, spot.skill].filter(Boolean).join(" · ")}</p>
            </div>
            {data.error && <p className="sp-alert">{data.error}</p>}
            {cur ? <NowReadout spot={spot} p={cur} unit={unit} /> : loading ? (
              <div className="sp-skel" aria-busy="true" aria-label="Loading the forecast"><i /><i /><i /><i /></div>
            ) : <p className="sp-dim" style={{ margin: 0, fontSize: 13 }}>No forecast hours for this break yet.</p>}
            {best && (
              <p className="sp-best">
                Best of the week <strong>{fmtWhen.format(new Date(best.valid_time))}</strong> · <strong style={{ color: tierText(tierFor(best.result.score)) }}>{TIER_WORD[tierFor(best.result.score)]}</strong> {best.result.score}/100 · {faceLabel(best.result.face_ft, unit)}
              </p>
            )}
            {/* CC BY 4.0: every height on this page (header, week, hours, panel) comes from the blend wherever ECMWF has a value */}
            {usesEcmwf(points) && <p className="sp-credit">Wave heights: <EcmwfCredit /></p>}
          </header>

          <section className="sp-card nesurf-glass sp-week" aria-label={`The week at ${spot.name}`}>
            <div className="sp-week-head">
              <span className="sp-label">The week</span>
              <span className="sp-legend" aria-label="Rating colours: green good, amber fair, slate poor">
                <i className="sp-dot" style={vars({ "--c": TIER.green })} aria-hidden="true" />Good
                <i className="sp-dot" style={vars({ "--c": TIER.moderate })} aria-hidden="true" />Fair
                <i className="sp-dot" style={vars({ "--c": TIER.poor })} aria-hidden="true" />Poor
              </span>
              <span className="sp-dim">Tap a day for its hours</span>
            </div>
            {loading ? (
              <div className="sp-skel sp-skel-row" aria-busy="true">{Array.from({ length: 7 }, (_, i) => <i key={i} style={vars({ "--i": i })} />)}</div>
            ) : (
              <>
                <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
                  <defs>{(Object.keys(TIER) as Tier[]).map((k) => (
                    <linearGradient key={k} id={`sp-fill-${k}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor={TIER[k]} stopOpacity={k === "poor" ? 0.28 : 0.55} /><stop offset="1" stopColor={TIER[k]} stopOpacity="0.03" />
                    </linearGradient>))}
                  </defs>
                </svg>
                <div className="sp-days" role="group" aria-label="Best surf by day" style={vars({ "--n": Math.max(1, days.length) })}>
                  {days.map((d) => (
                    <DayCard key={d.day} spot={spot} day={d} unit={unit} yMax={yMax} now={now} hilo={hilo} open={d === openDay} onPick={() => choose(points.indexOf(d.best))} />
                  ))}
                </div>
                {openDay && <HourStrip spot={spot} day={openDay} points={points} sel={sel} unit={unit} yMax={yMax} now={now} hilo={hilo} onPick={choose} />}
              </>
            )}
          </section>
        </div>

        <aside className="sp-side" aria-label="Why this score">
          {cur ? (
            <SpotPanel spot={spot} result={cur.result} cond={cur.cond} bathy={data.bathy.spots[spot.id] ?? null}
              buoys={spot.buoys.map((b) => [b, data.ndbc?.buoys[b]])} onClose={() => {}} hideClose />
          ) : loading ? (
            <div className="sp-card nesurf-glass sp-skel" aria-busy="true"><i /><i /><i /><i /></div>
          ) : null}
        </aside>
      </div>
    </main>
  );
}

/** The selected hour: size in its rating colour, chip + score, when, swell, wind (dot coloured by how it hits the beach), tide. */
function NowReadout({ spot, p, unit }: { spot: Spot; p: ForecastPoint; unit: Unit }) {
  const tier = tierFor(p.result.score), d = p.result.dominant, w = p.cond.wind, tide = p.cond.tide;
  const flat = p.result.available === false || p.result.face_ft < 0.5;
  const wind = assessWind(spot, w);
  return (
    <div className="sp-now">
      <div className="sp-size" data-tier={tier} style={vars({ "--c": TIER[tier] })} aria-label={`Surf ${faceLabel(p.result.available === false ? null : p.result.face_ft, unit)}`}>
        {flat ? <b>{p.result.available === false ? "–" : "Flat"}</b> : <><b>{heightNumber(p.result.face_ft, unit)}</b><span>{unit}</span></>}
      </div>
      <div className="sp-rating"><Chip tier={tier} /><span>{p.result.score}/100</span></div>
      <div className="sp-facts">
        <span className="sp-when">{fmtWhen.format(new Date(p.valid_time))}</span>
        <span>{d ? <><Arrow deg={d.dp} />swell {heightLabel(d.hs * M_TO_FT, unit)} @ {Math.round(d.tp)} s {compass(d.dp)}</> : "swell n/a"}</span>
        <span><i className="sp-dot" style={vars({ "--c": windColor(wind.label) })} aria-hidden="true" />{w ? `${Math.round(w.speed_kts)} kt ${compass(w.dir_from_deg)} ${windWord(wind.label)}`.trim() : "wind n/a"}{w?.source === "gfs" && <span className="sp-dim" title="Beyond the HRRR's 48 h: GFS-Wave's 16 km wind, coarser near the coast"> GFS</span>}</span>
        <span><i className="sp-dot" style={vars({ "--c": "#9fcbe0" })} aria-hidden="true" />{tide ? `tide ${tide.state} · ${tide.phase} · ${heightLabel(tide.height_m * M_TO_FT, unit)}` : "tide n/a"}</span>
      </div>
    </div>
  );
}

type Day = ReturnType<typeof byDay>[number];

function DayCard({ spot, day: d, unit, yMax, now, hilo, open, onPick }:
  { spot: Spot; day: Day; unit: Unit; yMax: number; now: number; hilo: TideEv[]; open: boolean; onPick: () => void }) {
  const b = d.best, tier = tierFor(b.result.score), t0 = Date.parse(d.points[0].valid_time), bt = Date.parse(b.valid_time);
  const start = t0 - nyMinutes(t0) * 60_000, span = 24 * H;
  const xOf = (t: number) => ((t - start) / span) * 100, yOf = (ft: number) => 40 - (Math.min(ft, yMax) / yMax) * 36;
  const line = d.points.map((p, k) => `${k ? "L" : "M"}${xOf(Date.parse(p.valid_time)).toFixed(1)},${yOf(p.result.face_ft).toFixed(1)}`).join("");
  const area = d.points.length ? `${line}L${xOf(Date.parse(d.points[d.points.length - 1].valid_time)).toFixed(1)},40L${xOf(t0).toFixed(1)},40Z` : "";
  const sun = sunTimes(d.day, spot.location.lat, spot.location.lon);
  const night = sun ? `M0,0H${Math.max(0, xOf(sun.rise)).toFixed(1)}V40H0ZM${Math.min(100, xOf(sun.set)).toFixed(1)},0H100V40H${Math.min(100, xOf(sun.set)).toFixed(1)}Z` : "";
  const ev = hilo.filter((e) => e.t >= start && e.t < start + span);
  const dom = b.result.dominant, w = b.cond.wind, wind = assessWind(spot, w);
  const flat = b.result.available === false || b.result.face_ft < 0.5;
  return (
    <button type="button" className="sp-day" aria-pressed={open} data-tier={tier} style={vars({ "--c": TIER[tier] })} onClick={onPick}
      aria-label={`${fmtLong.format(new Date(bt))}: best surf ${faceLabel(b.result.face_ft, unit)} at ${hourWord(bt)}, ${TIER_WORD[tier]}${ev.length ? `, tides ${ev.map((e) => `${e.type === "H" ? "high" : "low"} ${clock(e.t)}`).join(", ")}` : ""}`}>
      <span className="sp-day-head"><span title={fmtLong.format(new Date(bt))}>{fmtDayName.format(new Date(bt))} {fmtDayNum.format(new Date(bt))}</span><Chip tier={tier} /></span>
      <span className="sp-day-size">{flat ? <b>Flat</b> : <><b>{heightNumber(b.result.face_ft, unit)}</b><span>{unit} at {hourWord(bt).replace(" ", "").toLowerCase()}</span></>}</span>
      <span className="sp-spark" aria-hidden="true">
        <svg viewBox="0 0 100 40" preserveAspectRatio="none">
          <path d={area} fill={`url(#sp-fill-${tier})`} />
          <path d={line} fill="none" stroke={TIER[tier]} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          {night && <path d={night} fill="rgba(0,0,0,.42)" />}
        </svg>
        {now >= start && now < start + span && <i className="sp-now-line" style={{ left: `${xOf(now).toFixed(1)}%` }} />}
      </span>
      <span className="sp-day-meta">
        <span>{dom ? <><Arrow deg={dom.dp} />{heightLabel(dom.hs * M_TO_FT, unit)} @ {Math.round(dom.tp)} s {compass(dom.dp)}</> : "swell n/a"}</span>
        <span><i className="sp-dot" style={vars({ "--c": windColor(wind.label) })} aria-hidden="true" />{w ? `${Math.round(w.speed_kts)} kt ${compass(w.dir_from_deg)} ${windWord(wind.label)}`.trim() : "wind n/a"}</span>
        <span className="sp-day-tides">{ev.length ? ev.map((e) => <span key={e.t}><b>{e.type}</b> {clock(e.t)}</span>) : b.cond.tide ? <span>tide {b.cond.tide.state} · {b.cond.tide.phase}</span> : <span className="sp-dim">tides n/a</span>}</span>
      </span>
    </button>
  );
}

function HourStrip({ spot, day: d, points, sel, unit, yMax, now, hilo, onPick }:
  { spot: Spot; day: Day; points: ForecastPoint[]; sel: number; unit: Unit; yMax: number; now: number; hilo: TideEv[]; onPick: (i: number) => void }) {
  const b = d.best, bt = Date.parse(b.valid_time), tier = tierFor(b.result.score);
  const t0 = Date.parse(d.points[0].valid_time), start = t0 - nyMinutes(t0) * 60_000;
  const sun = sunTimes(d.day, spot.location.lat, spot.location.lon);
  const ev = hilo.filter((e) => e.t >= start && e.t < start + 24 * H);
  return (
    <div className="sp-hours-card">
      <div className="sp-hours-head">
        <b>{fmtLong.format(new Date(bt))}</b>
        <span>best <strong>{hourWord(bt)}</strong> · {faceLabel(b.result.face_ft, unit)} · <strong style={{ color: tierText(tier) }}>{TIER_WORD[tier]}</strong></span>
        {sun && <span>sunrise <strong>{clock(sun.rise)}</strong> · sunset <strong>{clock(sun.set)}</strong></span>}
        {ev.length > 0 && <span className="sp-hours-tides">tides {ev.map((e) => <span key={e.t}><strong>{e.type === "H" ? "High" : "Low"}</strong> {heightLabel(e.ft, unit)} {clock(e.t)}</span>)}</span>}
      </div>
      <div className="sp-scroll">
        <div className="sp-hours" role="group" aria-label={`Hour by hour, ${fmtLong.format(new Date(bt))}`}>
          {d.points.map((p) => {
            const i = points.indexOf(p), t = Date.parse(p.valid_time), ht = tierFor(p.result.score);
            const flat = p.result.available === false || p.result.face_ft < 0.5;
            const pct = Math.min(100, (p.result.face_ft / yMax) * 100);
            const dom = p.result.dominant, w = p.cond.wind, wind = assessWind(spot, w), tide = p.cond.tide;
            const night = !isDaylight(t, spot.location), isNow = now >= t && now < t + H;
            return (
              <button key={p.valid_time} type="button" className="sp-hour" data-night={night || undefined} data-now={isNow || undefined} aria-pressed={i === sel} onClick={() => onPick(i)}
                aria-label={`${hourWord(t)}: surf ${faceLabel(p.result.face_ft, unit)}, ${TIER_WORD[ht]}${dom ? `, swell ${heightLabel(dom.hs * M_TO_FT, unit)} at ${Math.round(dom.tp)} s from ${compass(dom.dp)}` : ""}${w ? `, wind ${Math.round(w.speed_kts)} kt ${compass(w.dir_from_deg)} ${windWord(wind.label)}` : ""}${tide ? `, tide ${heightLabel(tide.height_m * M_TO_FT, unit)}` : ""}`}>
                <span className="sp-h">{hourLabel(t)}</span>
                <span className="sp-bar-wrap">
                  <span className="sp-bar" style={vars({ height: `${pct.toFixed(1)}%`, "--b1": BAR[ht][0], "--b2": BAR[ht][1] })} />
                  <span className="sp-bar-num" style={{ bottom: `calc(${pct.toFixed(1)}% + 3px)` }}>{flat ? "–" : heightNumber(p.result.face_ft, unit)}</span>
                </span>
                <span className="sp-sw">{dom ? num1(dom.hs * M_TO_FT, unit) : "–"}</span>
                <span className="sp-sw">{dom && <Arrow deg={dom.dp} size={8} />}{dom ? `${Math.round(dom.tp)}s` : ""}</span>
                <span className="sp-wd" style={vars({ "--w": windColor(wind.label) })}>{w ? Math.round(w.speed_kts) : "–"}{w && <Arrow deg={w.dir_from_deg} size={8} />}</span>
                <span className="sp-td">{tide ? num1(tide.height_m * M_TO_FT, unit) : ""}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="sp-key">
        <span><i className="sp-key-bar" aria-hidden="true" />Surf, est. face ({unit}): <b style={{ color: TIER.green }}>good</b> / <b style={{ color: TIER.moderate }}>fair</b> / <b style={{ color: tierText("poor") }}>poor</b></span>
        <span>Swell {unit} · period and the way it travels</span>
        <span>Wind kt <b style={{ color: WIND_ALIGN.offshore }}>off</b> / <b style={{ color: WIND_ALIGN.cross }}>cross</b> / <b style={{ color: "color-mix(in srgb, #FF3366 70%, white)" }}>on</b></span>
        <span>Tide {unit}</span>
        <span className="sp-dim">Shaded hours are night</span>
      </div>
    </div>
  );
}
