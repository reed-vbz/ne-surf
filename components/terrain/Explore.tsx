"use client";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { Mountain } from "@/lib/mountains";
import { useUnit } from "@/lib/units";
import {
  ELEV_WORD,
  dayLabel,
  localDayKey,
  clockLabel,
  type ForecastDay,
  type Triple,
} from "../mountains/mountainData";
import Icon from "../feed/Icon";
import type { Camera, renderer } from "./render";
import type { Trails } from "./trails";
import type { Mesh } from "./mesh";
import { estimateAt } from "./elevation";
import "./explore.css";

type Props = { mountain: Mountain; days: ForecastDay[]; at: number; level?: number };
export default function Explore(props: Props) {
  const [open, setOpen] = useState(false);
  if (!props.days.length || props.mountain.id === "big-snow-american-dream-nj") return null;
  return (
    <>
      <button type="button" className="relief-open" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="layers" />
        Explore mountain in 3D
        <Icon name="expand" />
      </button>
      {open && createPortal(<Scene {...props} key={props.mountain.id} close={() => setOpen(false)} />, document.body)}
    </>
  );
}

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
function Scene({ mountain: m, days, at, level = 0, close }: Props & { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    pin = useRef<HTMLDivElement>(null),
    compass = useRef<HTMLDivElement>(null);
  const [elev, select] = useState(level),
    [date, change] = useState(() =>
      localDayKey(Number.isFinite(new Date(at).getTime()) && at ? at : Date.now(), m.tz),
    );
  const [state, status] = useState<"loading" | "ok" | "error">("loading");
  const [attempt, retry] = useState(0);
  const [trails, setTrails] = useState<Trails | null>(null);
  const [showRuns, show] = useState(true);
  const [run, choose] = useState("");
  const activeTrail = showRuns && state === "ok" && run ? trails?.choices.find(t => t.name === run) : undefined;
  const day = days.find((d) => d.date === date) ?? days[0];
  const metric = useUnit() === "m";
  const unit = metric ? "cm" : "in";
  const amount = (n: number) => String(Math.round(n * (metric ? 25.4 : 10)) / 10);
  const height = (n: number) =>
    Math.round(n * (metric ? 1 : 3.28084)).toLocaleString("en-US") + (metric ? " m" : " ft");
  const levels: Triple = [m.summit_m, m.mid_m, m.base_m];
  const [probe, setProbe] = useState<number | null>(null);
  const altitude = probe ?? levels[elev];
  const estimate = estimateAt(levels, day.newIn, altitude);
  const controls = useRef<{
    routes: (layer: HTMLCanvasElement | null) => void;
    move: (dx: number, dy: number, zoom: number, reset?: boolean) => void;
    update: (values: Triple, level: number, altitude: number) => void;
  } | null>(null);
  const drag = useRef(new Map<number, { x: number; y: number }>());
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    const before = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.documentElement.style.overflow = before;
    };
  }, []);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [day.date]);
  useEffect(() => {
    const el = canvas.current!,
      pointers = drag.current;
    let dead = false,
      request = 0,
      worker: Worker | undefined,
      gpu: ReturnType<typeof renderer> | undefined;
    let values: Triple = [0, 0, 0],
      index = 0,
      contour = m.summit_m;
    let from = [0, 0],
      to = [0, 0],
      offset = [0, 0],
      transition = 0;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stop = () => {
      worker?.terminate();
      cancelAnimationFrame(request);
      observer.disconnect();
      gpu?.destroy();
      gpu = undefined;
    };
    function failed() {
      if (dead) return;
      dead = true;
      clearTimeout(timeout);
      stop();
      status("error");
    }
    const timeout = setTimeout(failed, 11000);
    el.addEventListener("webglcontextlost", failed);
    let camera: Camera = { angle: 0, tilt: 0.51, zoom: 1 };
    const initial = { ...camera };
    const draw = () => {
      request = 0;
      if (!gpu || dead) return;
      try {
        const u = reduce ? 1 : Math.min(1, (performance.now() - transition) / 280);
        offset = to.map((target, i) => target + (from[i] - target) * (1 - u) ** 3);
        const p = gpu.draw(camera, values, index, offset, contour);
        if (u < 1) invalidate();
        const target = pin.current!;
        target.style.left = p.x * 100 + "%";
        target.style.top = p.y * 100 + "%";
        target.style.visibility = p.x > 0.06 && p.x < 0.94 && p.y > 0.07 && p.y < 0.94 ? "visible" : "hidden";
        compass.current!.style.transform = "rotate(" + camera.angle + "rad)";
      } catch {
        failed();
      }
    };
    const invalidate = () => {
      if (!request && gpu && !dead) request = requestAnimationFrame(draw);
    };
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      const ratio = Math.min(1.6, window.devicePixelRatio, Math.sqrt(850000 / (w * h)));
      el.width = Math.round(w * ratio);
      el.height = Math.round(h * ratio);
      invalidate();
    });
    controls.current = {
      routes: (layer) => {
        gpu?.setTrails(layer);
        invalidate();
      },
      update: (n, i, h) => {
        contour = h;
        values = n;
        if (gpu && index !== i) {
          from = offset;
          to = gpu.center(i);
          transition = performance.now();
        }
        index = i;
        invalidate();
      },
      move: (x, y, z, reset) => {
        camera = reset
          ? { ...initial }
          : {
              angle: camera.angle + x,
              tilt: clamp(camera.tilt + y, 0.19, 1.48),
              zoom: clamp(camera.zoom * z, 0.7, 1.95),
            };
        invalidate();
      },
    };
    Promise.all([import("./mesh"), import("./render")])
      .then(([{ frameFor }, { renderer, trailView }]) => {
        if (dead) return;
        const frame = frameFor(m);
        const view = trailView(m.id);
        initial.angle = view?.angle ?? frame.yaw;
        initial.zoom = view?.zoom ?? initial.zoom;
        initial.tilt = view?.tilt ?? initial.tilt;
        camera = { ...initial };
        worker = new Worker(new URL("./terrain.worker.ts", import.meta.url), { type: "module" });
        worker.onerror = failed;
        worker.onmessage = ({ data }: MessageEvent<Mesh | null>) => {
          if (dead) return;
          if (!data) return failed();
          worker?.terminate();
          try {
            gpu = renderer(el, data, frame, [m.summit_m, m.mid_m, m.base_m], view?.center);
            from = to = offset = gpu.center(index);
            clearTimeout(timeout);
            observer.observe(el);
            status("ok");
            invalidate();
          } catch {
            failed();
          }
        };
        worker.postMessage(frame);
      })
      .catch(failed);
    return () => {
      dead = true;
      clearTimeout(timeout);
      el.removeEventListener("webglcontextlost", failed);
      stop();
      controls.current = null;
      pointers.clear();
    };
  }, [m, attempt]);
  useEffect(() => {
    controls.current?.update(day.newIn, elev, altitude);
  }, [day, elev, altitude, m, attempt]);
  // Only fetch this ski area's routes once the terrain is usable.
  useEffect(() => {
    if (state !== "ok" || m.kind !== "ski") return;
    const controller = new AbortController();
    const { signal } = controller;
    import("./trails")
      .then(mod => signal.aborted ? null : mod.loadTrails(m, signal))
      .then(data => { if (!signal.aborted) setTrails(data); })
      .catch(() => { if (!signal.aborted) setTrails(null); });
    return () => controller.abort();
  }, [state, m]);
  useEffect(() => {
    if (!trails || state !== "ok") return;
    if (!showRuns) {
      controls.current?.routes(null);
      return;
    }
    let cancelled = false;
    import("./trails").then(({ trailLayer }) => {
      if (cancelled) return;
      const layer = trailLayer(trails, run);
      controls.current?.routes(layer);
      if (!layer) setTrails(null);
    }).catch(() => {
      if (cancelled) return;
      controls.current?.routes(null);
      setTrails(null);
    });
    return () => { cancelled = true; };
  }, [trails, showRuns, run, state]);
  const move = (x = 0, y = 0, z = 1, reset = false) => controls.current?.move(x, y, z, reset);
  return (
    <dialog
      className="relief"
      ref={modal}
      aria-label={m.name + " 3D snow forecast"}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="relief-container">
        <header>
          <div>
            <small>Snow forecast &nbsp; / &nbsp; {dayLabel(day.date)}</small>
            <h2>{m.name}</h2>
          </div>
          <button type="button" aria-label="Close terrain" onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        <div className="relief-stage" data-status={state}>
          <canvas
            ref={canvas}
            key={attempt}
            tabIndex={0}
            aria-label="Mountain terrain. Use arrows to rotate and tilt, plus or minus to zoom, Home to reset."
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            }}
            onLostPointerCapture={(e) => drag.current.delete(e.pointerId)}
            onPointerMove={(e) => {
              const prev = drag.current.get(e.pointerId);
              if (!prev) return;
              const other = [...drag.current.values()].find((p) => p !== prev);
              if (other) {
                const distance = Math.hypot(prev.x - other.x, prev.y - other.y);
                if (distance > 10) move(0, 0, Math.hypot(e.clientX - other.x, e.clientY - other.y) / distance);
              } else move((prev.x - e.clientX) * 0.007, (e.clientY - prev.y) * 0.005);
              prev.x = e.clientX;
              prev.y = e.clientY;
            }}
            onKeyDown={(e) => {
              switch (e.key) {
                case "ArrowLeft":
                  move(-0.16);
                  break;
                case "ArrowRight":
                  move(0.16);
                  break;
                case "ArrowUp":
                  move(0, 0.12);
                  break;
                case "ArrowDown":
                  move(0, -0.12);
                  break;
                case "+":
                case "=":
                  move(0, 0, 1.15);
                  break;
                case "-":
                  move(0, 0, 1 / 1.15);
                  break;
                case "Home":
                  move(0, 0, 1, true);
                  break;
                default:
                  return;
              }
              e.preventDefault();
            }}
          />
          {state !== "ok" && (
            <div className="relief-empty" role="status">
              {state === "loading" ? (
                "Loading terrain…"
              ) : (
                <>
                  Terrain unavailable. Forecast below.
                  <button
                    type="button"
                    onClick={() => {
                      setTrails(null);
                      status("loading");
                      retry((n) => n + 1);
                    }}
                  >
                    Retry terrain
                  </button>
                </>
              )}
            </div>
          )}
          <div className="relief-north" ref={compass} aria-hidden="true">
            N
          </div>
          <div className="relief-pin" hidden={probe !== null || !!activeTrail} ref={pin} aria-hidden="true">
            <span>{ELEV_WORD[elev]}</span>
          </div>
          {trails && state === "ok" && (
            <div className="relief-routes">
              <button type="button" aria-pressed={showRuns} onClick={() => show(!showRuns)}>
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M13 4H7a3 3 0 0 0 0 6h6a3 3 0 0 1 0 6H7" />
                  <circle cx="15" cy="4" r="2" /><circle cx="5" cy="16" r="2" />
                </svg>
                Trails
              </button>
              {showRuns && trails.choices.length > 0 && (
                <label>
                  <span>{run || "All trails"}</span>
                  <select value={run} aria-label="Highlight ski trail" onChange={e => choose(e.target.value)}>
                    <option value="">All trails</option>
                    {trails.choices.map(({ name, grade }) => (
                      <option value={name} key={name}>{name}{grade ? " · " + grade : ""}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          <div className="relief-controls">
            <button type="button" aria-label="Zoom in" onClick={() => move(0, 0, 1.2)}>
              +
            </button>
            <button type="button" aria-label="Zoom out" onClick={() => move(0, 0, 1 / 1.2)}>
              −
            </button>
            <button type="button" aria-label="Reset view" onClick={() => move(0, 0, 1, true)}>
              <Icon name="target" />
            </button>
          </div>
          {estimate !== null && state === "ok" && (
            <div className="relief-key">
              <small>New snow · {unit}</small>
              <i />
              <span>0</span>
              <span>{amount(3)}</span>
              <span>{amount(10)}+</span>
            </div>
          )}
        </div>
        <section>
          <div className="relief-caption">
            <small>
              {day.clippedStart || day.clippedEnd
                ? clockLabel(day.start, m.tz) + " – " + clockLabel(day.end, m.tz) + " local"
                : "Daily snow · local"}
            </small>
            {activeTrail ? (
              <span className="relief-grade">{activeTrail.grade || "Unrated"} · mapped</span>
            ) : (
              <span>{state === "ok" ? "Drag to rotate and tilt" : ""}</span>
            )}
          </div>
          <div className="relief-levels">
            {levels.map((h, i) => (
              <button
                type="button"
                key={i}
                aria-pressed={probe === null && elev === i}
                onClick={() => {
                  setProbe(null);
                  select(i);
                }}
              >
                <small>{ELEV_WORD[i]}</small>
                <strong>
                  {amount(day.newIn[i])} <span>{unit}</span>
                </strong>
                <span>{height(h)}</span>
              </button>
            ))}
          </div>
          {estimate !== null && (
            <label className="relief-probe">
              <span>Elevation</span>
              <input
                aria-label="Explore elevation"
                type="range"
                min={levels[2]}
                max={levels[0]}
                step={1}
                value={altitude}
                aria-valuetext={height(altitude) + ", about " + amount(estimate) + " " + unit + " of snow"}
                onChange={(e) => setProbe(e.target.valueAsNumber)}
              />
              <output>
                {height(altitude)} · ≈{amount(estimate)} {unit}
              </output>
            </label>
          )}
          <div className="relief-dates" aria-label="Forecast date">
            {days.map((d) => (
              <button
                type="button"
                key={d.date}
                ref={d === day ? selected : null}
                aria-pressed={d === day}
                onClick={() => change(d.date)}
              >
                <small>{dayLabel(d.date)}</small>
                <b>
                  {probe !== null ? "≈" : ""}
                  {amount(estimateAt(levels, d.newIn, altitude) ?? d.newIn[elev])} {unit}
                </b>
              </button>
            ))}
          </div>
          <p>
            {estimate === null ? "Shared elevations · no snow shading." : "Snow estimated between forecast points."}{" "}
            {trails && state === "ok" && (
              <>Mapped trails · no live status. <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OSM</a> · <a href="https://openskimap.org/" target="_blank" rel="noreferrer">OpenSkiMap</a> · </>
            )}
            <a href="/about#sources" target="_blank" rel="noreferrer">
              AWS terrain · Sources ↗
            </a>
          </p>
        </section>
      </div>
    </dialog>
  );
}
