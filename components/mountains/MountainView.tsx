"use client";
import ExplorerLink from "../field/ExplorerLink";
import { clock as fieldClock, metric, snowQty, elevationText } from "../field/series";
import { modes } from "../field/layers";
import { clockStart, fieldPeriod, fieldUrl, readFieldLink, reportTotals, reportUrl, restoreAnchor, type Level } from "@/lib/fieldClock";
import { useReportSelection } from "../field/useReportSelection";
import { useUnit } from "@/lib/units";
/** A single elevation drives the headline and daily chart. Keep source timestamps and all three series available. */
import resortMaps from "@/data/ski-maps.json";
import { mountainStyle } from "@/lib/forecastArt";
import "../forecast-art.css";
import "../report.css";
import SnowDays from "./SnowDays";
import Link from "next/link";
import TopBar from "@/components/spots/TopBar";
import { useEffect, useMemo, useState, type CSSProperties } from "react";

import { loadMountains, type Mountain } from "@/lib/mountains";
import { snowRange, type SnowIndex, type SnowPointSeries } from "@/lib/snow";
import {
  ELEV_WORD,
  LOWER_CONFIDENCE,
  NO_OBSERVED_SNOWFALL,
  PAGE_FOOTER,
  PAGE_FOOTER_ENDORSE,
  SNOW_CREDITS,
  cm,
  dateLabel,
  dayLabel,
  depthSourceWord,
  fillSourceWord,
  forecastDays,
  hasValue,
  joinDays,
  kindWord,
  latestDepth,
  metres,
  snowLevelWord,
  snowSamplingNote,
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
import { useMountainSnow } from "./useMountainSnow";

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
  const { run, past } = useMountainSnow(id);
  const [link] = useState(() => readFieldLink(new URLSearchParams(typeof window === "undefined" ? "" : window.location.search)));
  const unit = useUnit();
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
  const series = run.state === "ok" && run.data.series?.flag ? run.data.series : null;
  const pastFile = past.state === "ok" ? past.data : null;
  const fdays = useMemo(() => (series ? forecastDays(series, tz) : []), [series, tz]);
  const rows = useMemo(() => joinDays(pastFile, fdays), [pastFile, fdays]);
  const depth = latestDepth(pastFile);
  const resort = (resortMaps as Record<string, { map?:string; geometry?:boolean; matches?:string[] }>)[id];
  const [terrainTime, setTerrainTime] = useState(0);
  const [elevation, setLevel] = useState<Level|null>(null);
  const level = elevation ?? (now ? link.level : 0);
  const local = useMemo(() => fieldClock(tz), [tz]);
  const anchor = restoreAnchor(clockStart(now,index?.origin),link.anchor,series?.times[0]??NaN,link.revision,index?.run);
  const span = !terrainTime && now && link.at ? link.span : "day";
  const target = terrainTime || link.at || anchor;
  const at = !now ? 0 : Math.max(series?.times[0]??anchor,target);
  const selected = index && series && at ?
    fieldPeriod(span,at,anchor,tz,{origin:index.origin,hours:series.hours}) : null;
  const total = reportTotals(series,selected);
  useReportSelection((terrainTime || elevation != null) && index && at && selected
    ? reportUrl(id, false, at, span, level, anchor, index.run) : null);
  const amount = (v:number) => snowQty(v,unit);
  const snowUnit = metric(unit);
  const ground = depth?.depth_in?.[level];
  const lowConfidence = series?.flag === 255;

  if (live === null && !initial) {
    return (
      <main className="sp mp ne-report">
        <TopBar mountainId={id} />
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
      <TopBar mountainId={id} place={mountain?.name} cams={cams}
        mapLink={at?fieldUrl(id,false,"map",at,span,level,anchor,index?.run):undefined} />

      <header className="sp-card ne-hero ne-snow">
        <div className="ne-landscape forecast-art" data-ski={mountain?.kind === "ski" ? "" : undefined} style={mountainStyle(mountain?.page ? mountain.id : undefined, total?.[level])}>
          <h1>{mountain?.name ?? "Loading the mountain…"}</h1>
          <span className="ne-meta">{mountain && [mountain.id === "mcintyre-ski-area-nh" ? "Manchester, NH" : mountain.region, kindWord(mountain.kind)].join(" · ")}</span>
          <div className="ne-kicker">{ELEV_WORD[level]} · {span==="day" ? "Daily snow" : modes[span]+" · new snow"}</div>
          {selected && total ? (
            <>
              <strong className="ne-number">
                {amount(total[level])}
                <small>{snowUnit}</small>
              </strong>
              <span className="ne-meta">
                {local.window(selected)} {local.zone(selected.end)}{selected.partial && " · Partial"}
              </span>
            </>
          ) : (
            <p role="status">
              {run.state === "loading"
                ? "Loading forecast…"
                : run.state === "error"
                  ? run.message
                  : series ? "Outside forecast window" : "Forecast unavailable"}
            </p>
          )}
        </div>
        {mountain && (
          <div className="ne-trio" role="group" aria-label="Choose elevation">
            {[mountain.summit_m, mountain.mid_m, mountain.base_m].map((m, i) => (
              <button type="button" key={i} aria-pressed={level === i} onClick={() => setLevel(i as Level)}>
                <span>{ELEV_WORD[i]}</span>
                <b>{total ? amount(total[i]) + " "+snowUnit : "—"}</b>
                <small>{elevationText(series?.z[i]??m,unit)}</small>
              </button>
            ))}
          </div>
        )}
        <div className="ne-line" aria-label="Estimated snow on the ground">
          <span>
            {ELEV_WORD[level]} depth · estimated{depth && " · " + dateLabel(depth.date)}
          </span>
          <b>{ground == null ? "—" : amount(ground) + " "+snowUnit}</b>
        </div>
        {mountain && <ExplorerLink id={id} surf={false} at={at} level={level} span={span} anchor={anchor} revision={index?.run}/>}
        {!!index && link.revision && index.run!==link.revision && <p className="mp-src">Forecast updated since this link was opened.</p>}
        {resort?.map && (
          <a className="ne-line resort-map-link" href={resort.map} target="_blank" rel="noopener noreferrer">
            Resort trail map <span aria-hidden="true">↗</span>
          </a>
        )}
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
        <div className="ne-kicker">Daily snow · {ELEV_WORD[level]} · {snowUnit}</div>
        {rows.length && run.state !== "loading" ? (
          <SnowDays onForecastTime={setTerrainTime} rows={rows} level={level} tz={tz} at={at} />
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
            These estimates convert NOAA liquid precipitation percentiles into snow using the forecast snow fraction.
            Each row shows the middle estimate and the low and high cases for its exact window. They are not calibrated snowfall odds.
          </p>
        </details>
      )}
      <details className="sp-card mp-credits">
        <summary>Sources, forecast times &amp; metric values</summary>
        <p>Illustrated relief from <a href="/about#sources">Mapzen Terrain Tiles</a>. Vertical scale is exaggerated. Brightness reflects forecast snowfall.</p>
        {resort?.geometry && (
          <p>Blue and white lines show runs. Orange marks lifts. Geometry from{" "}
            <a href="https://openskimap.org/">OpenSkiMap</a> and © OpenStreetMap contributors.
            {resort.matches && " Selected names matched to the resort’s published map or trail information."}
            {" "}Use the resort’s current map for navigation and open trails.
          </p>
        )}
        {mountain &&
          [mountain.summit_m, mountain.mid_m, mountain.base_m].map((m, i) => (
            <p key={i}>
              {ELEV_WORD[i]} · {metres(m)} m{total && " · new snow " + cm(total[i])}
              {depth?.depth_in?.[i] != null && " · estimated depth " + cm(depth.depth_in[i]!)}
            </p>
          ))}
        {index && (
          <p>
            {index.source} · Cycle {stampLabel(Date.parse(index.inputs.nbm.cycle), tz)} · Built{" "}
            {stampLabel(Date.parse(index.built_at), tz)}.{" "}
            {snowSamplingNote(index.method.id, series?.flag)}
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
  const unit = useUnit();
  const amount = (v:number) => snowQty(v,unit);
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
                    r.newIn.map((v, e) => <td key={e}>{v === null ? "–" : amount(v)}</td>)
                  ) : (
                    <td colSpan={3} className="mp-td-na">
                      {NO_OBSERVED_SNOWFALL}
                    </td>
                  )}
                  <td>
                    {hasValue(r.depthIn)
                      ? `depth ${r.depthIn.map((v) => (v === null ? "–" : amount(v))).join(" / ")}`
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
                    <td key={e}>{amount(v)}</td>
                  ))}
                  <td>total {amount(r.cumIn[0])}</td>
                  <td>{unit === "m" && r.snowLevelM ? Math.round(r.snowLevelM.min)+"–"+Math.round(r.snowLevelM.max)+" m" : snowLevelWord(r.snowLevelM) ?? <span className="sp-dim">none</span>}</td>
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
        Snowfall in {metric(unit)}. Total counts from the run start. The snow level shows the estimated rain and snow transition at times with precipitation.
      </p>
    </details>
  );
}

/** The two C6 windows: p10 to p90 range with the p50 tick, per elevation, titled by the span in local time. */
export function Windows({ series, tz }: { series: SnowPointSeries; tz: string }) {
  const unit = useUnit();
  const amount = (v:number) => snowQty(v,unit);
  const max = Math.max(1, ...WINDOWS.flatMap((w) => series.pctIn[w].map((_, e) => snowRange(series, w, e)?.[2] ?? 0)));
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
            {series.pctIn[w].map(([p10, p50, p90], e) => !snowRange(series, w, e) ? (
              <div key={e} className="mp-range-row">
                <span>{ELEV_WORD[e]}</span><span /><span>Range unavailable</span>
              </div>
            ) : (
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
                  aria-label={`${ELEV_WORD[e]}: middle ${amount(p50)} ${metric(unit)}, range ${amount(p10)} to ${amount(p90)}`}
                >
                  {amount(p50)} {metric(unit)}{" "}
                  {amount(p10) !== amount(p90) && (
                    <small>
                      ({amount(p10)}–{amount(p90)})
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
