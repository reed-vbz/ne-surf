import {phaseSpeed} from './refraction';
import type {SwellGrid} from './swellChart';

/** Least-squares travel-time potential. Forecast directions need not be curl-free:
 * this is a continuous display approximation, NOT a phase-resolved wave solution.
 * Each wet connected component is solved independently; missing cells stay missing.
 */
export function continuousSwell(g:SwellGrid,options:{smoothDirections?:boolean;smoothDepth?:boolean;maxPasses?:number;tolerance?:number;boundaryTime?:(lat:number,lon:number)=>number|null}={}) {
  const [ny,nx]=g.shape,n=nx*ny;
  const t=new Float64Array(n),east=new Float64Array(n),north=new Float64Array(n);
  const wet=g.cells.map(c=>!!c&&c[1]>0&&c[3]>0);
  const direction=options.smoothDirections?new Float64Array(n):null;
  const depth=options.smoothDepth?new Float64Array(n):null;
  if(direction)for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const k=j*nx+i;if(!wet[k])continue;
    let sx=0,sy=0,weight=0;
    for(let dj=-2;dj<=2;dj++)for(let di=-2;di<=2;di++){
      const ii=i+di,jj=j+dj;if(ii<0||jj<0||ii>=nx||jj>=ny)continue;const q=jj*nx+ii,c=g.cells[q];if(!wet[q]||!c)continue;
      const w=Math.max(.05,c[0])/(1+Math.hypot(di,dj));const a=c[2]*Math.PI/180;sx+=Math.sin(a)*w;sy+=Math.cos(a)*w;weight+=w;
    }
    direction[k]=weight?((Math.atan2(sx,sy)*180/Math.PI+360)%360):g.cells[k]![2];
  }
  if(depth)for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
    const k=j*nx+i;if(!wet[k])continue;let sum=0,w=0;
    for(let dj=-2;dj<=2;dj++)for(let di=-2;di<=2;di++){const ii=i+di,jj=j+dj;if(ii<0||jj<0||ii>=nx||jj>=ny)continue;const q=jj*nx+ii,c=g.cells[q];if(!wet[q]||!c)continue;const a=1/(1+Math.hypot(di,dj));sum+=c[3]*a;w+=a;}
    depth[k]=w?sum/w:g.cells[k]![3];
  }
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++) {
    const k=j*nx+i,c=g.cells[k];if(!wet[k]||!c)continue;
    const a=(direction?direction[k]:c[2])*Math.PI/180,v=phaseSpeed(depth?depth[k]:c[3],c[1]);
    east[k]=-Math.sin(a)*111320*Math.cos((g.lat0+j*g.resolution)*Math.PI/180)*g.resolution/v;
    north[k]=-Math.cos(a)*110540*g.resolution/v;
  }
  // Initialize by graph traversal, then minimize edge-gradient mismatch with SOR.
  const seen=new Uint8Array(n),anchors=new Uint8Array(n);
  for(let root=0;root<n;root++)if(wet[root]&&!seen[root]) {
    anchors[root]=1;seen[root]=1;const q=[root];
    for(let p=0;p<q.length;p++) {
      const k=q[p],x=k%nx,y=Math.floor(k/nx);
      for(const [v,d] of [[x+1<nx?k+1:-1,1],[x>0?k-1:-1,-1],[y+1<ny?k+nx:-1,2],[y>0?k-nx:-1,-2]]) {
        if(v<0||!wet[v]||seen[v])continue;
        const grad=Math.abs(d)===1?east:north;
        t[v]=t[k]+Math.sign(d)*(grad[k]+grad[v])/2;seen[v]=1;q.push(v);
      }
    }
  }
  // Couple the nest to the actual wide solution, not an arbitrary phase-origin offset.
  // The prescribed rim keeps equal-time crests connected when the native directions differ.
  if(options.boundaryTime){
    let fixed=0;const boundaryAnchors=new Uint8Array(n);
    for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){
      const k=j*nx+i;if(!wet[k]||i>=2&&i<nx-2&&j>=2&&j<ny-2)continue;
      const value=options.boundaryTime(g.lat0+j*g.resolution,g.lon0+i*g.resolution);
      if(value!==null&&Number.isFinite(value)){t[k]=value;boundaryAnchors[k]=1;fixed++;}
    }
    if(fixed)anchors.set(boundaryAnchors);
  }
  const maxPasses=options.maxPasses??1800,tolerance=options.tolerance??.05;
  for(let pass=0;pass<maxPasses;pass++) {
    let change=0;
    for(let parity=0;parity<2;parity++)for(let j=0;j<ny;j++)for(let i=(j+parity)%2;i<nx;i+=2) {
      const k=j*nx+i;if(!wet[k]||anchors[k])continue;
      let sum=0,count=0;
      if(i+1<nx&&wet[k+1]){sum+=t[k+1]-(east[k]+east[k+1])/2;count++;}
      if(i>0&&wet[k-1]){sum+=t[k-1]+(east[k]+east[k-1])/2;count++;}
      if(j+1<ny&&wet[k+nx]){sum+=t[k+nx]-(north[k]+north[k+nx])/2;count++;}
      if(j>0&&wet[k-nx]){sum+=t[k-nx]+(north[k]+north[k-nx])/2;count++;}
      if(count){const delta=1.8*(sum/count-t[k]);t[k]+=delta;change=Math.max(change,Math.abs(delta));}
    }
    if(change<tolerance)break;
  }
  let min=Infinity,max=-Infinity,hMax=.1;
  for(let k=0;k<n;k++)if(wet[k]){min=Math.min(min,t[k]);max=Math.max(max,t[k]);hMax=Math.max(hMax,g.cells[k]![0]);}
  const tScale=Number.isFinite(max)?Math.max(.25,(max-min+2)/65534):.25;
  const rgba=new Uint8ClampedArray(n*4);
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++) {
    const k=j*nx+i,p=((ny-1-j)*nx+i)*4;if(!wet[k])continue;
    const v=Math.max(1,Math.round((t[k]-min+1)/tScale));
    rgba[p]=v>>8;rgba[p+1]=v&255;rgba[p+2]=Math.round(g.cells[k]![0]/hMax*255);rgba[p+3]=255;
  }
  return {rgba,tScale,hMax,width:nx,height:ny,travelTime:t,wet};
}
