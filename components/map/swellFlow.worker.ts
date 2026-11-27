/// <reference lib="webworker" />
/** Near-shore refraction of the dominant train, off the main thread (it took ~4.8 s in-page and froze the map). */
import { refractedDirections, type DepthRaster, type DirectionGrid, type TrainGrid } from "./swellFlow";

export interface FlowRequest { id: number; train: TrainGrid; fine: DepthRaster | null; coarse: DepthRaster | null }
export interface FlowResponse { id: number; fine: DirectionGrid | null; coarse: DirectionGrid | null; ms: number; error?: string }

const extent = (r: DepthRaster): [number, number, number, number] => [r.x0 - r.res / 2, r.y0 - r.res / 2, r.x0 + (r.nx - 0.5) * r.res, r.y0 + (r.ny - 0.5) * r.res];

self.onmessage = (e: MessageEvent<FlowRequest>) => {
  const { id, train, fine, coarse } = e.data, t0 = performance.now();
  try {
    // NH CRM 90 m: every third 0.0025° cell deeper than 25 m, rays ≤ 40 km. ETOPO (0.067°) over the whole map: shelf
    // cells only (the deep ocean needs no refraction), rays ≤ 80 km.
    const f = fine ? refractedDirections(fine, extent(fine), 0.0025, train, { launchMin: 25, launchMax: 1e4, maxLenM: 40000, stride: 3 }) : null;
    const c = coarse ? refractedDirections(coarse, extent(coarse), 0.0333, train, { launchMin: 30, launchMax: 200, maxLenM: 80000, stride: 1 }) : null;
    const out: FlowResponse = { id, fine: f, coarse: c, ms: performance.now() - t0 };
    const transfer: Transferable[] = [];
    for (const g of [f, c]) if (g) transfer.push(g.e.buffer, g.n.buffer, g.ok.buffer, g.reached.buffer);
    (self as unknown as Worker).postMessage(out, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, fine: null, coarse: null, ms: 0, error: err instanceof Error ? err.message : "Refraction failed" } satisfies FlowResponse);
  }
};
