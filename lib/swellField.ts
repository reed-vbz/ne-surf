/**
 * Swell display field. Pure functions, run inside lib/swellField.worker.ts so the map thread never solves anything.
 *
 * Inputs are the forecast grids already in the repository (NOAA GFS-Wave/WW3 0.25° chart, SWAN parent 0.05° and
 * coastal nest 0.005°) plus the CRM depth grid. Outputs:
 *   - the wide travel-time potential texture (continuousSwell over the WW3 grid);
 *   - the coastal nest re-solved on the CRM bathymetry: an eikonal (fast sweeping) solution whose deep-water anchors
 *     (h ≥ ANCHOR_DEPTH_M) and grid edges are pinned to the SWAN potential, so offshore phase comes from SWAN while
 *     the last few kilometres refract and slow on the 3 arc-second bathymetry and stop at the true shoreline;
 *   - one composite streamline set: SWAN nest → SWAN parent → WW3, blended across a geographic collar so no model
 *     boundary is visible, seeded in three density tiers that the renderer thins by zoom.
 * Directions in every grid are NOAA "FROM" bearings; sampleGrid converts them to propagation (TO) unit vectors.
 * Nothing here adds energy: heights are the model's, capped only by the depth limit γ·h where the fine bathymetry is
 * shallower than the nest resolved.
 */
import {phaseSpeed,shoalHeight} from './refraction';
import type {SwellGrid} from './swellChart';

export interface FlowSample {u:number;v:number;hs:number;tp:number;res:number}   // u east, v north (unit), Hs m, Tp s, source resolution °
export interface FlowSampler {at(lat:number,lon:number):FlowSample|null}
export interface SwellLine {path:[number,number][];hs:number;tp:number;phase:number;rank:number;tier:number}
export interface EncodedField {rgba:Uint8ClampedArray;width:number;height:number;tScale:number;hMax:number;bounds:[number,number,number,number];tMin:number}
export interface DepthGridData {lat0:number;lon0:number;res:number;nlat:number;nlon:number;data:Uint16Array}   // decimetres, 0 = land
export interface RefinedField {nx:number;ny:number;bounds:[number,number,number,number];t:Float32Array;hs:Float32Array;depthM:Float32Array;sdfM:Float32Array;wet:Uint8Array;anchors:number;solved:number;anchor?:Uint8Array;slow?:Float32Array}

export const GAMMA=.78;                 // depth-limited breaking cap H ≤ γ·h
export const ANCHOR_DEPTH_M=25;         // deeper than this the SWAN potential is kept as is
const KY=110540;
const kx=(lat:number)=>111320*Math.cos(lat*Math.PI/180);

/** Texture bounds for a node-based grid: cell i is centred on lon0 + i·res. */
export const gridBounds=(g:SwellGrid):[number,number,number,number]=>[g.lon0-g.resolution/2,g.lat0-g.resolution/2,g.lon0+(g.shape[1]-.5)*g.resolution,g.lat0+(g.shape[0]-.5)*g.resolution];

/** Bilinear weights over wet cells (Hs ≥ 0, Tp > 0, depth > 0). `extend` > 0 falls back to the nearest wet cell within that many cells. */
export function cellWeights(g:SwellGrid,lat:number,lon:number,extend=0):Array<[number,number]>|null{
  const x=(lon-g.lon0)/g.resolution,y=(lat-g.lat0)/g.resolution,[ny,nx]=g.shape;
  if(x<-.5-extend||y<-.5-extend||x>nx-.5+extend||y>ny-.5+extend)return null;
  const i0=Math.floor(x),j0=Math.floor(y),fx=x-i0,fy=y-j0;const out:[number,number][]=[];let w=0;
  for(let dj=0;dj<=1;dj++)for(let di=0;di<=1;di++){
    const i=i0+di,j=j0+dj;if(i<0||j<0||i>=nx||j>=ny)continue;
    const k=j*nx+i,c=g.cells[k];if(!c||c[1]<=0||c[3]<=0)continue;
    const q=(di?fx:1-fx)*(dj?fy:1-fy);if(q<=1e-6)continue;out.push([k,q]);w+=q;
  }
  if(w>=.1)return out.map(([k,q])=>[k,q/w]);
  if(!extend)return null;
  const ci=Math.round(x),cj=Math.round(y);let best=-1,bd=Infinity;
  for(let dj=-extend;dj<=extend;dj++)for(let di=-extend;di<=extend;di++){
    const i=ci+di,j=cj+dj;if(i<0||j<0||i>=nx||j>=ny)continue;
    const k=j*nx+i,c=g.cells[k];if(!c||c[1]<=0||c[3]<=0)continue;
    const d=(i-x)*(i-x)+(j-y)*(j-y);if(d<bd){bd=d;best=k;}
  }
  return best<0?null:[[best,1]];
}

/** Propagation vector (TO), Hs and Tp at a point; circular mean of the FROM bearings; opposing trains return null. */
export function sampleGrid(g:SwellGrid,lat:number,lon:number,extend=0):FlowSample|null{
  const cw=cellWeights(g,lat,lon,extend);if(!cw)return null;
  let sx=0,sy=0,hs=0,tp=0;
  for(const [k,q] of cw){const c=g.cells[k]!;const a=c[2]*Math.PI/180;sx+=Math.sin(a)*q;sy+=Math.cos(a)*q;hs+=c[0]*q;tp+=c[1]*q;}
  if(Math.hypot(sx,sy)<.5)return null;
  const from=Math.atan2(sx,sy);
  return {u:-Math.sin(from),v:-Math.cos(from),hs,tp,res:g.resolution};
}

export interface FieldSource {grid:SwellGrid;collarDeg:number;extend?:number}
/**
 * Finest source first. Inside a finer domain its weight ramps from 0 at the domain edge to 1 `collarDeg` inside, and
 * whatever weight remains goes to the coarser sources, so directions and heights are continuous across every
 * model boundary. Points with no model data at all return null.
 */
export function compositeField(sources:FieldSource[]):FlowSampler{
  const bounds=sources.map(s=>gridBounds(s.grid));
  const inside=(b:number[],lat:number,lon:number,collar:number)=>{const d=Math.min(lon-b[0],b[2]-lon,lat-b[1],b[3]-lat);return d<=0?0:collar>0?Math.min(1,d/collar):1;};
  return {at(lat,lon){
    let u=0,v=0,hs=0,tp=0,acc=0,res=0,first=0;
    for(let k=0;k<sources.length&&acc<.999;k++){
      const w0=inside(bounds[k],lat,lon,sources[k].collarDeg);if(w0<=0)continue;
      const s=sampleGrid(sources[k].grid,lat,lon,sources[k].extend??0);if(!s)continue;
      const w=(1-acc)*w0;u+=s.u*w;v+=s.v*w;hs+=s.hs*w;tp+=s.tp*w;acc+=w;
      if(!first)first=s.res;if(w0>=.5&&(!res||s.res<res))res=s.res;
    }
    if(acc<.05)return null;const m=Math.hypot(u,v);if(m<1e-6)return null;
    return {u:u/m,v:v/m,hs:hs/acc,tp:tp/acc,res:res||first};
  }};
}

/** Integration step: about half a source cell, 300 m – 9 km. */
export const stepFor=(resDeg:number)=>Math.max(300,Math.min(9000,resDeg*111000*.45));

export interface SeedTier {bounds:[number,number,number,number];spacingDeg:number;separationDeg:number;maxLenM:number;rank:[number,number];tier:number}

/** Occupancy raster for evenly spaced streamlines (Jobard & Lefer): a line stops when it enters a cell another line already marked. */
class Occupancy {
  private cells=new Set<number>();private nx:number;
  constructor(private b:[number,number,number,number],private cell:number){this.nx=Math.ceil((b[2]-b[0])/cell)+1;}
  key(lon:number,lat:number){return Math.floor((lat-this.b[1])/this.cell)*this.nx+Math.floor((lon-this.b[0])/this.cell);}
  taken(lon:number,lat:number){return this.cells.has(this.key(lon,lat));}
  mark(path:[number,number][]){for(const [lon,lat] of path)this.cells.add(this.key(lon,lat));}
}

function trace(field:FlowSampler,lat:number,lon:number,dir:1|-1,maxLen:number,b:number[],occ:Occupancy):[number,number][]{
  const pts:[number,number][]=[];let la=lat,lo=lon,travelled=0;
  while(travelled<maxLen&&pts.length<600){
    const a=field.at(la,lo);if(!a)break;
    const step=stepFor(a.res),kxx=kx(la);
    const ml=la+dir*a.v*step*.5/KY,mo=lo+dir*a.u*step*.5/kxx;
    const m=field.at(ml,mo)??a;
    const nl=la+dir*m.v*step/KY,no=lo+dir*m.u*step/kxx;
    if(nl<=b[1]||nl>=b[3]||no<=b[0]||no>=b[2])break;
    if(!field.at(nl,no)||occ.taken(no,nl))break;
    pts.push([no,nl]);la=nl;lo=no;travelled+=step;
  }
  return pts;
}

/**
 * Evenly spaced streamlines through the composite field. Seeds lie on jittered grids per tier; a tier's lines keep at
 * least ~separationDeg/3 from every line already placed (coarser tiers included), so density stays uniform instead of
 * piling up where long lines converge. Each tier owns a rank range for zoom thinning.
 */
export function tieredStreamlines(field:FlowSampler,tiers:SeedTier[],seed=7):SwellLine[]{
  let s=seed;const rnd=()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296;};
  const out:SwellLine[]=[];const grids=tiers.map(T=>new Occupancy(T.bounds,T.separationDeg/3));   // test distance ≈ separation/3 keeps lines long; seeds are rejected inside an occupied cell
  for(let ti=0;ti<tiers.length;ti++){
    const T=tiers[ti],occ=grids[ti];
    const [w,so,e,n]=T.bounds,dlon=T.spacingDeg,dlat=T.spacingDeg*kx((so+n)/2)/KY;
    for(let lat=so;lat<n;lat+=dlat)for(let lon=w;lon<e;lon+=dlon){
      const la=lat+rnd()*dlat,lo=lon+rnd()*dlon;
      const phase=rnd(),rank=T.rank[0]+rnd()*(T.rank[1]-T.rank[0]),len=T.maxLenM*(.55+.45*rnd());
      const a0=field.at(la,lo);if(!a0||a0.hs<.05||occ.taken(lo,la))continue;
      const fwd=trace(field,la,lo,1,len,T.bounds,occ),bwd=trace(field,la,lo,-1,len,T.bounds,occ);
      const path:[number,number][]=[...bwd.reverse(),[lo,la],...fwd];
      if(path.length<4)continue;
      out.push({path,hs:a0.hs,tp:a0.tp,phase,rank,tier:T.tier});
      for(const g of grids)g.mark(path);   // finer tiers must also keep clear of this line
    }
  }
  return out;
}

const depthAt=(g:DepthGridData,lat:number,lon:number):number|null=>{
  const i=Math.round((lat-g.lat0)/g.res),j=Math.round((lon-g.lon0)/g.res);
  if(i<0||j<0||i>=g.nlat||j>=g.nlon)return null;return g.data[i*g.nlon+j]/10;
};

/**
 * Re-solve the coastal nest on the CRM bathymetry. Cells deeper than ANCHOR_DEPTH_M (and the grid rim) keep the
 * SWAN potential; shallower cells get the eikonal arrival time |∇t| = 1/c(h,Tp) by Gauss–Seidel fast sweeping, i.e.
 * ray refraction and slowing on the fine depth. Wet/dry follows the CRM grid where it exists (true shoreline),
 * the nest's own depth elsewhere; SWAN values reach cells the nest left dry through a ≤ 2-cell nearest-wet fill,
 * never beyond the nest domain. In refined shallows only, transform model height from its native depth
 * to CRM depth by conserving H²·cg, then apply γ·h. This is not an extra deep-water shoaling factor.
 */
export function refineCoastal(child:SwellGrid,potential:{travelTime:ArrayLike<number>},depth:DepthGridData|null,o:{resDeg:number;maxIter?:number;phaseAt?:(lat:number,lon:number)=>number|null;anchorDepthM?:number;bounds?:[number,number,number,number]}):RefinedField{
  const anchorDepth=o.anchorDepthM??ANCHOR_DEPTH_M;
  const b=o.bounds??gridBounds(child),nx=Math.max(2,Math.round((b[2]-b[0])/o.resDeg)),ny=Math.max(2,Math.round((b[3]-b[1])/o.resDeg)),N=nx*ny;
  const lonAt=(i:number)=>b[0]+(i+.5)*o.resDeg,latAt=(j:number)=>b[1]+(j+.5)*o.resDeg;
  const t=new Float32Array(N).fill(Infinity),slow=new Float32Array(N),hs=new Float32Array(N),dep=new Float32Array(N),wet=new Uint8Array(N),anchor=new Uint8Array(N);
  let anchors=0;
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const k=j*nx+i,lat=latAt(j),lon=lonAt(i);
    let h=depth?depthAt(depth,lat,lon):null;
    if(h!==null&&h<=0)continue;                                   // CRM land
    const cw=cellWeights(child,lat,lon,2);if(!cw)continue;         // no nest data within two cells: outside coverage
    let sh=0,st=0,sd=0,sp=0;
    for(const [c,q] of cw){const cell=child.cells[c]!;sh+=cell[0]*q;st+=cell[1]*q;sd+=cell[3]*q;sp+=Number(potential.travelTime[c])*q;}
    if(h===null)h=sd;if(h<=0||!(st>0))continue;
    const seedT=o.phaseAt?.(lat,lon)??(Number.isFinite(sp)?sp:null);
    if(seedT===null&&h>=anchorDepth)continue;                     // deep water without a phase: nothing to anchor to
    wet[k]=1;dep[k]=h;hs[k]=h<anchorDepth?shoalHeight(sh,st,sd,h):Math.min(sh,GAMMA*h);slow[k]=1/phaseSpeed(h,st);
    if(seedT!==null&&(h>=anchorDepth||i<2||j<2||i>=nx-2||j>=ny-2)){anchor[k]=1;t[k]=seedT;anchors++;}
  }
  const dy=o.resDeg*KY,maxIter=o.maxIter??24,orders:[number,number][]=[[0,0],[1,0],[0,1],[1,1]];
  for(let iter=0;iter<maxIter;iter++){
    let maxChange=0;
    for(const [ix,jy] of orders){
      for(let jj=0;jj<ny;jj++){
        const j=jy?ny-1-jj:jj,dx=o.resDeg*kx(latAt(j));
        for(let ii=0;ii<nx;ii++){
          const i=ix?nx-1-ii:ii,k=j*nx+i;if(!wet[k]||anchor[k])continue;
          const a=Math.min(i>0&&wet[k-1]?t[k-1]:Infinity,i<nx-1&&wet[k+1]?t[k+1]:Infinity);
          const c=Math.min(j>0&&wet[k-nx]?t[k-nx]:Infinity,j<ny-1&&wet[k+nx]?t[k+nx]:Infinity);
          if(a===Infinity&&c===Infinity)continue;
          const s=slow[k];let tn:number;
          if(a===Infinity)tn=c+s*dy;else if(c===Infinity)tn=a+s*dx;else{
            const A=1/(dx*dx)+1/(dy*dy),B=a/(dx*dx)+c/(dy*dy),C=a*a/(dx*dx)+c*c/(dy*dy)-s*s,disc=B*B-A*C;
            // Godunov two-sided update; when the discriminant is negative (|a−c| too large for a two-sided front) or the
            // causality check fails, fall back to the one-sided update. The old code left tn = Infinity for disc < 0, so
            // every cell whose neighbours differed by more than s·dx stayed unsolved: columns of false dry cells that
            // walled the coast off from the offshore anchors (travel time then detoured by ~1,800 s around them).
            tn=disc>=0?(B+Math.sqrt(disc))/A:Infinity;
            if(!(disc>=0&&tn>=Math.max(a,c)))tn=Math.min(a+s*dx,c+s*dy);
          }
          if(tn<t[k]){maxChange=Math.max(maxChange,t[k]===Infinity?1e9:t[k]-tn);t[k]=tn;}
        }
      }
    }
    if(maxChange<.02)break;
  }
  let solved=0;for(let k=0;k<N;k++){if(wet[k]&&!Number.isFinite(t[k]))wet[k]=0;else if(wet[k]&&!anchor[k])solved++;}
  // signed distance to the shoreline (chamfer 3-4, in cells): positive over water
  const resM=o.resDeg*(KY+kx((b[1]+b[3])/2))/2,INF=1e9,d=new Float32Array(N);
  for(let k=0;k<N;k++)d[k]=wet[k]?INF:0;
  const relax=(k:number,i:number,j:number,fwd:boolean)=>{
    const n=(ii:number,jj:number,w:number)=>{if(ii<0||jj<0||ii>=nx||jj>=ny)return;const v=d[jj*nx+ii]+w;if(v<d[k])d[k]=v;};
    if(fwd){n(i-1,j,3);n(i,j-1,3);n(i-1,j-1,4);n(i+1,j-1,4);}else{n(i+1,j,3);n(i,j+1,3);n(i+1,j+1,4);n(i-1,j+1,4);}
  };
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++)relax(j*nx+i,i,j,true);
  for(let j=ny-1;j>=0;j--)for(let i=nx-1;i>=0;i--)relax(j*nx+i,i,j,false);
  const sdfM=new Float32Array(N);for(let k=0;k<N;k++)sdfM[k]=wet[k]?Math.min(8000,d[k]/3*resM):-resM;
  return {nx,ny,bounds:b,t,hs,depthM:dep,sdfM,wet,anchors,solved,anchor,slow};
}

/** Same wet-weighted cubic reconstruction as the GPU, in raw travel-time seconds (south-first rows). */
export function samplePotential(g:SwellGrid,t:ArrayLike<number>,lat:number,lon:number):number|null{
  const x=(lon-g.lon0)/g.resolution,y=(lat-g.lat0)/g.resolution,[ny,nx]=g.shape;
  if(x<-.5||y<-.5||x>nx-.5||y>ny-.5)return null;
  const spline=(f:number)=>[(1-f)**3/6,(4-6*f*f+3*f**3)/6,(1+3*f+3*f*f-3*f**3)/6,f**3/6];
  const ix=Math.floor(x),iy=Math.floor(y),wx=spline(x-ix),wy=spline(y-iy);
  let sum=0,w=0;
  for(let j=-1;j<=2;j++)for(let i=-1;i<=2;i++){
    const k=Math.max(0,Math.min(ny-1,iy+j))*nx+Math.max(0,Math.min(nx-1,ix+i)),cell=g.cells[k];
    if(!cell||cell[3]<=0||cell[1]<=0||!Number.isFinite(Number(t[k])))continue;
    const q=wx[i+1]*wy[j+1];sum+=Number(t[k])*q;w+=q;
  }
  return w>.02?sum/w:null;
}

/** Build a coastal boundary grid only where CRM depth exists. Source estimates may extend at most one
 * native offshore cell onto CRM wet cells; this is explicitly an estimate, not higher-resolution NOAA output.
 */
export function coastalSeed(wide:SwellGrid,wideTime:ArrayLike<number>,depth:DepthGridData):{grid:SwellGrid;travelTime:Float64Array}{
  const resolution=.01,lon0=depth.lon0,lat0=depth.lat0;
  const nx=Math.floor((depth.nlon-1)*depth.res/resolution)+1,ny=Math.floor((depth.nlat-1)*depth.res/resolution)+1;
  const cells:SwellGrid['cells']=[],travelTime=new Float64Array(nx*ny);
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const lat=lat0+j*resolution,lon=lon0+i*resolution,cw=cellWeights(wide,lat,lon,1);
    if(!cw){cells.push(null);continue;}
    let hs2=0,tp=0,sx=0,sy=0,d=0,t=0;
    for(const [k,w] of cw){const c=wide.cells[k]!;hs2+=c[0]**2*w;tp+=c[1]*w;sx+=Math.sin(c[2]*Math.PI/180)*w;sy+=Math.cos(c[2]*Math.PI/180)*w;d+=c[3]*w;t+=Number(wideTime[k])*w;}
    // Direction is only carried for completeness: the coastal solver takes its phase from the anchors, so a cell between
    // chart cells that disagree in direction must still exist (nulling it punched chart-cell-sized holes in the coast).
    cells.push([Math.sqrt(hs2),tp,(Math.atan2(sx,sy)*180/Math.PI+360)%360,d]);
    travelTime[j*nx+i]=samplePotential(wide,wideTime,lat,lon)??t;
  }
  return {grid:{shape:[ny,nx],lon0,lat0,resolution,cells},travelTime};
}

/** Shader packing shared with workers/nesurf/wavefield.py: R,G = 16-bit (t − tMin + 1)/tScale, B = Hs/hMax, A = 255 over water; rows north first. */
export function encodeField(t:ArrayLike<number>,hs:ArrayLike<number>,wet:ArrayLike<number>,nx:number,ny:number,bounds:[number,number,number,number]):EncodedField{
  let min=Infinity,max=-Infinity,hMax=.1;
  for(let k=0;k<nx*ny;k++)if(wet[k]){const v=Number(t[k]);min=Math.min(min,v);max=Math.max(max,v);hMax=Math.max(hMax,Number(hs[k]));}
  const tScale=Number.isFinite(max)?Math.max(.25,(max-min+2)/65534):.25,rgba=new Uint8ClampedArray(nx*ny*4);
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const k=j*nx+i,p=((ny-1-j)*nx+i)*4;if(!wet[k])continue;
    const v=Math.max(1,Math.round((Number(t[k])-min+1)/tScale));
    rgba[p]=v>>8;rgba[p+1]=v&255;rgba[p+2]=Math.round(Number(hs[k])/hMax*255);rgba[p+3]=255;
  }
  return {rgba,width:nx,height:ny,tScale,hMax,bounds,tMin:Number.isFinite(min)?min:0};
}
/** Geometry texture: RG = shoreline distance m + 8192; BA = depth in decimetres (both uint16). */
export function encodeGeometry(f:RefinedField):Uint8ClampedArray{
  const rgba=new Uint8ClampedArray(f.nx*f.ny*4);
  for(let j=0;j<f.ny;j++)for(let i=0;i<f.nx;i++){
    const k=j*f.nx+i,p=((f.ny-1-j)*f.nx+i)*4,v=Math.max(0,Math.min(65535,Math.round(f.sdfM[k]+8192)));
    const depth=Math.max(0,Math.min(65535,Math.round(f.depthM[k]*10)));
    rgba[p]=v>>8;rgba[p+1]=v&255;rgba[p+2]=depth>>8;rgba[p+3]=depth&255;
  }
  return rgba;
}
/** Decoded-texture origin offset (wide − coastal), sampled on the coastal grid's rim so both textures share one phase. */
export function phaseOffset(wide:SwellGrid,wideT:ArrayLike<number>,wideWet:ArrayLike<boolean|number>,wideMin:number,coast:RefinedField,coastMin:number):number{
  const [ny,nx]=wide.shape,sample=(lat:number,lon:number)=>{
    const x=(lon-wide.lon0)/wide.resolution,y=(lat-wide.lat0)/wide.resolution,i0=Math.floor(x),j0=Math.floor(y),fx=x-i0,fy=y-j0;let v=0,w=0;
    for(let dj=0;dj<=1;dj++)for(let di=0;di<=1;di++){const i=i0+di,j=j0+dj;if(i<0||j<0||i>=nx||j>=ny)continue;const k=j*nx+i;if(!wideWet[k])continue;const q=(di?fx:1-fx)*(dj?fy:1-fy);v+=Number(wideT[k])*q;w+=q;}
    return w>=.5?v/w-wideMin+1:null;
  };
  let sum=0,n=0;const rim=Math.max(2,Math.round(.08/((coast.bounds[2]-coast.bounds[0])/coast.nx)));
  for(let j=0;j<coast.ny;j++)for(let i=0;i<coast.nx;i++){
    if(i>=rim&&i<coast.nx-rim&&j>=rim&&j<coast.ny-rim)continue;
    const k=j*coast.nx+i;if(!coast.wet[k])continue;
    const w=sample(coast.bounds[1]+(j+.5)*(coast.bounds[3]-coast.bounds[1])/coast.ny,coast.bounds[0]+(i+.5)*(coast.bounds[2]-coast.bounds[0])/coast.nx);
    if(w===null)continue;sum+=w-(coast.t[k]-coastMin+1);n++;
  }
  return n?sum/n:0;
}

/**
 * Local directional field textures for the "local" render mode (no travel-time solve): per grid cell the raw NOAA
 * values. `field`: R,G = 16-bit FROM bearing × 100, B = Hs / hMax, A = 255. `period`: R,G = 16-bit Tp × 100,
 * B = depth / DEPTH_STEP_M, A = 255. Dry / missing cells are all-zero (Tp = 0 marks them). Rows north first.
 */
export const LOCAL_DIR_SCALE=100, LOCAL_TP_SCALE=100, LOCAL_DEPTH_STEP_M=20, LOCAL_H_MAX=20;
export function encodeLocalField(g:SwellGrid):{field:Uint8ClampedArray;period:Uint8ClampedArray;width:number;height:number;bounds:[number,number,number,number];hMax:number}{
  const [ny,nx]=g.shape,field=new Uint8ClampedArray(nx*ny*4),period=new Uint8ClampedArray(nx*ny*4);
  const wet=(k:number)=>{const c=g.cells[k];return !!c&&c[1]>0&&c[3]>0;};
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    let c=g.cells[j*nx+i];
    if(!wet(j*nx+i)){   // NOAA's last cell before a coast is empty: carry the nearest wet neighbour one cell (as the backend solver does)
      c=null;for(const [di,dj] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]){const ii=i+di,jj=j+dj;if(ii<0||jj<0||ii>=nx||jj>=ny)continue;if(wet(jj*nx+ii)){c=g.cells[jj*nx+ii];break;}}
      if(!c)continue;
    }
    if(!c)continue;
    const p=((ny-1-j)*nx+i)*4,d=Math.round((((c[2]%360)+360)%360)*LOCAL_DIR_SCALE),tp=Math.max(1,Math.min(65535,Math.round(c[1]*LOCAL_TP_SCALE)));
    field[p]=d>>8;field[p+1]=d&255;field[p+2]=Math.round(Math.min(1,c[0]/LOCAL_H_MAX)*255);field[p+3]=255;
    period[p]=tp>>8;period[p+1]=tp&255;period[p+2]=Math.max(1,Math.min(255,Math.round(c[3]/LOCAL_DEPTH_STEP_M)));period[p+3]=255;
  }
  return {field,period,width:nx,height:ny,bounds:gridBounds(g),hMax:LOCAL_H_MAX};
}

/** Wet-weighted 3×3 Gaussian on a solved travel-time field (in place): removes the sub-cell ripple of a first-order
 * fast-sweeping solution along diagonals without moving the fronts (one cell of support, ~185 m at the coast). */
export function smoothTravelTime(f:{t:Float32Array;wet:Uint8Array;nx:number;ny:number},passes=1):void{
  const {nx,ny,wet}=f;let t=f.t;
  for(let p=0;p<passes;p++){
    const out=new Float32Array(t.length);
    for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
      const k=j*nx+i;if(!wet[k]){out[k]=t[k];continue;}
      let sum=0,w=0;
      for(let dj=-1;dj<=1;dj++)for(let di=-1;di<=1;di++){const ii=i+di,jj=j+dj;if(ii<0||jj<0||ii>=nx||jj>=ny)continue;const q=jj*nx+ii;if(!wet[q]||!Number.isFinite(t[q]))continue;const g=(di===0?2:1)*(dj===0?2:1);sum+=t[q]*g;w+=g;}
      out[k]=w?sum/w:t[k];
    }
    t=out;
  }
  f.t.set(t);
}
