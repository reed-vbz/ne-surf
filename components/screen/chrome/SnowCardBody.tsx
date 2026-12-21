"use client";
/**
 * The top card's body on the Snow face (lib/faces.ts; the card is VariantD): the mountain with the most new snow through the run
 * as the hero (the same number and words as its peek, "new by Sat 2 AM"), and the days as columns, each a bar of that day's
 * biggest total in the chips' colours with the mountain that gets it. A column sets the app's one clock to that day. Built from
 * lib/snowSummary.ts; the card's own classes (variant-d.css) so it sits in the card exactly as the surf body does.
 */
import type { CSSProperties } from "react";
import type { SnowSummary } from "@/lib/snowSummary";
import { SNOW_MIN_IN, snowEndWord } from "@/lib/snowSummary";
import { formatSnowInches, snowChipColor } from "@/components/map/snowColors";   // not snowChips: that one brings deck.gl into the first load

const vars = (o: Record<string, string | number>) => o as CSSProperties;
const ink = (inches: number) => { if (!(inches >= SNOW_MIN_IN)) return "rgba(255,255,255,.22)"; const c = snowChipColor(inches, true); return `rgb(${c[0]},${c[1]},${c[2]})`; };
/** "Mount Washington" → "Washington", "Loon Mountain" → "Loon", "Mont Sainte-Anne" → "Sainte-Anne": a column is about 55 px wide */
const shortName = (n: string) => n.replace(/^(Mount|Mont|Mt\.?)\s+/i, "").replace(/\s+(Mountain|Mtn|Ski Area|Resort|Ski Resort)$/i, "").split(/\s+/)[0];
/** the bars' full height: this many inches (or the week's biggest day, if bigger) */
const BAR_TOP_IN = 6;

export interface SnowCard { ground?: boolean; summary: SnowSummary; activeKey: string | null; onPick: (t: number) => void }

export default function SnowCardBody({ snow }: { snow: SnowCard }) {
  const { summary, activeKey, onPick } = snow;
  if (snow.ground) return <div className="d-body">
    <div className="d-info"><b>Estimated snow depth</b><span>Choose New snow for the daily forecast.</span></div>
  </div>;
  const lead = summary.leader;
  const endWord = snowEndWord(summary.runEnd, summary.origin);
  const top = Math.max(BAR_TOP_IN, ...summary.days.map((d) => d.inches));
  const n = Math.max(1, summary.days.length);
  return (
    <div className="d-body">
      <div className="d-hero">
        <span className="d-accent" style={vars({ "--c": ink(lead?.inches ?? 0) })} aria-hidden="true" />
        <div className="d-size" aria-label={lead ? `${formatSnowInches(lead.inches)} inches of new snow at ${lead.name}` : "No new snow in the forecast"}>
          <span className="d-size-num">{lead ? formatSnowInches(lead.inches) : "0"}</span><span className="d-size-unit">in</span>
        </div>
        <div className="d-info">
          <div className="d-day">
            <span>{lead ? lead.name : "No new snow"}</span>
            {lead && <span className="d-chip" style={vars({ "--c": ink(lead.inches) })}><i aria-hidden="true" />Most new snow</span>}
          </div>
          <div className="d-meta">{lead ? `new by ${endWord} · summit` : `dry through ${endWord}`}</div>
        </div>
      </div>
      <div className="d-fold">
        <div className="d-fold-clip">
          <div className="d-chart" role="group" aria-label="Most new snow by day" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
            {summary.days.map((d) => {
              const dry = !(d.inches >= SNOW_MIN_IN);
              const h = dry ? 0 : Math.max(0.08, d.inches / top);
              return (
                <button key={d.key} type="button" className="d-col d-snowcol" aria-pressed={d.key === activeKey} onClick={() => onPick(d.t)}
                  aria-label={`${d.name}: ${dry ? "no new snow" : `${formatSnowInches(d.inches)} inches at ${d.top}`}`}
                  style={vars({ "--c": ink(d.inches), "--hl": h.toFixed(3) })}>
                  <span className="d-track"><span className="d-snowbar" data-dry={dry || undefined} /><span className="d-snownum">{dry ? "0" : formatSnowInches(d.inches)}</span></span>
                  <span className="d-col-name">{d.name}</span>
                  <span className="d-col-rate" style={vars({ "--c": dry ? "#5f7380" : "#dbe7ee" })}>{dry ? "dry" : shortName(d.top ?? "")}</span>
                </button>
              );
            })}
            <span className="d-rule" aria-hidden="true" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The same days for a phone's week sheet (the card's fold is hidden below 744 px): one row each, the bar across, the inches
 *  and the mountain that gets them; a row sets the app's one clock to that day, as a column does. */
export function SnowWeekList({ snow }: { snow: SnowCard }) {
  const { summary, activeKey, onPick } = snow;
  const top = Math.max(BAR_TOP_IN, ...summary.days.map((d) => d.inches));
  return (
    <div className="nesurf-snowweek" role="group" aria-label="Most new snow by day">
      {summary.days.map((d) => {
        const dry = !(d.inches >= SNOW_MIN_IN);
        return (
          <button key={d.key} type="button" className="nesurf-snowweek-row" aria-pressed={d.key === activeKey} data-dry={dry || undefined}
            onClick={() => onPick(d.t)} aria-label={`${d.name}: ${dry ? "no new snow" : `${formatSnowInches(d.inches)} inches at ${d.top}`}`}
            style={vars({ "--c": ink(d.inches), "--w": dry ? 0 : Math.max(0.04, d.inches / top).toFixed(3) })}>
            <span className="nesurf-snowweek-day">{d.name}</span>
            <span className="nesurf-snowweek-track" aria-hidden="true"><span className="nesurf-snowweek-bar" /></span>
            <span className="nesurf-snowweek-num">{dry ? "dry" : `${formatSnowInches(d.inches)} in`}</span>
            <span className="nesurf-snowweek-where">{dry ? "" : d.top}</span>
          </button>
        );
      })}
    </div>
  );
}
