import { useMemo, useState } from "react";
import type { Place } from "../feed/model";
import type { Unit } from "@/lib/units";
import type { SnowPoints } from "@/lib/snow";
import { mountainStyle } from "@/lib/forecastArt";
import { height, snowJump, snowTotal, STEPS } from "./model";

const levels = ["Summit", "Mid", "Base"] as const;
export type Level = 0 | 1 | 2;
type Inputs = {
  place: Place;
  places: Place[];
  stars: string[];
  snow: SnowPoints | null;
  times: number[];
  index: number;
  level: Level;
  unit: Unit;
  choose: (place: Place) => void;
};

// Build one path per mountain per model/level, leaving only the time cursor and
// readouts to update on scrub. Don't connect gaps in model coverage.
function Comparison({ place, places, stars, snow, times, index, level, unit, choose }: Inputs) {
  // Preserve row order when switching between peers, including the original
  // mountain when it's not saved. Re-anchor on selection from outside the list.
  const [anchor, setAnchor] = useState(place);
  const rows = useMemo(() => {
    const saved = places.filter((p) => p.mountain && stars.includes(p.id));
    const nearby = places
      .filter((p) => p.mountain && p.id !== anchor.id && !stars.includes(p.id))
      .sort((a, b) => distance(a) - distance(b));
    function distance(p: Place) {
      return (p.lat - anchor.lat) ** 2 + ((p.lon - anchor.lon) * Math.cos((anchor.lat * Math.PI) / 180)) ** 2;
    }
    const group = [anchor, ...saved.filter((p) => p.id !== anchor.id)];
    group.push(...nearby.slice(0, Math.max(0, 3 - group.length)));
    const data = group.map((p) => ({
      p,
      values: times.map((t) => snowTotal(snow, p.id, times[0], t, level)),
    }));
    const max = Math.max(0.1, ...data.map(({ values }) => Math.max(...values.map((v) => v ?? 0))));
    return data.map(({ p, values }) => {
      const path = values
        .map((n, i) =>
          n == null
            ? ""
            : (values[i - 1] == null ? "M" : "L") + (i * 96) / STEPS + " " + (26 - (24 * n) / max).toFixed(2),
        )
        .join(" ");
      return { p, values, path };
    });
  }, [places, anchor, stars, times, snow, level]);
  if (anchor.id !== place.id && !rows.some(({ p }) => p.id === place.id)) setAnchor(place);
  return (
    <div
      className="storm-peers"
      role="group"
      aria-label={levels[level] + " snow · saved and nearby mountains"}
    >
      {rows.map(({ p, values, path }) => (
        <button key={p.id} aria-pressed={p.id === place.id} onClick={() => choose(p)}>
          <span>
            {stars.includes(p.id) && <i aria-label="Saved">★ </i>}
            {p.name.replace(/ (Mountain Resort|Resort|Ski Area)$/, "")}
          </span>
          <svg viewBox="0 0 96 28" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 26H96 M0 14H96 M0 2H96" stroke="#354654" strokeDasharray="2 3" />
            <path
              d={path}
              stroke="var(--ice)"
              fill="none"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={"M" + (index * 96) / STEPS + " 0v28"}
              stroke="var(--orange)"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <b>{height(values[index], false, unit)}</b>
        </button>
      ))}
    </div>
  );
}

export function MountainControls(
  props: Inputs & {
    changeLevel: (level: Level) => void;
    seek: (i: number) => void;
    label: (t: number) => string;
    series: (number | null)[];
    weather: React.ReactNode;
  },
) {
  const [compare, setCompare] = useState(false);
  const { place, times, index, level, unit, snow, series, label, seek, changeLevel } = props;
  const m = place.mountain;
  if (!m) return null;
  const z = [m.summit_m, m.mid_m, m.base_m][level];
  const altitude = Math.round(unit === "ft" ? z / 0.3048 : z).toLocaleString("en-US") + " " + unit;
  const fraction = (m.summit_m - z) / Math.max(1, m.summit_m - m.base_m);
  const jump = snowJump(series);
  const target = jump && jump.kind !== "dry" ? jump : null;
  const threshold = unit === "ft" ? "First inch" : "First 2.54 cm";
  return (
    <>
      <div className={"storm-elevation" + (compare ? " comparing" : "")}>
        <div className="storm-profile">
          <div className="storm-ridge" style={mountainStyle(place.id, series[index])}>
            <div className="storm-reticle" style={{ top: 16 + 58 * fraction + "%" }}>
              <span>{altitude}</span>
            </div>
          </div>
          <div className="storm-amount">
            <small>{levels[level]} · New snow</small>
            <strong>{height(series[index], false, unit)}</strong>
          </div>
          {props.weather}
        </div>
        <Comparison {...props} />
      </div>
      <div className="storm-metrics storm-levels" role="group" aria-label="Forecast elevation">
        {levels.map((name, i) => (
          <button key={name} aria-pressed={level === i} onClick={() => changeLevel(i as Level)}>
            <small>{name}</small>
            <b>{height(snowTotal(snow, place.id, times[0], times[index], i as Level), false, unit)}</b>
          </button>
        ))}
      </div>
      <div className="storm-actions">
        {target ? (
          <button onClick={() => seek(target.index)}>
            {target.kind === "inch" ? threshold : "Peak total"} · {label(times[target.index])} ↗
          </button>
        ) : (
          <span>{jump ? "No new snow · 72h" : "Timing unavailable"}</span>
        )}
        <button aria-label="Compare mountains" aria-pressed={compare} onClick={() => setCompare(!compare)}>
          {compare ? "Close" : "Compare"}
        </button>
      </div>
    </>
  );
}
