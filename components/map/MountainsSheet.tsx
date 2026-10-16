"use client";
/**
 * The Mountains list (F-C; docs/snow-design.md 5.5): every catalogue mountain grouped by region in the catalogue's order, a row =
 * name, summit in feet and the new snow at the displayed time (summit level, the same number as its chip), searchable. A row flies
 * the map to the mountain; the page link opens its forecast page where one exists. The Breaks list's own look (spot-list.css).
 */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { MOUNTAIN_REGIONS, type Mountain } from "@/lib/mountains";
import { mountainIdOf } from "@/lib/mountainCams";
import type { CamGroup } from "@/lib/webcams";
import CamMark from "../screen/CamMark";
import { snowPointValue, type SnowPoints } from "@/lib/snow";
import { formatSnowInches, snowChipColor, snowChipInk } from "./snowColors";
import { feet } from "./snowMode";
import "../screen/spot-list.css";
import { usNumber } from "@/lib/fmt";

/** One mountain's row: memoised, so a new time re-renders only the rows whose number changed (the list holds 1,295 mountains) */
const MountainRow = memo(function MountainRow({ m, v, dark, cam, onPick, onCam }: { m: Mountain; v: number | null; dark: boolean; cam: CamGroup | undefined; onPick: (m: Mountain) => void; onCam: (g: CamGroup) => void }) {
  const bg = v !== null ? snowChipColor(v, dark) : null, ink = bg ? snowChipInk(bg) : null;
  return (
    <div className="sl-item">
      <button type="button" className="sl-row" onClick={() => onPick(m)} aria-label={`${m.name}, ${feet(m.summit_m)} ft${v !== null ? `, ${formatSnowInches(v)} of new snow` : ""}`}>
        <i className="sl-dot" aria-hidden="true" style={{ background: m.kind === "ski" ? "#91edff" : "#8ea2ad", boxShadow: "none" }} />
        <span className="sl-name">{m.name}<small className="sl-state">{m.kind === "ski" ? "SKI" : "PEAK"}</small></span>
        <span className="sl-size">{usNumber.format(feet(m.summit_m))} ft</span>
        <span className="sl-rate" style={bg && ink ? { background: `rgba(${bg[0]},${bg[1]},${bg[2]},${bg[3] / 255})`, color: `rgb(${ink[0]},${ink[1]},${ink[2]})`, borderRadius: 4, padding: "1px 5px" } : undefined}>{v !== null ? formatSnowInches(v) : "—"}</span>
      </button>
      {cam && <CamMark count={cam.cams.length} name={m.name} className="sl-star hit44 sl-cam" onClick={() => onCam(cam)} />}
      {m.page && <a className="sl-star hit44" href={`/mountains/${m.id}`} aria-label={`${m.name} forecast page`} title="Forecast page">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
      </a>}
    </div>
  );
});

export default function MountainsSheet({ mountains, points, t, dark, cams = [], beaches = [], onPick, onCam, onBeach, onClose }: {
  mountains: Mountain[]; points: SnowPoints | null; t: number; dark: boolean;
  /** the surf breaks: a typed query lists the ones that match too (one search for every place), a row opens its peek */
  beaches?: ReadonlyArray<{ id: string; name: string; state: string }>; onBeach?: (id: string) => void;
  /** the mountain webcam groups (lib/mountainCams.ts): rows of mountains with cameras get the camera mark */
  cams?: CamGroup[];
  onPick: (m: Mountain) => void; onCam?: (g: CamGroup) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const camsAt = useMemo(() => new Map(cams.map((g) => [mountainIdOf(g), g] as const)), [cams]);
  const inputId = useId();
  const q = query.trim().toLowerCase();
  // each mountain's new snow once per time (the sort read it twice per comparison: ~17,000 lookups a render)
  const totals = useMemo(() => { const out = new Map<string, number | null>(); for (const m of mountains) out.set(m.id, points ? snowPointValue(points, m.id, 0, t) : null); return out; }, [mountains, points, t]);
  const list = useMemo(() => (q ? mountains.filter((m) => m.name.toLowerCase().includes(q) || m.region.toLowerCase().includes(q)) : mountains), [mountains, q]);
  const shore = q.length >= 2 ? beaches.filter((b) => b.name.toLowerCase().includes(q) || b.state.toLowerCase() === q).slice(0, 6) : [];
  const groups = useMemo(() => MOUNTAIN_REGIONS.map((r) => [r, list.filter((m) => m.region === r).sort((a, b) => (totals.get(b.id) ?? -1) - (totals.get(a.id) ?? -1) || b.summit_m - a.summit_m)] as const).filter((g) => g[1].length), [list, totals]);
  const camCount = useMemo(() => mountains.filter((m) => camsAt.has(m.id)).length, [mountains, camsAt]);
  // the rows get callbacks that never change (the map passes new ones on every render), so a memoised row stays put
  const acts = useRef({ onPick, onCam });
  useEffect(() => { acts.current = { onPick, onCam }; });
  const pick = useCallback((m: Mountain) => acts.current.onPick(m), []);
  const openCam = useCallback((g: CamGroup) => acts.current.onCam?.(g), []);
  return (
    <div className="nesurf-mtns nesurf-glass" role="dialog" aria-label="Mountains">
      <div className="sl">
        <div className="nesurf-cam-head">
          <div><div className="nesurf-cam-name">Mountains</div><div className="nesurf-cam-sub">{mountains.length} summits and ski areas · new snow at the shown time</div></div>
          <button type="button" className="nesurf-cam-close" aria-label="Close the mountains list" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
        <div className="sl-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><line x1="16" y1="16" x2="21" y2="21" /></svg>
          <label htmlFor={inputId} style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Search mountains</label>
          <input id={inputId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a mountain, range or break" autoComplete="off" spellCheck={false} />
          {query && <button type="button" className="sl-clear" aria-label="Clear search" onClick={() => setQuery("")}>×</button>}
        </div>
        <div className="sl-body">
          {groups.length === 0 && !shore.length && <p className="sl-hint">No mountain or break matches.</p>}
          {groups.length > 0 && camsAt.size > 0 && <p className="sl-hint">{camCount} mountains have live webcams: the camera mark opens them.</p>}
          {groups.map(([region, items]) => (
            <section key={region} className="sl-group" aria-label={region}>
              <h3 className="sl-head">{region}</h3>
              {items.map((m) => <MountainRow key={m.id} m={m} v={totals.get(m.id) ?? null} dark={dark} cam={camsAt.get(m.id)} onPick={pick} onCam={openCam} />)}
            </section>
          ))}
          {shore.length > 0 && <section className="sl-group" aria-label="Breaks">
            <h3 className="sl-head">Breaks</h3>
            {shore.map((b) => <div key={b.id} className="sl-item">
              <button type="button" className="sl-row" onClick={() => onBeach?.(b.id)} aria-label={`${b.name}, surf break, ${b.state}`}>
                <i className="sl-dot" aria-hidden="true" style={{ background: "#ffc247", boxShadow: "none" }} />
                <span className="sl-name">{b.name.split(" (")[0]}<small className="sl-state">{b.state}</small></span>
                <span className="sl-rate" style={{ color: "#8ea2ad" }}>surf</span>
              </button>
            </div>)}
          </section>}
        </div>
        <div className="sl-key" aria-hidden="true"><span><i style={{ background: "#91edff" }} />Ski area</span><span><i style={{ background: "#8ea2ad" }} />Peak</span><span>Tap a row to fly there</span></div>
      </div>
    </div>
  );
}
