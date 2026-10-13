'use client';
/** MRMS storm cells for the volumetric radar layer (workers/nesurf/fetch_storms.py → public/cache/storms/latest.json). */
import {useEffect,useState} from 'react';
import {CACHE_BASE} from './cache';

export interface StormCell {position:[number,number];topM:number;dbz:number}
export interface Storms {validTime:string;source:string;note:string;cells:StormCell[];ageMin:number}
const MAX_AGE_MIN=120;

export function useStorms(enabled=true,base:string=CACHE_BASE):Storms|null{
  const [value,setValue]=useState<Storms|null>(null);
  useEffect(()=>{
    if(!enabled)return;
    let live=true;
    const load=async()=>{try{
      const r=await fetch(`${base}/storms/latest.json`,{cache:'no-cache'});if(!r.ok)throw Error('no storms file');
      const j=await r.json();const t=Date.parse(j.valid_time);
      if(!Number.isFinite(t)||!Array.isArray(j.cells)||j.columns!=='[lon, lat, echo_top_m, composite_dbz]')throw Error('storm file invalid');
      const cells:StormCell[]=j.cells.filter((c:number[])=>c.length===4&&c.every(Number.isFinite)).map((c:number[])=>({position:[c[0],c[1]] as [number,number],topM:c[2],dbz:c[3]}));
      const ageMin=(Date.now()-t)/60000;
      // a stale snapshot draws nothing but keeps its label; freshness is re-evaluated on every 5-minute reload, not during render
      if(live)setValue({validTime:j.valid_time,source:j.source,note:j.note,cells:ageMin<=MAX_AGE_MIN?cells:[],ageMin});
    }catch{if(live)setValue(null);}};
    load();const id=setInterval(load,5*60000);
    return()=>{live=false;clearInterval(id);};
  },[base,enabled]);
  return value;
}
export const stormColor=(dbz:number):[number,number,number,number]=>dbz>=50?[255,70,60,200]:dbz>=40?[255,150,40,190]:dbz>=30?[250,225,70,180]:[90,230,130,165];
