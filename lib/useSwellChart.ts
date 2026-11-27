'use client';
import {useEffect,useRef,useState} from 'react';
import {nearestSwellStep,type SwellChart,type SwellChartIndex,type SwellGrid} from './swellChart';
import {timeoutSignal} from './abort';
/** Validated frames of this session by file name, newest last (16 frames: two days of 3-hourly steps). */
const GRIDS=new Map<string,SwellGrid>();
/** The NOAA GFS-Wave 0.25° chart for the active time. Re-checks the index every minute but only replaces the grid when the frame file changes. */
export function useSwellChart(base:string,time:string|null,expectedCycle:string|null):{chart:SwellChart|null;error:string|null;loading:boolean}{
  const [refresh,setRefresh]=useState(0);
  const [result,setResult]=useState<{key:string;chart:SwellChart|null;error:string|null}|null>(null);
  const last=useRef<SwellChart|null>(null);
  // the frame list, re-read on the minute check (and on wake or reconnect), not on every step of a played timeline
  const lastIndex=useRef<{root:string;refresh:number;index:SwellChartIndex}|null>(null);
  const key=`${base}|${time}|${expectedCycle}`;
  useEffect(()=>{
    const update=()=>{if(!document.hidden)setRefresh(v=>v+1);};
    const id=setInterval(update,60000);document.addEventListener('visibilitychange',update);window.addEventListener('online',update);
    return()=>{clearInterval(id);document.removeEventListener('visibilitychange',update);window.removeEventListener('online',update);};
  },[]);
  useEffect(()=>{
    if(!time||!expectedCycle)return;const ac=new AbortController();let live=true;
    (async()=>{try{
      const root=`${(process.env.NEXT_PUBLIC_OCEAN_CACHE_BASE??base).replace(/\/$/,'')}/swell-chart`;
      const read=async(path:string,cache:RequestCache='no-cache')=>{const r=await fetch(`${root}/${path}`,{cache,signal:timeoutSignal(20000,ac.signal)});if(!r.ok)throw Error('Offshore NOAA forecast unavailable');return r.json();};
      const kept=lastIndex.current;
      const index=kept&&kept.root===root&&kept.refresh===refresh?kept.index:await read('index.json');
      if(!Number.isFinite(Date.parse(index.cycle))||!Array.isArray(index.steps)||!index.steps.length)throw Error('Invalid NOAA metadata');
      lastIndex.current={root,refresh,index};
      const {step,reference}=nearestSwellStep(index,expectedCycle,time);
      if(!/^\d{10}\/f\d{3}-[a-f0-9]{12}\.json$/.test(step.file))throw Error('Invalid NOAA frame path');
      const prev=last.current;
      // a frame file is named by its content (fNNN-<hash>.json): the browser's cache may answer it, and a frame seen this
      // session (the timeline played, a day revisited) comes back from memory without a fetch or a parse
      const grid:SwellGrid=prev&&prev.file===step.file&&prev.cycle===index.cycle?prev.grid:GRIDS.get(step.file)??await read(step.file,'default');
      if(grid.resolution!==.25||grid.cells.length!==grid.shape[0]*grid.shape[1]||!grid.cells.every(c=>c===null||(c.length===4&&c.every(Number.isFinite)&&c[0]>=0&&c[1]>0&&c[2]>=0&&c[2]<=360&&c[3]>0)))throw Error('Invalid NOAA grid');
      if(!live)return;
      GRIDS.delete(step.file);GRIDS.set(step.file,grid);if(GRIDS.size>16)GRIDS.delete(GRIDS.keys().next().value!);
      const stale=Date.now()-Date.parse(index.cycle)>18*3600000;
      // the minute re-check usually finds the same frame: keep the same object so nothing downstream re-renders
      const chart:SwellChart=prev&&grid===prev.grid&&prev.requestedTime===time&&prev.validTime===step.valid_time&&prev.reference===reference&&prev.stale===stale?prev:{cycle:index.cycle,stale,validTime:step.valid_time,requestedTime:time,reference,file:step.file,grid,imageUrl:`${root}/${step.file.replace('.json','.png')}`};
      last.current=chart;setResult(r=>r&&r.key===key&&r.chart===chart&&!r.error?r:{key,chart,error:null});
    }catch(e){if(live)setResult({key,chart:null,error:e instanceof Error?e.message:'Offshore forecast unavailable'});}})();
    return()=>{live=false;ac.abort();};
  },[base,time,key,refresh,expectedCycle]);
  if(!result)return {chart:null,error:null,loading:!!time&&!!expectedCycle};
  return {chart:result.key===key?result.chart:null,error:result.key===key?result.error:null,loading:!!time&&!!expectedCycle&&result.key!==key};
}
