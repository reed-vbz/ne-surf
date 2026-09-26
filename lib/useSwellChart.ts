'use client';
import {useEffect,useState} from 'react';
import {matchingSwellStep,buildPackets,type SwellChart,type SwellPacket,type SwellGrid} from './swellChart';
export function useSwellChart(base:string,time:string|null,expectedCycle:string|null) {
  const [refresh,setRefresh]=useState(0);
  const [result,setResult]=useState<{key:string;chart:SwellChart|null;packets:SwellPacket[];error:string|null}|null>(null);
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
      const read=async(path:string)=>{const r=await fetch(`${root}/${path}`,{cache:'no-cache',signal:AbortSignal.any([ac.signal,AbortSignal.timeout(20000)])});if(!r.ok)throw Error('Offshore NOAA forecast unavailable');return r.json();};
      const index=await read('index.json');
      if(!Number.isFinite(Date.parse(index.cycle))||!Array.isArray(index.steps)||!index.steps.length)throw Error('Invalid NOAA metadata');
      const step=matchingSwellStep(index,expectedCycle,time);
      if(!/^\d{10}\/f\d{3}-[a-f0-9]{12}\.json$/.test(step.file))throw Error('Invalid NOAA frame path');
      const grid:SwellGrid=await read(step.file);
      if(grid.resolution!==.25||grid.cells.length!==grid.shape[0]*grid.shape[1]||!grid.cells.every(c=>c===null||(c.length===4&&c.every(Number.isFinite)&&c[0]>=0&&c[1]>0&&c[2]>=0&&c[2]<=360&&c[3]>0)))throw Error('Invalid NOAA grid');
      if(live)setResult({key,chart:{cycle:index.cycle,stale:Date.now()-Date.parse(index.cycle)>18*3600000,validTime:step.valid_time,grid,imageUrl:`${root}/${step.file.replace('.json','.png')}`},packets:buildPackets(grid),error:null});
    }catch(e){if(live)setResult({key,chart:null,packets:[],error:e instanceof Error?e.message:'Offshore forecast unavailable'});}})();
    return()=>{live=false;ac.abort();};
  },[base,time,key,refresh,expectedCycle]);
  return result?.key===key?result:{chart:null,packets:[],error:null};
}
