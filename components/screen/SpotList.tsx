"use client";
/**
 * The spot list (2026-10-12 "coast hero"): every forecast break with its rating, size and webcams, grouped by state north to
 * south, searchable, with Near me (sorted by distance once the browser gives a position), Starred, Top rated and With cams.
 * A row selects the break (the page opens its forecast and frames it); the star beside it stars the break.
 * On wide screens OverviewScreen stands it at the left of the map; on phones it is a bottom sheet.
 */
import { useEffect, useId, useState } from "react";
import { loadMountains, type Mountain } from "@/lib/mountains";
import { TIER, TIER_WORD, type Tier } from "@/lib/colors";
import { faceLabel } from "@/lib/display";
import type { Unit } from "@/lib/units";
import "./spot-list.css";
import { usNumber } from "@/lib/fmt";

export interface SpotRow { id: string; name: string; state: string; tier: Tier; score: number; faceFt: number; cams: number; starred: boolean; km: number | null }
type Mode = "all" | "near" | "starred" | "best" | "cams";
const STATES: Array<[string, string]> = [["ME", "Maine"], ["NH", "New Hampshire"], ["MA", "Massachusetts"], ["RI", "Rhode Island"]];
const short = (n: string) => n.split(" (")[0];
const miles = (km: number) => (km < 9.5 ? `${(km * 0.621371).toFixed(1)} mi` : `${Math.round(km * 0.621371)} mi`);
/** one search for every place (seam 7 of the ecosystem research): a typed query also lists the mountains that match, and a row
 *  opens that mountain's peek on the map (MarineMap listens for this event) */
export const OPEN_MOUNTAIN_EVENT = "nesurf-open-mountain";
const MOUNTAIN_HITS = 8;
export function mountainHits(all: readonly Mountain[], q: string, n = MOUNTAIN_HITS): Mountain[] {
  const t = q.trim().toLowerCase(); if (t.length < 2) return [];
  const starts = (m: Mountain) => m.name.toLowerCase().split(/[\s-]+/).some((w) => w.startsWith(t));
  return all.filter((m) => m.name.toLowerCase().includes(t) || m.region.toLowerCase().includes(t))
    .sort((a, b) => Number(starts(b)) - Number(starts(a)) || Number(b.curated) - Number(a.curated) || b.summit_m - a.summit_m).slice(0, n);
}

export default function SpotList({ rows, unit, selectedId, located, onPick, onStar, onNearMe }: {
  rows: SpotRow[]; unit: Unit; selectedId: string | null;
  /** the browser has given a position (rows carry km) */ located: boolean;
  onPick: (id: string) => void; onStar: (id: string) => void; onNearMe: () => void;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>("all");
  // the mountain catalogue, fetched the first time a query is typed (cached by lib/mountains for everyone else)
  const [mountains, setMountains] = useState<Mountain[] | null>(null);
  const typing = query.trim().length >= 2;
  useEffect(() => {
    if (!typing || mountains) return;
    let live = true;
    loadMountains().then((ms) => { if (live) setMountains(ms); }).catch(() => { /* beaches still search */ });
    return () => { live = false; };
  }, [typing, mountains]);
  const hills = mountains ? mountainHits(mountains, query) : [];
  // a position arriving (the rail's Near me, or the chip) sorts the list by distance
  const [prevLocated, setPrevLocated] = useState(located);
  if (located !== prevLocated) { setPrevLocated(located); if (located) setMode("near"); }
  const inputId = useId();
  const q = query.trim().toLowerCase();
  let list = q ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.state.toLowerCase() === q) : rows;
  if (mode === "starred") list = list.filter((r) => r.starred);
  if (mode === "cams") list = list.filter((r) => r.cams > 0);
  const byScore = (a: SpotRow, b: SpotRow) => b.score - a.score || a.name.localeCompare(b.name);
  const flat = mode === "best" || (mode === "near" && located);
  const sorted = [...list].sort(mode === "near" && located ? (a, b) => (a.km ?? 1e9) - (b.km ?? 1e9) : byScore);
  const groups = flat ? [["", "", sorted] as const] : STATES.map(([code, name]) => [code, name, sorted.filter((r) => r.state === code)] as const).filter((g) => g[2].length);
  const chip = (m: Mode, label: string, onClick?: () => void) => (
    <button type="button" className="sl-chip" aria-pressed={mode === m} onClick={() => { setMode(mode === m ? "all" : m); onClick?.(); }}>{label}</button>
  );
  const row = (r: SpotRow) => {
    const sel = r.id === selectedId;
    return (
      <div key={r.id} className={`sl-item${sel ? " sl-sel" : ""}`} style={{ "--c": TIER[r.tier] } as React.CSSProperties}>
        <button type="button" className="sl-row" aria-pressed={sel} onClick={() => onPick(r.id)}
          aria-label={`${r.name}, ${faceLabel(r.faceFt, unit)}, ${TIER_WORD[r.tier]}${r.cams ? `, ${r.cams === 1 ? "1 webcam" : `${r.cams} webcams`}` : ""}${located && r.km != null ? `, ${miles(r.km)} away` : ""}`}>
          <i className="sl-dot" aria-hidden="true" />
          <span className="sl-name">{short(r.name)}{flat && <small className="sl-state">{r.state}</small>}</span>
          {r.cams > 0 && <span className="sl-cam" aria-hidden="true"><svg width="11" height="11" viewBox="0 0 24 24"><path fill="currentColor" d="M3.5 7h10a2 2 0 0 1 2 2v1.3l4.3-2.7a.6.6 0 0 1 .9.5v7.8a.6.6 0 0 1-.9.5l-4.3-2.7V15a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" /></svg>{r.cams > 1 ? r.cams : ""}</span>}
          <span className="sl-size">{faceLabel(r.faceFt, unit).replace(/^~/, "")}</span>
          <span className="sl-rate">{mode === "near" && located && r.km != null ? miles(r.km) : TIER_WORD[r.tier]}</span>
        </button>
        <button type="button" className="sl-star hit44" aria-pressed={r.starred} aria-label={r.starred ? `Unstar ${short(r.name)}` : `Star ${short(r.name)}`} onClick={() => onStar(r.id)}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill={r.starred ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M12 2.8l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.7l-5.9 3.1 1.2-6.5L2.5 9.7l6.6-.9z" /></svg>
        </button>
      </div>
    );
  };
  return (
    <div className="sl">
      <div className="sl-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><line x1="16" y1="16" x2="21" y2="21" /></svg>
        <label htmlFor={inputId} style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Search breaks and mountains</label>
        <input id={inputId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a break or a mountain" autoComplete="off" spellCheck={false} />
        {query && <button type="button" className="sl-clear" aria-label="Clear search" onClick={() => setQuery("")}>×</button>}
      </div>
      <div className="sl-chips" role="group" aria-label="Filter">
        {chip("near", "Near me", onNearMe)}{chip("starred", "Starred")}{chip("best", "Top rated")}{chip("cams", "With cams")}
      </div>
      {mode === "near" && !located && <p className="sl-hint">Allow location to sort the breaks by distance.</p>}
      <div className="sl-body">
        {groups.length === 0 && !hills.length && <p className="sl-hint">{mode === "starred" ? "No starred breaks yet. Tap a star to keep one here." : typing && !mountains ? "Searching…" : "No break or mountain matches."}</p>}
        {groups.map(([code, name, items]) => (
          <section key={code || "all"} className="sl-group" aria-label={name || undefined}>
            {name && <h3 className="sl-head">{name}</h3>}
            {items.map(row)}
          </section>
        ))}
        {hills.length > 0 && <section className="sl-group" aria-label="Mountains">
          <h3 className="sl-head">Mountains</h3>
          {hills.map((m) => <div key={m.id} className="sl-item" style={{ "--c": "#91edff" } as React.CSSProperties}>
            <button type="button" className="sl-row" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_MOUNTAIN_EVENT, { detail: { id: m.id } }))}
              aria-label={`${m.name}, ${m.kind === "ski" ? "ski area" : "peak"}, ${m.region}`}>
              <i className="sl-dot" aria-hidden="true" style={{ background: m.kind === "ski" ? "#91edff" : "#8ea2ad", boxShadow: "none" }} />
              <span className="sl-name">{m.name}<small className="sl-state">{m.kind === "ski" ? "SKI" : "PEAK"}</small></span>
              <span className="sl-size">{usNumber.format(Math.round(m.summit_m * 3.28084))} ft</span>
              <span className="sl-rate" style={{ color: "#8ea2ad" }}>{m.region.split(" / ")[0]}</span>
            </button>
          </div>)}
        </section>}
      </div>
      <div className="sl-key" aria-hidden="true"><span><i style={{ background: TIER.green }} />Good</span><span><i style={{ background: TIER.moderate }} />Fair</span><span><i style={{ background: TIER.poor }} />Poor</span><span className="sl-key-cam"><i />Webcam</span></div>
    </div>
  );
}
