import { useState, type CSSProperties } from "react";
import { heightLabel } from "@/lib/display";
import { compass, M_TO_FT } from "@/lib/fmt";
import { norm360, type Spot } from "@/lib/quality";
import { energyLabel, type SwellEnergy, type SwellSource } from "@/lib/swellEnergy";
import type { Unit } from "@/lib/units";
import css from "./swell.module.css";

const tint = (s: SwellSource) => {
  if (s.train.kind === "windsea") return "#bbbffc";
  return s.label === "Secondary" ? "#73d7b7" : s.label === "Tertiary" ? "#eac077" : "#90d2ff";
};
const percent = (v: number) => (v > 0 && v < .01 ? "<1" : Math.round(v * 100)) + "%";

function Rose({ spot, sources, active }: { spot: Spot; sources: SwellSource[]; active: SwellSource }) {
  const { from_deg: start, to_deg: end } = spot.swell.window;
  const span = norm360(end - start);
  // Bearings are clockwise FROM north. Draw the arrowhead inward, towards the break.
  return (
    <svg className={css.rose} viewBox="-72 -72 144 144" aria-hidden="true">
      <circle r="52" fill="#0d161d" stroke="#455464" />
      <circle r="35" fill="none" stroke="#32404f" />
      <circle r="18" fill="none" stroke="#32404f" />
      <path d="M-52 0H52 M0 -52V52" stroke="#314351" />
      <circle r="26" pathLength="360" strokeDasharray={span + " 360"} transform={"rotate(" + (start - 90) + ")"}
        fill="none" stroke="#90d2ff" strokeOpacity=".13" strokeWidth="52" />
      <circle r="51" pathLength="360" strokeDasharray={span + " 360"} transform={"rotate(" + (start - 90) + ")"}
        fill="none" stroke="#90d2ff" strokeOpacity=".78" strokeWidth="2" />
      {Array.from({ length: 36 }, (_, i) => (
        <path key={i} d={i % 3 ? "M0 -52v3" : "M0 -52v6"} stroke="#7891a6" transform={"rotate(" + (10 * i) + ")"} />
      ))}
      {["N","E","S","W"].map((dir,i) =>
        <text key={dir} x={[0,63,0,-63][i]} y={[-59,4,67,4][i]} fill="#b7c9d6" textAnchor="middle">{dir}</text>
      )}
      {[...sources.filter(s => s !== active), active].map(s => (
        <g key={s.label} transform={"rotate(" + s.train.dp + ")"} fill={tint(s)} opacity={s === active ? 1 : .52}>
          {s === active && <path d="M-9 -46L0 -6 9 -46Q0 -50 -9 -46" opacity=".22" />}
          <path d="M0 -47V-15" stroke={tint(s)} strokeWidth={s === active ? 2.5 : 1.5} />
          <path d="M-5 -22L0 -10 5 -22 0 -19Z" />
          <circle r={s === active ? 4 : 2.5} cy="-46" stroke="#101920" />
        </g>
      ))}
      <circle r="5" stroke="var(--orange)" fill="#18232c" />
      <circle r="2" fill="var(--orange)" />
    </svg>
  );
}

export default function SwellSources({ energy, spot, unit }: { energy: SwellEnergy; spot: Spot; unit: Unit }) {
  const [selection, select] = useState<string>();
  const active = energy.sources.find(s => s.label === selection) ?? energy.sources[0];
  const { dp } = active.train;
  return (
    <div className={css.sources}>
      <div className={css.bearing}>
        <Rose spot={spot} sources={energy.sources} active={active} />
        <div className={css.reading}>
          <span style={{ color: tint(active) }}>{active.label} from</span>
          <strong>{compass(dp)} <small>{norm360(Math.round(dp))}°</small></strong>
          <p>{energy.kj ? percent(active.share) + " of energy" : "Outside swell window"}</p>
          {active.shelter && <p>Shadowed by {active.shelter}</p>}
        </div>
      </div>
      <div role="group" aria-label="Select a wave source" className={css.systems}>
        <div className={css.columnLabels} aria-hidden="true">
          <span>Source</span><span>Ht · {unit}</span><span>Sec</span><span>From</span><span>kJ</span>
        </div>
        {energy.sources.map(s => {
          const { hs, tp, dp } = s.train;
          const height = heightLabel(hs * M_TO_FT, unit);
          return (
            <button type="button" key={s.label} className={css.source} aria-pressed={active === s}
              style={{ "--source": tint(s) } as CSSProperties}
              aria-label={[s.label, height, tp.toFixed(1) + " seconds", "from " + compass(dp) + " " + norm360(Math.round(dp)) + " degrees", energyLabel(s.kj)].join(", ")}
              onClick={() => select(s.label)}>
              <span>{s.label}</span><span>{height.split(" ")[0]}</span><span>{tp.toFixed(1)}</span>
              <span>{compass(dp)}</span><b>{energyLabel(s.kj).split(" ")[0]}</b>
              <i aria-hidden="true" style={{ width: s.share * 100 + "%" }} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
