"use client";

import { useId, useMemo, useRef, useState } from "react";
import { byDay, dayKeyOf, type ForecastPoint } from "@/lib/forecast";
import { HOUR_MS } from "@/lib/faces";
import type { SurfDay } from "@/lib/surfOutlook";
import type { Spot } from "@/lib/quality";
import type { Unit } from "@/lib/units";
import { dayWord, hourWord } from "@/lib/report";
import { energyLabel, swellHours } from "@/lib/swellEnergy";
import Icon from "../feed/Icon";
import SurfOutlook from "./SurfOutlook";
import SwellSources from "./SwellSources";
import SwellTimeline, { EnergyPreview, type Metric } from "./SwellTimeline";
import css from "./swell.module.css";

/** The day buttons, hero shortcuts and disclosure open the same instrument. */
export function useSwellPanel(spotId?: string, initiallyOpen = false) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<{ spotId?: string; metric: Metric } | null>(
    initiallyOpen ? { spotId, metric: "Overview" } : null,
  );
  const metric = view && view.spotId === spotId ? view.metric : null;
  function show(next: Metric, jump: "hero" | "day" | "inline" = "inline") {
    setView({ spotId, metric: next });
    requestAnimationFrame(() => {
      const button = trigger.current;
      if (!button) return;
      if (jump === "hero") button.focus({ preventScroll: true });
      // Keep a day selector on screen when possible, without yanking a
      // scrolled map drawer or repeatedly scrolling a tab that's in view.
      if (jump === "day") {
        const rail = button.parentElement?.previousElementSibling;
        if (rail && button.getBoundingClientRect().top > window.innerHeight * .48) {
          rail.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
        }
        return;
      }
      if (jump !== "hero" && (metric !== null || button.getBoundingClientRect().top < window.innerHeight * .48)) return;
      button.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    });
  }
  function close() {
    setView(null);
    trigger.current?.focus({ preventScroll: true });
  }
  return { id, trigger, metric, show, close };
}

type Props = {
  spot: Spot;
  points: readonly ForecastPoint[];
  time: number;
  start: number;
  end: number;
  unit: Unit;
  onPickTime: (t: number) => void;
  panel: ReturnType<typeof useSwellPanel>;
};

/** Both map panels use their existing report clock. Keep one local day on screen. */
export function MapSwell({ points, time, spot, weekFrom, groups, ...props }:
  Omit<Props, "start" | "end" | "panel"> & { weekFrom?: number; groups?: SurfDay[] }) {
  const panel = useSwellPanel(spot.id);
  const day = dayKeyOf(time);
  const from = weekFrom == null ? null : Math.floor(weekFrom / HOUR_MS) * HOUR_MS;
  const week = useMemo(() => {
    if (from == null || groups) return groups;
    const today = dayKeyOf(from);
    return byDay([...points], spot.location, from).filter(d => d.day >= today).slice(0, 7);
  }, [from, groups, points, spot]);
  const visible = useMemo(() => week?.find(d => d.day === day)?.points ??
    points.filter(p => dayKeyOf(p.valid_time) === day), [week, points, day]);
  if (!visible.length) return null;
  return <>
    {week && from != null && <SurfOutlook groups={week} spot={spot} time={time} from={from} unit={props.unit}
      onPick={t => { props.onPickTime(t); panel.show(panel.metric ?? "Overview", "day"); }} />}
    <SwellExplorer {...props} panel={panel} time={time} spot={spot} points={visible}
      start={Date.parse(visible[0].valid_time)} end={Date.parse(visible.at(-1)!.valid_time)} />
  </>;
}

export default function SwellExplorer({ spot, points, time, start, end, unit, onPickTime, panel }: Props) {
  const hours = useMemo(() => swellHours(spot, points, start, end), [spot, points, start, end]);
  const index = hours.findIndex(h => h.t === time);
  const current = hours[index];
  const { id, trigger, metric, show, close } = panel;
  const open = metric !== null;
  if (!current) return null;
  return (
    <div className={css.root} onKeyDown={e => {
      if (open && e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    }}>
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={id}
        className={css.toggle} onClick={() => open ? close() : show("Overview")}>
        <span className={css.label}>
          <strong>Swell energy</strong>
          <span>{dayWord(time)} · {hourWord(time)} ET</span>
        </span>
        <span className={css.preview} aria-hidden="true">
          {!open && <EnergyPreview hours={hours} index={index} />}
        </span>
        <span className={css.total}>{energyLabel(current.energy?.kj)}</span>
        <Icon name="down" />
      </button>
      <div id={id} hidden={!open}>
        {metric && <div className={css.body}>
          <SwellTimeline spot={spot} hours={hours} index={index} unit={unit} onPickTime={onPickTime}
            metric={metric} onMetric={show} />
          {current.energy?.sources.length ? (
            <SwellSources key={time} energy={current.energy} unit={unit} spot={spot} />
          ) : (
            <p className={css.empty}>{current.energy ? "No swell or wind sea forecast for this hour." : "No wave reading for this hour."}</p>
          )}
          <details className={css.info}>
            <summary><Icon name="info" /> How to read this forecast</summary>
            <p>Compare hours at {spot.name}. Energy estimates how much reaches one metre of wave crest in 10 seconds.
              Larger, longer-period waves carry more. The angle to this break and shelter from land reduce each contribution.</p>
            <p>We estimate each system at 0.42 × height² (metres) × peak period (seconds) in kW per metre, then apply exposure and the 10-second window.
              Small contributions are rounded only after adding them.</p>
            <p>The daily range covers the forecast surf faces during remaining daylight or, after sunset, the remaining night.
              Daily kJ is the reading for the featured hour. Arrows point downwind. The three bands show morning, midday
              and afternoon quality. A gap means the forecast is unavailable for that period.</p>
            <p>Drag across the hourly chart to compare readings. Bars and lines each scale to their own daily high.
              The shaded hours fall outside daylight. Offshore heights combine the individual wave systems.</p>
            <p>Source heights are offshore. The surf forecast above estimates breaking faces. Bearings show where waves come from.
              The shaded arc marks the break’s swell window. Wind sea comes from local wind.</p>
          </details>
        </div>}
      </div>
    </div>
  );
}
