import {describe,it,expect} from 'vitest';
import {compositeField,encodeField,gridBounds,refineCoastal,sampleGrid,stepFor,tieredStreamlines,ANCHOR_DEPTH_M,GAMMA,type DepthGridData} from './swellField';
import {continuousSwell} from './continuousSwell';
import type {SwellGrid} from './swellChart';

const uniform=(lon0:number,lat0:number,res:number,nx:number,ny:number,cell:[number,number,number,number]):SwellGrid=>({shape:[ny,nx],lon0,lat0,resolution:res,cells:Array.from({length:nx*ny},()=>[...cell] as [number,number,number,number])});

describe('swell field sampling',()=>{
 it('converts NOAA FROM bearings into propagation vectors',()=>{
  const g=uniform(-70,42,.25,4,4,[2,10,90,1000]);        // from the east → travels west
  const s=sampleGrid(g,42.4,-69.6)!;expect(s.u).toBeCloseTo(-1,6);expect(s.v).toBeCloseTo(0,6);expect(s.hs).toBe(2);expect(s.tp).toBe(10);
  const n=sampleGrid(uniform(-70,42,.25,4,4,[1,8,0,500]),42.4,-69.6)!;expect(n.v).toBeCloseTo(-1,6);
 });
 it('returns null off the grid, over missing cells, and between opposing trains',()=>{
  const g=uniform(-70,42,.25,4,4,[2,10,90,1000]);
  expect(sampleGrid(g,45,-69.6)).toBeNull();
  g.cells.fill(null);expect(sampleGrid(g,42.4,-69.6)).toBeNull();
  const o=uniform(-70,42,.25,2,2,[2,10,90,1000]);o.cells[1]![2]=270;o.cells[2]![2]=270;expect(sampleGrid(o,42.125,-69.875)).toBeNull();
 });
 it('blends a finer nest into the wide field across its collar without a step',()=>{
  const wide=uniform(-72,41,.25,16,16,[2,10,90,1000]);          // west-going
  const nest=uniform(-70,42,.05,20,20,[1,10,180,50]);           // north-going, domain −70.025…−69.025
  const f=compositeField([{grid:nest,collarDeg:.2},{grid:wide,collarDeg:0}]);
  const inside=f.at(42.5,-69.5)!,outside=f.at(41.5,-71)!;
  expect(inside.v).toBeCloseTo(1,3);expect(outside.u).toBeCloseTo(-1,3);
  let prev=f.at(42.5,-70.2)!.v;
  for(const lon of [-70.0,-69.97,-69.94,-69.9,-69.86,-69.82]){const v=f.at(42.5,lon)!.v;expect(v).toBeGreaterThanOrEqual(prev-1e-9);prev=v;}
  expect(f.at(42.5,-69.5)!.res).toBe(.05);expect(outside.res).toBe(.25);
 });
});

describe('tiered streamlines',()=>{
 it('produces connected paths whose steps follow the source resolution and ranks inside each tier',()=>{
  const wide=uniform(-72,41,.25,16,16,[2,10,90,1000]);
  const lines=tieredStreamlines(compositeField([{grid:wide,collarDeg:0}]),[{bounds:gridBounds(wide),spacingDeg:.5,separationDeg:.4,maxLenM:100000,rank:[0,.34],tier:0}],3);
  expect(lines.length).toBeGreaterThan(10);
  for(const l of lines){
    expect(l.rank).toBeGreaterThanOrEqual(0);expect(l.rank).toBeLessThan(.34);expect(l.tp).toBeCloseTo(10,9);
    for(let i=1;i<l.path.length;i++){const d=Math.hypot((l.path[i][0]-l.path[i-1][0])*111320*Math.cos(l.path[i][1]*Math.PI/180),(l.path[i][1]-l.path[i-1][1])*110540);expect(d).toBeLessThanOrEqual(stepFor(.25)*1.01);expect(d).toBeGreaterThan(stepFor(.25)*.9);}
    expect(l.path[l.path.length-1][0]).toBeLessThan(l.path[0][0]);   // travels west
  }
 });
 it('keeps lines apart: no two lines share an occupancy cell',()=>{
  const wide=uniform(-72,41,.25,16,16,[2,10,45,1000]);
  const sep=.4,lines=tieredStreamlines(compositeField([{grid:wide,collarDeg:0}]),[{bounds:gridBounds(wide),spacingDeg:.15,separationDeg:sep,maxLenM:400000,rank:[0,1],tier:0}],5);
  const seen=new Map<string,number>();let clashes=0;
  lines.forEach((l,i)=>{for(const [lon,lat] of l.path){const k=`${Math.floor((lon+72.125)/(sep/3))}:${Math.floor((lat-40.875)/(sep/3))}`;const o=seen.get(k);if(o!==undefined&&o!==i)clashes++;else seen.set(k,i);}});
  expect(lines.length).toBeGreaterThan(5);expect(clashes).toBe(0);
 });
 it('seeds nothing where the model has no energy',()=>{
  const g=uniform(-72,41,.25,8,8,[0,10,90,1000]);
  expect(tieredStreamlines(compositeField([{grid:g,collarDeg:0}]),[{bounds:gridBounds(g),spacingDeg:.5,separationDeg:.4,maxLenM:1e5,rank:[0,1],tier:0}])).toHaveLength(0);
 });
});

describe('coastal refinement on bathymetry',()=>{
 const nest=uniform(-70.5,43,.005,40,40,[2,10,120,60]);   // ESE swell, nest depth 60 m
 // CRM: a straight north–south beach on the west, 90 m cells, depth increasing eastward to 60 m
 const res=1/1200,lat0=43-.01,lon0=-70.5-.01,nlat=Math.round(.22/res),nlon=Math.round(.22/res);
 const data=new Uint16Array(nlat*nlon);
 for(let i=0;i<nlat;i++)for(let j=0;j<nlon;j++){const x=(j*res+lon0)-(-70.5+.03);data[i*nlon+j]=x<0?0:Math.round(Math.min(60,x/.15*60)*10);}
 const depth:DepthGridData={lat0,lon0,res,nlat,nlon,data};
 it('keeps SWAN phase offshore, refracts toward the shore normal in the shallows and stops at the CRM shoreline',()=>{
  const pot=continuousSwell(nest,{maxPasses:400,tolerance:.05});
  const r=refineCoastal(nest,pot,depth,{resDeg:1/600});
  expect(r.anchors).toBeGreaterThan(0);expect(r.solved).toBeGreaterThan(0);
  const cell=(lat:number,lon:number)=>{const i=Math.floor((lon-r.bounds[0])/(1/600)),j=Math.floor((lat-r.bounds[1])/(1/600));return j*r.nx+i;};
  expect(r.wet[cell(43.1,-70.49)]).toBe(0);                       // land per CRM west of the beach
  expect(r.wet[cell(43.1,-70.46)]).toBe(1);
  const grad=(lat:number,lon:number)=>{const k=cell(lat,lon);const dx=(r.t[k+1]-r.t[k-1])/(2*(1/600)*111320*Math.cos(lat*Math.PI/180)),dy=(r.t[k+r.nx]-r.t[k-r.nx])/(2*(1/600)*110540);return Math.atan2(dx,dy)*180/Math.PI;};
  const deep=(grad(43.1,-70.33)+360)%360,shallow=(grad(43.1,-70.462)+360)%360;   // bearing of ∇t = propagation direction
  const to=(120+180)%360;                                                      // SWAN FROM 120° → travels 300°
  const off=(a:number,b:number)=>Math.abs(((a-b+540)%360)-180);
  expect(off(deep,to)).toBeLessThan(8);
  expect(off(shallow,270)).toBeLessThan(off(deep,270));           // turned toward the shore normal (west)
  expect(r.hs[cell(43.1,-70.462)]).toBeLessThanOrEqual(GAMMA*r.depthM[cell(43.1,-70.462)]+1e-6);
  for(let k=0;k<r.nx*r.ny;k++)if(r.wet[k]){expect(Number.isFinite(r.t[k])).toBe(true);expect(r.sdfM[k]).toBeGreaterThan(0);}
  expect(ANCHOR_DEPTH_M).toBe(25);
 });
 it('solves every wet cell even where the two neighbours differ by more than one cell of travel (no false dry columns)',()=>{
  // A two-cell-wide 10 m strip runs north–south through anchored 30 m water whose phase varies strongly with latitude
  // (as the 7 km backend spline does against the 185 m grid). A strip cell first sees a finite anchor east/west and a
  // finite solved cell south, differing by far more than s·dx: the Godunov discriminant is negative. The old update left
  // tn = Infinity there, so the whole strip stayed unsolved and became a wall the coast's travel time detoured around.
  const nestB=uniform(-70.5,43,.005,40,40,[2,10,90,30]);
  const dataB=new Uint16Array(nlat*nlon);
  for(let i=0;i<nlat;i++)for(let j=0;j<nlon;j++){const lon=j*res+lon0;dataB[i*nlon+j]=lon<-70.5+.03?0:(lon>=-70.5+.05&&lon<-70.5+.0535)?100:300;}
  const r=refineCoastal(nestB,{travelTime:new Float64Array(1600)},{lat0,lon0,res,nlat,nlon,data:dataB},{resDeg:1/600,phaseAt:(lat)=>5000+(lat-43)*100000});
  let strip=0,dry=0;
  for(let j=2;j<r.ny-2;j++)for(let i=2;i<r.nx-2;i++){const k=j*r.nx+i;if(r.depthM[k]>=25||r.depthM[k]<=0)continue;strip++;if(!r.wet[k]||!Number.isFinite(r.t[k]))dry++;}
  expect(strip).toBeGreaterThan(100);expect(dry).toBe(0);
 });
 it('round-trips travel time and height through the texture packing',()=>{
  const t=[0,10,25.5,1000],hs=[.5,1,2,4],wet=[1,1,0,1];
  const e=encodeField(t,hs,wet,2,2,[0,0,1,1]);
  const decode=(i:number,j:number)=>{const p=((1-j)*2+i)*4;return {t:(e.rgba[p]*256+e.rgba[p+1])*e.tScale,hs:e.rgba[p+2]/255*e.hMax,a:e.rgba[p+3]};};
  expect(decode(0,1).a).toBe(0);
  expect(decode(1,1).t-decode(0,0).t).toBeCloseTo(1000,0);
  expect(decode(1,0).t-decode(0,0).t).toBeCloseTo(10,0);
  expect(decode(1,1).hs).toBeCloseTo(4,1);
 });
});
