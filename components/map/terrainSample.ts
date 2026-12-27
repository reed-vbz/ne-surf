import type { TerrainRay } from "./elevatedView";
import type { Position, Pixels } from "./sections";
export type TerrainSample = { point: Position; metres: number; slope: number | null; aspect: number | null };
const tileZoom = 12;
export const FLOOR_TILE_ZOOM = 9;
const n = 2 ** tileZoom;
const rad = Math.PI / 180;
type Tile = (zoom:number,x:number,y:number) => Promise<Pixels>;

// The tile is in spherical Mercator. Use a physical horizontal spacing at
// the latitude of the sample, independent of the displayed vertical scale.
export function readTerrain(image:Pixels,u:number,v:number,point:Position):TerrainSample|null {
  const {width,height,data} = image;
  const x = u*width-.5, y = v*height-.5;
  const at = (i:number,j:number) => {
    if (i<0 || j<0 || i>=width || j>=height) return NaN;
    const k = 4*(i+j*width);
    const z = (data[k]-128)*256+data[k+1]+data[k+2]/256;
    return data[k+3] && z > -500 && z < 9000 ? z : NaN;
  };
  const ix = Math.round(x), iy = Math.round(y);
  const centre = at(ix,iy);
  if (!Number.isFinite(centre)) return null;
  const a = Math.floor(x), b = Math.floor(y), fx=x-a, fy=y-b;
  const z = (at(a,b)*(1-fx)+at(a+1,b)*fx)*(1-fy) + (at(a,b+1)*(1-fx)+at(a+1,b+1)*fx)*fy;
  const pitch = 40075016.686*Math.cos(point[1]*rad)/n;
  const dzdx = (at(ix+1,iy)-at(ix-1,iy))*width/(2*pitch);
  const dzdy = (at(ix,iy+1)-at(ix,iy-1))*height/(2*pitch);
  const slope = Math.atan(Math.hypot(dzdx,dzdy))/rad;
  return {point, metres:Number.isFinite(z) ? z : centre,
    slope: Number.isFinite(slope) && centre>0 ? slope : null,
    aspect: slope>=1 && centre>0 ? (Math.atan2(-dzdx,dzdy)/rad+360)%360 : null};
}

// Same packed depth as the seafloor shader. A zero code can mean land
// or a gap, so do not interpolate across the coastline or invent a depth.
export function readSeabed(image:Pixels,u:number,v:number,point:Position):TerrainSample|null {
  const {width,height,data} = image;
  const x = Math.floor(u*width), y = Math.floor(v*height);
  if (x<0 || y<0 || x>=width || y>=height) return null;
  const k = 4*(x+y*width);
  const depth = (256*data[k] + data[k+1]) * data[k+2] / 100;
  return data[k+3] && depth > .05 ? {point, metres:-depth, slope:null, aspect:null} : null;
}

// Intersect the near side of the surface first. The land ray ends at sea
// level and the depth ray starts there. A failed tile stays an unknown.
export async function sampleTerrain(point: Position, ray:TerrainRay | null, load:Tile, seabed=false): Promise<TerrainSample|null> {
  if (!point.every(Number.isFinite) || Math.abs(point[1]) > 85) return null;
  const z = seabed ? FLOOR_TILE_ZOOM : tileZoom;
  const size = 2**z;
  const decode = seabed ? readSeabed : readTerrain;
  const project = ([lon,lat]:Position):Position => [(lon+180)/360*size,(1-Math.asinh(Math.tan(lat*rad))/Math.PI)/2*size];
  const unproject = ([x,y]:Position):Position => [x/size*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y/size)))/rad];
  const cache = new Map<string,Promise<Pixels>>();
  async function read(tile:Position) {
    const col = Math.floor(tile[0]), row = Math.floor(tile[1]), id = col + "/" + row;
    if (!cache.has(id)) {
      if (cache.size>=4) return null;
      cache.set(id,load(z,col,row));
    }
    return decode((await cache.get(id))!,tile[0]-col,tile[1]-row,unproject(tile));
  }
  if (!ray) return read(project(point));
  const a = project(ray.high), b = project(ray.low);
  const at = (f:number) => read([a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]);
  const belowRay = (metres:number,f:number) => (seabed ? metres : Math.max(0,metres)) < (1-f)*ray.top + f*(ray.bottom ?? 0);
  let lo=0;
  for (let i=0; i<=48; i++) {
    let hi=seabed ? (i/48)**2 : i/48;
    let hit=await at(hi);
    if (!hit) return null;
    if (belowRay(hit.metres,hi)) { lo=hi; continue; }
    if (!i) return null;
    for (let j=0; j<7; j++) {
      const mid=(lo+hi)/2, s=await at(mid);
      if (!s) return null;
      if (belowRay(s.metres,mid)) lo=mid;
      else {hi=mid;hit=s;}
    }
    return hit;
  }
  return null;
}
