'use client';
/** The repository's SWAN snapshot (parent + coastal nest). Loaded once; time gating and labelling happen in the map. */
import {useEffect,useState} from 'react';
import type {SwellGrid} from './swellChart';

export interface SwanSnapshot {child:SwellGrid;parent:SwellGrid|null;cycle:string;validTime:string;source:string;validated:false;limitations:string[]}

const asGrid=(raw:{shape:[number,number];lon0:number;lat0:number;resolution:number;cells:SwellGrid['cells']}):SwellGrid=>({shape:raw.shape,lon0:raw.lon0,lat0:raw.lat0,resolution:raw.resolution,cells:raw.cells});

/** `enabled` false: nothing is fetched (the coastal solve that reads it is off). */
export function useSwanPreview(enabled=true):SwanSnapshot|null{
  const [value,setValue]=useState<SwanSnapshot|null>(null);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!enabled)return;
    let live=true;let retry:ReturnType<typeof setTimeout>|undefined;
    (async()=>{try{
      const r=await fetch('/data/swan-current.json',{cache:'no-cache'});if(!r.ok)throw Error('SWAN snapshot unavailable');
      const raw=await r.json();
      if(!Number.isFinite(Date.parse(raw.valid_time))||!Array.isArray(raw.cells)||raw.cells.length!==raw.shape[0]*raw.shape[1]||!/FROM/i.test(raw.direction_convention??''))throw Error('SWAN snapshot metadata invalid');
      const pr=await fetch('/data/swan-parent.json',{cache:'no-cache'});const parentRaw=pr.ok?await pr.json():null;
      const parent=parentRaw&&Date.parse(parentRaw.valid_time)===Date.parse(raw.valid_time)&&Array.isArray(parentRaw.cells)?asGrid(parentRaw):null;
      if(live)setValue({child:asGrid(raw),parent,cycle:raw.cycle,validTime:raw.valid_time,source:raw.source,validated:false,limitations:raw.limitations??[]});
    }catch{
      // A transient failure (dev-server rebuild, network blip) must not silently downgrade the coastal source for the whole session.
      if(live){setValue(null);if(attempt<5)retry=setTimeout(()=>setAttempt(a=>a+1),20000*(attempt+1));}
    }})();
    return()=>{live=false;if(retry)clearTimeout(retry);};
  },[attempt,enabled]);
  return enabled?value:null;
}
/** A stationary snapshot is usable only for its own model run and valid time. */
export function swanStatus(s:SwanSnapshot|null,time:string|null,cycle:string|null):{usable:boolean;exact:boolean;sameRun:boolean;dtHours:number}{
  if(!s||!time)return {usable:false,exact:false,sameRun:false,dtHours:Infinity};
  const dt=Math.abs(Date.parse(time)-Date.parse(s.validTime)),sameRun=!!cycle&&Number.isFinite(Date.parse(cycle))&&Date.parse(cycle)===Date.parse(s.cycle);
  const exact=dt===0&&sameRun;
  return {usable:exact,exact,sameRun,dtHours:dt/3600000};
}
