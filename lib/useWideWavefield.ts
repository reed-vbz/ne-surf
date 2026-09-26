'use client';
import {nearestWideStep} from './wideWavefield';
import {useEffect,useState} from 'react';
import {validWavefieldIndex,type Wavefield} from './wavefield';
export function useWideWavefield(base:string,validTime:string|null) {
  const [result,setResult]=useState<{key:string;field:Wavefield|null;error:string|null}|null>(null);
  const key=`${base}|${validTime}`;
  useEffect(()=>{
    if(!validTime)return;
    const controller=new AbortController();let live=true;const owned:ImageBitmap[]=[];
    (async()=>{
      try {
        const root=`${(process.env.NEXT_PUBLIC_OCEAN_CACHE_BASE??base).replace(/\/$/,'')}/wide-wavefield`;
        const response=await fetch(`${root}/index.json`,{signal:controller.signal,cache:'no-cache'});
        if(!response.ok)throw Error('Offshore wave field unavailable');
        const index=await response.json();if(!validWavefieldIndex(index))throw Error('Offshore wave field metadata invalid');
        const step=nearestWideStep(index.steps,validTime);
        if(!step)throw Error('No offshore wave field within 3 hours of selected time');
        const assets=`${root}/${index.cycle.replace(/\D/g,'').slice(0,10)}`;
        async function image(file:string) {
          const r=await fetch(`${assets}/${file}?cycle=${encodeURIComponent(index.cycle)}`,{signal:controller.signal});
          if(!r.ok)throw Error('Offshore wave texture unavailable');
          const bitmap=await createImageBitmap(await r.blob(),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
          if(!live){bitmap.close();throw Error('Cancelled');}owned.push(bitmap);return bitmap;
        }
        const [texture,geometry]=await Promise.all([image(step.file),image('geometry.png')]);
        if(live)setResult({key,error:null,field:{image:texture,geometry,bounds:index.bounds,omega:step.omega,tScale:index.encoding.t_scale_s,hMax:index.encoding.h_max_m,step}});
      }catch(e){if(live)setResult({key,field:null,error:e instanceof Error?e.message:'Offshore wave field unavailable'});}
    })();
    return()=>{live=false;controller.abort();owned.forEach(image=>image.close());};
  },[base,validTime,key]);
  return result?.key===key?result:{field:null,error:null};
}
