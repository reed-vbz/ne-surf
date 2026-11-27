/** Web Worker: decodes snow PNGs off the map thread (lib/snow.ts `decodeSnowImage`: header check, one decode, per-layer crops).
 * The bitmaps are transferred to the caller, which owns them from then on. */
import { decodeSnowImage, type SnowDecodeRequest, type SnowDecodeResponse } from "./snow";

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<SnowDecodeRequest>) => void) | null;
  postMessage: (m: SnowDecodeResponse, transfer?: Transferable[]) => void;
};

ctx.onmessage = async (e) => {
  const { id, blob, spec } = e.data;
  try {
    const layers = await decodeSnowImage(blob, spec);
    ctx.postMessage({ id, layers }, layers);
  } catch (err) {
    ctx.postMessage({ id, layers: [], error: err instanceof Error ? err.message : "Snow image could not be decoded" });
  }
};
