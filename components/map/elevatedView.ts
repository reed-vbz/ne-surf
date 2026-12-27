import { MapView, WebMercatorViewport, type MapViewState } from "@deck.gl/core";
import type { Map as MapLibre } from "maplibre-gl";
import type { Mountain } from "@/lib/mountains";
import { terrainUV, type Frame, type Mesh } from "@/components/terrain/mesh";
import { height, type Position } from "./sections";
import { depthLift } from "./seafloorMesh";
import { reliefExaggeration } from "./StylizedTerrainLayer";

export type Patch = { frame: Frame; mesh: Mesh };
export type Target = { mountain: Mountain; grid: Patch | null; cap: number };
type XYZ = [number, number, number];
export type TerrainRay = { high: Position; low: Position; top: number; bottom?: number };

const clamp = (v: number) => Math.max(0,Math.min(1,v));
const smooth = (t:number) => clamp(t)**2*(3-2*clamp(t));
const factor = (v:MapViewState, cap:number) => Math.min(cap,reliefExaggeration(v.zoom))*clamp((v.pitch ?? 0)/55);

export function terrainPivot(v:MapViewState, target:Target) {
  const {mountain:m,grid,cap} = target;
  const lift = factor(v,cap);
  if (!lift || v.zoom <= 8) return 0;
  // Offset the *eye*, not the coordinates of each layer. At the overview
  // use sea level. At a resort rotate around its vertical middle. In close
  // the eye follows the sampled ground, including when crossing a ridge.
  const north = (m.summit[1]-v.latitude)*111320;
  const east = (m.summit[0]-v.longitude)*111320*Math.cos(v.latitude*Math.PI/180);
  const distance = Math.hypot(north,east);
  const regional = smooth((v.zoom-8)/2.4)*(1-smooth((distance-4200)/7400));
  if (!regional) return 0;
  let pivot = (m.summit_m + m.base_m)*.5;
  if (grid && v.zoom > 11.9) {
    const [u,w] = terrainUV(grid.frame,v.longitude,v.latitude);
    const z = height(grid.mesh,u,w);
    if (z != null) {
      const inside = Math.min(u,w,1-u,1-w);
      pivot += (z-pivot)*smooth((v.zoom-11.9)/1.5)*smooth(inside/.12);
    }
  }
  return Math.max(0,pivot)*lift*regional;
}

// A mapbox-overlay view keeps the live centre, pitch, bearing and projection.
// Recomputing one scalar per change avoids rebuilding any tile geometry.
class SummitView extends MapView {
  static displayName = "SummitView";
  constructor(target:Target) {
    const props = {id:"mapbox",target,nearZMultiplier:.05,farZMultiplier:2.5};
    super(props);
  }
  override filterViewState(v:MapViewState) {
    const {target} = this.props as typeof this.props & {target:Target};
    return {...v, position:[0,0,terrainPivot(v,target)]};
  }
}

export const explorerView = (target:Target|null) => target ? new SummitView(target) : new MapView({id:"mapbox"});

// Use the same eye for picked terrain and screen-space labels. MapLibre
// projects at sea level and cannot account for our elevated rotation pivot.
export function explorerViewport(m: MapLibre, target: Target | null) {
  const c = m.getCenter(), {clientWidth: width, clientHeight: height} = m.getCanvas();
  if (width < 1 || height < 1) return null;
  const v = {longitude:c.lng,latitude:c.lat,zoom:m.getZoom(),pitch:m.getPitch(),bearing:m.getBearing()};
  const pivot = target ? terrainPivot(v,target) : 0;
  return new WebMercatorViewport({...v,width,height,position:[0,0,pivot],padding:m.getPadding()});
}

export function terrainRay(m:MapLibre,x:number,y:number,target: Target | null,seabed=false): TerrainRay | null {
  const vp = explorerViewport(m, target);
  if (!vp) return null;
  const lift = seabed ? depthLift(vp.zoom,vp.pitch) : factor(vp,target?.cap ?? Infinity);
  if (lift < .001) return null;
  const eye = vp.cameraPosition[2]/vp.distanceScales.unitsPerMeter[2];
  const top = Math.min(2150,eye*.98/lift);
  const at = (z:number): Position => {
    const [lon,lat] = vp.unproject([x,y],{targetZ:z*lift}) as XYZ;
    return [lon,lat];
  };
  if (seabed) return {high:at(0),low:at(-6500),top:0,bottom:-6500};
  return {high:at(top),low:at(0),top};
}
