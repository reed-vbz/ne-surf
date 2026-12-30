"use client";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { FieldView } from "@/lib/fieldClock";
import type { Unit } from "@/lib/units";
import { setUnit } from "@/lib/units";
import type { Place } from "../feed/model";
import { useStars } from "@/lib/stars";
import Icon from "../feed/Icon";
import { choices, layers, legend, type Paint, type Layer, type Toggles } from "./layers";
import type { Terrain } from "./assets";
import { kmBetween } from "@/lib/useLiveBuoys";

export type Panel = "layers" | "pick" | "receipt" | "detail" | "compare" | "sensors";
export const titles = {
  layers: "Layers & sensors",
  pick: "Find a place",
  receipt: "Forecast sources",
  detail: "Local readings",
  compare: "Compare nearby",
  sensors: "Sensors & cameras",
  explore: "Explore mountain",
};
export function Sheet({
  name,
  close,
  children,
}: {
  name: Panel | "explore";
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={"f-sheet f-" + name}
      ref={ref}
      aria-label={titles[name]}
      onCancel={close}
      onClick={(e) => {
        if (e.currentTarget === e.target) close();
      }}
    >
      <section>
        <header>
          <h2>{titles[name]}</h2>
          <button aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        <div className="f-scroll">{children}</div>
      </section>
    </dialog>
  );
}
const normalize = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
type PickProps = { places: Place[]; place: Place; choose: (p: Place) => void };
export function Pick({ places, place, choose }: PickProps) {
  const [query, search] = useState("");
  const [sport, change] = useState<"snow" | "surf" | "saved">(place.spot ? "surf" : "snow");
  const saved = useStars();
  const [size, more] = useState(44);
  // Distances and names do not change with each keypress. Keep the
  // nearest-first order and partition prefix matches without another sort.
  const candidates = useMemo(() => {
    const stars = new Set(saved);
    return places
      .filter((p) => (sport === "saved" ? stars.has(p.id) : sport === "surf" ? !!p.spot : !!p.mountain))
      .map((p) => ({
        p,
        name: normalize(p.name),
        words: normalize([p.name, p.region, p.id].join(" ")),
        distance: kmBetween(place, p),
        star: Number(stars.has(p.id)),
        hasPage: Number(!!p.mountain?.page),
      }))
      .sort((a, b) => b.star - a.star || b.hasPage - a.hasPage || a.distance - b.distance);
  }, [places, place, saved, sport]);
  const q = normalize(query).trim();
  const matches: Place[] = [],
    others: Place[] = [];
  for (const { name, words, p } of candidates) {
    if (!q || name.startsWith(q)) matches.push(p);
    else if (words.includes(q)) others.push(p);
  }
  const list = matches.concat(others);
  return (
    <>
      <div className="f-segment">
        {(["snow", "surf", "saved"] as const).map((n, i) => (
          <button
            key={n}
            aria-pressed={sport === n}
            onClick={() => {
              change(n);
              search("");
              more(44);
            }}
          >
            {["Mountains", "Breaks", "Saved"][i]}
          </button>
        ))}
      </div>
      <label className="f-query">
        <Icon name="find" />
        <input
          placeholder="Search name, region or state"
          type="search"
          aria-label="Search locations"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            more(44);
          }}
        />
      </label>
      <div className="f-kicker">
        {list.length} {list.length === 1 ? "place" : "places"}
      </div>
      {list.slice(0, size).map((p) => (
        <button key={p.id} className="f-row" aria-pressed={p.id === place.id} onClick={() => choose(p)}>
          <span>
            <Icon name={p.spot ? "Surf" : "peak"} />
            {p.name}
          </span>
          <small>{p.region}</small>
        </button>
      ))}
      {list.length > size && (
        <button className="f-action" onClick={() => more(size + 60)}>
          More locations <Icon name="down" />
        </button>
      )}
      {!list.length && (
        <p>{sport === "saved" && !q ? "Use the star beside a location to save it." : "No matching places."}</p>
      )}
    </>
  );
}
interface LayerProps {
  place: Place;
  view: FieldView;
  paint: Paint;
  unit: Unit;
  terrain: Terrain | null;
  met: boolean;
  snow: boolean;
  sea: boolean;
  spread: boolean;
  line: boolean;
  tracks: boolean;
  change: (patch: Partial<Paint>) => void;
  choose: (layer: Layer) => void;
  open: (panel: Panel) => void;
  reset: () => void;
  at: number;
}
export function Layers({
  place,
  view,
  paint,
  unit,
  terrain,
  met,
  snow,
  sea,
  spread,
  line,
  tracks,
  change,
  choose,
  open,
  reset,
  at,
}: LayerProps) {
  const surf = !!place.spot,
    three = view === "terrain",
    storm = view === "storm";
  const l = legend(paint.layer, unit);
  const supported = (name: Layer) =>
    ["type", "ice", "wind", "pressure"].includes(name)
      ? met
      : name === "line"
        ? line
        : ["snow", "rate"].includes(name)
          ? snow
          : ["sea", "period"].includes(name)
            ? sea
            : true;
  const toggle = (key: keyof Toggles, name: string, status?: string, disabled = false) => (
    <button
      className="f-row"
      role="switch"
      aria-checked={paint[key] && !disabled}
      disabled={disabled}
      onClick={() => change({ [key]: !paint[key] })}
    >
      <span>{name}</span>
      <small>
        {status}
        <i className="f-track" />
      </small>
    </button>
  );
  const t = place.spot ? "spot" : "m";
  const query = new URLSearchParams({
    map: "1",
    face: surf ? "surf" : "snow",
    extra: "1",
    [t]: place.id,
    t: new Date(at).toISOString(),
  });
  return (
    <>
      <div className="f-kicker">
        Displayed field <button onClick={reset}>Reset layers</button>
      </div>
      <div className="f-layer-list">
        {choices(surf, view).map((key) => (
          <button
            key={key}
            aria-pressed={paint.layer === key}
            disabled={!supported(key)}
            onClick={() => choose(key)}
          >
            <span>{layers[key].name}</span>
            {!supported(key) ? (
              <small>Unavailable</small>
            ) : (
              <i
                style={{
                  background: "linear-gradient(90deg," + layers[key].colors.map((c) => "#" + c).join(",") + ")",
                }}
              />
            )}
          </button>
        ))}
      </div>
      {three && !surf && paint.layer === "snow" && (
        <button
          className="f-row"
          role="switch"
          aria-checked={!!paint.tint}
          onClick={() => change({ tint: !paint.tint })}
        >
          <span>Snow shading</span>
          <small>
            By elevation
            <i className="f-track" />
          </small>
        </button>
      )}
      {l.id !== 6 && l.id !== 2 && (
        <label className="f-adjust">
          Minimum displayed{" "}
          <b>
            {l.digits(paint.threshold)} {l.units}
          </b>
          <input
            type="range"
            min={l.stops[0]}
            max={l.stops.at(-1)}
            step="any"
            value={paint.threshold}
            onChange={(e) =>
              change({
                threshold: Number(e.target.value),
                ...(three && !surf && paint.layer === "snow" && { tint: true }),
              })
            }
          />
        </label>
      )}
      <label className="f-adjust">
        Field opacity <b>{Math.round(paint.alpha * 100)}%</b>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={paint.alpha}
          onChange={(e) =>
            change({
              alpha: Number(e.target.value),
              ...(three && !surf && paint.layer === "snow" && { tint: true }),
            })
          }
        />
      </label>
      <div className="f-kicker">Overlays</div>
      {toggle("lines", storm ? "Contours & isobars" : "Contours")}
      {!three && toggle("places", surf ? "Break readings" : "Mountain readings")}
      {(storm || paint.layer === "pressure" || paint.layer === "wind" || (three && !surf)) &&
        toggle("winds", three ? "Wind arrows" : "Wind barbs", "GFS · 10 m", !met)}
      {surf && toggle("buoys", "Buoy observations", "≤ 3 hours")}
      {(storm || paint.layer === "pressure") && (
        <>
          {toggle("lows", "Pressure tracks", tracks ? "GFS" : "No tracked low", !tracks)}
          {toggle("spread", "Cross-track spread", spread ? "GEFS" : "Unavailable", !spread || !paint.lows)}
        </>
      )}
      {three && surf && toggle("waves", "Refracted swell trains", "Model", !sea)}
      {three && !surf && (
        <>
          <p>
            Alpine simulates winter. Aerial uses archive imagery. Snow shading interpolates the selected period’s
            forecast at summit, mid and base.
          </p>
          {!!terrain?.runs.length && toggle("trails", "Ski trails", terrain.runs.length + " segments")}
          {!!terrain?.lifts.length && toggle("lifts", "Lift lines", String(terrain.lifts.length))}
          {(!!terrain?.lifts.length || !!terrain?.runs.length) && (
            <p>Mapped routes only. Check operating status with the resort.</p>
          )}
          <div className="f-kicker">Elevation plane</div>
          <div className="f-segment">
            {(["off", "line", "ice"] as const).map((key, i) => (
              <button
                key={key}
                disabled={key === "ice" ? !met : key === "line" ? !line : false}
                aria-pressed={key === paint.plane}
                onClick={() => change({ plane: key })}
              >
                {["Off", "Rain / snow", "Freezing"][i]}
              </button>
            ))}
          </div>
        </>
      )}
      {three && (
        <label className="f-adjust">
          Vertical scale <b>{paint.lift}×</b>
          <input
            type="range"
            min={1}
            max={surf ? 45 : 3}
            step={surf ? 1 : 0.05}
            value={paint.lift}
            onChange={(e) => change({ lift: Number(e.target.value) })}
          />
        </label>
      )}
      <div className="f-kicker">Sources & tools</div>
      <button className="f-row" onClick={() => open("sensors")}>
        <span>
          <Icon name="cam" />
          {surf ? "Buoys & cameras" : "Mountain observations"}
        </span>
        <Icon name="next" />
      </button>
      <button className="f-row" onClick={() => open("receipt")}>
        <span>
          <Icon name="info" />
          Sources & timing
        </span>
        <Icon name="next" />
      </button>
      <a className="f-row" href={"/?" + query.toString()}>
        <span>
          <Icon name="layers" />
          {surf ? "Ocean charts & cameras" : "Ground depth & terrain map"}
        </span>
        <Icon name="next" />
      </a>
      <a className="f-row" href={"/?map=1&face=weather&" + t + "=" + place.id}>
        <span>
          <Icon name="Weather" />
          Weather & radar
        </span>
        <Icon name="next" />
      </a>
      <div className="f-kicker">Display units</div>
      <div className="f-segment">
        {(["ft", "m"] as const).map((u) => (
          <button key={u} aria-pressed={unit === u} onClick={() => setUnit(u)}>
            {u === "ft" ? "Feet / inches" : "Metres / cm"}
          </button>
        ))}
      </div>
    </>
  );
}
