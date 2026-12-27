"use client";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Face } from "@/lib/faces";
import { dragLayout, type MapView, type MapLayout } from "@/lib/mapViews";
import { toggleStar } from "@/lib/stars";
import { faceLabel } from "@/lib/display";
import { compass } from "@/lib/fmt";
import type { Unit } from "@/lib/units";
import type { Place } from "@/components/feed/model";
import type { SwellChart } from "@/lib/swellChart";
import type { WeatherPlanes } from "@/lib/weatherGrid";
import LogoMark from "@/components/brand/LogoMark";
import Icon from "@/components/feed/Icon";
import Glyph from "@/components/ui/Glyph";
import { useDock } from "@/components/feed/ForecastFrame";
import ForecastNav, { openSaved } from "@/components/feed/ForecastNav";
import type { MapSpot } from "./MarineMap";
import { clock, default as ExplorerTime, type TimeControl } from "./ExplorerTime";
import ExplorerLegend from "./ExplorerLegend";
import { cameraFor, guides, windAtBreak } from "@/lib/mapDiscovery";
import { groupPlays } from "@/lib/webcams";
import { Neighbors, type Discovery } from "./ExplorerPlaces";
import ExplorerMenu, { type ExplorerNav, type LayerControls, type TrailControl, type Menu } from "./ExplorerMenu";
import ExplorerProfile, { lengthLabel, snowLabel, type Amounts } from "./ExplorerProfile";
import { coverage, layerBounds, windReading, waveReading, radarReading } from "./explorerReadings";
import type { Bounds, Position, Section } from "./sections";
import { contourInterval, reliefExaggeration } from "./StylizedTerrainLayer";
import type { TerrainSample } from "./terrainSample";
import "./explorer.css";

type Props = {
  discovery: Discovery; children: ReactNode; nav: ExplorerNav; face: Face; pick: (f: Face) => void;
  place?: Place; spot?: MapSpot; unit: Unit; tide?: string; view: MapView;
  change: (next: Partial<MapView>) => void; controls: LayerControls; time: TimeControl;
  reset: () => void; zoom: (amount: 1 | -1) => void; rotate: (degrees: number) => void;
  camera: { zoom: number; pitch: number; bearing: number; box: Bounds } | null;
  report: () => void; notice?: string | null; snow: Amounts | null; origin?: string; ground?: string;
  chart: SwellChart | null; weather: WeatherPlanes | null; temperature?: Array<[number,string]>;
  radarImage?: HTMLImageElement; scanTime?: number; radarNote?: string | null;
  runs: TrailControl; section: Section | null; pending: boolean; cursor: number; select: (i: number) => void;
  probe: Position | null; clear: () => void; onRadar: () => void; onForecast: () => void;
  terrainSample?: TerrainSample | null; onMountains: () => void;
};

function MapGrip({layout, set}: {layout: MapLayout; set: (value: MapLayout) => void}) {
  const drag = useRef<{ id: number; y: number; t: number; moved: boolean } | null>(null);
  const suppress = useRef(false);
  const toggle = () => set(layout === "focus" ? "expand" : "focus");
  const stop = (button: HTMLButtonElement) => {
    drag.current = null;
    button.closest<HTMLElement>(".ex-panel")?.style.removeProperty("--pull");
  };
  return <button type="button" className="ex-grip" aria-label={layout === "focus" ? "Show readings" : "More map"}
    aria-expanded={layout !== "focus"}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      suppress.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id:e.pointerId, y:e.clientY, t:e.timeStamp, moved:false };
    }}
    onPointerMove={e => {
      const active = drag.current;
      if (e.pointerId !== active?.id) return;
      const dy = e.clientY - active.y;
      if (Math.abs(dy) > 6) active.moved = true;
      if (active.moved) e.currentTarget.closest<HTMLElement>(".ex-panel")?.style.setProperty("--pull", Math.max(-26,Math.min(38,dy*.45))+"px");
    }}
    onPointerUp={e => {
      const active = drag.current;
      if (e.pointerId !== active?.id) return;
      const dy = e.clientY - active.y;
      suppress.current = active.moved || Math.abs(dy) > 6;
      if (suppress.current) set(dragLayout(layout, dy, dy/Math.max(16,e.timeStamp-active.t)));
      stop(e.currentTarget);
    }}
    onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) stop(e.currentTarget); }}
    onPointerCancel={e => stop(e.currentTarget)}
    onKeyDown={e => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        set(e.key === "ArrowDown" ? "focus" : layout === "focus" ? "expand" : "profile");
      }
    }}
    onClick={e => { if (!suppress.current || e.detail === 0) toggle(); suppress.current = false; }}>
    <i/><span>{layout === "focus" ? "Readings" : "More map"}</span>
  </button>;
}

function Measure({text}: {text: string}) {
  const match = text.match(/^([~<]?[\d.,–-]+) (in|cm|ft|m|kt)$/);
  return match ? <>{match[1]}<small> {match[2]}</small></> : <span>{text}</span>;
}

const coordinates = ([lon,lat]: Position) => Math.abs(lat).toFixed(3) + "°" + (lat < 0 ? "S" : "N") + "  " +
  Math.abs(lon).toFixed(3) + "°" + (lon < 0 ? "W" : "E");

export default function MapExplorer(p: Props) {
  const { nav, face, place, unit, view, controls: c, time: t, camera, probe, section } = p;
  const s = c.state, a = c.act, surf = face === "surf", snow = face === "snow", wx = face === "weather";
  const [menu, setMenu] = useState<Menu | null>(null);
  const navigation = { face, select: p.pick, openFeed: () => openSaved(nav.feedHref) };
  useDock("map", navigation);
  const active = view.layout, profile = active === "profile", focus = active === "focus";
  const set = (layout: MapLayout) => p.change({ layout });
  const latest = t.side === "radar" ? t.radar : null;
  const at = latest?.frames[t.index]?.t ?? t.t;
  const selected = useMemo<Position | null>(() => {
    const summit = place?.mountain?.summit;
    return summit ? [summit[0], summit[1]] : place ? [place.lon, place.lat] : null;
  }, [place]);
  const station = p.spot;
  const cams = useMemo(() => place && cameraFor(p.discovery.cameras,place),[place,p.discovery.cameras]);
  const wind = place && surf ? windAtBreak(place,station) : "unknown";
  function choose(value: Place) {
    p.clear();
    if (value.id === place?.id) p.reset();
    else nav.select(value);
  }
  const guide = snow && place ? guides[place.id] : null;
  const weather = selected && windReading(p.weather, selected[0], selected[1], unit);
  const hit = useMemo(() => selected && latest ? radarReading(latest,p.radarImage,selected) : "—",
    [latest,p.radarImage,selected]);
  const probed = useMemo(() => {
    if (!probe) return null;
    if (latest) return radarReading(latest,p.radarImage,probe);
    if (snow) {
      const sample = p.terrainSample;
      if (!sample) return sample === undefined ? "Reading terrain…" : "No elevation sample";
      const slope = sample.slope == null ? "" : " · ≈" + Math.round(sample.slope) + "°" +
        (sample.aspect == null ? "" : " " + compass(sample.aspect));
      return lengthLabel(sample.metres,unit) + slope;
    }
    if (surf && s.depth && !s.swell) {
      const sample = p.terrainSample;
      if (!sample) return sample === undefined ? "Reading depth…" : "No mapped depth";
      const metres = Math.abs(sample.metres);
      const amount = metres * (unit === "m" ? 1 : 1/.3048);
      return "≈" + amount.toLocaleString("en-US",{maximumFractionDigits:amount < 10 ? 1 : 0}) + " " + unit + " deep";
    }
    if (surf) return waveReading(p.chart,probe,unit);
    const point = windReading(p.weather,probe[0],probe[1],unit);
    return point.temperature === "—" ? "Outside weather grid" : point.temperature + " · " + point.wind;
  }, [latest,probe,p.radarImage,surf,snow,s.depth,s.swell,p.terrainSample,p.chart,unit,p.weather]);
  const zoom = camera?.zoom ?? 10;
  const scale = camera ? Math.min(reliefExaggeration(zoom),s.radar ? 2.5 : Infinity) * Math.min(1,camera.pitch / 55) : 0;
  const bounds = layerBounds(face,p.chart,latest,p.weather);
  const outside = camera && !c.terrain && !(surf && !s.swell && !latest) ? coverage(bounds, camera.box) : "";
  const amount = (level: 0 | 1 | 2) => snowLabel(p.snow?.[level] ?? null,unit);
  const source = section?.source ?? (surf ? "NOAA GFS-Wave · offshore height on a 0.25° grid. Breaks show estimated surf faces. Arrows point in the direction of travel. NOAA CRM and ETOPO seafloor relief is for exploration only."
    : snow ? "NOAA NBM · new snow accumulates from the start of this forecast run. Trail geometry from OpenSkiMap and OpenStreetMap. Check the resort for open trails."
    : "NOAA MRMS and ECCC radar. Models may fill gaps beyond radar range. Echo tops are available only for a matching scan.");
  const status = p.notice || (surf && (nav.stale || p.chart?.stale) ? "Forecast update delayed" : "");
  const short = s.snowView.show === "ground" && snow && !c.terrain;
  const terrain = snow && (c.terrain || short);
  const mainValue = !place ? "—" : latest ? hit : surf ? station ? faceLabel(station.face_ft,unit).replace("~","") : "—"
    : terrain ? lengthLabel(place.mountain!.summit_m,unit) : snow ? amount(0) : weather?.temperature ?? "—";
  const headline = latest ? "Radar" : surf ? "Surf face" : terrain ? "Elevation" : snow ? "Summit snow" : "Air temp";
  const details = surf ? [
    ["Swell",station?.tp != null && station.dp != null ? Math.round(station.tp) + " s · " + compass(station.dp) : "—"],
    [wind !== "unknown" ? wind : "Wind",station?.windKts != null && station.windFrom != null ? Math.round(station.windKts)+" kt "+compass(station.windFrom) : "—"],
    ["Tide",p.tide?.split(" · ")[0] || "—"],
  ] : snow ? (["Summit","Mid","Base"] as const).map((label,i) => {
    const m = place?.mountain;
    return [label, terrain && m ? lengthLabel([m.summit_m,m.mid_m,m.base_m][i],unit) : amount(i as 0|1|2)];
  }) : [["Wind",weather?.wind ?? "—"],["Air temp",weather?.temperature ?? "—"],[latest ? "Scan" : "Model",latest ? clock(at) : "Forecast"]];
  const noSample = profile && !section;
  const missing = p.pending ? "Loading section…" : wx ? (!latest ? "Choose Radar to inspect echo tops." : p.radarNote || "No matching echo-top scan.") :
    surf ? "No depth section for this break." : "Elevation section unavailable.";
  const report = place?.name || (surf ? "Find a break" : snow ? "Find a mountain" : "Choose a place");
  const button = (text:string, pressed:boolean, click:() => void) => <button type="button" aria-pressed={pressed} onClick={click}>{text}</button>;
  const saved = !!place && nav.stars.includes(place.id);
  return <div className="ne-explorer" data-mode={face} data-layout={active}>
    <header className="ex-header">
      <button className="ex-back" type="button" aria-label="Back to feed" onClick={() => window.history.pushState(null,"",nav.feedHref)}>
        <Glyph name="back" size={18}/>Feed
      </button>
      <div className="ex-logo"><LogoMark size={28}/>Nor’easter</div>
      <ForecastNav {...navigation}/>
      <div className="ex-right">
        <button aria-label="Find a place" onClick={() => setMenu("search")}><Glyph name="search" size={19}/></button>
        <button aria-label="Map settings" onClick={() => setMenu("settings")}><Icon name="adjust"/></button>
      </div>
    </header>
    <div className="ex-stage" data-transect={surf && profile && section && zoom >= 9 ? "" : undefined}>
      {p.children}
      <div className="ex-toolbar">
        <div className="ex-segments">
          {surf && <>{button("Swell",s.swell && !s.depth,() => { if (s.depth) a.depth(); if (!s.swell) a.swell(); })}
            {button("Seafloor",s.depth,() => { if (!s.depth) a.depth(); if (s.swell) a.swell(); })}</>}
          {snow && <>{button(short ? "Depth" : "New snow",!c.terrain,() => { if (c.terrain) c.toggleTerrain(); else if (short) a.snowView({show:"new"}); })}
            {button("Terrain",c.terrain,c.toggleTerrain)}</>}
          {wx && <>{button("Wind",!latest && s.wind,p.onForecast)}{button("Radar",s.radar && t.side === "radar",p.onRadar)}</>}
        </div>
        <div className="ex-right">
          <button type="button" className="ex-profile-button" aria-pressed={profile} aria-label="Cross section" onClick={() => set(profile ? "expand" : "profile")}><Glyph name="charts" size={17}/><span>Section</span></button>
          <button type="button" aria-label="3D terrain" className="ex-tilt" disabled={c.flatOnly} title={c.flatOnly ? "2D at the regional boundary" : "3D terrain"} aria-pressed={view.tilted} onClick={a.tilt}><Glyph name="cube" size={17}/>3D</button>
          <button type="button" aria-label="Map layers" aria-haspopup="dialog" onClick={() => setMenu("layers")}><Glyph name="layers" size={19}/></button>
        </div>
      </div>
      {probe && <div className="ex-probe" role="status">
        <div><small>{snow && !p.terrainSample ? "Terrain sample" : coordinates(probe)}</small><b>{probed}</b></div>
        <button aria-label="Clear point" onClick={p.clear}><Glyph name="close" size={16}/></button>
      </div>}
      {!probe && (outside || status || nav.toast) && <div className="ex-notice" role="status">{nav.toast || outside || status}</div>}
      <div className="ex-tools">
        <button aria-label="Show all New England" title="All New England" onClick={a.frame}><Glyph name="frame" size={19}/></button>
        <div>
          <button aria-label="Zoom in" onClick={() => p.zoom(1)}><Glyph name="plus" size={18}/></button>
          <button aria-label="Zoom out" onClick={() => p.zoom(-1)}><Glyph name="minus" size={18}/></button>
        </div>
        <button aria-label="Return to selected place" title="Return to selected place" onClick={p.reset}><Icon name="target"/></button>
        {view.tilted && <div className="ex-orbit" role="group" aria-label="Rotate map">
          <button aria-label="Turn left" onClick={() => p.rotate(-30)}><Glyph name="back" size={17}/></button>
          <button className="ex-compass" aria-label="Reset north" onClick={() => p.rotate(0)}>
            <span style={{transform: "rotate(var(--north, 0deg))"}}>N<i/></span>
          </button>
          <button aria-label="Turn right" onClick={() => p.rotate(30)}><Glyph name="chevron" size={17}/></button>
        </div>}
      </div>
      <ExplorerLegend zoom={zoom} pitch={camera?.pitch ?? 0} state={s} unit={unit} radar={latest?.legend} temperature={p.temperature} terrain={c.terrain} interval={contourInterval(zoom)} scale={scale}/>
      <div className="ex-credit">© OpenStreetMap · AWS · NOAA{snow && !!c.paths && " · OpenSkiMap"}</div>
    </div>
    <aside className="ex-panel" aria-label="Map details">
      <MapGrip layout={active} set={set}/>
      <div className="ex-layout">
        {(["expand","focus","profile"] as const).map(mode =>
          <button key={mode} aria-pressed={active===mode} onClick={() => set(mode)}>{mode==="expand"?"Readings":mode==="focus"?"Map only":"Cross section"}</button>)}
      </div>
      <div className="ex-place">
        <button className="ex-title" onClick={() => setMenu("search")} aria-label={"Change location, " + report}>
          <small>{(latest ? "Scan" : snow && !terrain && p.origin ? "Since "+clock(Date.parse(p.origin)) : place?.region ?? "Regional") + " · " +headline}</small>
          <strong><span>{report}</span><i aria-hidden="true"/></strong>
        </button>
        <button className="ex-value" onClick={place ? p.report : () => setMenu("search")} aria-label={"Open report for " + report + ", " + mainValue}>
          <b><Measure text={mainValue}/></b><Glyph name="chevron" size={17}/>
        </button>
      </div>
      {profile && (noSample ? <div className="ex-none" role="status">{missing}{wx && !latest && <button onClick={p.onRadar}>Show radar</button>}</div> :
        <ExplorerProfile pickTrail={snow && p.runs.choices.length ? () => setMenu("trails") : undefined}
          trailName={p.runs.choices.find(run => run.index === p.runs.selected)?.title}
          scanTime={wx && p.scanTime ? clock(p.scanTime) : undefined}
          line={section!} unit={unit} mountain={snow ? place?.mountain : undefined} snow={short ? null : p.snow} cursor={p.cursor} select={p.select}/>)}
      <dl className="ex-metrics">{details.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="ex-shortcuts">
        <button aria-label={saved ? "Remove favorite" : "Save favorite"} aria-pressed={saved} disabled={!place} onClick={() => place && toggleStar(place.id)}><Icon name="Saved"/></button>
        <button type="button" onClick={() => setMenu("search")}><Glyph name="cards" size={17}/>{snow ? "Mountains" : surf ? "Breaks" : "Places"}</button>
        {cams && <button className="ex-cam-open" type="button" onClick={() => p.discovery.watch(cams.group)}
          aria-label={cams.nearby ? "Nearby webcam at " + cams.group.title : "Webcams at " + cams.group.title}>
          <Glyph name="cam" size={17}/>{cams.nearby ? "Nearby" : !groupPlays(cams.group) ? "Source" : cams.group.cams.length > 1 ? cams.group.cams.length+" cams" : "Watch"}
        </button>}
        <button type="button" onClick={p.report} disabled={!place}>{wx ? "Feed" : "Report"} <Glyph name="chevron" size={14}/></button>
      </div>
      <div className="ex-desktop">
        {guide && <a className="ex-guide" href={guide.url} target="_blank" rel="noopener noreferrer">{guide.name} · Local guidance ↗</a>}
        <Neighbors face={face} data={p.discovery} current={place} unit={unit} at={at} nav={nav} choose={choose}/>
        {wx && <p>{latest ? latest.legend.note : "Tap a location for forecast temperature and wind. Switch to Radar for recent scans."}</p>}
        {wx && p.scanTime && <p>Echo tops · {clock(p.scanTime)} ET</p>}
        <details className="ex-context"><summary>Map details {selected && <small>{coordinates(selected)}</small>}</summary>
          <p>{source}</p>
          {view.tilted && <p>Relief {scale.toFixed(1)}× · {contourInterval(zoom)} m contours. Use two fingers or right-click and drag to rotate.</p>}
          {snow && c.trails && !!c.paths && <p>Trail lines show mapped routes. Check with the resort for current openings.</p>}
          {surf && p.chart && <p>Wave grid · {clock(Date.parse(p.chart.validTime))} ET</p>}
        </details>
      </div>
      <ExplorerTime control={t} face={face} origin={p.origin} ground={short ? p.ground : undefined}/>
      {focus && <button className="ex-expand" onClick={() => set("expand")}>Readings</button>}
    </aside>
    {menu && <ExplorerMenu runs={p.runs} current={place} data={p.discovery} at={at} choose={choose} browse={p.onMountains} menu={menu} close={() => setMenu(null)} nav={nav} face={face} controls={c} unit={unit} source={source}/>}
  </div>;
}
