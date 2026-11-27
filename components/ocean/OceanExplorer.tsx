"use client";
import { useEffect, useRef, useState } from "react";
import { Map as MLMap, Marker, NavigationControl, setWorkerUrl, type StyleSpecification } from "maplibre-gl";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { MaskExtension } from "@deck.gl/extensions";
import { terrainLayers } from "../map/TerrainLayers";
import { USGS_TOPO_SOURCE, TERRAIN_CREDIT } from "@/lib/basemaps";
import { GeoJsonLayer, TextLayer } from "@deck.gl/layers";
import SmoothOceanLayer from "./SmoothOceanLayer";
import type { FeatureCollection } from "geojson";
import "maplibre-gl/dist/maplibre-gl.css";
import { resolveDataSource } from "@/lib/cache";
import { HEIGHT_STOPS, WIND_STOPS, fetchOceanFrame, heightField, oceanCell, oceanSample, oceanValue, propagationVector, validOceanIndex, type OceanFrame, type OceanIndex, type OceanMode } from "@/lib/ocean";
import "./ocean.css";

const STYLE: StyleSpecification = {version:8,sources:{"usgs-topo":USGS_TOPO_SOURCE},layers:[{id:"background",type:"background",paint:{"background-color":"#1b4180"}},{id:"usgs-topo",type:"raster",source:"usgs-topo",layout:{visibility:"none"},paint:{"raster-fade-duration":200}}]};
const landClip={extensions:[new MaskExtension()],maskId:"chart-land-mask",maskByInstance:false,maskInverted:true};
interface CountryLabel {name:string;position:[number,number];rank:number;minZoom?:number}
const TIME = new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",timeZone:"UTC",hour12:false});
const timeLabel = (iso:string)=>`${TIME.format(new Date(iso))} UTC`;
const MODES: [OceanMode,string][] = [["total","Total waves"],["swell1","Swell 1"],["swell2","Swell 2"],["swell3","Swell 3"],["wind","Ocean wind"]];
// New England, Long Island, Nova Scotia and the adjacent offshore swell field.
const NEW_ENGLAND: [[number,number],[number,number]] = [[-74.5,40],[-63.5,45.5]];
const fmt = (n:number|null|undefined,suffix:string,digits=1)=>n==null?"—":`${n.toFixed(digits)} ${suffix}`;
setWorkerUrl("/vendor/maplibre/maplibre-gl-worker.mjs");

function frameImage(frame: OceanFrame, mode: OceanMode): HTMLCanvasElement {
  // Native 0.25° centres, north-first; bitmap shader performs lat/lon reprojection.
  // The map is Mercator: polar caps beyond 85° are not displayed.
  const width=1440, height=681, canvas=document.createElement("canvas");
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext("2d")!, pixels=ctx.createImageData(width,height), name=heightField(mode);
  const values=frame.fields[name], wet=frame.fields.hs;
  for(let row=0;row<height;row++) for(let col=0;col<width;col++) {
    const cell=(700-row)*width+col, raw=values[cell];
    const p=(row*width+col)*4;
    pixels.data[p+3]=255; // Data channels must not be premultiplied away on land.
    if(raw===65535||wet[cell]===65535) continue;
    pixels.data[p]=raw>>8;pixels.data[p+1]=raw&255;pixels.data[p+2]=255;
  }
  ctx.putImageData(pixels,0,0);return canvas;
}

export default function OceanExplorer({onRegion}:{onRegion:(validTime:string|null)=>void}) {
  const container=useRef<HTMLDivElement>(null), canvas=useRef<HTMLCanvasElement>(null), map=useRef<MLMap|null>(null), deck=useRef<MapboxOverlay|null>(null);
  const [cartographyError,setCartographyError]=useState<string|null>(null);
  const [cartography,setCartography]=useState<{land:FeatureCollection;labels:CountryLabel[];borders:FeatureCollection}|null>(null);
  const [terrain,setTerrain]=useState(true), [topographic,setTopographic]=useState(false), [showWaves,setShowWaves]=useState(true);
  const [cameraRevision,setCameraRevision]=useState(0);
  const [retry,setRetry]=useState(0), [ready,setReady]=useState(false), [index,setIndex]=useState<OceanIndex|null>(null), [base,setBase]=useState(""), [step,setStep]=useState(0);
  const [result,setResult]=useState<{key:string;frame:OceanFrame|null;error:string|null}|null>(null), [mode,setMode]=useState<OceanMode>("total"), [playing,setPlaying]=useState(false), [motion,setMotion]=useState(true);
  const [indexError,setIndexError]=useState<string|null>(null), [probe,setProbe]=useState<[number,number]|null>(null), [details,setDetails]=useState(false);
  const performanceLabel=useRef<HTMLOutputElement>(null), metrics=useRef({rasterMs:0,frameMs:0,fps:0});
  const cache=useRef(new Map<string,OceanFrame>()), [clock,setClock]=useState(()=>Date.now());
  const requestedKey=index ? `${base}/${index.steps[step].file}` : "";
  const frame=result?.key===requestedKey ? result.frame : null;
  const error=cartographyError ?? indexError ?? (result?.key===requestedKey ? result.error : null);
  const loading=!frame&&!error;
  const state=useRef({frame,mode,motion,showWaves});
  const regionRef=useRef(onRegion);
  useEffect(()=>{regionRef.current=onRegion;},[onRegion]);
  useEffect(()=>{state.current={frame,mode,motion,showWaves};},[frame,mode,motion,showWaves]);

  useEffect(()=>{let live=true;Promise.all([fetch("/data/terrain/land.geojson").then(r=>{if(!r.ok)throw Error("land");return r.json();}),fetch("/data/terrain/towns.json").then(r=>{if(!r.ok)throw Error("labels");return r.json();}),fetch("/data/terrain/borders.geojson").then(r=>{if(!r.ok)throw Error("borders");return r.json();})]).then(([land,labels,borders])=>{if(live){setCartography({land,labels,borders});setCartographyError(null);}}).catch(()=>{if(live)setCartographyError("Chart coastline unavailable. Retry forecast to reload the chart.");});return()=>{live=false;};},[retry]);

  useEffect(()=>{
    let live=true, signature="", busy=false;
    const controller=new AbortController();
    async function load() {
      if(busy)return;busy=true;
      try {
        const source=await resolveDataSource();
        const oceanBase=(process.env.NEXT_PUBLIC_OCEAN_CACHE_BASE ?? source.base).replace(/\/$/, "");
        const response=await fetch(`${oceanBase}/ocean/index.json`,{cache:"no-cache",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
        if(!response.ok) throw Error("Ocean forecast is unavailable. New England remains available.");
        const next=await response.json() as OceanIndex;
        if(!validOceanIndex(next)) throw Error("Ocean forecast metadata failed validation.");
        const nextSignature=`${oceanBase}|${next.cycle}|${next.steps.map(s=>s.sha256).join()}`;
        if(live)setIndexError(null);
        if(live && nextSignature!==signature) {signature=nextSignature;setIndexError(null);setBase(oceanBase);setIndex(next);const selected=state.current.frame?.step.valid_time;const target=selected?Date.parse(selected):Date.now();setStep(Math.max(0,next.steps.reduce((best,s,n)=>Math.abs(Date.parse(s.valid_time)-target)<Math.abs(Date.parse(next.steps[best].valid_time)-target)?n:best,0)));}
      } catch(e) {if(live){setIndexError(e instanceof Error?e.message:"Ocean forecast unavailable");setPlaying(false);}} finally {busy=false;}
    }
    void load();
    const timer=setInterval(()=>setClock(Date.now()),60000);
    const refresh=setInterval(()=>{if(!document.hidden)void load();},600000);
    const visible=()=>{if(!document.hidden)void load();};document.addEventListener("visibilitychange",visible);
    return()=>{live=false;controller.abort();clearInterval(timer);clearInterval(refresh);document.removeEventListener("visibilitychange",visible);};
  },[retry]);

  useEffect(()=>{
    if(!index||!base) return;
    let live=true;const controller=new AbortController(), selected=index.steps[step], key=`${base}/${selected.file}`;
    (async()=>{
      try {
        const next=cache.current.get(key)??await fetchOceanFrame(base,index,selected,controller.signal);
        if(!live) return;
        cache.current.delete(key);cache.current.set(key,next);
        while(cache.current.size>2) cache.current.delete(cache.current.keys().next().value!);
        setResult({key,frame:next,error:null});
      } catch(e) {if(live){setResult({key,frame:null,error:e instanceof Error?e.message:"Ocean frame unavailable"});setPlaying(false);}}
    })();
    return()=>{live=false;controller.abort();};
  },[base,index,step,retry]);

  // Advance only after the selected frame actually renders; stop at the end.
  // Each screen is an actual 6-hour model output, never a temporal morph of partitions.
  useEffect(()=>{
    if(!playing||loading||!frame||!index) return;
    const timer=setTimeout(()=>{if(document.hidden) return; if(step>=index.steps.length-1)setPlaying(false);else setStep(step+1);},1400);
    return()=>clearTimeout(timer);
  },[playing,loading,frame,index,step]);
  useEffect(()=>{const hide=()=>{if(document.hidden)setPlaying(false);};document.addEventListener("visibilitychange",hide);return()=>document.removeEventListener("visibilitychange",hide);},[]);

  useEffect(()=>{
    if(!container.current) return;
    const m=new MLMap({container:container.current,style:STYLE,attributionControl:{customAttribution:TERRAIN_CREDIT},bounds:NEW_ENGLAND,fitBoundsOptions:{padding:{top:110,bottom:160,left:24,right:24}},minZoom:0.8,maxZoom:16,maxPitch:0,dragRotate:false,pitchWithRotate:false,renderWorldCopies:false});
    // Keep navigation regional; the opening overview is the furthest zoom out.
    m.setMaxBounds([[-78,35],[-55,50]]);
    m.setMinZoom(m.getZoom());
    m.addControl(new NavigationControl({showCompass:false}),"top-right");
    m.on("load",()=>{
      const mm=m as unknown as {transform?:unknown;_camera?:{transform?:unknown};painter?:{transform?:unknown}};
      if(mm.transform===undefined)Object.defineProperty(m,"transform",{get:()=>mm._camera?.transform??mm.painter?.transform,configurable:true});
      deck.current=new MapboxOverlay({interleaved:false,useDevicePixels:Math.min(window.devicePixelRatio||1,1.5),layers:[]});m.addControl(deck.current);m.touchZoomRotate.disableRotation();setReady(true);
    });
    m.on("click",e=>{
      const current=state.current;
      if(!current.showWaves||!current.frame||!oceanSample(current.frame,e.lngLat.lng,e.lngLat.lat)){setProbe(null);return;}
      setProbe([e.lngLat.lng,e.lngLat.lat]);
    });
    m.on("moveend",()=>setCameraRevision(v=>v+1));
    const target=document.createElement("button");target.className="ocean-region-pin";target.type="button";target.textContent="New England";target.setAttribute("aria-label","Open New England coastal forecast");
    target.onclick=e=>{e.stopPropagation();regionRef.current(state.current.frame?.step.valid_time??null);};
    const marker=new Marker({element:target}).setLngLat([-70.6,43.15]).addTo(m);
    map.current=m;
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");setMotion(!media.matches);
    const reduced=()=>setMotion(!media.matches);media.addEventListener("change",reduced);
    return()=>{media.removeEventListener("change",reduced);marker.remove();m.remove();map.current=null;deck.current=null;};
  },[]);

  useEffect(()=>{if(ready)map.current?.setLayoutProperty("usgs-topo","visibility",topographic?"visible":"none");},[ready,topographic]);

  useEffect(()=>{
    if(!ready||!deck.current) return;
    const start=performance.now(), image=frame?frameImage(frame,mode):null;
    metrics.current.rasterMs=performance.now()-start;
    // Declutter whole words in screen space (glyph-only GPU collisions leave
    // adjacent country names touching). The layout changes only after a move.
    const occupied: number[][]=[];
    const measuring=document.createElement("canvas").getContext("2d")!;
    measuring.font="600 10px Arial";
    const labels=(cartography?.labels??[]).filter(d=>{
      if(map.current!.getZoom()<(d.minZoom??5))return false;
      const p=map.current!.project(d.position), half=measuring.measureText(d.name.toUpperCase()).width/2;
      if(p.x+half<0||p.x-half>container.current!.clientWidth||p.y<0||p.y>container.current!.clientHeight)return false;
      const r=[p.x-half-7,p.y-10,p.x+half+7,p.y+10];
      if(occupied.some(k=>r[0]<k[2]&&r[2]>k[0]&&r[1]<k[3]&&r[3]>k[1]))return false;
      occupied.push(r);return true;
    });
    deck.current.setProps({layers:[
      new GeoJsonLayer({id:"chart-land-mask",data:cartography?.land,operation:"mask",filled:true,stroked:false,getFillColor:[255,255,255,255]}),
      ...(image?[-360,0,360].map(offset=>new SmoothOceanLayer({...landClip,visible:showWaves,id:`global-waves-${offset}`,image,wind:mode==="wind",bounds:[-180.125+offset,-85.125,179.875+offset,85.125],_imageCoordinateSystem:"lnglat",textureParameters:{minFilter:"nearest",magFilter:"nearest"},pickable:false})):[]),
      new GeoJsonLayer({id:"chart-land",visible:!topographic,data:cartography?.land,filled:true,stroked:true,getFillColor:[230,235,225,255],getLineColor:[255,255,255,170],getLineWidth:.65,lineWidthUnits:"pixels",wrapLongitude:true,pickable:false}),
      ...(!topographic&&terrain?terrainLayers("chart-land-mask"):[]),
      new GeoJsonLayer({id:"state-borders",visible:!topographic,data:cartography?.borders,filled:false,stroked:true,getLineColor:[103,120,114,150],getLineWidth:.8,lineWidthUnits:"pixels",pickable:false}),
      new TextLayer<CountryLabel>({id:"chart-country-labels",visible:!topographic,data:labels,getPosition:d=>d.position,getText:d=>d.name,getSize:12,getColor:[53,76,74,255],background:true,getBackgroundColor:[238,242,232,200],backgroundPadding:[3,2],fontFamily:"Arial, sans-serif",fontWeight:600,getTextAnchor:"middle",getAlignmentBaseline:"center",wrapLongitude:true,pickable:false}),
    ]});
  },[ready,frame,mode,cartography,cameraRevision,topographic,showWaves,terrain]);

  useEffect(()=>{
    if(!ready||!canvas.current||!map.current) return;
    const c=canvas.current, ctx=c.getContext("2d")!, m=map.current;
    let raf=0,last=0, dirty=true, measuredAt=performance.now(), frames=0, drawMs=0;
    const redraw=()=>{dirty=true;};m.on("move",redraw);m.on("resize",redraw);
    const draw=(now:number)=>{
      raf=requestAnimationFrame(draw);
      if(document.hidden||now-last<33) return;
      const {frame:f,mode:md,motion:moving}=state.current;
      if(!moving&&!dirty&&last) return;dirty=false;last=now;
      const started=performance.now();
      const w=c.clientWidth,h=c.clientHeight,dpr=Math.min(window.devicePixelRatio||1,1.5);
      if(c.width!==Math.round(w*dpr)||c.height!==Math.round(h*dpr)){c.width=Math.round(w*dpr);c.height=Math.round(h*dpr);}
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
      if(!f) return;
      const wind=md==="wind", partition=md.startsWith("swell")?md:"swell1", space=wind?38:46;
      for(let y=20;y<h;y+=space)for(let x=20;x<w;x+=space){
        const ll=m.unproject([x,y]), cell=oceanCell(f.index,ll.lng,ll.lat);if(cell===null)continue;
        if(oceanValue(f,"hs",cell)===null)continue;
        const hs=oceanValue(f,`${partition}_hs`,cell), period=oceanValue(f,`${partition}_tp`,cell), dir=oceanValue(f,wind?"wind_dir":`${partition}_dp`,cell), speed=oceanValue(f,"wind_speed",cell);
        if(dir===null||(!wind&&(hs===null||hs<.15||period===null||period<=0))||(wind&&(speed===null||speed<.3)))continue;
        const [east,north]=propagationVector(dir), phase=moving?(now/2400+(x*7+y*13)/997)%1:.5, offset=(phase-.5)*18;
        const px=x+east*offset, py=y-north*offset, size=wind?5:Math.min(10,3+(hs??0)*1.1), thick=wind?1:Math.min(1.7,.65+(hs??0)*.12);
        // Reject glyphs whose endpoints fall on NOAA's missing/land cells.
        let wet=true;
        for(const sign of [-1,1]){const edge=m.unproject([px+sign*north*size,py+sign*east*size]);const hit=oceanCell(f.index,edge.lng,edge.lat);if(hit===null||oceanValue(f,"hs",hit)===null)wet=false;}
        if(!wet)continue;
        ctx.save();ctx.translate(px,py);ctx.rotate(Math.atan2(-north,east));ctx.globalAlpha=moving?.14+.3*Math.sin(Math.PI*phase):.42;
        ctx.strokeStyle="#ffffff";ctx.lineWidth=thick;ctx.lineCap="round";ctx.beginPath();
        if(wind){ctx.moveTo(-size,0);ctx.lineTo(size,0);ctx.moveTo(size-4,-3);ctx.lineTo(size,0);ctx.lineTo(size-4,3);}
        else{ctx.moveTo(-2,-size);ctx.quadraticCurveTo(4,0,-2,size);}
        ctx.stroke();ctx.restore();
      }
      frames++;drawMs+=performance.now()-started;
      if(now-measuredAt>=1000){metrics.current.fps=frames*1000/(now-measuredAt);metrics.current.frameMs=drawMs/frames;measuredAt=now;frames=0;drawMs=0;}
      if(performanceLabel.current)performanceLabel.current.textContent=`${moving?Math.round(metrics.current.fps)+" fps":"Lines paused"} · glyph draw ${metrics.current.frameMs.toFixed(1)} ms · color raster ${metrics.current.rasterMs.toFixed(1)} ms`;
    };
    raf=requestAnimationFrame(draw);
    return()=>{cancelAnimationFrame(raf);m.off("move",redraw);m.off("resize",redraw);};
  },[ready,frame,mode,motion]);

  const sample=frame&&probe?oceanSample(frame,...probe):null;
  const selectedTime=index?.steps[step]?.valid_time;
  const stale=index&&(clock-Date.parse(index.cycle)>18*3600000||Date.parse(index.cycle)>clock+300000);
  const colorStops=mode==="wind"?WIND_STOPS:HEIGHT_STOPS;
  const scaleMax=mode==="wind"?50:16;
  const scaleGradient=`linear-gradient(90deg, ${colorStops.map(([v,c])=>`rgb(${c.join(",")}) ${100*v/scaleMax}%`).join(",")})`;
  const colorName=mode==="wind"?"10 m wind · knots":mode==="total"?"Total significant wave height · ft":`Swell ${mode.slice(-1)} significant height · ft`;
  return <main className="ocean-explorer">
    <div className="ocean-map" ref={container} aria-label="New England ocean forecast map" />
    <canvas className="ocean-glyphs" style={{visibility:showWaves?"visible":"hidden"}} ref={canvas} aria-hidden="true" />
    <header className="ocean-header">
      <div><span className="ocean-eyebrow">NOR’EAST</span><h1>New England</h1></div>
      <nav aria-label="Regional forecast"><button className="ocean-primary" onClick={()=>onRegion(selectedTime??null)}>New England</button></nav>
    </header>
    <div className="ocean-tools">
      <div className="ocean-modes" role="group" aria-label="Forecast layer">{MODES.map(([value,label])=><button key={value} aria-pressed={mode===value} onClick={()=>setMode(value)}>{label}</button>)}</div>
      <div className="ocean-tools-row"><div className="ocean-basemaps" role="group" aria-label="Land map"><button aria-pressed={!topographic&&terrain} onClick={()=>{setTopographic(false);setTerrain(true);}}>Terrain</button><button aria-pressed={!topographic&&!terrain} onClick={()=>{setTopographic(false);setTerrain(false);}}>Simple</button><button aria-pressed={topographic} onClick={()=>{setTopographic(true);setShowWaves(false);}}>Topo reference</button></div><button aria-pressed={showWaves} onClick={()=>{setShowWaves(v=>!v);setProbe(null);}}>{showWaves?"Hide waves":"Show waves"}</button><button onClick={()=>{const m=map.current;if(!m)return;m.setPadding({top:0,bottom:0,left:0,right:0});m.fitBounds(NEW_ENGLAND,{padding:{top:110,bottom:160,left:24,right:24},duration:0});setProbe(null);}}>Fit region</button><button aria-pressed={motion} onClick={()=>setMotion(v=>!v)}>{motion?"Pause lines":"Animate lines"}</button><button aria-expanded={details} onClick={()=>setDetails(v=>!v)}>Model & accuracy</button></div>
      {details&&<section className="ocean-method"><b>Direct NOAA model output</b><p>0.25° output grid (about 28 km north–south). Colors are smoothly interpolated between model cells; click readings use the original native cells. Smoothing adds no forecast resolution.</p><p>Land relief uses USGS 3DEP elevations; 10 ft elevation contours appear at close zoom (13+). Natural Earth supplies town labels and state borders. Terrain and ocean colors share one generalized coastline mask. Topo reference is a separate USGS reference map and hides waves when selected. Land elevation is not ocean bathymetry.</p><p>Moving crests indicate swell direction; width indicates partition Hs. Their spacing and motion are illustrative, not actual wavelength, speed or arrival time. In Total waves, lines show swell partition 1.</p><p>Play forecast advances actual 6-hour forecasts. Swell partition numbers can switch between systems; they are not persistent storm IDs. This is a deterministic forecast, not a live satellite observation or a validated surf-height prediction.</p><a href="https://polar.ncep.noaa.gov/waves/Model_Description.pdf" target="_blank" rel="noreferrer">NOAA model documentation ↗</a><output className="ocean-perf" ref={performanceLabel}>Measuring renderer…</output></section>}
    </div>
    {probe&&<aside className="ocean-probe"><button className="ocean-close" aria-label="Close ocean reading" onClick={()=>setProbe(null)}>×</button><span className="ocean-eyebrow">{Math.abs(probe[1]).toFixed(2)}°{probe[1]>=0?"N":"S"} · {Math.abs(((probe[0]+540)%360)-180).toFixed(2)}°{((probe[0]+540)%360)-180>=0?"E":"W"}</span>{sample?<><h2>{fmt(sample.hs===null?null:sample.hs*3.28084,"ft")} <small>total Hs</small></h2><p>Wind {fmt(sample.wind_speed===null?null:sample.wind_speed*1.94384,"kt")} · from {fmt(sample.wind_dir,"°",0)}</p>{[1,2,3].map(p=><div className="ocean-partition" key={p}><span>Swell {p}</span><b>{fmt(sample[`swell${p}_hs`]===null?null:sample[`swell${p}_hs`]!*3.28084,"ft")}</b><span>{fmt(sample[`swell${p}_tp`],"s")} · from {fmt(sample[`swell${p}_dp`],"°",0)}</span></div>)}<small>Nearest native model cell · {frame&&timeLabel(frame.step.valid_time)}<br/>Hs is not surf face height.</small></>:<p>{loading?"Loading selected forecast…":"No wet model cell here. Select open water."}</p>}</aside>}
    <footer className="ocean-timeline">
      <div className="ocean-scale"><span>{colorName}</span><div className="ocean-colorbar" style={{background:scaleGradient}}/><div className="ocean-scale-ticks">{(mode==="wind"?[0,20,40,60,80]:[0,10,20,30,40,50]).map(n=><span key={n} style={{left:`${100*n/(scaleMax*(mode==="wind"?1.94384:3.28084))}%`}}>{n}</span>)}</div></div>
      <div className="ocean-time-row"><button className="ocean-play" disabled={!frame||!!error} onClick={()=>{if(index&&step===index.steps.length-1)setStep(0);setPlaying(v=>!v);}}>{playing?"Ⅱ Pause forecast":"▶ Play forecast"}</button><div><strong>{selectedTime?timeLabel(selectedTime):"Loading NOAA forecast"}</strong><span className={stale?"ocean-stale":""}>{index?`${stale?"Stale run · ":""}Run ${timeLabel(index.cycle)} · +${index.steps[step].hour}h`:"Global waves & swell"}</span></div><div className="ocean-step-buttons"><button disabled={!index||step===0} aria-label="Previous forecast frame" onClick={()=>{setPlaying(false);setStep(s=>s-1);}}>←</button><button disabled={!index||step===index.steps.length-1} aria-label="Next forecast frame" onClick={()=>{setPlaying(false);setStep(s=>s+1);}}>→</button></div></div>
      <input aria-label="Ocean forecast time" type="range" min="0" max={Math.max(1,(index?.steps.length??1)-1)} value={step} disabled={!index} onChange={e=>{setPlaying(false);setStep(Number(e.target.value));}}/>
      <div className="ocean-timeline-labels"><span>{index?timeLabel(index.steps[0].valid_time):""}</span><span>6-hour forecasts · click ocean to inspect</span><span>{index?timeLabel(index.steps.at(-1)!.valid_time):""}</span></div>
      <div role="status" className="ocean-status">{error&&<button onClick={()=>{cache.current.clear();setRetry(v=>v+1);}}>Retry forecast</button>}{error??(loading?"Loading selected model frame…":"USGS 3DEP · Natural Earth · NOAA GFS-Wave 0.25°")}</div>
    </footer>
  </main>;
}
