import { useId, type CSSProperties } from "react";
import { area, curveMonotoneX, line } from "d3-shape";
import { tierFor, TIER_WORD } from "@/lib/colors";
import { faceLabel, heightLabel } from "@/lib/display";
import { M_TO_FT, compass } from "@/lib/fmt";
import { isDaylight } from "@/lib/forecast";
import type { Spot } from "@/lib/quality";
import { dayWord, hourWord } from "@/lib/report";
import { availableHour, chartColumns, hasSurf } from "@/lib/surfOutlook";
import { energyLabel, type SwellHour } from "@/lib/swellEnergy";
import type { Unit } from "@/lib/units";
import type { Layers, Metric } from "./SwellTimeline";
import { WindArrow } from "./SurfOutlook";
import s from "./timeline.module.css";

type Value = number | undefined;
type Props = {
  spot: Spot;
  hours: SwellHour[];
  index: number;
  metric: Metric;
  unit: Unit;
  layers: Layers;
  onPickTime: (t: number) => void;
};

const center = (i: number, n: number) => (i + .5) * 100 / n;
const speed = (v: Value) => v == null ? "—" : Math.round(v);
const valid = (v: Value): v is number => v != null && Number.isFinite(v);

function Profile({ values, bars, index, tide, mini }: {
  values: Value[]; bars?: Value[]; index: number; tide?: boolean; mini?: boolean;
}) {
  const id = useId();
  const width = values.length * 24;
  const x = (_: Value, i: number) => 12 + i * 24;
  const low = Math.min(0, ...values.filter(valid));
  const high = Math.max(0, ...values.filter(valid));
  const maxBar = Math.max(0, ...(bars?.filter(valid) ?? []));
  const y = (v?: number) => 93 - 84 * ((v ?? 0) - low) / (high - low || 1);
  const shape = line<Value>().defined(valid).x(x).y(y).curve(curveMonotoneX);
  const shade = area<Value>().defined(valid).x(x).y0(100).y1(y).curve(curveMonotoneX);
  return <div className={mini ? s.mini : s.profile}>
    <svg aria-hidden="true" viewBox={"0 0 " + width + " 100"} preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={tide ? "#81c9fb" : "#78bfff"} stopOpacity={tide ? ".36" : ".98"} />
          <stop offset="1" stopColor="#3f7bb3" stopOpacity={tide ? ".08" : ".25"} />
        </linearGradient>
      </defs>
      {(mini ? [50] : [10, 38, 66, 94]).map(v => <path key={v} d={"M0 " + v + "h" + width}
        stroke="#7798af" opacity=".25" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />)}
      {tide && <path d={shade(values) ?? ""} fill={"url(#" + id + ")"} />}
      {tide && low < 0 && <path d={"M0 " + y(0) + "h" + width} stroke="#92aeba" opacity=".68" vectorEffect="non-scaling-stroke" />}
      {bars?.map((v, i) => {
        if (!valid(v)) return null;
        const h = Math.max(1, 85 * v / (maxBar || 1));
        return <rect key={i} x={x(v, i)-10.5} width="21" height={h} y={100-h} rx="3" ry="2.7"
          fill={"url(#" + id + ")"} opacity={i === index ? 1 : .8} />;
      })}
      <path d={shape(values) ?? ""} stroke={tide ? "#90d2ff" : "#eef7ff"} strokeWidth={mini ? 1.5 : 2}
        strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
    {values.map((v,i) => valid(v) && <i key={i} data-current={i === index || undefined}
      style={{ left: center(i, values.length) + "%", top: y(v) + "%" }} />)}
  </div>;
}

function speak(h: SwellHour, unit: Unit) {
  const w = h.point?.cond.wind, tide = h.point?.cond.tide;
  return [dayWord(h.t), hourWord(h.t) + " ET",
    hasSurf(h.point) ? faceLabel(h.point.result.face_ft, unit) + " " + TIER_WORD[tierFor(h.point.result.score)] : "No surf reading",
    energyLabel(h.energy?.kj),
    w && (speed(w.speed_kts) + " knots from " + compass(w.dir_from_deg)),
    w?.gust_kts != null && ("gusts " + speed(w.gust_kts)),
    tide && ("tide " + heightLabel(tide.height_m * M_TO_FT, unit))].filter(Boolean).join(", ");
}

export default function HourlyPlot({ hours, index, metric, unit, spot, layers, onPickTime }: Props) {
  const n = hours.length;
  const overview = metric === "Overview", windView = metric === "Wind", tideView = metric === "Tide";
  const winds = hours.map(h => h.point?.cond.wind);
  const gusts = winds.map(w => w?.gust_kts);
  const hasGust = gusts.some(valid);
  const tides = hours.map(h => h.point?.cond.tide?.height_m);
  const hasTide = tides.some(valid);
  const showWind = windView || (overview && layers.wind);
  const showTide = overview && layers.tide && hasTide;
  const bars = windView ? winds.map(w => w?.speed_kts) : hours.map(h => h.energy?.kj);
  const trace = windView ? gusts : tideView ? tides : hours.map(h => overview
    ? hasSurf(h.point) ? h.point.result.face_ft : undefined : h.energy?.hs);
  const data = tideView ? tides : bars;
  const wideNumbers = data.some(v => valid(v) && v >= 1000);
  const sparse = chartColumns(n, wideNumbers ? 5 : 6);
  const dense = chartColumns(n, wideNumbers ? 10 : 12);
  const cols = Array.from(new Set([...sparse, ...dense]));
  const density = (i: number) => !sparse.includes(i) ? s.dense : !dense.includes(i) ? s.sparse : "";
  const range = trace.filter(valid);
  const high = Math.max(0, ...range), low = Math.min(0, ...range);
  const scale = (v: number) => windView ? Math.round(v) : heightLabel(overview ? v : v * M_TO_FT, unit).split(" ")[0];
  // The dense layout uses the same time scale and cursor. Phone labels
  // stay legible even when the forecast includes the two 1 AMs in November.
  const clock = (i: number) => hourWord(hours[i].t).replace(" ", "").toLowerCase();
  const tideValue = (i: number) => valid(tides[i]) ? heightLabel(tides[i]! * M_TO_FT, unit).split(" ")[0] : "—";
  // Give the selected hour its own column in every row. Suppress only
  // overlapping ticks so the rest of the chart stays put while scrubbing.
  const row = (label: string, reading: (i: number) => React.ReactNode, cls = "") =>
    <div className={s.row + " " + cls}>
      <b>{label}</b>
      {cols.map(i => <span key={i} className={density(i)}
        data-near={Math.abs(i-index) / n < .15 || undefined}
        data-close={Math.abs(i-index) / n < .067 || undefined}
        style={{ left: center(i,n) + "%" }}>{reading(i)}</span>)}
      <span className={s.selected}>{reading(index)}</span>
    </div>;
  const absent = !data.some(valid) && !trace.some(valid);
  return <div className={s.plot} style={{ "--slot": 100 / n + "%", "--at": center(index,n) + "%" } as CSSProperties}>
    <div className={s.graph} aria-hidden="true">
      {layers.night && hours.map(({t},i) => !isDaylight(t,spot.location)
        ? <i className={s.night} key={t} style={{ left: 100 * i / n + "%" }} /> : null)}
      {row("ET", clock, s.hours)}
      <div className={s.main}>
        {range.length > 0 && high > low && <span className={s.scale}>
          <span>{scale(high)}</span><span>{scale(low)}</span>
        </span>}
        <Profile values={trace} bars={tideView ? undefined : bars} tide={tideView} index={index} />
        {absent && <em>No {metric.toLowerCase()} data</em>}
      </div>
      {!windView && row(tideView ? unit : "kJ", i => tideView ? tideValue(i) : energyLabel(bars[i]).split(" ")[0], s.primary)}
      <div className={s.grades}>
        {hours.map(({point,t}) => <i key={t} data-grade={hasSurf(point) ? tierFor(point.result.score) : undefined} />)}
      </div>
      {showWind && <>
        {row("Wind", i => {
          const w = winds[i];
          return w ? <WindArrow from={w.dir_from_deg} /> : "—";
        },s.arrows)}
        {row("kt", i => speed(winds[i]?.speed_kts),s.primary)}
        {hasGust && (windView || layers.gust) && row("Gust", i => speed(gusts[i]), s.gust)}
      </>}
      {showTide && <div className={s.tides}>
        <span className={s.scale}>Tide</span>
        <Profile values={tides} index={index} tide mini />
        {row(unit, tideValue)}
      </div>}
      <span className={s.sight} />
    </div>
    {n > 1 && <input type="range" min={0} max={n-1} step={1} value={index} aria-label="Swell forecast hour"
      aria-valuetext={speak(hours[index], unit)}
      onChange={e => {
        const i = availableHour(hours, index, e.currentTarget.valueAsNumber);
        if (i !== index) onPickTime(hours[i].t);
      }} />}
  </div>;
}
