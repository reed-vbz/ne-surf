'use client';
/** The global NOAA GFS-Wave frame (all partitions) nearest the active time, for the wave-train renderer. */
import {useEffect,useState} from 'react';
import {CACHE_BASE} from './cache';
import {fetchOceanFrame,validOceanIndex,type OceanFrame,type OceanIndex} from './ocean';
const MAX_DT_MS=3*3600000;
export function useOceanFrame(time:string|null,base:string=CACHE_BASE):{frame:OceanFrame|null;reference:boolean;error:string|null;loading:boolean}{
  const [state,setState]=useState<{key:string;frame:OceanFrame|null;reference:boolean;error:string|null}|null>(null);
  const key=`${base}|${time}`;
  useEffect(()=>{
    if(!time)return;const ac=new AbortController();let live=true;
    (async()=>{try{
      const r=await fetch(`${base}/ocean/index.json`,{cache:'no-cache',signal:ac.signal});if(!r.ok)throw Error('Ocean forecast index unavailable');
      const index=await r.json() as OceanIndex;if(!validOceanIndex(index))throw Error('Ocean forecast index invalid');
      const target=Date.parse(time);let best=index.steps[0],bd=Infinity;
      for(const st of index.steps){const dt=Math.abs(Date.parse(st.valid_time)-target);if(dt<bd||(dt===bd&&Date.parse(st.valid_time)>Date.parse(best.valid_time))){best=st;bd=dt;}}
      if(bd>MAX_DT_MS)throw Error('No ocean frame within 3 hours of the selected time');
      const frame=await fetchOceanFrame(base,index,best,ac.signal);
      if(live)setState({key,frame,reference:bd>0,error:null});
    }catch(e){if(live&&!ac.signal.aborted)setState({key,frame:null,reference:false,error:e instanceof Error?e.message:'Ocean forecast unavailable'});}})();
    return()=>{live=false;ac.abort();};
  },[base,time,key]);
  const current=state?.key===key;
  return {frame:current?state!.frame:null,reference:current?state!.reference:false,error:current?state!.error:null,loading:!!time&&!current};
}
