/** Web Worker: builds every swell display field off the map thread (see lib/swellField.ts). */
import {continuousSwell} from './continuousSwell';
import {coastalSeed,encodeField,encodeGeometry,encodeLocalField,gridBounds,refineCoastal,samplePotential,smoothTravelTime,type DepthGridData} from './swellField';
import {representativePeriod} from './crestDisplay';
import type {SwellGrid} from './swellChart';
import {carryToShore,deepPotential,representative,trainGrid,DEEP_M,MIN_TRAIN_HS,type TrainInput,type TrainName} from './swellTrains';

export interface BoundaryField {t:Float32Array;nx:number;ny:number;bounds:[number,number,number,number]}   // decoded backend eikonal travel time (s), 0 = dry, rows north first
export interface EtopoGeometry {depth:Float32Array;sdf:Float32Array;nx:number;ny:number;bounds:[number,number,number,number]}   // decoded backend geometry.png, rows north first
export interface TrainRequest {etopo:EtopoGeometry;trains:TrainInput[]}
export interface TrainTexture {name:TrainName;tp:number;dp:number;hsMax:number;omega:number;planar:boolean;angleErrDeg:number;image:ImageBitmap;bounds:[number,number,number,number];tScale:number;hMax:number;coastal:CoastalTexture|null}
export interface FieldRequest {id:number;wide:SwellGrid;child:SwellGrid|null;parent:SwellGrid|null;depth:DepthGridData|null;refineResDeg:number;wantWide?:boolean;boundary?:BoundaryField|null;wantLocal?:boolean;trains?:TrainRequest|null}   // wantWide=false: the offshore texture comes from the backend eikonal (useWideWavefield); only the coastal nest is solved here
export interface FieldTexture {image:ImageBitmap;bounds:[number,number,number,number];tScale:number;hMax:number}
export interface CoastalTexture extends FieldTexture {geometry:ImageBitmap;offset:number;anchors:number;solved:number;resDeg:number;source:'swan'|'crm'}
export interface LocalTexture {image:ImageBitmap;period:ImageBitmap;bounds:[number,number,number,number];hMax:number}
export interface FieldResponse {id:number;wide:FieldTexture|null;coastal:CoastalTexture|null;local:LocalTexture|null;coastalLocal:LocalTexture|null;trains:TrainTexture[]|null;dominance:ImageBitmap|null;period:number;timings:Record<string,number>;error?:string}

/** Wet-weighted 4×4 cubic B-spline sample of the decoded backend field (the same reconstruction the shader uses: C²,
 * and it averages the texture's time quantisation instead of carrying it into the coastal anchors). Null off the grid or over dry texels. */
function boundarySampler(b:BoundaryField){
  const [w,s,e,n]=b.bounds,spline=(f:number)=>[(1-f)**3/6,(4-6*f*f+3*f**3)/6,(1+3*f+3*f*f-3*f**3)/6,f**3/6];
  return (lat:number,lon:number):number|null=>{
    const x=(lon-w)/(e-w)*b.nx-.5,y=(n-lat)/(n-s)*b.ny-.5;
    if(x<-1||y<-1||x>b.nx||y>b.ny)return null;
    const i0=Math.floor(x),j0=Math.floor(y),wx=spline(x-i0),wy=spline(y-j0);let v=0,q=0;
    for(let dj=-1;dj<=2;dj++)for(let di=-1;di<=2;di++){
      const i=Math.max(0,Math.min(b.nx-1,i0+di)),j=Math.max(0,Math.min(b.ny-1,j0+dj)),t=b.t[j*b.nx+i];if(t<=0)continue;
      const k=wx[di+1]*wy[dj+1];v+=t*k;q+=k;
    }
    return q>=.25?v/q:null;
  };
}
/** The backend field on the chart grid, for coastalSeed (missing where the backend has no water). */
function wideGridFromBoundary(g:SwellGrid,b:BoundaryField):Float64Array{
  const sample=boundarySampler(b),[ny,nx]=g.shape,out=new Float64Array(nx*ny);
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const v=sample(g.lat0+j*g.resolution,g.lon0+i*g.resolution);out[j*nx+i]=v??NaN;}
  return out;
}

export const DOM_H_MAX=20;

const ctx=self as unknown as {onmessage:((e:MessageEvent<FieldRequest>)=>void)|null;postMessage:(m:unknown,transfer?:Transferable[])=>void};

async function bitmap(rgba:Uint8ClampedArray,w:number,h:number){return createImageBitmap(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer,rgba.byteOffset,rgba.length),w,h),{premultiplyAlpha:"none",colorSpaceConversion:"none"});}

ctx.onmessage=async(e)=>{
  const req=e.data,timings:Record<string,number>={};const mark=(k:string,t0:number)=>{timings[k]=Math.round(performance.now()-t0);};
  try{
    let t0=performance.now();
    // The client least-squares potential is used only when no backend eikonal is supplied (wantWide !== false).
    const useBackend=req.wantWide===false&&!!req.boundary;
    const wideF=useBackend?null:continuousSwell(req.wide);
    const wideEnc=wideF?encodeField(wideF.travelTime,req.wide.cells.map(c=>c?c[0]:0),wideF.wet.map(Number),req.wide.shape[1],req.wide.shape[0],gridBounds(req.wide)):null;
    mark('wide',t0);
    let coastal:CoastalTexture|null=null;const transfer:Transferable[]=[];
    if(req.child||req.depth){
      t0=performance.now();
      const boundaryTime=useBackend?boundarySampler(req.boundary!):(lat:number,lon:number)=>samplePotential(req.wide,wideF!.travelTime,lat,lon);
      // A boundary potential on the wide grid for the CRM seed: the backend field sampled at the chart cells, or the client potential.
      // Sample Hs/Tp from a shore-carried copy of the chart so the coastal seed stays continuous across the last chart cell
      // (the nearest-cell fallback put a period/height step, and a visible crest seam, on every coastal cell edge).
      const wideCarried=carryToShore(req.wide);
      const wideT=useBackend?wideGridFromBoundary(wideCarried,req.boundary!):wideF!.travelTime;
      const seed=req.child?{grid:req.child,travelTime:continuousSwell(req.child,{maxPasses:1800,tolerance:.05,boundaryTime}).travelTime}:coastalSeed(wideCarried,wideT,req.depth!);
      const ref=refineCoastal(seed.grid,seed,req.depth,{resDeg:req.refineResDeg,phaseAt:req.child?undefined:boundaryTime});
      smoothTravelTime(ref,2);
      const enc=encodeField(ref.t,ref.hs,ref.wet,ref.nx,ref.ny,ref.bounds);
      // Both solutions share raw time; only their per-texture packing origins differ. The backend texture packs t/scale
      // directly (origin 0); this one packs t − tMin + 1.
      const offset=useBackend?enc.tMin-1:enc.tMin-wideEnc!.tMin;
      mark('coastal',t0);
      const [image,geometry]=await Promise.all([bitmap(enc.rgba,enc.width,enc.height),bitmap(encodeGeometry(ref),ref.nx,ref.ny)]);
      coastal={image,geometry,bounds:enc.bounds,tScale:enc.tScale,hMax:enc.hMax,offset,anchors:ref.anchors,solved:ref.solved,resDeg:req.refineResDeg,source:req.child?'swan':'crm'};
      transfer.push(image,geometry);
    }
    let wide:FieldTexture|null=null;
    if(wideEnc&&req.wantWide!==false){const image=await bitmap(wideEnc.rgba,wideEnc.width,wideEnc.height);transfer.push(image);wide={image,bounds:wideEnc.bounds,tScale:wideEnc.tScale,hMax:wideEnc.hMax};}
    // Local directional textures (raw NOAA dp/tp/hs per cell) for the plane-wave render mode
    let local:LocalTexture|null=null,coastalLocal:LocalTexture|null=null;
    if(req.wantLocal){
      const mk=async(g:SwellGrid)=>{const e=encodeLocalField(g);const [image,period]=await Promise.all([bitmap(e.field,e.width,e.height),bitmap(e.period,e.width,e.height)]);transfer.push(image,period);return {image,period,bounds:e.bounds,hMax:e.hMax};};
      local=await mk(req.wide);if(req.child)coastalLocal=await mk(req.child);
    }
    // Wave trains: one refracted field per NOAA partition (see lib/swellTrains.ts)
    let trains:TrainTexture[]|null=null,dominance:ImageBitmap|null=null;
    if(req.trains){
      t0=performance.now();trains=[];
      const domHs=new Float32Array(req.trains.etopo.nx*req.trains.etopo.ny);   // max Hs over trains, ETOPO grid, rows south first (refine order)
      const et=req.trains.etopo,[ew,es,ee,en]=et.bounds,eres=(ee-ew)/et.nx;
      const etopoDepthAt=(lat:number,lon:number)=>{const i=Math.floor((lon-ew)/(ee-ew)*et.nx),j=Math.floor((en-lat)/(en-es)*et.ny);if(i<0||j<0||i>=et.nx||j>=et.ny)return null;const d=et.depth[j*et.nx+i];return d>0?d:null;};
      const etopoData=new Uint16Array(et.nx*et.ny);for(let j=0;j<et.ny;j++)for(let i=0;i<et.nx;i++)etopoData[(et.ny-1-j)*et.nx+i]=Math.min(65535,Math.round(Math.max(0,et.depth[j*et.nx+i])*10));
      const etopoGrid:DepthGridData={lat0:es+eres/2,lon0:ew+eres/2,res:eres,nlat:et.ny,nlon:et.nx,data:etopoData};
      for(const tr of req.trains.trains){
        const rep=representative(tr);if(rep.hsMax<MIN_TRAIN_HS||rep.energy<=0)continue;
        const grid=trainGrid(tr,etopoDepthAt),filled=carryToShore(grid);   // `filled` only for continuous sampling of Hs/Tp/direction near the coast
        const pot=deepPotential(grid,rep);
        const phaseAt=(lat:number,lon:number)=>samplePotential(grid,pot.travelTime,lat,lon);
        const shelf=refineCoastal(filled,{travelTime:pot.travelTime},etopoGrid,{resDeg:eres,bounds:et.bounds,anchorDepthM:DEEP_M,phaseAt,maxIter:40});
        if(!shelf.wet.some(Boolean))continue;
        smoothTravelTime(shelf);
        const enc=encodeField(shelf.t,shelf.hs,shelf.wet,shelf.nx,shelf.ny,shelf.bounds);
        for(let k=0;k<domHs.length;k++)if(shelf.wet[k]&&shelf.hs[k]>domHs[k])domHs[k]=shelf.hs[k];
        const image=await bitmap(enc.rgba,enc.width,enc.height);transfer.push(image);
        let coastalT:CoastalTexture|null=null;
        if(req.depth){
          // boundary field for the coast: the shelf solution, rows north first
          const bt=new Float32Array(shelf.nx*shelf.ny);for(let j=0;j<shelf.ny;j++)for(let i=0;i<shelf.nx;i++){const k=j*shelf.nx+i;bt[(shelf.ny-1-j)*shelf.nx+i]=shelf.wet[k]?shelf.t[k]:0;}
          const bnd:BoundaryField={t:bt,nx:shelf.nx,ny:shelf.ny,bounds:shelf.bounds};
          const seed=coastalSeed(filled,wideGridFromBoundary(filled,bnd),req.depth);
          if(seed.grid.cells.some(Boolean)){
            // Anchor the coast to the smooth deep-water potential where it exists and solve the whole shelf on the 185 m grid;
            // the 7 km shelf solution only seeds the region rim (first-order eikonal noise at 7 km would wrinkle the crests).
            const shelfAt=boundarySampler(bnd);
            const ref=refineCoastal(seed.grid,seed,req.depth,{resDeg:req.refineResDeg,anchorDepthM:DEEP_M,maxIter:40,phaseAt:(lat,lon)=>phaseAt(lat,lon)??shelfAt(lat,lon)});
            if(ref.wet.some(Boolean)){
              smoothTravelTime(ref,2);
              const encC=encodeField(ref.t,ref.hs,ref.wet,ref.nx,ref.ny,ref.bounds);
              const [ci,cg]=await Promise.all([bitmap(encC.rgba,encC.width,encC.height),bitmap(encodeGeometry(ref),ref.nx,ref.ny)]);transfer.push(ci,cg);
              coastalT={image:ci,geometry:cg,bounds:encC.bounds,tScale:encC.tScale,hMax:encC.hMax,offset:encC.tMin-enc.tMin,anchors:ref.anchors,solved:ref.solved,resDeg:req.refineResDeg,source:'crm'};
            }
          }
        }
        trains.push({name:tr.name,tp:rep.tp,dp:rep.dp,hsMax:rep.hsMax,omega:2*Math.PI/rep.tp,planar:pot.planar,angleErrDeg:pot.angleErrDeg,image,bounds:enc.bounds,tScale:enc.tScale,hMax:enc.hMax,coastal:coastalT});
      }
      // dominance texture: B = max Hs / DOM_H_MAX per cell (rows north first); each train's alpha scales with its share of it
      const et2=req.trains.etopo,dom=new Uint8ClampedArray(et2.nx*et2.ny*4);
      for(let j=0;j<et2.ny;j++)for(let i=0;i<et2.nx;i++){const k=j*et2.nx+i,p=((et2.ny-1-j)*et2.nx+i)*4;dom[p+2]=Math.round(Math.min(1,domHs[k]/DOM_H_MAX)*255);dom[p+3]=255;}
      dominance=await bitmap(dom,et2.nx,et2.ny);transfer.push(dominance);
      mark('trains',t0);
    }
    const res:FieldResponse={id:req.id,wide,coastal,local,coastalLocal,trains,dominance,period:representativePeriod(req.wide),timings};
    ctx.postMessage(res,transfer);
  }catch(err){
    ctx.postMessage({id:req.id,error:err instanceof Error?err.message:String(err),timings} as Partial<FieldResponse>);
  }
};
