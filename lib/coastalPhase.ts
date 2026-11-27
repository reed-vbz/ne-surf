/** Align arbitrary travel-time origins without changing either field's interior gradients. */
export function phaseOriginOffset(pairs:readonly (readonly [number,number])[]):number|null {
  const valid=pairs.filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b)&&a>0&&b>0);
  return valid.length?valid.reduce((sum,[a,b])=>sum+a-b,0)/valid.length:null;
}
/** Sample the overlap collar in geographic coordinates; PNG row zero is north. */
export function alignCoastalPhase(wide:ImageBitmap,wideBounds:readonly number[],wideScale:number,coast:ImageBitmap,coastBounds:readonly number[],coastScale:number):number|null {
  const read=(image:ImageBitmap)=>{
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
    try { ctx.drawImage(image,0,0); } catch { return null; }
    return ctx.getImageData(0,0,image.width,image.height).data;
  };
  const a=read(wide),b=read(coast);
  if(!a||!b)return null;
  const sample=(data:Uint8ClampedArray,img:ImageBitmap,bounds:readonly number[],scale:number,x:number,y:number)=>{
    const u=(x-bounds[0])/(bounds[2]-bounds[0])*img.width-.5,v=(bounds[3]-y)/(bounds[3]-bounds[1])*img.height-.5;
    const ix=Math.floor(u),iy=Math.floor(v);if(ix<0||iy<0||ix+1>=img.width||iy+1>=img.height)return 0;
    let value=0;
    for(let j=0;j<2;j++)for(let i=0;i<2;i++){
      const k=((iy+j)*img.width+ix+i)*4,t=(data[k]*256+data[k+1])*scale;
      if(t<=0)return 0;
      value+=t*(i?u-ix:1-u+ix)*(j?v-iy:1-v+iy);
    }return value;
  };
  const pairs:[number,number][]=[];
  for(let j=1;j<40;j++)for(let i=1;i<60;i++){
    if(i>5&&i<55&&j>5&&j<35)continue;
    const x=coastBounds[0]+(coastBounds[2]-coastBounds[0])*i/60,y=coastBounds[1]+(coastBounds[3]-coastBounds[1])*j/40;
    pairs.push([sample(a,wide,wideBounds,wideScale,x,y),sample(b,coast,coastBounds,coastScale,x,y)]);
  }
  return phaseOriginOffset(pairs);
}
