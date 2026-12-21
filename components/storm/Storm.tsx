"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStars } from "@/lib/stars";
import { useUnit } from "@/lib/units";
import { usePlaces, useSnowPoints } from "../feed/useLocalData";
import { coast, type Place } from "../feed/model";
import { forecastFor, type ForecastPoint } from "@/lib/forecast";
import type { LoadedData } from "@/lib/useForecastData";
import { faceRangeLabel, tempLabel, forecastTime } from "@/lib/display";
import { taperKey } from "@/lib/conditions";
import { compass } from "@/lib/fmt";
import { tempAt, windAt } from "@/lib/useWeather";
import { HOUR_MS } from "@/lib/faces";
import Icon from "../feed/Icon";
import LogoMark from "../brand/LogoMark";
import { advance, height, snowTotal, STEPS, stormTimes, stepMs } from "./model";
import { MapGrip, usePanelDrag } from "./MapGrip";
import { useInstalledFrame } from "@/lib/useInstalledFrame";
import StormMap from "./StormMap";
import { useFrames } from "./useFrames";
import { MountainControls, type Level } from "./MountainControls";
import "./storm.css";
import "./mountain.css";

const stamp = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  hour: "numeric",
  timeZone: "America/New_York",
});
const label = (t: number) => stamp.format(t).replace(",", "");
const date = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  timeZone: "America/New_York",
});
type Series = Map<number, ForecastPoint>;
function waveSeries(p: Place, data: LoadedData) {
  const series: Series = new Map();
  if (p.spot)
    for (const q of forecastFor(p.spot, data))
      if (q.result.available !== false) series.set(Date.parse(q.valid_time), q);
  return series;
}
// Stagger regional scoring so a user can pan before every break is ready.
function useWaves(place: Place, input: LoadedData) {
  // The minute poll changes checkedAt even when the immutable forecasts have
  // not changed. Rescore only if an input or a buoy correction actually changes.
  const correction = taperKey(input.cal, input.checkedAt);
  const data = useMemo(
    () => input,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      input.ww3,
      input.hrrr,
      input.ecmwf,
      input.tides,
      input.cal,
      input.bathy,
      correction,
    ],
  );

  const selected = useMemo(() => waveSeries(place, data), [place, data]);
  const [all, publish] = useState<{
    data: LoadedData;
    map: Map<string, Series>;
  } | null>(null);
  useEffect(() => {
    if (!data.ww3) return;
    const map = new Map<string, Series>();
    let i = 0;
    const add = () => {
      const p = coast[i++];
      map.set(p.id, waveSeries(p, data));
      if (i < coast.length) timer = requestAnimationFrame(add);
      else publish({ data, map });
    };
    let timer = requestAnimationFrame(add);
    return () => cancelAnimationFrame(timer);
  }, [data]);
  return (p: Place, t: number) =>
    (p === place
      ? selected
      : all?.data === data
        ? all.map.get(p.id)
        : null
    )?.get(t);
}
export default function Storm({
  data,
  initial,
  at,
}: {
  data: LoadedData;
  initial: string | null;
  at: number;
}) {
  const { places, mountains } = usePlaces(),
    stars = useStars(),
    unit = useUnit();
  const { snow, failed, expired } = useSnowPoints(true);
  const [id, setId] = useState(initial || stars[0] || "rye-rocks-nh");
  const place = places.find((p) => p.id === id) ?? coast[0];
  const wave = useWaves(place, data);
  const [start, setStart] = useState(
    () => Math.floor(Date.now() / HOUR_MS) * HOUR_MS,
  );
  const times = useMemo(() => stormTimes(start), [start]);
  // A zero-length accumulation has no planning value on the first snow view.
  const [index, jump] = useState(() =>
    at > start && at <= start + STEPS * stepMs
      ? Math.round((at - start) / stepMs)
      : coast.some((p) => p.id === id)
        ? 0
        : 8,
  );
  const [playing, play] = useState(false);
  const [layer, show] = useState<"Wind" | "Temperature" | "Snow">(() =>
    coast.some((p) => p.id === id) ? "Wind" : "Snow",
  );
  const [mapped, ready] = useState<number | null>(null);
  const [settings, adjust] = useState({
    pins: true,
    flow: true,
    borders: true,
    contours: true,
  });
  const [speed, rate] = useState(1);
  const [repeat, loop] = useState(false);
  const [expanded, expand] = useState(false);
  const root = useRef<HTMLElement>(null);
  useInstalledFrame(root);
  const togglePanel = () => expand((v) => !v);
  const drag = usePanelDrag(expanded, togglePanel);
  const [dialog, setDialog] = useState<
    "locations" | "sources" | "overlays" | null
  >(null);
  const modal = useRef<HTMLDialogElement>(null);
  const [query, search] = useState("");
  const time = times[index];
  const [elevation, changeLevel] = useState<Level>(0);
  const level = place.spot ? 0 : elevation;
  const pins = useMemo(
    () =>
      places.map((p) => {
        const m = p.mountain;
        if (!m) return p;
        const [lon, lat] = [m.summit, m.mid, m.base][level];
        return { ...p, lon, lat };
      }),
    [places, level],
  );
  const pin = pins.find((p) => p.id === place.id) ?? place;

  const {
    frame,
    planes,
    loading,
    failed: weatherFailed,
    retry,
    generated,
  } = useFrames(time, times[STEPS]);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const update = () => {
      setVisible(!document.hidden);
      if (document.hidden) {
        play(false);
        return;
      }
      const next = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
      if (next !== start) {
        play(false);
        jump((i) =>
          Math.max(0, Math.min(STEPS, i - Math.round((next - start) / stepMs))),
        );
        setStart(next);
      }
    };
    const timer = setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [start]);
  const waiting =
    layer === "Snow"
      ? (!failed && !snow) || (!!snow && mapped !== time)
      : loading;
  useEffect(() => {
    if (!playing || !visible || waiting) return;
    const timer = setTimeout(() => {
      const step = advance(index, repeat);
      if (step === null) play(false);
      else jump(step);
    }, 900 / speed);
    return () => clearTimeout(timer);
  }, [index, playing, visible, waiting, speed, repeat]);
  useEffect(() => {
    if (dialog) modal.current?.showModal();
    else modal.current?.close();
  }, [dialog]);
  function open(section: "locations" | "sources" | "overlays") {
    play(false);
    search("");
    setDialog(section);
  }
  function choose(p: Place) {
    setId(p.id);
    setDialog(null);
  }
  function seek(i: number) {
    play(false);
    jump(i);
  }
  function back() {
    window.history.replaceState(
      null,
      "",
      "/?" +
        new URLSearchParams({
          place: place.id,
          mode: place.spot ? "surf" : "snow",
          at: String(time),
        }),
    );
    window.scrollTo(0, 0);
  }
  const value = (p: Place, t: number) =>
    p.spot
      ? (wave(p, t)?.result.face_ft ?? null)
      : snowTotal(snow, p.id, start, t, level);
  const read = (p: Place) => height(value(p, time), !!p.spot, unit);
  const series = times.map((t) => value(place, t));
  const max = Math.max(0.1, ...series.map((n) => n ?? 0));
  const current = wave(place, time),
    swell = current?.result.dominant;
  const temp = planes ? tempAt(planes, place.lon, place.lat) : null;
  const breeze = planes ? windAt(planes, place.lon, place.lat) : null;
  const dir = breeze
    ? compass((Math.atan2(-breeze[0], -breeze[1]) * 180) / Math.PI)
    : "";
  const kt = breeze ? Math.round(Math.hypot(...breeze) * 1.94384) : null;
  const wind = current?.cond.wind;
  const windLabel = wind
    ? Math.round(wind.speed_kts) + " kt " + compass(wind.dir_from_deg)
    : "—";
  const selected = !!place.spot;
  const extra = selected
    ? faceRangeLabel(current?.result.faceRange, unit)
    : null;
  const source = snow?.points[place.id]?.flag;
  const stats = selected
    ? [
        ["Surf face", read(place)],
        [
          "Swell",
          swell ? Math.round(swell.tp) + "s " + compass(swell.dp) : "—",
        ],
        ["Local wind", windLabel],
      ]
    : [];
  const oldWeather = generated && start - generated > 12 * HOUR_MS;
  function status() {
    if (selected) {
      if (data.loading) return "Updating surf";
      if (!current) return "Surf unavailable";
      if (data.stale) return "Older surf forecast";
    } else {
      if (expired) return "Snow update delayed";
      if (!snow && !failed) return "Loading snow";
      if (!source || series[index] == null) return "Snow unavailable";
      if (failed) return "Snow refresh delayed";
      if (source === 255) return "Lower confidence · outside NBM";
    }
    if (weatherFailed) return "Weather update failed";
    if (oldWeather) return "Older weather forecast";
    return null;
  }
  const warning = status();
  if (id !== place.id)
    return (
      <main ref={root} className="storm">
        <section className="storm-unavailable" role="status">
          <LogoMark size={40} />
          <h1>
            {mountains === null ? "Loading locations…" : "Location unavailable"}
          </h1>
          <button
            type="button"
            onClick={() => window.history.replaceState(null, "", "/")}
          >
            Back to feed
          </button>
        </section>
      </main>
    );
  const weather = (
    <div className="storm-atmos">
      <Icon name="thermo" />
      {temp == null ? "—" : tempLabel(temp, unit)}
      <Icon name="wind" />
      {kt == null ? "—" : kt ? kt + " kt " + dir : "Calm"}
      <span>{frame ? "Grid · " + label(frame.t) : "Regional grid"}</span>
    </div>
  );
  const compare = selected
    ? Array.from(
        new Set([
          ...stars,
          "cannon-mountain-nh",
          "jay-peak-resort-vt",
          "sugarloaf-me",
          "rye-rocks-nh",
          "the-wall-nh",
          "misquamicut-ri",
        ]),
      )
        .flatMap(
          (key) => places.find((p) => p.id === key && p.id !== place.id) ?? [],
        )
        .slice(0, 5)
    : [];
  const results =
    dialog === "locations"
      ? places
          .filter((p) =>
            (p.name + " " + p.region)
              .toLowerCase()
              .includes(query.trim().toLowerCase()),
          )
          .sort(
            (a, b) =>
              Number(stars.includes(b.id)) - Number(stars.includes(a.id)) ||
              a.name.localeCompare(b.name),
          )
      : [];
  return (
    <main
      ref={root}
      className={"storm" + (expanded ? " is-wide" : "")}
      data-mode={layer}
    >
      <header>
        <button className="storm-back" aria-label="Back to feed" onClick={back}>
          <Icon name="next" />
          Feed
        </button>
        <h1>
          <LogoMark size={24} />
          Storm Mode
        </h1>
        <button
          aria-label="Forecast sources and timing"
          onClick={() => open("sources")}
        >
          <Icon name="info" />
        </button>
      </header>
      <section className="storm-body">
        <StormMap
          playing={playing && visible}
          layer={layer}
          show={(l) => {
            if (l !== layer) {
              ready(null);
              show(l);
            }
          }}
          settings={settings}
          expand={() => open("overlays")}
          hidden={expanded}
          togglePanel={togglePanel}
          snow={{
            start,
            time,
            run: snow?.run,
            failed,
            contours: settings.contours,
            onReady: ready,
            playing: playing && visible,
          }}
          places={pins}
          stars={stars}
          place={pin}
          choose={choose}
          read={read}
          unit={unit}
          planes={planes}
          loading={loading}
          retry={retry}
          stamp={frame ? label(frame.t) + " ET" : ""}
        />
        <div className="storm-panel">
          <MapGrip expanded={expanded} toggle={togglePanel} />
          <div className="storm-fold" inert={expanded}>
            <div className="storm-summary">
              <button
                className="storm-place"
                {...drag}
                onClick={() => open("locations")}
              >
                <span>
                  <small>
                    {selected ? "Surf break" : "Mountain"} · {place.region}
                  </small>
                  <strong>
                    {mountains === null && id !== place.id
                      ? "Locating…"
                      : place.name}
                  </strong>
                </span>
                <Icon name="find" />
              </button>
              {selected ? (
                <>
                  {weather}
                  <div className="storm-metrics">
                    {stats.map(([name, n]) => (
                      <div key={name}>
                        <small>{name}</small>
                        <b>{n}</b>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <MountainControls
                  {...{
                    place,
                    places,
                    stars,
                    snow,
                    times,
                    index,
                    level,
                    unit,
                    choose,
                    changeLevel,
                    seek,
                    label,
                    series,
                    weather,
                  }}
                />
              )}
              <div className="storm-note">
                {warning
                  ? selected
                    ? ""
                    : "Since " + label(start) + " · "
                  : selected
                    ? (extra ?? "Estimated breaking height")
                    : "New snow since " + label(start) + " ET"}
                {warning}
                <a
                  href={
                    (selected ? "/spots/" : "/mountains/") +
                    place.id +
                    "?at=" +
                    time
                  }
                >
                  Full report <Icon name="next" />
                </a>
              </div>
            </div>
            {selected && (
              <section className="storm-compare">
                <small>Around New England</small>
                {compare.map((p) => {
                  const values = times.map((t) => value(p, t));
                  const peak = Math.max(0.1, ...values.map((v) => v ?? 0));
                  return (
                    <button key={p.id} onClick={() => choose(p)}>
                      <Icon name={p.spot ? "Surf" : "peak"} />
                      <span>
                        {p.name.replace(
                          / (Mountain Resort|Resort|Mountain)$/,
                          "",
                        )}
                      </span>
                      <svg viewBox="0 0 74 27" aria-hidden="true">
                        {values.map((n, i) =>
                          n === null ? null : (
                            <rect
                              key={i}
                              x={i * 3}
                              y={25 - (22 * n) / peak}
                              width="2"
                              height={1 + (22 * n) / peak}
                              fill={i === index ? "#ff925d" : "#689cb8"}
                            />
                          ),
                        )}
                        <path
                          d={"M" + (index * 3 + 1) + " 0v27"}
                          stroke="var(--orange)"
                        />
                      </svg>
                      <b>{read(p)}</b>
                    </button>
                  );
                })}
              </section>
            )}
          </div>
          <div className="storm-player">
            <div className="storm-time" {...drag}>
              <b>{date.format(time)} ET</b>
              <span>
                {index ? "+" + index * 3 + "h" : "Start"} ·{" "}
                {selected ? "Surf" : ["Summit", "Mid", "Base"][level]}
              </span>
            </div>
            <div className="storm-controls">
              <div className="storm-toolbar">
                <button
                  aria-label="Playback speed"
                  title="Change speed"
                  onClick={() => rate(speed === 1 ? 2 : speed === 2 ? 0.5 : 1)}
                >
                  {speed}×
                </button>
                <button
                  aria-label="Previous 3 hours"
                  disabled={!index}
                  onClick={() => seek(index - 1)}
                >
                  <Icon name="next" />
                </button>
                <button
                  className="storm-play"
                  aria-label={playing ? "Pause forecast" : "Play forecast"}
                  onClick={() => {
                    if (!playing && index === STEPS) jump(0);
                    play(!playing);
                  }}
                >
                  <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    fill="currentColor"
                  >
                    <path
                      d={
                        playing
                          ? "M5 4h5v16H5zM14 4h5v16h-5z"
                          : "M6 3l15 9-15 9z"
                      }
                    />
                  </svg>
                </button>
                <button
                  aria-label="Next 3 hours"
                  disabled={index === STEPS}
                  onClick={() => seek(index + 1)}
                >
                  <Icon name="next" />
                </button>
                <button
                  aria-label="Loop playback"
                  aria-pressed={repeat}
                  onClick={() => loop(!repeat)}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="m15 2 4 4-4 4M19 6H7a4 4 0 0 0-4 4v2m6 10-4-4 4-4m-4 4h12a4 4 0 0 0 4-4v-2" />
                  </svg>
                </button>
              </div>
              <div className="storm-track">
                <div aria-hidden="true">
                  {series.map((v, i) => (
                    <i
                      className={
                        index === i ? "active" : i < index ? "played" : ""
                      }
                      key={i}
                      style={{
                        height:
                          v == null ? 0 : Math.max(3, (100 * v) / max) + "%",
                      }}
                    />
                  ))}
                </div>
                <input
                  aria-label={
                    selected
                      ? "Surf forecast time"
                      : "Accumulated snow forecast time"
                  }
                  aria-valuetext={
                    date.format(time) + " Eastern, " + read(place)
                  }
                  type="range"
                  min={0}
                  max={STEPS}
                  value={index}
                  onPointerDown={() => play(false)}
                  onChange={(e) => seek(Number(e.target.value))}
                />
                <section>
                  {[0, 8, 16, 24].map((i) => (
                    <button
                      key={i}
                      onClick={() => seek(i)}
                      aria-pressed={i === index}
                    >
                      {i ? "+" + i * 3 + "h" : "Start"}
                    </button>
                  ))}
                </section>
              </div>
            </div>
          </div>
        </div>
      </section>
      <dialog
        ref={modal}
        onClose={() => setDialog(null)}
        aria-label={
          dialog === "overlays"
            ? "Map overlays"
            : dialog === "sources"
              ? "Forecast sources"
              : "Choose location"
        }
      >
        <div className="storm-heading">
          <strong>
            {dialog === "overlays"
              ? "Map overlays"
              : dialog === "sources"
                ? "Forecast details"
                : "Find a location"}
          </strong>
          <button aria-label="Close" onClick={() => setDialog(null)}>
            <Icon name="close" />
          </button>
        </div>
        {dialog === "overlays" ? (
          <section className="storm-options">
            {(
              [
                "pins",
                "borders",
                layer === "Snow" ? "contours" : "flow",
              ] as const
            ).map((k) => (
              <button
                key={k}
                role="switch"
                aria-checked={settings[k]}
                onClick={() => adjust((old) => ({ ...old, [k]: !old[k] }))}
              >
                {
                  {
                    pins: "Nearby locations",
                    borders: "State and national borders",
                    contours: "Elevation contours",
                    flow: "Wind arrows",
                  }[k]
                }
                <i />
              </button>
            ))}
          </section>
        ) : dialog === "locations" ? (
          <>
            <input
              type="search"
              placeholder="Search mountains and breaks"
              aria-label="Search mountains and breaks"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <div className="storm-results">
              {results.map((p) => (
                <button
                  key={p.id}
                  onClick={() => choose(p)}
                  aria-pressed={p === place}
                >
                  <Icon
                    name={
                      stars.includes(p.id) ? "Saved" : p.spot ? "Surf" : "peak"
                    }
                  />
                  <span>
                    {p.name}
                    <small>{p.region}</small>
                  </span>
                  <b>{read(p)}</b>
                </button>
              ))}
              {!results.length && <p>No matching locations.</p>}
            </div>
          </>
        ) : dialog === "sources" ? (
          <article>
            <p>
              Forecast from {date.format(start)} to {date.format(times[STEPS])}{" "}
              ET. Each step advances three hours. These are forecasts, not radar
              observations or official warnings.
            </p>
            <h2>Explore the map</h2>
            <p>
              Drag to pan. Pinch or double-tap to zoom at a point. On phones,
              pull the lower edge down for more map. Tap the handle or swipe it
              up to bring the forecast back.
            </p>
            <h2>Wind and temperature</h2>
            <p>
              NOAA HRRR and GFS.{" "}
              {generated ? "Updated " + date.format(generated) + " ET." : ""}{" "}
              Arrows point downwind. The white temperature contour marks 32°F
              (0°C). Regional values sample the grid at 10 m for wind and 2 m
              for temperature. They may differ from summit and local beach
              readings.{" "}
              {frame
                ? "Valid " + date.format(frame.t) + " ET."
                : "No matching field."}
            </p>
            <h2>Mountain snow</h2>
            <p>
              New snow from the timeline start to the cursor, estimated between
              model steps. Mountain pins and comparison curves follow the
              selected elevation. The marker on the ridge illustration is
              schematic. First inch jumps to the first three-hour step with at
              least one inch of new snow. Below one inch, Peak total goes to the
              first step at the maximum. Compare shows saved mountains first and
              fills any empty rows with nearby mountains. The Snow layer shows
              terrain-adjusted accumulation since {label(start)} ET. Thin lines
              mark elevation, every 200 m regionally and 100 m when zoomed in.
              Terrain detail follows the elevation model. Forecast resolution is
              coarser than the terrain.{" "}
              {snow
                ? "Forecast starts " + forecastTime(snow.origin) + "."
                : "Snow data unavailable."}{" "}
              Terrain-adjusted NOAA NBM data. NOAA does not endorse these
              estimates.
            </p>
            <h2>Surf</h2>
            <p>
              Estimated breaking faces at the selected hour from the feed. Where
              available, the model range compares projections, not individual
              waves.{" "}
              {data.ww3
                ? "GFS-Wave run " + forecastTime(data.ww3.index.cycle) + "."
                : ""}{" "}
              ECMWF via <a href="https://open-meteo.com/">Open-Meteo</a> ·{" "}
              <a href="https://creativecommons.org/licenses/by/4.0/">
                CC BY 4.0
              </a>
              .
            </p>
            <p>
              © OpenStreetMap contributors · OpenSkiMap ·{" "}
              <a href="https://registry.opendata.aws/terrain-tiles/">
                Mapzen Terrain Tiles on AWS
              </a>{" "}
              · <a href="/about#sources">All sources</a>
            </p>
          </article>
        ) : null}
      </dialog>
    </main>
  );
}
