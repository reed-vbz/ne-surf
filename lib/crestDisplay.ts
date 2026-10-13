import type {SwellGrid} from './swellChart';

/** Adjacent powers of two share every other crest. Zoom reveals crests instead of relocating them. */
export function crestLod(zoom: number): {crestEvery: number; detailBlend: number} {
  // The ~185 m coastal field cannot resolve every individual 4–14 s wave.
  // Keep at least four periods between representative crests rather than aliasing them into white bands.
  // One octave sparser than before (13 − zoom): representative crests, not a texture of lines.
  const level=Math.max(2,13-zoom),octave=Math.ceil(level);
  return {crestEvery:2**octave,detailBlend:octave===2?0:octave-level};
}

/** One coherent display clock: variance-weighted period of the available dominant component.
 * Local source periods still drive dispersion in the solver. This clock does not reconstruct spectral phase.
 */
export function representativePeriod(grid:SwellGrid):number {
  let sum=0,weight=0;
  for(const cell of grid.cells)if(cell&&cell[0]>0&&cell[1]>0&&cell[3]>0){const w=cell[0]**2;sum+=cell[1]*w;weight+=w;}
  return weight?sum/weight:10;
}
