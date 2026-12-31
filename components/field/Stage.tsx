"use client";

import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mountSurface, type Surfaces } from "./alpine/surface";
import type { Place } from "../feed/model";
import Icon from "../feed/Icon";
import { type Span } from "@/lib/fieldClock";
import type { Unit } from "@/lib/units";
import { createChart, type ChartProps } from "./engine";
import { legend, modes, spans } from "./layers";
import { elevationText } from "./series";
import { presets, coastal } from "./view";

type Props = Omit<ChartProps, "onBackup"> & {
  claimRide?: () => string | null;
  unit: Unit;
  span: Span;
  time: string;
  fieldStamp: string;
  isBusy: boolean;
  held: boolean;
  blended: boolean;
  error: string;
  changeSpan: (span: Span) => void;
  layers: () => void;
  changePreset: (n: number) => void;
  selectTrail: (name: string) => void;
  sources: () => void;
  retry: () => void;
};
type FieldProps = Props & { places: Place[]; at: number; paused: boolean };
export type StageProps = FieldProps & { pool: React.RefObject<Surfaces> };
const AlpineStage = lazy(() => import("./alpine/AlpineStage").catch(() => ({ default: ClassicStage })));

export default function Stage(props: FieldProps) {
  const pool = useRef<Surfaces>({});
  if (props.view === "terrain" && props.place.mountain) return <MountainStage key={props.place.id} {...props} pool={pool} />;
  return <ClassicStage {...props} pool={pool} />;
}

function MountainStage(props: StageProps) {
  const [reduced, fallback] = useState(false);
  if (reduced || (!props.terrain && props.error)) return <ClassicStage {...props} />;
  const wait = (
    <div className="f-stage" data-local="true" aria-busy="true">
      <span role="status" className="f-status">
        Loading terrain…
      </span>
    </div>
  );
  return (
    <Suspense fallback={wait}>
      <AlpineStage {...props} pending={wait} failed={() => fallback(true)} />
    </Suspense>
  );
}

function ClassicStage(props: StageProps) {
  const pool = props.pool;
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<ReturnType<typeof createChart> | null>(null);
  const [backup, onBackup] = useState(false);
  const { place, terrain, view, paint, span, unit, fieldStamp, time, changePreset } = props;
  const local = view === "terrain",
    surf = !!place.spot;
  const showSpan = !surf && (paint.layer === "snow" || local);
  const spec = legend(paint.layer, unit);
  const title = (paint.layer === "snow" ? modes[span] + " · " : "") + spec.name;
  const plane = paint.plane === "ice" ? props.slice.ice : props.slice.line;
  const trailOptions = useMemo(
    () =>
      [...new Map(terrain?.runs.filter((r) => r[0]).map(([name, d]) => [name, d]) ?? [])].sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    [terrain],
  );
  useLayoutEffect(() => {
    const host = ref.current!;
    const [symbols, motion] = host.querySelectorAll("canvas");
    const surface = mountSurface(host, pool, "map");
    chart.current = createChart(host, surface.canvas, symbols, motion);
    return () => {
      chart.current?.destroy();
      chart.current = null;
      surface.detach();
    };
  }, [pool]);
  useLayoutEffect(() => {
    chart.current?.update({ ...props, onBackup });
  }, [props]);
  const reset = () => chart.current?.reset();
  return (
    <div className="f-stage" ref={ref} data-local={local} data-held={props.held} aria-busy={props.isBusy}>
      <canvas
        className="f-ink"
        role="application"
        tabIndex={0}
        aria-label={
          (local ? (surf ? "Seafloor" : "Terrain") : "Forecast map") +
          " at " +
          place.name +
          ". Use arrows to " +
          (local ? "rotate and tilt" : "pan") +
          ", plus and minus to zoom, Home to reset."
        }
      />
      <canvas className="f-motion" aria-hidden="true" />
      <div className="f-overlay">
        <div className="f-toolbar" data-avoid>
          <button className="f-tool" onClick={props.layers} aria-label="Layers and sensors">
            <Icon name="layers" />
            Layers
            <Icon name="down" />
          </button>
          {showSpan && (
            <div className="f-segment" role="group" aria-label="Snowfall period">
              {spans.map((key) => (
                <button
                  key={key}
                  aria-pressed={key === span}
                  title={
                    {
                      day: "Local calendar day",
                      week: "Full 168 hours",
                      rolling: "24 hours after the cursor",
                      elapsed: "Start to cursor",
                    }[key]
                  }
                  onClick={() => props.changeSpan(key)}
                >
                  {modes[key]}
                </button>
              ))}
            </div>
          )}
          {surf && local && <span className="f-caption f-depth">{props.paint.lift}× depth</span>}
        </div>
        <div className="f-north" data-avoid aria-hidden="true">
          <div data-bearing>
            <b>N</b>
            <svg viewBox="0 0 16 28">
              <path d="M8 0 15 27 8 20 1 27Z" fill="currentColor" />
              <path d="M8 0 8 20 1 27Z" fill="#8faabe" />
            </svg>
          </div>
        </div>
        {local && !surf && terrain && (
          <div className="f-ridge-tools" data-avoid>
            {paint.plane !== "off" && plane != null && (
              <span className={"f-plane " + paint.plane}>
                {paint.plane === "ice" ? "Freezing" : "Rain / snow"} · {elevationText(plane, unit)}
              </span>
            )}
            {paint.trails && trailOptions.length > 0 && (
              <label className="f-trail">
                <select
                  value={paint.selectedTrail}
                  aria-label="Select ski trail"
                  onChange={(e) => props.selectTrail(e.target.value)}
                >
                  <option value="">All trails</option>
                  {trailOptions.map(([key, grade]) => (
                    <option key={key} value={key}>
                      {key}
                      {grade ? " · " + grade : ""}
                    </option>
                  ))}
                </select>
                <Icon name="down" />
              </label>
            )}
          </div>
        )}
        <div className="f-zoom" data-avoid>
          <button aria-label="Zoom in" onClick={() => chart.current?.adjust(1.4)}>
            <Icon name="plus" />
          </button>
          <button aria-label="Zoom out" onClick={() => chart.current?.adjust(1 / 1.4)}>
            <span>−</span>
          </button>
          <button aria-label="Recenter on selected location" onClick={reset}>
            <Icon name="target" />
          </button>
        </div>
        {(props.error || props.isBusy || backup) && (
          <div className={"f-status" + (props.error ? " is-error" : "")} data-avoid role="status">
            {props.error ? (
              <button onClick={props.retry}>{props.error} · Retry</button>
            ) : props.isBusy ? (
              <span>Loading {props.held ? "· showing " + time : local ? "relief" : title.toLowerCase()}…</span>
            ) : (
              <span>{local ? "Wireframe" : "Basic map"} · Reduced graphics</span>
            )}
          </div>
        )}
        <div className="f-bottom-tools" data-avoid>
          {(!local || paint.layer !== "snow") && !backup && (
            <button className="f-scale" aria-label={title + " legend. Edit layers"} onClick={props.layers}>
              <span>
                {title}
                {spec.units ? " · " + spec.units : ""}
              </span>
              <span>
                {spec.colors.map((color, i) => (
                  <span key={color} style={{ borderColor: "#" + color }}>
                    {spec.labels[i]}
                  </span>
                ))}
              </span>
            </button>
          )}
          {local && (
            <div className="f-segment f-pose" role="group" aria-label="Camera angle">
              {(surf ? coastal : presets).map((name, i) => (
                <button
                  key={name}
                  aria-pressed={props.preset === i}
                  onClick={() => {
                    if (i === props.preset && i !== 3) chart.current?.reset();
                    changePreset(i);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="f-credit">
          <button data-avoid onClick={props.sources} aria-label="Map data and attributions">
            {local ? (terrain?.source ?? "Relief") : "© OSM · AWS"}
            {local && !surf ? " · © OSM" : ""}
            {local && terrain?.source.includes("NOAA") ? "" : " · NOAA"}
          </button>
          {props.blended && (
            <a
              data-avoid
              data-credit="open-meteo"
              href="https://open-meteo.com/"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Weather data by Open-Meteo.com"
            >
              Open-Meteo
            </a>
          )}
          <span data-avoid>{local ? (surf ? "EGM2008" : paint.lift + "× · Est. snow") : fieldStamp || time}</span>
        </div>
      </div>
    </div>
  );
}
