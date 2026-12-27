import { PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { Color, Layer } from "@deck.gl/core";
import {sectionSegments, type Section, type RunPath, type Position, type Position3} from "./sections";

const surfacePaths = new WeakMap<Section,Position3[][]>();
const seabedPaths = new WeakMap<Section,Position3[][]>();
const trails = new WeakMap<RunPath,Position3[]>();
function trail(r:RunPath): Position3[] {
  const ready = trails.get(r);
  if (ready) return ready;
  // A small drawing offset covers differences between the local interpolated
  // line and adjacent terrain tiles. The profile keeps the actual DEM value.
  const path = r.path.map<Position3>(([x,y,z])=>[x,y,z+8]);
  trails.set(r,path);
  return path;
}

const colours: Record<string, Color> = {
  easy: [102, 222, 181], novice: [102, 222, 181], intermediate: [96, 191, 250],
  advanced: [207, 222, 237], expert: [255, 177, 130],
};
export type Inspection = {
  runs: RunPath[] | null;
  selected: boolean;
  seabed: boolean;
  line: Section | null;
  cursor: number;
  probe: Position | null;
  metres: number;
};
export function sectionLayers(v: Inspection, modelMatrix: Float32Array, zoom: number): Layer[] {
  const layers: Layer[] = [];
  if (v.runs?.length && zoom > 10) {
    const opacity = Math.min(v.selected ? .32 : 1, (zoom - 10) / 1.3);
    const common = {
      data: v.runs, getPath: trail, modelMatrix,
      widthUnits: "pixels" as const, capRounded: true, jointRounded: true, opacity,
      pickable: false, parameters: { depthCompare: "less-equal" as const, depthWriteEnabled: false },
    };
    const width = Math.min(2.2, Math.max(.82, (zoom - 9.1) * .39));
    layers.push(new PathLayer<RunPath>({ ...common, id: "ski-trail-case", getWidth: width + 1.15, getColor: [5, 15, 26, 175] }),
      new PathLayer<RunPath>({ ...common, id: "ski-trails", getWidth: width,
        getColor: d => colours[d.grade] ?? [207, 219, 229] }));
  }
  // The cut and cursor annotate the surface. They must stay readable even
  // when triangle detail and the sampled profile use different resolutions.
  const annotation = {depthCompare: "always" as const, depthWriteEnabled: false};
  const pts = v.line?.samples;
  if (v.line && pts?.length) {
    const cache = v.seabed ? seabedPaths : surfacePaths;
    let data = cache.get(v.line);
    if (!data) { data = sectionSegments(v.line,v.seabed); cache.set(v.line,data); }
    const common = { data, getPath: (path:Position3[]) => path, modelMatrix,
      widthUnits: "pixels" as const, pickable: false, capRounded: true, jointRounded: true,
      parameters: annotation };
    layers.push(new PathLayer<Position3[]>({ ...common, id: "section-case", getWidth: v.selected ? 5 : 3.5, getColor: [5, 17, 30, 215] }),
      new PathLayer<Position3[]>({ ...common, id: "section-line", getWidth: v.selected ? 2.8 : 1.6, getColor: v.selected ? [255, 158, 97, 255] : [220, 241, 255, 235] }));
  }
  const here = pts?.[Math.max(0,Math.min(pts.length-1,v.cursor))];
  const level = (z:number) => v.seabed ? Math.min(0,z) : Math.max(0,z);
  const pin: Position3 | null = v.probe ? [...v.probe,level(v.metres)] :
    here?.z != null ? [...here.position,level(here.z)] : null;
  if (pin) {
    layers.push(new ScatterplotLayer({ id: "section-pin", parameters: annotation, data: [pin], getPosition: () => pin, modelMatrix,
      billboard: true, pickable: false, radiusUnits: "pixels", getRadius: 5.5, stroked: true,
      lineWidthUnits: "pixels", getLineWidth: 1.8, getFillColor: [255, 145, 84], getLineColor: [250, 253, 255] }));
  }
  return layers;
}
