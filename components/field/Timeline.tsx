"use client";
import { useEffect, useRef } from "react";
import { adjacentStop, duration, closestFrame } from "@/lib/fieldClock";
import { type Unit } from "@/lib/units";
import { heightNumber } from "@/lib/display";
import { H, metric, snowQty, readingLabel, type Clock, type Bar, type DayRow } from "./series";
import { names } from "./layers";

type Props = {
  local: Clock;
  unit: Unit;
  surf: boolean;
  level: number;
  at: number;
  times: number[];
  playing: boolean;
  rate: number;
  days: DayRow[];
  peak: Bar | null;
  bars: Bar[];
  select: (at: number, day?: boolean) => void;
  play: () => void;
  speed: () => void;
  now: () => void;
  pending: boolean;
};

function Control({
  name,
  action,
  d,
  disabled,
  hot = false,
}: {
  name: string;
  action: () => void;
  d: string;
  disabled?: boolean;
  hot?: boolean;
}) {
  return (
    <button aria-label={name} title={name} onClick={action} disabled={disabled} className={hot ? "f-play" : undefined}>
      <svg
        viewBox="0 0 24 24"
        width="19"
        height="19"
        aria-hidden="true"
        stroke="currentColor"
        strokeWidth={1.6}
        fill={hot ? "currentColor" : "none"}
        strokeLinejoin="round"
      >
        <path d={d} />
      </svg>
    </button>
  );
}
export default function Timeline(p: Props) {
  const { at, local, days, bars, peak, surf, times, unit, playing } = p;
  const start = times[0],
    last = times.at(-1)!;
  const prev = adjacentStop(times, at, -1),
    next = adjacentStop(times, at, 1);
  const max = Math.max(0.0001, ...bars.map((b) => b.value));
  const x = (t: number) => Math.max(0, Math.min(1, (t - start) / duration)) * 100;
  const units = surf ? unit : metric(unit);
  const value = peak
    ? (surf ? heightNumber(peak.value, unit) : snowQty(peak.value, unit, true)) + " " + units + (surf ? "" : "/h")
    : "";
  const peakTime = peak ? (surf ? local.stamp(peak.start) : readingLabel(peak, local)) : "";
  const active = days.findIndex((d) => d.start <= at && at < d.end);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (row.current && active >= 0) {
      const node = row.current.children[active] as HTMLElement;
      const rect = node.getBoundingClientRect(),
        strip = row.current.getBoundingClientRect();
      if (rect.left < strip.left || rect.right > strip.right)
        row.current.scrollLeft += rect.left - strip.left - (strip.width - rect.width) / 2;
    }
  }, [active]);
  return (
    <section className="f-time" aria-label="Seven-day forecast">
      <div className="f-timehead">
        <div className="f-transport">
          <Control
            name="Previous forecast step"
            disabled={prev == null}
            action={() => prev != null && p.select(prev)}
            d="M6 4V20M18 5L10 12L18 19"
          />
          <Control
            hot
            name={playing ? "Pause forecast" : "Play forecast"}
            action={p.play}
            disabled={!bars.length}
            d={playing ? "M6 5h4v14H6z M15 5h4v14h-4z" : "M7 4l12 8-12 8Z"}
          />
          <Control
            name="Next forecast step"
            disabled={next == null}
            action={() => next != null && p.select(next)}
            d="M18 4V20M6 5L14 12L6 19"
          />
          <button aria-label={"Playback speed " + p.rate + "×"} title="Change playback speed" onClick={p.speed}>
            {p.rate}×
          </button>
        </div>
        <div className="f-cursor">
          <button
            onClick={p.now}
            title="Jump to the first current forecast hour"
            aria-label="Go to current forecast hour"
          >
            <time dateTime={new Date(at).toISOString()}>
              {local.stamp(at)} <small>{local.zone(at)}</small>
            </time>
          </button>
          <span className="f-interval">
            {surf ? "Surf height" : names[p.level] + " rate"} · {units}
            {surf ? "" : "/h"} · {((next ?? last) - (next == null ? (prev ?? last) : at)) / H}h steps
          </span>
          {peak && (
            <button
              className="f-jump"
              onClick={() => p.select(Math.min(last, surf ? peak.start : peak.end))}
              title={value + " · " + peakTime}
              aria-label={"Peak " + value + " " + peakTime}
            >
              Peak <b>{value} · </b>
              {peakTime.replaceAll(":00", "")} ↗
            </button>
          )}
        </div>
      </div>
      <div className="f-scrub">
        {days.slice(1).map((d) => (
          <i key={d.start} className="f-midnight" style={{ left: x(d.start) + "%" }} />
        ))}
        {bars.map((b) => {
          const highlight = surf ? b.start <= at && at < b.end : b.start < at && b.end >= at;
          return (
            <span
              key={b.start}
              className={(highlight ? "is-active " : "") + (b === peak ? "is-peak" : "")}
              style={{ left: x(b.start) + "%", width: x(b.end) - x(b.start) + "%", height: (b.value / max) * 94 + "%" }}
            />
          );
        })}
        <i className="f-needle" style={{ left: x(at) + "%" }} />
        <input
          type="range"
          min={0}
          max={168}
          step={1}
          aria-label="Forecast hour"
          aria-valuetext={local.stamp(at) + " " + local.zone(at)}
          value={(at - start) / H}
          onKeyDown={(e) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
              e.preventDefault();
              const t = e.key === "ArrowLeft" || e.key === "ArrowDown" ? prev : next;
              if (t != null) p.select(t);
            }
          }}
          onChange={(e) => p.select(times[closestFrame(times, start + Number(e.currentTarget.value) * H, 3 * H)])}
        />
        {!bars.length && <small>{p.pending ? "Checking coverage…" : "Forecast not available"}</small>}
      </div>
      <div
        ref={row}
        className="f-days"
        role="group"
        aria-label={surf ? "Best surf windows by day" : "Calendar day snowfall"}
      >
        {days.map((d, i) => (
          <button
            key={d.start}
            aria-pressed={i === active}
            disabled={surf && d.value == null}
            onClick={() => p.select(d.jump, true)}
            aria-label={
              local.date(d.start) +
              (surf && d.value != null ? " featured hour " + local.time(d.jump) + " " + local.zone(d.jump) : "") +
              (d.value == null ? " unavailable" : " " + d.detail + (d.detail === "Flat" ? "" : " " + units)) +
              (d.partial ? " partial day" : "")
            }
          >
            <span>
              {d.name}
              {d.partial ? "*" : ""}
              {surf && d.value != null && (
                <time dateTime={new Date(d.jump).toISOString()}>{local.time(d.jump)}</time>
              )}
            </span>
            <strong>
              {d.detail}
              {d.detail !== "Flat" && d.detail !== "—" && <small> {units}</small>}
            </strong>
          </button>
        ))}
      </div>
    </section>
  );
}
