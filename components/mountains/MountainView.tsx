"use client";
/** A single elevation drives the headline and daily chart. Keep source timestamps and all three series available. */
import "../report.css";
import SnowDays from "./SnowDays";
import Link from "next/link";
import { toggleStar, useStars } from "@/lib/stars";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import LogoMark from "@/components/brand/LogoMark";
import CamMark from "@/components/screen/CamMark";

import { loadMountains, type Mountain } from "@/lib/mountains";
import { SNOW_ROOT, type SnowIndex, type SnowPointSeries } from "@/lib/snow";
import {
  ELEV_WORD,
  LOWER_CONFIDENCE,
  NO_OBSERVED_SNOWFALL,
  PAGE_FOOTER,
  PAGE_FOOTER_ENDORSE,
  SNOW_CREDITS,
  cm,
  dateLabel,
  clockLabel,
  localDayKey,
  dayLabel,
  depthSourceWord,
  feet,
  fillSourceWord,
  forecastDays,
  hasValue,
  inches,
  joinDays,
  kindWord,
  latestDepth,
  metres,
  parseMountainPast,
  snowLevelWord,
  spanLabel,
  stampLabel,
  whenLabel,
  windowLabel,
  type ChartDay,
  type MountainPast,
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

export default function MountainView({
  id,
  mountain: initial,
  catalogueDate,
  cams = 0,
}: {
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
  const [now, setNow] = useState(0); // 0 on the server: nothing is "now" until the page is on a clock

  useEffect(() => {
    let alive = true;
    loadMountains().then(
      (ms) => {
        if (alive) setLive(ms.find((m) => m.id === id) ?? null);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [id]);
  useEffect(() => {
    const ac = new AbortController();
    loadRun(id, ac.signal).then(
      (r) => setRun({ state: "ok", data: r }),
      (e) => {
        if (!ac.signal.aborted)
          setRun(
            e instanceof Error && e.message === "404"
              ? { state: "missing" }
              : { state: "error", message: errMsg(e, "Snow forecast unavailable") },
          );
      },
    );
    return () => ac.abort();
  }, [id]);
  useEffect(() => {
    const ac = new AbortController();
    getJson(`${SNOW_ROOT}/past/${encodeURIComponent(id)}.json`, ac.signal, true).then(
      (j) => setPast({ state: "ok", data: parseMountainPast(j, id) }),
      (e) => {
        if (!ac.signal.aborted)
          setPast(
            e instanceof Error && e.message === "404"
              ? { state: "missing" }
              : { state: "error", message: errMsg(e, "Past days unavailable") },
          );
      },
    );
    return () => ac.abort();
  }, [id]);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const raf = requestAnimationFrame(tick),
      timer = setInterval(tick, 60_000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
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
  const [level, setLevel] = useState(0);
  const ground = depth?.depth_in?.[level];
  const lowConfidence = series?.flag === 255;

  if (live === null && !initial) {
    return (
      <main className="sp mp ne-report">
        <TopRow id={id} />
        <div className="sp-card nesurf-glass sp-doc-intro">
          <h1>Unknown mountain</h1>
          <p>
            There is no mountain called &ldquo;{id}&rdquo; in the catalogue.{" "}
            <Link href="/?snow=1">Back to the snow map</Link>
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="sp mp ne-report">
      <TopRow id={id} name={mountain?.name} cams={cams} />

      <header className="sp-card ne-hero ne-snow">
        <div className="ne-landscape">
          <h1>{mountain?.name ?? "Loading the mountain…"}</h1>
          <span className="ne-meta">{mountain && [mountain.region, kindWord(mountain.kind)].join(" · ")}</span>
          <div className="ne-kicker">{ELEV_WORD[level]} · New snow</div>
          {lastDay && series ? (
            <>
              <strong className="ne-number">
                {inches(lastDay.cumIn[level])}
                <small>in</small>
              </strong>
              <span className="ne-meta">
                {dateLabel(localDayKey(series.times[0], tz))} {clockLabel(series.times[0], tz)} –{" "}
                {dateLabel(localDayKey(lastDay.end, tz))} {clockLabel(lastDay.end, tz)} · local
              </span>
            </>
          ) : (
            <p role="status">
              {run.state === "loading"
                ? "Loading forecast…"
                : run.state === "error"
                  ? run.message
                  : "Forecast unavailable"}
            </p>
          )}
        </div>
        {mountain && (
          <div className="ne-trio" role="group" aria-label="Choose elevation">
            {[mountain.summit_m, mountain.mid_m, mountain.base_m].map((m, i) => (
              <button type="button" key={i} aria-pressed={level === i} onClick={() => setLevel(i)}>
                <span>{ELEV_WORD[i]}</span>
                <b>{lastDay ? inches(lastDay.cumIn[i]) + " in" : "—"}</b>
                <small>{feet(m)} ft</small>
              </button>
            ))}
          </div>
        )}
        <div className="ne-line" aria-label="Estimated snow on the ground">
          <span>
            {ELEV_WORD[level]} depth · estimated{depth && " · " + dateLabel(depth.date)}
          </span>
          <b>{ground == null ? "—" : inches(ground) + " in"}</b>
        </div>
      </header>

      {lowConfidence && index && (
        <div className="sp-card nesurf-glass mp-alert" role="note">
          <p className="sp-alert">{LOWER_CONFIDENCE}</p>
          <p className="mp-src">
            This summit lies outside the NOAA blend; its precipitation comes from{" "}
            {fillSourceWord(index.inputs.fill.source)}. Few stations to check against.
          </p>
        </div>
      )}

      <section
        className="sp-card nesurf-glass mp-chart-card"
        aria-label={`Past 7 days and the forecast${mountain ? ` at ${mountain.name}` : ""}`}
      >
        <div className="ne-kicker">Daily snow · {ELEV_WORD[level]} · in</div>
        {rows.length ? (
          <SnowDays rows={rows} level={level} tz={tz} />
        ) : run.state === "loading" || past.state === "loading" ? (
          <div className="sp-skel sp-skel-row" aria-busy="true">
            {Array.from({ length: 7 }, (_, i) => (
              <i key={i} style={vars({ "--i": i })} />
            ))}
          </div>
        ) : (
          <p className="mp-src">
            {run.state === "missing" ? "No snow forecast yet" : "No forecast days"}
            {pastFile ? "" : " and no past days"} for this mountain.
          </p>
        )}

        {rows.length > 0 && <DayTable rows={rows} tz={tz} />}
      </section>

      {mountain && mountain.kind === "ski" && rr.state === "ok" && rr.data.entry && (
        <section className="sp-card nesurf-glass mp-resort" aria-label={`${mountain.name}'s own snow report`}>
          <div className="mp-block-head">
            <span className="mp-label">Resort report</span>
            <span className="sp-dim">{rr.data.report ? "Resort data" : ""}</span>
          </div>
          <ResortReportBlock mountain={mountain} st={rr} now={now} />
        </section>
      )}

      {mountain && (
        <section className="sp-card nesurf-glass mp-weather" aria-label={`Weather at ${mountain.name}`}>
          <div className="mp-block-head">
            <span className="mp-label">Weather</span>
            <span className="sp-dim">
              {wx.state === "ok"
                ? wx.data.source === "nws"
                  ? "NWS point forecast"
                  : "Environment Canada"
                : ""}
            </span>
          </div>
          <WeatherBlock mountain={mountain} wx={wx} now={now} />
        </section>
      )}

      {series && index && (
        <details className="sp-card mp-windows">
          <summary>24 &amp; 72 hour snowfall</summary>
          <Windows series={series} tz={tz} />
          <p className="mp-src">
            Median snowfall in inches. Ranges show the 10th to 90th percentiles where they differ.
          </p>
        </details>
      )}
      <details className="sp-card mp-credits">
        <summary>Sources, forecast times &amp; metric values</summary>
        {mountain &&
          [mountain.summit_m, mountain.mid_m, mountain.base_m].map((m, i) => (
            <p key={i}>
              {ELEV_WORD[i]} · {metres(m)} m{lastDay && " · new snow " + cm(lastDay.cumIn[i])}
              {depth?.depth_in?.[i] != null && " · estimated depth " + cm(depth.depth_in[i]!)}
            </p>
          ))}
        {index && (
          <p>
            {index.source} · Cycle {stampLabel(Date.parse(index.inputs.nbm.cycle), tz)} · Built{" "}
            {stampLabel(Date.parse(index.built_at), tz)}
          </p>
        )}
        {depth && (
          <p>
            Depth · {depthSourceWord(depth.depth_source)} · {dateLabel(depth.date)}
          </p>
        )}
        <p>
          Elevation catalogue ·{" "}
          {catalogueDate && Number.isFinite(Date.parse(catalogueDate))
            ? stampLabel(Date.parse(catalogueDate), tz)
            : "Date unavailable"}
        </p>
        <ChartSources rows={rows} index={index} tz={tz} pastFile={pastFile} />
        <p>
          <strong>{PAGE_FOOTER}</strong> {PAGE_FOOTER_ENDORSE}
        </p>
        <Credits pastFile={pastFile} lowConfidence={lowConfidence} fill={index?.inputs.fill.source} />
        <p>
          <Link href="/about#sources">All sources and licences</Link> ·{" "}
          <Link href="/about">How Nor’easter works</Link>
        </p>
      </details>
    </main>
  );
}

/** ← Map (snow mode on this mountain, C15), the brand, the camera mark slot and share. */
function TopRow({ id, name, cams = 0 }: { id: string; name?: string; cams?: number }) {
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const say = (msg: string) => {
    setToast(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 2200);
  };
  const starred = useStars().includes(id);
  const mapHref = `/?snow=1&m=${encodeURIComponent(id)}`;
  const share = async () => {
    const url = window.location.href,
      title = name ? `${name} snow forecast — Nor’easter` : document.title;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      say("Link copied");
    } catch (e) {
      if ((e as { name?: string })?.name !== "AbortError") say("Could not share");
    }
  };
  return (
    <div className="sp-top nesurf-glass">
      <Link href={mapHref} className="nesurf-glass-btn sp-back hit44" aria-label="Back to the snow map">
        <span aria-hidden="true" style={{ display: "inline" }}>
          ←
        </span>
        <span>Map</span>
      </Link>
      <Link className="nesurf-brand" href="/" prefetch={false} aria-label="Back to my feed">
        <span className="nesurf-brand-mark">
          <LogoMark size={22} title="Nor’easter" />
        </span>
        <span className="nesurf-brand-name">My feed</span>
      </Link>
      <div className="sp-actions">
        {cams > 0 && (
          <CamMark count={cams} name={name ?? "this mountain"} href={`${mapHref}&cams=1`} className="sp-cam" />
        )}
        <button
          type="button"
          className="nesurf-glass-btn sp-icon hit44"
          style={{ fontSize: 23 }}
          aria-pressed={starred}
          aria-label={starred ? "Remove mountain from my feed" : "Save mountain to my feed"}
          onClick={() => toggleStar(id)}
        >
          {starred ? "★" : "☆"}
        </button>
        <button
          type="button"
          className="nesurf-glass-btn sp-icon hit44"
          aria-label="Share this forecast"
          title="Share"
          onClick={share}
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 3v12" />
            <path d="M8 7l4-4 4 4" />
            <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
          </svg>
        </button>
      </div>
      <div
        className="sp-toast nesurf-glass"
        role="status"
        aria-live="polite"
        data-show={toast ? "" : undefined}
      >
        {toast}
      </div>
    </div>
  );
}

/** The chart's source line: what the past bars are, what the forecast bars are, and the time of each. */
export function ChartSources({
  rows,
  index,
  tz,
  pastFile,
}: {
  rows: ChartDay[];
  index: SnowIndex | null;
  tz: string;
  pastFile: MountainPast | null;
}) {
  const pastSources = [
    ...new Set(rows.flatMap((r) => (r.kind === "past" && r.newSource ? [r.newSource] : []))),
  ];
  const hasPast = rows.some((r) => r.kind === "past");
  const hasForecast = rows.some((r) => r.kind === "forecast");
  if (!hasPast && !hasForecast) return null;
  return (
    <p className="mp-src">
      Bars show daily snowfall at the chosen elevation. A dash means data is unavailable.
      {hasPast && pastFile && (
        <>
          {" "}
          Past:{" "}
          {pastSources.length
            ? `${pastSources.join(", ")} analysis, 24 h ending 12Z, `
            : `${NO_OBSERVED_SNOWFALL}; `}
          file built {stampLabel(Date.parse(pastFile.generated_at), tz)}.
        </>
      )}
      {hasForecast && index && (
        <>
          {" "}
          Forecast: {index.source}, local days ({tz.replace(/_/g, " ")}), from the run of{" "}
          {stampLabel(Date.parse(index.origin), tz)}.
        </>
      )}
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
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Summit</th>
              <th scope="col">Mid</th>
              <th scope="col">Base</th>
              <th scope="col">Total / depth</th>
              <th scope="col">Snow level</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, k) =>
              r.kind === "past" ? (
                <tr key={`p-${r.date}-${k}`} data-kind="past">
                  <th scope="row">
                    {dayLabel(r.date)} <span className="sp-dim">{dateLabel(r.date)}</span>
                  </th>
                  {hasValue(r.newIn) ? (
                    r.newIn.map((v, e) => <td key={e}>{v === null ? "–" : inches(v)}</td>)
                  ) : (
                    <td colSpan={3} className="mp-td-na">
                      {NO_OBSERVED_SNOWFALL}
                    </td>
                  )}
                  <td>
                    {hasValue(r.depthIn)
                      ? `depth ${r.depthIn.map((v) => (v === null ? "–" : inches(v))).join(" / ")}`
                      : "–"}
                  </td>
                  <td>–</td>
                  <td className="mp-td-src">
                    {[r.newSource, r.depthSource ? depthSourceWord(r.depthSource) : null]
                      .filter(Boolean)
                      .join(" · ") || "–"}{" "}
                    · {r.window}
                  </td>
                </tr>
              ) : (
                <tr key={`f-${r.date}-${k}`} data-kind="forecast">
                  <th scope="row">
                    {dayLabel(r.date)}{" "}
                    <span className="sp-dim">
                      {whenLabel(r.start, tz).replace(/^\S+ /, "")} to{" "}
                      {whenLabel(r.end, tz).replace(/^\S+ /, "")}
                    </span>
                  </th>
                  {r.newIn.map((v, e) => (
                    <td key={e}>{inches(v)}</td>
                  ))}
                  <td>total {inches(r.cumIn[0])}</td>
                  <td>{snowLevelWord(r.snowLevelM) ?? <span className="sp-dim">none</span>}</td>
                  <td className="mp-td-src">
                    NBM point forecast{r.clippedStart ? ", from the run origin" : ""}
                    {r.clippedEnd ? ", to the run end" : ""}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <p className="mp-src">
        Inches, one decimal. Snow level: rain below this height, snow above, over the day&apos;s steps at the
        summit point (C6 `sl`; none = no precipitation).
      </p>
    </details>
  );
}

/** The two C6 windows: p10 to p90 range with the p50 tick, per elevation, titled by the span in local time. */
export function Windows({ series, tz }: { series: SnowPointSeries; tz: string }) {
  const max = Math.max(1, ...WINDOWS.flatMap((w) => series.pctIn[w].map((t) => t[2])));
  return (
    <div className="mp-wins">
      {WINDOWS.map((w) => {
        const win = series.windows[w];
        return (
          <div key={w} className="mp-win">
            <div className="mp-win-head">
              <b>{windowLabel(win.start, win.end, tz)}</b>
              <span>{spanLabel(win.start, win.end)}</span>
            </div>
            {series.pctIn[w].map(([p10, p50, p90], e) => (
              <div key={e} className="mp-range-row" style={vars({ "--c": ELEV_VAR[e] })}>
                <span>{ELEV_WORD[e]}</span>
                <div className="mp-track" aria-hidden="true">
                  <i
                    style={{
                      left: `${((p10 / max) * 100).toFixed(1)}%`,
                      width: `${(((p90 - p10) / max) * 100).toFixed(1)}%`,
                    }}
                  />
                  <b style={{ left: `${((p50 / max) * 100).toFixed(1)}%` }} />
                </div>
                <span
                  aria-label={`${ELEV_WORD[e]}: median ${inches(p50)} inches, range ${inches(p10)} to ${inches(p90)}`}
                >
                  {inches(p50)} in{" "}
                  {inches(p10) !== inches(p90) && (
                    <small>
                      ({inches(p10)}–{inches(p90)})
                    </small>
                  )}
                </span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** The C14 lines that apply to what this page shows. */
export function Credits({
  pastFile,
  lowConfidence,
  fill,
}: {
  pastFile: MountainPast | null;
  lowConfidence: boolean;
  fill: string | undefined;
}) {
  const days = pastFile?.days ?? [];
  const snodas = days.some((d) => d.depth_source === "SNODAS" || d.depth_source === "blend");
  const caldas = days.some((d) => d.depth_source === "CaLDAS" || d.depth_source === "blend");
  const nohrsc = days.some((d) => d.new_source !== null);
  return (
    <ul>
      <li>{SNOW_CREDITS.nbm}</li>
      <li>{SNOW_CREDITS.gfs}</li>
      {lowConfidence && fill === "ecmwf" && <li>{SNOW_CREDITS.ecmwf}</li>}
      {snodas && (
        <li>
          {SNOW_CREDITS.snodas} {SNOW_CREDITS.snodasCitation}
        </li>
      )}
      {caldas && <li>{SNOW_CREDITS.caldas}</li>}
      {nohrsc && <li>{SNOW_CREDITS.nohrsc}</li>}
      <li>{SNOW_CREDITS.mountains}</li>
    </ul>
  );
}
