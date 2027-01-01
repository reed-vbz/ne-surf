"use client";
import { lazy, Suspense, useLayoutEffect, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { shareRide, trailLink } from "@/lib/platform/ride";
import { setupForRide } from "@/lib/rideLink";
import { useAccount } from "@/lib/stars";
import { RIDE_MAX_MPS, gateCount } from "@/lib/crew/rider";
import type { Unit } from "@/lib/units";
import { elevationText } from "../../series";
import { Guide } from "./Guide";
import { player, type Player } from "./play";
import { type Lease } from "./gl";
import { clamp, radians } from "./course";
import { fabrics } from "./uniform";
import { Symbol as Glyph } from "./symbols";
import { useLocker, type Locker } from "./locker";
import ui from "./ride.module.css";

type Props = {
  courseKey?: string;
  borrow: (host: HTMLElement) => Lease | null;
  unit: Unit;
  close: () => void;
};
const TrailMap = lazy(() => import("./TrailMap"));
type ViewProps = { game: Player; locker: Locker; unit: Unit };
function time(s: number) {
  const tenths = Math.floor(s * 10);
  return (
    Math.floor(tenths / 600) +
    ":" +
    String(Math.floor(tenths / 10) % 60).padStart(2, "0") +
    "." +
    (tenths % 10)
  );
}
function speed(mps: number, unit: Unit) {
  return Math.round(mps * (unit === "ft" ? 2.236936 : 3.6));
}
const speedUnit = (unit: Unit) => (unit === "ft" ? "mph" : "km/h");
const speedLimit = (unit: Unit) => `${speed(RIDE_MAX_MPS, unit)} ${speedUnit(unit)}`;

function Shape({ game }: { game: Player }) {
  const { points, line } = game.run.course;
  const z = points.map((q) => q.z);
  const min = Math.min(...z),
    span = Math.max(1, Math.max(...z) - min);
  const profile = Array.from(
    { length: 100 },
    (_, i) => i + " " + (28 - ((z[Math.round((i * (points.length - 1)) / 99)] - min) * 24) / span).toFixed(1),
  ).join(" ");
  return (
    <div className={ui.shape}>
      <svg viewBox="0 0 99 31" aria-hidden="true" preserveAspectRatio="none">
        <path d={"M" + profile + " L99 31 L0 31Z"} fill="currentColor" opacity=".17" />
        <path
          d={"M" + profile}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <i style={{ left: (100 * game.run.s) / line.length + "%" }} />
    </div>
  );
}

function Suit({ game, locker, back }: ViewProps & { back: () => void }) {
  const o = game.outfit;
  const [area, adjust] = useState<keyof typeof fabrics>("shell");
  const pick = (sport: typeof o.sport) => locker.equip({ ...o, sport });
  return (
    <>
      <h2 className={ui.kitHeading}>Your rider</h2>
      <div className={ui.tabs} role="group" aria-label="Equipment">
        <button aria-pressed={o.sport === "ski"} onClick={() => pick("ski")}>
          <Glyph name="ski" />
          Skier
        </button>
        <button aria-pressed={o.sport === "board"} onClick={() => pick("board")}>
          <Glyph name="board" />
          Snowboarder
        </button>
      </div>
      {o.sport === "board" && (
        <div className={ui.tabs} role="group" aria-label="Stance">
          {(["regular", "goofy"] as const).map((s) => (
            <button key={s} aria-pressed={o.stance === s} onClick={() => locker.equip({ ...o, stance: s })}>
              {s === "regular" ? "Left foot forward" : "Right foot forward"}
            </button>
          ))}
        </div>
      )}
      <div className={ui.pieces}>
        {(["shell", "pants", "helmet", "lens"] as const).map((key) => (
          <button key={key} aria-pressed={area === key} onClick={() => adjust(key)}>
            {key === "shell" ? "Jacket" : key === "lens" ? "Goggles" : key === "pants" ? "Pants" : "Helmet"}
          </button>
        ))}
      </div>
      <div className={ui.swatches}>
        {fabrics[area].map(([label, dye], i) => (
          <button
            key={label}
            title={label}
            aria-label={label}
            aria-pressed={o[area] === i}
            onClick={() => locker.equip({ ...o, [area]: i })}
          >
            <i style={{ background: dye }} />
          </button>
        ))}
      </div>
      <div className={ui.controlRow + " " + ui.kitBottom}>
        <button className={ui.icon} aria-label="Turn rider" onClick={game.rotate}>
          <Glyph name="rotate" />
        </button>
        <button className={ui.primary} onClick={back}>
          <Glyph name="tick" />
          Done
        </button>
      </div>
    </>
  );
}

function Launch({ game, locker, unit }: ViewProps) {
  const { run: r, lines, outfit: o } = game;
  const [atlas, showMap] = useState<"trails" | "lifts" | null>(null);
  const { line, steepest, gates, descent } = r.course;
  const { launch, lifts } = game;
  const lift = "kind" in launch;
  const count = descent?.legs.filter((l) => l.line).length ?? 1;
  const startLabel = lift ? launch.kind : line.practice ? "Practice only" : line.grade || "Mapped trail";
  const routeLabel = descent
    ? descent.base
      ? "To base"
      : "Linked ride"
    : line.length < 14
      ? "Short link"
      : lines.length + (lines.length === 1 ? " line" : " lines");
  const previous = locker.book?.bests.find(
    (b) => b.course === line.key && b.sport === o.sport && b.mode === r.mode,
  );
  const start = () => {
    locker.commit();
    game.start();
  };
  return (
    <>
      {atlas && (
        <Suspense
          fallback={
            <span role="status" className={ui.openingMap}>
              Loading trail map…
            </span>
          }
        >
          <TrailMap game={game} locker={locker} unit={unit} startAt={atlas} close={() => showMap(null)} />
        </Suspense>
      )}
      <div className={ui.course}>
        <div className={ui.courseLine}>
          <label>
            <span className={ui.eyebrow}>
              <Glyph name={lift ? "lift" : "route"} />
              {startLabel} · {routeLabel}
            </span>
            <span className={ui.trail} data-long={line.label.length > 14 || undefined}>
              <span title={line.label}>{line.label}</span>
              <Glyph name="down" />
            </span>
            <select
              aria-label={lifts.length ? "Choose a trail or lift to ride" : "Choose a trail to ride"}
              value={line.key}
              onChange={(e) => {
                const key = e.target.value;
                game.pick(lines.find((l) => l.key === key) ?? lifts.find((l) => l.key === key) ?? game.top);
              }}
            >
              {lifts.length > 0 && (
                <optgroup label="Lift tops">
                  {lifts.map((l) => (
                    <option key={l.key} value={l.key}>
                      {l.label} · {elevationText(l.start[2], unit)}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Trails">
                {lines.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                    {l.grade ? " · " + l.grade : ""}
                    {l === game.top ? " · Summit start" : l.length < 14 ? " · Short link" : ""}
                    {locker.book?.bests.some((b) => b.course === l.key) ? " · ✓" : ""}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          {lifts.length > 0 && (
            <button
              className={ui.pill + " " + ui.liftStart}
              aria-label="Choose a lift top"
              onClick={() => showMap("lifts")}
            >
              <Glyph name="lift" /> Lifts
            </button>
          )}
          {!line.practice && (
            <button className={ui.pill} aria-label="Browse trail map" onClick={() => showMap("trails")}>
              <Glyph name="map" />
              <span>Map</span>
            </button>
          )}
        </div>
        <div className={ui.metrics}>
          <span>
            <strong>{elevationText(line.length, unit)}</strong>Length
          </span>
          <span>
            <strong>{elevationText(line.drop, unit)}</strong>Drop
          </span>
          <span>
            <strong>{Math.round(steepest / radians)}°</strong>Steepest
          </span>
          <Shape game={game} />
        </div>
      </div>
      <div className={ui.tuning}>
        <div className={ui.tabs} aria-label="Ride mode" role="group">
          <button aria-pressed={r.mode === "explore"} onClick={() => game.pick(launch, "explore")}>
            <Glyph name="summit" />
            Explore
          </button>
          <button
            aria-pressed={r.mode === "gates"}
            disabled={lift || !gateCount(launch.length)}
            title={lift ? "Choose a trail for a timed gate run" : undefined}
            onClick={() => game.pick(launch, "gates")}
          >
            <Glyph name="flag" />
            Gates
          </button>
        </div>
        <div className={ui.tabs} role="group" aria-label="Sport">
          <button
            aria-label="Ski"
            aria-pressed={o.sport === "ski"}
            onClick={() => locker.equip({ ...o, sport: "ski" })}
          >
            <Glyph name="ski" />
            Ski
          </button>
          <button
            aria-label="Snowboard"
            aria-pressed={o.sport === "board"}
            onClick={() => locker.equip({ ...o, sport: "board" })}
          >
            <Glyph name="board" />
            Board
          </button>
        </div>
      </div>
      <div className={ui.controlRow + " " + ui.description}>
        <p>
          {lift
            ? launch.kind === "Chairlift"
              ? "Unload from the chair, then steer onto any trail."
              : "Exit at the upper station and choose your line."
            : descent
              ? count > 1
                ? count + " trail sections. Steer or follow the route."
                : "Steer or follow the route downhill."
              : !gates.length
                ? "Short connector. Pick the next run at the end."
                : r.mode === "explore"
                  ? line.practice
                    ? "Steer anywhere on the practice slope."
                    : "Steer onto any trail. Release to follow your line."
                  : "Thread " +
                    gates.length +
                    " " +
                    (gates.length === 1 ? "gate" : "gates") +
                    ". Chain clean turns for bonus points."}
        </p>
        {previous && (
          <small className={ui.best}>
            {descent ? "Trail best" : "Best"}{" "}
            {r.mode === "explore" ? time(previous.timeMs / 1000) : previous.points}
          </small>
        )}
      </div>
      <div className={ui.controlRow}>
        <button className={ui.secondary} onClick={game.fly}>
          <Glyph name="flight" /> Fly over
        </button>
        <button className={ui.primary} onClick={start}>
          Start ride
          <Glyph name="play" />
        </button>
      </div>
      <div className={ui.caption} data-practice={line.practice || descent?.simulated || undefined}>
        {line.practice
          ? "Simulation · No mapped runs here"
          : descent?.simulated
            ? "Simulated links · OSM / 3DEP · Game only"
            : "Simulation · OSM / 3DEP · Separate from ski log"}
      </div>
    </>
  );
}

function ShareTrail({ game }: { game: Player }) {
  const [status, set] = useState<"shared" | "copied" | "cancelled" | "failed" | null>(null);
  const share = async () => {
    try {
      set(await shareRide(game.id, game.launch.key));
    } catch {
      set("failed");
    }
  };
  return (
    <div className={ui.invite}>
      <button className={ui.pill} onClick={share} aria-label="Share trail">
        <Glyph name={status === "copied" ? "tick" : "share"} />
        <span aria-live="polite">{status === "copied" ? "Copied" : "Share"}</span>
      </button>
      {status === "failed" && (
        <input
          aria-label="Trail link"
          readOnly
          onFocus={(e) => e.target.select()}
          value={trailLink(game.id, game.launch.key)}
        />
      )}
    </div>
  );
}
function Info({ game, locker, unit, close }: ViewProps & { close: () => void }) {
  const run = game.run,
    paused = run.phase === "paused",
    finish = run.phase === "finish";
  const line = game.launch;
  // A save from the locker can outlast the run. Never present that old
  // confirmation as a saved result after a drop-in or a route change.
  let status = locker.message;
  if (locker.book && status === "Saved to profile") {
    if (finish && !game.result) status = "No score recorded";
    if (paused) status = locker.book.trails === 1 ? "1 trail ridden" : locker.book.trails + " trails ridden";
  }
  const [suit, change] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // Frame the whole rider between the header and the actual panel even
  // after text wraps, the kit switches stance or a phone folds open.
  useLayoutEffect(() => {
    const panel = menu.current,
      head = bar.current;
    if (finish || paused || !panel || !head) return;
    const root = panel.parentElement!;
    const measure = () => {
      const box = panel.getBoundingClientRect(),
        title = head.getBoundingClientRect();
      const { width, height } = root.getBoundingClientRect();
      const portrait = width <= height * 0.96;
      game.fit({
        top: portrait ? title.bottom : Math.min(title.bottom, height * 0.19),
        bottom: portrait ? box.top : height * (height <= 360 && suit ? 0.827 : 0.926),
        left: title.left,
        right: portrait ? title.right : box.left,
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(panel);
    observer.observe(head);
    measure();
    return () => observer.disconnect();
  }, [finish, paused, game, suit]);
  const gear = () => {
    locker.commit();
    change(false);
  };
  const restart = () => {
    game.pick(line);
    game.start();
  };
  const name = locker.book?.name ?? "Rider";
  return (
    <div className={ui.setup} data-over={paused || finish || undefined}>
      <div className={ui.bar} ref={bar}>
        <button onClick={close} className={ui.pill} aria-label="Back to terrain">
          <Glyph name="back" />
          Terrain
        </button>
        <div className={ui.title}>
          <small>Alpine ride</small>
          <b title={game.name}>{game.label}</b>
        </div>
        {!paused && !finish ? (
          <button
            className={ui.pill}
            onClick={() => (suit ? gear() : change(true))}
            aria-label={suit ? "View trail" : "Customize rider"}
          >
            <Glyph name={suit ? "route" : "jacket"} />
            {suit ? "Trail" : "Rider"}
          </button>
        ) : (
          <ShareTrail game={game} />
        )}
      </div>
      {!paused && !finish && (
        <button
          className={ui.pill + " " + ui.weather}
          aria-label={"Change simulated light and snow. " + game.weather}
          onClick={game.light}
        >
          <Glyph name={game.weather === "Sunset" ? "sunset" : game.weather === "Bluebird" ? "sun" : "snow"} />
          <span>{game.weather}</span>
        </button>
      )}
      <div className={ui.panel} ref={menu} data-suit={suit || undefined}>
        <div className={ui.status}>
          <span>{locker.book ? name : "Guest rider"}</span>
          {locker.retry ? (
            <button onClick={locker.flush}>{locker.message}</button>
          ) : locker.message === "Guest ride" || locker.message === "Set up profile" ? (
            <a href={setupForRide(game.id, line.key)}>Sign in to save ↗</a>
          ) : (
            <small>{status}</small>
          )}
        </div>
        {suit ? (
          <Suit {...{ game, locker, unit }} back={gear} />
        ) : paused || finish ? (
          <>
            <div className={ui.runSummary}>
              <div>
                <span className={ui.eyebrow}>{line.label}</span>
                <h2>
                  {paused
                    ? "Paused"
                    : run.reachedBase && run.course.descent
                      ? "Base reached"
                      : !run.eligible
                        ? "Free ride complete"
                        : locker.newBest
                          ? "Personal best"
                          : "Run complete"}
                </h2>
              </div>
              <div className={ui.metrics}>
                <span>
                  <strong>{time(run.seconds)}</strong>Time
                </span>
                <span>
                  <strong>
                    {speed(run.maxSpeed, unit)} {speedUnit(unit)}
                  </strong>
                  Top speed
                </span>
                <span>
                  <strong>{elevationText(run.tracking, unit)}</strong>Distance
                </span>
              </div>
              {run.mode === "gates" && (
                <div className={ui.recap}>
                  <b>{run.total} pts</b>
                  <span>
                    {run.hits}/{run.course.gates.length} {run.course.gates.length === 1 ? "gate" : "gates"}
                  </span>
                  {finish && (
                    <span aria-label={run.medals + " stars"}>
                      {[1, 2, 3].map((n) => (
                        <i key={n} data-lit={run.medals >= n}>
                          <Glyph name="star" />
                        </i>
                      ))}
                    </span>
                  )}
                </div>
              )}
              {finish && run.mode === "gates" && (
                <div className={ui.metrics}>
                  <span>
                    <strong>{run.perfect}</strong>Perfect
                  </span>
                  <span>
                    <strong>{run.bestChain}</strong>Best streak
                  </span>
                  <span>
                    <strong>+{run.bonus}</strong>Speed bonus
                  </span>
                </div>
              )}
              {run.split ? (
                <small className={ui.eyebrow}>
                  {elevationText(run.glide!.vertical, unit)} drop · Trail split{" "}
                  {time(run.split.timeMs / 1000)}
                  {locker.newBest ? " · PB" : ""}
                </small>
              ) : (
                run.glide &&
                !run.glide.full && (
                  <small className={ui.eyebrow}>
                    {elevationText(run.glide.vertical, unit)} drop · Free ride · Unranked
                  </small>
                )
              )}
            </div>
            <div className={ui.runActions}>
              {paused ? (
                <div className={ui.controlRow}>
                  {run.glide && !run.unloading && (
                    <button className={ui.secondary} onClick={game.recover}>
                      Return to trail
                    </button>
                  )}
                  <button className={ui.primary} onClick={game.resume}>
                    <Glyph name="play" />
                    Resume ride
                  </button>
                </div>
              ) : (
                !run.reachedBase &&
                run.course.next.length > 0 && (
                  <>
                    <small className={ui.eyebrow}>Nearby starts</small>
                    <div className={ui.routes}>
                      {run.course.next.slice(0, 4).map((l) => (
                        <button key={l.key} onClick={() => game.pick(l)}>
                          {l.label}
                          <Glyph name="forward" />
                        </button>
                      ))}
                    </div>
                  </>
                )
              )}
              <div className={ui.controlRow}>
                <button className={ui.secondary} onClick={() => game.pick(line)}>
                  Change trail
                </button>
                <button className={finish ? ui.primary : ui.secondary} onClick={restart}>
                  <Glyph name="again" />
                  {paused ? "Restart" : "Ride again"}
                </button>
              </div>
            </div>
            <p>Simulated ride · Separate from your GPS ski log</p>
          </>
        ) : (
          <Launch {...{ game, locker, unit }} />
        )}
      </div>
    </div>
  );
}

function Flyover({ game, locker, unit }: ViewProps) {
  const run = game.run,
    f = run.flight!,
    line = run.course.line;
  const pos = run.position;
  const remaining = line.length - f.distance;
  const start = f.distance === 0 || remaining <= 3;
  return (
    <>
      <div className={ui.telemetry}>
        <div className={ui.hudHeading}>
          <small title={game.name}>
            Fly over <span>· {game.label}</span>
          </small>
          <b title={line.label}>{line.label}</b>
        </div>
        <button className={ui.pill} onClick={() => game.scout("exit")} aria-label="Back to trail">
          <Glyph name="back" /> Back
        </button>
      </div>
      <div className={ui.flightBar}>
        <div className={ui.altitude}>
          <span>
            {elevationText(pos.z, unit)} · {Math.round(pos.slope / radians)}°
          </span>
          <span>{f.end ? "Finish" : elevationText(remaining, unit) + " left"}</span>
        </div>
        <input
          type="range"
          min={0}
          max={1000}
          aria-label="Flyover position"
          aria-valuetext={elevationText(f.distance, unit) + " along trail"}
          value={Math.round((1000 * f.distance) / line.length)}
          onChange={(e) => game.scout(e.currentTarget.valueAsNumber / 1000)}
        />
        <div className={ui.actions}>
          <button
            className={ui.icon}
            onClick={() => game.scout("toggle")}
            aria-keyshortcuts="P"
            aria-label={f.end ? "Replay flyover" : f.playing ? "Pause flyover" : "Play flyover"}
          >
            <Glyph name={f.end ? "again" : f.playing ? "pause" : "play"} />
          </button>
          <button
            className={ui.icon}
            aria-label={"Flyover speed " + f.rate + "×"}
            onClick={() => game.scout("speed")}
          >
            {f.rate}×
          </button>
          <button
            className={ui.primary}
            onClick={() => {
              locker.commit();
              game.drop();
            }}
          >
            <Glyph name={game.outfit.sport === "ski" ? "ski" : "board"} />
            {start ? "Ride from top" : "Ride from here"}
          </button>
        </div>
      </div>
    </>
  );
}

function HUD({ game, unit }: { game: Player; unit: Unit }) {
  const r = game.run;
  const { course: c } = r;
  const split = game.fork();
  const gates = r.mode === "gates";
  const progress = clamp(r.s / c.line.length, 0, 1);
  const at = r.departure?.p ?? r.position;
  const free = r.glide && !r.glide.onTrail;
  const section = r.section;
  const trail = r.unloading
    ? game.launch.label
    : free
      ? "Open terrain"
      : section
        ? (section.line?.label ?? "Simulated link")
        : c.line.label;
  const tuckTip = !gates && c.steepest > 25 * radians && c.line.length >= 180;
  const next = c.gates[r.gate];
  const offset = next?.offset - r.offset;
  return (
    <>
      <div className={ui.instruments}>
        <div className={ui.telemetry}>
          <div className={ui.hudHeading}>
            <small title={game.name}>
              {r.unloading ? "Unloading" : gates ? "Gates" : "Explore"} <span>· {game.label}</span>
            </small>
            <b title={trail}>{trail}</b>
            <i>
              <span style={{ transform: "scaleX(" + progress + ")" }} />
            </i>
          </div>
          <div className={ui.cameraTools} role="group" aria-label="Sound and camera">
            <button
              className={ui.icon}
              aria-label={game.sounds.unavailable ? "Sound unavailable" : "Ride sounds"}
              aria-pressed={game.sounds.enabled}
              disabled={game.sounds.unavailable}
              title="Wind and snow sounds (M)"
              aria-keyshortcuts="M"
              data-active={game.sounds.enabled || undefined}
              onClick={game.sounds.toggle}
            >
              <Glyph name={game.sounds.enabled ? "sound" : "silent"} />
            </button>
            <button
              className={ui.icon}
              aria-label={["Wide camera", "Helmet camera", "Close camera"][game.lens]}
              title={["Wide camera", "Helmet camera", "Close camera"][game.lens]}
              data-active={game.lens !== 0 || undefined}
              onClick={game.camera}
            >
              <Glyph name={game.lens === 2 ? "pov" : "view"} />
            </button>
          </div>
          <button
            className={ui.icon}
            aria-label="Pause ride"
            aria-keyshortcuts="P Escape"
            onClick={game.pause}
          >
            <Glyph name="pause" />
          </button>
        </div>
        <div className={ui.readings}>
          <div className={ui.dash} data-limit={r.speed >= RIDE_MAX_MPS || undefined}>
            <div>
              <strong>{speed(r.speed, unit)}</strong> {speedUnit(unit)}
            </div>
            <span>
              {elevationText(at.z, unit)} · {Math.round(at.slope / radians)}°
            </span>
            <i
              aria-hidden="true"
              style={{ transform: `scaleX(${r.speed / RIDE_MAX_MPS})`, opacity: r.tuck }}
            />
          </div>
          <div className={ui.right}>
            <div>
              {gates ? (
                <>
                  <strong>{r.total}</strong> pts
                </>
              ) : (
                time(r.seconds)
              )}
            </div>
            {gates ? (
              <span>
                {r.hits}/{c.gates.length} {c.gates.length === 1 ? "gate" : "gates"}
              </span>
            ) : (
              <span>
                {free
                  ? elevationText(r.tracking, unit) + " ridden"
                  : elevationText(c.line.length - r.s, unit) + (c.descent?.base ? " to base" : " left")}
              </span>
            )}
          </div>
        </div>
        <Guide run={r} />
        <div className={ui.notice} data-split={!!split || undefined}>
          {r.phase === "riding" &&
            (r.feedback > 0 ? (
              <b data-good={r.good}>{r.toast}</b>
            ) : gates && next ? (
              <span>
                {Math.abs(offset) < next.radius * 0.8 ? (
                  <Glyph name="tick" />
                ) : (
                  <Glyph name={offset < 0 ? "back" : "forward"} />
                )}{" "}
                {elevationText(next.at - r.s, unit)}
              </span>
            ) : null)}
          {split && (
            <button
              className={ui.pill}
              aria-pressed={game.chosen === split.line}
              onClick={() => game.branch(split.line)}
            >
              <Glyph name="route" />
              <span>
                {game.chosen === split.line ? "Joining " : "Take "}
                {split.line.label}
              </span>
              <small>{elevationText(split.at - r.s, unit)}</small>
              <kbd>E</kbd>
            </button>
          )}
        </div>
      </div>
      {r.phase === "start" && !r.unloading && <b className={ui.count}>{Math.ceil(r.countdown / 0.585)}</b>}
      <div className={ui.controls}>
        <div>
          <button aria-label="Turn left" aria-keyshortcuts="ArrowLeft A" data-hold="left">
            <Glyph name="back" />
            <kbd>←</kbd>
          </button>
          <button aria-label="Turn right" aria-keyshortcuts="ArrowRight D" data-hold="right">
            <Glyph name="forward" />
            <kbd>→</kbd>
          </button>
        </div>
        <div>
          <button aria-label="Jump" aria-keyshortcuts="Space" data-hold="jump">
            <Glyph name="hop" />
            <small>Jump</small>
            <kbd>Space</kbd>
          </button>
          <button aria-label="Brake" aria-keyshortcuts="ArrowDown S" data-hold="brake">
            <Glyph name="brake" />
            <small>Brake</small>
            <kbd>↓</kbd>
          </button>
          <button
            aria-label="Tuck"
            aria-keyshortcuts="ArrowUp W"
            data-hold="tuck"
            title={`Hold to tuck · Up to ${speedLimit(unit)} on sustained steep slopes`}
          >
            <Glyph name="tuck" />
            <small>Tuck</small>
            <kbd>↑</kbd>
          </button>
        </div>
      </div>
      {r.seconds < 7 && !split && !r.connected && (
        <div className={ui.tip}>
          <span>
            {r.seconds < 4
              ? "Drag to steer · Up to tuck · Down to brake"
              : tuckTip
                ? `Hold Tuck on long steeps · Up to ${speedLimit(unit)}`
                : "Jump while turning to spin"}
          </span>
          <span>
            {r.seconds < 4
              ? "Arrows or WASD to ride · Space to jump · P to pause"
              : tuckTip
                ? `Hold ↑ or W on long steeps · Up to ${speedLimit(unit)}`
                : "Jump while turning to spin · C changes camera"}
          </span>
        </div>
      )}
    </>
  );
}
type ActiveProps = Props & { binding?: string };
function Active({ borrow, close, unit, binding, courseKey }: ActiveProps) {
  const ref = useRef<HTMLDialogElement>(null),
    surface = useRef<HTMLDivElement>(null);
  const [game, setGame] = useState<Player | null>(null);
  const [failed, setFailed] = useState(false);
  const [, changed] = useReducer((n) => n + 1, 0);
  const locker = useLocker(binding, game);
  const leave = () => {
    locker.commit();
    close();
  };
  const actions = useRef({ close: leave, finish: locker.finish });
  useLayoutEffect(() => {
    actions.current = { close: leave, finish: locker.finish };
  });
  useLayoutEffect(() => {
    const box = ref.current!,
      host = surface.current!;
    box.showModal();
    const lease = borrow(host);
    let rider: Player | undefined;
    let closed = false;
    const fail = (err: unknown) => {
      console.error("Alpine ride unavailable", err);
      if (!closed) setFailed(true);
    };
    try {
      if (!lease) throw Error("Terrain unavailable");
      rider = player(
        host,
        box,
        lease,
        {
          fail,
          changed,
          finish: (result) => actions.current.finish(result),
          close: () => actions.current.close(),
        },
        courseKey,
      );
      setGame(rider);
    } catch (e) {
      fail(e);
    }
    return () => {
      closed = true;
      rider?.destroy();
      lease?.release();
      box.close();
    };
  }, [borrow, courseKey]);
  const play = game && (game.run.phase === "riding" || game.run.phase === "start");
  return (
    <dialog
      ref={ref}
      aria-label="Alpine Ride"
      className={ui.game}
      onCancel={(e) => {
        e.preventDefault();
        if (game?.run.flight) game.scout("exit");
        else if (game && play) game.pause();
        else leave();
      }}
    >
      <div
        className={ui.hill}
        tabIndex={-1}
        ref={surface}
        role="application"
        aria-label="Ski trail. Steer with arrows or drag. Space jumps. P pauses."
      />
      {failed ? (
        <div className={ui.panel} role="alert">
          This device couldn’t draw the ride.
          <button className={ui.primary} onClick={close}>
            Back to terrain
          </button>
        </div>
      ) : (
        game &&
        (game.run.flight ? (
          <Flyover {...{ game, unit, locker }} />
        ) : play ? (
          <HUD {...{ game, unit }} />
        ) : (
          <Info {...{ game, unit, locker }} close={leave} />
        ))
      )}
    </dialog>
  );
}

export default function Ride(props: Props): React.ReactElement {
  const { user } = useAccount();
  return createPortal(
    <Active key={user?.binding || "guest"} {...props} binding={user?.binding} />,
    document.body,
  );
}
