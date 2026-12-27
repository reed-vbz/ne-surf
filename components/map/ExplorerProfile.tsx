"use client";
import { useId } from "react";
import Glyph from "@/components/ui/Glyph";
import type { Unit } from "@/lib/units";
import type { Mountain } from "@/lib/mountains";
import { estimateAt } from "@/components/terrain/elevation";
import type { Section } from "./sections";
import { snowLabel } from "./snowColors";
export { snowLabel } from "./snowColors";

export function lengthLabel(m: number, unit: Unit) {
  return Math.round(m * (unit === "m" ? 1 : 1 / .3048)).toLocaleString("en-US") + " " + unit;
}


export type Amounts = [number | null, number | null, number | null];

export default function ExplorerProfile({ line, cursor, select, unit, mountain, snow, pickTrail, trailName, scanTime }: {
  pickTrail?: () => void; trailName?: string; scanTime?: string;
  line: Section; cursor: number; select: (i: number) => void; unit: Unit;
  mountain?: Mountain; snow: Amounts | null;
}) {
  const uid = useId().replaceAll(":", "");
  const pts = line.samples;
  const valid = pts.flatMap(p => p.z === null ? [] : [p.z]);
  const tops = line.label === "Echo tops";
  const min = Math.min(...valid, ...(mountain && valid.length ? [] : [0]));
  const max = Math.max(min + 1, ...valid, 0);
  const x = (i: number) => i / (pts.length - 1) * 400;
  const y = (z: number) => 52 - (z - min) / (max - min) * 46;
  const here = pts[cursor] ?? pts[0];
  const z = here.z;
  let detail = z === null ? (tops ? "No measured top" : "No sample") :
    lengthLabel(Math.abs(z), unit) + (line.label === "Seafloor" ? z < 0 ? " deep" : z > 0 ? " above datum" : " at datum" : "");
  if (mountain && snow && z !== null && snow.every(v => v !== null)) {
    const val = estimateAt([mountain.summit_m, mountain.mid_m, mountain.base_m], snow as [number, number, number], z);
    if (val !== null) detail += " · ≈" + snowLabel(val, unit);
  }
  // Separate subpaths preserve unsampled gaps. Never join unrelated storm cells.
  let d = "", fill = "";
  for (let i = 0; i < pts.length; i++) {
    const z = pts[i].z;
    if (z === null) continue;
    const start = pts[i - 1]?.z == null, end = pts[i + 1]?.z == null;
    const p = x(i).toFixed(1) + " " + y(z).toFixed(1);
    d += (start ? "M" : "L") + p + (start && end ? "h1" : "");
    fill += (start ? "M" + x(i) + " 56" : "") + "L" + p + (end ? "L" + x(i) + " 56Z" : "");
  }
  const dist = (v: number) => v >= 10000 ? (v / 1000).toFixed(0) : (v / 1000).toFixed(1);
  const total = pts[pts.length-1].distance;
  const distance = total < 1000
    ? lengthLabel(here.distance,unit) + " / " + lengthLabel(total,unit)
    : unit === "m" ? dist(here.distance) + " / " + dist(total) + " km"
    : (here.distance / 1609.344).toFixed(1) + " / " + (total / 1609.344).toFixed(1) + " mi";
  return <div className="ex-profile">
    <div>{pickTrail ? <button className="ex-path-pick" type="button" aria-label={"Choose ski trail, "+(trailName ?? "Base to summit")} aria-haspopup="dialog" onClick={pickTrail}>
      <span>{trailName || "Ski trails"}</span><Glyph name="chevron" size={14}/></button> :
      <b title={line.source}>{line.label}{tops && scanTime && " · "+scanTime}</b>}<output>{detail}</output></div>
    <div className="ex-graph">
      <svg viewBox="0 0 400 56" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".32"/><stop offset="100%" stopColor="currentColor" stopOpacity=".02"/>
        </linearGradient></defs>
        <path d="M0 6H400M0 29H400M0 52H400" stroke="#364957" strokeDasharray="3 5" fill="none"/>
        <path d={fill} fill={"url(#" + uid + ")"}/>
        <path d={d} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.6"/>
        <path d={"M"+x(cursor)+" 0V56"} stroke="var(--orange)" strokeWidth="1.4" vectorEffect="non-scaling-stroke"/>
      </svg>
      {z != null && <i style={{ left: x(cursor) / 4 + "%", top: y(z) / .56 + "%" }} />}
      <input type="range" aria-label={"Inspect " + line.label.toLowerCase()} min={0} max={pts.length - 1} step={1}
        value={cursor} aria-valuetext={distance + ", " + detail} onChange={e => select(+e.currentTarget.value)} />
    </div>
    <div className="ex-axis"><span>{line.left}</span><span>{distance}</span><span>{line.right}</span></div>
  </div>;
}
