"use client";
/** The selected forecast hour drives both the hero and the interactive week. */
import { surfStyle } from "@/lib/forecastArt";
import "../forecast-art.css";
import "../report.css";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import SpotPanel, { EcmwfCredit } from "@/components/spots/SpotPanel";
import TopBar from "@/components/spots/TopBar";
import { TIER, TIER_WORD, tierFor, type Tier } from "@/lib/colors";
import { faceRangeLabel, faceLabel, heightLabel, heightNumber } from "@/lib/display";
import { compass, hourWord, M_TO_FT } from "@/lib/fmt";
import { bestWindow, byDay, forecastFor, usesEcmwf, type ForecastPoint } from "@/lib/forecast";
import { assessWind, type Spot } from "@/lib/quality";
import { spotById } from "@/lib/spots";
import { sunTimes } from "@/lib/sun";
import { useUnit, type Unit } from "@/lib/units";
import { useForecastData } from "@/lib/useForecastData";
import { useWebcams } from "@/lib/useWebcams";
import { groupCams } from "@/lib/webcams";
import "./spot-page.css";

const NY = "America/New_York";

const fmtWhen = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", timeZone: NY });
const fmtDayName = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: NY });
const fmtDayNum = new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: NY });
const fmtLong = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
  timeZone: NY,
});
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
  const data = useForecastData();
  const unit = useUnit();
  const [picked, setPicked] = useState<number | null>(() => {
    const t = typeof window !== "undefined" && Number(new URLSearchParams(window.location.search).get("at"));
    return t && Number.isFinite(t) && t > 0 ? t : null;
  });
  const [now, setNow] = useState(0); // 0 on the server: nothing is "now" until the page is on a clock
  // `data` is a new object on every poll (checkedAt), so this recomputes each minute: a buoy going quiet can never stay applied here
  const points = useMemo(() => (spot ? forecastFor(spot, data) : []), [spot, data]);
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
  const target = picked ?? now;
  const sel = points.reduce(
    (best, p, i) =>
      Math.abs(Date.parse(p.valid_time) - target) < Math.abs(Date.parse(points[best].valid_time) - target)
        ? i
        : best,
    0,
  );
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

  const cutoff = Math.floor(now / 3600000) * 3600000;
  const best = bestWindow(
    points.filter((p) => Date.parse(p.valid_time) >= cutoff),
    spot.location,
  );
  const days = byDay(points, spot.location, cutoff).filter(
    (d) => d.points.includes(points[sel]) || d.points.some((p) => Date.parse(p.valid_time) >= cutoff),
  );
  const cur: ForecastPoint | undefined = points[sel];
  const range = faceRangeLabel(cur?.result.faceRange, unit);
  const openDay = cur ? days.find((d) => d.points.includes(cur)) : undefined;
  const station = data.tides[spot.tide.station_id] ?? null;
  const hilo: TideEv[] = (station?.hilo ?? []).map((e) => ({
    t: Date.parse(e.t),
    ft: e.v * M_TO_FT,
    type: e.type,
  }));
  // one height scale for every card and the open day, so a 2 ft day and a 6 ft day look different
  const yMax = Math.max(2, ...points.map((p) => p.result.face_ft)) * 1.12;
  const loading = data.loading && !points.length;

  return (
    <main className="sp ne-report">
      <TopBar spotId={spot.id} place={spot.name} cams={camCount} />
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
        {cur && <NowReadout spot={spot} p={cur} unit={unit} />}
      </header>
      {days.length > 0 && (
        <section className="sp-card" aria-label={`The week at ${spot.name}`}>
          <div className="ne-kicker">Best surf by day · {unit}</div>
          {best && best.result.available !== false && (
            <button className="ne-best" onClick={() => choose(points.indexOf(best))}>
              <span>Best of the week</span>
              <b>
                {fmtWhen.format(new Date(best.valid_time))} · {faceLabel(best.result.face_ft, unit)} ↗
              </b>
            </button>
          )}
          <div className="ne-days" role="group" aria-label="Best surf by day">
            {days.map((d) => {
              const b = d.best,
                t = Date.parse(b.valid_time),
                tier = tierFor(b.result.score),
                ok = b.result.available !== false;
              return (
                <button
                  key={d.day}
                  aria-pressed={d === openDay}
                  onClick={() => choose(points.indexOf(b))}
                  aria-label={
                    fmtLong.format(t) +
                    (ok
                      ? " " + faceLabel(b.result.face_ft, unit) + " at " + hourWord(t) + ", " + TIER_WORD[tier]
                      : " unavailable")
                  }
                >
                  <span>{fmtDayName.format(t)}</span>
                  <small>{fmtDayNum.format(t)}</small>
                  <i>
                    <em
                      style={{
                        height: (ok ? (b.result.face_ft / yMax) * 100 : 0) + "%",
                        color: tierText(tier),
                      }}
                    />
                  </i>
                  <b>{!ok ? "—" : b.result.face_ft < 0.5 ? "Flat" : heightNumber(b.result.face_ft, unit)}</b>
                </button>
              );
            })}
          </div>
          {openDay && cur && (
            <HourStrip
              spot={spot}
              day={openDay}
              cur={cur}
              unit={unit}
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

function NowReadout({ spot, p, unit }: { spot: Spot; p: ForecastPoint; unit: Unit }) {
  const d = p.result.dominant,
    w = p.cond.wind,
    tide = p.cond.tide;
  return (
    <div className="ne-trio">
      <div>
        <span>Swell</span>
        <b>{d ? heightLabel(d.hs * M_TO_FT, unit) : "—"}</b>
        <small>{d && Math.round(d.tp) + "s · " + compass(d.dp)}</small>
      </div>
      <div>
        <span>Wind</span>
        <b>{w ? Math.round(w.speed_kts) + " kt" : "—"}</b>
        <small>{w && compass(w.dir_from_deg) + " " + assessWind(spot, w).label}</small>
      </div>
      <div>
        <span>Tide</span>
        <b>{tide ? heightLabel(tide.height_m * M_TO_FT, unit) : "—"}</b>
        <small>{tide?.phase}</small>
      </div>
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
  hilo,
  choose,
}: {
  spot: Spot;
  day: ReturnType<typeof byDay>[number];
  cur: ForecastPoint;
  unit: Unit;
  yMax: number;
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
      <div className="ne-line" aria-live="polite">
        <b>{fmtWhen.format(t)}</b>
        {cur.result.available === false ? (
          "Unavailable"
        ) : (
          <span>
            {faceLabel(cur.result.face_ft, unit)} · <b style={{ color: tierText(grade) }}>{TIER_WORD[grade]}</b>
          </span>
        )}
      </div>
      {end > 0 && (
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
