'use client';
/** The active frame's field only. Obsolete work is terminated on frame changes; it cannot overwrite the new forecast. */
import {useEffect,useRef,useState} from 'react';
import type {SwellGrid} from './swellChart';
import type {DepthGridData} from './swellField';
import type {BoundaryField,FieldRequest,FieldResponse,TrainRequest} from './swellField.worker';

export type SwellField=Omit<FieldResponse,'id'|'error'>;
export interface SwellFieldInput {key:string;wide:SwellGrid|null;child:SwellGrid|null;parent:SwellGrid|null;depth:DepthGridData|null;wantWide?:boolean;boundary?:BoundaryField|null;wantLocal?:boolean;trains?:TrainRequest|null}
export const REFINE_RES_DEG=1/600;   // ≈185 m, the CRM wavefield spacing

export function useSwellField(input:SwellFieldInput):{field:SwellField|null;fieldKey:string|null;loading:boolean;error:string|null}{
  const seq=useRef(0);
  const workerRef=useRef<Worker|null>(null);
  const busyRef=useRef(false);
  const [state,setState]=useState<{key:string;field:SwellField|null;error:string|null}|null>(null);
  const {key,wide,child,parent,depth,wantWide,boundary,wantLocal,trains}=input;
  useEffect(()=>()=>{workerRef.current?.terminate();workerRef.current=null;busyRef.current=false;},[]);
  useEffect(()=>{
    if(!wide)return;
    // Reuse an idle worker to avoid module boot cost; terminate and respawn if a prior solve is still running.
    if(busyRef.current&&workerRef.current){workerRef.current.terminate();workerRef.current=null;busyRef.current=false;}
    const w=workerRef.current??(workerRef.current=new Worker(new URL('./swellField.worker.ts',import.meta.url),{type:'module'}));
    const id=++seq.current;
    busyRef.current=true;
    let live=true;
    const onMessage=(e:MessageEvent<FieldResponse>)=>{
      if(e.data.id===id)busyRef.current=false;
      if(!live||e.data.id!==id){e.data.wide?.image.close();e.data.coastal?.image.close();e.data.coastal?.geometry.close();e.data.local?.image.close();e.data.local?.period.close();e.data.coastalLocal?.image.close();e.data.coastalLocal?.period.close();e.data.trains?.forEach(t=>{t.image.close();t.coastal?.image.close();t.coastal?.geometry.close();});e.data.dominance?.close();return;}
      w.removeEventListener('message',onMessage);
      if(e.data.error){setState({key,field:null,error:e.data.error});return;}
      const {id:_id,error:_e,...field}=e.data;void _id;void _e;
      if(typeof performance!=='undefined'&&performance.mark)performance.mark('nesurf:swell-field-ready');
      setState({key,field,error:null});
    };
    const onError=(e:ErrorEvent)=>{
      busyRef.current=false;
      if(workerRef.current===w){w.terminate();workerRef.current=null;}
      if(live)setState({key,field:null,error:e.message||'Wave solver could not load'});
    };
    w.addEventListener('message',onMessage);
    w.addEventListener('error',onError);
    const req:FieldRequest={id,wide,child,parent,depth,refineResDeg:REFINE_RES_DEG,wantWide,boundary:boundary??null,wantLocal,trains:trains??null};
    w.postMessage(req);
    return()=>{live=false;w.removeEventListener('message',onMessage);w.removeEventListener('error',onError);};
  },[key,wide,child,parent,depth,wantWide,boundary,wantLocal,trains]);
  // Dispose after the replacement render has committed, never inside a React state updater.
  useEffect(()=>()=>{const f=state?.field;f?.wide?.image.close();f?.coastal?.image.close();f?.coastal?.geometry.close();f?.local?.image.close();f?.local?.period.close();f?.coastalLocal?.image.close();f?.coastalLocal?.period.close();f?.trains?.forEach(t=>{t.image.close();t.coastal?.image.close();t.coastal?.geometry.close();});f?.dominance?.close();},[state]);
  const current=!!wide&&state?.key===key;
  return {field:current?state!.field:null,fieldKey:current?state!.key:null,loading:!!wide&&!current,error:current?state!.error:null};
}
