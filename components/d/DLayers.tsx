"use client";
/**
 * The map's two buttons on a phone and the Layers sheet behind one of them (D · "A + C"; the canvas's A3, "Layers, in words"):
 * Layers and Locate replace the eleven-button rail. The sheet names every layer and says what it shows; Snow and Swell switch the report too. The radar stays off until it is turned on here or on the Weather face (Reed,
 * 2026-10-15). MarineMap owns the state and renders this; the sheet sits over the page, under nothing.
 */
import { createPortal } from "react-dom";
import { useEffect, useRef } from "react";
import Glyph, { type GlyphName } from "@/components/ui/Glyph";
import { PALETTES } from "@/components/map/swellChartLook";
import type { SnowView } from "@/lib/snow";
import InstallButton from "@/components/app/InstallButton";
import AccountButton from "@/components/app/AccountButton";

export interface DLayerState {
  swell: boolean; radar: boolean; wind: boolean; temp: boolean; snow: boolean; depth: boolean;
  tilted: boolean; paused: boolean; view: string; palette: string; snowView: SnowView;
}
export interface DLayerActions {
  swell: () => void; radar: () => void; wind: () => void; temp: () => void; snow: () => void; depth: () => void;
  tilt: () => void; pause: () => void; frame: () => void; coast: () => void;
  palette?: (id: string) => void; snowView: (patch: Partial<SnowView>) => void;
}

const LAYERS: Array<{ k: keyof Pick<DLayerState, "swell" | "radar" | "wind" | "temp" | "snow" | "depth">; g: GlyphName; word: string; what: string }> = [
  { k: "swell", g: "swell", word: "Swell", what: "Surf forecast" },
  { k: "radar", g: "radar", word: "Radar", what: "Rain and snow" },
  { k: "wind", g: "wind", word: "Wind", what: "At 10 m" },
  { k: "temp", g: "temp", word: "Temperature", what: "Air at 2 m" },
  { k: "snow", g: "snow", word: "Snow", what: "Mountain forecast" },
  { k: "depth", g: "depth", word: "Ocean depth", what: "Depth contours" },
];

export function DMapButtons({ open, onLayers, onLocate }: { open: boolean; onLayers: () => void; onLocate?: () => void }) {
  return (
    <div className="d-mapbtns">
      <button type="button" aria-label="Map layers" aria-expanded={open} aria-haspopup="dialog" onClick={onLayers}><Glyph name="layers" size={19} /></button>
      {onLocate && <button type="button" aria-label="Show where I am" onClick={onLocate}><Glyph name="near" size={18} /></button>}
    </div>
  );
}

export default function DLayers({ s, a, onClose, storm }: { storm: () => void; s: DLayerState; a: DLayerActions; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  // Escape closes; focus starts in the sheet and goes back to the Layers button after
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("keydown", key); back?.focus?.({ preventScroll: true }); };
  }, [onClose]);
  const seg = (on: boolean, label: string, onClick: () => void, disabled = false) => <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}>{label}</button>;
  return createPortal(
    <>
      <div className="d-scrim" onClick={onClose} aria-hidden="true" />
      <section ref={ref} className="d-layers" role="dialog" aria-modal="true" aria-label="Map layers">
        <span className="d-grab" aria-hidden="true"><span /></span>
        <div className="d-layers-head"><h2>Map layers</h2><button type="button" className="d-icon" aria-label="Close map layers" onClick={onClose}><Glyph name="close" size={18} /></button></div>
        <button type="button" className="d-layer" style={{width:"100%",marginBottom:8}} onClick={storm}>
          <Glyph name="wind" size={20} /><span><b>Storm Mode</b><small>72-hour regional forecast</small></span>
        </button>
        <div className="d-layer-grid">
          {LAYERS.map((l) => (
            <button key={l.k} type="button" className="d-layer" aria-pressed={s[l.k]} onClick={a[l.k]}>
              <Glyph name={l.g} size={20} />
              <span><b>{l.word}</b><small>{l.what}</small></span>
            </button>
          ))}
        </div>
        {s.snow && <div className="d-opts" role="group" aria-label="Snow">
          <div className="d-opt"><span>Snow shows</span><div className="d-seg">{seg(s.snowView.show === "new", "New snow", () => a.snowView({ show: "new" }))}{seg(s.snowView.show === "ground", "On the ground", () => a.snowView({ show: "ground" }))}</div></div>
          <div className="d-opt"><span>Snow color</span><div className="d-seg">{seg(s.snowView.look === "ramp", "Inches", () => a.snowView({ look: "ramp" }))}{seg(s.snowView.look === "white", "White", () => a.snowView({ look: "white" }))}</div></div>
          <div className="d-opt"><span>Snow level<small>Rain below it, snow above, where it is falling</small></span><div className="d-seg">{seg(s.snowView.showLine, "On", () => a.snowView({ showLine: true }))}{seg(!s.snowView.showLine, "Off", () => a.snowView({ showLine: false }))}</div></div>
        </div>}
        <div className="d-opts">
          <div className="d-opt"><span>View</span><div className="d-seg">{seg(!s.tilted, "Flat", () => { if (s.tilted) a.tilt(); })}{seg(s.tilted, "3D", () => { if (!s.tilted) a.tilt(); })}</div></div>
          <div className="d-opt"><span>Show</span><div className="d-seg">{seg(s.view === "offshore", "New England", a.frame)}{seg(s.view === "coast", "The coast", a.coast)}</div></div>
          {s.swell && <div className="d-opt"><span>Swell motion</span><div className="d-seg">{seg(!s.paused, "Moving", () => { if (s.paused) a.pause(); })}{seg(s.paused, "Still", () => { if (!s.paused) a.pause(); })}</div></div>}
          {s.swell && a.palette && <div className="d-opt"><span>Swell colors</span>
            <select className="d-select" aria-label="Swell colors" value={s.palette} onChange={(e) => a.palette!(e.target.value)}>
              {Object.entries(PALETTES).filter(([id]) => id !== "classic").map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
            </select></div>}
        </div>
        {/* on a short phone Install (and, in preview builds, Sign up) live here instead of at the foot of the Surf sheet (d.css) */}
        <div className="d-install d-install-layers"><InstallButton /><AccountButton /></div>
      </section>
    </>,
    document.body,
  );
}
