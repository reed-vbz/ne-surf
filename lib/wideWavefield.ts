import type {WavefieldStep} from './wavefield';
/** Never silently carry an old field beyond the native six-hour forecast interval. */
export function nearestWideStep(steps:WavefieldStep[],validTime:string):WavefieldStep|null {
  const target=Date.parse(validTime);if(!Number.isFinite(target)||!steps.length)return null;
  const step=steps.reduce((best,s)=>Math.abs(Date.parse(s.valid_time)-target)<Math.abs(Date.parse(best.valid_time)-target)?s:best);
  return Math.abs(Date.parse(step.valid_time)-target)<=3*3600000?step:null;
}

/** Decode a backend wavefield texture (R,G = 16-bit t / tScale, 0 = dry; rows north first) into seconds for the worker. */
export function decodeTravelTime(image:ImageBitmap,tScale:number):{t:Float32Array;nx:number;ny:number}|null{
  if(typeof document==='undefined')return null;
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return null;
  try{ctx.drawImage(image,0,0);}catch{return null;}
  const d=ctx.getImageData(0,0,image.width,image.height).data,t=new Float32Array(image.width*image.height);
  for(let k=0;k<t.length;k++)t[k]=(d[k*4]*256+d[k*4+1])*tScale;
  return {t,nx:image.width,ny:image.height};
}

/** Decode a backend geometry.png (R,G = shoreline distance m + 8192, B = depth / 2 m; rows north first). */
export function decodeGeometry(image:ImageBitmap):{depth:Float32Array;sdf:Float32Array;nx:number;ny:number}|null{
  if(typeof document==='undefined')return null;
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return null;
  try{ctx.drawImage(image,0,0);}catch{return null;}
  const d=ctx.getImageData(0,0,image.width,image.height).data,n=image.width*image.height,depth=new Float32Array(n),sdf=new Float32Array(n);
  for(let k=0;k<n;k++){sdf[k]=d[k*4]*256+d[k*4+1]-8192;depth[k]=d[k*4+2]*2;}
  return {depth,sdf,nx:image.width,ny:image.height};
}
