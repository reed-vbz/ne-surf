/**
 * Wave trains: one field per NOAA GFS-Wave partition (swell 1–3, wind sea) instead of one dominant field per frame.
 *
 * Within a train the forecast direction varies smoothly (spreading, shelf refraction), so a least-squares travel-time
 * potential fitted to that train's deep-water cells is curl-free in practice and follows NOAA's direction cell by cell
 * — no loops, no cell seams. The potential is the boundary condition for the eikonal on the shelf and at the coast
 * (refraction), and each train is drawn as its own crest layer with its own celerity, fading by its own Hs. Direction
 * jumps between trains therefore appear as two overlapping systems, never as a seam in one field.
 */
import type {OceanFrame} from './ocean';
import type {SwellGrid} from './swellChart';
import {continuousSwell} from './continuousSwell';
import {phaseSpeed} from './refraction';

export const TRAIN_NAMES=['swell1','swell2','swell3','wind'] as const;
export type TrainName=typeof TRAIN_NAMES[number];
export interface TrainInput {name:TrainName;hs:Float32Array;tp:Float32Array;dp:Float32Array;nx:number;ny:number;lon0:number;lat0:number;res:number}   // NaN = missing; cell i,j centred on lon0+i·res, lat0+j·res
export const DEEP_M=80;            // the potential is fitted where the shelf does not yet bend the train
export const MIN_TRAIN_HS=0.15;    // trains below this (m) over the whole domain are not drawn
export const MAX_ANGLE_ERR_DEG=25; // loop guard: a fitted potential that disagrees with NOAA by more than this is replaced by a plane wave

/** Crop the global 0.25° frame to [w,s,e,n]; every partition becomes a TrainInput on the same sub-grid. */
export function cropOceanFrame(frame:OceanFrame,bounds:[number,number,number,number]):TrainInput[]{
  const {index}=frame,res=index.resolution,[w,s,e,n]=bounds;
  const i0=Math.round((w-index.lon0)/res),i1=Math.round((e-index.lon0)/res),j0=Math.round((s-index.lat0)/res),j1=Math.round((n-index.lat0)/res);
  const nx=i1-i0+1,ny=j1-j0+1,lon0=index.lon0+i0*res,lat0=index.lat0+j0*res;
  const read=(name:string,k:number)=>{const v=frame.fields[name]?.[k];return v===undefined||v===index.missing?NaN:v/100;};
  return TRAIN_NAMES.map(name=>{
    const hs=new Float32Array(nx*ny),tp=new Float32Array(nx*ny),dp=new Float32Array(nx*ny);
    for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
      const gi=((i0+i)%index.shape[1]+index.shape[1])%index.shape[1],k=(j0+j)*index.shape[1]+gi,o=j*nx+i;
      hs[o]=read(`${name}_hs`,k);tp[o]=read(`${name}_tp`,k);dp[o]=read(`${name}_dp`,k);
    }
    return {name,hs,tp,dp,nx,ny,lon0,lat0,res};
  });
}

/** Energy-weighted representative period and (circular) direction; energy = Σ Hs². */
export function representative(t:TrainInput):{tp:number;dp:number;energy:number;hsMax:number}{
  let e=0,tps=0,sx=0,sy=0,hsMax=0;
  for(let k=0;k<t.hs.length;k++){const h=t.hs[k],p=t.tp[k],d=t.dp[k];if(!(h>0)||!(p>0)||!Number.isFinite(d))continue;const w=h*h;e+=w;tps+=p*w;const a=d*Math.PI/180;sx+=Math.sin(a)*w;sy+=Math.cos(a)*w;hsMax=Math.max(hsMax,h);}
  return {tp:e?tps/e:10,dp:e?(Math.atan2(sx,sy)*180/Math.PI+360)%360:0,energy:e,hsMax};
}

/** The train as a SwellGrid (cells [Hs, Tp, FROM°, depth]); cells with no energy, no period or no water are null. */
export function trainGrid(t:TrainInput,depthAt:(lat:number,lon:number)=>number|null,minHs=0.05):SwellGrid{
  const cells:SwellGrid['cells']=[];
  for(let j=0;j<t.ny;j++)for(let i=0;i<t.nx;i++){
    const k=j*t.nx+i,h=t.hs[k],p=t.tp[k],d=t.dp[k];
    // A cell NOAA forecast is water in NOAA's own mask; the bathymetry sample may land on a coastal ETOPO land cell,
    // so use the deepest water within the cell footprint and, failing that, a nominal shelf depth.
    let z=depthAt(t.lat0+j*t.res,t.lon0+i*t.res);
    if(z===null||z<=0){z=0;for(let dj=-2;dj<=2;dj++)for(let di=-2;di<=2;di++){const v=depthAt(t.lat0+(j+dj*.25)*t.res,t.lon0+(i+di*.25)*t.res);if(v!==null&&v>z)z=v;}if(z<=0)z=30;}
    cells.push(h>=minHs&&p>0&&Number.isFinite(d)?[h,p,d,z]:null);
  }
  return {shape:[t.ny,t.nx],lon0:t.lon0,lat0:t.lat0,resolution:t.res,cells};
}
/** Copy of a grid whose empty cells next to data take the nearest wet neighbour (one cell), so bilinear sampling stays
 * continuous up to the coast; the bathymetry masks decide what is water. */
export function carryToShore(g:SwellGrid):SwellGrid{
  const [ny,nx]=g.shape,cells=g.cells.slice();
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    if(g.cells[j*nx+i])continue;
    for(const [di,dj] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]){const ii=i+di,jj=j+dj;if(ii<0||jj<0||ii>=nx||jj>=ny)continue;const c=g.cells[jj*nx+ii];if(c){cells[j*nx+i]=c;break;}}
  }
  return {...g,cells};
}

/**
 * Deep-water travel-time potential of one train: the least-squares fit on cells deeper than DEEP_M only (where the
 * forecast direction is the train's own, not the shelf's). Returns NaN where the train is absent or the water is
 * shallow. The loop guard compares ∇t with NOAA's direction; if they disagree the fit is discarded for a plane wave
 * in the representative direction, which can never close on itself.
 */
export function deepPotential(g:SwellGrid,rep:{tp:number;dp:number}):{travelTime:Float64Array;angleErrDeg:number;planar:boolean;deepCells:number}{
  const [ny,nx]=g.shape,deep:SwellGrid={...g,cells:g.cells.map(c=>c&&c[3]>=DEEP_M?c:null)};
  const deepCells=deep.cells.filter(Boolean).length;
  const out=new Float64Array(nx*ny).fill(NaN);
  const plane=()=>{   // t = d·x / c_deep with the representative direction
    const a=rep.dp*Math.PI/180,dx=-Math.sin(a),dy=-Math.cos(a),c=phaseSpeed(2000,rep.tp);
    for(let j=0;j<ny;j++)for(let i=0;i<nx;i++)if(deep.cells[j*nx+i]){const x=(i*g.resolution)*111320*Math.cos((g.lat0+j*g.resolution)*Math.PI/180),y=(j*g.resolution)*110540;out[j*nx+i]=(dx*x+dy*y)/c;}
    return {travelTime:out,angleErrDeg:0,planar:true,deepCells};
  };
  if(deepCells<12)return plane();
  // Fit on every cell of the train (deep and shelf) so the potential is ONE connected field with one origin; fitting the
  // deep cells alone split the Gulf of Maine basins from the Atlantic into components with unrelated origins, which then
  // anchored the shelf solver to travel times tens of thousands of seconds apart. Only the deep values are kept: the shelf
  // is re-solved by the eikonal on bathymetry. Directions are smoothed 5×5 (energy-weighted): NOAA partition directions
  // carry cell-scale partitioning noise that a real crest never shows.
  const f=continuousSwell(g,{maxPasses:1800,tolerance:.05,smoothDirections:true});
  const errs:number[]=[];
  for(let j=1;j<ny-1;j++)for(let i=1;i<nx-1;i++){
    const k=j*nx+i;if(!deep.cells[k]||!f.wet[k]||!f.wet[k-1]||!f.wet[k+1]||!f.wet[k-nx]||!f.wet[k+nx])continue;
    const c=deep.cells[k],gx=(f.travelTime[k+1]-f.travelTime[k-1]),gy=(f.travelTime[k+nx]-f.travelTime[k-nx]);   // ∇t (east, north) up to positive scale
    const m=Math.hypot(gx,gy);if(m<1e-9)continue;
    const a=c[2]*Math.PI/180,dx=-Math.sin(a),dy=-Math.cos(a);
    errs.push(Math.acos(Math.max(-1,Math.min(1,(gx*dx+gy*dy)/m)))*180/Math.PI);
  }
  errs.sort((a,b)=>a-b);const angleErrDeg=errs.length?errs[errs.length>>1]:0;
  if(angleErrDeg>MAX_ANGLE_ERR_DEG)return plane();
  for(let k=0;k<nx*ny;k++)if(f.wet[k]&&deep.cells[k])out[k]=f.travelTime[k];
  return {travelTime:out,angleErrDeg,planar:false,deepCells};
}
