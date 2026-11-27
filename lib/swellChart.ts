import {phaseSpeed} from './refraction';
export type SwellCell=[number,number,number,number]; // Hs m, Tp s, FROM degrees, depth m
export interface SwellGrid {shape:[number,number];lon0:number;lat0:number;resolution:number;cells:(SwellCell|null)[]}
export interface SwellChart {cycle:string;validTime:string;requestedTime:string;reference:boolean;file:string;grid:SwellGrid;stale:boolean;imageUrl?:string}
export interface SwellChartIndex {cycle:string;steps:{valid_time:string;file:string}[]}
/** A map step must have the same run and native valid time as the regional forecast. */
export function matchingSwellStep(index:SwellChartIndex,cycle:string,time:string) {
  if(index.cycle!==cycle)throw Error('Offshore forecast is awaiting the matching model run');
  const target=Date.parse(time);
  if(!Number.isFinite(target))throw Error('Invalid selected forecast time');
  const step=index.steps.find(s=>Date.parse(s.valid_time)===target);
  if(!step)throw Error('Offshore forecast is awaiting the selected regional forecast hour');
  return step;
}
/** The offshore chart is six-hourly; a regional three-hour step without an exact frame borrows the nearest one inside `maxHours` and is flagged `reference`. */
export function nearestSwellStep(index:SwellChartIndex,cycle:string,time:string,maxHours=3){
  if(index.cycle!==cycle)throw Error('Offshore forecast is awaiting the matching model run');
  const target=Date.parse(time);
  if(!Number.isFinite(target))throw Error('Invalid selected forecast time');
  let best:SwellChartIndex['steps'][number]|null=null,bestDt=Infinity;
  for(const s of index.steps){const dt=Math.abs(Date.parse(s.valid_time)-target);if(dt<bestDt||(dt===bestDt&&best&&Date.parse(s.valid_time)>Date.parse(best.valid_time))){best=s;bestDt=dt;}}
  if(!best||bestDt>maxHours*3600000)throw Error('Offshore forecast is awaiting the selected regional forecast hour');
  return {step:best,reference:bestDt>0};
}
export interface SwellPacket {samples:{lon:number;lat:number;cell:SwellCell}[];offset:number}
export const PACKET_SECONDS=7200, SAMPLE_SECONDS=120, DISPLAY_SPEED=20;
export function sampleSwell(g:SwellGrid,lon:number,lat:number):SwellCell|null {
  const x=(lon-g.lon0)/g.resolution,y=(lat-g.lat0)/g.resolution,i=Math.floor(x),j=Math.floor(y);
  if(i<0||j<0||i>=g.shape[1]-1||j>=g.shape[0]-1)return null;
  const fx=x-i,fy=y-j,weights=[(1-fx)*(1-fy),fx*(1-fy),(1-fx)*fy,fx*fy];
  const cells=[g.cells[j*g.shape[1]+i],g.cells[j*g.shape[1]+i+1],g.cells[(j+1)*g.shape[1]+i],g.cells[(j+1)*g.shape[1]+i+1]];
  let h=0,t=0,z=0,e=0,n=0;
  for(let k=0;k<4;k++) {
    if(weights[k]<1e-9)continue;
    const c=cells[k];if(!c)return null; // Never interpolate through missing coastal cells.
    const w=weights[k];h+=w*c[0];t+=w*c[1];z+=w*c[3];e+=w*Math.sin(c[2]*Math.PI/180);n+=w*Math.cos(c[2]*Math.PI/180);
  }
  if(Math.hypot(e,n)<.5||t<=0||z<=0)return null; // Competing directions are not a coherent wave train.
  return [h,t,(Math.atan2(e,n)*180/Math.PI+360)%360,z];
}
export function advance(lon:number,lat:number,cell:SwellCell,seconds:number):[number,number] {
  const a=cell[2]*Math.PI/180,d=phaseSpeed(cell[3],cell[1])*seconds;
  return [lon-Math.sin(a)*d/(111320*Math.cos(lat*Math.PI/180)),lat-Math.cos(a)*d/110540];
}
/** Short illustrative crest trajectories in a frozen forecast. Not storm tracking or resolved ocean phase. */
export function buildPackets(g:SwellGrid):SwellPacket[] {
  const packets:SwellPacket[]=[];
  for(let j=0;j<g.shape[0]-1;j+=2)for(let i=0;i<g.shape[1]-1;i+=2) {
    let lon=g.lon0+(i+.35)*g.resolution,lat=g.lat0+(j+.35)*g.resolution;
    const samples:SwellPacket['samples']=[];
    for(let s=0;s<=PACKET_SECONDS/SAMPLE_SECONDS;s++) {
      const cell=sampleSwell(g,lon,lat);if(!cell||cell[0]<.05)break;
      samples.push({lon,lat,cell});
      const mid=advance(lon,lat,cell,SAMPLE_SECONDS/2),mc=sampleSwell(g,...mid);if(!mc)break;
      [lon,lat]=advance(lon,lat,mc,SAMPLE_SECONDS);
    }
    if(samples.length>3)packets.push({samples,offset:((i*73+j*137)%997)/997});
  }
  return packets;
}
/** Trace a long display crest across the local direction field. Stop at gaps or sharp regime changes. */
export function traceDisplayCrest(g:SwellGrid,lon:number,lat:number):[number,number][] {
  const center:[number,number]=[lon,lat];
  const side=(sign:number)=>{
    const points:[number,number][]=[];let x=lon,y=lat,previous:number|null=null;
    for(let n=0;n<12;n++) {
      const cell=sampleSwell(g,x,y);if(!cell)break;
      const angle=cell[2]*Math.PI/180;
      if(previous!==null&&Math.cos(angle-previous)<.8)break;
      const dx=sign*Math.cos(angle)*4000/(111320*Math.cos(y*Math.PI/180));
      const dy=-sign*Math.sin(angle)*4000/110540;
      const mid=sampleSwell(g,x+dx/2,y+dy/2);if(!mid)break;
      const a=mid[2]*Math.PI/180;if(Math.cos(a-angle)<.8)break;
      const next:[number,number]=[x+sign*Math.cos(a)*4000/(111320*Math.cos(y*Math.PI/180)),y-sign*Math.sin(a)*4000/110540];
      if(!sampleSwell(g,...next))break;
      points.push(next);[x,y]=next;previous=a;
    }
    return points;
  };
  return [...side(-1).reverse(),center,...side(1)];
}
// Reuse local curvature over at most 150 m (well below the 0.25° source grid).
// Translate every frame so the slow motion remains smooth without retracing thousands of cells.
const crestCache=new WeakMap<SwellPacket,{grid:SwellGrid;lon:number;lat:number;path:[number,number][]}>();
function movingCrest(p:SwellPacket,g:SwellGrid,lon:number,lat:number):[number,number][] {
  let cached=crestCache.get(p);
  if(!cached||cached.grid!==g||Math.hypot((lon-cached.lon)*111320*Math.cos(lat*Math.PI/180),(lat-cached.lat)*110540)>150) {
    cached={grid:g,lon,lat,path:traceDisplayCrest(g,lon,lat)};crestCache.set(p,cached);
  }
  const dx=lon-cached.lon,dy=lat-cached.lat;
  return cached.path.map(([x,y])=>[x+dx,y+dy]);
}
export function packetCrests(packets:SwellPacket[],seconds:number,coastBlend:number,grid?:SwellGrid) {
  return packets.map(p=>{
    const life=(p.samples.length-1)*SAMPLE_SECONDS;
    const f=((seconds*DISPLAY_SPEED/life+p.offset)%1+1)%1;
    const k=f*(p.samples.length-1),i=Math.floor(k),a=p.samples[i],b=p.samples[i+1]??a,u=k-i;
    const lon=a.lon+(b.lon-a.lon)*u,lat=a.lat+(b.lat-a.lat)*u;
    const dirA=a.cell[2]*Math.PI/180,dirB=b.cell[2]*Math.PI/180;
    const theta=Math.atan2((1-u)*Math.sin(dirA)+u*Math.sin(dirB),(1-u)*Math.cos(dirA)+u*Math.cos(dirB));
    const hs=a.cell[0]+u*(b.cell[0]-a.cell[0]);
    // Length is a display glyph; only travel velocity comes from dispersion.
    const half=18000,dx=Math.cos(theta)*half/(111320*Math.cos(lat*Math.PI/180)),dy=-Math.sin(theta)*half/110540;
    const near=lon>-71.1&&lon<-68.4&&lat>42.15&&lat<43.85?1-coastBlend:1;
    const alpha=Math.min(1,f/.12,(1-f)/.12)*near;
    const ft=hs*3.28084;
    const stops:[number,[number,number,number]][]=[[0,[66,136,169]],[3,[61,205,215]],[6,[120,232,239]],[10,[168,204,255]],[16,[211,174,255]]];
    let rgb=stops[stops.length-1][1];
    for(let n=1;n<stops.length;n++)if(ft<=stops[n][0]) {
      const f=Math.max(0,(ft-stops[n-1][0])/(stops[n][0]-stops[n-1][0]));
      rgb=stops[n-1][1].map((v,k)=>Math.round(v+f*(stops[n][1][k]-v))) as [number,number,number];break;
    }
    const color:[number,number,number,number]=[...rgb,Math.round(230*alpha)];
    return {path:grid?movingCrest(p,grid,lon,lat):[[lon-dx,lat-dy],[lon,lat],[lon+dx,lat+dy]] as [number,number][],color,width:1+Math.sqrt(ft)*.55};
  });
}
