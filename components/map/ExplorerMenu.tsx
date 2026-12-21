"use client";
import { useEffect, useRef, useState } from "react";
import type { DLayerState, DLayerActions } from "@/components/d/DLayers";
import Glyph from "@/components/ui/Glyph";
import type { Place } from "@/components/feed/model";
import type { Face } from "@/lib/faces";
import { setUnit, type Unit } from "@/lib/units";
import { PALETTES } from "./swellChartLook";
import MapSettings from "./MapSettings";
import type { trailChoices } from "./sections";
import { guides } from "@/lib/mapDiscovery";
import ExplorerPlaces, { Neighbors, type Discovery } from "./ExplorerPlaces";

export type DirectionStyle = "auto" | "still" | "arrows" | "lines" | "trails";
export type Menu = "settings" | "search" | "layers" | "trails";
export type TrailControl = {
  choices: ReturnType<typeof trailChoices>; selected: number|null; pick:(index:number|null) => void;
};
export type ExplorerNav = {
  places: Place[]; stars: string[]; feedHref: string; select: (place: Place) => void;
  toast?: string; stale: boolean;
};
export type LayerControls = {
  state: DLayerState; act: DLayerActions; storm: () => void; locate?: () => void;
  trails: boolean; paths: number | null; toggleTrails: () => void;
  cameras: boolean; toggleCameras: () => void;
  flowStyle: DirectionStyle; setFlowStyle: (s: DirectionStyle) => void;
  terrain: boolean; toggleTerrain: () => void;
  flatOnly:boolean;
};

function Switch({ label, value, change, note }: { label: string; value: boolean; change(): void; note?: string }) {
  return <button className="ex-option" role="switch" aria-checked={value} onClick={change}>
    <span>{label}{note && <small>{note}</small>}</span><i />
  </button>;
}

export default function ExplorerMenu({ menu, runs, close, nav, face, controls, unit, source, data, at, current, choose, browse }: {
  browse: () => void; runs: TrailControl;
  data: Discovery; at: number; current?: Place; choose: (place: Place) => void;
  menu: Menu; close: () => void; nav: ExplorerNav; face: Face; controls: LayerControls; unit: Unit; source: string;
}) {
  const [query,setQuery] = useState("");
  const [nearby, setNearby] = useState(false);
  const compare = menu === "search" && face !== "weather" && !!current;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    if ((menu === "search" || menu === "trails") && window.matchMedia("(hover: hover)").matches) el?.querySelector("input")?.focus();
    return () => el?.close();
  }, [menu]);
  const { act, state } = controls;
  const guide = current && face === "snow" ? guides[current.id] : null;
  const showSnow = (v: Partial<DLayerState["snowView"]>) => act.snowView(v);
  const finish = (fn: () => void) => { close(); fn(); };
  return <dialog className={"ex-modal ex-" + menu + "-modal"} ref={dialog} aria-labelledby="explorer-dialog-title"
    onCancel={close} onClick={e => { if (e.target === dialog.current) close(); }}>
    <div>
      <header><h2 id="explorer-dialog-title">{menu === "trails" ? "Trail profile" : menu === "layers" ? "Map layers" : menu === "settings" ? "Settings" : nearby ? "Compare" : "Find a place"}</h2>
        {compare && <button type="button" className="ex-compare-toggle" onClick={() => setNearby(v => !v)}>
          {nearby ? <><Glyph name="back" size={16}/>All places</> : <><Glyph name="cards" size={16}/>Compare</>}
        </button>}
        <button aria-label="Close" type="button" onClick={close}><Glyph name="close" size={19} /></button>
      </header>
      {menu === "trails" ? <>
        <p>{current?.name} · OpenSkiMap geometry. Numbers distinguish separate sections. Check the resort for trail status.</p>
        <input type="search" aria-label="Filter trails" placeholder="Trail name or difficulty" value={query} onChange={e => setQuery(e.target.value)}/>
        <button className="ex-go" type="button" aria-pressed={runs.selected === null} onClick={() => finish(()=>runs.pick(null))}>
          <Glyph name="snow" size={18}/> Base to summit
        </button>
        <div className="ex-results ex-paths">
          {runs.choices.filter(c=>(c.title+" "+c.run.grade).toLowerCase().includes(query.trim().toLowerCase())).map(c =>
            <button key={c.index} type="button" aria-pressed={c.index === runs.selected} onClick={() => finish(()=>runs.pick(c.index))}>
              <span><i data-grade={c.run.grade}/>{c.title}</span><small>{c.run.grade || "Unrated"}</small>
            </button>)}
          <p>No trails match.</p>
        </div>
      </> : menu === "settings" ? <>
        <MapSettings/>
        <div className="ex-options"><b>Display units</b>
          {(["ft", "m"] as const).map(u => <button key={u} aria-pressed={u === unit} onClick={() => setUnit(u)}>{u === "ft" ? "Feet · °F" : "Meters · °C"}</button>)}
        </div>
        <p>Drag down on the place bar for Focus. Tap Profile for a cross section. Tap the map to inspect a point. Use two fingers to zoom or rotate the terrain in 3D.</p>
        <p>{source}</p><a href="/about#sources">Map sources ↗</a>
      </> : menu === "search" ?
        <>
          {nearby && compare && <Neighbors {...{face,nav,data,unit,at,current}} detail choose={p => finish(() => choose(p))}/>}
          <div hidden={nearby && compare}>
            <ExplorerPlaces {...{face,nav,data,unit,at,current,close}} choose={p => finish(() => choose(p))}/>
          </div>
        </>
      : <>
        <div className="ex-options"><b>View</b>
          <button aria-pressed={!state.tilted} onClick={() => state.tilted && act.tilt()}>2D</button>
          <button disabled={controls.flatOnly} aria-pressed={state.tilted} onClick={() => !state.tilted && act.tilt()}>3D</button>
        </div>
        {face === "surf" && <>
          <Switch label="Swell height" value={state.swell} change={act.swell} note="Offshore significant wave height"/>
          <Switch label="Seafloor" value={state.depth} change={act.depth} note="Relief and depth contours"/>
          {state.swell && <label className="ex-select">Swell direction
            <select aria-label="Swell direction" value={controls.flowStyle} onChange={e => controls.setFlowStyle(e.target.value as DirectionStyle)}>
              <option value="auto">Auto · arrows in 3D</option><option value="arrows">Arrows</option>
              <option value="lines">Flow lines</option><option value="trails">Drift</option><option value="still">Off</option>
            </select></label>}
          <label className="ex-select">Swell colors
            <select aria-label="Swell colors" value={state.palette} onChange={e => act.palette?.(e.target.value)}>
              {Object.entries(PALETTES).map(([key,p]) => <option value={key} key={key}>{p.label}</option>)}
            </select>
          </label>
        </>}
        {face === "snow" && <>
          <Switch label="Terrain only" value={controls.terrain} change={controls.toggleTerrain}/>
          {!controls.terrain && <>
            <Switch label="Estimated snow depth" note="Use ground analysis instead of new snow" value={state.snowView.show === "ground"}
              change={() => showSnow({show: state.snowView.show === "ground" ? "new" : "ground"})} />
            <Switch label="Snow level" value={state.snowView.showLine} change={() => showSnow({showLine:!state.snowView.showLine})}/>
            <Switch label="White snow cover" value={state.snowView.look === "white"} change={() => showSnow({look: state.snowView.look === "white" ? "ramp" : "white"})}/>
          </>}
          <Switch label="Ski trails" value={controls.trails} change={controls.toggleTrails}
            note={controls.paths === 0 ? "No mapped trails for this mountain" : "Selected ski area at close zoom · OpenSkiMap"}/>
        </>}
        <Switch label="Wind" value={state.wind} change={act.wind} note="10 m above ground"/>
        <Switch label="Temperature" value={state.temp} change={act.temp}/>
        <Switch label="Radar" value={state.radar} change={act.radar} note="Recent scans and playback"/>
        <Switch label="Webcams" value={controls.cameras} change={controls.toggleCameras} />
        {(state.wind || (state.swell && ["lines","trails"].includes(controls.flowStyle))) && <Switch label="Pause motion" value={state.paused} change={act.pause}/>}
        {face === "snow" && <button className="ex-go" onClick={() => finish(browse)}><Glyph name="snow" size={18}/> Recent snowfall by state</button>}
        {guide && <a className="ex-go" href={guide.url} target="_blank" rel="noopener noreferrer">{guide.name} · Local guidance ↗</a>}
        <button className="ex-go" onClick={() => finish(controls.storm)}><Glyph name="wind" size={18}/> Storm Mode <Glyph name="chevron" size={16}/></button>
        <button className="ex-go" onClick={() => finish(act.frame)}><Glyph name="frame" size={18}/> All New England</button>
        {face === "surf" && <button className="ex-go" onClick={() => finish(act.coast)}><Glyph name="coast" size={18}/> Frame the coast</button>}
        {controls.locate && <button className="ex-go" onClick={() => finish(controls.locate!)}><Glyph name="near" size={18}/> Find my location</button>}
        <p>{source}</p>
      </>}
    </div>
  </dialog>;
}
