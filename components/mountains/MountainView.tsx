"use client";
/**
 * The mountain page (F-D; DESIGN 5.5 "Pages"; CONTRACTS C6-C8, C14, C15): the spot page's black glass carried to one
 * mountain. A top pill row (← Map opens snow mode on this mountain, brand, camera mark slot, share), the header card (name,
 * kind, region; summit / mid / base in ft and m; "Estimated snow on the ground" with its badge; the run's totals), the chart
 * card (past 7 days as hatched bars, the now rule, the forecast days as summit / mid / base bars with the cumulative line,
 * snow level per day), the 24 h / 72 h windows named by their span, and the credits footer.
 *
 * Every number on the page comes from one of four files and carries its source and time under it: `public/data/mountains.json`
 * (heights, tz), `/cache/snow/manifest.json` -> `index.json` -> `points.json` (the forecast; resolved exactly as
 * `useSnowField` does) and `/cache/snow/past/<id>.json` (the last 7 days). Nothing is computed from anything else. Times are
 * in the mountain's `tz`. Text never drops below 12 px; the controls have 44 px targets.
 */
import Link from "next/link";
import { toggleStar,useStars } from "@/lib/stars";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import LogoMark from "@/components/brand/LogoMark";
import CamMark from "@/components/screen/CamMark";
import { TIER } from "@/lib/colors";
import { loadMountains, type Mountain } from "@/lib/mountains";
import { SNOW_ROOT, type SnowIndex, type SnowPointSeries } from "@/lib/snow";
import {
  ELEV_WORD, LOWER_CONFIDENCE, NO_OBSERVED_SNOWFALL, PAGE_FOOTER, PAGE_FOOTER_ENDORSE, SNOW_CREDITS, chartTopIn, cm, dateLabel,
  dayLabel, depthSourceWord, feet, fillSourceWord, forecastDays, hasValue, inches, joinDays, kindWord, latestDepth, metres, nowFraction,
  parseMountainPast, snowLevelWord, spanLabel, stampLabel, whenLabel, windowLabel, type ChartDay, type MountainPast, type Triple,
} from "./mountainData";
import "@/components/spots/spot-page.css";
import "./mountain-page.css";
import { useMountainWeather } from "./useMountainWeather";
import WeatherBlock from "./WeatherBlock";
import ResortReportBlock, { useResortStatus } from "./ResortReportBlock";

const vars = (o: Record<string, string | number>) => o as CSSProperties;
/** Summit, mid, base: the three bar colours (the page's --summit/--mid/--base). */
const ELEV_VAR = ["var(--summit)", "var(--mid)", "var(--base)"] as const;
const WINDOWS = ["24h", "72h"] as const;
const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

import { LOADING, getJson, loadRun, type Load, type Run } from "./mountainLoad";

export default function MountainView({ id, mountain: initial, catalogueDate, cams = 0 }: {
  id: string;
  /** The C8 entry read at build time (the page passes it so the static HTML carries the name and heights). */
  mountain?: Mountain;
  /** The catalogue's `generated_at`, the time under the heights. */
  catalogueDate?: string;
  /** Live webcams at this mountain (wired by the map later): renders the camera mark when > 0. */
  cams?: number;
}) {
  // the live catalogue (one request shared with the map) refreshes the build-time entry; null = not in the catalogue
  const [live, setLive] = useState<Mountain | null | undefined>(undefined);
  const [run, setRun] = useState<Load<Run>>(LOADING);
  const [past, setPast] = useState<Load<MountainPast>>(LOADING);
  const [now, setNow] = useState(0);   // 0 on the server: nothing is "now" until the page is on a clock

  useEffect(() => {
    let alive = true;
    loadMountains().then(ms => { if (alive) setLive(ms.find(m => m.id === id) ?? null); }, () => {});
    return () => { alive = false; };
  }, [id]);
  useEffect(() => {
    const ac = new AbortController();
    loadRun(id, ac.signal).then(
      r => setRun({ state: "ok", data: r }),
      e => { if (!ac.signal.aborted) setRun(e instanceof Error && e.message === "404" ? { state: "missing" } : { state: "error", message: errMsg(e, "Snow forecast unavailable") }); },
    );
    return () => ac.abort();
  }, [id]);
  useEffect(() => {
    const ac = new AbortController();
    getJson(`${SNOW_ROOT}/past/${encodeURIComponent(id)}.json`, ac.signal, true).then(
      j => setPast({ state: "ok", data: parseMountainPast(j, id) }),
      e => { if (!ac.signal.aborted) setPast(e instanceof Error && e.message === "404" ? { state: "missing" } : { state: "error", message: errMsg(e, "Past days unavailable") }); },
    );
    return () => ac.abort();
  }, [id]);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const raf = requestAnimationFrame(tick), timer = setInterval(tick, 60_000);
    return () => { cancelAnimationFrame(raf); clearInterval(timer); };
  }, []);

  const mountain = live ?? initial ?? null;
  const tz = mountain?.tz ?? (past.state === "ok" ? past.data.tz : "America/New_York");
  const wx = useMountainWeather(mountain);
  const rr = useResortStatus(mountain?.kind === "ski" ? mountain.id : null);
  const index = run.state === "ok" ? run.data.index : null;
  const series = run.state === "ok" ? run.data.series : null;
  const pastFile = past.state === "ok" ? past.data : null;
  const fdays = useMemo(() => (series ? forecastDays(series, tz) : []), [series, tz]);
  const rows = useMemo(() => joinDays(pastFile, fdays), [pastFile, fdays]);
  const depth = latestDepth(pastFile);
  const lastDay = fdays.length ? fdays[fdays.length - 1] : null;
  const lowConfidence = series?.flag === 255;

  if (live === null && !initial) {
    return (
      <main className="sp mp">
        <TopRow id={id} />
        <div className="sp-card nesurf-glass sp-doc-intro">
          <h1>Unknown mountain</h1>
          <p>There is no mountain called &ldquo;{id}&rdquo; in the catalogue. <Link href="/?snow=1">Back to the snow map</Link></p>
        </div>
      </main>
    );
  }

  return (
    <main className="sp mp">
      <TopRow id={id} name={mountain?.name} cams={cams} />

      <header className="sp-card nesurf-glass mp-head">
        {mountain ? (
          <div className="sp-title">
            <h1>{mountain.name}</h1>
            <p>{kindWord(mountain.kind)} · {mountain.region} · times in {tz.replace(/_/g, " ")}</p>
          </div>
        ) : (
          <div className="sp-skel" aria-busy="true" aria-label="Loading the mountain"><i /><i /></div>
        )}

        <div className="mp-block">
          <div className="mp-block-head"><span className="mp-label">New snow · full forecast</span></div>
          {run.state === "loading" ? (
            <div className="sp-skel" aria-busy="true" aria-label="Loading the forecast"><i /><i /></div>
          ) : lastDay && index ? (
            <>
              <div className="mp-vals">
                {lastDay.cumIn.map((v, e) => (
                  <div key={e} className="mp-val" data-e={e} style={vars({ "--c": ELEV_VAR[e] })}>
                    <b>{inches(v)}<small>in</small></b>
                    <span>{ELEV_WORD[e]} · {cm(v)}</span>
                  </div>
                ))}
              </div>
              <p className="mp-src">{whenLabel(series!.times[0], tz)} to {whenLabel(lastDay.end, tz)} · {index.source} · NBM cycle {stampLabel(Date.parse(index.inputs.nbm.cycle), tz)} · built {stampLabel(Date.parse(index.built_at), tz)}.</p>
            </>
          ) : (
            <p className="mp-src">{run.state === "missing" ? "No snow forecast yet." : run.state === "error" ? `Snow forecast: ${run.message}.` : "No point forecast for this mountain in the current run."}</p>
          )}
        </div>
        {mountain && (
          <div className="mp-block">
            <div className="mp-heights" role="group" aria-label="Heights">
              {([mountain.summit_m, mountain.mid_m, mountain.base_m] as Triple).map((m, e) => (
                <div key={e} className="mp-tile" data-e={e} style={vars({ "--c": ELEV_VAR[e] })}>
                  <span className="mp-label">{ELEV_WORD[e]}</span>
                  <b>{feet(m)} ft</b>
                  <span>{metres(m)} m</span>
                </div>
              ))}
            </div>
            <p className="mp-src">Heights: {SNOW_CREDITS.mountains.replace(/^Mountains and ski areas: /, "").replace(/\.$/, "")}{(() => { const ms = catalogueDate ? Date.parse(catalogueDate) : NaN; return Number.isFinite(ms) ? ` · catalogue of ${stampLabel(ms, tz)}` : ""; })()}.</p>
          </div>
        )}

        <div className="mp-block">
          <div className="mp-block-head">
            <span className="mp-label">Estimated snow on the ground</span>
            <span className="mp-badge" style={vars({ "--c": TIER.moderate })} title="An analysis estimate, not a measurement at this spot">Estimated</span>
          </div>
          {past.state === "loading" ? (
            <div className="sp-skel" aria-busy="true" aria-label="Loading the snow on the ground"><i /><i /></div>
          ) : depth && hasValue(depth.depth_in) ? (
            <>
              <div className="mp-vals">
                {depth.depth_in.map((v, e) => (
                  <div key={e} className="mp-val" data-e={e} style={vars({ "--c": ELEV_VAR[e] })}>
                    {v === null ? <b>–</b> : <b>{inches(v)}<small>in</small></b>}
                    <span>{ELEV_WORD[e]} · {v === null ? "not analysed here" : cm(v)}</span>
                  </div>
                ))}
              </div>
              <p className="mp-src">{depthSourceWord(depth.depth_source)} for {dateLabel(depth.date)} · past-days file built {stampLabel(Date.parse(pastFile!.generated_at), tz)}.</p>
            </>
          ) : (
            <p className="mp-src">{past.state === "missing" ? "No past-days file for this mountain yet." : past.state === "error" ? `Past days: ${past.message}.` : "No snow-depth analysis for this mountain in the last 7 days."}</p>
          )}
        </div>

      </header>

      {lowConfidence && index && (
        <div className="sp-card nesurf-glass mp-alert" role="note">
          <p className="sp-alert">{LOWER_CONFIDENCE}</p>
          <p className="mp-src">This summit lies outside the NOAA blend; its precipitation comes from {fillSourceWord(index.inputs.fill.source)}. Few stations to check against.</p>
        </div>
      )}

      <section className="sp-card nesurf-glass mp-chart-card" aria-label={`Past 7 days and the forecast${mountain ? ` at ${mountain.name}` : ""}`}>
        <div className="mp-chart-head">
          <span className="mp-label">Past 7 days and the forecast</span>
          <span className="mp-legend" aria-label="Bar colours: summit, mid, base; hatched bars are the past">
            {ELEV_WORD.map((w, e) => <span key={w}><i style={vars({ "--c": ELEV_VAR[e] })} aria-hidden="true" />{w}</span>)}
            <span><i data-past="" aria-hidden="true" />Past</span>
          </span>
        </div>
        {rows.length ? (
          <DayChart rows={rows} tz={tz} now={now} />
        ) : run.state === "loading" || past.state === "loading" ? (
          <div className="sp-skel sp-skel-row" aria-busy="true">{Array.from({ length: 7 }, (_, i) => <i key={i} style={vars({ "--i": i })} />)}</div>
        ) : (
          <p className="mp-src">{run.state === "missing" ? "No snow forecast yet" : "No forecast days"}{pastFile ? "" : " and no past days"} for this mountain.</p>
        )}
        <ChartSources rows={rows} index={index} tz={tz} pastFile={pastFile} />
        {rows.length > 0 && <DayTable rows={rows} tz={tz} />}
      </section>

      {mountain && mountain.kind === "ski" && rr.state === "ok" && rr.data.entry && (
        <section className="sp-card nesurf-glass mp-resort" aria-label={`${mountain.name}'s own snow report`}>
          <div className="mp-block-head"><span className="mp-label">Resort report</span><span className="sp-dim">{rr.data.report ? "the resort's own numbers, read hourly" : ""}</span></div>
          <ResortReportBlock mountain={mountain} st={rr} now={now} />
        </section>
      )}

      {mountain && (
        <section className="sp-card nesurf-glass mp-weather" aria-label={`Weather at ${mountain.name}`}>
          <div className="mp-block-head"><span className="mp-label">Weather</span><span className="sp-dim">{wx.state === "ok" ? (wx.data.source === "nws" ? "NWS point forecast, live" : "Environment Canada, live") : ""}</span></div>
          <WeatherBlock mountain={mountain} wx={wx} now={now} />
        </section>
      )}

      {series && index && (
        <section className="sp-card nesurf-glass mp-windows" aria-label="Snowfall windows">
          <div className="mp-block-head"><span className="mp-label">Snowfall windows</span><span className="sp-dim">p50, with the p10 to p90 range</span></div>
          <Windows series={series} tz={tz} />
          <p className="mp-src">NBM accumulation windows, named by their span in local time. Percentiles after widening · {index.source} · built {stampLabel(Date.parse(index.built_at), tz)}.</p>
        </section>
      )}

      <footer className="sp-card nesurf-glass mp-credits">
        <p><strong>{PAGE_FOOTER}</strong> {PAGE_FOOTER_ENDORSE}</p>
        <Credits pastFile={pastFile} lowConfidence={lowConfidence} fill={index?.inputs.fill.source} />
        <p><Link href="/about#sources">All sources and licences</Link> · <Link href="/about">How Nor’easter works</Link></p>
      </footer>
    </main>
  );
}

/** ← Map (snow mode on this mountain, C15), the brand, the camera mark slot and share. */
function TopRow({ id, name, cams = 0 }: { id: string; name?: string; cams?: number }) {
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const say = (msg: string) => { setToast(msg); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setToast(""), 2200); };
  const starred=useStars().includes(id);
  const mapHref = `/?snow=1&m=${encodeURIComponent(id)}`;
  const share = async () => {
    const url = window.location.href, title = name ? `${name} snow forecast — Nor’easter` : document.title;
    try {
      if (typeof navigator.share === "function") { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url); say("Link copied");
    } catch (e) { if ((e as { name?: string })?.name !== "AbortError") say("Could not share"); }
  };
  return (
    <div className="sp-top nesurf-glass">
      <Link href={mapHref} className="nesurf-glass-btn sp-back hit44" aria-label="Back to the snow map">
        <span aria-hidden="true" style={{ display: "inline" }}>←</span><span>Map</span>
      </Link>
      <Link className="nesurf-brand" href="/" prefetch={false} aria-label="Back to my feed">
        <span className="nesurf-brand-mark"><LogoMark size={22} title="Nor’easter" /></span>
        <span className="nesurf-brand-name">My feed</span>
      </Link>
      <div className="sp-actions">
        {cams > 0 && <CamMark count={cams} name={name ?? "this mountain"} href={`${mapHref}&cams=1`} className="sp-cam" />}
        <button type="button" className="nesurf-glass-btn sp-icon hit44" style={{fontSize:23}} aria-pressed={starred} aria-label={starred?"Remove mountain from my feed":"Save mountain to my feed"} onClick={()=>toggleStar(id)}>{starred?"★":"☆"}</button>
        <button type="button" className="nesurf-glass-btn sp-icon hit44" aria-label="Share this forecast" title="Share" onClick={share}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
          </svg>
        </button>
      </div>
      <div className="sp-toast nesurf-glass" role="status" aria-live="polite" data-show={toast ? "" : undefined}>{toast}</div>
    </div>
  );
}

/**
 * One column per day: hatched past bars (US) or "n/a" (Canada), then the forecast's summit / mid / base bars; one SVG overlay
 * carries the past | forecast boundary, the cumulative line (summit) and the now rule. HTML text, so nothing scales below 12 px.
 */
export function DayChart({ rows, tz, now }: { rows: ChartDay[]; tz: string; now: number }) {
  const n = rows.length, top = chartTopIn(rows);
  const first = rows.findIndex(r => r.kind === "forecast");
  const nowX = nowFraction(rows, now);
  const pct = (v: number) => Math.min(100, (v / top) * 100);
  // the cumulative line: from the boundary at zero to each forecast day's end
  const cumPts: [number, number][] = first < 0 ? [] : [[(first / n) * 100, 100]];
  rows.forEach((r, k) => { if (r.kind === "forecast") cumPts.push([((k + 1) / n) * 100, 100 - pct(r.cumIn[0])]); });
  const cumPath = cumPts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");
  const last = cumPts.length > 1 ? cumPts[cumPts.length - 1] : null;
  const lastRow = [...rows].reverse().find(r => r.kind === "forecast");
  const title = (r: ChartDay) => r.kind === "past"
    ? `${dateLabel(r.date)}: ${hasValue(r.newIn) ? `new snow ${r.newIn.map((v, e) => `${ELEV_WORD[e].toLowerCase()} ${v === null ? "n/a" : `${inches(v)} in`}`).join(", ")} (${r.newSource}, ${r.window})` : NO_OBSERVED_SNOWFALL}`
    : `${dateLabel(r.date)}, ${whenLabel(r.start, tz)} to ${whenLabel(r.end, tz)}: new snow ${r.newIn.map((v, e) => `${ELEV_WORD[e].toLowerCase()} ${inches(v)} in`).join(", ")}; ${inches(r.cumIn[0])} in at the summit since the run began`;
  return (
    <div className="sp-scroll">
      <div className="mp-chart" style={vars({ "--n": n })}>
        <div className="mp-row mp-heads" aria-hidden="true">
          {rows.map((r, k) => <span key={`${r.kind}-${r.date}-${k}`} data-kind={r.kind}>{dayLabel(r.date)}</span>)}
          {nowX !== null && <span className="mp-now" style={{ left: `${(nowX * 100).toFixed(2)}%` }}>now</span>}
        </div>
        <div className="mp-bars-wrap">
          <div className="mp-row mp-bars" role="list">
            {rows.map((r, k) => (
              <div key={`${r.kind}-${r.date}-${k}`} className="mp-col" data-kind={r.kind} role="listitem" aria-label={title(r)} title={title(r)}>
                {hasValue(r.newIn) ? r.newIn.map((v, e) => v === null ? null : (
                  <span key={e} className="mp-bar" data-zero={v < 0.05 ? "" : undefined} style={vars({ "--c": ELEV_VAR[e], height: `${pct(v).toFixed(1)}%` })} />
                )) : <span className="mp-na">n/a</span>}
              </div>
            ))}
          </div>
          <svg className="mp-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line x1="0" x2="100" y1="50" y2="50" stroke="rgba(255,255,255,.07)" vectorEffect="non-scaling-stroke" />
            {first > 0 && <line x1={(first / n) * 100} x2={(first / n) * 100} y1="0" y2="100" stroke="rgba(255,255,255,.35)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
            {cumPath && <path d={cumPath} fill="none" stroke="var(--summit)" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
            {nowX !== null && <line x1={nowX * 100} x2={nowX * 100} y1="0" y2="100" stroke="rgba(255,255,255,.85)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />}
          </svg>
          <span className="mp-ymax" aria-hidden="true">{top} in</span>
          {last && lastRow?.kind === "forecast" && (
            <span className="mp-cum-end" style={{ left: `${last[0].toFixed(2)}%`, top: `${last[1].toFixed(2)}%` }} aria-hidden="true">{inches(lastRow.cumIn[0])} in</span>
          )}
        </div>
        <div className="mp-row mp-nums" aria-hidden="true">
          {rows.map((r, k) => { const v = r.newIn?.[0] ?? null; return <span key={`${r.kind}-${r.date}-${k}`} data-kind={r.kind} data-na={v === null ? "" : undefined}>{v === null ? "–" : inches(v)}</span>; })}
        </div>
      </div>
    </div>
  );
}

/** The chart's source line: what the past bars are, what the forecast bars are, and the time of each. */
export function ChartSources({ rows, index, tz, pastFile }: { rows: ChartDay[]; index: SnowIndex | null; tz: string; pastFile: MountainPast | null }) {
  const pastSources = [...new Set(rows.flatMap(r => (r.kind === "past" && r.newSource ? [r.newSource] : [])))];
  const hasPast = rows.some(r => r.kind === "past");
  const hasForecast = rows.some(r => r.kind === "forecast");
  if (!hasPast && !hasForecast) return null;
  return (
    <p className="mp-src">
      Bars are new snow in inches at the summit, mid and base; the number is the summit.
      {hasPast && pastFile && <> Past: {pastSources.length ? `${pastSources.join(", ")} analysis, 24 h ending 12Z, ` : `${NO_OBSERVED_SNOWFALL}; `}file built {stampLabel(Date.parse(pastFile.generated_at), tz)}.</>}
      {hasForecast && index && <> Forecast: {index.source}, local days ({tz.replace(/_/g, " ")}), from the run of {stampLabel(Date.parse(index.origin), tz)}; the line is the summit total since then.</>}
    </p>
  );
}

/** Day by day, folded: new snow at the three heights, the summit total or the depth, the snow level, the source. */
export function DayTable({ rows, tz }: { rows: ChartDay[]; tz: string }) {
  return (
    <details className="mp-days">
      <summary>Day by day</summary>
      <div className="sp-scroll">
        <table className="mp-table">
          <thead>
            <tr><th scope="col">Day</th><th scope="col">Summit</th><th scope="col">Mid</th><th scope="col">Base</th><th scope="col">Total / depth</th><th scope="col">Snow level</th><th scope="col">Source</th></tr>
          </thead>
          <tbody>
            {rows.map((r, k) => r.kind === "past" ? (
              <tr key={`p-${r.date}-${k}`} data-kind="past">
                <th scope="row">{dayLabel(r.date)} <span className="sp-dim">{dateLabel(r.date)}</span></th>
                {hasValue(r.newIn) ? r.newIn.map((v, e) => <td key={e}>{v === null ? "–" : inches(v)}</td>) : <td colSpan={3} className="mp-td-na">{NO_OBSERVED_SNOWFALL}</td>}
                <td>{hasValue(r.depthIn) ? `depth ${r.depthIn.map(v => (v === null ? "–" : inches(v))).join(" / ")}` : "–"}</td>
                <td>–</td>
                <td className="mp-td-src">{[r.newSource, r.depthSource ? depthSourceWord(r.depthSource) : null].filter(Boolean).join(" · ") || "–"} · {r.window}</td>
              </tr>
            ) : (
              <tr key={`f-${r.date}-${k}`} data-kind="forecast">
                <th scope="row">{dayLabel(r.date)} <span className="sp-dim">{whenLabel(r.start, tz).replace(/^\S+ /, "")} to {whenLabel(r.end, tz).replace(/^\S+ /, "")}</span></th>
                {r.newIn.map((v, e) => <td key={e}>{inches(v)}</td>)}
                <td>total {inches(r.cumIn[0])}</td>
                <td>{snowLevelWord(r.snowLevelM) ?? <span className="sp-dim">none</span>}</td>
                <td className="mp-td-src">NBM point forecast{r.clippedStart ? ", from the run origin" : ""}{r.clippedEnd ? ", to the run end" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mp-src">Inches, one decimal. Snow level: rain below this height, snow above, over the day&apos;s steps at the summit point (C6 `sl`; none = no precipitation).</p>
    </details>
  );
}

/** The two C6 windows: p10 to p90 range with the p50 tick, per elevation, titled by the span in local time. */
export function Windows({ series, tz }: { series: SnowPointSeries; tz: string }) {
  const max = Math.max(1, ...WINDOWS.flatMap(w => series.pctIn[w].map(t => t[2])));
  return (
    <div className="mp-wins">
      {WINDOWS.map(w => {
        const win = series.windows[w];
        return (
          <div key={w} className="mp-win">
            <div className="mp-win-head"><b>{windowLabel(win.start, win.end, tz)}</b><span>{spanLabel(win.start, win.end)}</span></div>
            {series.pctIn[w].map(([p10, p50, p90], e) => (
              <div key={e} className="mp-range-row" style={vars({ "--c": ELEV_VAR[e] })}>
                <span>{ELEV_WORD[e]}</span>
                <div className="mp-track" aria-hidden="true">
                  <i style={{ left: `${((p10 / max) * 100).toFixed(1)}%`, width: `${(((p90 - p10) / max) * 100).toFixed(1)}%` }} />
                  <b style={{ left: `${((p50 / max) * 100).toFixed(1)}%` }} />
                </div>
                <span aria-label={`${ELEV_WORD[e]}: median ${inches(p50)} inches, range ${inches(p10)} to ${inches(p90)}`}>{inches(p50)} in <small>({inches(p10)}–{inches(p90)})</small></span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** The C14 lines that apply to what this page shows. */
export function Credits({ pastFile, lowConfidence, fill }: { pastFile: MountainPast | null; lowConfidence: boolean; fill: string | undefined }) {
  const days = pastFile?.days ?? [];
  const snodas = days.some(d => d.depth_source === "SNODAS" || d.depth_source === "blend");
  const caldas = days.some(d => d.depth_source === "CaLDAS" || d.depth_source === "blend");
  const nohrsc = days.some(d => d.new_source !== null);
  return (
    <ul>
      <li>{SNOW_CREDITS.nbm}</li>
      <li>{SNOW_CREDITS.gfs}</li>
      {lowConfidence && fill === "ecmwf" && <li>{SNOW_CREDITS.ecmwf}</li>}
      {snodas && <li>{SNOW_CREDITS.snodas} {SNOW_CREDITS.snodasCitation}</li>}
      {caldas && <li>{SNOW_CREDITS.caldas}</li>}
      {nohrsc && <li>{SNOW_CREDITS.nohrsc}</li>}
      <li>{SNOW_CREDITS.mountains}</li>
    </ul>
  );
}
