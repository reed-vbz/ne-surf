"use client";

import { useMemo, useRef, useState } from "react";
import Glyph from "@/components/ui/Glyph";
import type { Place } from "@/components/feed/model";
import { TIER_WORD } from "@/lib/colors";
import { compass } from "@/lib/fmt";
import { faceLabel } from "@/lib/display";
import { regions } from "@/lib/mountainBrowser";
import type { Unit } from "@/lib/units";
import type { Face } from "@/lib/faces";
import type { SnowPoints } from "@/lib/snow";
import {
  areaCode, byValue, guides, inCategory, matchesQuery, nearbyPlaces, regionalPlace, windAtBreak,
  type CameraIndex, type Category,
} from "@/lib/mapDiscovery";
import type { CamGroup } from "@/lib/webcams";
import type { MapSpot } from "./MarineMap";
import type { ExplorerNav } from "./ExplorerMenu";
import { snowLabel, lengthLabel } from "./ExplorerProfile";
import { clock } from "./ExplorerTime";
import { mountainAmounts } from "./explorerReadings";

export type Discovery = {
  cameras: CameraIndex; tide?: string; watch: (group: CamGroup) => void;
  spots: Map<string, MapSpot>; points: SnowPoints | null; time: number | null;
};

type Props = {
  face: Face; nav: ExplorerNav; unit: Unit; data: Discovery; at: number;
  current?: Place; choose: (place: Place) => void;
};

const categories: Record<Face, Category[]> = {
  snow:["All", "Ski areas", "Peaks", "Backcountry"],
  surf:["All", "Offshore", "Glassy", "Beach"],
  weather:["All", "Breaks", "Mountains"],
};

export const distance = (km:number, unit:Unit) => {
  const d = unit === "ft" ? km / 1.609344 : km;
  return (d < .1 ? "<0.1" : d.toFixed(d < 10 ? 1 : 0)) + (unit === "ft" ? " mi" : " km");
};

function Reading({place:p, data, unit, face}: {place: Place; data: Discovery; unit: Unit; face: Face}) {
  const station = data.spots.get(p.id);
  const level = p.mountain && lengthLabel(p.mountain.summit_m,unit);
  if (face === "weather") return <span className="ex-stat"><small>{p.spot ? "Break" : "Summit"}</small>{level ?? p.region}</span>;
  if (p.mountain) {
    const total = mountainAmounts(data.points,p.id,data.time)?.[0];
    return <span className="ex-stat">{snowLabel(total ?? null,unit)}<small>{level}</small></span>;
  }
  return station ? <span className="ex-stat" data-tier={station.tier}>
    {faceLabel(station.face_ft,unit).replace("~","")}<small>{TIER_WORD[station.tier]}</small>
  </span> : <span className="ex-stat">—</span>;
}

function notes(p: Place, spot?: MapSpot) {
  if (!p.spot) return p.region;
  const wind = windAtBreak(p,spot);
  const period = spot?.tp != null ? Math.round(spot.tp) + "s" : "";
  return [p.region,p.spot.break_type,wind === "unknown" ? p.spot.skill : Math.round(spot!.windKts!) + " kt " + wind,period]
    .filter(Boolean).join(" · ");
}

export function Neighbors({current, face, nav, unit, data, choose, at, detail}:Props & {detail?:boolean}) {
  const list = useMemo(() => current ? nearbyPlaces(nav.places,current,face,detail ? 5 : 3) : [],[nav.places,current,face,detail]);
  if (!list.length || !current || face === "weather") return null;
  const s = current.spot, forecast = data.spots.get(current.id);
  const label = windAtBreak(current,forecast);
  return <section className="ex-neighbors">
    {detail && <>
      <div className="ex-compare-current">
        <div><small>{s ? "Surf face" : "New snow"} · {clock(at)} ET</small><strong>{current.name}</strong></div>
        <Reading place={current} data={data} unit={unit} face={face}/>
      </div>
      {!s && data.points && <p>Summit totals since {clock(Date.parse(data.points.origin))} ET</p>}
    </>}
    {s && <details className="ex-fit" open={detail || undefined}>
      <summary>Break profile <span>{label !== "unknown" ? label : s.break_type}</span></summary>
      <dl>
        <div><dt>{s.break_type} · {s.skill}</dt><dd>Faces {compass(s.facing_deg)}</dd></div>
        <div className="ex-fit-head"><dt>Conditions</dt><dd>Selected</dd><dd>Preferred</dd></div>
        <div><dt>Swell</dt><dd>{forecast?.dp != null && forecast.tp != null ? compass(forecast.dp) + " · " + Math.round(forecast.tp) + " s" : "—"}</dd><dd>{compass(s.swell.ideal_deg)} · {s.swell.ideal_period_s} s</dd></div>
        <div><dt>Wind</dt><dd>{forecast?.windFrom != null && forecast.windKts != null ? compass(forecast.windFrom) + " · " + Math.round(forecast.windKts) + " kt" : "—"}</dd><dd>{compass(s.wind.offshore_deg)} offshore</dd></div>
        <div><dt>Tide</dt><dd>{data.tide?.split(" · ").slice(0,2).join(" · ") || "—"}</dd><dd>{s.tide.preferred.join(" / ")}{s.tide.phase && s.tide.phase !== "any" ? " · " + s.tide.phase : ""}</dd></div>
      </dl>
    </details>}
    <h3>Nearby {face === "snow" ? "summits" : "breaks"}</h3>
    {list.map(({p,km}) => <button key={p.id} type="button" onClick={() => choose(p)}>
      <span>{p.name}<small>{distance(km,unit)}{p.spot ? " · " + notes(p,data.spots.get(p.id)).split(" · ").slice(2).join(" · ") : " · " + areaCode(p)}</small></span>
      <Reading place={p} data={data} unit={unit} face={face}/>
      <Glyph name="chevron" size={15}/>
    </button>)}
  </section>;
}

export default function ExplorerPlaces({face, nav, unit, data, at, current, choose, close}: Props & {close:()=>void}) {
  const surf = face === "surf", snow = face === "snow";
  const [query,setQuery] = useState("");
  const [category,setCategory] = useState<Category>("All");
  const [scope,setScope] = useState("");
  const [order,setOrder] = useState(surf ? "quality" : "name");
  const [cams,setCams] = useState(false);
  const [saved,setSaved] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const all = useMemo(() => nav.places.filter(p => regionalPlace(p) && (surf ? p.spot : snow ? p.mountain : true)),[nav.places,surf,snow]);
  const states = useMemo(() => Array.from(new Set(all.map(areaCode))).filter(Boolean).sort(),[all]);
  const matches = useMemo(() => {
    const stars = new Set(nav.stars);
    return all.filter(p => (!scope || areaCode(p) === scope) &&
      (!cams || data.cameras.direct.has(p.id)) && (!saved || stars.has(p.id)) &&
      inCategory(p,category,data.spots.get(p.id)) && matchesQuery(p,query))
      .map(p => ({ p, value: order === "snow" ? mountainAmounts(data.points,p.id,data.time)?.[0] :
        order === "quality" ? data.spots.get(p.id)?.score : order === "height" ? data.spots.get(p.id)?.face_ft :
        order === "elevation" ? p.mountain?.summit_m : null }))
      .sort((a,b) => byValue(a.value,b.value) || a.p.name.localeCompare(b.p.name)).map(row => row.p);
  },[nav.stars,all,scope,cams,saved,category,query,order,data.spots,data.points,data.time,data.cameras]);
  const backcountry = category === "Backcountry";
  const reset = () => { setCategory("All"); setSaved(false); setCams(false); setQuery(""); setScope(""); };
  return <div className="ex-discovery" onChange={() => { if (list.current) list.current.scrollTop = 0; }}>
    <input type="search" aria-label="Search places" value={query}
      placeholder={surf ? "Break or state" : snow ? "Mountain, area or state" : "Break, mountain or state"}
      onChange={e => setQuery(e.target.value)} />
    <div className="ex-categories">
      {categories[face].map(c => <button key={c} aria-pressed={c === category} onClick={() => {setCategory(c); list.current?.scrollTo(0,0);}}>{c}</button>)}
    </div>
    <div className="ex-filter">
      <select aria-label="State or province" value={scope} onChange={e => setScope(e.target.value)}>
        <option value="">All states</option>{states.map(s => <option value={s} key={s}>{regions[s] || s}</option>)}
      </select>
      {(surf || snow) && <select aria-label="Sort places" value={order} onChange={e => setOrder(e.target.value)}>
        {surf && <><option value="quality">Best surf</option><option value="height">Wave height</option></>}
        {snow && <><option value="snow">Most snow</option><option value="elevation">Elevation</option></>}
        <option value="name">A – Z</option>
      </select>}
      <button aria-label="Webcams only" title="Webcams only" aria-pressed={cams} onClick={() => {setCams(!cams); list.current?.scrollTo(0,0);}}><Glyph name="cam" size={18}/></button>
      <button aria-label="Saved only" title="Saved only" aria-pressed={saved} onClick={() => {setSaved(!saved); list.current?.scrollTo(0,0);}}><Glyph name="star" size={18}/></button>
    </div>
    <div className="ex-found"><span>{matches.length} {matches.length === 1 ? "place" : "places"}</span>
      {snow && data.points && data.time != null ? "Snow since " + clock(Date.parse(data.points.origin)) :
        surf && Number.isFinite(at) ? "Surf · " + clock(at) + " ET" : "Northeast"}</div>
    {backcountry && <p className="ex-advice">Area forecasts only. Check local access, closures and avalanche conditions before a trip.</p>}
    <div ref={list} className="ex-results">
      {matches.map(p => {
        const group = data.cameras.direct.get(p.id);
        const guide = backcountry ? guides[p.id] : null;
        return <div className="ex-choice" key={p.id}>
          <div>
            <button aria-current={current?.id === p.id ? "location" : undefined} onClick={() => choose(p)}>
              <span>{guide?.name ?? p.name}<small>{guide ? "Forecast · " + p.name : notes(p,data.spots.get(p.id))}</small></span>
              <Reading place={p} data={data} unit={unit} face={face}/>
              {!group && <Glyph name="chevron" size={15}/>}
            </button>
            {group && <button aria-label={"Open cameras for " + p.name} onClick={() => {close(); data.watch(group);}}><Glyph name="cam" size={17}/></button>}
          </div>
          {guide && <a href={guide.url} target="_blank" rel="noopener noreferrer">{guide.source} ↗</a>}
        </div>;
      })}
      {!matches.length && <div className="ex-empty"><p>No places match these filters.</p><button onClick={reset}>Clear filters</button></div>}
    </div>
  </div>;
}
