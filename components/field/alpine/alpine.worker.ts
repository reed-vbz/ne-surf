import { load, mosaic, type RidgeRequest, type Request } from "./decode";
import { envelope } from "./envelope.mjs";

// Compute visibility metadata only for completed GPU textures. The
// synchronous decoder fallback can render without this optimization.
function prepare(data: { bytes: Uint8Array<ArrayBuffer>; size: number; bounds?: Int16Array }) {
  const bounds = envelope(data.bytes, data.size);
  data.bounds = bounds;
  return [data.bytes.buffer, bounds.buffer];
}

self.onmessage = async ({ data }: MessageEvent<Request | RidgeRequest>) => {
  try {
    const signal = new AbortController().signal;
    if ("ridge" in data) {
      const region = await mosaic(data.frame, data.span, signal, true);
      self.postMessage(region, { transfer: prepare(region) });
      return;
    }
    const parcel = await load(data, signal);
    self.postMessage(parcel, {
      transfer: [...prepare(parcel.tile), ...(parcel.region ? prepare(parcel.region) : [])],
    });
  } catch {
    self.postMessage(null);
  }
};
