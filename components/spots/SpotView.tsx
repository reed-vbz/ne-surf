"use client";
/** The selected forecast hour drives both the hero and the interactive week. */
import { surfStyle } from "@/lib/forecastArt";
import "../forecast-art.css";
import "../report.css";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import SpotPanel, { EcmwfCredit } from "@/components/spots/SpotPanel";
import ExplorerLink from "../field/ExplorerLink";
import { fieldUrl, readFieldLink, reportUrl, restoreAnchor } from "@/lib/fieldClock";
import { useReportSelection } from "../field/useReportSelection";
import TopBar from "@/components/spots/TopBar";
import SurfOutlook from "../surf/SurfOutlook";
import SwellExplorer, { useSwellPanel } from "../surf/SwellExplorer";
import { TIER, TIER_WORD, tierFor, type Tier } from "@/lib/colors";
import { faceRangeLabel, faceLabel, heightLabel, heightNumber } from "@/lib/display";
import { compass, hourWord, M_TO_FT } from "@/lib/fmt";
import { byDay, dayKeyOf, forecastFor, usesEcmwf, type ForecastPoint } from "@/lib/forecast";
import { assessWind, type Spot } from "@/lib/quality";
import { spotById } from "@/lib/spots";
import { sunTimes } from "@/lib/sun";
import { useUnit, type Unit } from "@/lib/units";
import { surfInputsPending } from "@/lib/surfValidity";
import { useForecastData } from "@/lib/useForecastData";
import { useWebcams } from "@/lib/useWebcams";
import { groupCams } from "@/lib/webcams";
import "./spot-page.css";

const NY = "America/New_York";

const fmtWhen = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", timeZone: NY });
const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", minute: "2-digit" });
const clock = (t: number) =>
  clockFmt.format(new Date(t)).replace(/\s*([AP])M$/i, (_, p: string) => p.toLowerCase());
/** The tier colour as text: Poor's slate is too dark to read, so it prints in the chip's pale grey. */
const tierText = (t: Tier) => (t === "poor" ? "#aab6be" : TIER[t]);
interface TideEv {
  t: number;
  ft: number;
  type: "H" | "L";
}

export default function SpotView({ id }: { id: string }) {
  const spot = spotById(id);
  const swell = useSwellPanel(id, true);
  const data = useForecastData(true, spot?.tide.station_id);
  const unit = useUnit();
  const [link] = useState(() => readFieldLink(new URLSearchParams(typeof window === "undefined" ? "" : window.location.search)));
  const [picked, setPicked] = useState<number | null>(null);
  const [now, setNow] = useState(0); // 0 on the server: nothing is "now" until the page is on a clock
  // `data` is a new object on every poll (checkedAt), so this recomputes each minute: a buoy going quiet can never stay applied here
  const pending = !!spot && surfInputsPending(data, spot.tide.station_id);
  const points = useMemo(() => (spot && !pending ? forecastFor(spot, data) : []), [spot, data, pending]);
  // live webcams at this break (the map's own 1.2 km attach rule), for the camera mark in the top row
  const cams = useWebcams();
  const camCount = useMemo(
    () =>
      spot
        ? (groupCams(cams, [
            { id: spot.id, name: spot.name, lat: spot.location.lat, lon: spot.location.lon },
          ]).find((g) => g.spotId === spot.id)?.cams.length ?? 0)
        : 0,
    [cams, spot],
  );
  // Open on the hour nearest now, once the forecast is in (was: the run's first hour, 2 PM on a 9 PM visit). A pick the
  // reader has made is kept across the minute re-poll.
  const choose = (i: number) => {
    if (points[i]) setPicked(Date.parse(points[i].valid_time));
  };
  const target = picked ?? link.at ?? Math.floor(now / 3600000) * 3600000;
  const sel = points.reduce(
    (best, p, i) =>
      Math.abs(Date.parse(p.valid_time) - target) < Math.abs(Date.parse(points[best].valid_time) - target)
        ? i
        : best,
    0,
  );
  const cutoff = Math.floor(now / 3600000) * 3600000;
  const cur: ForecastPoint | undefined = points[sel];
  const selectedDay = cur && dayKeyOf(cur.valid_time);
  const anchor = restoreAnchor(cutoff, link.anchor, Date.parse(points[0]?.valid_time ?? ""), link.revision, data.revision);
  useReportSelection(picked && cur && now && spot
    ? reportUrl(id, true, Date.parse(cur.valid_time), "day", 0, anchor, data.revision) : null);
  const days = useMemo(() => byDay(points, spot?.location, cutoff).filter(
    d => d.day === selectedDay || d.points.some(p => Date.parse(p.valid_time) >= cutoff),
  ), [points, spot, cutoff, selectedDay]);
  // Advance the default selection until the reader picks a time.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const raf = requestAnimationFrame(tick),
      id = setInterval(tick, 60_000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(id);
    };
  }, []);
  if (!spot) {
    return (
      <main className="sp ne-report">
        <TopBar />
        <div className="sp-card nesurf-glass sp-doc-intro">
          <h1>Unknown break</h1>
          <p>
            There is no spot called &ldquo;{id}&rdquo; in the forecast.{" "}
            <Link href="/?map=1">Back to the map</Link>
          </p>
        </div>
      </main>
    );
  }

  const range = faceRangeLabel(cur?.result.faceRange, unit);
  const openDay = days.find(d => d.day === selectedDay);
  const station = data.tides[spot.tide.station_id] ?? null;
  const hilo: TideEv[] = (station?.hilo ?? []).map((e) => ({
    t: Date.parse(e.t),
    ft: e.v * M_TO_FT,
    type: e.type,
  }));
  // one height scale for every card and the open day, so a 2 ft day and a 6 ft day look different
  const yMax = Math.max(2, ...points.map((p) => p.result.face_ft)) * 1.12;
  const loading = pending && !points.length;

  return (
    <main className="sp ne-report">
      <TopBar spotId={spot.id} place={spot.name} cams={camCount}
        mapLink={cur?fieldUrl(spot.id,true,"map",Date.parse(cur.valid_time),"day",0,anchor,data.revision):undefined} />
      <header className="sp-card ne-hero">
        <div className="ne-landscape forecast-art" style={surfStyle(cur, spot)}>
          <h1>{spot.name}</h1>
          <span className="ne-meta">
            {spot.area ?? spot.state} · {spot.break_type} · {compass(spot.facing_deg)}
          </span>
          {data.error && <p className="sp-alert">{data.error}</p>}
          {cur ? (
            <>
              <div className="ne-kicker">Surf · {fmtWhen.format(new Date(cur.valid_time))} ET</div>
              <strong className="ne-number">
                {cur.result.available === false ? (
                  "—"
                ) : cur.result.face_ft < 0.5 ? (
                  "Flat"
                ) : (
                  <>
                    {heightNumber(cur.result.face_ft, unit)}
                    <small>{unit}</small>
                  </>
                )}
              </strong>
              {range && <div className="surf-model-range">{range}</div>}
              {cur.result.available !== false && (
                <span className="ne-grade" style={{ color: tierText(tierFor(cur.result.score)) }}>
                  {TIER_WORD[tierFor(cur.result.score)]}
                </span>
              )}
            </>
          ) : (
            <p role="status">{loading ? "Loading forecast…" : "No forecast hours available"}</p>
          )}
        </div>
        {cur && picked == null && link.revision && data.revision && link.revision !== data.revision && (
          <p className="sp-alert">Forecast updated since this link was opened.</p>
        )}
        {cur && <NowReadout spot={spot} p={cur} unit={unit} panel={swell} />}
        {cur && <ExplorerLink id={spot.id} surf at={Date.parse(cur.valid_time)} anchor={anchor} revision={data.revision}/>}
      </header>
      {days.length > 0 && cur && (
        <section className="sp-card" aria-label={`The week at ${spot.name}`}>
          <SurfOutlook spot={spot} groups={days} time={Date.parse(cur.valid_time)} from={cutoff} unit={unit}
            onPick={t => { setPicked(t); swell.show(swell.metric ?? "Overview", "day"); }} />
          {openDay && cur && (
            <SwellExplorer spot={spot} points={points} time={Date.parse(cur.valid_time)}
              start={Date.parse(openDay.points[0].valid_time)} end={Date.parse(openDay.points.at(-1)!.valid_time)}
              panel={swell} unit={unit} onPickTime={setPicked} />
          )}
          {openDay && cur && (
            <HourStrip
              spot={spot}
              day={openDay}
              cur={cur}
              unit={unit}
              compact={!!swell.metric}
              yMax={yMax}
              hilo={hilo}
              choose={(p) => choose(points.indexOf(p))}
            />
          )}
        </section>
      )}
      {cur && (
        <details className="sp-card">
          <summary>Why this rating · {cur.result.score}/100</summary>
          <SpotPanel
            spot={spot}
            result={cur.result}
            cond={cur.cond}
            bathy={data.bathy.spots[spot.id] ?? null}
            buoys={spot.buoys.map((b) => [b, data.ndbc?.buoys[b]])}
            onClose={() => {}}
            hideClose
          />
        </details>
      )}
      {usesEcmwf(points) && (
        <p className="sp-credit">
          <EcmwfCredit />
        </p>
      )}
    </main>
  );
}

function NowReadout({ spot, p, unit, panel }: {
  spot: Spot; p: ForecastPoint; unit: Unit; panel: ReturnType<typeof useSwellPanel>;
}) {
  const d = p.result.dominant,
    w = p.cond.wind,
    tide = p.cond.tide;
  return (
    <div className="ne-trio">
      <button type="button" aria-controls={panel.id} onClick={() => panel.show("Swell", "hero")}>
        <span>Swell</span>
        <b>{d ? heightLabel(d.hs * M_TO_FT, unit) : "—"}</b>
        <small>{d && Math.round(d.tp) + "s · " + compass(d.dp)}</small>
      </button>
      <button type="button" aria-controls={panel.id} onClick={() => panel.show("Wind", "hero")}>
        <span>Wind</span>
        <b>{w ? Math.round(w.speed_kts) + " kt" : "—"}</b>
        <small>{w && compass(w.dir_from_deg) + " " + assessWind(spot, w).label}</small>
      </button>
      <button type="button" aria-controls={panel.id} onClick={() => panel.show("Tide", "hero")}>
        <span>Tide</span>
        <b>{tide ? heightLabel(tide.height_m * M_TO_FT, unit) : "—"}</b>
        <small>{tide?.phase}</small>
      </button>
    </div>
  );
}
const dateKey = new Intl.DateTimeFormat("en-CA", {
  timeZone: NY,
  day: "numeric",
  month: "numeric",
  year: "numeric",
});
function HourStrip({
  spot,
  day,
  cur,
  unit,
  yMax,
  compact,
  hilo,
  choose,
}: {
  spot: Spot;
  day: ReturnType<typeof byDay>[number];
  cur: ForecastPoint;
  unit: Unit;
  yMax: number;
  compact: boolean;
  hilo: TideEv[];
  choose: (p: ForecastPoint) => void;
}) {
  const sun = sunTimes(day.day, spot.location.lat, spot.location.lon);
  const t = Date.parse(cur.valid_time),
    events = hilo.filter((e) => dateKey.format(e.t) === dateKey.format(t));
  const index = day.points.indexOf(cur),
    end = day.points.length - 1;
  const path = day.points
    .map(
      (p, i) =>
        (i && day.points[i - 1].result.available !== false ? "L" : "M") +
        (100 * i) / Math.max(1, end) +
        "," +
        (50 - (48 * p.result.face_ft) / yMax),
    )
    .filter((_, i) => day.points[i].result.available !== false)
    .join(" ");
  const grade = tierFor(cur.result.score);
  return (
    <div className="ne-hours">
      {!compact && <div className="ne-line" aria-live="polite">
        <b>{fmtWhen.format(t)}</b>
        {cur.result.available === false ? (
          "Unavailable"
        ) : (
          <span>
            {faceLabel(cur.result.face_ft, unit)} · <b style={{ color: tierText(grade) }}>{TIER_WORD[grade]}</b>
          </span>
        )}
      </div>}
      {!compact && end > 0 && (
        <>
          <div className="ne-curve">
            <svg viewBox="0 0 100 50" preserveAspectRatio="none" aria-hidden="true">
              <path d={path} fill="none" stroke="#97d6f4" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </svg>
            {cur.result.available !== false && (
              <i
                aria-hidden="true"
                style={{ left: (100 * index) / end + "%", top: 100 - (96 * cur.result.face_ft) / yMax + "%" }}
              />
            )}
            <input
              type="range"
              aria-label="Surf forecast hour"
              aria-valuetext={fmtWhen.format(t)}
              value={index}
              min={0}
              max={end}
              onChange={(e) => choose(day.points[Number(e.target.value)])}
            />
          </div>
          <div className="ne-axis">
            {[...new Set([0, Math.floor(end / 2), end])].map((i) => (
              <button key={i} onClick={() => choose(day.points[i])}>
                {hourWord(Date.parse(day.points[i].valid_time))}
              </button>
            ))}
          </div>
        </>
      )}
      <details>
        <summary>Tides &amp; daylight</summary>
        {sun && (
          <div className="ne-line">
            <span>Sunrise {clock(sun.rise)}</span>
            <span>Sunset {clock(sun.set)}</span>
          </div>
        )}
        {events.length ? (
          events.map((e) => (
            <div className="ne-line" key={e.t}>
              <span>
                {e.type === "H" ? "High" : "Low"} · {clock(e.t)}
              </span>
              <b>{heightLabel(e.ft, unit)}</b>
            </div>
          ))
        ) : (
          <p>Tide times unavailable</p>
        )}
      </details>
    </div>
  );
}
