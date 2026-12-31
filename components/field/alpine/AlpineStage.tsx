"use client";

import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import Icon from "../../feed/Icon";
import { Sheet } from "../Controls";
import { mountSurface } from "./surface";
import { type StageProps } from "../Stage";
import { legend, modes, spans } from "../layers";
import { elevationText } from "../series";
import { start } from "./session.mjs";
import { icon } from "./icons.mjs";
import { daylight, localDay, clock } from "./solar.mjs";
import "./alpine.css";

type Props = StageProps & { failed: () => void };
type ResortPlace = {
  key: string;
  kind: "lodge" | "parking";
  name: string;
  anchor: string;
  meters: number;
  cardinal: string;
};
type Survey = {
  source: string;
  photo: string;
  lo: number;
  hi: number;
  ground: number[];
  span: number;
  resolution: number;
  closeSpacing?: number;
};
type Inspection =
  | { kind: "site"; place: ResortPlace }
  | { kind: "point"; at: number[]; span: number; slope: number; aspect: string | null }
  | { kind: "station"; m: number; level: number }
  | { kind: "peak"; name: string; m: number; id: string };
const Ride = lazy(() => import("./ride/Ride").catch(() => ({
  default: function Unavailable({ close }: { close: () => void }) {
    return <button className="a-ride-loading" onClick={close}>Ride needs a connection · Back to terrain</button>;
  },
})));
const surfaces = ["Alpine", "Aerial", "Contour"];
const notes = ["Simulated winter", "Archive imagery", "Terrain contours"];
const views = ["Resort", "Summit", "Range", "Topo"];
const lights = ["First light", "High sun", "Late light"];
const bands = ["Summit", "Mid", "Base"];
const symbols = ["ice", "aerial", "contour"];

function Mark({ name }: { name: string }) {
  // Glyphs are local, fixed monochrome SVG paths, never data from the catalog.
  return <i aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name) }} />;
}

function RunProfile({ ride }: { ride: () => void }) {
  return (
    <>
      <svg className="a-path" data-role="trackOverlay" aria-hidden="true">
        <path />
        <path />
        <path data-role="traveled" />
      </svg>
      <div className="a-pointer" hidden data-role="cursor" />
      <div className="a-run" data-block hidden data-role="runProfile">
        <div className="a-run-title">
          <span>
            <strong data-role="runName" />
            <small data-role="runKind" />
          </span>
          <button type="button" className="a-ride-run" aria-label="Ride this trail" onClick={ride}>
            <Mark name="ride" /><span>Ride</span>
          </button>
          <button type="button" data-role="segment" hidden />
          <button
            type="button"
            data-role="follow"
            aria-pressed="false"
            aria-label="Follow trail marker"
            title="Follow trail marker"
          >
            <Mark name="focus" />
          </button>
          <button type="button" data-role="clearRun" aria-label="Close trail">
            <Icon name="close" />
          </button>
        </div>
        <div className="a-profile">
          <button type="button" data-role="playRun" aria-label="Play trail">
            <Mark name="play" />
          </button>
          <button
            type="button"
            data-role="fly"
            aria-label="Fly trail"
            aria-pressed="false"
            title="Fly down this trail"
          >
            <Mark name="fly" />
            <span>Fly</span>
          </button>
          <div className="a-chart">
            <svg viewBox="0 0 300 44" preserveAspectRatio="none" aria-hidden="true">
              <path data-role="sectionFill" />
              <path data-role="sectionLine" vectorEffect="non-scaling-stroke" />
            </svg>
            <i data-role="needle" />
            <input
              data-role="scrub"
              type="range"
              min={0}
              max={1000}
              defaultValue={0}
              aria-label="Position on trail"
            />
          </div>
          <span>
            <strong data-role="trailLevel" />
            <small data-role="trailAngle" />
          </span>
        </div>
      </div>
    </>
  );
}

// Load the module concurrently with the trail atlas. Mount a scene only when
// the correct reference frame is available, including after a fast switch.
export default function AlpineStage(props: Props & { pending: React.ReactNode }) {
  return props.terrain?.id === props.place.id ? <Landscape {...props} /> : props.pending;
}

function Landscape(props: Props) {
  const { place, paint, span, unit, labels, level, terrain, at } = props;
  const mountain = place.mountain!;
  const root = useRef<HTMLDivElement>(null);
  const engine = useRef<ReturnType<typeof start> | null>(null);
  const [survey, ready] = useState<Survey | null>(null);
  const [inspection, inspect] = useState<Inspection | null>(null);
  const [places, setPlaces] = useState<ResortPlace[]>([]);
  const [directory, listPlaces] = useState(false);
  const [style, setStyle] = useState(0);
  const [pose, setPose] = useState("resort");
  const [orbit, setOrbit] = useState(false);
  const [flying, setFlying] = useState(false);
  const [ride, setRide] = useState<{ borrow: ReturnType<typeof start>["borrow"]; courseKey?: string } | null>(null);
  const [locked, lock] = useState(true);
  const [pan, setPan] = useState(true);
  const [expanded, widen] = useState(false);
  const [mapMode, setMapMode] = useState<"closed" | "inset" | "fill">("closed");
  const overview = mapMode !== "closed";
  const wide = expanded || mapMode === "fill";
  const shortMap = () => root.current && (root.current.clientWidth <= 620 || root.current.clientHeight < 350);
  const overviewHelp = useId();
  const [peaks, setPeaks] = useState(true);
  const [stations, setStations] = useState(true);
  const [light, setLight] = useState(0);
  const [minute, setMinute] = useState<number | null>(null);
  const [playing, play] = useState(false);
  const [explore, show] = useState(false);
  const [dayOpen, setDayOpen] = useState(false);

  const date = useMemo(() => localDay(new Date(at), mountain.tz), [at, mountain.tz]);
  const sunPath = useMemo(() => daylight(mountain, date), [mountain, date]);
  const when = minute == null ? null : Math.min(sunPath.hi, Math.max(sunPath.lo, minute));
  const sun = when == null ? null : sunPath.at(when);
  const selected = !!(paint.trails && paint.selectedTrail);
  const options = useMemo(
    () =>
      [...new Map(terrain?.runs.filter(([name]) => name).map(([name, grade]) => [name, grade]) ?? [])].sort(
        ([a], [b]) => a.localeCompare(b),
      ),
    [terrain],
  );
  const info = {
    ...props,
    paused: explore || props.paused,
    settings: {
      style,
      pan,
      overview,
      locked,
      light,
      sun,
      sunPlaying: playing,
      peaks,
      stations,
      hidePins: inspection?.kind === "point" || inspection?.kind === "site",
    },
  };
  const command = (name: string, value?: string | number) => engine.current?.command(name, value);
  const elevation = (v: number) => elevationText(v, unit);
  const grade = legend(paint.layer, unit);
  const plane = paint.plane === "ice" ? props.slice.ice : paint.plane === "line" ? props.slice.line : null;
  const tint = paint.layer !== "snow" || !!paint.tint;
  const control = () => {
    props.onPause();
    play(false);
    show(true);
  };
  const choosePose = (name: string) => {
    show(false);
    setDayOpen(false);
    play(false);
    command("pose", name.toLowerCase());
  };
  const lamp = (index: number) => {
    setLight(index);
    play(false);
    setMinute(null);
  };
  const finishDay = () => {
    setDayOpen(false);
    play(false);
  };
  const trace = inspection?.kind === "station" ? inspection : null;
  const picked = inspection?.kind === "peak" ? inspection : null;
  const point = inspection?.kind === "point" ? inspection : null;
  const site = inspection?.kind === "site" ? inspection.place : null;
  const locate = (p: ResortPlace) => {
    show(false);
    finishDay();
    setMapMode("closed");
    command("site", p.key);
  };
  const offset = (p: ResortPlace) =>
    p.meters < 10
      ? "Near " + p.anchor
      : elevation(Math.round(p.meters / 5) * 5) + " " + p.cardinal + " of " + p.anchor;
  // The summit pin is installed once. Read the latest playback handlers
  // without tearing down the terrain whenever the forecast clock changes.
  const launch = useRef(info);
  useLayoutEffect(() => { launch.current = info; });
  const beginRide = useCallback((summit = false) => {
    if (!engine.current) return;
    play(false);
    setDayOpen(false);
    show(false);
    launch.current.claimRide?.();
    launch.current.onPause();
    setRide({ borrow: engine.current.borrow, courseKey: summit ? "1" : undefined });
  }, []);
  const initial = useRef(info);
  useLayoutEffect(() => {
    // The parent keys this component by place. Timeline and level changes only
    // update uniforms and labels, never re-fetch the mountain or reset its camera.
    const surface = mountSurface(root.current!, initial.current.pool, "alpine", initial.current.place.name);
    let failed = false;
    const ctx = start(root.current!, initial.current, {
      ready(value: Survey) {
        ready(value);
        const key = initial.current.claimRide?.();
        if (key && engine.current) {
          initial.current.onPause();
          setRide({ borrow: engine.current.borrow, courseKey: key });
        }
      },
      failed() {
        failed = true;
        initial.current.failed();
      },
      orbit: setOrbit,
      flyover: setFlying,
      ride: () => beginRide(true),
      pose: setPose,
      places: setPlaces,
      inspection: inspect,
    });
    engine.current = ctx;
    return () => {
      ctx.destroy();
      surface.detach(failed);
      engine.current = null;
    };
  }, [beginRide]);
  useLayoutEffect(() => {
    engine.current?.update(info);
  });
  useLayoutEffect(() => {
    // A viewport can fold while the locator is in use. Give it the same
    // space as if the user had just opened it on the narrower screen.
    const stage = root.current;
    if (!stage || mapMode !== "inset" || expanded) return;
    const resize = new ResizeObserver(() => {
      if (stage.clientWidth <= 620 || stage.clientHeight < 350)
        setMapMode((mode) => (mode === "inset" ? "fill" : mode));
    });
    resize.observe(stage);
    return () => resize.disconnect();
  }, [mapMode, expanded]);
  useEffect(() => {
    if (ride || (!wide && !overview) || explore || props.paused) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.target instanceof HTMLSelectElement) return;
      if (overview) setMapMode("closed");
      else widen(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [wide, overview, explore, props.paused, ride]);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setMinute((v) => (v == null || v + 10 > sunPath.hi ? sunPath.lo : v + 10));
    }, 360);
    return () => window.clearInterval(timer);
  }, [playing, sunPath]);
  const hands = (
    <div className="a-group a-hands" data-block role="group" aria-label="Drag controls">
      <button
        type="button"
        aria-label="Pan map"
        aria-pressed={pan}
        onClick={() => setPan(true)}
        title="Drag to move. Tap a spot to center it."
      >
        <Mark name="move" /> <span>Move</span>
      </button>
      <button
        type="button"
        aria-label="Rotate map"
        aria-pressed={!pan}
        onClick={() => setPan(false)}
        title="Drag to turn or twist two fingers"
      >
        <Mark name="orbit" /> <span>Rotate</span>
      </button>
      <button
        type="button"
        className="a-lock"
        aria-pressed={locked}
        aria-label={locked ? "Unlock tilt" : "Lock tilt"}
        title={locked ? "Unlock tilt to look up or down" : "Lock tilt"}
        onClick={() => {
          if (locked) setPan(false);
          lock(!locked);
        }}
      >
        <Mark name={locked ? "lock" : "unlock"} />
      </button>
    </div>
  );
  const viewButtons = views.map((name) => (
    <button
      type="button"
      key={name}
      aria-pressed={!selected && pose === name.toLowerCase()}
      onClick={() => choosePose(name)}
    >
      {name}
    </button>
  ));
  const orbitButton = (
    <button
      type="button"
      onClick={() => {
        show(false);
        command("orbit");
      }}
      aria-pressed={orbit}
      aria-label={orbit ? "Pause orbit" : "Orbit mountain"}
    >
      <Mark name={orbit ? "pause" : "orbit"} />
      <span>{orbit ? "Pause" : "Orbit"}</span>
    </button>
  );

  return (
    <>
      <div
        ref={root}
        className="f-stage a-stage"
        data-local="true"
        data-held={props.held}
        data-surface={surfaces[style]}
        data-trail={selected}
        data-flyover={flying || undefined}
        data-panel={!!inspection || dayOpen}
        data-moving={pan}
        data-wide={wide || undefined}
        aria-busy={!survey || props.isBusy}
      >
        <div className="a-sky" aria-hidden="true" />
        <div data-role="markers" className="a-pins" />
        <div className="a-pointer probe" hidden data-role="sample" />
        <div className="a-aim" aria-hidden="true" data-role="focus" />
        <RunProfile ride={() => beginRide()} />
        <div className="a-head">
          <div className="a-group a-looks" role="group" aria-label="Terrain style" data-block>
            {surfaces.map((name, i) => (
              <button type="button" key={name} aria-pressed={i === style} onClick={() => setStyle(i)}>
                <Mark name={symbols[i]} />
                {name}
              </button>
            ))}
          </div>
          <div className="a-group a-camera" data-block role="group" aria-label="Camera angle">
            {viewButtons}
            {orbitButton}
          </div>
          <button
            type="button"
            data-block
            className="a-block a-layers"
            aria-label="Layers and sensors"
            onClick={() => {
              play(false);
              props.layers();
            }}
          >
            <Icon name="layers" />
            <span>Layers</span>
          </button>
          <button
            type="button"
            data-block
            className="a-block a-size"
            aria-label={wide ? "Restore forecast" : "Expand terrain"}
            title={wide ? "Restore forecast" : "Expand terrain"}
            onClick={() => {
              props.onPause();
              if (mapMode === "fill" || (wide && shortMap())) setMapMode("closed");
              widen(!wide);
            }}
          >
            <Mark name={wide ? "shrink" : "expand"} />
          </button>
        </div>
        <div className="a-nav">
          <button
            type="button"
            className="a-block a-explore"
            onClick={flying ? () => command("flyover") : control}
            data-block
            aria-label={flying ? "End mountain flyover" : "Explore mountain"}
            disabled={!survey}
          >
            <span className="a-dial" data-role="north">
              <svg viewBox="0 0 18 20" fill="none" aria-hidden="true">
                <path d="M9 1 17 18 9 14 1 18Z" fill="currentColor" />
                <path d="M9 1v13L1 18Z" fill="var(--orange)" />
              </svg>
            </span>
            {flying ? "End flight" : "Explore"}
            {flying ? <Mark name="pause" /> : <Icon name="down" />}
          </button>
          {options.length > 0 && paint.trails && (
            <label className="a-block a-menu a-trails" data-block>
              <Mark name="route" />
              <span className="a-trail-name">{paint.selectedTrail || "All trails"}</span>
              <span className="a-trail-short" aria-hidden="true">
                Trails
              </span>
              <Icon name="down" />
              <select
                aria-label="Select ski trail"
                value={paint.selectedTrail}
                onChange={(e) => {
                  finishDay();
                  inspect(null);
                  props.selectTrail(e.target.value);
                }}
              >
                <option value="">All trails</option>
                {options.map(([name, g]) => (
                  <option key={name} value={name}>
                    {name}
                    {g ? " · " + g : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="a-block a-menu a-period" data-block>
            <span>{modes[span]}</span>
            <Icon name="down" />
            <select
              aria-label="Snowfall period"
              value={span}
              onChange={(e) => props.changeSpan(e.target.value as typeof span)}
            >
              {spans.map((s) => (
                <option key={s} value={s}>
                  {
                    {
                      day: "Local day",
                      rolling: "Next 24 hr",
                      week: "Full 7 days",
                      elapsed: "Start to cursor",
                    }[s]
                  }
                </option>
              ))}
            </select>
          </label>
          {!selected && !dayOpen && !inspection && !flying && survey && (
            <button type="button" data-block className="a-block a-quick-ride"
              aria-label="Ride from summit" onClick={() => beginRide(true)}>
              <Mark name="ride" /><span>Ride</span>
            </button>
          )}
          {(selected || dayOpen || !!inspection) && hands}
          <span className="a-meta a-wind" data-role="wind" data-block hidden>
            <svg viewBox="0 0 18 20" fill="none">
              <path d="M9 1 16 17 9 14 2 17Z" fill="currentColor" />
            </svg>
            <span />
          </span>
          {plane != null && (
            <span className="a-meta a-plane" data-block>
              {paint.plane === "ice" ? "Freeze" : "Snow line"} · {elevation(plane)}
            </span>
          )}
          <button
            type="button"
            data-block
            disabled={!survey}
            className="a-block a-atlas"
            aria-expanded={overview}
            aria-label="Mountain overview"
            title={overview ? "Hide overview" : "Jump to a spot on the overview"}
            onClick={() => {
              // Make space for the overview on a phone, and restore the
              // user's original forecast layout as soon as it closes.
              props.onPause();
              setMapMode(overview ? "closed" : !wide && shortMap() ? "fill" : "inset");
            }}
          >
            <Mark name={overview ? "close" : "bearing"} />
            <span>Overview</span>
          </button>
        </div>
        <button
          type="button"
          hidden={!overview}
          data-block
          className="a-locator"
          data-role="locator"
          aria-label="Move viewpoint on overview"
          aria-describedby={overviewHelp}
          title="Tap a white dot to center on its elevation, or drag to move"
        >
          <span className="a-plot" aria-hidden="true">
            <canvas width="1" height="1" />
            <span data-role="bearing">
              <i />
            </span>
          </span>
          <b aria-hidden="true">N</b>
        </button>
        <span id={overviewHelp} hidden>
          Tap a white dot to center on a forecast location or drag anywhere to move. Arrow keys move in small
          steps. Enter centers on the mountain.
        </span>
        <div className="a-rail a-group" data-block>
          <button type="button" aria-label="Zoom in" onClick={() => command("zoom", 0.66)}>
            <Mark name="plus" />
          </button>
          <button type="button" aria-label="Zoom out" onClick={() => command("zoom", 1.5)}>
            <Mark name="minus" />
          </button>
          <button
            type="button"
            data-role="previous"
            aria-label="Previous view"
            title="Previous view"
            onClick={() => command("back")}
          >
            <Mark name="undo" />
          </button>
          <button
            type="button"
            aria-label="Recenter on selected location"
            onClick={() => choosePose("Resort")}
          >
            <Mark name="focus" />
          </button>
        </div>
        {!selected && !dayOpen && !inspection && (
          <div className="a-foot">
            {tint ? (
              <button className="a-block a-key" data-block onClick={props.layers}>
                <span>
                  {grade.name} {grade.units}
                </span>
                <span>
                  {grade.colors.map((color, i) => (
                    <span key={color} style={{ borderColor: "#" + color }}>
                      {grade.labels[i]}
                    </span>
                  ))}
                </span>
              </button>
            ) : (
              <div className="a-group a-light" data-block role="group" aria-label="Mountain lighting">
                {lights.map((name, i) => (
                  <button type="button" key={name} onClick={() => lamp(i)} aria-pressed={!sun && light === i}>
                    {i === 0 && <Mark name="sun" />}
                    {name}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={!!sun}
                  onClick={() => {
                    props.onPause();
                    setMinute(when ?? sunPath.lo);
                    setDayOpen(true);
                  }}
                >
                  Daylight
                </button>
              </div>
            )}
            {hands}
          </div>
        )}
        {!selected && dayOpen && (
          <div className="a-panel a-day" data-block>
            <span>
              <b>
                {sunPath.stamp} · {clock(when ?? sunPath.lo)}
              </b>
              <small>Simulated daylight · local time</small>
            </span>
            <button aria-label={playing ? "Pause daylight" : "Play daylight"} onClick={() => play(!playing)}>
              <Mark name={playing ? "pause" : "play"} />
            </button>
            <input
              type="range"
              aria-label="Sun time"
              min={sunPath.lo}
              max={sunPath.hi}
              step={5}
              value={when ?? sunPath.lo}
              onChange={(e) => {
                play(false);
                setMinute(e.target.valueAsNumber);
              }}
            />
            <button onClick={finishDay}>Done</button>
          </div>
        )}
        {inspection && !selected && !dayOpen && (
          <div className="a-panel" data-block>
            {site && (
              <>
                <span className="a-site-name">
                  <small>{site.kind === "lodge" ? "Building" : "Parking"} · OSM</small>
                  <b title={site.name}>{site.name}</b>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    listPlaces(true);
                    control();
                  }}
                >
                  Places
                </button>
              </>
            )}
            {trace && survey && (
              <>
                <span>
                  <small>
                    {bands[trace.level]} · {labels[trace.level][0]} snow
                  </small>
                  <b>{elevation(trace.m)}</b>
                </span>
                <input
                  type="range"
                  aria-label="Trace elevation"
                  value={trace.m}
                  min={Math.floor(Math.min(survey.lo, props.slice.elevations[2]))}
                  max={Math.ceil(Math.max(survey.hi, props.slice.elevations[0]))}
                  onChange={(e) => {
                    inspect({ ...trace, m: e.target.valueAsNumber });
                    command("trace", e.target.valueAsNumber);
                  }}
                />
                <button
                  type="button"
                  aria-label={`Focus on ${bands[trace.level].toLowerCase()}`}
                  title={`Move closer to the ${bands[trace.level].toLowerCase()} forecast point`}
                  onClick={() => command("focus", trace.level)}
                >
                  <Mark name="focus" />
                </button>
              </>
            )}
            {point && (
              <>
                <span>
                  <small>Est. slope · {elevation(point.span)} sample</small>
                  <b>
                    {Math.round(point.slope)}° {point.aspect} · {elevation(point.at[2])}
                  </b>
                </span>
                <button onClick={() => command("focus")}>Look closer</button>
              </>
            )}
            {picked && (
              <>
                <span>
                  <small>Nearby · {elevation(picked.m)}</small>
                  <b>{picked.name}</b>
                </span>
                <button onClick={() => props.onPick({ id: picked.id, x: 0, y: 0, w: 0, h: 0 })}>Open</button>
              </>
            )}
            <button aria-label="Dismiss inspection" onClick={() => command("dismiss")}>
              <Icon name="close" />
            </button>
          </div>
        )}
        <div className="a-credit" data-block>
          <button onClick={props.sources} aria-label="Map data and attributions">
            © OSM · {survey?.source ?? "Terrain"} · NOAA
          </button>
          {props.blended && (
            <a
              data-credit="open-meteo"
              href="https://open-meteo.com/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open-Meteo
            </a>
          )}
          <span>
            {paint.lift}× ·{" "}
            <span key={style} data-role="interval">
              {notes[style]}
            </span>
          </span>
        </div>
        {(props.error || !survey || props.isBusy) && (
          <div data-block className={"f-status" + (props.error ? " is-error" : "")} role="status">
            {props.error ? (
              <button onClick={props.retry}>{props.error} · Retry</button>
            ) : (
              <span>
                {!survey
                  ? "Loading mountain"
                  : props.held
                    ? "Updating · showing " + props.time
                    : "Updating snow"}
                …
              </span>
            )}
          </div>
        )}
      </div>
      {ride && (
        <Suspense fallback={<button className="a-ride-loading" onClick={() => setRide(null)}>Loading ride · Cancel</button>}>
          <Ride {...ride} unit={unit} close={() => setRide(null)} />
        </Suspense>
      )}
      {explore && (
        <Sheet name="explore" close={() => show(false)}>
          <button type="button" className="f-row" onClick={() => beginRide(!selected)}>
            <span>{selected ? "Ride this trail" : "Ride from summit"}</span>
            <small>Ski or snowboard</small>
            <Mark name="ride" />
          </button>
          <div className="f-kicker">Snowfall · {modes[span]}</div>
          <div className="f-segment">
            {spans.map((s) => (
              <button key={s} aria-pressed={s === span} onClick={() => props.changeSpan(s)}>
                {modes[s]}
              </button>
            ))}
          </div>
          <div className="a-levels">
            {bands.map((name, i) => (
              <button
                key={name}
                aria-pressed={level === i}
                onClick={() => {
                  setStations(true);
                  show(false);
                  finishDay();
                  command("station", i);
                }}
              >
                <span>
                  <Mark name={name.toLowerCase()} />
                  {name}
                </span>
                <b>{labels[i][0]}</b>
                <small>{labels[i][1]}</small>
              </button>
            ))}
          </div>
          <p>
            Select a level to trace its elevation. Use the target beside the slider to move closer to its
            forecast point.
          </p>
          {places.length > 0 && (
            <>
              <button
                type="button"
                className="f-row"
                aria-expanded={directory}
                onClick={() => listPlaces(!directory)}
              >
                <span>Lodges &amp; parking</span>
                <small>
                  {directory ? "Hide" : places.length + " mapped"} <Icon name="next" />
                </small>
              </button>
              {directory && (
                <div className="a-directory">
                  <p>
                    Fly to a mapped building or nearby lot. Distances are straight-line estimates. Check
                    parking access and availability with the resort.
                  </p>
                  {places.map((p) => (
                    <button
                      type="button"
                      className="f-row"
                      key={p.key}
                      aria-pressed={site?.key === p.key}
                      onClick={() => locate(p)}
                    >
                      <span>{p.name}</span>
                      <small>{p.kind === "parking" ? offset(p) : "Building"}</small>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          <div className="f-kicker">Camera · {paint.lift}× relief</div>
          <div className="f-segment">{viewButtons}</div>
          {!selected && (
            <button
              className="f-row"
              type="button"
              onClick={() => {
                show(false);
                finishDay();
                command("flyover");
              }}
            >
              <span>Fly over mountain</span>
              <small>Uphill to the ridgeline</small>
              <Mark name="fly" />
            </button>
          )}
          <div className="f-segment a-move">
            {orbitButton}
            <button onClick={() => setPan(true)} aria-pressed={pan}>
              Move
            </button>
            <button onClick={() => setPan(false)} aria-pressed={!pan}>
              Rotate
            </button>
            <button
              onClick={() => {
                if (locked) setPan(false);
                lock(!locked);
              }}
              aria-pressed={locked}
              aria-label={locked ? "Unlock tilt" : "Lock tilt"}
            >
              <Mark name={locked ? "lock" : "unlock"} />
              Tilt
            </button>
          </div>
          <p>
            Tap to center. Drag to {pan ? "move" : "rotate"}. Pinch to zoom or twist to turn. On desktop,
            right-drag to rotate.
          </p>
          <button
            className="f-row"
            onClick={() => {
              show(false);
              finishDay();
              command("slope");
            }}
            disabled={selected}
          >
            <span>Inspect center slope</span>
            <small>{selected ? "Close trail first" : "Double tap terrain"}</small>
          </button>
          <div className="f-kicker">Simulated light</div>
          <div className="f-segment">
            {lights.map((name, i) => (
              <button
                key={name}
                aria-pressed={!sun && light === i}
                onClick={() => {
                  lamp(i);
                  show(false);
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <button
            className="f-row"
            disabled={selected}
            onClick={() => {
              show(false);
              inspect(null);
              command("dismiss");
              setMinute(when ?? sunPath.lo);
              setDayOpen(true);
            }}
          >
            <span>Simulate daylight</span>
            <small>{selected ? "Close trail first" : sunPath.stamp}</small>
          </button>
          <div className="f-kicker">Map labels</div>
          <button
            className="f-row"
            role="switch"
            aria-checked={stations}
            onClick={() => {
              if (stations) command("dismiss");
              setStations(!stations);
            }}
          >
            <span>Forecast levels</span>
            <i className="f-track" />
          </button>
          <button
            className="f-row"
            role="switch"
            aria-checked={peaks}
            onClick={() => {
              if (peaks && picked) command("dismiss");
              setPeaks(!peaks);
            }}
          >
            <span>Nearby peaks</span>
            <i className="f-track" />
          </button>
          <button
            className="f-row"
            onClick={() => {
              show(false);
              props.layers();
            }}
          >
            <span>Layers and sensors</span>
            <Icon name="next" />
          </button>
          {survey && (
            <>
              <div className="f-kicker">Terrain & imagery</div>
              <p>
                {survey.source} · {Math.round((survey.span / survey.resolution) * 10) / 10} m grid spacing
                {survey.closeSpacing ? " · " + survey.closeSpacing + " m close grid" : ""} · {survey.photo}.
                The winter scene combines archived aerial photos, land cover and estimated canopy heights with
                mapped trails and buildings where available. Individual trees, trail widths, building details,
                light, shadows and lift motion are simulated. Check the resort for current operations.
              </p>
              <p>
                <a href="/about#alpine" target="_blank" rel="noopener noreferrer">
                  View terrain sources and licenses ↗
                </a>
              </p>
            </>
          )}
        </Sheet>
      )}
    </>
  );
}
