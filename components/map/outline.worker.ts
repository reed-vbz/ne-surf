/**
 * Land and ocean outlines, made ready to draw off the main thread.
 *
 * deck.gl triangulates a GeoJSON polygon layer on the main thread when the layer is first built. For the full land outline
 * (8 MB, 576 k points, drawn twice: mask and base) that was one frozen frame of 0.7 s on a laptop, right when a zoom-in
 * crossed to the detailed outline; the mid outline cost about 0.1 s the same way. Here the file is fetched, parsed and
 * triangulated in a worker and handed over as flat arrays (deck's binary GeoJSON), which the layer uploads as they are.
 * Positions stay 64-bit, so the coast is drawn exactly where the GeoJSON path drew it.
 */
import { geojsonToBinary } from "@loaders.gl/gis";

export interface OutlineRequest { id: number; url: string }
export type OutlineReply = { id: number; data: ReturnType<typeof geojsonToBinary> } | { id: number; error: string };

const post = (m: OutlineReply, transfer: Transferable[] = []) => (self as unknown as { postMessage: (m: OutlineReply, t: Transferable[]) => void }).postMessage(m, transfer);

self.onmessage = async (ev: MessageEvent<OutlineRequest>) => {
  const { id, url } = ev.data;
  try {
    const r = await fetch(url); if (!r.ok) throw Error(`outline ${r.status}`);
    const fc = await r.json();
    const data = geojsonToBinary(fc.features, { fixRingWinding: true, PositionDataType: Float64Array, triangulate: true });
    // every typed array goes over by transfer, not copy
    const buffers = new Set<ArrayBuffer>();
    const walk = (o: unknown) => {
      if (ArrayBuffer.isView(o)) { if (o.buffer instanceof ArrayBuffer) buffers.add(o.buffer); }
      else if (o && typeof o === "object" && !Array.isArray(o)) for (const v of Object.values(o)) walk(v);
    };
    walk(data);
    post({ id, data }, [...buffers]);
  } catch (e) { post({ id, error: String(e) }); }
};
