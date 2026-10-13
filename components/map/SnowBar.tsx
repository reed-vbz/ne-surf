"use client";
/**
 * Snow controls (F-C; docs/snow-design.md 5.4), shown while snow mode is on, in the radar bar's place and glass: Play / pause,
 * the clock ("Sat 7 AM", new snow since the run's origin), a scrub over the whole run, the 8-swatch ramp key, and a row of
 * switches: Show (New snow | On the ground), Look (Inches | White), Snow level, Orographic lift (only when the run carries it),
 * Mountains (the list), About (the sources). Empty run: "No snow forecast through <date>" instead of the scrub.
 */
import type { SnowIndex, SnowView } from "@/lib/snow";
import { SNOW_RAMP_BREAKS, snowChipColor, type SnowDryLine } from "./snowChips";
import { HOUR_MS, isEmptySnowRun, snowClock, snowOriginLabel, snowRunRange } from "./snowMode";

const rgba = (c: [number, number, number, number]) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;

export default function SnowBar({ index, t, playing, view, error, dark, dry, onScrub, onPlay, onView, onMountains }: {
  index: SnowIndex | null; t: number; playing: boolean; view: SnowView; error: string | null; dark: boolean;
  /** set when every mountain reads 0 at `t` (snowChips.ts snowDryLine): the bar says "dry" once instead of the map saying it 36 times */
  dry?: SnowDryLine | null;
  onScrub: (t: number) => void; onPlay: () => void; onView: (patch: Partial<SnowView>) => void; onMountains: () => void;
}) {
  if (!index) {
    return <div className="nesurf-radar nesurf-snow nesurf-glass" role="status"><div className="nesurf-radar-time"><b>{error ? "Snow forecast unavailable" : "Loading the snow forecast…"}</b>{error && <span>{error}</span>}</div></div>;
  }
  const [origin, end] = snowRunRange(index), empty = isEmptySnowRun(index);
  const hours = Math.max(0, Math.round((end - origin) / HOUR_MS)), h = Math.max(0, Math.min(hours, (t - origin) / HOUR_MS));
  const endLabel = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" }).format(new Date(end));
  const sw = (on: boolean, label: string, onClick: () => void, title?: string) => (
    <button type="button" className="nesurf-snow-chip" aria-pressed={on} title={title} onClick={onClick}>{label}</button>
  );
  return (
    <div className="nesurf-radar nesurf-snow nesurf-glass" role="group" aria-label="Snow forecast">
      <div className="nesurf-snow-top">
        <button className="nesurf-radar-play" aria-label={playing ? "Pause the snow forecast" : "Play the snow forecast"} onClick={onPlay} disabled={empty}>
          {playing
            ? <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2" /><rect x="14" y="5" width="4" height="14" rx="1.2" /></svg>
            : <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>}
        </button>
        <div className="nesurf-radar-mid">
          <div className="nesurf-radar-time">
            <b>{snowClock(t)}</b>
            <span>{view.show === "ground" ? `snow on the ground · ${index.ground ? "estimated" : "not available"}`
              : dry ? (dry.first ? `Dry now · first snow ${snowClock(dry.first.t)} at ${dry.first.name}` : `Dry through ${snowClock(dry.through)}`)
              : `new snow since ${snowOriginLabel(origin)}`}</span>
          </div>
          {empty
            ? <div className="nesurf-snow-empty">No snow forecast through {endLabel}</div>
            : <input className="nesurf-radar-scrub" type="range" min={0} max={hours} step={1} value={Math.round(h)} aria-label="Forecast time"
                aria-valuetext={snowClock(t)} onChange={(e) => onScrub(origin + Number(e.currentTarget.value) * HOUR_MS)} />}
        </div>
        <div className="nesurf-snow-key" aria-label="Inches of new snow">
          {SNOW_RAMP_BREAKS.map((b, i) => <span key={b} style={{ background: rgba(snowChipColor(b, dark)) }} title={`${i === SNOW_RAMP_BREAKS.length - 1 ? `${b}+` : b} in`}>{i === 0 ? "" : i === SNOW_RAMP_BREAKS.length - 1 ? `${b}+` : b}</span>)}
          <small>in</small>
        </div>
      </div>
      <div className="nesurf-snow-row" role="group" aria-label="Snow layer options">
        {sw(view.show === "new", "New snow", () => onView({ show: "new" }))}
        {sw(view.show === "ground", "On the ground", () => onView({ show: "ground" }), "Estimated snow depth (SNODAS / ECCC CaLDAS analysis)")}
        <i aria-hidden="true" />
        {sw(view.look === "ramp", "Inches", () => onView({ look: "ramp" }))}
        {sw(view.look === "white", "White", () => onView({ look: "white" }))}
        <i aria-hidden="true" />
        {sw(view.showLine, "Snow level", () => onView({ showLine: !view.showLine }), "Rain below this height, snow above (shown where precipitation is falling)")}
        {index.lift?.shown && sw(view.showLift, "Lift", () => onView({ showLift: !view.showLift }), "Orographic lift: air rising over the ranges (windward) or sinking (lee)")}
        <i aria-hidden="true" />
        <button type="button" className="nesurf-snow-chip" onClick={onMountains}>Mountains</button>
        <a className="nesurf-snow-chip" href="/about#sources">About</a>
      </div>
    </div>
  );
}
