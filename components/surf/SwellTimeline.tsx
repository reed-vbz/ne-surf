import { useId, useState } from "react";
import { tierFor, TIER_WORD } from "@/lib/colors";
import { heightNumber, heightLabel } from "@/lib/display";
import { compass, M_TO_FT } from "@/lib/fmt";
import { platform } from "@/lib/platform";
import { assessWind, type Spot } from "@/lib/quality";
import { dayWord, hourWord } from "@/lib/report";
import { hasSurf } from "@/lib/surfOutlook";
import { energyLabel, type SwellHour } from "@/lib/swellEnergy";
import type { Unit } from "@/lib/units";
import Icon from "../feed/Icon";
import { WindArrow } from "./SurfOutlook";
import HourlyPlot from "./HourlyPlot";
import css from "./swell.module.css";
import s from "./timeline.module.css";

const metrics = ["Overview", "Swell", "Wind", "Tide"] as const;
export type Metric = typeof metrics[number];

export function EnergyPreview({ hours, index }: { hours: SwellHour[]; index: number }) {
  const high = Math.max(1, ...hours.map(h => h.energy?.kj ?? 0));
  return (
    <svg className={css.spark} viewBox="0 0 200 36" preserveAspectRatio="none">
      {hours.map(({ t, energy }, i) => {
        if (!energy) return null;
        const h = Math.max(1, 36 * energy.kj / high);
        return <rect key={t} x={200 * (i + 0.12) / hours.length} y={36 - h}
          width={Math.min(14, 152 / hours.length)} height={h} rx="1.3" fill={i === index ? "var(--orange)" : "currentColor"} />;
      })}
    </svg>
  );
}

type Props = {
  spot: Spot;
  hours: SwellHour[];
  index: number;
  metric: Metric;
  unit: Unit;
  onPickTime: (t: number) => void;
  onMetric: (metric: Metric) => void;
};
const preference = "ne-surf-hourly-layers-v1";
const options = { wind: "Wind", gust: "Gusts", tide: "Tide", night: "Night shading" };
const layerKeys = Object.keys(options) as (keyof typeof options)[];
export type Layers = Record<keyof typeof options, boolean>;
const defaults: Layers = { wind: true, gust: true, tide: true, night: true };

function readLayers(): Layers {
  const layers = { ...defaults };
  try {
    const p = JSON.parse(platform.preferences.get(preference) ?? "{}");
    for (const k of layerKeys) if (typeof p?.[k] === "boolean") layers[k] = p[k];
  } catch { /* A damaged local preference should not hide the forecast. */ }
  return layers;
}

function Summary({ current, spot, unit }: { current: SwellHour; spot: Spot; unit: Unit }) {
  const p = current.point;
  const w = p?.cond.wind, tide = p?.cond.tide;
  const grade = hasSurf(p) ? tierFor(p.result.score) : null;
  return <div className={s.summary}>
    <div className={s.size}>
      {hasSurf(p) ? p.result.face_ft < .5 ? "Flat" : <>{heightNumber(p.result.face_ft, unit)}<small>{unit}</small></> : "—"}
      {grade && <span data-grade={grade}>{TIER_WORD[grade]} · {p?.result.score}/100</span>}
    </div>
    <div className={s.readings}>
      <div>
        {w ? <><WindArrow from={w.dir_from_deg} />
          <strong>{Math.round(w.speed_kts)} kt {compass(w.dir_from_deg)}</strong>
          <span>{assessWind(spot,w).label}</span></> : <span>Wind unavailable</span>}
      </div>
      {w?.gust_kts != null && <div className={s.gustNote}>Gusts to {Math.round(w.gust_kts)} kt</div>}
      <div>
        <Icon name="tide" />
        {tide ? <><strong>{heightLabel(tide.height_m * M_TO_FT, unit)}</strong>
          <span>{tide.phase === "any" ? "tide" : tide.phase}</span></> : <span>Tide unavailable</span>}
      </div>
    </div>
  </div>;
}

export default function SwellTimeline({ hours, index, spot, metric, unit, onPickTime, onMetric }: Props) {
  const id = useId();
  const [custom, customize] = useState(false);
  const [layers, setLayers] = useState(readLayers);
  const current = hours[index];
  const high = Math.max(...hours.map(h => h.energy?.kj ?? 0));
  const peak = hours.find(h => h.energy?.kj === high);
  const wind = metric === "Wind", tide = metric === "Tide", swell = metric === "Swell";
  const gust = hours.some(h => h.point?.cond.wind?.gust_kts != null);
  const today = dayWord(hours[0].t);
  const lineLabel = tide ? "Tide · " + unit : wind ? (gust ? "Gusts" : null) : swell ? "Offshore · " + unit : "Surf · " + unit;
  return (
    <div className={s.timeline}>
      <Summary current={current} unit={unit} spot={spot} />
      <div className={s.tabs} role="group" aria-label="Hourly chart">
        {metrics.map(m => <button key={m} type="button" aria-pressed={m === metric}
          onClick={() => { customize(false); onMetric(m); }}>{m}</button>)}
        <button type="button" aria-label="Customize forecast" aria-expanded={custom} aria-controls={id}
          onClick={() => { if (!custom) onMetric("Overview"); customize(!custom); }}><Icon name="adjust" /></button>
      </div>
      <div id={id} hidden={!custom}>
        <div className={s.options}>
          <span>Overview layers</span>
          {layerKeys.map(k => <button type="button" key={k} disabled={k === "gust" && !layers.wind}
            aria-pressed={layers[k] && (k !== "gust" || layers.wind)}
            onClick={() => {
              const next = { ...layers, [k]: !layers[k] };
              setLayers(next);
              platform.preferences.set(preference, JSON.stringify(next));
            }}>{options[k]}</button>)}
        </div>
      </div>
      <div className={s.legend}>
        {!tide && <span className={s.barKey}>{wind ? "Wind · kt" : "Energy"}</span>}
        {lineLabel && <span className={s.lineKey}>{lineLabel}</span>}
        {swell && current.energy ? <strong>{heightLabel(current.energy.hs * M_TO_FT, unit)}</strong>
          : metric === "Overview" && peak && high > 0 && hours.some(h => h.energy && h.energy.kj < high) ?
            <button type="button" title={energyLabel(high)} onClick={() => onPickTime(peak.t)}>
              Peak kJ · {dayWord(peak.t) !== today ? dayWord(peak.t).split(" ")[0] + " " : ""}{hourWord(peak.t)} <Icon name="next" />
            </button> : null}
      </div>
      <HourlyPlot hours={hours} index={index} metric={metric} unit={unit} spot={spot} layers={layers} onPickTime={onPickTime} />
    </div>
  );
}
