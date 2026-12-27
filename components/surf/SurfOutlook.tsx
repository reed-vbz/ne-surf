"use client";

import { useEffect, useId, useMemo, useRef, type CSSProperties } from "react";
import { area, curveMonotoneX, line } from "d3-shape";
import { tierFor, TIER_WORD } from "@/lib/colors";
import { faceLabel } from "@/lib/display";
import { dayKeyOf, type ForecastPoint } from "@/lib/forecast";
import { compass } from "@/lib/fmt";
import { dayWord, hourWord } from "@/lib/report";
import { assessWind, type Spot } from "@/lib/quality";
import { energyLabel } from "@/lib/swellEnergy";
import { bestSurfDay, faceSpan, hasSurf, surfDay, type SurfDay } from "@/lib/surfOutlook";
import type { Unit } from "@/lib/units";
import Icon from "../feed/Icon";
import css from "./outlook.module.css";

const longDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long", month: "short", day: "numeric" });
type Day = ReturnType<typeof surfDay>;
type Props = {
  spot: Spot;
  groups: SurfDay[];
  from: number;
  time: number;
  unit: Unit;
  onPick: (t: number) => void;
};

export function WindArrow({ from }: { from: number }) {
  return <svg viewBox="0 0 20 20" aria-hidden="true" width="16" height="16" style={{ transform: "rotate(" + (from + 180) + "deg)" }}>
    <path d="M10 2 16 10H11.6V18H8.4V10H4Z" fill="currentColor" />
  </svg>;
}

function periods(d: Day) {
  return d.night ? [undefined, d.pick, undefined] : d.periods;
}

/** A single continuous face-height scale behind the whole scrollable strip. */
function Ribbon({ days }: { days: Day[] }) {
  const id = useId();
  // A night-only card has one reading centred in its column. Exclude
  // the unused dayparts from the geometry without filling missing readings.
  const samples = days.flatMap((d,i) => d.night ?
    [{ p: d.pick, x: i * 120 + 60 }] : d.periods.map((p,j) => ({ p, x: i * 120 + j * 40 + 20 })));
  const width = days.length * 120;
  const data = [{ p: samples[0].p, x: 0 }, ...samples, { p: samples.at(-1)?.p, x: width }];
  const max = Math.max(2, ...samples.map(({p}) => hasSurf(p) ? p.result.face_ft : 0));
  type Sample = typeof data[number];
  const defined = (v: Sample) => hasSurf(v.p);
  const x = (v: Sample) => v.x;
  const y = (v: Sample) => 36 - 32 * (v.p?.result.face_ft ?? 0) / max;
  const fill = area<Sample>().defined(defined).x(x).y0(78).y1(y).curve(curveMonotoneX);
  const trace = line<Sample>().defined(defined).x(x).y(y).curve(curveMonotoneX);
  return (
    <svg aria-hidden="true" className={css.ribbon} viewBox={"0 0 " + width + " 78"} preserveAspectRatio="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="78" gradientUnits="userSpaceOnUse">
          <stop stopColor="#73c4ff" stopOpacity=".55" />
          <stop offset=".62" stopColor="#377eb1" stopOpacity=".29" />
          <stop offset="1" stopColor="#244565" stopOpacity=".08" />
        </linearGradient>
      </defs>
      <path d={fill(data) ?? ""} fill={"url(#" + id + ")"} />
      <path d={trace(data) ?? ""} stroke="#91d3ff" strokeWidth="1.45" vectorEffect="non-scaling-stroke" fill="none" />
      {data.map((v, i) => i > 0 && i < data.length - 1 && defined(v) && !defined(data[i-1]) && !defined(data[i+1]) ?
        <circle key={i} cx={v.x} cy={y(v)} r="2" fill="#91d3ff" /> : null)}
    </svg>
  );
}

function description(p?: ForecastPoint) {
  if (!p) return "No forecast";
  const w = p.cond.wind;
  return [
    hourWord(Date.parse(p.valid_time)),
    hasSurf(p) ? TIER_WORD[tierFor(p.result.score)] : "Surf unavailable",
    w ? Math.round(w.speed_kts) + " kt from " + compass(w.dir_from_deg) : "Wind unavailable",
  ].join(" · ");
}

function WindowNote({ d, spot, unit, onPick }: { d: Day; spot: Spot; unit: Unit; onPick: Props["onPick"] }) {
  const p = d.pick;
  const when = Date.parse(p.valid_time);
  if (!hasSurf(p)) return <p className={css.note}>No surf reading for this window.</p>;
  const w = p.cond.wind, train = p.result.dominant;
  const start = d.valid[0], end = d.valid.at(-1);
  const diff = end ? end.result.face_ft - start.result.face_ft : 0;
  const trend = Math.abs(diff) >= .75 && end ? "Surf " + (diff > 0 ? "builds" : "eases") + " from " +
    faceLabel(start.result.face_ft,unit).replace("~","").toLowerCase() + " to " +
    faceLabel(end.result.face_ft,unit).replace("~","").toLowerCase() + ". " : "";
  const type = p.cond.combinedSea ? "combined sea" : train?.kind === "windsea" ? "wind sea" : "swell";
  const swell = train ? Math.round(train.tp) + "s " + compass(train.dp) + " " + type : "";
  const wind = assessWind(spot,w).label;
  const breeze = !w ? "" : wind === "glassy" ? "light winds" :
    Math.round(w.speed_kts) + " kt " + (wind === "cross" ? "cross-shore" : wind) + " wind from the " + compass(w.dir_from_deg);
  const outlook = [swell, breeze].filter(Boolean).join(" with ");
  return <div className={css.note}>
    <button type="button" onClick={() => onPick(when)}>
      <span>{d.night ? "Night window" : "Best daylight"}</span>
      <strong>{dayWord(when).split(" ")[0]} {hourWord(when)} · {faceLabel(p.result.face_ft, unit)}</strong>
      <Icon name="next" />
    </button>
    {(trend || outlook) && <p>{trend}{outlook && outlook[0].toUpperCase() + outlook.slice(1) + "."}</p>}
  </div>;
}

export default function SurfOutlook({ groups, spot, time, from, unit, onPick }: Props) {
  const strip = useRef<HTMLDivElement>(null);
  const days = useMemo(() => groups.map(d => surfDay(spot, d, from)), [groups, spot, from]);
  const best = useMemo(() => bestSurfDay(days, from), [days, from]);
  const chosenDay = dayKeyOf(time);
  const selected = days.find(d => d.day === chosenDay);
  const active = selected?.day;
  const today = dayKeyOf(from);
  useEffect(() => {
    const rail = strip.current;
    const cell = rail?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!rail || !cell) return;
    const left = cell.getBoundingClientRect().left - rail.getBoundingClientRect().left;
    if (left < -1 || left + cell.offsetWidth > rail.clientWidth + 1) {
      rail.scrollLeft += left - (rail.clientWidth - cell.offsetWidth) / 2;
    }
  }, [active, spot.id, days.length]);
  if (!days.length) return null;
  return <div className={css.outlook}>
    <div className={css.head}>
      <h2>Surf forecast</h2>
      {best && <button type="button" className={css.best} onClick={() => onPick(Date.parse(best.pick.valid_time))}>
        <Icon name="Saved" /> Best · {dayWord(Date.parse(best.pick.valid_time)).split(" ")[0]} {hourWord(Date.parse(best.pick.valid_time))}
        <Icon name="next" />
      </button>}
    </div>
    <div className={css.scroll} ref={strip} role="group" aria-label="Daily surf forecast">
      <div className={css.track} style={{ "--count": days.length } as CSSProperties}>
        <Ribbon days={days} />
        {days.map(d => {
          const t = Date.parse(d.pick.valid_time);
          const name = d.day === today ? (d.night ? "Tonight" : "Today") : dayWord(t);
          const size = faceSpan(d.low, d.high, unit);
          const suffix = size !== "Flat" && size !== "—" ? unit : "";
          const energy = energyLabel(d.energy?.kj);
          const slots = periods(d);
          const caption = [longDate.format(t), d === best ? "Best of the week" : "",
            d.night ? "Night" : "Daylight", size + " " + suffix, energy + " at " + hourWord(t),
            ...slots.filter(Boolean).map(description)].filter(Boolean).join(", ");
          return <button key={d.day} type="button" className={css.day} aria-pressed={d === selected}
            aria-label={caption} title={caption} onClick={() => onPick(t)}>
            <span className={css.date}>{d === best && <Icon name="Saved" />}{name}</span>
            <strong data-long={size.length > 5 || undefined}>{size}{suffix && <small>{suffix}</small>}</strong>
            <span className={css.kj}>{energy}</span>
            {d.energy && <time className={css.when} dateTime={d.pick.valid_time}>{hourWord(t)}</time>}
            <span className={css.periods} aria-hidden="true">
              {slots.map((p, i) => <span key={i} data-grade={hasSurf(p) ? tierFor(p.result.score) : undefined} title={description(p)}>
                {p?.cond.wind ? <WindArrow from={p.cond.wind.dir_from_deg} /> : "·"}
              </span>)}
            </span>
          </button>;
        })}
      </div>
    </div>
    <div className={css.guide}>
      <span>Wind · AM / Mid / PM</span>
      <span data-grade="poor">Poor</span><span data-grade="moderate">Fair</span><span data-grade="green">Good</span>
    </div>
    {selected && <WindowNote d={selected} spot={spot} unit={unit} onPick={onPick} />}
  </div>;
}
